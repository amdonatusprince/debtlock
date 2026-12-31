// The worked example at the top of the page. One press shows what Debtlock does.
import { createRing } from "./ring.js";

const FIRMS = [["bakery", "Bakery"], ["mill", "Mill"], ["haulier", "Haulier"], ["caterer", "Caterer"]].map(([id, name]) => ({ id, name }));
const BEFORE = { "bakery>mill": 90000, "mill>haulier": 120000, "haulier>caterer": 65000, "caterer>bakery": 80000 };
const AFTER = Object.fromEntries(Object.entries(BEFORE).map(([key, amount]) => [key, amount - 65000]));

const ring = createRing(document.querySelector("#example"), FIRMS, { links: false });
const act = document.querySelector("#act"), text = act.querySelector("p"), buttons = act.querySelector("div"), cancel = buttons.querySelector("button");
const show = (debts) => ring.show({ debts, caption: "owed in all", lit: new Set(), yes: new Set() });
const asked = text.textContent;
const make = (tag, props) => Object.assign(document.createElement(tag), props);
const onward = make("a", { className: "button", href: "#try", textContent: "Try it on four websites" });
const again = make("button", { type: "button", className: "quiet", textContent: "Show me again" });
show(BEFORE);

function change(debts, words, ...next) {
  show(debts);
  text.textContent = words;
  buttons.replaceChildren(...next);
  next[0].focus({ preventScroll: true });
  // On a phone the picture is below, so bring both into view.
  if (matchMedia("(max-width: 860px)").matches) act.scrollIntoView({ block: "start" });
}
cancel.addEventListener("click", () => change(AFTER, "£650 came off every bill. That’s £2,600 of debt gone, and nobody paid anyone.", onward, again));
again.addEventListener("click", () => change(BEFORE, asked, cancel));
