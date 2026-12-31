// Small pieces every part of the accounts page uses. All text goes in as text, never as HTML.
import { call } from "./session.js";

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export const money = (pence) => new Intl.NumberFormat("en-GB", {
  style: "currency", currency: "GBP", minimumFractionDigits: pence % 100 ? 2 : 0,
}).format(pence / 100).replace("-", "\u2212");

const toasts = h("div", { id: "dl-toasts", role: "status", popover: "manual" });
document.body.append(toasts);
export function toast(text) {
  // Shown again each time, so a message is never behind an open dialog.
  if (toasts.matches(":popover-open")) toasts.hidePopover();
  toasts.showPopover();
  const note = h("p", {}, text);
  toasts.append(note);
  setTimeout(() => { note.remove(); if (!toasts.children.length) toasts.hidePopover(); }, 6000);
}

let lastPress = 0;
/** Whether the owner has just pressed a button, which may since have gone from the page. */
export const pressed = () => Date.now() - lastPress < 3000;

/** Say what a pressed button is doing, without changing its width. */
export function working(button, text) {
  lastPress = Date.now();
  const label = button.textContent;
  button.style.width = `${button.offsetWidth}px`;
  button.disabled = true;
  button.textContent = text;
  return () => { button.disabled = false; button.textContent = label; button.style.width = ""; };
}

/** Tell the books on the page to load again after a change. */
export const changed = () => document.dispatchEvent(new Event("debtlock:changed"));

/** Run one of the owner's buttons. Returns true if it worked. */
export async function act(button, doing, path, body = {}) {
  const finish = working(button, doing);
  try {
    await call(path, body);
    changed();
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  } finally {
    finish();
  }
}

/** A labelled box with its own error, checked when the person leaves it. */
export function field(label, box, problem) {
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

/** Ask before a link replaces the books open here. */
export function chooseBooks() {
  const page = document.querySelector("#debtlock");
  return new Promise((resolve) => {
    page.setAttribute("aria-busy", "false");
    page.replaceChildren(h("section", { className: "dl-next" },
      h("h2", {}, "Open different accounts?"),
      h("p", {}, "This link opens another set of accounts in place of yours. Only open them if you know who sent it."),
      h("div", { className: "dl-actions" },
        h("button", { className: "dl-main", onclick: () => resolve(false) }, "Keep my accounts"),
        h("button", { onclick: () => resolve(true) }, "Open the others"))));
  });
}

export function openDialog(title, id, ...children) {
  const dialog = h("dialog", { "aria-labelledby": id, onclose: () => dialog.remove() }, h("h2", { id }, title), ...children);
  document.querySelector("#debtlock").append(dialog);
  dialog.showModal();
  return dialog;
}
