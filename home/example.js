// The worked example at the top of the page. One press shows what Debtlock does.
import { createRing } from "./ring.js";

const FIRMS = [["bakery", "Bakery"], ["mill", "Mill"], ["haulier", "Haulier"], ["caterer", "Caterer"]].map(([id, name]) => ({ id, name }));
const BEFORE = { "bakery>mill": 90000, "mill>haulier": 120000, "haulier>caterer": 65000, "caterer>bakery": 80000 };
const AFTER = Object.fromEntries(Object.entries(BEFORE).map(([key, amount]) => [key, amount - 65000]));

const ring = createRing(document.querySelector("#example"), FIRMS, { links: false });
const act = document.querySelector("#act"), text = act.querySelector("p"), button = act.querySelector("button");
const show = (debts, caption, lit = []) => ring.show({ debts, caption, lit: new Set(lit), yes: new Set() });
show(BEFORE, "owed in all");

button.addEventListener("click", () => {
  show(AFTER, "owed in all");
  text.textContent = "£650 came off every bill, so £2,600 is gone. Nobody paid, and nobody lost out.";
  const onward = Object.assign(document.createElement("a"), { className: "button", href: "#try", textContent: "Try it yourself" });
  button.replaceWith(onward);
  onward.focus({ preventScroll: true });
  // On a phone the picture is below, so bring both into view.
  if (matchMedia("(max-width: 860px)").matches) act.scrollIntoView({ block: "start" });
});
