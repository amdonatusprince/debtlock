// One business: its website, private ledger and link to its direct trading partners.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { Store, DEMO_LIFE } from "./store.js";
import { Circles, Refused, phase, MAX_FIRMS } from "./circle.js";
import { addDebt, answerDebt, receiveDebt } from "./debts.js";
import { isId, open, seal } from "./messages.js";

const ROWS = 5;
const MAX_ROWS = 200;
const SEARCH_WAIT = 4000;
const WEB = join(import.meta.dirname, "..", "web");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".webp": "image/webp", ".jpg": "image/jpeg",
};
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
};
const digest = (value) => createHash("sha256").update(value).digest("hex");

/** Allow `limit` calls per minute for each key. */
class Limiter {
  constructor(limit) { this.limit = limit; this.hits = new Map(); }
  allow(key, now) {
    const entry = this.hits.get(key);
    if (!entry || now - entry.start > 60_000) { this.hits.set(key, { start: now, n: 1 }); return true; }
    entry.n += 1;
    return entry.n <= this.limit;
  }
  sweep(now) { for (const [key, entry] of this.hits) if (now - entry.start > 60_000) this.hits.delete(key); }
}

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function readJson(request, limit = 16 * 1024) {
  if (!/^application\/json\b/.test(request.headers["content-type"] ?? "")) throw new HttpError(415, "Send JSON.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "That is too large.");
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new HttpError(400, "That isn't valid JSON."); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "That isn't valid JSON.");
  return value;
}

/**
 * business: its public details. partners: only the businesses it trades with, with their public keys.
 * pages: the folder with the business's own website. Debtlock adds its files under /debtlock/.
 */
