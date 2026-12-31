// Which books this browser has open, shared by every page on the site.

/** Where this business's site starts: "" at the top of an address, or a folder such as "/bakery". */
export const BASE = new URL("..", import.meta.url).pathname.slice(0, -1);

export async function call(path, body) {
  const reply = await fetch(BASE + path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw Object.assign(new Error(data.error ?? "Something went wrong. Try again."), { status: reply.status });
  return data;
}

const inUse = (s) => [s.owe.entries, s.owed.entries, s.toConfirm, s.waiting, s.refused].some((list) => list.length);

/**
 * Follow a link into a set of books. Returns the state, or null if none are open. A link never
 * replaces books already in use here without asking: choose() asks, and pages without it keep them.
 */
export async function arrive(rows = 5, choose = null) {
  const link = new URLSearchParams(location.hash.slice(1));
  const shared = link.get("books");
  const adds = link.get("owe"); // Who a new debt is owed to, when the link is for adding one.
  const fresh = link.get("start"); // Debtlock's page opens new books, but never in place of ones already here.
  if (shared || fresh) history.replaceState(null, "", location.pathname + location.search);
  const load = async () => { const s = await call(`/api/state?rows=${rows}`); return s.open ? s : null; };
  let state = await load();
  if (shared && state?.books !== shared) {
    if (!state || state.only || !inUse(state) || await choose?.()) {
      await call("/api/books", { books: shared });
      state = await load();
    } else if (!choose) state.offered = shared;
  }
  if (state?.books && fresh && state.home && fresh !== state.books) {
    // Tell Debtlock's page which books are really open here, so it shows the same ones. It comes straight back.
    location.replace(`${state.home}/#books=${state.books}&open=${state.id}${adds ? `&owe=${encodeURIComponent(adds)}` : ""}`);
    return new Promise(() => {});
  }
  if (!state && fresh) {
    await call("/api/books", { books: fresh });
    state = await load();
  }
  return state && { ...state, adds };
}

// A link opened in a tab that already shows this page only changes the part after #, so load the page again.
addEventListener("hashchange", () => { if (/^#(books|start)=/.test(location.hash)) location.reload(); });

/** Keep the same books open when someone who holds them all follows a link to another website. */
export function carry(state) {
  if (!state.books) return;
  for (const link of document.querySelectorAll("a[data-partner]")) link.hash = `books=${state.books}`;
  // A link brought other books here. The accounts page asks which to open.
  if (state.offered) for (const link of document.querySelectorAll("a[data-accounts]")) link.hash = `books=${state.offered}`;
}

/** Say on the site's own Accounts link when something is waiting for the owner. */
export function notice(state) {
  const waiting = state.toConfirm.length + (state.circle?.phase === "offer" ? 1 : 0);
  for (const link of document.querySelectorAll("a[data-accounts]")) {
    link.querySelector("b")?.remove();
    if (!waiting || link.getAttribute("aria-current") === "page") continue;
    const count = document.createElement("b");
    count.textContent = waiting;
    count.setAttribute("aria-label", `${waiting} waiting for you`);
    link.append(count);
  }
}
