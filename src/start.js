// Starts all four businesses on this computer, each as its own separate program.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setup, readBusinesses } from "./setup.js";

const secrets = join(import.meta.dirname, "..", ".env");
if (existsSync(secrets)) process.loadEnvFile(secrets);
const first = Number(process.env.PORT ?? 4101);
const order = readBusinesses().map(({ id }) => id);
const folders = setup(join(import.meta.dirname, "..", "data"), (id) => {
  const port = first + order.indexOf(id);
  return { port, host: "127.0.0.1", site: `http://${id}.localhost:${port}`, peer: `http://127.0.0.1:${port}` };
});
const children = folders.map(({ folder }) => spawn(process.execPath, [join(import.meta.dirname, "run.js"), folder], { stdio: "inherit", env: { PATH: process.env.PATH, GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? "", AI_DAILY_CALLS: process.env.AI_DAILY_CALLS ?? "" } }));
let stopping = false;
const stop = (code) => {
  if (stopping) return;
  stopping = true;
  children.forEach((child) => child.kill("SIGTERM"));
  process.exitCode = code;
};
children.forEach((child) => child.once("exit", (code) => stop(code ?? 1)));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop(0));
