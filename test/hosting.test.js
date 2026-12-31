// A business with no website gets an accounts page from its name, and connects to others by sending a link.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./helpers.js";

const HOST = join(import.meta.dirname, "..", "src", "host.js");
const PORT = 4440, MAIN = "https://debtlock.test";
const data = mkdtempSync(join(tmpdir(), "debtlock-hosted-"));
let child;

function ask(address, path, { method = "GET", body, cookie, from = "203.0.113.1", origin } = {}) {
  const url = new URL(address);
  return new Promise((resolve, reject) => {
    const sent = httpRequest({ host: "127.0.0.1", port: PORT, path, method, headers: {
      Host: url.host, "X-Real-IP": from, ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { Origin: origin ?? url.origin, "Content-Type": "application/json" } : {}),
    } }, (reply) => {
      let text = "";
      reply.setEncoding("utf8").on("data", (part) => { text += part; }).on("end", () => resolve({ status: reply.statusCode, headers: reply.headers, text, json: () => JSON.parse(text) }));
    });
    sent.on("error", reject).end(body && JSON.stringify(body));
  });
}
const start = async () => {
  child = spawn(process.execPath, [HOST], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH, SITE_ADDRESS: MAIN, DATA_DIR: data, PORT: String(PORT), VISITOR_HEADER: "x-real-ip" } });
  child.errors = "";
  child.stderr.on("data", (text) => { child.errors += text; });
  await until(() => ask(MAIN, "/health").then((r) => r.status === 200, () => false), "the service to start");
};
const stop = () => new Promise((resolve) => { child.once("exit", resolve); child.kill("SIGTERM"); });
const post = (address, path, body, more) => ask(address, path, { method: "POST", body, ...more });
const inviteIn = (link) => new URLSearchParams(new URL(link).hash.slice(1)).get("invite");

/** Create a business from the page's form and open its link, as its owner does. */
async function signUp(name, trade, invite, from) {
  const made = await post(MAIN, "/api/start", { name, trade, invite }, { from });
  assert.equal(made.status, 200, made.text);
  const { site, link, joined } = made.json();
  return { site, joined, ...(await enter(site, link)), link };
}
async function enter(site, link) {
  const key = new URL(link).hash.replace("#books=", "");
  const opened = await post(site, "/api/books", { books: key });
  assert.equal(opened.status, 200, opened.text);
  const cookie = opened.headers["set-cookie"][0].split(";")[0];
  return { key, cookie, state: async () => (await ask(site, "/api/state", { cookie })).json(), post: (path, body = {}) => post(site, path, body, { cookie }) };
}

before(start);
after(async () => { await stop(); rmSync(data, { recursive: true, force: true }); });

let cafe, printer, farm;
test("three businesses with no website join by link and clear a circle", async () => {
  cafe = await signUp("Riverside Café", "café, sells lunches");
  assert.equal(cafe.site, "https://riverside-cafe.debtlock.test");
  const page = await ask(cafe.site, "/accounts");
  assert.match(page.text, /Riverside Café/);
  assert.ok(cafe.cookie.startsWith("__Host-"));

  const first = (await cafe.post("/api/invite")).json().link;
  assert.ok(first.startsWith(`${MAIN}/start#invite=`));
  assert.deepEqual((await post(MAIN, "/api/invited", { invite: inviteIn(first) })).json(), { name: "Riverside Café", trade: "café, sells lunches" });
  printer = await signUp("Pike & Daughters", "printer, sells menus", inviteIn(first));
  assert.equal(printer.joined, "Riverside Café");
  assert.equal(printer.site, "https://pike-and-daughters.debtlock.test");

  farm = await signUp("Low Barn Farm", "farm, sells eggs", inviteIn((await printer.post("/api/invite")).json().link));
  // The farm already has accounts, so it uses the café's invite from its own page.
  assert.equal((await farm.post("/api/connect", { invite: inviteIn((await cafe.post("/api/invite")).json().link) })).status, 200);
  for (const one of [cafe, printer, farm]) assert.equal((await one.state()).partners.length, 2);
  const agents = (await ask(cafe.site, "/agent-manifest.json")).json();
  assert.deepEqual(agents.allowed_peers.toSorted(), [farm.site, printer.site].toSorted());
  assert.ok((await ask(cafe.site, "/accounts")).headers["content-security-policy"].includes(farm.site));

  const owes = async (one, other, partner, amount) => {
    assert.equal((await one.post("/api/debts", { direction: "owe", partner, amount, reason: "Trade" })).status, 200);
    const debt = await until(async () => (await other.state()).toConfirm[0], "the debt to arrive");
    assert.equal((await other.post(`/api/debts/${debt.id}/confirm`)).status, 200);
  };
  await owes(cafe, farm, "low_barn_farm", 30000);
  await owes(farm, printer, "pike_and_daughters", 18000);
  await owes(printer, cafe, "riverside_cafe", 25000);
  await until(async () => (await cafe.state()).owe.total === 30000 && (await cafe.state()).owed.total === 25000, "both sides to agree");
  await cafe.post("/api/search");
  for (let left = 3; left > 0;) {
    for (const one of [cafe, printer, farm]) {
      const { circle } = await one.state();
      if (circle?.phase === "offer" && (await one.post(`/api/offers/${circle.id}/approve`, { amount: circle.amount })).status === 200) left -= 1;
    }
  }
  await until(async () => (await Promise.all([cafe, printer, farm].map((one) => one.state()))).every((s) => s.circle?.phase === "done"), "the circle to finish");
  assert.equal((await cafe.state()).owe.total, 12000);
  assert.equal((await farm.state()).owe.total, 0);
});

