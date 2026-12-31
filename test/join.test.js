// New businesses put Debtlock on their own websites, connect to each other and cancel a circle.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seal } from "../src/messages.js";
import { town, until } from "./helpers.js";

const SRC = join(import.meta.dirname, "..", "src");
const data = mkdtempSync(join(tmpdir(), "debtlock-join-"));
const FIRMS = { cafe: ["Riverside Café", "café, sells lunches"], printer: ["Pike & Daughters", "printer, sells menus and signs"], farm: ["Low Barn Farm", "farm, sells milk and eggs"] };
const site = (id) => `http://127.0.0.1:${4401 + Object.keys(FIRMS).indexOf(id)}`;
const folder = (id) => join(data, id);
const running = {}, links = {};

const run = (...words) => { const { status, stdout, stderr } = spawnSync(process.execPath, [join(SRC, "join.js"), ...words], { encoding: "utf8", timeout: 15_000 }); return { status, text: stdout + stderr }; };
async function start(id) {
  running[id] = spawn(process.execPath, [join(SRC, "run.js"), folder(id)], { stdio: "ignore", env: { PATH: process.env.PATH } });
  await until(() => fetch(`${site(id)}/.well-known/debtlock.json`).then((r) => r.ok, () => false), `${id} to start`);
}
const stop = (id) => new Promise((resolve) => { running[id].once("exit", resolve); running[id].kill(); });
const post = (id, path, body = {}, cookie = "") => fetch(site(id) + path, { method: "POST", headers: { Origin: site(id), "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
async function owner(id) {
  const opened = await post(id, "/api/books", { books: links[id].split("#books=")[1] });
  assert.equal(opened.status, 200);
  const cookie = opened.headers.get("set-cookie").split(";")[0];
  return { post: (path, body) => post(id, path, body, cookie), state: () => fetch(`${site(id)}/api/state`, { headers: { Cookie: cookie } }).then((r) => r.json()) };
}

before(async () => {
  for (const [id, [name, trade]] of Object.entries(FIRMS)) {
    const made = run("new", folder(id), "--name", name, "--trade", trade, "--site", site(id), "--port", new URL(site(id)).port);
    assert.equal(made.status, 0, made.text);
    links[id] = made.text.match(/http\S+#books=\S+/)[0];
  }
  await Promise.all(Object.keys(FIRMS).map(start));
});
after(async () => { await Promise.all(Object.keys(running).map(stop)); rmSync(data, { recursive: true, force: true }); });

test("three new businesses connect and cancel a circle between them", async () => {
  const cafe = await owner("cafe");
  assert.deepEqual((await cafe.state()).partners, []);
  const ids = Object.keys(FIRMS);
  for (const id of ids) for (const other of ids) if (other !== id) assert.match(run("connect", folder(id), site(other)).text, /Connected to/);
  // Each side sees the same two codes.
  const codes = (text) => [text.match(/Their code: (.+)/)[1], text.match(/Your code:  (.+)/)[1]];
  assert.deepEqual(codes(run("connect", folder("cafe"), site("farm")).text), codes(run("connect", folder("farm"), site("cafe")).text).reverse());
  await Promise.all(ids.map(async (id) => { await stop(id); await start(id); }));

  const people = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await owner(id)])));
  const partner = (id) => `127_0_0_1_${new URL(site(id)).port}`;
  for (const [debtor, creditor, amount] of [["cafe", "farm", 30000], ["farm", "printer", 18000], ["printer", "cafe", 25000]]) {
    assert.equal((await people[debtor].post("/api/debts", { partner: partner(creditor), direction: "owe", amount, reason: "Trade" })).status, 200);
    const asked = await until(async () => (await people[creditor].state()).toConfirm[0], `${creditor} to be asked`);
    await people[creditor].post(`/api/debts/${asked.id}/confirm`);
  }
  await until(async () => (await people.printer.state()).owe.total === 25000, "the last debt to be confirmed");
  await people.cafe.post("/api/search");
  await Promise.all(ids.map(async (id) => {
    const { circle } = await until(async () => { const s = await people[id].state(); return s.circle?.phase === "offer" && s; }, `${id} to be offered it`);
    await people[id].post(`/api/offers/${circle.id}/approve`, { amount: circle.amount });
  }));
  await until(async () => (await Promise.all(ids.map((id) => people[id].state()))).every((s) => s.circle?.phase === "done"), "every debt to drop");
  assert.deepEqual(await Promise.all(ids.map(async (id) => { const s = await people[id].state(); return [s.owe.total, s.owed.total]; })), [[12000, 7000], [7000, 0], [0, 12000]]);
});

