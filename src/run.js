// Runs one business from its own folder: node src/run.js <folder>
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createBusiness } from "./server.js";

process.umask(0o077); // Files made here are for this account only.
const folder = process.argv[2];
if (!folder) {
  console.error("Usage: node src/run.js <folder>");
  process.exit(2);
}
const settings = JSON.parse(readFileSync(join(folder, "settings.json"), "utf8"));
/** The most AI calls this business makes in a day. A setting that isn't a whole number stops the start. */
function dailyCalls(text) {
  if (!text) return undefined;
  if (!/^\d{1,7}$/.test(text)) throw new Error("AI_DAILY_CALLS must be a whole number.");
  return Number(text);
}
const app = createBusiness({
  ...settings,
  privateKey: readFileSync(join(folder, "private-key.pem"), "utf8"),
  dataFile: join(folder, "ledger.db"),
  ai: { key: process.env.GEMINI_API_KEY, perDay: dailyCalls(process.env.AI_DAILY_CALLS), ...settings.ai },
  log: (text) => console.error(`[${settings.business.id}] ${text}`),
});
await app.listen(settings.port, settings.host);
console.log(`${settings.business.name}: ${settings.site}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.close().then(() => process.exit(0)));
