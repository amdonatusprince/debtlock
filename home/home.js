// The live circle. Each business answers for its own books, and this page puts the answers together.
import { createRing, money } from "./ring.js";

const KEY = "debtlock-books", SEEN = "debtlock-seen";
const isId = (text) => /^[A-Za-z0-9_-]{16,64}$/.test(text ?? "");
const next = document.querySelector("#next");
const h = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};
const store = (area, key, value) => { try { if (value === undefined) return area.getItem(key); area.setItem(key, value); } catch { return null; } };

let adds = null; // The business a new bill is owed to, kept while a site that had books open is opened again.
let onward = null; // A business that already had books open, and is waiting to be opened again.
function whichBooks() {
  const link = new URLSearchParams(location.hash.slice(1)), shared = link.get("books");
  onward = link.get("open");
  adds = link.get("owe");
  if (isId(shared)) {
    history.replaceState(null, "", location.pathname);
    store(localStorage, KEY, shared);
    // Back from one of the businesses: return to the circle, not to the top of the page.
    if (!onward) document.querySelector("#try").scrollIntoView({ behavior: "instant" });
    return shared;
  }
  const kept = store(localStorage, KEY);
  if (isId(kept)) return kept;
  const made = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replaceAll("+", "-").replaceAll("/", "_");
  store(localStorage, KEY, made);
  return made;
}

const books = whichBooks();
const businesses = await fetch("/businesses.json").then((r) => r.json());
const ring = createRing(document.querySelector("#ring"), businesses);
const isName = (id) => businesses.some((b) => b.id === id);
const waiting = businesses.find((b) => b.id === onward);
if (waiting) location.replace(`${waiting.site}/accounts#books=${books}${isName(adds) ? `&owe=${adds}` : ""}`);
const after = (id) => businesses[(businesses.findIndex((b) => b.id === id) + 1) % businesses.length].id;
const nameOf = (id) => businesses.find((b) => b.id === id).name;
const siteOf = (id) => businesses.find((b) => b.id === id).site;
let used = false; // Until something is entered, never open these books in place of ones a site already has.
const open = (id, path = "/accounts") => `${siteOf(id)}${path}#${used ? "books" : "start"}=${books}`;

const ask = (b) => fetch(`${b.site}/api/watch`, {
  method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ books }), signal: AbortSignal.timeout(4000),
}).then((r) => (r.ok ? r.json() : null)).catch(() => null);

/** Put the answers together. Where two businesses share a debt, the one that owes it answers. */
function combine(answers) {
  const debts = {}, lit = new Set(), yes = new Set();
  for (const [id, a] of answers) {
    for (const [to, amount] of Object.entries(a.owe)) if (amount) debts[`${id}>${to}`] = amount;
    if (["offer", "waiting", "finishing"].includes(a.circle?.phase)) {
      lit.add(`${id}>${a.circle.owe}`).add(`${a.circle.owed}>${id}`);
      if (a.circle.phase !== "offer") yes.add(id);
    }
  }
  return { debts, lit, yes };
}

const step = (title, text, action) => ({ title, text, action });
const go = (id, label = `Open ${nameOf(id)}`, path) => ({ label, href: open(id, path) });
/** Open a business with its form ready for what it owes the next one. */
const owes = (id, label) => ({ label, href: `${open(id)}&owe=${after(id)}` });

/** The one thing to do next, from what the businesses actually say. */
function whatNext(answers, debts) {
  const all = [...answers];
  const find = (test) => all.find(([, a]) => test(a));
  const offer = find((a) => a.circle?.phase === "offer");
  if (offer) return step(`${nameOf(offer[0])} can clear ${money(offer[1].circle.amount)}`, "It needs every owner in the circle to approve.", go(offer[0]));
  if (find((a) => a.searching === "looking")) return step("Looking for a circle", "The question is going from website to website.");
  if (find((a) => a.circle?.phase === "finishing")) return step("Cancelling", "Every owner approved.");
  const waiting = find((a) => a.circle?.phase === "waiting");
  if (waiting) return step("Passing the offer on", "The next owner is being asked.");
  const confirm = find((a) => a.toConfirm > 0);
  if (confirm) return step(`${nameOf(confirm[0])} has ${confirm[1].toConfirm === 1 ? "a bill" : `${confirm[1].toConfirm} bills`} to confirm`, "A bill counts only when both businesses agree on it.", go(confirm[0]));
  const done = lastDone(all);
  if (done) {
    const [id, { circle }] = done.starter;
    return step(`${money(circle.amount)} came off every debt`, `${money(circle.amount * done.members.length)} of debt is gone, and no money moved.`, go(id, "See a receipt", `/receipt?circle=${encodeURIComponent(circle.id)}`));
  }
  const asker = find((a) => sum(a.owe) > 0 && sum(a.owed) > 0);
  const idle = all.find(([, a]) => sum(a.owe) === 0 && sum(a.owed) > 0);
  if (idle) return step(`What does ${nameOf(idle[0])} owe ${nameOf(after(idle[0]))}?`, "Any amount will do. It joins the next business to the circle.", owes(idle[0], "Add the next bill"));
  if (asker) return step("They all owe each other", `Open ${nameOf(asker[0])} and press “Find a way out”.`, go(asker[0]));
  if (Object.keys(debts).length) return step("Add the next debt", "Each business adds what it owes, and the other confirms it.", go(all[0][0]));
  const first = all[0][0];
  return step(`What does ${nameOf(first)} owe ${nameOf(after(first))}?`, "Any amount will do. Next, the other business confirms it on its own website.", owes(first, "Add the first bill"));
}
const sum = (side) => Object.values(side).reduce((a, b) => a + b, 0);

