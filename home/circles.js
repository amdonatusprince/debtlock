// Works out whether some debts form a circle, and what could come off. Plain arithmetic, so no AI ever adds up.
const MOST = 6; // The longest circle Debtlock looks for.
const nameOf = (text) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 30);

/** Read "1,000.50" as whole pence, or null if it isn't a plain amount of money. */
export function toPence(pounds) {
  const text = String(pounds ?? "").replace(/[£,\s]/g, "");
  const pence = /^\d{1,7}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : 0;
  return pence > 0 ? pence : null;
}

/**
 * rows: [{ from, to, pounds }], where from owes to. Returns { problem } or
 * { circle: { firms, off, debts }, left_out } or { circle: null, owe_nobody, owed_nothing }.
 */
export function workOut(rows) {
  const names = new Map(), owed = new Map();
  for (const row of rows) {
    const [from, to] = [nameOf(row.from), nameOf(row.to)], pence = toPence(row.pounds);
    if (!from || !to || from.toLowerCase() === to.toLowerCase()) return { problem: "Each debt needs two different businesses." };
    if (pence === null) return { problem: `The amount ${from} owes ${to} isn’t a plain number of pounds.` };
    for (const name of [from, to]) if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    const out = owed.get(from.toLowerCase()) ?? new Map();
    owed.set(from.toLowerCase(), out.set(to.toLowerCase(), (out.get(to.toLowerCase()) ?? 0) + pence));
  }
  const ids = [...names.keys()];
  let best = null;
  const walk = (start, path, least) => {
    for (const [to, pence] of owed.get(path.at(-1)) ?? []) {
      const off = Math.min(least, pence);
      if (to === start) {
        if (!best || off * path.length > best.off * best.path.length) best = { path: [...path], off };
      } else if (path.length < MOST && !path.includes(to) && ids.indexOf(to) > ids.indexOf(start)) walk(start, [...path, to], off);
    }
  };
  for (const id of ids) walk(id, [id], Infinity);
  if (!best) {
    const creditors = new Set([...owed.values()].flatMap((out) => [...out.keys()]));
    return { circle: null, owe_nobody: ids.filter((id) => !owed.has(id)).map((id) => names.get(id)), owed_nothing: ids.filter((id) => !creditors.has(id)).map((id) => names.get(id)) };
  }
  const debts = best.path.map((id, i) => {
    const to = best.path[(i + 1) % best.path.length], before = owed.get(id).get(to);
    return { from: names.get(id), to: names.get(to), before, after: before - best.off };
  });
  return { circle: { firms: best.path.map((id) => names.get(id)), off: best.off, debts }, left_out: ids.filter((id) => !best.path.includes(id)).map((id) => names.get(id)) };
}

const gbp = (pence) => `£${(pence / 100).toFixed(2)}`;
/** The same answer in words an agent can repeat, with every total already worked out. */
export function explain({ problem, circle, left_out: leftOut, owe_nobody: ends, owed_nothing: starts }) {
  if (problem) return { ok: false, reason: problem };
  if (!circle) return { ok: true, circle_found: false, why: "These debts don’t lead back to where they start.", businesses_that_owe_nobody_here: ends, businesses_nobody_here_owes: starts };
  const sum = (key) => circle.debts.reduce((total, debt) => total + debt[key], 0);
  return {
    ok: true, circle_found: true, comes_off_every_debt: gbp(circle.off),
    debts: circle.debts.map((d) => `${d.from} owes ${d.to}: ${gbp(d.before)}, then ${gbp(d.after)}`),
    owed_in_all: `${gbp(sum("before"))}, then ${gbp(sum("after"))}`, not_in_the_circle: leftOut,
  };
}

export const DEBTS = {
  type: "object", additionalProperties: false, required: ["debts"],
  properties: {
    debts: {
      type: "array", minItems: 1, maxItems: 12, description: "Every debt described, one entry each.",
      items: {
        type: "object", additionalProperties: false, required: ["from", "to", "pounds"],
        properties: {
          from: { type: "string", minLength: 1, maxLength: 30, description: "The business that owes the money, by a short name." },
          to: { type: "string", minLength: 1, maxLength: 30, description: "The business it is owed to, by a short name." },
          pounds: { type: "string", maxLength: 14, description: "The amount as digits, such as '650' or '40.50'." },
        },
      },
    },
  },
};
