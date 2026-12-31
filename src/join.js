// Puts Debtlock on one more business's website, and connects the businesses it trades with.
//   node src/join.js new <folder> --name "Riverside Café" --trade "café, sells lunches" --site https://accounts.example.com
//   node src/join.js connect <folder> https://accounts.partner.com
//   node src/join.js link <folder>
import { createHash, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { booksOf } from "./messages.js";

process.umask(0o077); // Files made here are for this account only.
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/;
class Problem extends Error {}

/** A web address with nothing after it. Only this computer may do without https. */
function origin(text) {
  const url = URL.canParse(text ?? "") ? new URL(text) : null;
  if (!url || url.pathname !== "/" || url.search || url.hash || url.username) throw new Problem("Give a web address with nothing after it, such as https://accounts.example.com");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL.test(url.hostname))) throw new Problem("The web address must start with https://");
  return url.origin;
}
/** Names go on pages and to the assistant, so keep them to one short line of ordinary text. */
function words(value, what) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > 80 || !/^[\p{L}\p{M}\p{N} .,&'’()/+-]+$/u.test(text)) throw new Problem(`${what} must be up to 80 letters, numbers and simple punctuation.`);
  return text;
}
const idOf = (site) => new URL(site).host.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 60);
/** A short code two owners can read to each other, to be sure they connected to the right business. */
const codeOf = (publicKey) => createHash("sha256").update(createPublicKey(publicKey).export({ type: "spki", format: "der" })).digest("hex").slice(0, 16).match(/.{4}/g).join(" ");

const fileIn = (folder) => join(folder, "settings.json");
function read(folder) {
  if (!folder || !existsSync(fileIn(folder))) throw new Problem("There is no Debtlock business in that folder. Make one with: node src/join.js new");
  return JSON.parse(readFileSync(fileIn(folder), "utf8"));
}
function save(folder, settings) {
  writeFileSync(`${fileIn(folder)}.new`, JSON.stringify(settings, null, 2));
  renameSync(`${fileIn(folder)}.new`, fileIn(folder));
}
/** Where this copy of Debtlock came from. Its guide is linked from the accounts page. */
const { homepage } = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"));
/** The owner's link opens the accounts, so only its fingerprint is kept. */
function newLink(settings) {
  const key = randomBytes(24).toString("base64url");
  settings.owner = booksOf(key);
  return `${settings.site}/accounts#books=${key}`;
}

function create(folder, { name, trade, site, port = "4100" }) {
  if (!folder) throw new Problem("Say which folder to make, such as data/riverside");
  if (existsSync(folder)) throw new Problem("That folder already exists. Choose a new one.");
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535) throw new Problem("--port must be a number from 1 to 65535.");
  const address = origin(site);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const settings = {
    business: { id: idOf(address), name: words(name, "--name"), trade: words(trade, "--trade"), partners: [] },
    partners: {}, guide: homepage ? `${homepage}/setup` : null, pages: "site", site: address, port: Number(port), host: "127.0.0.1",
    publicKey: publicKey.export({ type: "spki", format: "pem" }),
  };
  const link = newLink(settings);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "private-key.pem"), privateKey.export({ type: "pkcs8", format: "pem" }));
  cpSync(join(import.meta.dirname, "..", "starter"), join(folder, "site"), { recursive: true });
  save(folder, settings);
  console.log(`${settings.business.name} is ready.\nOwner's link, which opens the accounts. Keep it like a password:\n${link}\nStart it with: node --env-file-if-exists=.env src/run.js ${folder}`);
}

async function connect(folder, address) {
  const settings = read(folder), site = origin(address);
  let card;
  try {
    const reply = await fetch(`${site}/.well-known/debtlock.json`, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    const text = await reply.text();
    if (!reply.ok || text.length > 5000) throw new Error();
    card = JSON.parse(text);
  } catch { throw new Problem(`Debtlock didn't answer at ${site}. Check the address, and that their Debtlock is running.`); }
  if (card?.example) throw new Problem("That is one of the example sites. It only trades with the other examples.");
  if (card?.hosted) throw new Problem("Debtlock hosts that business's accounts, and those only connect to other hosted accounts for now.");
  let publicKey;
  try {
    const key = createPublicKey(card.publicKey);
    if (key.asymmetricKeyType !== "ed25519") throw new Error();
    publicKey = key.export({ type: "spki", format: "pem" });
  } catch { throw new Problem("That site's signing key can't be read, so nothing was connected."); }
  const id = idOf(site);
  if (card.id !== id) throw new Problem("That site says it belongs to another address, so nothing was connected.");
  if (id === settings.business.id) throw new Problem("That is your own address.");
  const known = settings.partners[id];
  if (known && known.publicKey !== publicKey) throw new Problem(`${known.name}'s signing key has changed. Call them before you trust it, then remove them from settings.json and connect again.`);
  const name = words(card.name, "Their name"), trade = words(card.trade, "Their trade");
  settings.partners[id] = { name, trade, site, peer: site, publicKey };
  settings.business.partners = Object.keys(settings.partners);
  save(folder, settings);
  console.log(`Connected to ${name}.\nTheir code: ${codeOf(publicKey)}\nYour code:  ${codeOf(settings.publicKey)}\nCall them and check both codes match. They must connect to you too: ${settings.site}\nThen restart Debtlock.`);
}

function replaceLink(folder) {
  const settings = read(folder), link = newLink(settings);
  save(folder, settings);
  console.log(`New owner's link. The old one stops working when you restart Debtlock:\n${link}`);
}

try {
  const { values, positionals: [command, folder, address] } = parseArgs({
    allowPositionals: true, options: { name: { type: "string" }, trade: { type: "string" }, site: { type: "string" }, port: { type: "string" } },
  });
  if (command === "new") create(folder, values);
  else if (command === "connect") await connect(folder, address);
  else if (command === "link") replaceLink(folder);
  else throw new Problem("Use one of: new, connect, link.");
} catch (error) {
  if (!(error instanceof Problem) && !error.code?.startsWith("ERR_PARSE_ARGS")) throw error;
  console.error(error.message);
  process.exit(2);
}
