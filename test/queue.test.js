// One visitor's stuck message must not hold up anyone else's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { town, until } from "./helpers.js";

test("a message that keeps failing only holds up its own books", async () => {
  const t = await town(4360);
  let fussy;
  try {
    const { port } = t.address("miller");
    const [stuck, other] = [await t.owner("bakery"), await t.owner("bakery")];
    await t.kill("miller");
    const arrived = [];
    fussy = createServer((request, response) => {
      let text = "";
      request.on("data", (part) => { text += part; }).on("end", () => {
        const bad = text.includes(stuck.books);
        if (!bad) arrived.push(text);
        response.writeHead(bad ? 503 : 200).end("{}");
      });
    });
    await new Promise((resolve) => fussy.listen(port, "127.0.0.1", resolve));
    const debt = (reason) => ({ partner: "miller", direction: "owe", amount: 1000, reason });
    for (const n of [1, 2]) await stuck.post("/api/debts", debt(`Stuck ${n}`));
    await until(() => t.read("bakery", "SELECT 1 FROM outbox WHERE tries > 3").length, "the first message to keep failing");
    await other.post("/api/debts", debt("Fine"));
    await until(() => arrived.length === 1, "the other owner's message to get through");
    assert.deepEqual(t.read("bakery", "SELECT tries > 0 AS tried FROM outbox WHERE books = ? ORDER BY seq", stuck.books).map((r) => r.tried), [1, 0], "each set of books keeps its order");
  } finally {
    fussy?.close();
    fussy?.closeAllConnections();
    await t.stop();
  }
});
