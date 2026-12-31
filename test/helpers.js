// Runs the four businesses as separate programs, each with its own folder.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { booksOf } from "../src/messages.js";
import { setup, readBusinesses } from "../src/setup.js";

const RUN = join(import.meta.dirname, "..", "src", "run.js");
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, what, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function town(firstPort, timing) {
  const data = mkdtempSync(join(tmpdir(), "debtlock-"));
  const order = readBusinesses().map(({ id }) => id);
  const address = (id) => {
    const port = firstPort + order.indexOf(id);
    return { port, host: "127.0.0.1", site: `http://127.0.0.1:${port}`, peer: `http://127.0.0.1:${port}` };
  };
  setup(data, address, timing);
  const running = {};
  const start = async (id) => {
    const child = spawn(process.execPath, [RUN, join(data, id)], { stdio: ["ignore", "ignore", "pipe"] });
    child.errors = "";
    child.stderr.on("data", (text) => { child.errors += text; });
    running[id] = child;
    await until(() => fetch(`${address(id).site}/.well-known/debtlock.json`).then((r) => r.ok, () => false), `${id} to start: ${child.errors}`);
  };
  const kill = (id) => new Promise((resolve) => { running[id].once("exit", resolve); running[id].kill("SIGKILL"); });
  await Promise.all(order.map(start));

  const owner = async (id, key0) => {
    const { site } = address(id);
    const opened = await fetch(`${site}/api/books`, { method: "POST", headers: { "Content-Type": "application/json", Origin: site }, body: JSON.stringify(key0 ? { books: key0 } : {}) });
    const cookie = opened.headers.get("set-cookie").split(";")[0];
    const post = async (path, body = {}) => {
      const reply = await fetch(site + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: site, Cookie: cookie }, body: JSON.stringify(body) });
      return { status: reply.status, ...(await reply.json()) };
    };
    const state = () => fetch(`${site}/api/state`, { headers: { Cookie: cookie } }).then((r) => r.json());
    const reach = (name) => until(async () => { const s = await state(); return s.circle?.phase === name && s; }, `${id} to reach ${name}`);
    const totals = async () => { const s = await state(); return [s.owe.total / 100, s.owed.total / 100]; };
    const approve = async () => { const s = await reach("offer"); return post(`/api/offers/${s.circle.id}/approve`, { amount: s.circle.amount }); };
    // key: what the owner holds. books: the name partners know them by.
    const key = (await opened.json()).books;
    return { id, key, books: booksOf(key), site, cookie, post, state, reach, totals, approve };
  };
  /** Four owners with the same books. Each debt is entered by one side and confirmed by the other. */
  const owners = async ({ empty = false } = {}) => {
    const bakery = await owner("bakery");
    const [miller, haulier, caterer] = await Promise.all(["miller", "haulier", "caterer"].map((id) => owner(id, bakery.key)));
    const people = { bakery, miller, haulier, caterer };
    if (empty) return people;
    await Promise.all(DEBTS.map(async ([debtor, creditor, amount, reason]) => {
      await people[debtor].post("/api/debts", { partner: creditor, direction: "owe", amount: amount * 100, reason });
      const ask = await until(async () => (await people[creditor].state()).toConfirm.find((d) => d.reason === reason), `${creditor} to be asked`);
      await people[creditor].post(`/api/debts/${ask.id}/confirm`);
    }));
    await until(async () => JSON.stringify(await totals(people)) === JSON.stringify(BEFORE), "every debt to be confirmed");
    return people;
  };
  const read = (id, sql, ...values) => {
    const db = new DatabaseSync(join(data, id, "ledger.db"), { readOnly: true });
    try { return db.prepare(sql).all(...values); } finally { db.close(); }
  };
  const stop = async () => {
    await Promise.all(Object.keys(running).filter((id) => running[id].exitCode === null && running[id].signalCode === null).map(kill));
    rmSync(data, { recursive: true, force: true });
  };
  return { data, address, order, start, kill, owner, owners, read, stop, errors: () => Object.values(running).map((c) => c.errors).join("") };
}

const DEBTS = [
  ["bakery", "miller", 520, "Strong white flour, 40 sacks"], ["bakery", "miller", 380, "Rye and spelt flour"],
  ["miller", "haulier", 740, "Grain collection"], ["miller", "haulier", 460, "Flour deliveries"],
  ["haulier", "caterer", 650, "Depot open day lunch"],
  ["caterer", "bakery", 470, "Rolls and loaves for two weddings"], ["caterer", "bakery", 330, "Celebration cakes"],
];
export const BEFORE = { bakery: [900, 800], miller: [1200, 900], haulier: [650, 1200], caterer: [800, 650] };
export const AFTER = { bakery: [250, 150], miller: [550, 250], haulier: [0, 550], caterer: [150, 0] };
export async function totals(people) {
  return Object.fromEntries(await Promise.all(Object.entries(people).map(async ([id, p]) => [id, await p.totals()])));
}