function lastDone(all) {
  const done = all.filter(([, a]) => a.circle?.phase === "done");
  const starter = done.find(([, a]) => a.circle.starter);
  if (!starter) return null;
  const members = done.filter(([, a]) => a.circle.reference === starter[1].circle.reference);
  // A debt entered since then means the owners have moved on.
  const newest = Math.max(...all.map(([, a]) => a.changedAt));
  return members.length > 1 && newest < starter[1].circle.at ? { starter, members } : null;
}

const stages = [...document.querySelectorAll("#stages li")];
/** Show how far the circle has got: bills, then a way out, then approvals. */
function mark(all) {
  const has = (...phases) => all.some(([, a]) => phases.includes(a.circle?.phase));
  const linked = all.every(([, a]) => sum(a.owe) > 0 && sum(a.owed) > 0);
  const now = lastDone(all) ? 3 : has("offer", "waiting", "finishing") ? 2 : linked ? 1 : 0;
  stages.forEach((item, i) => {
    item.classList.toggle("done", i < now);
    if (i === now) item.setAttribute("aria-current", "step"); else item.removeAttribute("aria-current");
  });
}

let written = "";
function write({ title, text, action }) {
  const key = JSON.stringify([title, text, action]);
  if (key === written) return;
  written = key;
  const focused = next.contains(document.activeElement);
  next.replaceChildren(...[h("h3", {}, title), h("p", {}, text), action && h("a", { className: "button", href: action.href }, action.label)].filter(Boolean));
  next.setAttribute("aria-busy", "false");
  if (focused) next.querySelector("a")?.focus();
}

let drawn = "", heldSince = 0, held = null;
function paint(view) {
  const key = JSON.stringify([view.debts, [...view.lit].sort(), [...view.yes].sort(), view.caption, used]);
  if (key === drawn) return;
  drawn = key;
  ring.show(view, (b) => open(b.id));
  store(sessionStorage, SEEN, JSON.stringify({ books, debts: view.debts, caption: view.caption, empty: view.empty }));
}

async function look() {
  const answers = new Map((await Promise.all(businesses.map(async (b) => [b.id, await ask(b)]))).filter(([, a]) => a));
  if (!answers.size) return write(step("The businesses can’t be reached", "This page tries again every few seconds."));
  const all = [...answers];
  mark(all);
  used ||= all.some(([, a]) => a.changedAt > 0);
  const view = combine(answers);
  view.caption = Object.keys(view.debts).length ? "owed in all" : "Nothing owed yet";
  if (lastDone(all)) view.caption = "still owed";
  else view.empty = !Object.keys(view.debts).length;

  // The debts drop one website at a time, within a moment. Hold the picture until the last one has.
  const phases = all.map(([, a]) => a.circle?.phase);
  const dropping = phases.includes("finishing") || (phases.includes("done") && phases.includes("waiting"));
  if (dropping && held && Date.now() - (heldSince ||= Date.now()) < 10_000) {
    paint({ ...held, lit: new Set([...held.lit, ...view.lit]), yes: new Set([...held.yes, ...view.yes]) });
  } else {
    heldSince = 0;
    held = view;
    paint(view);
  }
  if (answers.size < businesses.length) {
    const missing = businesses.find((b) => !answers.has(b.id));
    return write(step(`${missing.name} can’t be reached`, "Its messages are kept, and go through when it is back."));
  }
  write(whatNext(answers, view.debts));
}

// Start from what this tab last showed, so a drop that happened meanwhile can still be seen.
const last = JSON.parse(store(sessionStorage, SEEN) ?? "null");
if (last?.books === books) {
  paint({ debts: last.debts, lit: new Set(), yes: new Set(), caption: last.caption, empty: last.empty });
  await new Promise((resolve) => setTimeout(resolve, 500));
}
// Coming back with the Back button: the books may have changed since.
addEventListener("pageshow", (event) => { if (event.persisted && store(localStorage, KEY) !== books) location.reload(); });
async function run() {
  if (!document.hidden) await look().catch(() => {});
  setTimeout(run, 800);
}
run();
