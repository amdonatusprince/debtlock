// Which books this browser has open, shared by every page on the site.
export async function call(path, body) {
  const reply = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw Object.assign(new Error(data.error ?? "Something went wrong. Try again."), { status: reply.status });
  return data;
}

/** Follow a partner's link into the same set of books. Returns the state, or null if none are open. */
export async function arrive(rows = 5) {
  const link = new URLSearchParams(location.hash.slice(1));
  const shared = link.get("books");
  const fresh = link.get("start"); // Debtlock's page opens new books, but never in place of ones already here.
  if (shared || fresh) history.replaceState(null, "", location.pathname + location.search);
  if (shared) await call("/api/books", { books: shared });
  const state = await call(`/api/state?rows=${rows}`);
  if (state.books && fresh && state.home && fresh !== state.books) {
    // Tell Debtlock's page which books are really open here, so it shows the same ones. It comes straight back.
    location.replace(`${state.home}/#books=${state.books}&open=${state.id}`);
    return new Promise(() => {});
  }
  if (state.books) return state;
  if (!fresh) return null;
  await call("/api/books", { books: fresh });
  return call(`/api/state?rows=${rows}`);
}

/** Keep the same books open when someone follows a link to a partner's website. */
export function carry(state) {
  for (const link of document.querySelectorAll("a[data-partner]")) link.hash = `books=${state.books}`;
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