test("only the owner's link opens a real business's accounts", async () => {
  assert.equal((await post("cafe", "/api/books")).status, 401);
  assert.equal((await post("cafe", "/api/books", { books: "a".repeat(32) })).status, 403);
  assert.equal((await post("cafe", "/api/books", { books: links.farm.split("#books=")[1] })).status, 403);
  assert.equal((await post("cafe", "/ai/chat/completions", { messages: [] })).status, 401);
  const kept = readFileSync(join(folder("cafe"), "settings.json"), "utf8");
  assert.ok(!kept.includes(links.cafe.split("#books=")[1]), "the link itself is never kept");
  for (const name of ["settings.json", "private-key.pem"]) assert.equal(statSync(join(folder("cafe"), name)).mode & 0o077, 0);
  // A partner can only write in the one set of books.
  const key = readFileSync(join(folder("farm"), "private-key.pem"), "utf8");
  const settings = JSON.parse(readFileSync(join(folder("farm"), "settings.json"), "utf8"));
  const other = seal(key, { id: randomUUID(), books: "b".repeat(32), from: settings.business.id, to: settings.business.partners.find((id) => id.endsWith(new URL(site("cafe")).port)), type: "debt", body: {} }, Date.now());
  assert.equal((await fetch(`${site("cafe")}/peer/message`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(other) })).status, 400);
});

test("a new owner's link replaces the old one", async () => {
  const old = await owner("printer");
  const before = links.printer;
  links.printer = run("link", folder("printer")).text.match(/http\S+#books=\S+/)[0];
  await stop("printer");
  await start("printer");
  assert.equal((await old.state()).open, false);
  assert.equal((await post("printer", "/api/books", { books: before.split("#books=")[1] })).status, 403);
  assert.equal((await (await owner("printer")).state()).open, true);
});

test("the ready-made page shows the business's name", async () => {
  const front = await fetch(site("printer"), { redirect: "manual" });
  assert.deepEqual([front.status, front.headers.get("location")], [302, "/accounts"]);
  assert.match(await (await fetch(`${site("printer")}/accounts`)).text(), /Pike &#38; Daughters/);
  assert.equal((await fetch(`${site("printer")}/nowhere`)).status, 404);
});

test("mistakes are explained and change nothing", async () => {
  const before = readFileSync(join(folder("cafe"), "settings.json"), "utf8");
  for (const [words, message] of [
    [["new", folder("cafe"), "--name", "X", "--trade", "Y", "--site", "https://x.example"], /already exists/],
    [["new", join(data, "x"), "--name", "X", "--trade", "Y", "--site", "http://x.example"], /https/],
    [["new", join(data, "x"), "--name", "<b>X</b>", "--trade", "Y", "--site", "https://x.example"], /--name/],
    [["connect", folder("cafe"), "http://127.0.0.1:4409"], /didn't answer/],
    [["connect", folder("cafe"), site("cafe")], /your own/],
    [["connect", join(data, "nobody"), site("farm")], /no Debtlock business/],
    [["nonsense"], /Use one of/], [["new", "--what"], /what/],
  ]) {
    const { status, text } = run(...words);
    assert.equal(status, 2, text);
    assert.match(text, message);
  }
  const t = await town(4410);
  try { assert.match(run("connect", folder("cafe"), t.address("bakery").site).text, /example sites/); } finally { await t.stop(); }
  assert.equal(readFileSync(join(folder("cafe"), "settings.json"), "utf8"), before);
});
