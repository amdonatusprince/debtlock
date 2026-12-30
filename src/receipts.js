// What each side signs when a debt is cut: how much came off, and what is left. A slip never holds
// the books' id, because anyone with that id could open the books.
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { isAmount, isId } from "./messages.js";

const KIND = "debtlock-slip/1";
const isLeft = (value) => value === 0 || isAmount(value);

export function signSlip(privateKey, { by, debtor, creditor, amount, left, circle }, now) {
  const payload = JSON.stringify({ kind: KIND, by, debtor, creditor, amount, left, circle, at: now });
  return { payload, signature: sign(null, Buffer.from(payload), createPrivateKey(privateKey)).toString("base64url") };
}

/** Return what a slip says, or null unless this key signed exactly these facts. */
export function readSlip(slip, publicKey, { by, debtor, creditor, amount, circle }) {
  if (typeof slip?.payload !== "string" || typeof slip?.signature !== "string" || slip.payload.length > 1000) return null;
  try {
    if (!verify(null, Buffer.from(slip.payload), createPublicKey(publicKey), Buffer.from(slip.signature, "base64url"))) return null;
    const s = JSON.parse(slip.payload);
    const same = s.kind === KIND && s.by === by && s.debtor === debtor && s.creditor === creditor && s.amount === amount && s.circle === circle;
    return same && isId(s.circle) && isLeft(s.left) && Number.isSafeInteger(s.at) ? s : null;
  } catch { return null; }
}

/** One owner's receipt for one circle, checked again each time it is read. Null if there isn't one. */
export function receipt(store, { business, partners }, books, circle) {
  const rows = store.all("SELECT r.*, c.lock FROM receipts r JOIN circles c ON c.id = r.circle WHERE r.books = ? AND r.circle = ? ORDER BY r.direction", books, circle);
  if (!rows.length) return null;
  const slips = rows.map((r) => (r.slip ? JSON.parse(r.slip) : null));
  return {
    business: business.name,
    amount: rows[0].amount,
    at: Math.max(...rows.map((r) => r.created_at)),
    reference: rows[0].lock.slice(0, 8),
    complete: rows.length === 2,
    sides: rows.map((r, i) => {
      const [debtor, creditor] = r.direction === "owe" ? [business.id, r.partner] : [r.partner, business.id];
      const said = readSlip(slips[i], partners[r.partner].publicKey, { by: r.partner, debtor, creditor, amount: r.amount, circle: r.lock });
      return { direction: r.direction, name: partners[r.partner].name, signedAt: said?.at ?? null, before: said && said.left + r.amount, after: said?.left ?? null };
    }),
    file: { format: "debtlock-receipt/1", slips: slips.filter(Boolean) },
  };
}
