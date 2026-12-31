// What a dishonest or broken trading partner can't do.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { Circles, phase } from "../src/circle.js";
import { Store } from "../src/store.js";
import { town, until } from "./helpers.js";

const HOUR = 60 * 60 * 1000;
const id = () => randomBytes(24).toString("base64url");
const folder = mkdtempSync(join(tmpdir(), "debtlock-partner-"));
let t, p;
before(async () => { t = await town(4340); p = await t.owners(); });
after(async () => { await t.stop(); rmSync(folder, { recursive: true, force: true }); });

/** One business's own books, with a debt on each side of it. */
function alone(name) {
  const store = new Store(join(folder, `${name}.db`)), books = id(), now = Date.now();
  store.openBooks(books, now);
  for (const [direction, partner] of [["owe", "miller"], ["owed", "caterer"]]) {
    store.run("INSERT INTO debts (books, id, direction, partner, amount, reason, status, created_at) VALUES (?, ?, ?, ?, 5000, 'x', 'confirmed', ?)", books, id(), direction, partner, now);
  }
  const circles = new Circles(store, { miller: {}, caterer: {} }, { sign: () => ({}), check: () => true });
  return { store, books, now, circles, tell: (from, type, body, at = now) => circles.receive({ books, from, type, body }, {}, at) };
}

test("what partners know a set of books by doesn't open them", async () => {
  for (const partner of ["miller", "caterer"]) {
    for (const { id: known } of t.read(partner, "SELECT id FROM books")) {
      const thief = await t.owner("bakery", known);
      assert.deepEqual(await thief.totals(), [0, 0]);
      const reply = await fetch(`${p.bakery.site}/api/state`, { headers: { Cookie: p.bakery.cookie.replace(p.bakery.key, known) } });
      assert.deepEqual(await reply.json(), { open: false });
    }
  }
  for (const who of ["bakery", "miller"]) {
    for (const table of ["books", "sessions", "outbox", "debts"]) assert.ok(!JSON.stringify(t.read(who, `SELECT * FROM ${table}`)).includes(p.bakery.key), "the owner's key is never stored");
  }
  assert.equal((await p.bakery.state()).books, null, "without Debtlock's page, links never carry the key");
});

test("a partner can't take the secret and then say it came late", () => {
  const { store, books, now, tell } = alone("late");
  const tag = id();
  store.run(`INSERT INTO circles (id, books, role, amount, debtor, creditor, in_tag, out_tag, lock, owe, owe_deadline, owed, owed_deadline, created_at)
    VALUES ('c', ?, 'starter', 5000, 'caterer', 'miller', ?, ?, ?, 'claimed', ?, 'promised', ?, ?)`, books, id(), tag, id(), now + HOUR, now + 2 * HOUR, now);
  tell("miller", "late", { tag });
  assert.equal(store.get("SELECT owe FROM circles").owe, "claimed", "their signed promise still stands");
  tell("miller", "late", { tag }, now + HOUR);
  assert.equal(store.get("SELECT owe FROM circles").owe, "void");
  store.close();
});

test("a partner that never finishes doesn't stop new searches", () => {
  const { store, books, now, circles } = alone("stuck");
  store.run("INSERT INTO debts (books, id, direction, partner, amount, reason, status, created_at) VALUES (?, ?, 'owe', 'miller', 700, 'x', 'confirmed', ?)", books, id(), now);
  store.run(`INSERT INTO circles (id, books, role, amount, debtor, creditor, in_tag, out_tag, lock, owe, owe_deadline, owed, owed_deadline, created_at)
    VALUES ('c', ?, 'starter', 5000, 'caterer', 'miller', ?, ?, ?, 'claimed', ?, 'cut', ?, ?)`, books, id(), id(), id(), now + HOUR, now + 2 * HOUR, now);
  assert.throws(() => circles.search(books, now), /Finish the offer/);
  circles.search(books, now + 2 * HOUR);
  assert.equal(JSON.parse(store.get("SELECT body FROM outbox").body).max, 700, "the unfinished amount stays set aside");
  store.close();
});

test("a partner can't hold a debt for longer than a circle needs, or flood a set of books", () => {
  const { store, books, now, tell } = alone("long");
  const tag = id(), offer = (deadline) => tell("miller", "promise", { tag, amount: 5000, lock: id(), deadline });
  store.run("INSERT INTO routes VALUES (?, ?, ?, ?, 'caterer', 'miller', 5000, ?)", tag, books, id(), id(), now);
  offer(now + 365 * 24 * HOUR);
  assert.equal(store.get("SELECT count(*) AS n FROM circles").n, 0);
  offer(now + 5 * HOUR);
  assert.equal(phase(store.get("SELECT * FROM circles")), "offer");
  for (let i = 0; i < 1000; i += 1) tell("caterer", "search", { search: id(), tag: id(), max: 5000, firms: 1 });
  assert.ok(store.get("SELECT count(*) AS n FROM routes").n <= 300);
  store.close();
});

test("records don't grow without end", () => {
  const { store, books, now } = alone("grow");
  for (let i = 0; i < 50; i += 1) store.addSession(id(), books, now + i);
  assert.equal(store.get("SELECT count(*) AS n FROM sessions").n, 20);
  store.tx(() => { for (let i = 0; i < 20_000; i += 1) store.run("INSERT INTO books VALUES (?, ?, ?)", `b${i}`, now, now); });
  assert.equal(store.openBooks(id(), now), false, "full");
  assert.equal(store.openBooks(id(), now + 2 * HOUR), true, "books nobody wrote in make room");
  assert.ok(store.get("SELECT 1 FROM books WHERE id = ?", books), "books with debts are never the ones removed");
  store.send(books, "miller", "search", {}, now);
  store.send(books, "miller", "release", {}, now);
  store.clean(now + HOUR);
  assert.deepEqual(store.all("SELECT type FROM outbox").map((r) => r.type), ["release"]);
  store.close();
});

test("a message a partner wrongly turns away is sent again", async () => {
  const { port } = t.address("miller");
  await t.kill("miller");
  let turnedAway = 0;
  const wrong = createServer((request, response) => { turnedAway += 1; request.resume(); response.writeHead(401); response.end(); });
  await new Promise((resolve) => wrong.listen(port, "127.0.0.1", resolve));
  await p.bakery.post("/api/debts", { partner: "miller", direction: "owe", amount: 1234, reason: "Sent while their clock was wrong" });
  await until(() => turnedAway > 0, "the message to be turned away");
  await new Promise((resolve) => { wrong.close(resolve); wrong.closeAllConnections(); });
  await t.start("miller");
  await until(async () => (await p.miller.state()).toConfirm.some((d) => d.amount === 1234), "the debt to arrive");
});

test("private files can only be read by the account that runs the business", () => {
  for (const name of ["ledger.db", "private-key.pem", "settings.json"]) assert.equal(statSync(join(t.data, "bakery", name)).mode & 0o077, 0, name);
});
