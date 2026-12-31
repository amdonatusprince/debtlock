// Debtlock's own website. Its page asks each business directly, its agents help visitors, and it can
// set up accounts for a new business.
import { createServer } from "node:http";
import { join } from "node:path";
import { homeFiles } from "./agents.js";
import { AI_ACCOUNTS, AiError, MAX_BODY, createAi } from "./ai.js";
import { download } from "./download.js";
import { HEADERS, cacheFor, listFiles, policy } from "./files.js";
import { DayCount, HttpError, Limiter, addressOf, callerOf, readJson } from "./requests.js";

/** hosting: makes accounts for businesses that have nowhere to run Debtlock themselves. */
export function createHome({ site, businesses, hosting = null, ai = {}, visitorHeader, log = () => {} }) {
  const limit = new Limiter(20), asks = new Limiter(40);
  const chat = createAi(ai, new DayCount(), log);
  const fill = (html) => html.replaceAll("{{site}}", site);
  const files = listFiles(new Map(), join(import.meta.dirname, "..", "home"), "/", fill);
  listFiles(files, join(import.meta.dirname, "..", "web"), "/debtlock/");
  for (const [path, file] of homeFiles({ site })) files.set(path, file);
  files.set("/businesses.json", { data: JSON.stringify(businesses), type: "application/json; charset=utf-8" });
  files.set("/debtlock.tgz", { data: download(site), type: "application/gzip" });
  const headers = { ...HEADERS, "Content-Security-Policy": policy({ connect: [...businesses.map((b) => b.site), ...AI_ACCOUNTS] }), ...(site.startsWith("https:") ? { "Strict-Transport-Security": "max-age=31536000" } : {}) };
  async function act(request, response) {
    const path = request.url.split("?")[0], now = Date.now(), caller = callerOf(addressOf(request, visitorHeader));
    let status = 200, body;
    try {
      if (request.headers.origin !== site) throw new HttpError(403, "That request came from another site.");
      if (path === "/ai/chat/completions") {
        if (!asks.allow(caller, now)) throw new AiError(429, "That is a lot of questions at once. Try again in a minute.");
        return await chat(await readJson(request, MAX_BODY), { books: caller, caller }, response, headers, now);
      }
      if (!limit.allow(caller, now)) throw new HttpError(429, "Slow down and try again in a minute.");
      const sent = await readJson(request, 4096);
      body = path === "/api/start" ? hosting.create(sent, caller) : hosting.invited(sent.invite);
    } catch (error) {
      const known = error instanceof HttpError || error instanceof AiError;
      if (!known) log(error.stack ?? String(error));
      status = known ? error.status : 500;
      body = { error: known ? error.message : "Something went wrong. Try again." };
    }
    for (const each of [limit, asks]) if (each.hits.size > 5000) each.sweep(now);
    response.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(status === 200 ? {} : { Connection: "close" }) });
    response.end(JSON.stringify(body));
  }
  const answer = (request, response) => {
    const path = request.url.split("?")[0];
    if (request.method === "POST" && (path === "/ai/chat/completions" || (hosting && /^\/api\/(start|invited)$/.test(path)))) return void act(request, response);
    const read = request.method === "GET" || request.method === "HEAD";
    const file = read ? files.get(path) : null;
    const { data, type } = file ?? files.get("/404");
    response.writeHead(file ? 200 : read ? 404 : 405, {
      ...headers, "Content-Type": type, "Cache-Control": cacheFor(type),
      ...(file?.shared ? { "Access-Control-Allow-Origin": "*" } : {}), ...(file?.framed ? { "Content-Security-Policy": policy({ framed: true }) } : {}),
    });
    response.end(request.method === "HEAD" ? undefined : data);
  };
  const server = createServer((request, response) => (hosting?.at(request) ?? { answer }).answer(request, response));
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return {
    answer,
    listen: (port, host) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); }),
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
