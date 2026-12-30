// Adding a debt and getting the other business to confirm it. Unconfirmed debts are never used.
import { isAmount, isId } from "./messages.js";
import { Refused } from "./circle.js";
import { randomBytes } from "node:crypto";

const MAX_OPEN = 50;
const flip = (direction) => (direction === "owe" ? "owed" : "owe");
const cleanReason = (value) => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim() : "");

export function addDebt(store, partners, demo, { partner, direction, amount, reason }, now) {
  if (typeof partner !== "string" || !Object.hasOwn(partners, partner)) throw new Refused("Choose a business you trade with.");
  if (direction !== "owe" && direction !== "owed") throw new Refused("Choose who owes whom.");
  if (!isAmount(amount)) throw new Refused("Enter an amount between £0.01 and £1,000,000.");
  const text = cleanReason(reason);
  if (!text || text.length > 120) throw new Refused("Say what the debt is for, in up to 120 characters.");
  return store.tx(() => {
    if (store.get("SELECT count(*) AS n FROM debts WHERE demo = ? AND status = 'waiting'", demo).n >= MAX_OPEN) {
      throw new Refused("Too many debts are waiting to be confirmed.");
    }
    const id = randomBytes(18).toString("base64url");
    store.run("INSERT INTO debts VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?)", demo, id, direction, partner, amount, text, now);
    store.send(demo, partner, "debt", { id, direction: flip(direction), amount, reason: text }, now);
    return id;
  });
}

export function answerDebt(store, demo, id, accept, now) {
  store.tx(() => {
    const debt = store.get("SELECT * FROM debts WHERE demo = ? AND id = ? AND status = 'to_confirm'", demo, id);
    if (!debt) throw new Refused("This debt has already been answered.");
    store.run("UPDATE debts SET status = ? WHERE demo = ? AND id = ?", accept ? "confirmed" : "refused", demo, id);
    store.send(demo, debt.partner, "debt-answer", { id, amount: debt.amount, accept }, now);
  });
}

export function receiveDebt(store, { demo, from, type, body }, now) {
  if (!isId(body.id) || !isAmount(body.amount)) return;
  if (type === "debt") {
    const reason = cleanReason(body.reason);
    if (!["owe", "owed"].includes(body.direction) || !reason || reason.length > 120) return;
    if (store.get("SELECT 1 FROM debts WHERE demo = ? AND id = ?", demo, body.id)) return;
    if (store.get("SELECT count(*) AS n FROM debts WHERE demo = ? AND partner = ? AND status = 'to_confirm'", demo, from).n >= MAX_OPEN) return;
    store.run("INSERT INTO debts VALUES (?, ?, ?, ?, ?, ?, 'to_confirm', ?)", demo, body.id, body.direction, from, body.amount, reason, now);
  } else if (typeof body.accept === "boolean") {
    store.run("UPDATE debts SET status = ? WHERE demo = ? AND id = ? AND partner = ? AND amount = ? AND status = 'waiting'",
      body.accept ? "confirmed" : "refused", demo, body.id, from, body.amount);
  }
}
