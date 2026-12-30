import { test } from "node:test";
import assert from "node:assert/strict";
import { town, totals, sleep, BEFORE, AFTER } from "./helpers.js";

const ORDER = ["bakery", "caterer", "haulier", "miller"];

test("killing any business partway through neither loses nor repeats a cancellation", async () => {
  const t = await town(4220);
  try {
    // Kill each business in turn just as the last approval sets the secret moving.
    for (const victim of ORDER) {
      const p = await t.owners();
      await p.bakery.post("/api/search");
      for (const id of ORDER.slice(0, 3)) await p[id].approve();
      await p.miller.reach("offer");
      if (victim !== "miller") await t.kill(victim);
      await p.miller.approve();
      if (victim === "miller") await t.kill(victim);
      await sleep(400);
      await t.start(victim);
      await Promise.all(Object.values(p).map((x) => x.reach("done")));
      assert.deepEqual(await totals(p), AFTER, `after killing the ${victim}`);
      for (const id of ORDER) assert.equal(t.read(id, "SELECT count(*) AS n FROM receipts WHERE books = ?", p.bakery.books)[0].n, 2);
    }
  } finally { await t.stop(); }
});

test("an offer nobody finishes runs out and frees the debts", async () => {
  const t = await town(4230, { graceMs: 200, approveMs: 1200 });
  try {
    const p = await t.owners();
    await p.bakery.post("/api/search");
    await p.bakery.approve();
    await p.caterer.approve();
    await Promise.all([p.bakery.reach("ended"), p.caterer.reach("ended")]);
    assert.deepEqual(await totals(p), BEFORE);
    assert.equal((await p.bakery.post("/api/search")).status, 200);
  } finally { await t.stop(); }
});
