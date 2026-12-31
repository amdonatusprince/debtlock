// Connecting two businesses whose accounts Debtlock hosts. One sends a link, the other uses it.
import { call } from "./session.js";
import { changed, field, h, openDialog, toast, working } from "./ui.js";

/** Make a link for one business to connect with. */
export async function openInvite(button) {
  const finish = working(button, "Making a link…");
  try {
    const { link } = await call("/api/invite", {});
    const box = h("input", { name: "link", readOnly: true, value: link, onfocus: (e) => e.target.select() });
    const copy = h("button", { type: "button", className: "dl-main", onclick: async () => {
      try { await navigator.clipboard.writeText(link); toast("Invite link copied"); } catch { box.focus(); box.select(); toast("Copy the selected link"); }
    } }, "Copy link");
    const dialog = openDialog("Invite a business", "dl-invite-title",
      h("p", {}, "Send this link to one business you trade with, by email or text. They don’t need a website. It works once, for 14 days."),
      h("label", {}, "Invite link", box),
      h("div", { className: "dl-actions" }, copy, h("button", { type: "button", onclick: () => dialog.close() }, "Close")));
  } catch (error) { toast(error.message); } finally { finish(); }
}

/** Use a link another business sent. */
export function openAccept() {
  const codeIn = (text) => /[#&]invite=([a-z0-9-]+\.[A-Za-z0-9_-]+)\s*$/.exec(text)?.[1];
  const link = field("Invite link", h("input", { name: "invite", inputMode: "url", autocomplete: "off", required: true }),
    (text) => (codeIn(text) ? "" : "Paste the whole link you were sent."));
  const refused = h("p", { className: "dl-error", role: "alert", hidden: true });
  const connect = h("button", { className: "dl-main" }, "Connect");
  const dialog = openDialog("Use an invite", "dl-accept-title", h("form", {
    noValidate: true,
    onsubmit: async (event) => {
      event.preventDefault();
      if (!link.check()) return link.box.focus();
      refused.hidden = true;
      const finish = working(connect, "Connecting…");
      try {
        const { name } = await call("/api/connect", { invite: codeIn(link.box.value) });
        dialog.close();
        toast(`Connected to ${name}`);
        changed();
      } catch (error) { refused.textContent = error.message; refused.hidden = false; } finally { finish(); }
    },
  },
  h("p", {}, "Only connect to a business you know."), link.view, refused,
  h("div", { className: "dl-actions" }, connect, h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"))));
}
