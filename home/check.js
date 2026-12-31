// Checks a receipt in this browser: each part must be signed with that business's own key,
// which is read from that business's own website.
import { money } from "./ring.js";

const input = document.querySelector("#file"), result = document.querySelector("#result");
const bytes = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const line = (tag, text, className = "") => Object.assign(document.createElement(tag), { textContent: text, className });
const time = (at) => new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short" }).format(at);

class Wrong extends Error {}

async function keyOf(business) {
  const { publicKey } = await fetch(`${business.site}/.well-known/debtlock.json`, { credentials: "omit" }).then((r) => r.json());
  return crypto.subtle.importKey("spki", bytes(publicKey.replace(/-----[^-]+-----|\s/g, "")), { name: "Ed25519" }, false, ["verify"]);
}

async function check(text, businesses) {
  let receipt;
  try { receipt = JSON.parse(text); } catch { throw new Wrong("That file isn’t a Debtlock receipt."); }
  const slips = receipt?.format === "debtlock-receipt/1" && Array.isArray(receipt.slips) ? receipt.slips : [];
  if (!slips.length || slips.length > 2) throw new Wrong("That file isn’t a Debtlock receipt.");
  const said = [];
  for (const { payload, signature } of slips) {
    let slip = null, by = null;
    try { slip = JSON.parse(payload); by = businesses.find((b) => b.id === slip.by); } catch { /* Not signed by anyone. */ }
    // Only the two businesses in a debt can sign for it.
    const party = by && slip.kind === "debtlock-slip/1" && [slip.debtor, slip.creditor].includes(by.id) && slip.debtor !== slip.creditor;
    const whole = (n, least) => Number.isSafeInteger(n) && n >= least;
    if (!party || !whole(slip.amount, 1) || !whole(slip.left, 0) || !whole(slip.at, 1) || typeof slip.circle !== "string") throw new Wrong("This receipt has been changed. Don’t rely on it.");
    let key;
    try { key = await keyOf(by); } catch (error) {
      throw new Wrong(error?.name === "NotSupportedError" ? "This browser can’t check signatures. Try a newer one." : `${by.name}’s website can’t be reached, so its signature can’t be checked. Try again.`);
    }
    let good = false;
    try { good = await crypto.subtle.verify({ name: "Ed25519" }, key, bytes(signature), new TextEncoder().encode(payload)); } catch { /* Not a signature. */ }
    if (!good) throw new Wrong("This receipt has been changed. Don’t rely on it.");
    said.push({ ...slip, name: by.name });
  }
  // Both halves must be about one owner: what they owe, and what they are owed.
  const [first, second] = said;
  const owner = (s) => (s.by === s.debtor ? s.creditor : s.debtor);
  if (second && (first.circle !== second.circle || first.amount !== second.amount || first.by === second.by || owner(first) !== owner(second) || (first.by === first.debtor) === (second.by === second.debtor))) {
    throw new Wrong("The two halves of this receipt don’t belong together. Don’t rely on it.");
  }
  return said;
}

input.addEventListener("change", async () => {
  const [file] = input.files;
  input.value = "";
  if (!file) return;
  result.replaceChildren(line("p", "Checking…"));
  try {
    if (file.size > 20_000) throw new Wrong("That file isn’t a Debtlock receipt.");
    const businesses = await fetch("/businesses.json").then((r) => r.json());
    const name = (id) => businesses.find((b) => b.id === id)?.name ?? "Another business";
    const said = await check(await file.text(), businesses);
    result.replaceChildren(line("h3", said.length === 2 ? "This receipt is genuine" : "Genuine, but only one side has signed"),
      ...said.map((s) => line("p", `${s.name} signed on ${time(s.at)}: what ${name(s.debtor)} owes ${name(s.creditor)} fell by ${money(s.amount)}, to ${money(s.left)}.`)),
      line("p", `Reference ${said[0].circle.slice(0, 8)}`));
  } catch (error) {
    result.replaceChildren(line("h3", error instanceof Wrong ? error.message : "The receipt couldn’t be checked. Try again.", "bad"));
  }
});
