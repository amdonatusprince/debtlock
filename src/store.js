// One business's private database. Amounts are whole pence.
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS demos (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, demo TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS debts (
  demo TEXT NOT NULL, id TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('owe','owed')),
  partner TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('confirmed','to_confirm','waiting','refused')),
  created_at INTEGER NOT NULL, PRIMARY KEY (demo, id));
CREATE TABLE IF NOT EXISTS receipts (
  demo TEXT NOT NULL, circle TEXT NOT NULL, direction TEXT NOT NULL, partner TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0), proof TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (demo, circle, direction));
CREATE TABLE IF NOT EXISTS searches (
  id TEXT PRIMARY KEY, demo TEXT NOT NULL, batch TEXT NOT NULL, creditor TEXT NOT NULL,
  out_tag TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS routes (
  out_tag TEXT PRIMARY KEY, demo TEXT NOT NULL, search TEXT NOT NULL, in_tag TEXT NOT NULL,
  debtor TEXT NOT NULL, creditor TEXT NOT NULL, max INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS routes_search ON routes (demo, search);
CREATE TABLE IF NOT EXISTS circles (
  id TEXT PRIMARY KEY, demo TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('starter','member')),
  batch TEXT, amount INTEGER NOT NULL CHECK (amount > 0), firms INTEGER,
  debtor TEXT NOT NULL, creditor TEXT NOT NULL, in_tag TEXT NOT NULL, out_tag TEXT NOT NULL,
  lock TEXT, secret TEXT, promise TEXT,
  owe TEXT NOT NULL, owe_deadline INTEGER, owed TEXT NOT NULL, owed_deadline INTEGER,
  ending TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS circles_demo ON circles (demo, created_at);
CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, demo TEXT NOT NULL, partner TEXT NOT NULL,
  type TEXT NOT NULL, body TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
`;

export const DEMO_LIFE = 3 * 24 * 60 * 60 * 1000;
const MAX_DEMOS = 5000;

export class Store {
  constructor(file, seedDebts) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;");
    this.db.exec(SCHEMA);
    this.seedDebts = seedDebts;
    this.statements = new Map();
    this.depth = 0;
  }

  prepare(sql) {
    let statement = this.statements.get(sql);
    if (!statement) this.statements.set(sql, (statement = this.db.prepare(sql)));
    return statement;
  }
  get(sql, ...values) { return this.prepare(sql).get(...values); }
  all(sql, ...values) { return this.prepare(sql).all(...values); }
  run(sql, ...values) { return this.prepare(sql).run(...values).changes; }

  /** Run fn all-or-nothing. */
  tx(fn) {
    if (this.depth) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.depth = 0;
    }
  }

  /** Give a demo its own fresh copy of the sample debts. Returns false when the site is full. */
  openDemo(demo, now) {
    return this.tx(() => {
      if (this.get("SELECT 1 FROM demos WHERE id = ?", demo)) return true;
      if (this.get("SELECT count(*) AS n FROM demos").n >= MAX_DEMOS) return false;
      this.run("INSERT INTO demos VALUES (?, ?)", demo, now);
      for (const debt of this.seedDebts) {
        this.run("INSERT INTO debts VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?)",
          demo, debt.id, debt.direction, debt.partner, debt.amount, debt.reason, now);
      }
      return true;
    });
  }

  /** What is still owed between this business and a partner, after everything cancelled. */
  balance(demo, direction, partner) {
    const { total } = this.get(
      "SELECT coalesce(sum(amount), 0) AS total FROM debts WHERE demo = ? AND direction = ? AND partner = ? AND status = 'confirmed'",
      demo, direction, partner);
    const { cut } = this.get(
      "SELECT coalesce(sum(amount), 0) AS cut FROM receipts WHERE demo = ? AND direction = ? AND partner = ?",
      demo, direction, partner);
    return total - cut;
  }

  /** The balance less anything already promised to another circle. */
  available(demo, direction, partner, exceptCircle = "") {
    const held = direction === "owe"
      ? this.get("SELECT coalesce(sum(amount), 0) AS n FROM circles WHERE demo = ? AND creditor = ? AND id <> ? AND owe IN ('expected','held','claimed')", demo, partner, exceptCircle).n
      : this.get("SELECT coalesce(sum(amount), 0) AS n FROM circles WHERE demo = ? AND debtor = ? AND id <> ? AND owed = 'promised'", demo, partner, exceptCircle).n;
    return this.balance(demo, direction, partner) - held;
  }

  /** Queue a message in the same transaction as the change that caused it. */
  send(demo, partner, type, body, now) {
    this.run("INSERT INTO outbox (id, demo, partner, type, body, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      randomUUID(), demo, partner, type, JSON.stringify(body), now, now);
  }

  clean(now) {
    const old = now - DEMO_LIFE;
    this.tx(() => {
      for (const table of ["sessions", "debts", "receipts", "searches", "routes", "circles", "outbox"]) {
        this.run(`DELETE FROM ${table} WHERE demo IN (SELECT id FROM demos WHERE created_at < ?)`, old);
      }
      this.run("DELETE FROM demos WHERE created_at < ?", old);
      this.run("DELETE FROM seen WHERE at < ?", old - DEMO_LIFE);
    });
  }

  close() { this.db.close(); }
}
