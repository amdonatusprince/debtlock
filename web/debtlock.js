// The owner's accounts page. All text goes in as text, never as HTML.
import { arrive, call, carry, notice } from "./session.js";
import { circle as drawCircle } from "./circle.js";

const app = document.querySelector("#debtlock");
const toasts = document.createElement("div");
toasts.id = "dl-toasts";
toasts.setAttribute("role", "status");
document.body.append(toasts);
let rows = 5;
let shown = "";
let state = null;

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

const money = (pence) => new Intl.NumberFormat("en-GB", {
  style: "currency", currency: "GBP", minimumFractionDigits: pence % 100 ? 2 : 0,
}).format(pence / 100).replace("-", "\u2212");

function toast(text) {
  const note = h("p", {}, text);
  toasts.append(note);
  setTimeout(() => note.remove(), 6000);
}

/** Say what a pressed button is doing, without changing its width. */
function working(button, text) {
  const label = button.textContent;
  button.style.width = `${button.offsetWidth}px`;
  button.disabled = true;
  button.textContent = text;
  return () => { button.disabled = false; button.textContent = label; button.style.width = ""; };
}

async function act(button, doing, path, body = {}) {
  const finish = working(button, doing);
  try {
    await call(path, body);
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    finish();
  }
}

const site = (partner, text = partner.name) => (partner.site ? h("a", { href: partner.site, "data-partner": "" }, text) : text);

// ---- The one thing to do next ----

function change(c) {
  const line = (text, before) => h("li", {}, h("span", {}, text), h("b", {}, `${money(before)} to ${money(before - c.amount)}`));
  return h("ul", { className: "dl-change" },
    line(`${c.owed.name} owes you`, c.owed.before),
    line(`You owe ${c.owe.name}`, c.owe.before));
}

function next() {
  const { circle: c, searching } = state;
  const find = (label) => h("button", { className: "dl-main", onclick: (e) => act(e.currentTarget, "Looking…", "/api/search") }, label);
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
      h("h2", {}, "You approved"),
      c.phase === "waiting" && h("p", {}, "The offer went to ", site(c.owed), "."));
  }
  if (c?.phase === "done") return panel(picture("cancelled", "closed"), change(c), state.owe.total > 0 && find("Find another way out"));
  if (c?.phase === "ended") {
    const why = { "you declined": "You declined the offer", declined: "Another owner declined" }[c.ending] ?? "The offer ran out of time";
    return panel(h("h2", {}, why), h("p", {}, "No debts were changed."), state.owe.total > 0 && find("Look again"));
  }
  if (!state.owe.total) return null;
  return panel(h("h2", {}, "Check whether some of this can be cancelled"), find("Find a way out"));
}

// ---- The ledger ----

function side(title, { total, entries, more }) {
  return h("section", { className: "dl-side" },
    h("h2", {}, title),
    h("p", { className: "dl-total" }, money(total)),
    h("ul", { className: "dl-rows" }, entries.map((entry) => h("li", {},
      h("div", {}, site(entry), h("span", {}, entry.reason ?? "Cancelled in a circle")),
      h("b", {}, money(entry.amount))))),
    more && h("button", { onclick: () => { rows += 20; refresh(); } }, "Show more"));
}

const sentence = (d) => (d.direction === "owe" ? `You owe ${d.name} ${money(d.amount)} for: ${d.reason}` : `${d.name} owes you ${money(d.amount)} for: ${d.reason}`);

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

/** A labelled box with its own error, checked when the person leaves it. */
function field(label, box, problem) {
  const error = h("span", { className: "dl-error", id: `dl-${box.name}-error`, hidden: true });
  const check = () => {
    const text = problem(box.value);
    error.textContent = text;
    error.hidden = !text;
    box.setAttribute("aria-invalid", String(Boolean(text)));
    return !text;
  };
  box.setAttribute("aria-describedby", error.id);
  box.addEventListener("blur", () => { if (box.value) check(); });
  box.addEventListener("input", () => { if (!error.hidden) check(); });
  return { box, check, view: h("label", {}, label, box, error) };
}

const pounds = (text) => text.replace(/[£,\s]/g, "");

function openForm() {
  const direction = h("select", { name: "direction" }, h("option", { value: "owe" }, "I owe them"), h("option", { value: "owed" }, "They owe me"));
  const partner = h("select", { name: "partner" }, state.partners.map((p) => h("option", { value: p.id }, p.name)));
  const amount = field("Amount in pounds", h("input", { name: "amount", inputMode: "decimal", autocomplete: "off", required: true }),
    (text) => (/^\d+(\.\d{1,2})?$/.test(pounds(text)) && Number(pounds(text)) > 0 ? "" : "Enter an amount, such as 650 or 650.50."));
  const reason = field("What it is for", h("input", { name: "reason", maxLength: 120, autocomplete: "off", required: true }),
    (text) => (text.trim() ? "" : "Say what the debt is for."));
  const refused = h("p", { className: "dl-error", role: "alert", hidden: true });
  const save = h("button", { className: "dl-main" }, "Add debt");
  const dialog = h("dialog", { "aria-labelledby": "dl-add-title", onclose: () => dialog.remove() },
    h("form", {
      noValidate: true,
      onsubmit: async (event) => {
        event.preventDefault();
        const wrong = [amount, reason].filter((f) => !f.check());
        if (wrong.length) { wrong[0].box.focus(); return; }
        refused.hidden = true;
        const finish = working(save, "Adding…");
        try {
          await call("/api/debts", { direction: direction.value, partner: partner.value, amount: Math.round(Number(pounds(amount.box.value)) * 100), reason: reason.box.value });
          dialog.close();
          toast("Debt sent for confirmation");
          await refresh();
        } catch (problem) { refused.textContent = problem.message; refused.hidden = false; } finally { finish(); }
      },
    },
    h("h2", { id: "dl-add-title" }, "Add a debt"),
    h("label", {}, "Business", partner),
    h("label", {}, "Who owes", direction),
    amount.view, reason.view, refused,
    h("div", { className: "dl-actions" }, save, h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"))));
  app.append(dialog);
  dialog.showModal();
}

function render() {
  if (app.querySelector("dialog[open]")) { shown = ""; return; }
  const focused = document.activeElement?.closest("#debtlock button")?.textContent;
  app.replaceChildren(...[
    next(), questions(),
    h("div", { className: "dl-sides" }, side("You are owed", state.owed), side("You owe", state.owe)),
    unconfirmed(),
    h("div", { className: "dl-foot" }, h("button", { onclick: openForm }, "Add a debt"), h("p", {}, "Accounts by Debtlock")),
  ].filter(Boolean));
  app.setAttribute("aria-busy", "false");
  carry(state);
  notice(state);
  if (focused) [...app.querySelectorAll("button")].find((b) => b.textContent === focused)?.focus();
}

function show(latest) {
  const text = JSON.stringify(latest);
  if (text === shown) return;
  shown = text;
  state = latest;
  render();
}
const refresh = async () => show(await call(`/api/state?rows=${rows}`));

async function begin() {
  const open = await arrive(rows);
  if (open) return show(open);
  await call("/api/demo", {});
  await refresh();
}

async function poll() {
  if (!document.hidden) await refresh().catch(() => {});
  setTimeout(poll, state?.searching === "looking" ? 400 : 1500);
}

begin().then(poll).catch((error) => {
  app.setAttribute("aria-busy", "false");
  app.replaceChildren(h("section", { className: "dl-next" }, h("h2", {}, error.message), h("button", { className: "dl-main", onclick: () => location.reload() }, "Try again")));
});
