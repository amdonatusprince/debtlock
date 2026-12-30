// Gives each business its own folder: settings, private key and, later, its ledger.
// A business's settings hold only the partners it trades with, never the whole circle.
import { generateKeyPairSync, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FOLDER = join(import.meta.dirname, "..", "businesses");

export function readBusinesses() {
  return readdirSync(FOLDER, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map(({ name }) => JSON.parse(readFileSync(join(FOLDER, name, "business.json"), "utf8")))
    .sort((a, b) => a.order - b.order);
}

export function setup(dataFolder, addressOf, timing = {}) {
  const businesses = readBusinesses();
  const keys = {};
  for (const { id } of businesses) {
    const folder = join(dataFolder, id);
    const file = join(folder, "private-key.pem");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!existsSync(file)) {
      writeFileSync(file, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    }
    keys[id] = createPublicKey(readFileSync(file, "utf8")).export({ type: "spki", format: "pem" });
  }
  return businesses.map((business) => {
    const folder = join(dataFolder, business.id);
    const partners = Object.fromEntries(business.partners.map((id) => {
      const { name, trade } = businesses.find((other) => other.id === id);
      return [id, { name, trade, site: addressOf(id).site, peer: addressOf(id).peer, publicKey: keys[id] }];
    }));
    const { site, port, host } = addressOf(business.id);
    writeFileSync(join(folder, "settings.json"), JSON.stringify({ business, partners, pages: join(FOLDER, business.id, "site"), site, port, host, publicKey: keys[business.id], ...timing }, null, 2), { mode: 0o600 });
    return { id: business.id, name: business.name, folder, site };
  });
}
