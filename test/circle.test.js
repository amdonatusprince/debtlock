import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { town, totals, until, sleep, BEFORE, AFTER } from "./helpers.js";

let t;
before(async () => { t = await town(4210); });
after(async () => { await t.stop(); });

test("four separate businesses find and cancel £650", async () => {
  const p = await t.owners();
  assert.deepEqual(await totals(p), BEFORE);
  assert.equal((await p.bakery.post("/api/search")).status, 200);
  const offer = await p.bakery.reach("offer");
  assert.equal(offer.circle.amount, 65000);
  assert.equal(offer.circle.firms, 4);
  for (const id of ["bakery", "caterer", "haulier", "miller"]) {
    assert.deepEqual(await totals(p), BEFORE, "nothing changes before the last approval");
    assert.equal((await p[id].approve()).status, 200);
  }
  await Promise.all(Object.values(p).map((x) => x.reach("done")));
  assert.deepEqual(await totals(p), AFTER);
});

test("any owner can start", async () => {
  const p = await t.owners();
  await p.haulier.post("/api/search");
  for (const id of ["haulier", "miller", "bakery", "caterer"]) await p[id].approve();
  await Promise.all(Object.values(p).map((x) => x.reach("done")));
  assert.deepEqual(await totals(p), AFTER);
});

for (const refuser of ["bakery", "caterer", "haulier", "miller"]) {
  test(`nothing changes when the ${refuser} declines, and they can try again`, async () => {
    const p = await t.owners();
    await p.bakery.post("/api/search");
    for (const id of ["bakery", "caterer", "haulier", "miller"]) {
      if (id !== refuser) { await p[id].approve(); continue; }
      const s = await p[id].reach("offer");
      assert.equal((await p[id].post(`/api/offers/${s.circle.id}/decline`)).status, 200);
      break;
    }
    await p.bakery.reach("ended");
    assert.deepEqual(await totals(p), BEFORE);
    await p.bakery.post("/api/search");
    for (const id of ["bakery", "caterer", "haulier", "miller"]) await p[id].approve();
    await Promise.all(Object.values(p).map((x) => x.reach("done")));
    assert.deepEqual(await totals(p), AFTER);
  });
}

test("two circles started at once never use the same debt twice", async () => {
  const p = await t.owners();
  await Promise.all([p.bakery.post("/api/search"), p.haulier.post("/api/search")]);
  await Promise.all([p.bakery.reach("offer"), p.haulier.reach("offer")]);
  await Promise.all([p.bakery.approve(), p.haulier.approve()]);
  for (let round = 0; round < 12; round += 1) {
    await Promise.all(Object.values(p).map(async (x) => {
      const s = await x.state();
      if (s.circle?.phase === "offer") await x.post(`/api/offers/${s.circle.id}/approve`, { amount: s.circle.amount });
    }));
    await sleep(60);
  }
  await sleep(300);
  const now = await totals(p);
  for (const [id, [owe, owed]] of Object.entries(now)) {
    assert.ok(owe >= 0 && owed >= 0, `${id} went below zero`);
    assert.equal(owed - owe, BEFORE[id][1] - BEFORE[id][0], `${id} is no better or worse off`);
  }
});

test("a debt counts only after the other business confirms it", async () => {
  const p = await t.owners();
  await p.bakery.post("/api/debts", { partner: "miller", direction: "owe", amount: 5000, reason: "Extra sack <b>today</b>" });
  const asked = await until(async () => { const s = await p.miller.state(); return s.toConfirm[0] && s; }, "the miller to be asked");
  assert.deepEqual(await totals(p), BEFORE);
  assert.equal(asked.toConfirm[0].direction, "owed");
  await p.miller.post(`/api/debts/${asked.toConfirm[0].id}/confirm`);
  await until(async () => (await p.bakery.totals())[0] === 950, "the bakery to hear back");
  assert.deepEqual(await p.miller.totals(), [1200, 950]);
});

test("a business only holds debts and partners of its own", async () => {
  const known = { bakery: ["caterer", "miller"], miller: ["bakery", "haulier"], haulier: ["caterer", "miller"], caterer: ["bakery", "haulier"] };
  for (const id of t.order) {
    const seen = new Set();
    for (const sql of ["SELECT partner AS p FROM debts", "SELECT partner AS p FROM receipts", "SELECT debtor AS p FROM circles", "SELECT creditor AS p FROM circles", "SELECT debtor AS p FROM routes", "SELECT creditor AS p FROM routes"]) {
      for (const row of t.read(id, sql)) seen.add(row.p);
    }
    assert.deepEqual([...seen].sort(), known[id]);
    const stranger = t.order.find((other) => other !== id && !known[id].includes(other));
    const settings = readFileSync(join(t.data, id, "settings.json"), "utf8");
    assert.ok(!settings.includes(`/${stranger}/`) && !settings.includes(`"${stranger}"`), `${id} has never heard of the ${stranger}`);
    for (const { promise } of t.read(id, "SELECT promise FROM circles WHERE promise IS NOT NULL")) assert.ok(!promise.includes(stranger));
  }
});

test("an owner's rule approves up to its amount, and larger offers still wait", async () => {
  const p = await t.owners();
  for (const upTo of [-1, 0.5, "100", null, 1e12]) assert.equal((await p.miller.post("/api/rule", { upTo })).status, 409);
  await p.bakery.post("/api/rule", { upTo: 65000 });
  await p.caterer.post("/api/rule", { upTo: 100000 });
  await p.haulier.post("/api/rule", { upTo: 64999 });
  await p.bakery.post("/api/search");
  assert.equal((await p.bakery.reach("waiting")).circle.byRule, true);
  await p.haulier.reach("offer");
  await sleep(1200);
  assert.equal((await p.haulier.state()).circle.phase, "offer", "a penny over the rule waits for the owner");
  assert.deepEqual(await totals(p), BEFORE);
  await p.haulier.approve();
  await p.miller.approve();
  await Promise.all(Object.values(p).map((x) => x.reach("done")));
  assert.deepEqual(await totals(p), AFTER);
  assert.equal((await p.miller.state()).circle.byRule, false);
});

test("a new rule leaves an offer already on the page alone, and can be taken away", async () => {
  const p = await t.owners();
  await p.bakery.post("/api/search");
  await p.bakery.reach("offer");
  await sleep(5);
  await p.bakery.post("/api/rule", { upTo: 100000 });
  await sleep(1800);
  assert.equal((await p.bakery.state()).circle.phase, "offer");
  assert.equal((await p.miller.state()).rule, 0, "a rule belongs to one business");
  await p.bakery.post("/api/rule", { upTo: 0 });
  assert.equal((await p.bakery.state()).rule, 0);
  await p.bakery.post("/api/search");
  await p.bakery.reach("offer");
  await sleep(1800);
  assert.equal((await p.bakery.state()).circle.phase, "offer");
});
