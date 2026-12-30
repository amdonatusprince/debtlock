// Finds a circle of debt and cancels it, seeing only this business's own ledger.
//
//   Find:    a search goes to whoever you owe, and on to whoever they owe, until it comes back.
//   Promise: going backwards, each creditor signs "show me the secret in time and I cut your
//            debt". Nobody signs before holding the same promise from their own creditor.
//   Release: the business that started the search reveals the secret, and each one uses it in turn.
//
// A circle row tracks both sides separately:
//   owe:  expected | held | claimed | cut | void   (the creditor's promise to us)
//   owed: none | promised | cut | void             (our promise to the debtor)
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isAmount, isId } from "./messages.js";

export const MAX_FIRMS = 6;
const tag = () => randomBytes(18).toString("base64url");
const hash = (secret) => createHash("sha256").update(secret).digest("base64url");

export class Refused extends Error {}

export class Circles {
  constructor(store, partners, { graceMs = 60 * 60 * 1000, approveMs = 24 * 60 * 60 * 1000 } = {}) {
    this.store = store;
    this.partners = Object.keys(partners);
    this.graceMs = graceMs;
    this.approveMs = approveMs;
  }

  // ---- What the owner can do ----

  search(demo, now) {
    const s = this.store;
    return s.tx(() => {
      if (s.get("SELECT 1 FROM circles WHERE demo = ? AND ending IS NULL AND (owe IN ('expected','held','claimed') OR owed = 'promised')", demo)) {
        throw new Refused("Finish the offer you already have first.");
      }
      s.run("DELETE FROM circles WHERE demo = ? AND role = 'starter' AND owed = 'none' AND ending IS NULL", demo);
      const batch = randomUUID();
      let sent = 0;
      for (const creditor of this.partners) {
        const max = s.available(demo, "owe", creditor);
        if (max <= 0) continue;
        const id = tag(), outTag = tag();
        s.run("INSERT INTO searches VALUES (?, ?, ?, ?, ?, ?)", id, demo, batch, creditor, outTag, now);
        s.send(demo, creditor, "search", { search: id, tag: outTag, max, firms: 1 }, now);
        sent += 1;
      }
      if (!sent) throw new Refused("You have no confirmed debts to clear.");
      return batch;
    });
  }

  approve(demo, id, amount, now) {
    const s = this.store;
    s.tx(() => {
      const c = s.get("SELECT * FROM circles WHERE id = ? AND demo = ?", id, demo);
      if (!c || c.owed !== "none" || c.ending) throw new Refused("This offer is no longer open.");
      if (c.amount !== amount) throw new Refused("This offer has changed. Check the new amount.");
      if (s.available(demo, "owed", c.debtor, id) < c.amount || s.available(demo, "owe", c.creditor, id) < c.amount) {
        throw new Refused("These debts have changed since the offer was made.");
      }
      let { lock, secret } = c, deadline;
      if (c.role === "starter") {
        secret = randomBytes(32).toString("base64url");
        lock = hash(secret);
        deadline = now + this.approveMs + c.firms * this.graceMs;
      } else {
        deadline = c.owe_deadline - this.graceMs;
        if (deadline <= now) throw new Refused("This offer has run out of time.");
      }
      s.run("UPDATE circles SET lock = ?, secret = ?, owe = ?, owed = 'promised', owed_deadline = ? WHERE id = ?",
        lock, secret, c.role === "starter" ? "expected" : "held", deadline, id);
      s.send(demo, c.debtor, "promise", { tag: c.in_tag, amount: c.amount, lock, deadline }, now);
    });
  }

  decline(demo, id, now) {
    const s = this.store;
    s.tx(() => {
      const c = s.get("SELECT * FROM circles WHERE id = ? AND demo = ?", id, demo);
      if (!c || c.owed !== "none" || c.ending) throw new Refused("This offer is no longer open.");
      s.run("UPDATE circles SET owe = 'void', owed = 'void', ending = 'you declined' WHERE id = ?", id);
      if (c.role === "member") s.send(demo, c.creditor, "decline", { tag: c.out_tag }, now);
    });
  }

  // ---- What partners can send. Each runs inside one transaction. ----

