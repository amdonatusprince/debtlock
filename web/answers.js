// Puts the assistant's answers and problems into words for the page.

/** Models sometimes add Markdown marks. The page shows plain text, so take them out. */
export const plain = (text) => text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{1,4} /gm, "").replace(/^\* /gm, "- ").trim();

export function friendly(error) {
  const text = String(error?.message ?? "");
  if (error?.name === "TimeoutError" || /used all \d+|deadline|timed out/i.test(text)) return "That took too long. Try asking for one thing at a time.";
  if (error instanceof TypeError) return "The assistant couldn’t be reached. Try again.";
  if (/⚙|HTTP|status \d/.test(text)) return "Your AI account refused that. Check it in AI settings.";
  return text || "Something went wrong. Try again.";
}
