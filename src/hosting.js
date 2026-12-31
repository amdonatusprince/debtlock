// Accounts for businesses with no website or server of their own. Each one still has its own web
// address, database and signing key, and reaches its partners only through signed messages.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { booksOf } from "./messages.js";
import { HttpError } from "./requests.js";
import { createBusiness } from "./server.js";

const STARTER = join(import.meta.dirname, "..", "starter");
const DAY = 24 * 60 * 60 * 1000;
const INVITE_LIFE = 14 * DAY;
const OPEN_INVITES = 20;
const MOST_PARTNERS = 50;
const TAKEN = ["www", "api", "app", "admin", "mail", "help", "support", "login", "account", "accounts", "billing", "security", "status", "debtlock", "start", "setup", "ai", "at", "bridge", "health", "peer", "runtime"];
const INVITE = /^([a-z0-9-]{1,40})\.([A-Za-z0-9_-]{32})$/;
const digest = (text) => createHash("sha256").update(text).digest("hex");
const idOf = (slug) => slug.replaceAll("-", "_");

/** Take the folder off the front of a request, so the business inside sees its own paths. */
export function enter(request, folder) {
  const rest = request.url.slice(folder.length + 1);
  request.url = rest.startsWith("/") ? rest : `/${rest}`;
}

/** Names go on pages and to the assistant, so keep them to one short line of ordinary text. */
export function words(value) {
  const text = typeof value === "string" ? value.trim().replaceAll("'", "’").replace(/\s+/g, " ") : "";
  return text && text.length <= 80 && /^[\p{L}\p{M}\p{N} .,&’()/+-]+$/u.test(text) && /[\p{L}\p{N}]/u.test(text) ? text : null;
}
const slugOf = (name) => name.normalize("NFD").replace(/\p{M}|’/gu, "").toLowerCase().replaceAll("&", " and ").replace(/[^a-z0-9]+/g, "-").slice(0, 32).replace(/^-|-$/g, "") || "business";

/**
 * site: Debtlock's own address. Each business gets a name in front of it.
 * port: where this service answers on this computer, so businesses here reach each other directly.
 * folders: put each name after the address instead, for a host that gives one address only.
 * reserved: names that are already in use.
 */
