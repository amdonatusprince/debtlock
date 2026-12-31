// Draws the businesses in a ring, with an arrow for every debt between neighbours.
const NS = "http://www.w3.org/2000/svg";
const draw = (tag, attributes = {}, ...children) => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};
const MIDDLE = 340, RADIUS = 232, NODE = 88;
const at = (degrees, radius) => [MIDDLE + radius * Math.sin((degrees * Math.PI) / 180), MIDDLE - radius * Math.cos((degrees * Math.PI) / 180)];
const place = (point) => point.map((n) => n.toFixed(1)).join(" ");

/** The arrow from one neighbour to the next. Debts going the other way sit just inside. */
function route(from, to, forward) {
  const radius = forward ? RADIUS + 12 : RADIUS - 16;
  const [a, b] = forward ? [from + 25, to - 31] : [from - 25, to + 31];
  const [x, y] = at(b, radius);
  return {
    d: `M${place(at(a, radius))}A${radius} ${radius} 0 0 ${forward ? 1 : 0} ${place([x, y])}`,
    tip: `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${b + (forward ? 4 : 176)})`,
    label: at((from + to) / 2, forward ? RADIUS + 74 : RADIUS - 88),
  };
}

export const money = (pence) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: pence % 100 ? 2 : 0 }).format(pence / 100);

/** With links off, the businesses are only a picture. */
export function createRing(place_, businesses, { links = true } = {}) {
  const n = businesses.length, step = 360 / n;
  const svg = draw("svg", { viewBox: "0 0 680 680", role: "group", "aria-label": "Who owes whom" });
  const edges = new Map();
  businesses.forEach((b, i) => {
    const next = businesses[(i + 1) % n];
    const bare = draw("path", { class: "path", d: route(i * step, (i + 1) * step, true).d });
    svg.append(bare);
    for (const [from, to, forward] of [[b, next, true], [next, b, false]]) {
      const [start, end] = forward ? [i * step, (i + 1) * step] : [(i + 1) * step, i * step];
      const r = route(start, end, forward);
      const line = draw("path", { d: r.d, class: "debt none" });
      const tip = draw("path", { d: "M20 0L-10 -19L-10 19z", transform: r.tip, class: "tip none" });
      const label = draw("text", { x: r.label[0], y: r.label[1] + 12, class: "owed" });
      svg.append(line, tip, label);
      edges.set(`${from.id}>${to.id}`, { line, tip, label, bare, back: `${to.id}>${from.id}` });
    }
  });
  const nodes = new Map(businesses.map((b, i) => {
    const [x, y] = at(i * step, RADIUS);
    const words = b.name.split(" ");
    const link = draw(links ? "a" : "g", links ? { href: b.site } : {}, draw("circle", { cx: x, cy: y, r: NODE, class: "node" }),
      ...words.map((word, k) => draw("text", { x, y: y + 8 + (k - (words.length - 1) / 2) * 29, class: "who" }, word)),
      draw("path", { d: `M${x - 13} ${y + 60}l9 9l17 -18`, class: "mark" }));
    svg.append(link);
    return [b.id, link];
  }));
  const total = draw("text", { x: MIDDLE, y: MIDDLE + 14, class: "total" });
  const caption = draw("text", { x: MIDDLE, y: MIDDLE + 58, class: "caption" });
  svg.append(total, caption);
  const list = document.createElement("ul");
  list.className = "sr";
  place_.replaceChildren(svg, list);

  let numbers = { total: 0 }, frame = 0, most = 1;
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  /** view: { debts: {"a>b": pence}, lit: Set, yes: Set, caption }. Every number moves at the same moment. */
  function show(view, linkTo) {
    const target = { total: Object.values(view.debts).reduce((a, b) => a + b, 0), ...view.debts };
    most = Math.max(most, ...Object.values(view.debts)); // The widest arrow so far, so arrows thin as debts drop.
    for (const [key, e] of edges) {
      const amount = view.debts[key] ?? 0;
      e.line.style.strokeWidth = amount ? 5 + 11 * (amount / most) : 0;
      e.bare.classList.toggle("none", Boolean(amount || view.debts[e.back]));
      for (const part of [e.line, e.tip]) {
        part.classList.toggle("none", !amount);
        part.classList.toggle("lit", view.lit.has(key));
      }
    }
    for (const b of businesses) {
      const link = nodes.get(b.id), yes = view.yes.has(b.id);
      link.classList.toggle("yes", yes);
      if (!links) continue;
      link.setAttribute("href", linkTo(b));
      link.setAttribute("aria-label", `Open ${b.name}${yes ? ", which has approved" : ""}`);
    }
    caption.textContent = view.caption;
    const name = (id) => businesses.find((b) => b.id === id).name;
    list.replaceChildren(...Object.entries(view.debts).filter(([, v]) => v).map(([key, v]) => {
      const item = document.createElement("li"), [from, to] = key.split(">");
      item.textContent = `${name(from)} owes ${name(to)} ${money(v)}`;
      return item;
    }));
    cancelAnimationFrame(frame);
    // Long amounts shrink to stay between the businesses.
    const fit = Math.max(money(target.total).length, money(numbers.total).length);
    total.style.fontSize = `${Math.min(84, 262 / (fit * 0.48))}px`;
    const from = numbers, start = performance.now();
    const paint = (now) => {
      const t = still.matches || document.hidden ? 1 : Math.min(1, Math.max(0, (now - start) / 400)), ease = 1 - (1 - t) ** 3;
      numbers = {};
      for (const key of ["total", ...edges.keys()]) {
        const [a, b] = [from[key] ?? 0, target[key] ?? 0];
        numbers[key] = t === 1 ? b : Math.round((a + (b - a) * ease) / 100) * 100;
        if (key !== "total") {
          const { label } = edges.get(key);
          label.textContent = numbers[key] ? money(numbers[key]) : "";
          label.classList.toggle("long", label.textContent.length > 6);
        }
      }
      total.textContent = view.empty ? "" : money(numbers.total);
      if (t < 1) frame = requestAnimationFrame(paint);
    };
    paint(still.matches || document.hidden ? start + 400 : start);
    if (!still.matches && !document.hidden) frame = requestAnimationFrame(paint);
  }
  return { show };
}
