// How Debtlock works, in the words every assistant answers from.
export const FACTS = {
  circle: "Sometimes businesses owe each other in a circle: A owes B, B owes C, C owes A. The smallest debt in the circle can come off every debt in it. Everyone ends up exactly as well off as before, and no money moves.",
  finding: "When an owner presses Find a way out, their site asks the businesses they owe, which ask the businesses they owe, up to six businesses. It finds a circle only if one exists.",
  approval: "Nothing changes unless every owner in the circle approves. An owner can save a rule that approves cancellations up to an amount they choose. Fixed code applies it, never the AI. Without a rule, every one waits for the owner. If anyone declines or time runs out, no debt changes. All the debts drop, or none do.",
  confirmation: "A debt counts only after both businesses confirm it, so nobody can invent one.",
  privacy: "A direct partner sees only the debts you share, that a search passed through, and the most it could clear. Others in the circle see only the amount being cancelled. Nobody sees all the books.",
};
