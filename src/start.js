// Starts Debtlock's page and all four businesses on this computer, each business as its own separate program.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dailyCalls } from "./business.js";
import { createHome } from "./home.js";
import { createHosting } from "./hosting.js";
import { setup, readBusinesses } from "./setup.js";

const secrets = join(import.meta.dirname, "..", ".env");
if (existsSync(secrets)) process.loadEnvFile(secrets);
const first = Number(process.env.PORT ?? 4100); // Debtlock's page. The businesses take the next four.
const home = `http://debtlock.localhost:${first}`;
const order = readBusinesses().map(({ id }) => id);
const folders = setup(join(import.meta.dirname, "..", "data"), (id) => {
  const port = first + 1 + order.indexOf(id);
  return { port, host: "127.0.0.1", site: `http://${id}.localhost:${port}`, peer: `http://127.0.0.1:${port}` };
}, { home });
const hosting = createHosting({
  site: home, folder: join(import.meta.dirname, "..", "data", "hosted"), port: first, perVisitor: 100, log: (text) => console.error(text),
  ai: { key: process.env.GEMINI_API_KEY, perDay: dailyCalls(process.env.AI_DAILY_CALLS) },
});
const debtlock = createHome({ site: home, businesses: folders.map(({ id, name, site }) => ({ id, name, site })), hosting, log: (text) => console.error(text),
  ai: { key: process.env.GEMINI_API_KEY, perDay: dailyCalls(process.env.AI_DAILY_CALLS) } });
await debtlock.listen(first, "127.0.0.1");
console.log(`Debtlock: ${home}`);
const children = folders.map(({ folder }) => spawn(process.execPath, [join(import.meta.dirname, "run.js"), folder], { stdio: "inherit", env: { PATH: process.env.PATH, GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? "", AI_DAILY_CALLS: process.env.AI_DAILY_CALLS ?? "" } }));
let stopping = false;
const stop = (code) => {
  if (stopping) return;
  stopping = true;
  children.forEach((child) => child.kill("SIGTERM"));
  void debtlock.close().then(() => hosting.close());
  process.exitCode = code;
};
children.forEach((child) => child.once("exit", (code) => stop(code ?? 1)));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop(0));
