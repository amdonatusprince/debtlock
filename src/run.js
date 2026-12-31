// Runs one business from its own folder: node src/run.js <folder>
import { openBusiness } from "./business.js";

process.umask(0o077); // Files made here are for this account only.
const folder = process.argv[2];
if (!folder) {
  console.error("Usage: node src/run.js <folder>");
  process.exit(2);
}
const { settings, app } = openBusiness(folder, { visitorHeader: process.env.VISITOR_HEADER });
await app.listen(Number(process.env.PORT) || settings.port, process.env.HOST || settings.host);
console.log(`${settings.business.name}: ${settings.site}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.close().then(() => process.exit(0)));
