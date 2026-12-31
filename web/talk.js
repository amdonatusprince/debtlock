// The assistant on the accounts page. The agents run here, in the owner's browser, on the
// published network files. This file shows the conversation and asks before anything leaves.
import { Engine } from "../runtime/engine.js";
import { friendly, plain } from "./answers.js";
import { attach, readFile } from "./attach.js";
import { addToLog, askCard, useLog } from "./cards.js";
import { account, finishSignIn, openSettings } from "./settings.js";
import { BASE } from "./session.js";
import { h, money, toast } from "./ui.js";

const DOING = {
  Reader: "Reading what you sent", Reconciler: "Checking both sides",
  website_read_books: "Looking at your books", website_how_it_works: "Looking that up", website_start_search: "Asking the businesses you owe",
  website_read_attachment: "Reading your document", website_draft_debts: "Drafting", website_draft_rule: "Drafting a rule", website_read_our_side: "Reading your side",
  website_compare_sides: "Comparing both sides", website_draft_reply: "Drafting a reply",
};

let engine = null;
let state = () => null;
let busy = false;
let file = null;

function start() {
  engine = new Engine({ originUrl: location.origin + BASE, ...account() });
  engine.onConsent = async ({ peerLabel, requestText }) => {
    status("");
    const yes = await askCard({ title: `Ask ${peerLabel}?`, text: `Their assistant will see your business name and this question: ${requestText}`, yes: "Ask them", no: "Don’t ask" });
    status(yes ? `Asking ${peerLabel}` : "Carrying on without them");
    return yes ? "allow" : "decline";
  };
  // The engine asks before contacting another web address. Businesses can also share one address, in folders, so ask here for those.
  const resolve = engine.resolveRemote.bind(engine);
  engine.resolveRemote = async (ref, ...rest) => {
    const session = await resolve(ref, ...rest);
    const { origin, href } = new URL(ref, location.href);
    if (origin !== location.origin) return session;
    const peerLabel = state().partners.find((p) => p.site && href.startsWith(`${p.site}/`))?.name ?? "this business";
    return {
      invoke: async (request, options) => await engine.requestConsent({ kind: "network", peerLabel, peerOrigin: href, requestText: request.user_message.text }, options.composition) === "allow"
        ? session.invoke(request, options)
        : { result: `The owner said no to asking ${peerLabel}. Carry on without it.`, slyData: {} },
    };
  };
  engine.onActionConfirm = async () => {
    status("");
    const yes = await askCard({ title: "Look for a way out?", text: "This asks the businesses you owe. They see the most it could clear. Nothing is cancelled yet.", yes: "Start search", no: "Not now" });
    if (yes) status("Asking the businesses you owe");
    return yes;
  };
  engine.trace.addEventListener("event", ({ detail }) => {
    if (busy && detail.phase === "start" && (detail.kind === "tool" || detail.kind === "agent")) {
      const doing = DOING[detail.tool ?? detail.agent];
      if (doing) status(doing);
    }
  });
}

const log = h("div", { className: "dl-log", hidden: true, tabIndex: 0, role: "log", "aria-label": "Conversation" });
const line = h("p", { className: "dl-status", role: "status" });
const status = (text) => { line.textContent = text && `${text}…`; };
const say = h("textarea", {
  id: "dl-say", name: "message", rows: 1, maxLength: 2000, "data-agent-check": "input",
  oninput: () => grow(),
  onkeydown: (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  },
});
const grow = () => { say.style.height = "auto"; say.style.height = `${Math.min(say.scrollHeight + 2, 200)}px`; };
const picker = h("input", { type: "file", accept: "image/*,.csv,.tsv,.txt", hidden: true, onchange: () => { choose(picker.files[0]); picker.value = ""; } });
const chosen = h("p", { className: "dl-file", hidden: true });
const sendButton = h("button", { type: "submit", "data-agent-check": "send" }, "Send");
const ideas = h("div", { className: "dl-ideas" });

function choose(next) {
  file = next ?? null;
  chosen.hidden = !file;
  chosen.replaceChildren(...(file ? [h("span", {}, file.name), h("button", { type: "button", "aria-label": `Remove ${file.name}`, onclick: () => { choose(null); say.focus(); } }, "Remove")] : []));
  if (file) say.focus();
}

function suggest() {
  const s = state();
  const ask = s.toConfirm[0];
  const list = [
    ask && `Is ${ask.name}’s ${money(ask.amount)} right?`,
    s.owe.total > 0 && "Who do we owe the most?",
    s.owe.total > 0 && !s.circle && "Is there a way out of what we owe?",
    "How does cancelling debts work?",
    "Who can see our books?",
  ].filter(Boolean).slice(0, 3);
  ideas.replaceChildren(...list.map((text) => h("button", { type: "button", onclick: () => { say.value = text; send(); } }, text)));
}

const bubble = (who, text) => addToLog(h("p", { className: `dl-said dl-${who}` }, text));

async function send() {
  const text = say.value.trim();
  if (busy) return;
  if (!text && !file) return say.focus();
  busy = true;
  sendButton.disabled = true;
  ideas.hidden = true;
  const sent = file;
  bubble("me", [text, sent && `Attached: ${sent.name}`].filter(Boolean).join("\n"));
  say.value = "";
  grow();
  choose(null);
  status("Thinking");
  let answer = null;
  const write = (words) => {
    answer ??= bubble("them", "");
    answer.textContent = words;
    log.scrollTop = log.scrollHeight;
  };
  try {
    if (!engine) start();
    if (!engine.top?.network) await engine.loadTop();
    if (sent) {
      status("Reading your document");
      attach(await readFile(sent, engine.top.llm, account().modelOverride || engine.callerModel()));
      status("Thinking");
    }
    let words = "";
    engine.onAnswerDelta = (delta) => { words += delta; if (words.trim()) write(plain(words)); };
    const request = [text || "Add the debts in this document.", sent && `(The owner attached a document named "${sent.name.replace(/[^\w .-]/g, "").slice(0, 60)}".)`].filter(Boolean).join("\n");
    const result = await engine.runTurn(request);
    write(plain(result.text) || "I couldn’t answer that. Try asking another way.");
  } catch (error) {
    answer?.remove();
    const failed = bubble("them", friendly(error));
    failed.setAttribute("role", "alert");
    say.value ||= text;
    grow();
    if (sent && !file) choose(sent);
  } finally {
    engine && (engine.onAnswerDelta = null);
    busy = false;
    sendButton.disabled = false;
    status("");
  }
}

export async function startTalk(place, getState) {
  state = getState;
  useLog(log);
  place.append(
    log, line,
    h("form", { className: "dl-composer", onsubmit: (event) => { event.preventDefault(); send(); } },
      h("label", { htmlFor: "dl-say" }, "Ask about your accounts, or describe a debt"),
      say, chosen, picker,
      h("div", { className: "dl-tools" },
        h("button", { type: "button", "aria-label": "Attach an invoice", onclick: () => picker.click() }, "Attach"),
        h("button", { type: "button", onclick: () => { if (!busy) openSettings(() => { engine = null; }); } }, "AI settings"),
        sendButton)),
    ideas);
  suggest();
  document.addEventListener("debtlock:shown", () => { if (!ideas.hidden) suggest(); });
  place.addEventListener("dragover", (event) => event.preventDefault());
  place.addEventListener("drop", (event) => { event.preventDefault(); if (event.dataTransfer.files[0]) choose(event.dataTransfer.files[0]); });
  await finishSignIn().catch(() => toast("The Otari sign-in didn’t work. Try again."));
}
