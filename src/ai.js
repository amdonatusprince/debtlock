// Passes the assistant's model calls to Gemini. The key stays here and the page never sees it.
// An owner who connects their own account doesn't use this at all.
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const DEFAULT_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const MODEL = "gemini-3.8-flash";
// Where someone may connect their own AI account. Their page may contact these directly.
export const AI_ACCOUNTS = ["https://api.otari.ai", "https://eu.api.otari.ai", "https://generativelanguage.googleapis.com", "https://api.openai.com", "https://openrouter.ai"];
export const MAX_BODY = 3 * 1024 * 1024;
const MAX_TEXT = 60_000;
const ROLES = new Set(["system", "user", "assistant", "tool"]);
const PICTURE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export class AiError extends Error { constructor(status, message) { super(message); this.status = status; } }

/** Rebuild the request from the parts we allow, so nothing else in it reaches the provider. */
function rebuild(body) {
  const bad = () => new AiError(400, "The assistant sent a request this site doesn’t accept.");
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 100) throw bad();
  let text = 0, pictures = 0;
  const messages = body.messages.map((m) => {
    if (!m || !ROLES.has(m.role)) throw bad();
    const message = { role: m.role };
    if (typeof m.content === "string") { message.content = m.content; text += m.content.length; }
    else if (Array.isArray(m.content) && m.role === "user") {
      message.content = m.content.map((part) => {
        if (part?.type === "text" && typeof part.text === "string") { text += part.text.length; return { type: "text", text: part.text }; }
        if (part?.type === "image_url" && typeof part.image_url?.url === "string" && PICTURE.test(part.image_url.url)) {
          pictures += 1;
          return { type: "image_url", image_url: { url: part.image_url.url } };
        }
        throw bad();
      });
    } else if (m.content === null && m.role === "assistant") message.content = null;
    else throw bad();
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) { message.tool_calls = m.tool_calls; text += JSON.stringify(m.tool_calls).length; }
    if (m.role === "tool") { message.tool_call_id = String(m.tool_call_id ?? ""); message.name = String(m.name ?? ""); }
    return message;
  });
  const tools = Array.isArray(body.tools) ? body.tools : [];
  if (tools.length > 20 || tools.some((t) => t?.type !== "function")) throw bad();
  if (text + JSON.stringify(tools).length > MAX_TEXT || pictures > 1) throw new AiError(413, "That is too much for one message. Send a shorter one.");
  return {
    model: MODEL, messages, stream: true, max_tokens: 4096, reasoning_effort: "low",
    ...(tools.length ? { tools, tool_choice: "auto" } : {}),
  };
}

export function createAi({ key, url = DEFAULT_URL, perOwner = 150, perAddress = 300, perDay = 500, spare = () => true }, store, log) {
  return async function chat(body, { books, caller }, response, headers, now) {
    if (!key) throw new AiError(503, "The assistant isn’t switched on here. Connect your own AI account in AI settings.");
    const request = rebuild(body);
    if (!store.countCall(`books:${books}`, perOwner, now) || !store.countCall(`from:${caller}`, perAddress, now) || !store.countCall("all", perDay, now) || !spare(now)) {
      throw new AiError(429, "The assistant has reached today’s limit. It starts again tomorrow, or connect your own AI account in AI settings.");
    }
    const stop = new AbortController();
    response.once("close", () => stop.abort());
    let reply;
    try {
      reply = await fetch(`${url}/chat/completions`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(request), redirect: "error", signal: AbortSignal.any([stop.signal, AbortSignal.timeout(90_000)]),
      });
    } catch {
      throw new AiError(502, "The assistant couldn’t be reached. Try again.");
    }
    if (!reply.ok) {
      // The provider's own words may describe our account, so they go to our log only.
      log(`AI answered ${reply.status}: ${(await reply.text().catch(() => "")).replaceAll(key, "[key]").slice(0, 300)}`);
      throw new AiError(reply.status === 429 ? 429 : 502, reply.status === 429 ? "The assistant is busy. Try again in a minute." : "The assistant couldn’t answer. Try again.");
    }
    response.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
    await pipeline(Readable.fromWeb(reply.body), response).catch(() => response.destroy());
  };
}