export function createHosting({ site, folder, port, visitorHeader, reserved = [], folders = false, most = 200, perVisitor = 10, ai = {}, log = () => {} }) {
  const { protocol, host } = new URL(site);
  const inside = `127.0.0.1:${port}`;
  const taken = new Set([...TAKEN, ...reserved]);
  const records = new Map(), apps = new Map(), made = new Map();
  let calls = { day: 0, n: 0 };
  const siteOf = (slug) => (folders ? `${site}/${slug}` : `${protocol}//${slug}.${host}`);
  const cardOf = ({ slug, name, trade, publicKey }) => ({ name, trade, site: siteOf(slug), peer: `http://${inside}/at/${slug}`, publicKey });

  function save(record) {
    const file = join(folder, record.slug, "record.json");
    writeFileSync(`${file}.new`, JSON.stringify(record, null, 2), { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }
  /** All the businesses here share one daily number of AI calls, because Debtlock pays for them. */
  function spare(now) {
    const day = Math.floor(now / DAY);
    if (calls.day !== day) calls = { day, n: 0 };
    calls.n += 1;
    return calls.n <= (ai.perDay ?? 500);
  }
  function run(record) {
    const { slug, name, trade, owner, publicKey } = record;
    const partners = Object.fromEntries(record.partners.filter((other) => records.has(other)).map((other) => [idOf(other), cardOf(records.get(other))]));
    apps.set(slug, createBusiness({
      business: { id: idOf(slug), name, trade, partners: Object.keys(partners) }, partners, pages: STARTER, site: siteOf(slug), owner, publicKey,
      hosting: { invite: () => invite(slug), accept: (text) => connect(slug, text) },
      privateKey: readFileSync(join(folder, slug, "private-key.pem"), "utf8"), dataFile: join(folder, slug, "ledger.db"),
      ai: { ...ai, spare }, visitorHeader, log: (text) => log(`[${slug}] ${text}`),
    }));
  }

  function invite(slug) {
    const record = records.get(slug), now = Date.now(), token = randomBytes(24).toString("base64url");
    record.invites = [...record.invites.filter((i) => now - i.at < INVITE_LIFE), { hash: digest(token), at: now }].slice(-OPEN_INVITES);
    save(record);
    return `${site}/start#invite=${slug}.${token}`;
  }
  /** Who sent this invite, or an error the reader can act on. */
  function sender(text) {
    const [, slug, token] = INVITE.exec(typeof text === "string" ? text : "") ?? [];
    const record = records.get(slug), hash = token && Buffer.from(digest(token));
    const found = record?.invites.find((i) => Date.now() - i.at < INVITE_LIFE && timingSafeEqual(Buffer.from(i.hash), hash));
    if (!found) throw new HttpError(404, "This invite has been used or has run out. Ask for a new one.");
    return { record, found };
  }
  function connect(slug, text) {
    const { record: from, found } = sender(text), to = records.get(slug);
    if (from === to) throw new HttpError(400, "This is your own invite. Send it to a business you trade with.");
    if (from.partners.includes(slug)) throw new HttpError(409, `You’re already connected to ${from.name}.`);
    if (from.partners.length >= MOST_PARTNERS || to.partners.length >= MOST_PARTNERS) throw new HttpError(409, "One of you has reached the most connections allowed.");
    from.invites = from.invites.filter((i) => i !== found);
    for (const [one, other] of [[to, from], [from, to]]) {
      one.partners.push(other.slug);
      save(one);
      apps.get(one.slug).connect(idOf(other.slug), cardOf(other));
    }
    return { name: from.name };
  }

  function create({ name: rawName, trade: rawTrade, invite: text }, caller) {
    const name = words(rawName), trade = words(rawTrade), day = Math.floor(Date.now() / DAY);
    if (!name) throw new HttpError(400, "Enter your business name, using letters, numbers and simple punctuation.");
    if (!trade) throw new HttpError(400, "Say what you do in a few words, such as café, sells lunches.");
    if (text !== undefined) sender(text);
    if (records.size >= most) throw new HttpError(503, "Debtlock is full at the moment. You can still run it on your own server.");
    if (made.day !== day) { made.clear(); made.day = day; }
    if ((made.get(caller) ?? 0) >= perVisitor) throw new HttpError(429, "You’ve made a few of these today. Try again tomorrow.");
    made.set(caller, (made.get(caller) ?? 0) + 1);

    const start = slugOf(name);
    let slug = start;
    for (let n = 2; taken.has(slug) || records.has(slug) || existsSync(join(folder, slug)); n++) slug = `${start}-${n}`;
    const { privateKey, publicKey } = generateKeyPairSync("ed25519"), key = randomBytes(24).toString("base64url");
    mkdirSync(join(folder, slug), { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, slug, "private-key.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    // The owner's link opens the accounts, so only its fingerprint is kept.
    const record = { slug, name, trade, owner: booksOf(key), publicKey: publicKey.export({ type: "spki", format: "pem" }), partners: [], invites: [] };
    save(record);
    records.set(slug, record);
    run(record);
    const joined = text === undefined ? null : connect(slug, text).name;
    return { name, site: siteOf(slug), link: `${siteOf(slug)}/accounts#books=${key}`, joined };
  }

  if (existsSync(folder)) {
    for (const entry of readdirSync(folder)) {
      const file = join(folder, entry, "record.json");
      if (!existsSync(file)) continue;
      const record = JSON.parse(readFileSync(file, "utf8"));
      createPublicKey(record.publicKey); // Stop here if the record is damaged.
      records.set(record.slug, record);
    }
    for (const record of records.values()) run(record);
  }

  return {
    create,
    invited: (text) => { const { record } = sender(text); return { name: record.name, trade: record.trade }; },
    /** The business this request is for, or undefined. */
    at(request) {
      const name = (request.headers.host ?? "").toLowerCase();
      if (name === inside) {
        // One business here passing a signed message to another.
        const slug = /^\/at\/([a-z0-9-]+)\/peer\/message$/.exec(request.url)?.[1];
        if (slug && apps.has(slug)) { request.url = "/peer/message"; return apps.get(slug); }
      }
      if (folders) {
        const slug = name === host && /^\/([a-z0-9-]+)(?=[/?]|$)/.exec(request.url)?.[1];
        return slug && apps.has(slug) ? (enter(request, slug), apps.get(slug)) : undefined;
      }
      return name.endsWith(`.${host}`) ? apps.get(name.slice(0, -host.length - 1)) : undefined;
    },
    close: () => Promise.all([...apps.values()].map((app) => app.close())),
  };
}
