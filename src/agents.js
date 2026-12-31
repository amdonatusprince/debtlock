// Builds one business's public agent files: the manifest, its two agent networks and the bridge
// its partners' agents use. The browser runtime in agents/runtime runs them on the visitor's page.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readOnce } from "./files.js";
import { parseHocon } from "../agents/runtime/hocon.js";

const FOLDER = join(import.meta.dirname, "..", "agents");
const read = (name) => readFileSync(join(FOLDER, name), "utf8");
const json = (value) => JSON.stringify(value, null, 2);

const OWNER_TOOLS = ["read_books", "how_it_works", "start_search", "read_attachment", "draft_debts", "draft_rule", "read_our_side", "compare_sides", "draft_reply"];
export const accountsName = (id) => `${id}_accounts`;
export const deskName = (id) => `${id}_desk`;

/** Fill in a .hocon file and add the tool entries the runtime needs for each website action. */
export function network(file, words, change = () => {}) {
  const text = read(file).replace(/\{\{(\w+)\}\}/g, (_, key) => words[key]);
  const config = parseHocon(text);
  const agents = new Map(config.tools.map((agent) => [agent.name, agent]));
  change(config, agents);
  const actions = new Set(config.tools.flatMap((agent) => agent.tools).filter((tool) => tool.startsWith("website_")));
  for (const name of actions) config.tools.push({ name, toolbox: name });
  return config;
}

const listing = (name, front, config) => ({
  name, front_man: front, hocon: `./${name}.network.json`, description: config.metadata.description, sample_queries: config.metadata.sample_queries,
});

export function agentFiles({ business, partners, site }) {
  const ids = Object.keys(partners);
  const origins = [...new Set(ids.map((id) => new URL(partners[id].site).origin))];
  const words = { name: business.name, partners: ids.map((id) => `${partners[id].name} (${partners[id].trade})`).join(", ") };
  const deskUrl = (id) => `${partners[id].site}/${deskName(id)}`;
  const accounts = network("accounts.hocon", words, (config, agents) => {
    agents.get("Reconciler").tools.push(...ids.map(deskUrl));
    config.link_labels = Object.fromEntries(ids.map((id) => [deskUrl(id), partners[id].name]));
  });
  const desk = network("desk.hocon", words);
  const [mine, shared] = [accountsName(business.id), deskName(business.id)];
  const files = new Map();
  const open = (path, value) => files.set(path, { data: json(value), type: "application/json; charset=utf-8", shared: true });

  open("/agent-manifest.json", {
    brand: business.name,
    networks: [listing(mine, "Explainer", accounts), listing(shared, "Desk", desk)],
    llm_router: { base_url: `${site}/ai`, publisher_funded: true, mock: false, byok_router: "https://api.otari.ai/api/v1" },
    allowed_peers: origins,
    peer_policy: { mode: "closed", deny_origins: [], note: "Calls only direct trading partners, after the owner agrees." },
    deployment: { mode: "static", self_contained_runtime: true, direct_byok: true },
    linking: { protocol: "nsdeploy-link/v1", exports: [{ network: shared, front_man: "Desk", aliases: [shared], url: shared }], imports: [] },
    actions: { version: 1, module: "./debtlock/actions.js", bridge: "./bridge/action-bridge.html", agentTools: [...OWNER_TOOLS, "shared_debts"] },
  });
  open(`/${mine}.network.json`, accounts);
  open(`/${shared}.network.json`, desk);
  open("/links.json", { version: 1, networks: { [mine]: {}, [shared]: {} } });
  open("/bridge/agent-manifest.json", { networks: [{ name: shared }], actions: { version: 1, module: "./bridge-actions.js" } });
  files.set("/bridge/action-bridge.html", { data: read("bridge/action-bridge.html"), type: "text/html; charset=utf-8", framed: true });
  files.set("/bridge/bridge-actions.js", {
    data: read("bridge/bridge-actions.js").replace("{{callers}}", origins.join(" ")), type: "text/javascript; charset=utf-8",
  });
  return addRuntime(files);
}

/** The runtime that runs the networks in the visitor's browser. */
function addRuntime(files) {
  for (const folder of ["", "generated/"]) {
    for (const name of readdirSync(join(FOLDER, "runtime", folder))) {
      if (/\.m?js$/.test(name)) files.set(`/runtime/${folder}${name}`, { data: readOnce(join(FOLDER, "runtime", folder, name)), type: "text/javascript; charset=utf-8" });
    }
  }
  return files;
}

/** Debtlock's own website: agents for its visitors, and one that agents on any other website may ask. */
export function homeFiles({ site }) {
  const [guide, checker] = [network("guide.hocon", {}), network("checker.hocon", {})];
  const files = new Map();
  const open = (path, value) => files.set(path, { data: json(value), type: "application/json; charset=utf-8", shared: true });
  open("/agent-manifest.json", {
    brand: "Debtlock",
    networks: [listing("debtlock_guide", "Guide", guide), listing("debtlock_circle_check", "CircleCheck", checker)],
    llm_router: { base_url: `${site}/ai`, publisher_funded: true, mock: false, byok_router: "https://api.otari.ai/api/v1" },
    allowed_peers: [],
    peer_policy: { mode: "open", deny_origins: [], note: "Any website’s agents may ask whether debts form a circle." },
    deployment: { mode: "static", self_contained_runtime: true, direct_byok: true },
    linking: { protocol: "nsdeploy-link/v1", exports: [{ network: "debtlock_circle_check", front_man: "CircleCheck", aliases: ["debtlock_circle_check"], url: "debtlock_circle_check" }], imports: [] },
    actions: { version: 1, module: "./actions.js", bridge: "./bridge/action-bridge.html", agentTools: ["how_it_works", "draw_circle", "show_next_step", "work_out_circle"] },
  });
  open("/debtlock_guide.network.json", guide);
  open("/debtlock_circle_check.network.json", checker);
  open("/links.json", { version: 1, networks: { debtlock_guide: {}, debtlock_circle_check: {} } });
  open("/bridge/agent-manifest.json", { networks: [{ name: "debtlock_circle_check" }], actions: { version: 1, module: "./bridge-actions.js" } });
  files.set("/bridge/action-bridge.html", { data: read("bridge/action-bridge.html"), type: "text/html; charset=utf-8", framed: true });
  files.set("/bridge/bridge-actions.js", { data: read("bridge/home-actions.js"), type: "text/javascript; charset=utf-8" });
  return addRuntime(files);
}
