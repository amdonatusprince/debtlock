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
  const shared = new URLSearchParams(location.hash.slice(1)).get("books");
  if (shared) {
    history.replaceState(null, "", location.pathname);
    await call("/api/demo", { demo: shared });
  }
  try {
    return await call(`/api/state?rows=${rows}`);
  } catch (error) {
    if (error.status === 401) return null;
    throw error;
  }
}

/** Keep the same books open when someone follows a link to a partner's website. */
export function carry(state) {
  for (const link of document.querySelectorAll("a[data-partner]")) link.hash = `books=${state.demo}`;
}

/** Say on the site's own Accounts link when something is waiting for the owner. */
export function notice(state) {
  const waiting = state.toConfirm.length + (state.circle?.phase === "offer" ? 1 : 0);
  for (const link of document.querySelectorAll("a[data-accounts]")) {
    link.querySelector("b")?.remove();
    if (!waiting || link.hasAttribute("aria-current")) continue;
    const count = document.createElement("b");
    count.textContent = waiting;
    count.setAttribute("aria-label", `${waiting} waiting for you`);
    link.append(count);
  }
}
