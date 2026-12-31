// The guide on Debtlock's own website gives a new business everything it needs, and nothing private.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHome } from "../src/home.js";

const SITE = "http://127.0.0.1:4430";
const folder = mkdtempSync(join(tmpdir(), "debtlock-download-"));
const home = createHome({ site: SITE, businesses: [] });
before(() => home.listen(4430, "127.0.0.1"));
after(async () => { await home.close(); rmSync(folder, { recursive: true, force: true }); });

test("the guide is on Debtlock's own website and uses its address", async () => {
  const page = await (await fetch(`${SITE}/setup`)).text();
  assert.ok(page.includes(`curl -fsSL ${SITE}/debtlock.tgz | tar -xz`));
  assert.ok(!page.includes("{{"));
  assert.ok(!/github\.com\S*SETUP/.test(await (await fetch(SITE)).text()));
});

test("the download sets up a business that starts, and holds nothing private", async () => {
  const file = join(folder, "debtlock.tgz");
  writeFileSync(file, Buffer.from(await (await fetch(`${SITE}/debtlock.tgz`)).arrayBuffer()));
  const names = execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).trim().split("\n");
  for (const name of names) assert.match(name, /^debtlock\/(package\.json|\.env\.example|(src|web|agents|starter)\/)/);
  execFileSync("tar", ["-xzf", file, "-C", folder]);
  const made = execFileSync(process.execPath, ["src/join.js", "new", "data/accounts", "--name", "Riverside Café", "--trade", "café, sells lunches", "--site", "https://accounts.riverside.example", "--port", "4431"], { cwd: join(folder, "debtlock"), encoding: "utf8" });
  assert.match(made, /https:\/\/accounts\.riverside\.example\/accounts#books=/);
  assert.equal(JSON.parse(readFileSync(join(folder, "debtlock", "data", "accounts", "settings.json"), "utf8")).guide, `${SITE}/setup`);

  const running = spawn(process.execPath, ["src/run.js", "data/accounts"], { cwd: join(folder, "debtlock"), stdio: "ignore" });
  try {
    let page;
    for (let i = 0; i < 50 && !page?.ok; i++) {
      page = await fetch("http://127.0.0.1:4431/accounts").catch(() => null);
      if (!page?.ok) await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(await page.text(), /Riverside Café/);
  } finally { running.kill(); }
});