export function createBusiness({ business, partners, pages, site, privateKey, publicKey, dataFile, graceMs, approveMs, log = () => {} }) {
  const store = new Store(dataFile, business.debts);
  const circles = new Circles(store, partners, { graceMs, approveMs });
  const cookieName = `debtlock_${business.id}`;
  const secure = site.startsWith("https:");
  const limits = { demo: new Limiter(30), act: new Limiter(120), read: new Limiter(600), peer: new Limiter(3000) };
  const partnerName = (id) => partners[id]?.name ?? "A business";
  const partner = (id) => ({ name: partnerName(id), site: partners[id]?.site ?? null });
  let closed = false;

  // ---- Messages to partners: kept until delivered, so a restart loses nothing ----

  const busy = new Set();
  function deliver() {
    if (closed) return;
    for (const partner of Object.keys(partners)) if (!busy.has(partner)) void deliverTo(partner);
  }
  async function deliverTo(partner) {
    busy.add(partner);
    try {
      while (!closed) {
        const item = store.get("SELECT * FROM outbox WHERE partner = ? ORDER BY seq LIMIT 1", partner);
        if (!item || item.next_at > Date.now()) return;
        const envelope = seal(privateKey, { id: item.id, demo: item.demo, from: business.id, to: partner, type: item.type, body: JSON.parse(item.body) }, Date.now());
        let status = 0;
        try {
          const reply = await fetch(`${partners[partner].peer}/peer/message`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(envelope),
            redirect: "error", signal: AbortSignal.timeout(5000),
          });
          status = reply.status;
          await reply.arrayBuffer();
        } catch { /* The partner is offline. Try again later. */ }
        if (closed) return;
        const settled = status === 200 || (status >= 400 && status < 500 && status !== 429 && status !== 408);
        if (settled) {
          if (status !== 200) log(`${partner} refused a ${item.type} message (${status})`);
          store.run("DELETE FROM outbox WHERE seq = ?", item.seq);
        } else {
          const wait = Math.min(30_000, 250 * 2 ** Math.min(item.tries, 7));
          store.run("UPDATE outbox SET tries = tries + 1, next_at = ? WHERE seq = ?", Date.now() + wait, item.seq);
          return;
        }
      }
    } finally {
      busy.delete(partner);
    }
  }

  function receive(envelope) {
    const now = Date.now();
    let message;
    try { message = open(envelope, { me: business.id, partners }, now); } catch (error) { throw new HttpError(401, error.message); }
    store.tx(() => {
      if (!store.run("INSERT OR IGNORE INTO seen VALUES (?, ?)", `${message.from}:${message.id}`, now)) return;
      if (!store.openDemo(message.demo, now)) throw new HttpError(503, "This sample is full.");
      if (message.type === "debt" || message.type === "debt-answer") receiveDebt(store, message, now);
      else circles.receive(message, envelope, now);
    });
  }

  // ---- Who is asking ----

  function ownerDemo(request) {
    const cookie = (request.headers.cookie ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`));
    const token = cookie?.slice(cookieName.length + 1);
    if (!isId(token)) return null;
    const session = store.get("SELECT demo FROM sessions WHERE token_hash = ? AND created_at > ?", digest(token), Date.now() - DEMO_LIFE);
    return session?.demo ?? null;
  }
  function needOwner(request) {
    const demo = ownerDemo(request);
    if (!demo) throw new HttpError(401, "Open the sample books first.");
    return demo;
  }

  // ---- What the owner's page shows ----

  function view(demo, rows = ROWS) {
    const side = (direction) => {
      // Confirmed debts, then what circles have taken off them.
      const entries = store.all(`
        SELECT 'debt' AS kind, partner, reason, amount, created_at AS at, rowid AS n FROM debts WHERE demo = ?1 AND direction = ?2 AND status = 'confirmed'
        UNION ALL
        SELECT 'cut', partner, NULL, -amount, created_at, rowid FROM receipts WHERE demo = ?1 AND direction = ?2
        ORDER BY kind DESC, at, n LIMIT ?3`, demo, direction, rows + 1);
      return {
        total: business.partners.reduce((sum, id) => sum + store.balance(demo, direction, id), 0),
        entries: entries.slice(0, rows).map((e) => ({ ...partner(e.partner), reason: e.reason, amount: e.amount })),
        more: entries.length > rows,
      };
    };
    const describe = (c) => ({
      id: c.id, phase: phase(c), role: c.role, amount: c.amount, ending: c.ending,
      owe: { ...partner(c.creditor), before: store.balance(demo, "owe", c.creditor) + (c.owe === "cut" ? c.amount : 0) },
      owed: { ...partner(c.debtor), before: store.balance(demo, "owed", c.debtor) + (c.owed === "cut" ? c.amount : 0) },
      firms: c.role === "starter" ? c.firms : null,
    });
    const latest = store.get("SELECT * FROM circles WHERE demo = ? ORDER BY (ending IS NULL AND NOT (owe = 'cut' AND owed = 'cut')) DESC, created_at DESC, rowid DESC LIMIT 1", demo);
    const search = store.get("SELECT created_at, batch FROM searches WHERE demo = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", demo);
    let searching = null;
    if (search && !(latest && (latest.batch === search.batch || latest.created_at >= search.created_at))) {
      searching = Date.now() - search.created_at < SEARCH_WAIT ? "looking" : "none";
    }
    const row = (d) => ({ id: d.id, direction: d.direction, name: partnerName(d.partner), amount: d.amount, reason: d.reason });
    return {
      demo,
      owe: side("owe"), owed: side("owed"),
      partners: business.partners.map((id) => ({ id, name: partnerName(id) })),
      toConfirm: store.all("SELECT * FROM debts WHERE demo = ? AND status = 'to_confirm' ORDER BY created_at LIMIT 10", demo).map(row),
      waiting: store.all("SELECT * FROM debts WHERE demo = ? AND status = 'waiting' ORDER BY created_at DESC LIMIT 10", demo).map(row),
      searching,
      circle: latest && searching === null ? describe(latest) : null,
    };
  }

  // ---- Requests ----

  // Every public file is listed once at the start, so no request can name any other file.
  const files = new Map();
  const add = (folder, prefix) => {
    for (const name of readdirSync(folder)) {
      const type = TYPES[extname(name)];
      if (!type) continue;
      let data = readFileSync(join(folder, name));
      if (type.startsWith("text/html")) {
        data = data.toString("utf8").replaceAll("{{site}}", site).replace(/\{\{site:(\w+)\}\}/g, (_, id) => partners[id].site);
      }
      const path = prefix + (name === "index.html" ? "" : name.replace(/\.html$/, ""));
      files.set(path, { data, type });
    }
  };
  add(pages, "/");
  add(WEB, "/debtlock/");

  async function handle(request, response) {
    const now = Date.now();
    const [path, query = ""] = request.url.split("?", 2);
    const caller = request.socket.remoteAddress ?? "";
    const reply = (status, body, type = "application/json; charset=utf-8", extra = {}) => {
      const data = type.startsWith("application/json") ? JSON.stringify(body) : body;
      response.writeHead(status, { ...HEADERS, "Content-Type": type, "Cache-Control": path.startsWith("/api/") || path.startsWith("/peer/") ? "no-store" : /^(font|image)\/(?!svg)/.test(type) ? "public, max-age=86400" : "no-cache", ...extra });
      response.end(request.method === "HEAD" ? undefined : data);
    };

    if (path === "/peer/message" && request.method === "POST") {
      if (!limits.peer.allow(caller, now)) throw new HttpError(429, "Slow down.");
      receive(await readJson(request));
      reply(200, { ok: true });
      deliver();
      return;
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const file = files.get(path);
      if (file) return reply(200, file.data, file.type);
      if (path === "/.well-known/debtlock.json") return reply(200, { id: business.id, name: business.name, publicKey, maxFirms: MAX_FIRMS });
      if (path === "/api/state") {
        if (!limits.read.allow(caller, now)) throw new HttpError(429, "Slow down and try again in a minute.");
        const rows = Number(new URLSearchParams(query).get("rows") ?? ROWS);
        return reply(200, view(needOwner(request), Number.isInteger(rows) && rows > 0 ? Math.min(rows, MAX_ROWS) : ROWS));
      }
      const lost = files.get("/404");
      if (lost && !/^\/(api|peer|debtlock|\.well-known)\//.test(path)) return reply(404, lost.data, lost.type);
      throw new HttpError(404, "Page not found.");
    }

    if (request.method !== "POST" || !path.startsWith("/api/")) throw new HttpError(404, "Page not found.");
    // Only this site's own pages may change anything.
    if (request.headers.origin !== site) throw new HttpError(403, "That request came from another site.");

    if (path === "/api/demo") {
      if (!limits.demo.allow(caller, now)) throw new HttpError(429, "Too many samples opened. Try again in a minute.");
      const body = await readJson(request);
      if (body.demo !== undefined && !isId(body.demo)) throw new HttpError(400, "That sample link isn't valid.");
      const demo = body.demo ?? randomBytes(24).toString("base64url");
      if (!store.openDemo(demo, now)) throw new HttpError(503, "Every sample is in use. Try again later.");
      const token = randomBytes(32).toString("base64url");
      store.run("INSERT INTO sessions VALUES (?, ?, ?)", digest(token), demo, now);
      return reply(200, { demo }, undefined, {
        "Set-Cookie": `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DEMO_LIFE / 1000}${secure ? "; Secure" : ""}`,
      });
    }

    const demo = needOwner(request);
    if (!limits.act.allow(demo, now)) throw new HttpError(429, "Slow down and try again in a minute.");
    const body = await readJson(request);
    const action = path.match(/^\/api\/(offers|debts)\/([A-Za-z0-9_-]{1,64})\/(approve|decline|confirm|refuse)$/);
    if (path === "/api/search") circles.search(demo, now);
    else if (path === "/api/debts") addDebt(store, partners, demo, body, now);
    else if (action?.[1] === "offers" && action[3] === "approve") circles.approve(demo, action[2], body.amount, now);
    else if (action?.[1] === "offers" && action[3] === "decline") circles.decline(demo, action[2], now);
    else if (action?.[1] === "debts" && action[3] === "confirm") answerDebt(store, demo, action[2], true, now);
    else if (action?.[1] === "debts" && action[3] === "refuse") answerDebt(store, demo, action[2], false, now);
    else throw new HttpError(404, "Page not found.");
    reply(200, { ok: true });
    deliver();
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      const known = error instanceof HttpError || error instanceof Refused;
      if (!known) log(error.stack ?? String(error));
      const status = error instanceof HttpError ? error.status : error instanceof Refused ? 409 : 500;
      response.writeHead(status, { ...HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
      response.end(JSON.stringify({ error: known ? error.message : "Something went wrong. Try again." }));
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;

  const timers = [
    setInterval(() => { circles.expire(Date.now()); deliver(); }, 500),
    setInterval(() => { const now = Date.now(); store.clean(now); for (const limit of Object.values(limits)) limit.sweep(now); }, 60_000),
  ];

  return {
    listen: (port, host) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); }),
    close: () => new Promise((resolve) => {
      closed = true;
      timers.forEach(clearInterval);
      server.close(() => { store.close(); resolve(); });
      server.closeAllConnections();
    }),
  };
}