test("everything is still there after a restart", async () => {
  await stop();
  await start();
  const again = await enter(cafe.site, cafe.link);
  const state = await again.state();
  assert.equal(state.owe.total, 12000);
  assert.equal(state.partners.length, 2);
});

test("only the owner's link opens the accounts, and no copy of it is kept", async () => {
  assert.equal((await post(cafe.site, "/api/books", {})).status, 401);
  assert.equal((await post(cafe.site, "/api/books", { books: farm.key })).status, 403);
  assert.deepEqual((await ask(cafe.site, "/api/state", { cookie: farm.cookie })).json(), { open: false });
  for (const path of ["/api/invite", "/api/connect"]) assert.equal((await post(cafe.site, path, {})).status, 401);
  for (const slug of readdirSync(join(data, "hosted"))) {
    const record = readFileSync(join(data, "hosted", slug, "record.json"), "utf8");
    for (const { key } of [cafe, printer, farm]) assert.ok(!record.includes(key));
  }
});

test("an invite works once, and not for its own sender", async () => {
  const again = await enter(cafe.site, cafe.link);
  const invite = inviteIn((await again.post("/api/invite")).json().link);
  assert.equal((await again.post("/api/connect", { invite })).status, 400);
  const baker = await signUp("The Baker’s Table", "bakery", invite, "203.0.113.2");
  assert.equal(baker.joined, "Riverside Café");
  assert.equal((await post(MAIN, "/api/invited", { invite })).status, 404);
  const count = readdirSync(join(data, "hosted")).length;
  assert.equal((await post(MAIN, "/api/start", { name: "Late", trade: "late", invite }, { from: "203.0.113.2" })).status, 404);
  assert.equal(readdirSync(join(data, "hosted")).length, count);
  for (const bad of ["", "riverside-cafe.", `riverside-cafe.${"a".repeat(32)}`, "../../x.y", 7, null]) assert.equal((await post(MAIN, "/api/invited", { invite: bad })).status, 404);
});

test("names can't take another address or carry code", async () => {
  const from = "203.0.113.3";
  assert.equal((await signUp("Riverside Cafe", "another café", undefined, from)).site, "https://riverside-cafe-2.debtlock.test");
  assert.equal((await signUp("Crumblane", "bakery", undefined, from)).site, "https://crumblane-2.debtlock.test");
  assert.equal((await signUp("Admin", "office", undefined, from)).site, "https://admin-2.debtlock.test");
  assert.equal((await signUp("さくら", "flowers", undefined, from)).site, "https://business.debtlock.test");
  for (const name of ["", "   ", "<script>alert(1)</script>", "a\nb`", "{{site}}", "x".repeat(81), 5, null]) {
    const made = await post(MAIN, "/api/start", { name, trade: "shop" }, { from });
    assert.equal(made.status, 400, String(name));
  }
});

test("other websites and floods are refused", async () => {
  assert.equal((await post(MAIN, "/api/start", { name: "Shop", trade: "shop" }, { origin: cafe.site })).status, 403);
  assert.equal((await post(cafe.site, "/api/invite", {}, { origin: farm.site, cookie: cafe.cookie })).status, 403);
  const made = [];
  for (let i = 0; i < 12; i++) made.push((await post(MAIN, "/api/start", { name: `Flood ${i}`, trade: "shop" }, { from: "203.0.113.9" })).status);
  assert.deepEqual(made, [...Array(10).fill(200), 429, 429]);
  assert.equal(child.errors, "");
});

test("the inside route carries signed messages and nothing else", async () => {
  const inside = `http://127.0.0.1:${PORT}`;
  assert.equal((await post(inside, "/at/riverside-cafe/peer/message", { payload: "{}", signature: "x" })).status, 401);
  for (const path of ["/at/riverside-cafe/api/state", "/at/riverside-cafe/accounts", "/at/../peer/message"]) assert.equal((await ask(inside, path)).status, 302);
  assert.ok(existsSync(join(data, "hosted", "riverside-cafe", "ledger.db")));
});
