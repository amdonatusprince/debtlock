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
const SKEW = 60 * 1000; // How far apart two businesses' clocks may be.
const MAX_ROUTES = 300; // Searches one partner may pass through a set of books in an hour.
const BETTER_OFFER_MS = 1000; // A larger circle can still arrive just after the first.
const tag = () => randomBytes(18).toString("base64url");
const hash = (secret) => createHash("sha256").update(secret).digest("base64url");

export class Refused extends Error {}

export class Circles {
  /** sign and check are for slips: what each side signs when a debt is cut. */
  constructor(store, partners, { sign, check, graceMs = 60 * 60 * 1000, approveMs = 24 * 60 * 60 * 1000 } = {}) {
    this.store = store;
    this.known = partners;
    this.sign = sign;
    this.check = check;
    this.graceMs = graceMs;
    this.approveMs = approveMs;
  }

  // ---- What the owner can do ----

  search(books, now) {
    const s = this.store;
    return s.tx(() => {
      if (s.get("SELECT 1 FROM circles WHERE books = ? AND ending IS NULL AND (owe IN ('expected','held') OR owed = 'promised' OR (owe = 'claimed' AND owe_deadline > ?))", books, now)) {
        throw new Refused("Finish the offer you already have first.");
      }
      s.run("DELETE FROM circles WHERE books = ? AND role = 'starter' AND owed = 'none' AND ending IS NULL", books);
      const batch = randomUUID();
      let sent = 0;
      for (const creditor of Object.keys(this.known)) {
        const max = s.available(books, "owe", creditor);
        if (max <= 0) continue;
        const id = tag(), outTag = tag();
        s.run("INSERT INTO searches VALUES (?, ?, ?, ?, ?, ?)", id, books, batch, creditor, outTag, now);
        s.send(books, creditor, "search", { search: id, tag: outTag, max, firms: 1 }, now);
        sent += 1;
      }
      if (!sent) throw new Refused("You have no confirmed debts to clear.");
      return batch;
    });
  }

  /** The owner's own rule: approve offers up to this amount without asking. 0 means always ask. */
  setRule(books, upTo, now) {
    if (upTo !== 0 && !isAmount(upTo)) throw new Refused("Enter an amount between £0.01 and £1,000,000.");
    if (upTo === 0) this.store.run("DELETE FROM rules WHERE books = ?", books);
    else this.store.run("INSERT INTO rules VALUES (?, ?, ?) ON CONFLICT (books) DO UPDATE SET up_to = excluded.up_to, set_at = excluded.set_at", books, upTo, now);
  }
  rule(books) { return this.store.get("SELECT up_to FROM rules WHERE books = ?", books)?.up_to ?? 0; }

  /** Approve what owners' rules allow. An offer made before the rule was saved still waits for its owner. */
  applyRules(now) {
    const offers = this.store.all(`SELECT c.id, c.books, c.amount FROM circles c JOIN rules r ON r.books = c.books
      WHERE c.owed = 'none' AND c.ending IS NULL AND c.amount <= r.up_to AND c.created_at >= r.set_at
        AND (c.role = 'member' OR c.created_at <= ?)`, now - BETTER_OFFER_MS);
    for (const { id, books, amount } of offers) {
      try { this.approve(books, id, amount, now, true); } catch (error) {
        if (!(error instanceof Refused)) throw error; // The debts changed, so it stays with the owner.
      }
    }
  }

