// Adding a debt and getting the other business to confirm it. Unconfirmed debts are never used.
import { randomBytes } from "node:crypto";
import { isAmount, isId } from "./messages.js";
import { Refused } from "./circle.js";

const MAX_OPEN = 50;
const MAX_SHARED = 60;
const flip = (direction) => (direction === "owe" ? "owed" : "owe");
const clean = (value, limit) => {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, limit);
};

/** note: how the amount was worked out. It stays in our books until the other business asks. */
export function addDebt(store, partners, books, { partner, direction, amount, reason, note }, now) {
  if (typeof partner !== "string" || !Object.hasOwn(partners, partner)) throw new Refused("Choose a business you trade with.");
  if (direction !== "owe" && direction !== "owed") throw new Refused("Choose who owes whom.");
  if (!isAmount(amount)) throw new Refused("Enter an amount between £0.01 and £1,000,000.");
  const text = clean(reason, 121);
  if (!text || text.length > 120) throw new Refused("Say what the debt is for, in up to 120 characters.");
  return store.tx(() => {
    if (store.get("SELECT count(*) AS n FROM debts WHERE books = ? AND status = 'waiting'", books).n >= MAX_OPEN) {
      throw new Refused("Too many debts are waiting to be confirmed.");
    }
    const id = randomBytes(18).toString("base64url");
    store.run("INSERT INTO debts (books, id, direction, partner, amount, reason, status, created_at, note, mine) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, 1)",
      books, id, direction, partner, amount, text, now, clean(note, 300));
    store.send(books, partner, "debt", { id, direction: flip(direction), amount, reason: text }, now);
    return id;
  });
}

/**
 * Answer a debt the other business entered. Accepting less than they asked settles the part both
 * sides agree on. `replaces` is our own entry for the same debt, which they are asked to drop.
 */
export function answerDebt(store, books, id, accept, { amount, why, replaces }, now) {
  store.tx(() => {
    const debt = store.get("SELECT * FROM debts WHERE books = ? AND id = ? AND status = 'to_confirm'", books, id);
    if (!debt) throw new Refused("This debt has already been answered.");
    const agreed = accept ? amount ?? debt.amount : debt.amount;
    if (!isAmount(agreed) || agreed > debt.amount) throw new Refused("You can only agree to what they asked for, or less.");
    const answer = { id, amount: debt.amount, accept, agreed, why: clean(why, 200) };
    if (replaces !== undefined) {
      const own = isId(replaces) && store.get("SELECT 1 FROM debts WHERE books = ? AND id = ? AND partner = ? AND direction = ? AND mine = 1 AND status = 'waiting'", books, replaces, debt.partner, debt.direction);
      if (!accept || !own) throw new Refused("Your own entry for this debt has already been answered.");
      answer.replaces = replaces;
    }
    settle(store, debt, accept, agreed, answer.why);
    store.send(books, debt.partner, "debt-answer", answer, now);
  });
}

/** Take a refused debt off our page. */
export function dropDebt(store, books, id) {
  if (!store.run("UPDATE debts SET status = 'dropped' WHERE books = ? AND id = ? AND mine = 1 AND status = 'refused'", books, id)) {
    throw new Refused("This debt has already been removed.");
  }
}

function settle(store, debt, accept, agreed, why) {
  store.run("UPDATE debts SET status = ?, amount = ?, asked = ?, answer = ? WHERE books = ? AND id = ?",
    accept ? "confirmed" : "refused", agreed, accept && agreed < debt.amount ? debt.amount : null, why, debt.books, debt.id);
}

