// Runs one business from its own folder: node src/run.js <folder>
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createBusiness } from "./server.js";

const folder = process.argv[2];
if (!folder) {
  console.error("Usage: node src/run.js <folder>");
  process.exit(2);
}
const settings = JSON.parse(readFileSync(join(folder, "settings.json"), "utf8"));
const app = createBusiness({
  ...settings,
  privateKey: readFileSync(join(folder, "private-key.pem"), "utf8"),
  dataFile: join(folder, "ledger.db"),
  ai: { key: process.env.GEMINI_API_KEY, ...settings.ai },
  log: (text) => console.error(`[${settings.business.id}] ${text}`),
});
await app.listen(settings.port, settings.host);
console.log(`${settings.business.name}: ${settings.site}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.close().then(() => process.exit(0)));
