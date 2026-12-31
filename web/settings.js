// Which AI account the assistant uses: this site's own, or one the owner connects.
// A connected key stays in this browser and goes only to that provider.
import { deleteByokProfile, getSelectedByokProfile, loadTabByokSetup, saveTabByokSetup, upsertByokProfile } from "../runtime/byok.js";
import { OtariConnect } from "../runtime/otari-connect.js";
import { field, h, openDialog, toast } from "./ui.js";

const PROVIDERS = [
  { name: "Otari", starts: ["otk_"], router: OtariConnect.ROUTER, model: OtariConnect.MODEL },
  { name: "Google Gemini", starts: ["AIza", "AQ."], router: "https://generativelanguage.googleapis.com/v1beta/openai", model: "models/gemini-3.8-flash" },
  { name: "OpenRouter", starts: ["sk-or-"], router: "https://openrouter.ai/api/v1", model: "google/gemini-3.8-flash" },
  { name: "OpenAI", starts: ["sk-proj-", "sk-svcacct-", "sk-"], router: "https://api.openai.com/v1", model: "gpt-5.5" },
];
const providerOf = (key) => PROVIDERS.find((p) => p.starts.some((start) => key.startsWith(start)));

/** The connected account, as the options the agents' engine takes. Empty means the site's own. */
export function account() {
  const { key, router, model } = loadTabByokSetup();
  return key ? { byokKey: key, routerOverride: router, modelOverride: model } : {};
}
const nameNow = () => {
  const { router } = loadTabByokSetup();
  return router?.includes("otari.ai") ? "Otari" : PROVIDERS.find((p) => p.router === router)?.name ?? "your own account";
};

/** Pick up the key when Otari sends the owner back here. */
export async function finishSignIn() {
  const result = await OtariConnect.finish();
  if (!result) return;
  toast(result.status === "connected" ? "Your Otari account is connected" : result.status === "cancelled" ? "The Otari sign-in wasn’t finished" : "The Otari sign-in didn’t work. Try again.");
}

function save(key) {
  const provider = providerOf(key);
  const router = provider.name === "Otari" ? OtariConnect.routerFor(key) : provider.router;
  const setup = { name: provider.name, key, router, model: provider.model };
  const old = getSelectedByokProfile();
  if (old) deleteByokProfile(old.id);
  upsertByokProfile(setup);
  saveTabByokSetup(setup);
}

export function openSettings(changed) {
  const connected = Boolean(account().byokKey);
  const report = (text, style) => { if (style === "warn") toast("Otari couldn’t be opened. Try again."); };
  const key = field("API key", h("input", { name: "key", type: "password", autocomplete: "off", spellcheck: false, "data-agent-check": "key" }),
    (text) => (providerOf(text.trim()) ? "" : "Paste a key from Otari, Google Gemini, OpenRouter or OpenAI."));
  const done = (text) => { dialog.close(); toast(text); changed(); };
  const dialog = openDialog("AI settings", "dl-ai-title",
    h("p", {}, connected ? `The assistant uses ${nameNow()}.` : "The assistant uses this site’s Google Gemini account."),
    connected && h("button", {
      onclick: () => {
        const saved = getSelectedByokProfile();
        if (saved) deleteByokProfile(saved.id);
        saveTabByokSetup(null);
        done("Your AI account is disconnected");
      },
    }, "Disconnect my account"),
    h("h3", {}, "Use your own Otari account"),
    h("div", { className: "dl-actions" },
      h("button", { onclick: () => OtariConnect.connect(report, "us") }, "Connect with Otari"),
      h("button", { onclick: () => OtariConnect.connect(report, "eu") }, "Connect with Otari EU")),
    h("form", {
      noValidate: true,
      onsubmit: (event) => {
        event.preventDefault();
        if (!key.box.value.trim()) { dialog.close(); return toast("No key was added"); }
        if (!key.check()) return key.box.focus();
        save(key.box.value.trim());
        done("Your AI account is connected");
      },
    },
    key.view,
    h("p", { className: "dl-quiet" }, "Kept in this browser and sent only to the provider."),
    h("div", { className: "dl-actions" },
      h("button", { className: "dl-main", "data-agent-check": "key-save" }, "Save key"),
      h("button", { type: "button", onclick: () => dialog.close() }, "Close"))));
}
