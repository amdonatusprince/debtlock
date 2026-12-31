// Puts the visitor's own details into the commands, and copies them. Nothing typed here is sent anywhere.
const fields = document.querySelectorAll(".yours input");
const slots = (name) => document.querySelectorAll(`[data-fill="${name}"]`);
const examples = Object.fromEntries([...fields].map((f) => [f.name, slots(f.name)[0].textContent]));
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** Only characters the set-up command takes, so nothing typed can change what a command does. */
const plain = (text) => text.replaceAll("'", "’").replace(/[^\p{L}\p{M}\p{N} .,&’()/+-]/gu, "").replace(/\s+/g, " ").trim();
const host = (text) => text.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

function fill(field) {
  const address = field.name === "site" || field.name === "partner";
  const typed = address ? host(field.value) : plain(field.value);
  const good = !typed || !address || HOST.test(typed);
  for (const slot of slots(field.name)) slot.textContent = (good && typed) || examples[field.name];
  return good;
}
// Details already given to the assistant on the main page.
try {
  const yours = JSON.parse(sessionStorage.getItem("debtlock-yours") ?? "{}");
  for (const field of fields) if (yours[field.name]) { field.value ||= yours[field.name]; fill(field); }
} catch { /* They can type them. */ }
for (const field of fields) {
  const wrong = field.parentElement.querySelector(".wrong");
  const show = (good) => { if (wrong) { wrong.hidden = good; field.setAttribute("aria-invalid", String(!good)); } };
  field.addEventListener("input", () => { if (fill(field)) show(true); });
  field.addEventListener("blur", () => show(fill(field)));
}
for (const form of document.querySelectorAll(".yours")) form.addEventListener("submit", (event) => event.preventDefault());

for (const block of document.querySelectorAll(".steps pre")) {
  const button = Object.assign(document.createElement("button"), { type: "button", className: "copy", textContent: "Copy" });
  const box = Object.assign(document.createElement("div"), { className: "block" });
  block.replaceWith(box);
  box.append(block, button);
  let timer;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(block.textContent);
      button.textContent = "Copied";
    } catch {
      getSelection().selectAllChildren(block);
      button.textContent = "Selected";
    }
    clearTimeout(timer);
    timer = setTimeout(() => { button.textContent = "Copy"; }, 2000);
  });
}
