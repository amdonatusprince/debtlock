// The owner's accounts page. All text goes in as text, never as HTML.
import { arrive, call, carry, notice } from "./session.js";
import { circle as drawCircle } from "./circle.js";
import { act, h, money, toast } from "./ui.js";
import { openForm, openRule } from "./form.js";
import { startTalk } from "./talk.js";

const page = document.querySelector("#debtlock");
const top = h("div", { id: "dl-top", "aria-live": "polite" });
const app = h("div", { id: "dl-books", "aria-live": "polite" });
let rows = 5;
let shown = "";
let state = null;

const site = (partner, text = partner.name) => (partner.site ? h("a", { href: partner.site, "data-partner": "" }, text) : text);

const receiptOf = (circle) => `/receipt?circle=${encodeURIComponent(circle)}`;
const isEmpty = () => ![state.owe.entries, state.owed.entries, state.toConfirm, state.waiting, state.refused].some((list) => list.length);
const add = (className = "") => h("button", { className, onclick: () => openForm(state.partners) }, "Add a debt");

// ---- The one thing to do next ----

function change(c) {
  const line = (text, before) => h("li", {}, h("span", {}, text), h("b", {}, `${money(before)} to ${money(before - c.amount)}`));
  return h("ul", { className: "dl-change" },
    line(`${c.owed.name} owes you`, c.owed.before),
    line(`You owe ${c.owe.name}`, c.owe.before));
}

function next() {
  const { circle: c, searching } = state;
  const find = (label, className = "dl-main") => h("button", { className, onclick: (e) => act(e.currentTarget, "Looking…", "/api/search") }, label);
  const panel = (...children) => h("section", { className: "dl-next" }, ...children);
  const picture = (caption, look) => drawCircle({ ...c, money, caption, state: look });

  if (searching === "looking") return panel(h("h2", {}, "Asking the businesses you owe"));
  if (searching === "none") return panel(h("h2", {}, "No way out found yet"), find("Look again"));
  if (c?.phase === "offer") {
    return panel(picture("can be cancelled", "open"), change(c),
      h("p", {}, "Nothing changes unless every owner approves."),
      h("div", { className: "dl-actions" },
        h("button", { className: "dl-main", onclick: (e) => act(e.currentTarget, "Approving…", `/api/offers/${c.id}/approve`, { amount: c.amount }) }, `Approve ${money(c.amount)}`),
        h("button", { onclick: (e) => act(e.currentTarget, "Declining…", `/api/offers/${c.id}/decline`) }, "Decline")));
  }
  if (c?.phase === "waiting" || c?.phase === "finishing") {
    return panel(picture(c.phase === "waiting" ? "waiting for approval" : "being cancelled", "open"),
      h("h2", {}, c.byRule ? "Approved by your rule" : "You approved"),
      c.phase === "waiting" && h("p", {}, "The offer went to ", site(c.owed), "."));
  }
  if (c?.phase === "done") return panel(picture("cancelled", "closed"), change(c), c.byRule && h("p", {}, "Approved by your rule."),
    h("div", { className: "dl-actions" },
      h("a", { className: "dl-button dl-main", href: receiptOf(c.id) }, "See receipt"),
      state.owe.total > 0 && find("Find another way out", "")));
  if (c?.phase === "ended") {
    const why = { "you declined": "You declined the offer", declined: "Another owner declined" }[c.ending] ?? "The offer ran out of time";
    return panel(h("h2", {}, why), h("p", {}, "No debts were changed."), state.owe.total > 0 && find("Look again"));
  }
  if (!state.owe.total) return isEmpty() ? panel(h("h2", {}, "No debts yet"), h("p", {}, "Add one you owe or are owed. It counts once the other business confirms it."), add("dl-main")) : null;
  return panel(h("h2", {}, "Check whether some of this can be cancelled"), find("Find a way out"));
}

// ---- The ledger ----

function side(title, { total, entries, more }) {
  return h("section", { className: "dl-side" },
    h("h2", {}, title),
    h("p", { className: "dl-total" }, money(total)),
    h("ul", { className: "dl-rows" }, entries.map((entry) => h("li", {},
      h("div", {}, site(entry), h("span", {}, entry.reason ?? h("a", { href: receiptOf(entry.circle) }, "Cancelled in a circle")),
        entry.asked && h("span", {}, `${money(entry.asked - entry.amount)} taken off${entry.answer ? `: ${entry.answer}` : ""}`)),
      h("b", {}, money(entry.amount))))),
    more && h("button", { onclick: () => { rows += 20; refresh(); } }, "Show more"));
}

