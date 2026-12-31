// Several businesses run as one service on one disk, and stay as separate as when each runs alone.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { town, until } from "./helpers.js";

const HOST = join(import.meta.dirname, "..", "src", "host.js");
const PORT = 4380;
const MAIN = "https://debtlock.test";
const at = { bakery: "crumblane", miller: "hollinmill", haulier: "packhorse", caterer: "longtable" };
const site = (id) => `https://${at[id]}.debtlock.test`;
const data = mkdtempSync(join(tmpdir(), "debtlock-host-"));
let child;

/** A request as a host's proxy passes it on: the web address in Host, the visitor in X-Real-IP. */
function ask(address, path, { method = "GET", body, cookie, from = "203.0.113.1", port = PORT } = {}) {
  const { host, origin } = new URL(address);
  return new Promise((resolve, reject) => {
    const sent = httpRequest({ host: "127.0.0.1", port, path, method, headers: {
      Host: host, "X-Real-IP": from, ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { Origin: origin, "Content-Type": "application/json" } : {}),
    } }, (reply) => {
      let text = "";
      reply.setEncoding("utf8").on("data", (part) => { text += part; }).on("end", () => resolve({ status: reply.statusCode, headers: reply.headers, text, json: () => JSON.parse(text) }));
    });
    sent.on("error", reject).end(body && JSON.stringify(body));
  });
}
async function start() {
  child = spawn(process.execPath, [HOST], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH, SITE_ADDRESS: MAIN, DATA_DIR: data, PORT: String(PORT), VISITOR_HEADER: "x-real-ip" } });
  child.errors = "";
  child.stderr.on("data", (text) => { child.errors += text; });
  await until(() => ask(MAIN, "/health").then((r) => r.status === 200, () => false), "the service to start");
}
const stop = () => new Promise((resolve) => { child.once("exit", resolve); child.kill("SIGTERM"); });
async function owner(id, key, from) {
  const opened = await ask(site(id), "/api/books", { method: "POST", body: key ? { books: key } : {}, from });
  const cookie = opened.headers["set-cookie"][0].split(";")[0];
  return {
    key: opened.json().books, cookie, setCookie: opened.headers["set-cookie"][0],
    post: (path, body = {}) => ask(site(id), path, { method: "POST", body, cookie, from }),
    state: async () => (await ask(site(id), "/api/state", { cookie, from })).json(),
  };
}

before(start);
after(async () => { await stop(); rmSync(data, { recursive: true, force: true }); });

test("each web address shows its own website", async () => {
  const names = { bakery: "Crumb Lane Bakery", miller: "Hollin Mill", haulier: "Packhorse Haulage", caterer: "Long Table Catering" };
  for (const [id, name] of Object.entries(names)) {
    const page = await ask(site(id), "/");
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(name));
    assert.ok(page.headers["strict-transport-security"]);
    assert.equal((await ask(site(id), "/.well-known/debtlock.json")).json().id, id);
  }
  assert.deepEqual((await ask(MAIN, "/businesses.json")).json().map((b) => b.site), Object.keys(names).map(site));
  const lost = await ask("https://nobody.debtlock.test", "/accounts");
  assert.deepEqual([lost.status, lost.headers.location], [302, `${MAIN}/`]);
  assert.equal((await ask("https://nobody.debtlock.test", "/api/books", { method: "POST", body: {} })).status, 404);
  assert.equal((await ask("https://healthcheck.railway.app", "/health")).status, 200);
});

