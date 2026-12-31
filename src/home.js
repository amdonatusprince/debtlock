// Debtlock's own website. Its page asks each business directly, and it can set up accounts for a new one.
import { createServer } from "node:http";
import { join } from "node:path";
import { download } from "./download.js";
import { HEADERS, cacheFor, listFiles, policy } from "./files.js";
import { HttpError, Limiter, addressOf, callerOf, readJson } from "./requests.js";

/** hosting: makes accounts for businesses that have nowhere to run Debtlock themselves. */
export function createHome({ site, businesses, hosting = null, visitorHeader, log = () => {} }) {
  const limit = new Limiter(20);
  const fill = (html) => html.replaceAll("{{site}}", site);
  const files = listFiles(new Map(), join(import.meta.dirname, "..", "home"), "/", fill);
  files.set("/businesses.json", { data: JSON.stringify(businesses), type: "application/json; charset=utf-8" });
  files.set("/debtlock.tgz", { data: download(site), type: "application/gzip" });
  const headers = { ...HEADERS, "Content-Security-Policy": policy({ connect: businesses.map((b) => b.site) }), ...(site.startsWith("https:") ? { "Strict-Transport-Security": "max-age=31536000" } : {}) };
  async function act(request, response) {
    const path = request.url.split("?")[0], now = Date.now(), caller = callerOf(addressOf(request, visitorHeader));
    let status = 200, body;
    try {
      if (request.headers.origin !== site) throw new HttpError(403, "That request came from another site.");
      if (!limit.allow(caller, now)) throw new HttpError(429, "Slow down and try again in a minute.");
      const sent = await readJson(request, 4096);
      body = path === "/api/start" ? hosting.create(sent, caller) : hosting.invited(sent.invite);
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known) log(error.stack ?? String(error));
      status = known ? error.status : 500;
      body = { error: known ? error.message : "Something went wrong. Try again." };
    }
    if (limit.hits.size > 5000) limit.sweep(now);
    response.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(status === 200 ? {} : { Connection: "close" }) });
    response.end(JSON.stringify(body));
  }
  const answer = (request, response) => {
    if (hosting && request.method === "POST" && /^\/api\/(start|invited)$/.test(request.url.split("?")[0])) return void act(request, response);
    const read = request.method === "GET" || request.method === "HEAD";
    const file = read ? files.get(request.url.split("?")[0]) : null;
    const { data, type } = file ?? files.get("/404");
    response.writeHead(file ? 200 : read ? 404 : 405, { ...headers, "Content-Type": type, "Cache-Control": cacheFor(type) });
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
