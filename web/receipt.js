// One owner's receipt: what was cancelled, what is left, and who signed for it.
import { BASE, arrive, call, carry } from "./session.js";
import { chooseBooks, h, money } from "./ui.js";

const page = document.querySelector("#debtlock");
const time = (at) => new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short" }).format(at);

function save(receipt) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(receipt.file, null, 2)], { type: "application/json" }));
  h("a", { href: url, download: `debtlock-receipt-${receipt.reference}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function show(receipt, home) {
  const owe = receipt.sides.find((s) => s.direction === "owe");
  const owed = receipt.sides.find((s) => s.direction === "owed");
  const line = (side, text) => side && h("li", {}, h("span", {}, text), h("b", {}, side.signedAt === null ? `${money(receipt.amount)} less` : `${money(side.before)} to ${money(side.after)}`));
  page.replaceChildren(h("section", { className: "dl-receipt" },
    h("div", {},
      h("h2", {}, "Cancelled from each debt"),
      h("p", { className: "dl-total" }, money(receipt.amount)),
      h("p", {}, receipt.complete ? "No money moved. You are exactly as well off as before." : "One side is still being cancelled. This page updates when it is done.")),
    h("ul", { className: "dl-change" }, line(owe, `You owe ${owe?.name}`), line(owed, `${owed?.name} owes you`)),
    h("dl", {},
      ...receipt.sides.map((side) => h("div", {}, h("dt", {}, side.signedAt === null ? `${side.name}’s signature can’t be checked` : `Signed by ${side.name}`), side.signedAt !== null && h("dd", {}, time(side.signedAt)))),
      h("div", {}, h("dt", {}, "Reference"), h("dd", {}, `${receipt.reference}. It is the same on every receipt from this circle.`))),
    h("div", { className: "dl-actions" },
      h("button", { className: "dl-main", onclick: () => save(receipt) }, "Download receipt"),
      h("button", { onclick: () => window.print() }, "Print"),
      h("a", { className: "dl-button", href: `${BASE}/accounts` }, "Back to accounts")),
    home && h("p", { className: "dl-foot" }, h("span", {}, "Anyone can check the downloaded receipt at ", h("a", { href: `${home}/#check` }, "Debtlock"), "."))));
}

async function begin() {
  const state = await arrive(5, chooseBooks);
  const circle = new URLSearchParams(location.search).get("circle") ?? "";
  const load = async () => {
    const receipt = await call(`/api/receipt?circle=${encodeURIComponent(circle)}`);
    show(receipt, state?.home);
    if (state) carry(state);
    if (!receipt.complete) setTimeout(() => load().catch(() => {}), 1500);
  };
  await load();
}

begin().catch((error) => {
  page.replaceChildren(h("section", { className: "dl-next" }, h("h2", {}, error.status === 401 ? "Open your accounts to see this receipt" : error.message), h("a", { className: "dl-button dl-main", href: `${BASE}/accounts` }, "Go to accounts")));
}).finally(() => page.setAttribute("aria-busy", "false"));
