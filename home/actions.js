// What Debtlock's own agents can do on this page: explain, draw a circle, and point to the next step.
import { FACTS } from "/debtlock/facts.js";
import { DEBTS, explain, workOut } from "./circles.js";
import { showCircle, showStep } from "./ask.js";

export function registerActions(actions) {
  actions.register({
    name: "how_it_works",
    description: "Read how Debtlock cancels debts, why it is safe, who sees what, and how a business gets it. Call it for any question about those.",
    effect: "read", inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: () => ({
      ...FACTS,
      receipt: "Afterwards each owner has a receipt signed by the businesses on the other side. Anyone can check a downloaded one on this page.",
      assistant: "The assistant on a business’s accounts can read its books, draft debts and replies, and ask to start a search. It can’t confirm, approve, decline or change a debt. Only the owner can.",
      joining: "A business with no website types its name and gets an accounts page, which Debtlock hosts. A business with a server can run Debtlock beside its website and keep its own records. Three connected businesses are enough to make a circle.",
      this_page: "What a visitor types here goes to the AI provider named in AI settings. The circle drawn here is only a picture: no debt changes.",
    }),
  });
  actions.register({
    name: "draw_circle",
    description: "Draw these debts on the page if they form a circle, and return how much could come off every debt. No real debt changes.",
    effect: "write", inputSchema: DEBTS,
    execute({ debts }) {
      const answer = workOut(debts);
      if (answer.circle) showCircle(answer.circle);
      return explain(answer);
    },
  });
  actions.register({
    name: "show_next_step",
    description: "Put a button on the page that opens the right way to get Debtlock, with the business’s details filled in.",
    effect: "write",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["way"],
      properties: {
        way: { type: "string", enum: ["accounts_page", "own_server"], description: "accounts_page is hosted by Debtlock. own_server runs beside the business’s website." },
        name: { type: "string", maxLength: 80, description: "The business’s name, only if the visitor gave it." },
        trade: { type: "string", maxLength: 80, description: "What it does, such as 'café, sells lunches', only if the visitor said." },
      },
    },
    execute(step) { showStep(step); return { ok: true, shown: step.way }; },
  });
}
