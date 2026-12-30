// Runs on the business's public pages.
import { arrive, carry, notice } from "./session.js";

async function check() {
  const state = await arrive().catch(() => null);
  if (state) { carry(state); notice(state); }
  setTimeout(() => { if (!document.hidden) check(); else setTimeout(check, 3000); }, 3000);
}
check();