test("a circle is found and cancelled, and it survives a restart", async () => {
  const people = { bakery: await owner("bakery") };
  for (const id of ["miller", "haulier", "caterer"]) people[id] = await owner(id, people.bakery.key);
  assert.match(people.bakery.setCookie, /^__Host-debtlock_bakery=.*; Path=\/; HttpOnly; SameSite=Lax; .*Secure/);
  for (const [debtor, creditor, amount] of [["bakery", "miller", 90000], ["miller", "haulier", 120000], ["haulier", "caterer", 65000], ["caterer", "bakery", 80000]]) {
    await people[debtor].post("/api/debts", { partner: creditor, direction: "owe", amount, reason: "Trade" });
    const asked = await until(async () => (await people[creditor].state()).toConfirm[0], `${creditor} to be asked`);
    await people[creditor].post(`/api/debts/${asked.id}/confirm`);
  }
  await until(async () => (await people.caterer.state()).owe.total === 80000, "the last debt to be confirmed");
  await people.bakery.post("/api/search");
  for (const id of ["bakery", "caterer", "haulier"]) {
    const { circle } = await until(async () => { const s = await people[id].state(); return s.circle?.phase === "offer" && s; }, `${id} to be offered it`);
    assert.equal(circle.amount, 65000);
    assert.equal((await people[id].post(`/api/offers/${circle.id}/approve`, { amount: 65000 })).status, 200);
  }
  await until(async () => (await people.miller.state()).circle?.phase === "offer", "the mill to be offered it");
  await stop();
  await start();
  const { circle } = await people.miller.state();
  await people.miller.post(`/api/offers/${circle.id}/approve`, { amount: 65000 });
  await until(async () => (await Promise.all(Object.values(people).map((p) => p.state()))).every((s) => s.circle?.phase === "done"), "every debt to drop");
  const totals = {};
  for (const [id, p] of Object.entries(people)) { const s = await p.state(); totals[id] = [s.owe.total, s.owed.total]; }
  assert.deepEqual(totals, { bakery: [25000, 15000], miller: [55000, 25000], haulier: [0, 55000], caterer: [15000, 0] });
  assert.equal(child.errors, "");
});

test("each business keeps its own records and key on the shared disk", async () => {
  const keys = Object.keys(at).map((id) => readFileSync(join(data, id, "private-key.pem"), "utf8"));
  assert.equal(new Set(keys).size, 4);
  for (const id of Object.keys(at)) {
    for (const name of ["ledger.db", "private-key.pem", "settings.json"]) assert.equal(statSync(join(data, id, name)).mode & 0o077, 0);
  }
  const db = new DatabaseSync(join(data, "bakery", "ledger.db"), { readOnly: true });
  const partners = db.prepare("SELECT DISTINCT partner FROM debts ORDER BY partner").all().map((r) => r.partner);
  db.close();
  assert.deepEqual(partners, ["caterer", "miller"], "the bakery's records never name the haulier");
  // One website's cookie opens nothing on another.
  const { cookie } = await owner("bakery");
  for (const sent of [cookie, cookie.replace("bakery", "miller")]) assert.deepEqual((await ask(site("miller"), "/api/state", { cookie: sent })).json(), { open: false });
  // One website's pages can't change another.
  const { host } = new URL(site("miller"));
  const crossed = await new Promise((resolve) => httpRequest({ host: "127.0.0.1", port: PORT, path: "/api/books", method: "POST", headers: { Host: host, Origin: site("bakery"), "Content-Type": "application/json" } }, (r) => { r.resume(); resolve(r.statusCode); }).end("{}"));
  assert.equal(crossed, 403);
});

test("one busy visitor doesn't use up everyone's limit", async () => {
  const open = (from) => ask(site("haulier"), "/api/books", { method: "POST", body: {}, from }).then((r) => r.status);
  const busy = [];
  for (let i = 0; i < 31; i += 1) busy.push(await open("198.51.100.7"));
  assert.deepEqual([busy[0], busy.at(-1)], [200, 429]);
  assert.equal(await open("198.51.100.8"), 200);
});

test("a business running alone doesn't believe an address header", async () => {
  const t = await town(4390);
  try {
    const { site: alone, port } = t.address("bakery");
    const statuses = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await ask(alone, "/api/books", { method: "POST", body: {}, from: `198.51.100.${i}`, port })).status);
    assert.equal(statuses.at(-1), 429);
  } finally { await t.stop(); }
});

test("it won't start with settings that would lose or misplace records", () => {
  const run = (env) => {
    const { status, stderr } = spawnSync(process.execPath, [HOST], { encoding: "utf8", timeout: 5000, env: { PATH: process.env.PATH, PORT: "4399", SITE_ADDRESS: MAIN, DATA_DIR: data, ...env } });
    return [status, stderr];
  };
  for (const [env, message] of [
    [{ SITE_ADDRESS: "" }, /SITE_ADDRESS/], [{ SITE_ADDRESS: `${MAIN}/accounts` }, /SITE_ADDRESS/],
    [{ DATA_DIR: "data" }, /DATA_DIR/], [{ RAILWAY_ENVIRONMENT_ID: "x" }, /Attach a disk/], [{ PORT: "none" }, /PORT/],
  ]) {
    const [status, text] = run(env);
    assert.equal(status, 2);
    assert.match(text, message);
  }
});
