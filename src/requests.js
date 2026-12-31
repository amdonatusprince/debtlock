// What every service here does with a request before trusting it.
import { isIP } from "node:net";

/** Allow `limit` calls per minute for each key. */
export class Limiter {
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
export function addressOf(request, header) {
  const given = header ? request.headers[header.toLowerCase()] : undefined;
  return isIP(given ?? "") ? given : request.socket.remoteAddress;
}

/** Who is calling. One IPv6 visitor holds a whole network of addresses, so those count as one. */
export function callerOf(address = "") {
  if (!address.includes(":") || address.startsWith("::ffff:")) return address.replace("::ffff:", "");
  const [start, end] = address.split("%")[0].split("::");
  const parts = start ? start.split(":") : [];
  if (end !== undefined) parts.push(...Array(Math.max(0, 8 - parts.length - (end ? end.split(":").length : 0))).fill("0"));
  return parts.slice(0, 4).join(":");
}

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export async function readJson(request, limit = 16 * 1024) {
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
