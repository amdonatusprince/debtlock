// The one thing this business shares with its trading partners' agents. It runs in a hidden
// frame on this business's own site. The partner's signed pass says who is asking, and it
// travels as private context, so no AI model ever sees it.
const CALLERS = "{{callers}}".split(" ");

export function registerActions(actions) {
  actions.register({
    name: "shared_debts",
    description: "Read this business's record of the debts it shares with the business that is asking: who owes whom, the amount, what it is for, any note, and whether it is confirmed. Call it before you answer.",
    effect: "read",
    availability: "bridge",
    callerOrigins: CALLERS,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    slyData: { reads: ["shared_pass"], writes: ["shared_record"] },
    async execute(_, { slyData }) {
      const reply = await fetch(new URL("../peer/record", import.meta.url), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pass: slyData.shared_pass ?? null }),
      });
      const data = await reply.json().catch(() => ({}));
      if (!reply.ok) return { ok: false, reason: data.error ?? "The books could not be read." };
      return { ok: true, debts: data.debts, sly_data: { shared_record: data.record } };
    },
  });
}
