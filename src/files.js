// The public files a service hands out, and the headers it sends with them.
import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".webp": "image/webp", ".jpg": "image/jpeg",
};
export const policy = ({ connect = [], frames = [], framed = false }) => [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "font-src 'self'", `connect-src 'self' ${connect.join(" ")}`.trim(),
  ...(frames.length ? [`frame-src ${frames.join(" ")}`] : []), "form-action 'self'", "base-uri 'none'", `frame-ancestors ${framed ? "*" : "'none'"}`,
].join("; ");
export const HEADERS = {
  "Content-Security-Policy": policy({}),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
};
export const cacheFor = (type) => (/^(font|image)\/(?!svg)/.test(type) ? "public, max-age=86400" : "no-cache");

const kept = new Map();
/** Read a file that never changes while running, once for all the businesses here. */
export function readOnce(path) {
  if (!kept.has(path)) kept.set(path, readFileSync(path));
  return kept.get(path);
}

/** Point a page's or stylesheet's own links into the folder its site lives in, such as "/bakery". */
export function within(base, text) {
  if (!base) return text;
  return text.replace(/\b(href|src)="\/(?!\/)/g, `$1="${base}/`).replace(/\bsrcset="[^"]*"/g, (set) => set.replace(/(["\s])\/(?!\/)/g, `$1${base}/`)).replace(/url\("\/(?!\/)/g, `url("${base}/`);
}

/** List a folder's files by the path they are served at. No request can name any other file. */
export function listFiles(files, folder, prefix, fill = (html) => html, base = "") {
  for (const name of readdirSync(folder)) {
    const type = TYPES[extname(name)];
    if (!type) continue;
    const data = readOnce(join(folder, name));
    files.set(prefix + (name === "index.html" ? "" : name.replace(/\.html$/, "")), { data: type.startsWith("text/html") ? within(base, fill(data.toString("utf8"))) : base && type.startsWith("text/css") ? within(base, data.toString("utf8")) : data, type });
  }
  return files;
}
