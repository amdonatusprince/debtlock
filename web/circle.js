// Draws the part of the circle this business can see: who owes it, and who it owes.
const NS = "http://www.w3.org/2000/svg";
const draw = (tag, attributes, ...children) => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};

function wrap(name) {
  const words = name.split(" ");
  if (name.length <= 11 || words.length === 1) return [name];
  return [words.slice(0, -1).join(" "), words.at(-1)];
}

function label(x, y, lines, size, className) {
  const step = size * 1.2;
  const top = y - ((lines.length - 1) * step) / 2 + size * 0.35;
  return draw("text", { "text-anchor": "middle", "font-size": size, class: className },
    ...lines.map((line, i) => draw("tspan", { x, y: top + i * step }, line)));
}

const arrow = (x, y, angle, size, className) => draw("path", {
  d: `M0 0L${-size} ${-size * 0.6}L${-size} ${size * 0.6}z`, transform: `translate(${x} ${y}) rotate(${angle})`, class: className,
});

export function circle({ owed, owe, amount, money, caption, state }) {
  const alt = `${owed.name} owes you ${money(owed.before)}. You owe ${owe.name} ${money(owe.before)}. ${money(amount)} ${caption}.`;
  const wide = draw("svg", { viewBox: "100 6 800 400", class: "dl-wide", role: "img", "aria-label": alt },
    draw("path", { d: "M202 176C232 118 316 82 412 74", class: "dl-debt" }), arrow(424, 73, -4, 24, "dl-tip"),
    draw("path", { d: "M588 74C684 82 766 116 794 164", class: "dl-debt" }), arrow(801, 178, 64, 24, "dl-tip"),
    draw("path", { d: "M800 312C730 420 270 420 206 322", class: "dl-rest" }), arrow(199, 310, -120, 16, "dl-rest-tip"),
    draw("circle", { cx: 500, cy: 76, r: 66, class: "dl-you" }), label(500, 76, ["You"], 26, "dl-you-name"),
    draw("circle", { cx: 176, cy: 244, r: 66, class: "dl-node" }), label(176, 244, wrap(owed.name), 18, "dl-name"),
    draw("circle", { cx: 824, cy: 244, r: 66, class: "dl-node" }), label(824, 244, wrap(owe.name), 18, "dl-name"),
    label(500, 226, [money(amount)], 92, "dl-amount"), label(500, 294, [caption], 22, "dl-caption"));
  const small = draw("svg", { viewBox: "0 0 340 300", class: "dl-small", role: "img", "aria-label": alt },
    draw("path", { d: "M62 122C70 94 92 72 116 63", class: "dl-debt" }), arrow(124, 60, -18, 14, "dl-tip"),
    draw("path", { d: "M216 60C246 70 266 92 275 116", class: "dl-debt" }), arrow(278, 126, 72, 14, "dl-tip"),
    draw("path", { d: "M276 228C250 296 90 296 66 236", class: "dl-rest" }), arrow(62, 226, -112, 10, "dl-rest-tip"),
    draw("circle", { cx: 170, cy: 48, r: 38, class: "dl-you" }), label(170, 48, ["You"], 18, "dl-you-name"),
    draw("circle", { cx: 50, cy: 176, r: 48, class: "dl-node" }), label(50, 176, wrap(owed.name), 14.5, "dl-name"),
    draw("circle", { cx: 290, cy: 176, r: 48, class: "dl-node" }), label(290, 176, wrap(owe.name), 14.5, "dl-name"),
    label(170, 162, [money(amount)], 44, "dl-amount"), label(170, 200, wrap(caption), 15, "dl-caption"));
  const holder = document.createElement("div");
  holder.className = `dl-circle dl-${state}`;
  holder.append(wide, small);
  return holder;
}
