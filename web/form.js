// The form for adding a debt by hand, or changing a draft before adding it.
import { call } from "./session.js";
import { changed, field, h, openDialog, toast, working } from "./ui.js";

const pounds = (text) => text.replace(/[£,\s]/g, "");

export function openForm(partners, draft = {}, added = () => {}) {
  const direction = h("select", { name: "direction" }, h("option", { value: "owe" }, "I owe them"), h("option", { value: "owed" }, "They owe me"));
  const partner = h("select", { name: "partner" }, partners.map((p) => h("option", { value: p.id }, p.name)));
  const amount = field("Amount in pounds", h("input", { name: "amount", inputMode: "decimal", autocomplete: "off", required: true }),
    (text) => (/^\d+(\.\d{1,2})?$/.test(pounds(text)) && Number(pounds(text)) > 0 ? "" : "Enter an amount, such as 650 or 650.50."));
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
      const pence = Math.round(Number(pounds(amount.box.value)) * 100);
      try {
        // The working behind a draft only holds while its amount does.
        await call("/api/debts", { direction: direction.value, partner: partner.value, amount: pence, reason: reason.box.value, note: pence === draft.amount ? draft.note : undefined });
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