  approve(books, id, amount, now, byRule = false) {
    const s = this.store;
    s.tx(() => {
      const c = s.get("SELECT * FROM circles WHERE id = ? AND books = ?", id, books);
      if (!c || c.owed !== "none" || c.ending) throw new Refused("This offer is no longer open.");
      if (c.amount !== amount) throw new Refused("This offer has changed. Check the new amount.");
      if (s.available(books, "owed", c.debtor, id) < c.amount || s.available(books, "owe", c.creditor, id) < c.amount) {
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
      s.run("UPDATE circles SET lock = ?, secret = ?, owe = ?, owed = 'promised', owed_deadline = ?, by_rule = ? WHERE id = ?",
        lock, secret, c.role === "starter" ? "expected" : "held", deadline, byRule ? 1 : 0, id);
      s.send(books, c.debtor, "promise", { tag: c.in_tag, amount: c.amount, lock, deadline }, now);
    });
  }

  decline(books, id, now) {
    const s = this.store;
    s.tx(() => {
      const c = s.get("SELECT * FROM circles WHERE id = ? AND books = ?", id, books);
      if (!c || c.owed !== "none" || c.ending) throw new Refused("This offer is no longer open.");
      s.run("UPDATE circles SET owe = 'void', owed = 'void', ending = 'you declined' WHERE id = ?", id);
      if (c.role === "member") s.send(books, c.creditor, "decline", { tag: c.out_tag }, now);
    });
  }

  // ---- What partners can send. Each runs inside one transaction. ----

  receive(message, envelope, now) {
    const { books, from, type, body } = message;
    if (type === "search") return this.onSearch(books, from, body, now);
    if (!isId(body.tag)) return;
    if (type === "promise") return this.onPromise(books, from, body, envelope, now);
    if (type === "release") return this.onRelease(books, from, body, envelope, now);
    if (type === "receipt") return this.onReceipt(books, from, body, envelope, now);
    if (type === "late") return this.onLate(books, from, body, now);
    if (type === "decline") return this.onDecline(books, from, body, now);
  }

  onSearch(books, from, { search, tag: inTag, max, firms }, now) {
    const s = this.store;
    if (!isId(search) || !isId(inTag) || !isAmount(max) || !Number.isInteger(firms) || firms < 1 || firms > MAX_FIRMS) return;
    const limit = Math.min(max, s.available(books, "owed", from));
    if (limit <= 0) return;

    const own = s.get("SELECT * FROM searches WHERE id = ? AND books = ?", search, books);
    if (own) return this.onCircleFound(books, from, own, { inTag, limit, firms }, now);

    // Passing on only a larger amount than before stops a search going round for ever.
    const best = s.get("SELECT max(max) AS best FROM routes WHERE books = ? AND search = ?", books, search).best;
    if (firms >= MAX_FIRMS || (best ?? 0) >= limit) return;
    if (s.get("SELECT count(*) AS n FROM routes WHERE books = ? AND debtor = ? AND created_at > ?", books, from, now - 60 * 60 * 1000).n >= MAX_ROUTES) return;
    for (const creditor of Object.keys(this.known)) {
      const next = Math.min(limit, s.available(books, "owe", creditor));
      if (next <= 0) continue;
      const outTag = tag();
      s.run("INSERT INTO routes VALUES (?, ?, ?, ?, ?, ?, ?, ?)", outTag, books, search, inTag, from, creditor, next, now);
      s.send(books, creditor, "search", { search, tag: outTag, max: next, firms: firms + 1 }, now);
    }
  }

  onCircleFound(books, debtor, own, { inTag, limit, firms }, now) {
    const s = this.store;
    if (firms < 2) return;
    const amount = Math.min(limit, s.available(books, "owe", own.creditor));
    if (amount <= 0) return;
    const latest = s.get("SELECT batch FROM searches WHERE books = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", books);
    if (latest.batch !== own.batch) return;
    const current = s.get("SELECT * FROM circles WHERE books = ? AND batch = ?", books, own.batch);
    if (current && (current.owed !== "none" || current.ending || current.amount * current.firms >= amount * firms)) return;
    if (current) s.run("DELETE FROM circles WHERE id = ?", current.id);
    s.run(`INSERT INTO circles (id, books, role, batch, amount, firms, debtor, creditor, in_tag, out_tag, owe, owed, created_at)
           VALUES (?, ?, 'starter', ?, ?, ?, ?, ?, ?, ?, 'none', 'none', ?)`,
      randomUUID(), books, own.batch, amount, firms, debtor, own.creditor, inTag, own.out_tag, now);
  }

  onPromise(books, from, { tag: outTag, amount, lock, deadline }, envelope, now) {
    const s = this.store;
    // Nobody may ask us to hold a debt for longer than the longest circle needs.
    const longest = now + this.approveMs + MAX_FIRMS * this.graceMs + SKEW;
    if (!isAmount(amount) || !isId(lock) || !Number.isSafeInteger(deadline) || deadline > longest) return;
    const c = s.get("SELECT * FROM circles WHERE books = ? AND out_tag = ? AND creditor = ?", books, outTag, from);
    if (c?.role === "starter") {
      // Every promise is in place. Reveal the secret only if there is still time to use it.
      if (c.owe !== "expected" || c.lock !== lock || c.amount !== amount || deadline - this.graceMs / 2 <= now) return;
      s.run("UPDATE circles SET owe = 'claimed', owe_deadline = ?, promise = ? WHERE id = ?", deadline, JSON.stringify(envelope), c.id);
      s.send(books, from, "release", { tag: outTag, secret: c.secret, slip: this.owedSlip({ ...c, books }, now) }, now);
      return;
    }
    if (c) return;
    const route = s.get("SELECT * FROM routes WHERE books = ? AND out_tag = ? AND creditor = ?", books, outTag, from);
    if (!route) return;
    const possible = amount <= route.max && amount <= s.available(books, "owe", from)
      && amount <= s.available(books, "owed", route.debtor) && deadline - this.graceMs > now;
    if (!possible) return void s.send(books, from, "decline", { tag: outTag }, now);
    s.run(`INSERT INTO circles (id, books, role, amount, debtor, creditor, in_tag, out_tag, lock, promise, owe, owe_deadline, owed, created_at)
           VALUES (?, ?, 'member', ?, ?, ?, ?, ?, ?, ?, 'held', ?, 'none', ?)`,
      randomUUID(), books, amount, route.debtor, from, route.in_tag, outTag, lock, JSON.stringify(envelope), deadline, now);
  }

  /** Our signature that a creditor cut what we owe. */
  owedSlip(c, now) {
    return this.sign({ creditor: c.creditor, amount: c.amount, left: this.store.balance(c.books, "owe", c.creditor) - c.amount, circle: c.lock }, now);
  }

  onRelease(books, from, { tag: inTag, secret, slip }, envelope, now) {
    const s = this.store;
    const c = s.get("SELECT * FROM circles WHERE books = ? AND in_tag = ? AND debtor = ? AND lock IS NOT NULL", books, inTag, from);
    if (!c || !isId(secret) || hash(secret) !== c.lock || c.owed === "cut") return;
    if (c.owed !== "promised" || now > c.owed_deadline) return void s.send(books, from, "late", { tag: inTag }, now);
    if (!this.check(slip, { by: from, debtor: from, amount: c.amount, circle: c.lock })) return;
    s.run("UPDATE circles SET owed = 'cut', secret = ? WHERE id = ?", secret, c.id);
    this.record(c, "owed", from, envelope, slip, now);
    const ours = this.sign({ debtor: from, amount: c.amount, left: s.balance(books, "owed", from), circle: c.lock }, now);
    s.send(books, from, "receipt", { tag: inTag, amount: c.amount, slip: ours }, now);
    if (c.owe === "held") {
      s.run("UPDATE circles SET owe = 'claimed' WHERE id = ?", c.id);
      s.send(books, c.creditor, "release", { tag: c.out_tag, secret, slip: this.owedSlip(c, now) }, now);
    }
  }

  onReceipt(books, from, { tag: outTag, amount, slip }, envelope, now) {
    const s = this.store;
    const c = s.get("SELECT * FROM circles WHERE books = ? AND out_tag = ? AND creditor = ? AND owe = 'claimed'", books, outTag, from);
    if (!c || amount !== c.amount || !this.check(slip, { by: from, creditor: from, amount, circle: c.lock })) return;
    s.run("UPDATE circles SET owe = 'cut' WHERE id = ?", c.id);
    this.record(c, "owe", from, envelope, slip, now);
  }

  /** Only true once the time they signed for has passed. Said any earlier, their promise still stands. */
  onLate(books, from, { tag: outTag }, now) {
    this.store.run("UPDATE circles SET owe = 'void', ending = 'ran out of time' WHERE books = ? AND out_tag = ? AND creditor = ? AND owe = 'claimed' AND owe_deadline <= ?", books, outTag, from, now + SKEW);
  }

  /** The debtor gives up our promise, so we can safely give up our own creditor's. */
  onDecline(books, from, { tag: inTag }, now) {
    const s = this.store;
    const c = s.get("SELECT * FROM circles WHERE books = ? AND in_tag = ? AND debtor = ? AND owed = 'promised' AND owe IN ('expected','held')", books, inTag, from);
    if (!c) return;
    s.run("UPDATE circles SET owe = 'void', owed = 'void', ending = 'declined' WHERE id = ?", c.id);
    if (c.role === "member") s.send(books, c.creditor, "decline", { tag: c.out_tag }, now);
  }

  record(c, direction, partner, envelope, slip, now) {
    this.store.run("INSERT INTO receipts (books, circle, direction, partner, amount, proof, slip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      c.books, c.id, direction, partner, c.amount, JSON.stringify(envelope), JSON.stringify({ payload: slip.payload, signature: slip.signature }), now);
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
