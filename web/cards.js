// What the assistant can put in front of the owner: drafts to check and questions to answer.
// Nothing on a card happens until the owner presses its button.
import { act, h, money } from "./ui.js";
import { openForm } from "./form.js";

let log = null;
export const useLog = (node) => { log = node; };
export function addToLog(node) {
  log.append(node);
  log.hidden = false;
  log.scrollTop = log.scrollHeight;
  return node;
}

const finish = (card, text) => card.replaceChildren(h("p", {}, text));

export function draftCard(draft, partners) {
  const name = partners.find((p) => p.id === draft.partner).name;
  const card = h("div", { className: "dl-card", role: "group", "aria-label": "Draft debt" },
    h("p", { className: "dl-card-title" }, draft.direction === "owe" ? `You owe ${name} ${money(draft.amount)}` : `${name} owes you ${money(draft.amount)}`),
    h("p", {}, draft.reason),
    draft.lines.length > 1 && h("ul", { className: "dl-change" }, draft.lines.map((line) => h("li", {}, h("span", {}, line.what), h("b", {}, money(line.pence))))),
    h("div", { className: "dl-actions" },
      h("button", {
        onclick: async (e) => {
          const { partner, direction, amount, reason, note } = draft;
          if (await act(e.currentTarget, "Adding…", "/api/debts", { partner, direction, amount, reason, note })) finish(card, `Sent to ${name} to confirm: ${money(amount)} for ${reason}.`);
        },
      }, "Add this debt"),
      h("button", { onclick: () => openForm(partners, draft, () => finish(card, `Sent to ${name} to confirm.`)) }, "Change"),
      h("button", { onclick: () => card.remove() }, "Discard")));
  return addToLog(card);
}

export function replyCard({ debt, amount, why, replaces }) {
  const off = debt.amount - amount;
  const card = h("div", { className: "dl-card", role: "group", "aria-label": "Draft reply" },
    h("p", { className: "dl-card-title" }, off ? `Agree to ${money(amount)}, not ${money(debt.amount)}` : `Confirm ${money(amount)}`),
    h("p", {}, `${debt.name}: ${debt.reason}`),
    why && h("p", {}, `They will see: ${why}`),
    h("div", { className: "dl-actions" },
      h("button", {
        onclick: async (e) => {
          if (await act(e.currentTarget, "Sending…", `/api/debts/${debt.id}/confirm`, { amount, why, replaces })) finish(card, `Agreed ${money(amount)} with ${debt.name}.`);
        },
      }, off ? `Agree to ${money(amount)}` : "Confirm debt"),
      h("button", { onclick: () => card.remove() }, "Discard")));
  return addToLog(card);
}

export function ruleCard(upTo) {
  const card = h("div", { className: "dl-card", role: "group", "aria-label": "Draft rule" },
    h("p", { className: "dl-card-title" }, upTo ? `Go ahead without asking, up to ${money(upTo)}` : "Always ask before cancelling"),
    h("p", {}, upTo ? "This covers each cancellation. Larger ones wait for you." : "Every cancellation waits for you to approve it."),
    h("div", { className: "dl-actions" },
      h("button", {
        onclick: async (e) => {
          if (await act(e.currentTarget, "Saving…", "/api/rule", { upTo })) finish(card, upTo ? `Rule saved: up to ${money(upTo)} without asking.` : "Rule saved: always ask.");
        },
      }, "Save rule"),
      h("button", { onclick: () => card.remove() }, "Discard")));
  return addToLog(card);
}

/** Ask the owner something the assistant is waiting on. Resolves with the value of the button pressed. */
export function askCard({ title, text, yes, no }) {
  return new Promise((resolve) => {
    const card = h("div", { className: "dl-card", role: "group", "aria-label": title, tabIndex: -1 });
    const answer = (value, said) => {
      finish(card, said);
      document.querySelector("#dl-say")?.focus();
      resolve(value);
    };
    card.append(
      h("p", { className: "dl-card-title" }, title), h("p", {}, text),
      h("div", { className: "dl-actions" },
        h("button", { onclick: () => answer(true, `${title} You said yes.`) }, yes),
        h("button", { onclick: () => answer(false, `${title} You said no.`) }, no)));
    addToLog(card);
    if (document.activeElement?.closest("#dl-talk") || document.activeElement === document.body) card.focus();
  });
}