const sentence = (d) => (d.direction === "owe"
  ? ["You owe ", site(d), ` ${money(d.amount)} for: ${d.reason}`]
  : [site(d), ` owes you ${money(d.amount)} for: ${d.reason}`]);

function questions() {
  if (!state.toConfirm.length) return null;
  return h("section", {}, h("h2", {}, "Is this right?"), h("ul", { className: "dl-ask" }, state.toConfirm.map((d) => h("li", {},
    h("p", {}, sentence(d)),
    h("div", { className: "dl-actions" },
      h("button", { onclick: (e) => act(e.currentTarget, "Confirming…", `/api/debts/${d.id}/confirm`) }, "Confirm debt"),
      h("button", { onclick: (e) => act(e.currentTarget, "Sending…", `/api/debts/${d.id}/refuse`) }, "Not right"))))));
}

function unconfirmed() {
  if (!state.waiting.length) return null;
  return h("section", {}, h("h2", {}, "Waiting for the other business to confirm"), h("ul", { className: "dl-ask" }, state.waiting.map((d) => h("li", {}, h("p", {}, sentence(d))))));
}

function turnedDown() {
  if (!state.refused.length) return null;
  return h("section", {}, h("h2", {}, "They say this isn't right"), h("ul", { className: "dl-ask" }, state.refused.map((d) => h("li", {},
    h("p", {}, sentence(d), d.answer && h("span", { className: "dl-why" }, d.answer)),
    h("button", { onclick: (e) => act(e.currentTarget, "Removing…", `/api/debts/${d.id}/drop`) }, "Remove")))));
}

function approvals() {
  return h("section", { className: "dl-rule" }, h("div", {},
    h("h2", {}, "Approval rule"),
    h("p", {}, state.rule ? `Cancellations up to ${money(state.rule)} go ahead without asking you. Larger ones wait for you.` : "Every cancellation waits for you to approve it.")),
  h("button", { onclick: () => openRule(state.rule) }, state.rule ? "Change rule" : "Set a rule"));
}

function render() {
  const focused = document.activeElement?.closest("#dl-top button, #dl-books button")?.textContent;
  const empty = isEmpty();
  const first = next();
  top.replaceChildren(...(first ? [first] : []));
  top.hidden = !first;
  app.replaceChildren(...[
    questions(), turnedDown(),
    !empty && h("div", { className: "dl-sides" }, side("You are owed", state.owed), side("You owe", state.owe)),
    unconfirmed(),
    !empty && approvals(),
    h("div", { className: "dl-foot" }, !empty && add(), h("p", {}, "Accounts by ", site({ name: "Debtlock", site: state.home }))),
  ].filter(Boolean));
  page.setAttribute("aria-busy", "false");
  carry(state);
  notice(state);
  if (focused) [...page.querySelectorAll("#dl-top button, #dl-books button")].find((b) => b.textContent === focused)?.focus();
}

function show(latest) {
  const text = JSON.stringify(latest);
  if (text === shown) return;
  shown = text;
  state = latest;
  render();
  document.dispatchEvent(new Event("debtlock:shown"));
}
const refresh = async () => show(await call(`/api/state?rows=${rows}`));

async function begin() {
  let open = await arrive(rows);
  if (!open) {
    await call("/api/books", {});
    open = await call(`/api/state?rows=${rows}`);
  }
  const talk = h("section", { id: "dl-talk", "aria-label": "Assistant" });
  page.replaceChildren(top, talk, app);
  show(open);
  startTalk(talk, () => state);
  document.addEventListener("debtlock:changed", () => refresh().catch((error) => toast(error.message)));
}

async function poll() {
  if (!document.hidden) await refresh().catch(() => {});
  setTimeout(poll, state?.searching === "looking" ? 400 : 1500);
}

begin().then(poll).catch((error) => {
  page.setAttribute("aria-busy", "false");
  page.replaceChildren(h("section", { className: "dl-next" }, h("h2", {}, error.message), h("button", { className: "dl-main", onclick: () => location.reload() }, "Try again")));
});
