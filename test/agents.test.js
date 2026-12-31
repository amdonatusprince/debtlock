import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AgentNetwork, validateNetwork } from "../agents/runtime/kernel.js";
import { seal } from "../src/messages.js";
import { sleep, town, until } from "./helpers.js";

const KEY = "test-key-that-must-stay-on-the-server";
let t, p, provider, calls = [], answer;
const readKey = (id) => readFileSync(join(t.data, id, "private-key.pem"), "utf8");
const ask = (person, body, headers = {}) => fetch(`${person.site}/ai/chat/completions`, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: person.site, Cookie: person.cookie, ...headers }, body: JSON.stringify(body),
});
const hello = { messages: [{ role: "user", content: "Hello" }] };
const record = (id, pass) => fetch(`${t.address(id).site}/peer/record`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pass }) });

before(async () => {
  provider = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ headers: request.headers, body: JSON.parse(Buffer.concat(chunks)) });
    answer(response);
  });
  await new Promise((resolve) => provider.listen(4298, "127.0.0.1", resolve));
  t = await town(4290, { ai: { key: KEY, url: "http://127.0.0.1:4298/v1", perOwner: 4 } });
  p = await t.owners({ empty: true });
});
after(async () => { await t.stop(); provider.close(); });
const stream = (response) => { response.writeHead(200, { "Content-Type": "text/event-stream" }); response.end('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n'); };

test("every published agent network is valid and can only read, draft or ask", async () => {
  for (const id of t.order) {
    const { site } = t.address(id);
    const manifest = await fetch(`${site}/agent-manifest.json`).then((r) => { assert.equal(r.headers.get("access-control-allow-origin"), "*"); return r.json(); });
    assert.equal(manifest.networks.length, 2);
    for (const entry of manifest.networks) {
      const config = await (await fetch(new URL(entry.hocon, `${site}/`))).json();
      const network = new AgentNetwork(config, entry.name);
      assert.deepEqual(validateNetwork(network).errors, []);
      assert.equal(network.findFrontMan(), entry.front_man);
      assert.ok(!JSON.stringify(config).includes("{{"), "every blank is filled in");
    }
    assert.ok(!manifest.actions.agentTools.some((name) => /approve|confirm|decline|sign|refuse/.test(name)));
  }
  const source = readFileSync(join(import.meta.dirname, "..", "web", "actions.js"), "utf8");
  assert.deepEqual([...new Set([...source.matchAll(/call\("([^"?]+)/g)].map((m) => m[1]))].sort(), ["/api/compare", "/api/search", "/api/shared", "/api/state"]);
});

test("the AI gateway keeps the key, and sends only what it allows", async () => {
  calls = []; answer = stream;
  const reply = await ask(p.miller, {
    ...hello, model: "expensive-model", max_tokens: 1e6, n: 50, user: "x", tools: [{ type: "function", function: { name: "a" } }],
  }, { Authorization: "Bearer someone-elses" });
  assert.equal(reply.status, 200);
  assert.match(await reply.text(), /Hi/);
  const [{ headers, body }] = calls;
  assert.equal(headers.authorization, `Bearer ${KEY}`);
  assert.equal(headers.cookie, undefined);
  assert.deepEqual(Object.keys(body).sort(), ["max_tokens", "messages", "model", "reasoning_effort", "stream", "tool_choice", "tools"]);
  assert.equal(body.model, "gemini-3.8-flash");
  assert.equal(body.max_tokens, 4096);

  calls = [];
  for (const wrong of [{}, { messages: [] }, { messages: [{ role: "developer", content: "x" }] }, { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }] }] }]) {
    assert.equal((await ask(p.miller, wrong)).status, 400);
  }
  assert.equal((await ask(p.miller, { messages: [{ role: "user", content: "x".repeat(200_001) }] })).status, 413);
  assert.equal((await ask(p.miller, hello, { Cookie: "" })).status, 401);
  assert.equal((await ask(p.miller, hello, { Origin: "https://elsewhere.example" })).status, 403);
  assert.equal(calls.length, 0, "nothing refused reaches the provider");
});

test("the AI gateway stops at its daily limit and never repeats the provider's errors", async () => {
  answer = (response) => { response.writeHead(400); response.end(`bad key ${KEY}`); };
  const failed = await ask(p.haulier, hello);
  assert.equal(failed.status, 502);
  assert.ok(!(await failed.text()).includes(KEY));
  answer = stream;
  for (let i = 0; i < 3; i += 1) assert.equal((await ask(p.haulier, hello)).status, 200);
  const stopped = await ask(p.haulier, hello);
  assert.equal(stopped.status, 429);
  assert.match(stopped.headers.get("content-type"), /^text\/plain/);
  assert.match(await stopped.text(), /today’s limit/);
  assert.equal((await ask(p.caterer, hello)).status, 200, "one owner's limit doesn't stop another");
  assert.ok(!t.errors().includes(KEY));
});

