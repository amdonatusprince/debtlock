// Signed messages between trading partners.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

const LIFE = 5 * 60 * 1000;
const SKEW = 60 * 1000;
const TYPES = ["debt", "debt-answer", "search", "promise", "release", "receipt", "late", "decline"];
const ID = /^[A-Za-z0-9_-]{16,64}$/;

export const isId = (value) => typeof value === "string" && ID.test(value);
export const isAmount = (value) => Number.isSafeInteger(value) && value > 0 && value <= 100_000_000;

/**
 * The name partners know a set of books by. The owner's key opens the books. Partners only ever
 * get this name, and can't work the key out from it.
 */
export const booksOf = (key) => createHash("sha256").update(`debtlock books ${key}`).digest("base64url");

export function seal(privateKey, { id, books, from, to, type, body }, now) {
  const payload = JSON.stringify({ v: 1, id, books, from, to, type, body, sentAt: now, expiresAt: now + LIFE });
  const signature = sign(null, Buffer.from(payload), createPrivateKey(privateKey)).toString("base64url");
  return { payload, signature };
}

/** Return the message, or throw if it isn't a fresh message of these types to us from a partner we know. */
export function open(envelope, { me, partners, types = TYPES }, now) {
  if (typeof envelope?.payload !== "string" || typeof envelope?.signature !== "string") throw new Error("Malformed message");
  let message;
  try { message = JSON.parse(envelope.payload); } catch { throw new Error("Malformed message"); }
  const partner = typeof message?.from === "string" && Object.hasOwn(partners, message.from) ? partners[message.from] : null;
  if (!partner) throw new Error("Unknown sender");
  const good = verify(null, Buffer.from(envelope.payload), createPublicKey(partner.publicKey), Buffer.from(envelope.signature, "base64url"));
  if (!good) throw new Error("Bad signature");
  if (message.v !== 1 || message.to !== me) throw new Error("Not addressed to this business");
  if (!isId(message.id) || !isId(message.books) || !types.includes(message.type)) throw new Error("Malformed message");
  if (message.body === null || typeof message.body !== "object") throw new Error("Malformed message");
  if (!Number.isSafeInteger(message.sentAt) || !Number.isSafeInteger(message.expiresAt)) throw new Error("Malformed message");
  if (message.sentAt > now + SKEW || message.expiresAt < now || message.expiresAt - message.sentAt > LIFE) throw new Error("Message has expired");
  return message;
}
