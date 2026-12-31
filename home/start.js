// Creates an accounts page for a business with no website, on its own or from a partner's invite.
const h = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};
const card = document.querySelector("#card"), form = document.querySelector("#start");
const title = document.querySelector("#title"), about = document.querySelector("#about");
const refused = document.querySelector("#refused"), create = form.querySelector("button");
const invite = new URLSearchParams(location.hash.slice(1)).get("invite") ?? undefined;
let joining = invite;

async function send(path, body) {
  const reply = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw new Error(data.error ?? "Something went wrong. Try again.");
  return data;
}

function copyButton(text, label) {
  const button = h("button", { type: "button", className: "quiet", textContent: label });
  button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; } catch { card.querySelector("input").select(); button.textContent = "Selected"; }
    setTimeout(() => { button.textContent = label; }, 2000);
  });
  return button;
}

if (invite) {
  try {
    const from = await send("/api/invited", { invite });
    title.textContent = `${from.name} wants to clear debts with you`;
    about.textContent = "Create your accounts page and you’ll be connected. You don’t need a website or a developer.";
    form.before(h("p", { className: "already" }, "Already have an accounts page? Open it, press “I have an invite” and paste the link you were sent."));
  } catch (error) {
    joining = undefined;
    about.textContent = `${error.message} You can still create your page now and connect later.`;
  }
}

const fields = [...form.querySelectorAll("input")];
// Details already given to the assistant on the main page.
try {
  const yours = JSON.parse(sessionStorage.getItem("debtlock-yours") ?? "{}");
  for (const field of fields) field.value ||= yours[field.name] ?? "";
} catch { /* They can type them. */ }
const check = (field) => {
  const good = field.value.trim() !== "";
  form.querySelector(`#${field.name}-error`).hidden = good;
  field.setAttribute("aria-invalid", String(!good));
  return good;
};
for (const field of fields) field.addEventListener("input", () => { if (field.getAttribute("aria-invalid") === "true") check(field); });

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const wrong = fields.filter((field) => !check(field));
  if (wrong.length) return wrong[0].focus();
  refused.hidden = true;
  create.disabled = true;
  create.textContent = "Creating…";
  try {
    const made = await send("/api/start", { name: form.elements.name.value, trade: form.elements.trade.value, invite: joining });
    history.replaceState(null, "", location.pathname);
    title.textContent = `${made.name} is ready`;
    about.textContent = made.joined ? `You’re connected to ${made.joined}.` : "Next, open your accounts and invite a business you trade with.";
    const heading = h("h2", { tabIndex: -1, textContent: "Save your private link" });
    card.replaceChildren(h("div", { className: "yours" }, heading,
      h("p", {}, "This link is the only way into your accounts on another device, and it can’t be replaced. Keep it like a password."),
      h("label", {}, "Your private link", h("input", { readOnly: true, value: made.link, onfocus: (e) => e.target.select() })),
      h("div", { className: "pair" }, h("a", { className: "button", href: made.link, textContent: "Open my accounts" }), copyButton(made.link, "Copy link"))));
    heading.focus();
  } catch (error) {
    refused.textContent = error.message;
    refused.hidden = false;
  } finally {
    create.disabled = false;
    create.textContent = "Create my accounts page";
  }
});
