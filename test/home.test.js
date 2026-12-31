// Debtlock's own website: its agents, and the businesses sharing its address in folders.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explain, toPence, workOut } from "../home/circles.js";
import { AgentNetwork, validateNetwork } from "../agents/runtime/kernel.js";
import { createHome } from "../src/home.js";
import { until } from "./helpers.js";

const PORT = 4640, MAIN = `http://127.0.0.1:${PORT}`, KEY = "home-key-that-must-stay-on-the-server";
const data = mkdtempSync(join(tmpdir(), "debtlock-folders-"));
const FOLDERS = { bakery: "bakery", miller: "mill", haulier: "haulier", caterer: "caterer" };
const site = (id) => `${MAIN}/${FOLDERS[id]}`;
const post = (url, body, headers = {}) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Origin: MAIN, ...headers }, body: JSON.stringify(body) });
let child;

before(async () => {
  child = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "host.js")], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH, SITE_ADDRESS: MAIN, DATA_DIR: data, PORT: String(PORT), BUSINESSES_IN_FOLDERS: "yes" } });
  child.errors = "";
  child.stderr.on("data", (text) => { child.errors += text; });
  await until(() => fetch(`${MAIN}/health`).then((r) => r.ok, () => false), "the service to start");
});
after(async () => { await new Promise((resolve) => { child.once("exit", resolve); child.kill("SIGTERM"); }); rmSync(data, { recursive: true, force: true }); });

test("a circle is worked out exactly, whatever order the debts come in", () => {
  const rows = [["Farm", "you", "500"], ["You", "Baker", "£400"], ["baker", "farm", "600.50"], ["Baker", "Printer", "90"]].map(([from, to, pounds]) => ({ from, to, pounds }));
  const { circle, left_out: out } = workOut(rows);
  assert.equal(circle.off, 40000);
  assert.deepEqual(circle.debts.map((d) => [d.before, d.after]).sort((a, b) => a[0] - b[0]), [[40000, 0], [50000, 10000], [60050, 20050]]);
  assert.deepEqual(out, ["Printer"]);
  for (const firm of circle.firms) {
    const change = (key) => circle.debts.filter((d) => d[key] === firm).reduce((n, d) => n + d.before - d.after, 0);
    assert.equal(change("from"), change("to"), "nobody is better or worse off");
  }
  assert.equal(explain(workOut(rows)).comes_off_every_debt, "£400.00");
  const none = explain(workOut(rows.slice(1, 3)));
  assert.deepEqual([none.circle_found, none.businesses_that_owe_nobody_here], [false, ["farm"]]);
  for (const bad of ["", "0", "-5", "1e9", "ten", "1.234"]) assert.equal(toPence(bad), null);
  assert.equal(explain(workOut([{ from: "A", to: "a ", pounds: "5" }])).ok, false);
});

