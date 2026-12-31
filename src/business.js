// Opens one business from its own folder. Used when it runs alone and when a host runs several.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createBusiness } from "./server.js";

/** The most AI calls this business makes in a day. A setting that isn't a whole number stops the start. */
export function dailyCalls(text) {
  if (!text) return undefined;
  if (!/^\d{1,7}$/.test(text)) throw new Error("AI_DAILY_CALLS must be a whole number.");
  return Number(text);
}

/** visitorHeader: the header a host's proxy puts the visitor's address in. Leave it out when there is no proxy. */
export function openBusiness(folder, { visitorHeader } = {}) {
  const settings = JSON.parse(readFileSync(join(folder, "settings.json"), "utf8"));
  const app = createBusiness({
    ...settings,
    pages: resolve(folder, settings.pages),
    privateKey: readFileSync(join(folder, "private-key.pem"), "utf8"),
    dataFile: join(folder, "ledger.db"),
    ai: { key: process.env.GEMINI_API_KEY, perDay: dailyCalls(process.env.AI_DAILY_CALLS), ...settings.ai },
    visitorHeader,
    log: (text) => console.error(`[${settings.business.id}] ${text}`),
  });
  return { settings, app };
}
