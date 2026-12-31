// One business: its website, private ledger and link to its direct trading partners.
import { createServer } from "node:http";
import { isIP } from "node:net";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { HEADERS, cacheFor, listFiles, policy } from "./files.js";
import { readSlip, receipt, signSlip } from "./receipts.js";
import { Store, KEEP } from "./store.js";
import { agentFiles } from "./agents.js";
import { AiError, MAX_BODY, createAi } from "./ai.js";
import { Circles, Refused, phase, MAX_FIRMS } from "./circle.js";
import { addDebt, answerDebt, compare, dropDebt, readRecord, receiveDebt, sharedDebts } from "./debts.js";
import { booksOf, isId, open, seal } from "./messages.js";

const ROWS = 5;
const MAX_ROWS = 200;
const SEARCH_WAIT = 4000;
const WEB = join(import.meta.dirname, "..", "web");
// Where an owner's own AI account may live. The page may contact these and direct partners, nothing else.
const AI_ACCOUNTS = ["https://api.otari.ai", "https://eu.api.otari.ai", "https://generativelanguage.googleapis.com", "https://api.openai.com", "https://openrouter.ai"];
const pounds = (pence) => `£${(pence / 100).toFixed(2)}`;
// A real business has one set of books, known to its partners by this name.
const ONLY = "debtlock-accounts";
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

/** The visitor's address. A header is believed only when the business's host is known to set it. */
function addressOf(request, header) {
  const given = header ? request.headers[header.toLowerCase()] : undefined;
  return isIP(given ?? "") ? given : request.socket.remoteAddress;
}

/** Who is calling. One IPv6 visitor holds a whole network of addresses, so those count as one. */
function callerOf(address = "") {
  if (!address.includes(":") || address.startsWith("::ffff:")) return address.replace("::ffff:", "");
  const [start, end] = address.split("%")[0].split("::");
  const parts = start ? start.split(":") : [];
  if (end !== undefined) parts.push(...Array(Math.max(0, 8 - parts.length - (end ? end.split(":").length : 0))).fill("0"));
  return parts.slice(0, 4).join(":");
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
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new HttpError(400, "That isn’t valid JSON."); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "That isn’t valid JSON.");
  return value;
}

/**
 * business: its public details. partners: only the businesses it trades with, with their public keys.
 * owner: for a real business, the fingerprint of the key in its owner's link. Only that link opens its books.
 * Without it, as on the example sites, every visitor gets their own books to try.
 * home: Debtlock's own website, which may watch these books when their owner opens it.
 * visitorHeader: set only behind a proxy that puts the visitor's address in this header.
 * pages: the folder with the business's own website. Debtlock adds its files under /debtlock/.
 */