test("a partner sees only the debts the two share, and only with a genuine pass", async () => {
  await p.bakery.post("/api/debts", { partner: "miller", direction: "owe", amount: 65000, reason: "Flour", note: "Two split sacks, £40 off" });
  await p.miller.post("/api/debts", { partner: "haulier", direction: "owe", amount: 12300, reason: "Private to these two" });
  await until(async () => (await p.miller.state()).toConfirm.length, "the miller to be asked");
  const { pass } = await p.bakery.post("/api/shared", { partner: "miller" });
  const theirs = await (await record("miller", pass)).json();
  assert.equal(theirs.debts.length, 1);
  assert.equal(theirs.debts[0].amount, "£650.00");
  assert.ok(!JSON.stringify(theirs).includes("Private"));

  const now = Date.now();
  const make = (key, extra) => seal(readKey(key), { id: randomUUID(), books: p.bakery.books, from: "bakery", to: "miller", type: "ask", body: {}, ...extra }, now);
  assert.equal((await record("miller", make("bakery"))).status, 200);
  assert.equal((await record("miller", make("caterer"))).status, 401, "signed by someone else");
  assert.equal((await record("miller", make("caterer", { from: "caterer" }))).status, 401, "not a partner");
  assert.equal((await record("miller", make("bakery", { type: "debt" }))).status, 401, "a debt message is not a pass");
  assert.equal((await record("haulier", pass)).status, 401, "a pass works for one business");
  assert.equal((await record("miller", seal(readKey("bakery"), { id: randomUUID(), books: p.bakery.books, from: "bakery", to: "miller", type: "ask", body: {} }, now - 10 * 60_000))).status, 401, "an old pass");
  for (const junk of [null, "x", { payload: "{}", signature: "" }]) assert.equal((await record("miller", junk)).status, 401);
  const message = await fetch(`${t.address("miller").site}/peer/message`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pass) });
  assert.equal(message.status, 401, "a pass is not a message");

  // Our own side checks the record it gets back in the same way.
  assert.equal((await p.bakery.post("/api/compare", { partner: "miller", record: theirs.record })).heardFromThem, true);
  assert.equal((await p.bakery.post("/api/compare", { partner: "miller", record: { ...theirs.record, payload: theirs.record.payload.replace("65000", "1") } })).heardFromThem, false);
  assert.equal((await p.bakery.post("/api/compare", { partner: "caterer", record: theirs.record })).heardFromThem, false);
});

test("two sides with different amounts settle on the lower one", async () => {
  const { bakery, miller } = await t.owners({ empty: true });
  await miller.post("/api/debts", { partner: "bakery", direction: "owed", amount: 69000, reason: "Invoice 124", note: "Driver noted 2 split sacks" });
  await bakery.post("/api/debts", { partner: "miller", direction: "owe", amount: 65000, reason: "Flour" });
  await until(async () => (await bakery.state()).toConfirm.length && (await miller.state()).toConfirm.length, "both to be asked");
  const { pass } = await bakery.post("/api/shared", { partner: "miller" });
  const { record: signed } = await (await record("miller", pass)).json();
  const { toAnswer: [question] } = await bakery.post("/api/compare", { partner: "miller", record: signed });
  assert.equal(question.theirNote, "Driver noted 2 split sacks");
  assert.equal(question.ours[0].difference, 4000);

  const confirm = (body) => bakery.post(`/api/debts/${question.id}/confirm`, body);
  assert.equal((await confirm({ amount: 70000 })).status, 409, "never more than they asked");
  assert.equal((await confirm({ amount: -1 })).status, 409);
  assert.equal((await confirm({ amount: 65000, replaces: randomBytes(18).toString("base64url") })).status, 409);
  assert.equal((await confirm({ amount: 65000, why: "Two sacks split", replaces: question.ours[0].id })).status, 200);
  const settled = await until(async () => { const s = await miller.state(); return s.owed.total === 65000 && s; }, "the mill to agree");
  assert.equal(settled.owed.entries[0].asked, 69000);
  assert.equal(settled.owed.entries[0].answer, "Two sacks split");
  assert.equal(settled.toConfirm.length, 0, "the same debt isn't asked about twice");
  const ours = await until(async () => { const s = await bakery.state(); return !s.waiting.length && s; }, "our own entry to go");
  assert.deepEqual([ours.owe.total, ours.refused.length], [65000, 0]);
});

test("if both sides answer at once, both keep the same books", async () => {
  const { bakery, miller } = await t.owners({ empty: true });
  await miller.post("/api/debts", { partner: "bakery", direction: "owed", amount: 69000, reason: "Invoice 124" });
  await bakery.post("/api/debts", { partner: "miller", direction: "owe", amount: 65000, reason: "Flour" });
  const [b, m] = await until(async () => { const s = [await bakery.state(), await miller.state()]; return s.every((x) => x.toConfirm.length) && s; }, "both to be asked");
  await Promise.all([
    bakery.post(`/api/debts/${b.toConfirm[0].id}/confirm`, { amount: 65000, replaces: m.toConfirm[0].id }),
    miller.post(`/api/debts/${m.toConfirm[0].id}/confirm`),
  ]);
  await sleep(500);
  const [ours, theirs] = [await bakery.state(), await miller.state()];
  assert.equal(ours.owe.total, theirs.owed.total);
  assert.equal(ours.waiting.length + theirs.waiting.length + ours.toConfirm.length + theirs.toConfirm.length, 0);
});

test("a refused debt can be cleared from the page", async () => {
  const { bakery, miller } = await t.owners({ empty: true });
  await bakery.post("/api/debts", { partner: "miller", direction: "owed", amount: 100, reason: "Not real" });
  const ask = await until(async () => (await miller.state()).toConfirm[0], "the mill to be asked");
  await miller.post(`/api/debts/${ask.id}/refuse`);
  const refused = await until(async () => (await bakery.state()).refused[0], "the refusal");
  assert.equal((await bakery.post(`/api/debts/${refused.id}/drop`)).status, 200);
  assert.equal((await bakery.state()).refused.length, 0);
  assert.equal(t.errors(), t.errors().split("\n").filter((l) => !l || l.includes("AI answered 400")).join("\n"));
});

test("the assistant is told when a bill had nothing to be checked against", async () => {
  const { checkedAgainst } = await import("../web/facts.js");
  assert.match(checkedAgainst([], false), /no entry of our own.*can't say it is right.*not asked/);
  assert.match(checkedAgainst([], true), /no entry of our own.*signed records too/);
  assert.match(checkedAgainst([{ id: "x" }], true), /^Our own entries, listed here\. Their desk's signed/);
});