test("the main address publishes a network, its runtime and a page to use it", async () => {
  const reply = await fetch(`${MAIN}/agent-manifest.json`);
  assert.equal(reply.headers.get("access-control-allow-origin"), "*");
  const manifest = await reply.json();
  assert.equal(manifest.networks.length, 2);
  for (const entry of manifest.networks) {
    const file = await fetch(new URL(entry.hocon, `${MAIN}/`));
    assert.equal(file.headers.get("access-control-allow-origin"), "*");
    const network = new AgentNetwork(await file.json(), entry.name);
    assert.deepEqual(validateNetwork(network).errors, []);
    assert.equal(network.findFrontMan(), entry.front_man);
  }
  for (const path of ["/runtime/engine.js", "/actions.js", "/ask.js", "/debtlock/settings.js", "/bridge/bridge-actions.js", "/circles.js"]) assert.equal((await fetch(MAIN + path)).status, 200, path);
  assert.match((await fetch(`${MAIN}/bridge/action-bridge.html`)).headers.get("content-security-policy"), /frame-ancestors \*/);
  assert.match((await fetch(MAIN)).headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("each business keeps to its own folder", async () => {
  assert.deepEqual((await (await fetch(`${MAIN}/businesses.json`)).json()).map((b) => b.site), Object.keys(FOLDERS).map(site));
  for (const id of Object.keys(FOLDERS)) {
    assert.equal((await (await fetch(`${site(id)}/.well-known/debtlock.json`)).json()).id, id);
    for (const page of ["", "/", "/accounts", "/receipt"]) {
      const html = await (await fetch(site(id) + page)).text();
      const links = [...html.matchAll(/\b(?:href|src)="(\/[^"#]*)/g)].map((m) => m[1]);
      for (const set of html.matchAll(/\bsrcset="([^"]*)"/g)) links.push(...set[1].split(",").map((part) => part.trim().split(" ")[0]));
      assert.ok(links.length > 3);
      for (const link of new Set(links)) {
        assert.ok(link.startsWith(`/${FOLDERS[id]}/`), `${id}: ${link}`);
        assert.equal((await fetch(MAIN + link)).status, 200, link);
      }
    }
    const css = await (await fetch(`${site(id)}/style.css`)).text();
    for (const [, file] of css.matchAll(/url\("(\/[^"]+)"\)/g)) assert.equal((await fetch(MAIN + file)).status, 200, file);
  }
  for (const path of ["/bakeryx", "/bakery/..%2fmill/.env", "/at/bakery/accounts", "/constructor"]) assert.equal((await fetch(MAIN + path)).status, 404, path);
});

test("one owner's cookie doesn't open another business in the next folder", async () => {
  const opened = await post(`${site("bakery")}/api/books`, {});
  const cookie = opened.headers.get("set-cookie").split(";")[0];
  const open = async (id) => (await (await fetch(`${site(id)}/api/state`, { headers: { Cookie: cookie } })).json()).open;
  assert.deepEqual([await open("bakery"), await open("miller")], [true, false]);
  assert.equal((await post(`${site("miller")}/api/search`, {}, { Cookie: cookie })).status, 401);
  assert.equal((await post(`${site("bakery")}/api/search`, {}, { Cookie: cookie, Origin: "https://elsewhere.example" })).status, 403);
});

test("businesses with no website get folders too, and can connect", async () => {
  const cafe = await (await post(`${MAIN}/api/start`, { name: "Riverside Café", trade: "café" })).json();
  assert.equal(cafe.site, `${MAIN}/riverside-cafe`);
  const key = new URL(cafe.link).hash.slice("#books=".length);
  const cookie = (await post(`${cafe.site}/api/books`, { books: key })).headers.get("set-cookie").split(";")[0];
  const { link } = await (await post(`${cafe.site}/api/invite`, {}, { Cookie: cookie })).json();
  const farm = await (await post(`${MAIN}/api/start`, { name: "Low Barn Farm", trade: "farm", invite: link.split("#invite=")[1] })).json();
  assert.equal(farm.joined, "Riverside Café");
  assert.match(await (await fetch(`${farm.site}/accounts`)).text(), /src="\/low-barn-farm\/debtlock\/debtlock\.js"/);
  for (const name of ["Bakery", "Setup", "Mill", "Runtime"]) assert.match((await (await post(`${MAIN}/api/start`, { name, trade: "shop" })).json()).site, /-2$/, `${name} is taken`);
});

test("the main page's AI is for its own visitors, within a daily limit", async () => {
  const calls = [];
  const provider = createServer((request, response) => { calls.push(request.headers.authorization); response.writeHead(200, { "Content-Type": "text/event-stream" }); response.end("data: [DONE]\n\n"); });
  await new Promise((resolve) => provider.listen(4657, "127.0.0.1", resolve));
  const at = "http://127.0.0.1:4656";
  const home = createHome({ site: at, businesses: [], ai: { key: KEY, url: "http://127.0.0.1:4657", perDay: 2 } });
  await home.listen(4656, "127.0.0.1");
  const ask = (origin = at) => post(`${at}/ai/chat/completions`, { messages: [{ role: "user", content: "Hello" }] }, { Origin: origin });
  try {
    assert.equal((await ask("https://elsewhere.example")).status, 403);
    assert.deepEqual([(await ask()).status, (await ask()).status, (await ask()).status], [200, 200, 429]);
    assert.deepEqual(calls, [`Bearer ${KEY}`, `Bearer ${KEY}`]);
  } finally { await home.close(); provider.close(); }
});