  receive(message, envelope, now) {
    const { demo, from, type, body } = message;
    if (type === "search") return this.onSearch(demo, from, body, now);
    if (!isId(body.tag)) return;
    if (type === "promise") return this.onPromise(demo, from, body, envelope, now);
    if (type === "release") return this.onRelease(demo, from, body, envelope, now);
    if (type === "receipt") return this.onReceipt(demo, from, body, envelope, now);
    if (type === "late") return this.onLate(demo, from, body);
    if (type === "decline") return this.onDecline(demo, from, body, now);
  }

  onSearch(demo, from, { search, tag: inTag, max, firms }, now) {
    const s = this.store;
    if (!isId(search) || !isId(inTag) || !isAmount(max) || !Number.isInteger(firms) || firms < 1 || firms > MAX_FIRMS) return;
    const limit = Math.min(max, s.available(demo, "owed", from));
    if (limit <= 0) return;

    const own = s.get("SELECT * FROM searches WHERE id = ? AND demo = ?", search, demo);
    if (own) return this.onCircleFound(demo, from, own, { inTag, limit, firms }, now);

    // Passing on only a larger amount than before stops a search going round for ever.
    const best = s.get("SELECT max(max) AS best FROM routes WHERE demo = ? AND search = ?", demo, search).best;
    if (firms >= MAX_FIRMS || (best ?? 0) >= limit) return;
    for (const creditor of this.partners) {
      const next = Math.min(limit, s.available(demo, "owe", creditor));
      if (next <= 0) continue;
      const outTag = tag();
      s.run("INSERT INTO routes VALUES (?, ?, ?, ?, ?, ?, ?, ?)", outTag, demo, search, inTag, from, creditor, next, now);
      s.send(demo, creditor, "search", { search, tag: outTag, max: next, firms: firms + 1 }, now);
    }
  }

  onCircleFound(demo, debtor, own, { inTag, limit, firms }, now) {
    const s = this.store;
    if (firms < 2) return;
    const amount = Math.min(limit, s.available(demo, "owe", own.creditor));
    if (amount <= 0) return;
    const latest = s.get("SELECT batch FROM searches WHERE demo = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", demo);
    if (latest.batch !== own.batch) return;
    const current = s.get("SELECT * FROM circles WHERE demo = ? AND batch = ?", demo, own.batch);
    if (current && (current.owed !== "none" || current.ending || current.amount * current.firms >= amount * firms)) return;
    if (current) s.run("DELETE FROM circles WHERE id = ?", current.id);
    s.run(`INSERT INTO circles (id, demo, role, batch, amount, firms, debtor, creditor, in_tag, out_tag, owe, owed, created_at)
           VALUES (?, ?, 'starter', ?, ?, ?, ?, ?, ?, ?, 'none', 'none', ?)`,
      randomUUID(), demo, own.batch, amount, firms, debtor, own.creditor, inTag, own.out_tag, now);
  }

  onPromise(demo, from, { tag: outTag, amount, lock, deadline }, envelope, now) {
    const s = this.store;
    if (!isAmount(amount) || !isId(lock) || !Number.isSafeInteger(deadline)) return;
    const c = s.get("SELECT * FROM circles WHERE demo = ? AND out_tag = ? AND creditor = ?", demo, outTag, from);
    if (c?.role === "starter") {
      // Every promise is in place. Reveal the secret only if there is still time to use it.
      if (c.owe !== "expected" || c.lock !== lock || c.amount !== amount || deadline - this.graceMs / 2 <= now) return;
      s.run("UPDATE circles SET owe = 'claimed', owe_deadline = ?, promise = ? WHERE id = ?", deadline, JSON.stringify(envelope), c.id);
      s.send(demo, from, "release", { tag: outTag, secret: c.secret }, now);
      return;
    }
    if (c) return;
    const route = s.get("SELECT * FROM routes WHERE demo = ? AND out_tag = ? AND creditor = ?", demo, outTag, from);
    if (!route) return;
    const possible = amount <= route.max && amount <= s.available(demo, "owe", from)
      && amount <= s.available(demo, "owed", route.debtor) && deadline - this.graceMs > now;
    if (!possible) return void s.send(demo, from, "decline", { tag: outTag }, now);
    s.run(`INSERT INTO circles (id, demo, role, amount, debtor, creditor, in_tag, out_tag, lock, promise, owe, owe_deadline, owed, created_at)
           VALUES (?, ?, 'member', ?, ?, ?, ?, ?, ?, ?, 'held', ?, 'none', ?)`,
      randomUUID(), demo, amount, route.debtor, from, route.in_tag, outTag, lock, JSON.stringify(envelope), deadline, now);
  }

