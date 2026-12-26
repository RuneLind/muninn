/**
 * The theme picker end to end: ◐ lists System, Light, Dark and every palette,
 * a picked palette sets its base and its id on <html> and survives a reload,
 * and System clears both.
 *
 * Boots its own muninn with a temp `WIKI_EXTRA` wiki, whose pages answer when
 * the server is up. No model calls, no writes.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";

const PORT = e2ePort("theme-palettes");
const BASE = `http://127.0.0.1:${PORT}`;
const WIKI = "e2e-palettes";
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const READING = PALETTES.find((p) => p.id === "reading")!;

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-palettes-"));
  await writeFile(path.join(root, "page.md"), "# Page\n", "utf8");
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root}`,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

/** Store a choice before any page script runs, the way a returning reader has it. */
async function storeChoice(page: Page, value: string | null): Promise<void> {
  await page.addInitScript((v) => {
    try {
      if (sessionStorage.getItem("__seeded")) return; // only the first load
      sessionStorage.setItem("__seeded", "1");
      if (v === null) localStorage.removeItem("muninn-theme");
      else localStorage.setItem("muninn-theme", v);
    } catch {
      /* storage unavailable */
    }
  }, value);
}

const attrs = (page: Page) =>
  page.evaluate(() => ({
    theme: document.documentElement.getAttribute("data-theme"),
    palette: document.documentElement.getAttribute("data-palette"),
    stored: localStorage.getItem("muninn-theme"),
  }));

test.describe("The theme picker", () => {
  const order = ["System", "Light", "Dark", ...PALETTES.map((p) => p.label)];

  test("◐ opens a menu of every choice; picking Reading mode applies and persists it", async ({ page }) => {
    await storeChoice(page, null);
    await page.goto(BASE + "/");
    const btn = page.locator("#themeToggle");
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await btn.click();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#themeMenu [role=menuitemradio]")).toHaveText(order.map((l) => new RegExp(l)));
    await page.getByRole("menuitemradio", { name: /Reading mode/ }).click();
    await expect(page.locator("#themeMenu")).toBeHidden();
    expect(await attrs(page)).toEqual({ theme: "dark", palette: "reading", stored: "reading" });
    await expect(btn).toHaveText(READING.glyph);
    await expect(btn).toHaveAttribute("title", /Reading mode/);
    await page.reload();
    expect(await attrs(page)).toEqual({ theme: "dark", palette: "reading", stored: "reading" });
    await btn.click();
    await expect(page.getByRole("menuitemradio", { name: /Reading mode/ })).toHaveAttribute("aria-checked", "true");
    // System clears both attributes and the key.
    await page.getByRole("menuitemradio", { name: /System/ }).click();
    expect(await attrs(page)).toEqual({ theme: null, palette: null, stored: null });
    await expect(btn).toHaveText("◐");
  });
});
