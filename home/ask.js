// Debtlock's own assistant. Its agents run here, in the visitor's browser, on the published network files.
import { Engine } from "/runtime/engine.js";
import { friendly, plain } from "/debtlock/answers.js";
import { account, finishSignIn, openSettings } from "/debtlock/settings.js";
import { h, money, toast } from "/debtlock/ui.js";
import { createRing } from "./ring.js";

const DOING = { CircleFinder: "Looking for a circle", SetupHelper: "Finding the right way to start", website_how_it_works: "Looking that up", website_draw_circle: "Drawing it" };
const IDEAS = ["I owe my baker £400, the baker owes a farm £600, and the farm owes me £500.", "Who can see my books?", "How do I add this to my website?"];
const picture = document.querySelector("#yours");
const still = { lit: new Set(), yes: new Set() };
let engine = null, busy = false;

const log = h("div", { className: "dl-log", hidden: true, tabIndex: 0, role: "log", "aria-label": "Conversation" });
const line = h("p", { className: "dl-status", role: "status" });
const status = (text) => { line.textContent = text && `${text}…`; };
const add = (node) => { log.append(node); log.hidden = false; log.scrollTop = log.scrollHeight; return node; };
const bubble = (who, text) => add(h("p", { className: `dl-said dl-${who}` }, text));

/** firms go round in the order they owe each other. */
function draw(firms, debts, caption) {
  const ring = createRing(picture, firms.map((name, i) => ({ id: String(i), name })), { links: false });
  const show = (key, words) => ring.show({ ...still, debts: Object.fromEntries(debts.map((d, i) => [`${i}>${(i + 1) % firms.length}`, d[key]])), caption: words, empty: !debts.length });
  show("before", caption);
  return show;
}
draw(["You", "Supplier", "Customer"], [], "Your circle");

const isYou = (name) => name.toLowerCase() === "you";
const whoOwes = ({ from, to }) => `${from} ${isYou(from) ? "owe" : "owes"} ${isYou(to) ? "you" : to}`;

export function showCircle({ firms, off, debts }) {
  // Two businesses that owe each other don't need a picture.
  const show = firms.length > 2 ? draw(firms, debts, "owed in all") : null;
  const list = h("ul", { className: "dl-change" }, debts.map((d) => h("li", {}, h("span", {}, whoOwes(d)), h("b", {}, `${money(d.before)} to ${money(d.after)}`))));
  const card = h("div", { className: "dl-card", role: "group", "aria-label": "Circle found" },
    h("p", { className: "dl-card-title" }, `${money(off)} could come off every debt`), list,
    show && h("div", { className: "dl-actions" }, h("button", {
      type: "button", className: "dl-main",
      onclick: (event) => {
        show("after", "still owed");
        event.currentTarget.parentElement.replaceWith(h("p", {}, "That’s only a picture. To do it for real, every business in the circle needs Debtlock. ", h("a", { href: "#add" }, "Get Debtlock")));
        if (matchMedia("(max-width: 860px)").matches) picture.scrollIntoView({ block: "center" });
      },
    }, "Show it cancelled")));
  add(card);
}

export function showStep({ way, name, trade }) {
  // The next page fills these in. They stay in this tab.
  try { sessionStorage.setItem("debtlock-yours", JSON.stringify({ name, trade })); } catch { /* They can type them again. */ }
  const hosted = way === "accounts_page";
  add(h("div", { className: "dl-card", role: "group", "aria-label": "Next step" },
    h("p", { className: "dl-card-title" }, hosted ? "Get an accounts page" : "Run it beside your website"),
    h("p", {}, hosted ? "Debtlock hosts it, so you don’t need a website." : "The guide fills in every command with your details."),
    h("div", { className: "dl-actions" }, h("a", { className: "dl-button dl-main", href: hosted ? "/start" : "/setup" }, hosted ? "Create my accounts page" : "Open the setup guide"))));
}

const say = h("textarea", {
  id: "dl-say", name: "message", rows: 1, maxLength: 1500, "data-agent-check": "input",
  oninput: () => grow(),
  onkeydown: (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); } },
});
const grow = () => { say.style.height = "auto"; say.style.height = `${Math.min(say.scrollHeight + 2, 200)}px`; };
const sendButton = h("button", { type: "submit", className: "dl-main", "data-agent-check": "send" }, "Ask");
const ideas = h("div", { className: "dl-ideas" }, IDEAS.map((text) => h("button", { type: "button", onclick: () => { say.value = text; send(); } }, text)));

function start() {
  engine = new Engine({ originUrl: location.origin, ...account() });
  engine.trace.addEventListener("event", ({ detail }) => {
    const doing = busy && detail.phase === "start" && DOING[detail.tool ?? detail.agent];
    if (doing) status(doing);
  });
}

async function send() {
  const text = say.value.trim();
  if (busy) return;
  if (!text) return say.focus();
  busy = true;
  sendButton.disabled = true;
  ideas.hidden = true;
  bubble("me", text);
  say.value = "";
  grow();
  status("Thinking");
  let answer = null, words = "";
  const write = (now) => { answer ??= bubble("them", ""); answer.textContent = now; log.scrollTop = log.scrollHeight; };
  try {
    if (!engine) start();
    if (!engine.top?.network) await engine.loadTop();
    engine.onAnswerDelta = (delta) => { words += delta; if (words.trim()) write(plain(words)); };
    const result = await engine.runTurn(text);
    write(plain(result.text) || "I couldn’t answer that. Try asking another way.");
  } catch (error) {
    answer?.remove();
    bubble("them", friendly(error)).setAttribute("role", "alert");
    say.value ||= text;
    grow();
  } finally {
    if (engine) engine.onAnswerDelta = null;
    busy = false;
    sendButton.disabled = false;
    status("");
  }
}

document.querySelector("#dl-talk").replaceChildren(log, line,
  h("form", { className: "dl-composer", onsubmit: (event) => { event.preventDefault(); send(); } },
    h("label", { htmlFor: "dl-say" }, "Say who owes whom, or ask a question"), say,
    h("div", { className: "dl-tools" }, h("button", { type: "button", onclick: () => { if (!busy) openSettings(() => { engine = null; }); } }, "AI settings"), sendButton)),
  ideas);
await finishSignIn().catch(() => toast("The Otari sign-in didn’t work. Try again."));