  onRelease(demo, from, { tag: inTag, secret }, envelope, now) {
    const s = this.store;
    const c = s.get("SELECT * FROM circles WHERE demo = ? AND in_tag = ? AND debtor = ? AND lock IS NOT NULL", demo, inTag, from);
    if (!c || !isId(secret) || hash(secret) !== c.lock || c.owed === "cut") return;
    if (c.owed !== "promised" || now > c.owed_deadline) return void s.send(demo, from, "late", { tag: inTag }, now);
    s.run("UPDATE circles SET owed = 'cut', secret = ? WHERE id = ?", secret, c.id);
    this.record(c, "owed", from, envelope, now);
    s.send(demo, from, "receipt", { tag: inTag, amount: c.amount }, now);
    if (c.owe === "held") {
      s.run("UPDATE circles SET owe = 'claimed' WHERE id = ?", c.id);
      s.send(demo, c.creditor, "release", { tag: c.out_tag, secret }, now);
    }
  }

  onReceipt(demo, from, { tag: outTag, amount }, envelope, now) {
    const s = this.store;
    const c = s.get("SELECT * FROM circles WHERE demo = ? AND out_tag = ? AND creditor = ? AND owe = 'claimed'", demo, outTag, from);
    if (!c || amount !== c.amount) return;
    s.run("UPDATE circles SET owe = 'cut' WHERE id = ?", c.id);
    this.record(c, "owe", from, envelope, now);
  }

  onLate(demo, from, { tag: outTag }) {
    this.store.run("UPDATE circles SET owe = 'void', ending = 'ran out of time' WHERE demo = ? AND out_tag = ? AND creditor = ? AND owe = 'claimed'", demo, outTag, from);
  }

  /** The debtor gives up our promise, so we can safely give up our own creditor's. */
  onDecline(demo, from, { tag: inTag }, now) {
    const s = this.store;
    const c = s.get("SELECT * FROM circles WHERE demo = ? AND in_tag = ? AND debtor = ? AND owed = 'promised' AND owe IN ('expected','held')", demo, inTag, from);
    if (!c) return;
    s.run("UPDATE circles SET owe = 'void', owed = 'void', ending = 'declined' WHERE id = ?", c.id);
    if (c.role === "member") s.send(demo, c.creditor, "decline", { tag: c.out_tag }, now);
  }

  record(c, direction, partner, envelope, now) {
    this.store.run("INSERT INTO receipts VALUES (?, ?, ?, ?, ?, ?, ?)", c.demo, c.id, direction, partner, c.amount, JSON.stringify(envelope), now);
  }

  /** Free anything promised to a circle that never finished. */
  expire(now) {
    const s = this.store;
    s.tx(() => {
      s.run("UPDATE circles SET owed = 'void', owe = CASE WHEN owe = 'expected' THEN 'void' ELSE owe END, ending = coalesce(ending, 'ran out of time') WHERE owed = 'promised' AND owed_deadline < ? AND owe <> 'claimed' AND owe <> 'cut'", now);
      s.run("UPDATE circles SET owed = 'void', ending = 'ran out of time' WHERE owed = 'promised' AND owed_deadline < ? AND owe IN ('claimed','cut')", now);
      s.run("UPDATE circles SET owe = 'void', owed = CASE WHEN owed = 'none' THEN 'void' ELSE owed END, ending = coalesce(ending, 'ran out of time') WHERE owe = 'held' AND owe_deadline < ?", now);
    });
  }
}

/** One word for where a circle has got to. */
export function phase(c) {
  if (c.owe === "cut" && c.owed === "cut") return "done";
  if (c.ending) return "ended";
  if (c.owe === "cut" || c.owe === "claimed" || c.owed === "cut") return "finishing";
  if (c.owed === "promised") return "waiting";
  return "offer";
}
