// One business's private database. Amounts are whole pence.
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, books TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS debts (
  books TEXT NOT NULL, id TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('owe','owed')),
  partner TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('confirmed','to_confirm','waiting','refused','dropped')),
  created_at INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', asked INTEGER, answer TEXT NOT NULL DEFAULT '',
  mine INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (books, id));
CREATE TABLE IF NOT EXISTS receipts (
  books TEXT NOT NULL, circle TEXT NOT NULL, direction TEXT NOT NULL, partner TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0), proof TEXT NOT NULL, created_at INTEGER NOT NULL,
  slip TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (books, circle, direction));
CREATE TABLE IF NOT EXISTS searches (
  id TEXT PRIMARY KEY, books TEXT NOT NULL, batch TEXT NOT NULL, creditor TEXT NOT NULL,
  out_tag TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS routes (
  out_tag TEXT PRIMARY KEY, books TEXT NOT NULL, search TEXT NOT NULL, in_tag TEXT NOT NULL,
  debtor TEXT NOT NULL, creditor TEXT NOT NULL, max INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS routes_search ON routes (books, search);
CREATE TABLE IF NOT EXISTS circles (
  id TEXT PRIMARY KEY, books TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('starter','member')),
  batch TEXT, amount INTEGER NOT NULL CHECK (amount > 0), firms INTEGER,
  debtor TEXT NOT NULL, creditor TEXT NOT NULL, in_tag TEXT NOT NULL, out_tag TEXT NOT NULL,
  lock TEXT, secret TEXT, promise TEXT,
  owe TEXT NOT NULL, owe_deadline INTEGER, owed TEXT NOT NULL, owed_deadline INTEGER,
  ending TEXT, created_at INTEGER NOT NULL, by_rule INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS circles_books ON circles (books, created_at);
CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, books TEXT NOT NULL, partner TEXT NOT NULL,
  type TEXT NOT NULL, body TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rules (books TEXT PRIMARY KEY, up_to INTEGER NOT NULL CHECK (up_to > 0), set_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ai_calls (day TEXT NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, who));
`;

const DAY = 24 * 60 * 60 * 1000;
export const KEEP = 180 * DAY;
const MAX_BOOKS = 20_000;

export class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;");
    this.db.exec(SCHEMA);
    // Columns added since the first databases were made.
    this.addColumn("circles", "by_rule", "INTEGER NOT NULL DEFAULT 0");
    this.addColumn("receipts", "slip", "TEXT NOT NULL DEFAULT ''");
    this.statements = new Map();
    this.depth = 0;
  }

  addColumn(table, name, type) {
    if (this.db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(name)) return;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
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

  /** Open a set of books, starting empty ones if they are new. Returns false when the service is full. */
  openBooks(books, now) {
    return this.tx(() => {
      if (this.touch(books, now)) return true;
      if (this.get("SELECT count(*) AS n FROM books").n >= MAX_BOOKS) return false;
      this.run("INSERT INTO books VALUES (?, ?, ?)", books, now, now);
      return true;
    });
  }

  /** Note that a set of books is in use, so it is kept. Returns false when there is no such set. */
  touch(books, now) {
    return this.run("UPDATE books SET used_at = max(used_at, ?) WHERE id = ?", now, books) > 0;
  }

  /** What is still owed between this business and a partner, after everything cancelled. */
  balance(books, direction, partner) {
    const { total } = this.get(
      "SELECT coalesce(sum(amount), 0) AS total FROM debts WHERE books = ? AND direction = ? AND partner = ? AND status = 'confirmed'",
      books, direction, partner);
    const { cut } = this.get(
      "SELECT coalesce(sum(amount), 0) AS cut FROM receipts WHERE books = ? AND direction = ? AND partner = ?",
      books, direction, partner);
    return total - cut;
  }

  /** The balance less anything already promised to another circle. */
  available(books, direction, partner, exceptCircle = "") {
    const held = direction === "owe"
      ? this.get("SELECT coalesce(sum(amount), 0) AS n FROM circles WHERE books = ? AND creditor = ? AND id <> ? AND owe IN ('expected','held','claimed')", books, partner, exceptCircle).n
      : this.get("SELECT coalesce(sum(amount), 0) AS n FROM circles WHERE books = ? AND debtor = ? AND id <> ? AND owed = 'promised'", books, partner, exceptCircle).n;
    return this.balance(books, direction, partner) - held;
  }

  /** Queue a message in the same transaction as the change that caused it. */
  send(books, partner, type, body, now) {
    this.run("INSERT INTO outbox (id, books, partner, type, body, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      randomUUID(), books, partner, type, JSON.stringify(body), now, now);
  }

  /** Count one AI call. Returns false once `limit` is reached for the day. */
  countCall(who, limit, now) {
    const day = new Date(now).toISOString().slice(0, 10);
    return this.run("INSERT INTO ai_calls VALUES (?, ?, 1) ON CONFLICT (day, who) DO UPDATE SET n = n + 1 WHERE n < ?", day, who, limit) > 0;
  }

  /** Remove books nobody has used for a long time, and ones opened but never written in. */
  clean(now) {
    this.tx(() => {
      const gone = this.all(`SELECT id FROM books WHERE used_at < ? OR (used_at < ?
        AND NOT EXISTS (SELECT 1 FROM debts WHERE debts.books = books.id))`, now - KEEP, now - 2 * DAY);
      for (const { id } of gone) {
        for (const table of ["sessions", "debts", "receipts", "searches", "routes", "circles", "outbox", "rules"]) this.run(`DELETE FROM ${table} WHERE books = ?`, id);
        this.run("DELETE FROM books WHERE id = ?", id);
      }
      this.run("DELETE FROM seen WHERE at < ?", now - DAY);
      this.run("DELETE FROM ai_calls WHERE day < ?", new Date(now - DAY).toISOString().slice(0, 10));
    });
  }

  close() { this.db.close(); }
}
