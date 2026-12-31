import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { seal } from "../src/messages.js";
import { town, totals, sleep, BEFORE } from "./helpers.js";

let t, p, millerKey;
const id = () => randomBytes(18).toString("base64url");
const deliver = (to, envelope) => fetch(`${t.address(to).peer}/peer/message`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(envelope) }).then((r) => r.status);
const debt = (extra = {}) => ({ id: randomUUID(), books: p.bakery.books, from: "miller", to: "bakery", type: "debt", body: { id: id(), direction: "owe", amount: 100, reason: "Test" }, ...extra });

before(async () => {
  t = await town(4240);
  p = await t.owners();
  millerKey = readFileSync(join(t.data, "miller", "private-key.pem"), "utf8");
});
after(async () => { await t.stop(); });

test("forged, altered, misdirected and stale messages are refused", async () => {
  const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
  assert.equal(await deliver("bakery", seal(other, debt(), Date.now())), 401);
  const altered = seal(millerKey, debt(), Date.now());
  altered.payload = altered.payload.replace('"amount":100', '"amount":999');
  assert.equal(await deliver("bakery", altered), 401);
  assert.equal(await deliver("haulier", seal(millerKey, debt(), Date.now())), 401);
  assert.equal(await deliver("bakery", seal(millerKey, debt(), Date.now() - 10 * 60_000)), 401);
  assert.equal(await deliver("bakery", seal(millerKey, debt(), Date.now() + 10 * 60_000)), 401);
  assert.equal(await deliver("bakery", seal(millerKey, debt({ from: "haulier" }), Date.now())), 401);
  assert.equal(await deliver("bakery", seal(millerKey, debt({ from: "__proto__" }), Date.now())), 401);
  for (const junk of [{}, { payload: "x", signature: "y" }, { payload: "null", signature: "" }]) assert.equal(await deliver("bakery", junk), 401);
  assert.equal((await p.bakery.state()).toConfirm.length, 0);
});

test("a repeated message works once", async () => {
  const envelope = seal(millerKey, debt(), Date.now());
  assert.equal(await deliver("bakery", envelope), 200);
  assert.equal(await deliver("bakery", envelope), 200);
  assert.equal((await p.bakery.state()).toConfirm.length, 1);
});

test("a dishonest partner can't cancel, inflate or unlock anything", async () => {
  await p.bakery.post("/api/search");
  await p.bakery.approve();
  await p.caterer.approve();
  await p.haulier.approve();
  await p.miller.reach("offer");
  const send = (type, body) => deliver("bakery", seal(millerKey, { id: randomUUID(), books: p.bakery.books, from: "miller", to: "bakery", type, body }, Date.now()));
  const [c] = t.read("miller", "SELECT * FROM circles WHERE books = ?", p.bakery.books);
  const later = Date.now() + 1e8;
  await send("promise", { tag: c.in_tag, amount: 1, lock: c.lock, deadline: later });
  await send("promise", { tag: c.in_tag, amount: c.amount, lock: id() + id(), deadline: later });
  await send("promise", { tag: c.in_tag, amount: c.amount, lock: c.lock, deadline: Date.now() + 1000 });
  await send("release", { tag: c.in_tag, secret: id() });
  await send("receipt", { tag: c.in_tag, amount: c.amount });
  await send("receipt", { tag: c.in_tag, amount: c.amount, slip: { payload: "{}", signature: "x" } });
  await send("search", { search: id(), tag: id(), max: -5, firms: 1 });
  await send("search", { search: id(), tag: id(), max: 1e300, firms: "4" });
  await sleep(200);
  assert.equal((await p.bakery.state()).circle.phase, "waiting");
  assert.deepEqual(await totals(p), BEFORE);
  assert.equal(t.read("miller", "SELECT secret FROM circles WHERE books = ?", p.bakery.books)[0].secret, null, "the secret stays with the starter");
});

test("one visitor can't read or change another's books", async () => {
  const site = p.bakery.site;
  const stranger = await t.owner("bakery");
  const post = (path, headers, body = "{}") => fetch(site + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: site, ...headers }, body }).then((r) => r.status);
  assert.deepEqual(await (await fetch(`${site}/api/state`)).json(), { open: false });
  assert.equal(await post("/api/search", {}), 401);
  assert.equal(await post("/api/search", { Cookie: "debtlock_bakery=aaaaaaaaaaaaaaaaaaaaaaaa" }), 401);
  const { circle, toConfirm } = await p.bakery.state();
  assert.equal((await stranger.post(`/api/offers/${circle.id}/decline`)).status, 409);
  assert.equal((await stranger.post(`/api/debts/${toConfirm[0].id}/confirm`)).status, 409);
  assert.deepEqual(await stranger.totals(), [0, 0]);
  assert.equal(await post("/api/search", { Cookie: p.bakery.cookie, Origin: "https://evil.example" }), 403);
  assert.equal(await post("/api/search", { Cookie: p.bakery.cookie, "Content-Type": "text/plain" }), 415);
  assert.equal(await post("/api/debts", { Cookie: p.bakery.cookie }, JSON.stringify({ reason: "x".repeat(20_000) })), 413);
  for (const bad of [{ amount: 1.5 }, { amount: -100 }, { amount: "100" }, { partner: "haulier" }, { partner: "constructor" }, { reason: " " }]) {
    assert.equal((await stranger.post("/api/debts", { partner: "miller", direction: "owe", amount: 100, reason: "ok", ...bad })).status, 409);
  }
});

test("files outside the site can't be fetched", async () => {
  const { port } = t.address("bakery");
  for (const path of ["/../src/server.js", "/%2e%2e/settings.json", "/private-key.pem", "/ledger.db", "/.env", "//evil.example/"]) {
    const status = await new Promise((resolve, reject) => request({ port, host: "127.0.0.1", path }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject).end());
    assert.notEqual(status, 200, path);
  }
  const page = await fetch(`${p.bakery.site}/accounts`);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
});

test("nothing crashed", () => assert.equal(t.errors().replace(/^\(node.*|^\(Use.*|.*refused a.*/gm, "").trim(), ""));
