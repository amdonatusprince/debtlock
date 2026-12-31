// The one thing Debtlock's own website offers to agents on any other website. It is only arithmetic on
// what the caller sends: it reads nothing, keeps nothing and changes nothing.
import { DEBTS, explain, workOut } from "/circles.js";

export function registerActions(actions) {
  actions.register({
    name: "work_out_circle",
    description: "Check whether these debts form a circle, and how much could come off every debt in it. Every amount is already worked out. It changes nothing.",
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    inputSchema: DEBTS,
    execute: ({ debts }) => explain(workOut(debts)),
  });
}