export function receiveDebt(store, { books, from, type, body }, now) {
  if (!isId(body.id) || !isAmount(body.amount)) return;
  if (type === "debt") {
    const reason = clean(body.reason, 121);
    if (!["owe", "owed"].includes(body.direction) || !reason || reason.length > 120) return;
    if (store.get("SELECT 1 FROM debts WHERE books = ? AND id = ?", books, body.id)) return;
    if (store.get("SELECT count(*) AS n FROM debts WHERE books = ? AND partner = ? AND status = 'to_confirm'", books, from).n >= MAX_OPEN) return;
    store.run("INSERT INTO debts (books, id, direction, partner, amount, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'to_confirm', ?)",
      books, body.id, body.direction, from, body.amount, reason, now);
    return;
  }
  if (typeof body.accept !== "boolean") return;
  const debt = store.get("SELECT * FROM debts WHERE books = ? AND id = ? AND partner = ? AND mine = 1 AND status = 'waiting'", books, body.id, from);
  if (!debt || debt.amount !== body.amount) return;
  const agreed = body.accept ? body.agreed : debt.amount;
  if (!isAmount(agreed) || agreed > debt.amount) return;
  if (body.replaced === true && !body.accept) {
    store.run("UPDATE debts SET status = 'dropped' WHERE books = ? AND id = ?", books, debt.id);
    return;
  }
  settle(store, debt, body.accept, agreed, clean(body.why, 200));
  // Their own entry for this same debt goes, unless we already answered it.
  const twin = body.accept && isId(body.replaces)
    && store.get("SELECT * FROM debts WHERE books = ? AND id = ? AND partner = ? AND direction = ? AND mine = 0 AND status = 'to_confirm'", books, body.replaces, from, debt.direction);
  if (twin) {
    store.run("UPDATE debts SET status = 'dropped' WHERE books = ? AND id = ?", books, twin.id);
    store.send(books, from, "debt-answer", { id: twin.id, amount: twin.amount, accept: false, replaced: true }, now);
  }
}

/** The debts between us and one partner, newest first, and nothing about anyone else. */
export function sharedDebts(store, books, partner) {
  return store.all("SELECT * FROM debts WHERE books = ? AND partner = ? AND status <> 'dropped' ORDER BY created_at DESC, rowid DESC LIMIT ?", books, partner, MAX_SHARED)
    .map((d) => ({
      id: d.id, direction: d.direction, amount: d.amount, asked: d.asked, reason: d.reason, note: d.note,
      status: d.status, mine: d.mine === 1, date: new Date(d.created_at).toISOString().slice(0, 10),
    }));
}

/** Read a partner's signed copy of the same debts. Returns null if any of it is malformed. */
export function readRecord(body) {
  if (!Array.isArray(body?.debts) || body.debts.length > MAX_SHARED) return null;
  const rows = body.debts.map((d) => ({
    id: d?.id, direction: d?.direction, amount: d?.amount, reason: clean(d?.reason, 120), note: clean(d?.note, 300),
    status: d?.status, mine: d?.mine === true, date: d?.date,
  }));
  const good = rows.every((d) => isId(d.id) && isAmount(d.amount) && ["owe", "owed"].includes(d.direction)
    && ["confirmed", "to_confirm", "waiting", "refused"].includes(d.status) && /^\d{4}-\d\d-\d\d$/.test(d.date));
  return good ? rows : null;
}

/** Put both sides next to each other. Every figure is worked out here, never by an agent. */
export function compare(ours, theirs) {
  const other = new Map((theirs ?? []).map((d) => [d.id, d]));
  const agreed = ours.filter((d) => d.status === "confirmed");
  const waiting = ours.filter((d) => d.mine && d.status === "waiting");
  return {
    agreed: { count: agreed.length, youOwe: sum(agreed, "owe"), theyOwe: sum(agreed, "owed") },
    toAnswer: ours.filter((d) => !d.mine && d.status === "to_confirm").map((d) => ({
      id: d.id, direction: d.direction, amount: d.amount, reason: d.reason, date: d.date,
      theirNote: other.get(d.id)?.note ?? "",
      // Entries of ours that could be the same debt: same direction, still unanswered.
      ours: waiting.filter((w) => w.direction === d.direction).map((w) => ({
        id: w.id, amount: w.amount, reason: w.reason, note: w.note, date: w.date, difference: d.amount - w.amount,
      })),
    })),
    waitingForThem: waiting.map((d) => ({ id: d.id, direction: d.direction, amount: d.amount, reason: d.reason })),
    different: ours.filter((d) => d.status === "confirmed" && other.has(d.id) && other.get(d.id).amount !== d.amount)
      .map((d) => ({ reason: d.reason, ours: d.amount, theirs: other.get(d.id).amount })),
  };
}
const sum = (rows, direction) => rows.reduce((total, d) => total + (d.direction === direction ? d.amount : 0), 0);
