import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readSlip, signSlip } from "../src/receipts.js";
import { createHome } from "../src/home.js";
import { Store } from "../src/store.js";
import { town } from "./helpers.js";

const HOME = "http://127.0.0.1:4329";
let t, p;
before(async () => { t = await town(4320, { home: HOME }); p = await t.owners(); });
after(async () => { await t.stop(); });
const get = (person, circle, cookie = person.cookie) => fetch(`${person.site}/api/receipt?circle=${circle}`, { headers: { Cookie: cookie } });
const keyOf = (id) => fetch(`${t.address(id).site}/.well-known/debtlock.json`).then((r) => { assert.equal(r.headers.get("access-control-allow-origin"), "*"); return r.json(); }).then((d) => d.publicKey);

test("every owner gets a receipt signed by both neighbours", async () => {
  await p.bakery.post("/api/search");
  for (const id of ["bakery", "caterer", "haulier", "miller"]) await p[id].approve();
  const receipts = {};
  for (const [id, person] of Object.entries(p)) {
    const { circle } = await person.reach("done");
    receipts[id] = await (await get(person, circle.id)).json();
  }
  assert.deepEqual(receipts.bakery.sides.map((s) => [s.direction, s.name, s.before, s.after]), [["owe", "Hollin Mill", 90000, 25000], ["owed", "Long Table Catering", 80000, 15000]]);
  assert.equal(new Set(Object.values(receipts).map((r) => r.reference)).size, 1, "one reference for the whole circle");
  for (const [id, receipt] of Object.entries(receipts)) {
    assert.equal(receipt.complete, true);
    assert.ok(receipt.sides.every((s) => s.signedAt));
    for (const secret of [p.bakery.key, p.bakery.books]) assert.ok(!JSON.stringify(receipt).includes(secret), "a receipt can be shared without opening the books");
    for (const slip of receipt.file.slips) {
      const facts = JSON.parse(slip.payload);
      assert.notEqual(facts.by, id, "signed by the other side, not by its owner");
      const key = await keyOf(facts.by);
      assert.ok(readSlip(slip, key, facts));
      assert.equal(readSlip({ ...slip, payload: slip.payload.replace("65000", "99000") }, key, { ...facts, amount: 99000 }), null, "a changed amount fails");
      assert.equal(readSlip(slip, await keyOf(id), facts), null, "another business's key fails");
    }
  }
});

test("a receipt opens only for its own owner", async () => {
  const { circle } = await p.bakery.state();
  assert.equal((await get(p.bakery, circle.id, "")).status, 401);
  assert.equal((await get(await t.owner("bakery"), circle.id)).status, 404);
  assert.equal((await get(p.miller, circle.id)).status, 404);
  assert.equal((await get(p.bakery, "' OR 1=1 --")).status, 404);
});

test("a slip counts only if it says exactly what was agreed", () => {
  const [key, facts] = [readFileSync(join(t.data, "miller", "private-key.pem"), "utf8"), { by: "miller", debtor: "bakery", creditor: "miller", amount: 100, circle: "c".repeat(43) }];
  const { publicKey } = JSON.parse(readFileSync(join(t.data, "miller", "settings.json"), "utf8"));
  assert.ok(readSlip(signSlip(key, { ...facts, left: 0 }, 1), publicKey, facts));
  for (const wrong of [{ left: -1 }, { left: "0" }, { amount: 99, left: 0 }, { debtor: "caterer", left: 0 }, { circle: "d".repeat(43), left: 0 }]) {
    assert.equal(readSlip(signSlip(key, { ...facts, ...wrong }, 1), publicKey, facts), null);
  }
  for (const junk of [null, {}, { payload: "x", signature: 1 }, { payload: "null", signature: "" }]) assert.equal(readSlip(junk, publicKey, facts), null);
});

test("only Debtlock's own page can watch, and it can only look", async () => {
  const watch = (origin, body = { books: p.bakery.key }, method = "POST") => fetch(`${p.bakery.site}/api/watch`, { method, headers: { Origin: origin, "Content-Type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
  const reply = await watch(HOME);
  assert.equal(reply.headers.get("access-control-allow-origin"), HOME);
  const seen = await reply.json();
  assert.deepEqual(seen.owe, { miller: 25000, caterer: 0 });
  assert.ok(!/flour|cakes/i.test(JSON.stringify(seen)), "no reasons or notes");
  assert.equal((await watch("https://elsewhere.example")).headers.get("access-control-allow-origin"), null);
  assert.notEqual((await watch("https://elsewhere.example")).status, 200);
  assert.equal((await watch(HOME, { books: "short" })).status, 400);
  assert.deepEqual((await (await watch(HOME, { books: "x".repeat(32) })).json()).owe, { miller: 0, caterer: 0 }, "unknown books are simply empty");
  assert.equal((await watch(HOME, {}, "OPTIONS")).status, 204);
  const act = await fetch(`${p.bakery.site}/api/search`, { method: "POST", headers: { Origin: HOME, "Content-Type": "application/json", Cookie: p.bakery.cookie }, body: "{}" });
  assert.equal(act.status, 403);
});

test("Debtlock's own site serves its pages and nothing else", async () => {
  const home = createHome({ site: HOME, businesses: [{ id: "a", name: "A", site: "https://a.example" }] });
  await home.listen(4329, "127.0.0.1");
  try {
    const page = await fetch(HOME);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /connect-src 'self' https:\/\/a\.example https:\/\/api\.otari\.ai/);
    assert.ok(!(await page.text()).includes("{{"));
    for (const path of ["/nowhere", "/..%2f.env", "/../.env", "/%2e%2e/package.json"]) assert.equal((await fetch(HOME + path)).status, 404);
    assert.equal((await fetch(HOME, { method: "POST" })).status, 405);
  } finally { await home.close(); }
});

test("a database from before receipts were signed still opens", () => {
  const file = join(t.data, "old.db");
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE circles (id TEXT, books TEXT, created_at INTEGER); CREATE TABLE receipts (books TEXT, circle TEXT, direction TEXT); INSERT INTO receipts VALUES ('b', 'c', 'owe');");
  old.close();
  const store = new Store(file);
  assert.equal(store.get("SELECT slip FROM receipts").slip, "");
  store.close();
});
