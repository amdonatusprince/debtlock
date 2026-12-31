// The forms for adding a debt, or changing a draft of one, and for the approval rule.
import { call } from "./session.js";
import { changed, field, h, money, openDialog, toast, working } from "./ui.js";

const pounds = (text) => text.replace(/[£,\s]/g, "");

const pence = (text) => Math.round(Number(pounds(text)) * 100);
const amountField = (label, name) => field(label, h("input", { name, inputMode: "decimal", autocomplete: "off", required: true }),
  (text) => (/^\d+(\.\d{1,2})?$/.test(pounds(text)) && pence(text) > 0 ? "" : "Enter an amount, such as 650 or 650.50."));

export function openForm(partners, draft = {}, added = () => {}) {
  const direction = h("select", { name: "direction" }, h("option", { value: "owe" }, "I owe them"), h("option", { value: "owed" }, "They owe me"));
  const partner = h("select", { name: "partner" }, partners.map((p) => h("option", { value: p.id }, p.name)));
  const amount = amountField("Amount in pounds", "amount");
  const reason = field("What it is for", h("input", { name: "reason", maxLength: 120, autocomplete: "off", required: true }),
    (text) => (text.trim() ? "" : "Say what the debt is for."));
  if (draft.partner) partner.value = draft.partner;
  if (draft.direction) direction.value = draft.direction;
  if (draft.amount) amount.box.value = (draft.amount / 100).toFixed(2);
  if (draft.reason) reason.box.value = draft.reason;
  const refused = h("p", { className: "dl-error", role: "alert", hidden: true });
  const save = h("button", { className: "dl-main" }, "Add debt");
  const dialog = openDialog("Add a debt", "dl-add-title", h("form", {
    noValidate: true,
    onsubmit: async (event) => {
      event.preventDefault();
      const wrong = [amount, reason].filter((f) => !f.check());
      if (wrong.length) { wrong[0].box.focus(); return; }
      refused.hidden = true;
      const finish = working(save, "Adding…");
      const total = pence(amount.box.value);
      try {
        // The working behind a draft only holds while its amount does.
        await call("/api/debts", { direction: direction.value, partner: partner.value, amount: total, reason: reason.box.value, note: total === draft.amount ? draft.note : undefined });
        dialog.close();
        toast("Debt sent for confirmation");
        added();
        changed();
      } catch (problem) { refused.textContent = problem.message; refused.hidden = false; } finally { finish(); }
    },
  },
  h("label", {}, "Business", partner),
  h("label", {}, "Who owes", direction),
  amount.view, reason.view, refused,
  h("div", { className: "dl-actions" }, save, h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"))));
}

/** Which cancellations may go ahead without the owner. */
export function openRule(rule) {
  const amount = amountField("Go ahead without asking up to, in pounds", "up-to");
  if (rule) amount.box.value = (rule / 100).toFixed(2);
  const save = h("button", { className: "dl-main" }, "Save rule");
  const failed = h("p", { className: "dl-error", role: "alert", hidden: true });
  const set = async (button, upTo, said) => {
    failed.hidden = true;
    const finish = working(button, "Saving…");
    try {
      await call("/api/rule", { upTo });
      dialog.close();
      toast(said);
      changed();
    } catch (problem) { failed.textContent = problem.message; failed.hidden = false; } finally { finish(); }
  };
  const dialog = openDialog("Approval rule", "dl-rule-title", h("form", {
    noValidate: true,
    onsubmit: (event) => {
      event.preventDefault();
      if (!amount.check()) return amount.box.focus();
      const upTo = pence(amount.box.value);
      set(save, upTo, `Cancellations up to ${money(upTo)} no longer ask you`);
    },
  },
  amount.view, failed,
  h("div", { className: "dl-actions" }, save,
    rule > 0 && h("button", { type: "button", onclick: (e) => set(e.currentTarget, 0, "Every cancellation now asks you") }, "Always ask me"),
    h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"))));
}
