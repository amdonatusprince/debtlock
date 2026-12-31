// Debtlock's own website. It keeps no records: the page asks each business directly.
import { createServer } from "node:http";
import { join } from "node:path";
import { HEADERS, cacheFor, listFiles, policy } from "./files.js";

export function createHome({ site, businesses }) {
  const fill = (html) => html.replaceAll("{{site}}", site);
  const files = listFiles(new Map(), join(import.meta.dirname, "..", "home"), "/", fill);
  files.set("/businesses.json", { data: JSON.stringify(businesses), type: "application/json; charset=utf-8" });
  const headers = { ...HEADERS, "Content-Security-Policy": policy({ connect: businesses.map((b) => b.site) }), ...(site.startsWith("https:") ? { "Strict-Transport-Security": "max-age=31536000" } : {}) };
  const answer = (request, response) => {
    const read = request.method === "GET" || request.method === "HEAD";
    const file = read ? files.get(request.url.split("?")[0]) : null;
    const { data, type } = file ?? files.get("/404");
    response.writeHead(file ? 200 : read ? 404 : 405, { ...headers, "Content-Type": type, "Cache-Control": cacheFor(type) });
    response.end(request.method === "HEAD" ? undefined : data);
  };
  const server = createServer(answer);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return {
    answer,
    listen: (port, host) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); }),
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
