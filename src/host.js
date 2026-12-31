// Runs Debtlock's page and several businesses as one service on one disk: node src/host.js
// Each business keeps its own web address, folder, database and signing key, and they still
// reach each other only through signed messages.
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { dailyCalls, openBusiness } from "./business.js";
import { createHome } from "./home.js";
import { createHosting } from "./hosting.js";
import { setup, readBusinesses } from "./setup.js";

process.umask(0o077); // Files made here are for this account only.
const secrets = join(import.meta.dirname, "..", ".env");
if (existsSync(secrets)) process.loadEnvFile(secrets);
const { SITE_ADDRESS, PORT = "4200", RAILWAY_ENVIRONMENT_ID, RAILWAY_VOLUME_MOUNT_PATH } = process.env;
const DATA_DIR = process.env.DATA_DIR || RAILWAY_VOLUME_MOUNT_PATH;
const VISITOR_HEADER = process.env.VISITOR_HEADER || (RAILWAY_ENVIRONMENT_ID ? "x-real-ip" : undefined);

function stopIf(problem, text) {
  if (!problem) return;
  console.error(text);
  process.exit(2);
}
const address = URL.canParse(SITE_ADDRESS ?? "") ? new URL(SITE_ADDRESS) : null;
stopIf(!address || !/^https?:$/.test(address.protocol) || address.origin !== SITE_ADDRESS, "Set SITE_ADDRESS to the main web address, such as https://example.com, with nothing after it.");
// Without a disk, every update would wipe the records and keys.
stopIf(RAILWAY_ENVIRONMENT_ID && !RAILWAY_VOLUME_MOUNT_PATH, "Attach a disk to this Railway service first.");
stopIf(!DATA_DIR || !isAbsolute(DATA_DIR), "Set DATA_DIR to the full path of a folder that is kept between restarts.");
stopIf(!/^\d{1,5}$/.test(PORT) || Number(PORT) < 1 || Number(PORT) > 65_000, "PORT must be a number from 1 to 65000.");

const first = Number(PORT);
const siteOf = ({ address: name }) => `${address.protocol}//${name}.${address.host}`;
const businesses = readBusinesses();
const folders = setup(DATA_DIR, (id) => {
  const at = businesses.findIndex((b) => b.id === id);
  // Partners inside this service reach each other on a port only this computer can open.
  const port = first + 1 + at;
  return { port, host: "127.0.0.1", site: siteOf(businesses[at]), peer: `http://127.0.0.1:${port}` };
}, { home: address.origin });

const apps = folders.map(({ folder }) => openBusiness(folder, { visitorHeader: VISITOR_HEADER }));
const log = (text) => console.error(text);
const hosting = createHosting({
  site: address.origin, folder: join(DATA_DIR, "hosted"), port: first, visitorHeader: VISITOR_HEADER, reserved: businesses.map((b) => b.address), log,
  ai: { key: process.env.GEMINI_API_KEY, perDay: dailyCalls(process.env.AI_DAILY_CALLS) },
});
const home = createHome({ site: address.origin, businesses: folders.map(({ id, name, site }) => ({ id, name, site })), hosting, visitorHeader: VISITOR_HEADER, log });
const byHost = new Map([[address.host, home], ...apps.map(({ settings, app }) => [new URL(settings.site).host, app])]);

/** The web address in the request decides which website answers. */
const front = createServer((request, response) => {
  const path = request.url.split("?")[0];
  const site = byHost.get((request.headers.host ?? "").toLowerCase()) ?? hosting.at(request);
  if (path === "/health") response.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" }).end("ok");
  else if (site) site.answer(request, response);
  else if (request.method === "GET") response.writeHead(302, { Location: `${address.origin}/`, "Cache-Control": "no-store" }).end();
  else response.writeHead(404, { Connection: "close" }).end();
});
front.requestTimeout = 15_000;
front.headersTimeout = 10_000;

await Promise.all(apps.map(({ settings, app }) => app.listen(settings.port, settings.host)));
await new Promise((resolve, reject) => { front.once("error", reject); front.listen(first, RAILWAY_ENVIRONMENT_ID ? "0.0.0.0" : "127.0.0.1", resolve); });
console.log([`Debtlock: ${address.origin}`, ...folders.map(({ name, site }) => `${name}: ${site}`)].join("\n"));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    front.close();
    front.closeAllConnections();
    await Promise.all([...apps.map(({ app }) => app.close()), hosting.close()]);
    process.exit(0);
  });
}