export function createBusiness({ business, partners, pages, site, owner = null, home = null, privateKey, publicKey, dataFile, graceMs, approveMs, ai = {}, visitorHeader, log = () => {} }) {
  const store = new Store(dataFile);
  const circles = new Circles(store, partners, {
    graceMs, approveMs,
    sign: (facts, now) => signSlip(privateKey, { by: business.id, debtor: business.id, creditor: business.id, ...facts }, now),
    check: (slip, facts) => readSlip(slip, partners[facts.by].publicKey, { debtor: business.id, creditor: business.id, ...facts }) !== null,
  });
  const chat = createAi(ai, store, log);
  const secure = site.startsWith("https:");
  // With this prefix, a browser refuses a cookie of the same name set by a neighbouring address.
  const cookieName = `${secure ? "__Host-" : ""}debtlock_${business.id}`;
  const always = { ...HEADERS, ...(secure ? { "Strict-Transport-Security": "max-age=31536000" } : {}) };
  const limits = { open: new Limiter(30), act: new Limiter(120), read: new Limiter(600), peer: new Limiter(3000), ai: new Limiter(40) };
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
        const item = store.nextMessage(partner, Date.now());
        if (!item) return;
        const envelope = seal(privateKey, { id: item.id, books: item.books, from: business.id, to: partner, type: item.type, body: JSON.parse(item.body) }, Date.now());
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
        // A refused signature or time can come right again, so only a message they will never take is dropped.
        const settled = status === 200 || (status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status));
        if (settled) {
          if (status !== 200) log(`${partner} refused a ${item.type} message (${status})`);
          store.run("DELETE FROM outbox WHERE seq = ?", item.seq);
        } else {
          const wait = Math.min(30_000, 250 * 2 ** Math.min(item.tries, 7));
          store.run("UPDATE outbox SET tries = tries + 1, next_at = ? WHERE seq = ?", Date.now() + wait, item.seq);
          // Offline or busy, so leave them alone for now. Otherwise only this set of books has to wait.
          if (status === 0 || status === 429) return;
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
    if (owner && message.books !== ONLY) throw new HttpError(400, "There are no such books here.");
    store.tx(() => {
      if (!store.run("INSERT OR IGNORE INTO seen VALUES (?, ?)", `${message.from}:${message.id}`, now)) return;
      if (!store.openBooks(message.books, now)) throw new HttpError(503, "These books are full.");
      if (message.type === "debt" || message.type === "debt-answer") receiveDebt(store, message, now);
      else circles.receive(message, envelope, now);
    });
  }

  // ---- Who is asking ----

  /** The books this key opens, or null. */
  const opens = (key) => (owner ? booksOf(key) === owner && ONLY : booksOf(key)) || null;
  function ownerSession(request) {
    const cookie = (request.headers.cookie ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`));
    // The owner's key stays in their own cookie. We keep only what it opens.
    const [token, key] = cookie?.slice(cookieName.length + 1).split(".") ?? [];
    if (!isId(token) || !isId(key)) return null;
    const session = store.get("SELECT books, created_at FROM sessions WHERE token_hash = ? AND created_at > ?", digest(token), Date.now() - KEEP);
    return session && session.books === opens(key) ? { ...session, token, key } : null;
  }
  function needOwner(request) {
    const session = ownerSession(request);
    if (!session) throw new HttpError(401, "Open your books first.");
    return session.books;
  }
  const signedIn = (token, key) => ({
    "Set-Cookie": `${cookieName}=${token}.${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${KEEP / 1000}${secure ? "; Secure" : ""}`,
  });
  /** Books in use stay open: once a day, count the time again from now. */
  function renew(session, now) {
    if (now - session.created_at < 24 * 60 * 60 * 1000) return {};
    store.run("UPDATE sessions SET created_at = ? WHERE token_hash = ?", now, digest(session.token));
    store.touch(session.books, now);
    return signedIn(session.token, session.key);
  }

  // ---- What the owner's page shows ----

  /** key: only given where one visitor holds all the businesses' books, so links can carry it. */
  function view(books, rows = ROWS, key = null) {
    const side = (direction) => {
      // Confirmed debts and what circles have taken off them, newest first.
      const entries = store.all(`
        SELECT 'debt' AS kind, partner, reason, amount, asked, answer, NULL AS circle, created_at AS at, rowid AS n FROM debts WHERE books = ?1 AND direction = ?2 AND status = 'confirmed'
        UNION ALL
        SELECT 'cut', partner, NULL, -amount, NULL, NULL, circle, created_at, rowid FROM receipts WHERE books = ?1 AND direction = ?2
        ORDER BY at DESC, n DESC LIMIT ?3`, books, direction, rows + 1);
      return {
        total: business.partners.reduce((sum, id) => sum + store.balance(books, direction, id), 0),
        entries: entries.slice(0, rows).map((e) => ({ ...partner(e.partner), reason: e.reason, amount: e.amount, asked: e.asked, answer: e.answer, circle: e.circle })),
        more: entries.length > rows,
      };
    };
    const describe = (c) => ({
      id: c.id, phase: phase(c), role: c.role, amount: c.amount, ending: c.ending, byRule: c.by_rule === 1,
      owe: { ...partner(c.creditor), before: store.balance(books, "owe", c.creditor) + (c.owe === "cut" ? c.amount : 0) },
      owed: { ...partner(c.debtor), before: store.balance(books, "owed", c.debtor) + (c.owed === "cut" ? c.amount : 0) },
      firms: c.role === "starter" ? c.firms : null,
    });
    const latest = store.get(`SELECT * FROM circles WHERE books = ? ORDER BY (ending IS NULL AND NOT (owe = 'cut' AND owed = 'cut')
      AND NOT (owe = 'claimed' AND owe_deadline < ?)) DESC, created_at DESC, rowid DESC LIMIT 1`, books, Date.now());
    const search = store.get("SELECT created_at, batch FROM searches WHERE books = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", books);
    let searching = null;
    if (search && !(latest && (latest.batch === search.batch || latest.created_at >= search.created_at))) {
      searching = Date.now() - search.created_at < SEARCH_WAIT ? "looking" : "none";
    }
    const row = (d) => ({ id: d.id, direction: d.direction, partner: d.partner, ...partner(d.partner), amount: d.amount, reason: d.reason });
    const lists = {
      toConfirm: store.all("SELECT * FROM debts WHERE books = ? AND status = 'to_confirm' ORDER BY created_at LIMIT ?", books, rows + 1).map(row),
      waiting: store.all("SELECT * FROM debts WHERE books = ? AND status = 'waiting' ORDER BY created_at DESC LIMIT ?", books, rows + 1).map(row),
      refused: store.all("SELECT * FROM debts WHERE books = ? AND status = 'refused' AND mine = 1 ORDER BY created_at DESC LIMIT ?", books, rows + 1).map((d) => ({ ...row(d), answer: d.answer })),
    };
    const hidden = Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, list.length > rows]));
    for (const list of Object.values(lists)) list.length = Math.min(list.length, rows);
    return {
      books: key, only: owner !== null, home, id: business.id, ...lists, hidden,
      owe: side("owe"), owed: side("owed"),
      partners: business.partners.map((id) => ({ id, ...partner(id), owe: store.balance(books, "owe", id), owed: store.balance(books, "owed", id) })),
      rule: circles.rule(books),
      searching,
      circle: latest && searching === null ? describe(latest) : null,
    };
  }

  /** What Debtlock's own page draws: balances and progress, with no reasons or notes. */
  function watch(books) {
    const { partners: all, searching, circle } = view(books, 1);
    const c = circle && store.get("SELECT * FROM circles WHERE id = ?", circle.id);
    return {
      owe: Object.fromEntries(all.map((p) => [p.id, p.owe])), owed: Object.fromEntries(all.map((p) => [p.id, p.owed])),
      toConfirm: store.get("SELECT count(*) AS n FROM debts WHERE books = ? AND status = 'to_confirm'", books).n, searching,
      changedAt: store.get("SELECT max(created_at) AS at FROM debts WHERE books = ?", books).at ?? 0,
      circle: c && { id: c.id, phase: circle.phase, amount: c.amount, starter: c.role === "starter", owe: c.creditor, owed: c.debtor, reference: c.lock?.slice(0, 8) ?? null, at: c.created_at },
    };
  }

  // ---- Requests ----

  // Every public file is listed once at the start, so no request can name any other file.
  const files = new Map();
  const safe = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const fill = (html) => html.replaceAll("{{site}}", site).replaceAll("{{name}}", safe(business.name)).replace(/\{\{site:(\w+)\}\}/g, (_, id) => partners[id].site);
  for (const [path, file] of agentFiles({ business, partners, site })) files.set(path, file);
  listFiles(files, pages, "/", fill);
  listFiles(files, WEB, "/debtlock/");
  const partnerSites = Object.values(partners).map((p) => p.site);
  const accountsPolicy = policy({ connect: [...partnerSites, ...AI_ACCOUNTS], frames: partnerSites });
  const headersFor = (path, file) => ({
    ...(file.shared ? { "Access-Control-Allow-Origin": "*" } : {}),
    ...(file.framed ? { "Content-Security-Policy": policy({ framed: true }) } : {}),
    ...(path === "/accounts" ? { "Content-Security-Policy": accountsPolicy } : {}),
  });

  async function handle(request, response) {
    const now = Date.now();
    const [path, query = ""] = request.url.split("?", 2);
    const caller = callerOf(addressOf(request, visitorHeader));
    const reply = (status, body, type = "application/json; charset=utf-8", extra = {}) => {
      const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      response.writeHead(status, { ...always, "Content-Type": type, "Cache-Control": path.startsWith("/api/") || path.startsWith("/peer/") ? "no-store" : cacheFor(type), ...extra });
      response.end(request.method === "HEAD" ? undefined : data);
    };

    if (path === "/peer/message" && request.method === "POST") {
      if (!limits.peer.allow(caller, now)) throw new HttpError(429, "Slow down.");
      receive(await readJson(request));
      reply(200, { ok: true });
      deliver();
      return;
    }

    // Debtlock's own page, opened by someone who already has the books' id. It can only look.
    if (path === "/api/watch" && home && request.headers.origin === home) {
      const share = { "Access-Control-Allow-Origin": home, Vary: "Origin" };
      if (request.method === "OPTIONS") return reply(204, "", undefined, { ...share, "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
      if (request.method !== "POST" || !limits.read.allow(caller, now)) throw new HttpError(429, "Slow down and try again in a minute.");
      const { books: key } = await readJson(request);
      if (!isId(key)) throw new HttpError(400, "That link isn’t valid.");
      return reply(200, watch(booksOf(key)), undefined, share);
    }

    // A partner's agent asks, through our own bridge page, for the debts we share with that partner.
    if (path === "/peer/record" && request.method === "POST") {
      if (!limits.peer.allow(caller, now)) throw new HttpError(429, "Slow down.");
      const { pass } = await readJson(request);
      let asked;
      try { asked = open(pass, { me: business.id, partners, types: ["ask"] }, now); } catch { throw new HttpError(401, "This pass isn’t valid."); }
      const debts = sharedDebts(store, asked.books, asked.from);
      const who = (d) => (d.direction === "owe" ? `${business.name} owes ${partnerName(asked.from)}` : `${partnerName(asked.from)} owes ${business.name}`);
      const state = { confirmed: "confirmed by both", waiting: `waiting for ${partnerName(asked.from)} to confirm`, to_confirm: `waiting for ${business.name} to confirm`, refused: "refused" };
      return reply(200, {
        debts: debts.map((d) => ({ who: who(d), amount: pounds(d.amount), for: d.reason, note: d.note, date: d.date, status: state[d.status] })),
        record: seal(privateKey, { id: randomUUID(), books: asked.books, from: business.id, to: asked.from, type: "record", body: { debts } }, now),
      });
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const file = files.get(path);
      if (file) return reply(200, file.data, file.type, headersFor(path, file));
      if (path === "/") return reply(302, "", "text/plain", { Location: "/accounts" });
      if (path === "/.well-known/debtlock.json") return reply(200, { id: business.id, name: business.name, trade: business.trade, publicKey, maxFirms: MAX_FIRMS, example: owner === null }, undefined, { "Access-Control-Allow-Origin": "*" });
      if (path === "/api/receipt") {
        if (!limits.read.allow(caller, now)) throw new HttpError(429, "Slow down and try again in a minute.");
        const found = receipt(store, { business, partners }, needOwner(request), new URLSearchParams(query).get("circle") ?? "");
        if (!found) throw new HttpError(404, "There is no receipt here for that.");
        return reply(200, found);
      }
      if (path === "/api/state") {
        if (!limits.read.allow(caller, now)) throw new HttpError(429, "Slow down and try again in a minute.");
        const rows = Number(new URLSearchParams(query).get("rows") ?? ROWS);
        const session = ownerSession(request);
        if (!session) return reply(200, { open: false });
        return reply(200, { open: true, ...view(session.books, Number.isInteger(rows) && rows > 0 ? Math.min(rows, MAX_ROWS) : ROWS, home && session.key) }, undefined, renew(session, now));
      }
      const lost = files.get("/404");
      if (lost && !/^\/(api|ai|peer|debtlock|runtime|bridge|\.well-known)\//.test(path)) return reply(404, lost.data, lost.type);
      throw new HttpError(404, "Page not found.");
    }

    if (request.method !== "POST" || !/^\/(api|ai)\//.test(path)) throw new HttpError(404, "Page not found.");
    // Only this site's own pages may change anything.
    if (request.headers.origin !== site) throw new HttpError(403, "That request came from another site.");

    if (path === "/api/books") {
      if (!limits.open.allow(caller, now)) throw new HttpError(429, "Too many books opened. Try again in a minute.");
      const body = await readJson(request);
      if (body.books !== undefined && !isId(body.books)) throw new HttpError(400, "That link isn’t valid.");
      if (owner && body.books === undefined) throw new HttpError(401, "Use your owner’s link to open these accounts.");
      const key = body.books ?? randomBytes(24).toString("base64url");
      const books = opens(key);
      if (!books) throw new HttpError(403, "That link doesn’t open these accounts.");
      if (!store.openBooks(books, now)) throw new HttpError(503, "This service is full. Try again later.");
      const token = randomBytes(32).toString("base64url");
      store.addSession(digest(token), books, now);
      return reply(200, { books: key }, undefined, signedIn(token, key));
    }

    const books = needOwner(request);
    if (path === "/ai/chat/completions") {
      if (!limits.ai.allow(books, now)) throw new AiError(429, "That is a lot of questions at once. Try again in a minute.");
      return chat(await readJson(request, MAX_BODY), { books, caller }, response, always, now);
    }
    if (!limits.act.allow(books, now)) throw new HttpError(429, "Slow down and try again in a minute.");
    const body = await readJson(request, path === "/api/compare" ? 96 * 1024 : undefined);
    const action = path.match(/^\/api\/(offers|debts)\/([A-Za-z0-9_-]{1,64})\/(approve|decline|confirm|refuse|drop)$/);
    if (path === "/api/shared" || path === "/api/compare") {
      if (typeof body.partner !== "string" || !Object.hasOwn(partners, body.partner)) throw new HttpError(400, "Choose a business you trade with.");
      const ours = sharedDebts(store, books, body.partner);
      if (path === "/api/shared") {
        // The pass proves to that one partner that we are asking, for a few minutes.
        return reply(200, { debts: ours, pass: seal(privateKey, { id: randomUUID(), books, from: business.id, to: body.partner, type: "ask", body: {} }, now) });
      }
      let theirs = null;
      try {
        const record = open(body.record, { me: business.id, partners, types: ["record"] }, now);
        if (record.from === body.partner && record.books === books) theirs = readRecord(record.body);
      } catch { /* No signed record from them, so compare with our own side only. */ }
      return reply(200, { heardFromThem: theirs !== null, ...compare(ours, theirs) });
    }
    if (path === "/api/search") circles.search(books, now);
    else if (path === "/api/rule") circles.setRule(books, body.upTo, now);
    else if (path === "/api/debts") addDebt(store, partners, books, body, now);
    else if (action?.[1] === "offers" && action[3] === "approve") circles.approve(books, action[2], body.amount, now);
    else if (action?.[1] === "offers" && action[3] === "decline") circles.decline(books, action[2], now);
    else if (action?.[1] === "debts" && action[3] === "confirm") answerDebt(store, books, action[2], true, body, now);
    else if (action?.[1] === "debts" && action[3] === "refuse") answerDebt(store, books, action[2], false, body, now);
    else if (action?.[1] === "debts" && action[3] === "drop") dropDebt(store, books, action[2]);
    else throw new HttpError(404, "Page not found.");
    reply(200, { ok: true });
    deliver();
  }

  const answer = (request, response) => {
    handle(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      const known = error instanceof HttpError || error instanceof Refused || error instanceof AiError;
      if (!known) log(error.stack ?? String(error));
      const status = error.status && known ? error.status : error instanceof Refused ? 409 : 500;
      const message = known ? error.message : "Something went wrong. Try again.";
      // The assistant shows a plain-text reply to the owner as it is.
      const plain = request.url.startsWith("/ai/");
      response.writeHead(status, { ...always, "Content-Type": plain ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
      response.end(plain ? message : JSON.stringify({ error: message }));
    });
  };
  const server = createServer(answer);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;

  if (owner) store.openBooks(ONLY, Date.now());
  const timers = [
    setInterval(() => { const now = Date.now(); circles.expire(now); circles.applyRules(now); deliver(); }, 500),
    setInterval(() => { const now = Date.now(); if (owner) store.touch(ONLY, now); store.clean(now); for (const limit of Object.values(limits)) limit.sweep(now); }, 60_000),
  ];

  return {
    answer,
    listen: (port, host) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); }),
    close: () => new Promise((resolve) => {
      closed = true;
      timers.forEach(clearInterval);
      server.close(() => { store.close(); resolve(); });
      server.closeAllConnections();
    }),
  };
}
