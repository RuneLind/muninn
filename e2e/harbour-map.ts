/** The made-up harbour wiki with its map (`page-map-harbour-fixture.ts`) on a muninn of its own, and what the map's specs do on the page. */
import { expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { crowdedMap, harbourMap } from "../src/wiki/work-map/page-map-harbour-fixture.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const today = new Date().toLocaleDateString("sv", { timeZone: "Europe/Oslo" });
export const { map, pages } = harbourMap(today);
export const valley = crowdedMap(today);

export interface Harbour {
  logDir: string;
  /** A muninn on the named port with these wikis, in this order. */
  boot(name: Parameters<typeof e2ePort>[0], wikis: ("harbour" | "bare" | "valley")[]): Promise<void>;
  stop(): Promise<void>;
}
/** Writes the harbour wiki, a bare one with no map, and when it is asked for the crowded valley. */
export async function harbourWikis(): Promise<Harbour> {
  const servers: ChildProcess[] = [], temp: string[] = [];
  const dir = async (name: string) => { const d = await mkdtemp(path.join(tmpdir(), `muninn-e2e-map-${name}-`)); temp.push(d); return d; };
  const roots = { harbour: await dir("harbour"), bare: await dir("bare"), valley: await dir("valley") }, bots = await dir("bots"), logDir = await dir("log");
  const list = (name: string, some: string[]) => (some.length ? [`${name}: [${some.join(", ")}]`] : []);
  const write = async (root: string, { map, pages }: typeof valley) => {
    for (const folder of ["sources", "concepts"]) await mkdir(path.join(root, folder));
    await Promise.all(pages.map((p) => writeFile(path.join(root, p.path), ["---", `title: "${p.title}"`, `created: ${p.day}`, ...list("aliases", p.names), ...list("tags", p.tags), "---", "", p.first, "", ...p.links.map((to) => `[[${to.split("/")[1]!.replace(".md", "")}]]`), ""].join("\n"))));
    await writeFile(path.join(root, ".page-map.json"), JSON.stringify(map));
  };
  await write(roots.harbour, { map, pages });
  await writeFile(path.join(roots.harbour, "sources", "not-yet.md"), "---\ntitle: Not yet\n---\n\nIt has no place.\n");
  await writeFile(path.join(roots.bare, "index.md"), "# Bare\n");
  await mkdir(path.join(bots, "e2e-map-bot"));
  await writeFile(path.join(bots, "e2e-map-bot", "CLAUDE.md"), "# throwaway e2e bot, no wiki\n");
  return {
    logDir,
    async boot(name, wikis) {
      if (wikis.includes("valley")) await write(roots.valley, valley);
      const port = e2ePort(name);
      await assertPortFree(port);
      const server = spawn("bun", ["run", "src/index.ts"], {
        cwd: REPO_ROOT,
        env: {
          ...process.env, ...e2eEnv(),
          DATABASE_URL: TEST_DB, DASHBOARD_PORT: String(port), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
          WIKI_DIR: "", WIKI_EXTRA: wikis.map((n) => `${n}=${roots[n]}`).join(","), WIKI_PAGE_MAP_LOG_DIR: logDir, MUNINN_BOTS_DIR: bots,
        },
        stdio: "ignore",
      });
      servers.push(server);
      await waitForOwnServer(server, `http://127.0.0.1:${port}/api/live`);
    },
    async stop() {
      for (const s of servers) s.kill("SIGTERM");
      await Promise.all(temp.map((d) => rm(d, { recursive: true, force: true })));
    },
  };
}

export const drawn = (page: Page) => page.waitForFunction(() => (window.__pageMap?.ms.length ?? 0) > 0);
export const openMap = async (page: Page, url: string) => {
  await page.goto(url);
  await drawn(page);
};
export const card = (page: Page) => page.locator("#mapCard");
export const cardName = (page: Page) => card(page).locator("h2");
/** Letters this much wider than the system's, before the page opens: whether an area has its name or its number is then no matter of the machine's font. */
export const letters = (page: Page, times: number) => page.addInitScript((times) => {
  const real = CanvasRenderingContext2D.prototype.measureText;
  CanvasRenderingContext2D.prototype.measureText = function (text) { return { width: real.call(this, text).width * times } as TextMetrics; };
}, times);
export const view = (page: Page) => page.evaluate(() => window.__pageMap!.view());
export const hash = (page: Page) => page.evaluate(() => new URLSearchParams(location.hash.slice(1)).toString());
/** What has the focus, by the page's own name for it. */
export const focused = (page: Page) => page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-key]")?.dataset.key ?? document.activeElement?.tagName ?? "");
/** The map stands still, and the address has what it shows. */
export const still = async (page: Page) => {
  let last = "";
  await expect.poll(async () => { const now = JSON.stringify([await view(page), await hash(page)]), same = now === last && !(await page.evaluate(() => window.__pageMap!.moving())); last = now; return same; }, { intervals: [300] }).toBe(true);
};
/** Where a spot of the map is in the window. */
export const spotAt = (page: Page, at: readonly [number, number]) => page.evaluate((at) => {
  const m = window.__pageMap!, f = m.frame(), v = m.view(), r = document.getElementById("mapCanvas")!.getBoundingClientRect();
  return { x: r.left + (f.left + f.w - f.right) / 2 + (at[0]! - v.x) * v.k, y: r.top + (f.top + f.h - f.bottom) / 2 - (at[1]! - v.y) * v.k };
}, at);
export const dot = async (page: Page, rel: string) => spotAt(page, await page.evaluate((rel) => window.__pageMap!.map.byPath.get(rel)!.at, rel));
/** Stand so close to a page that it is alone, a little beside the middle. */
export const standAt = async (page: Page, rel: string, zoom = 4, beside = 0.05) => {
  await page.evaluate(([rel, zoom, beside]) => { const m = window.__pageMap!, [x, y] = m.map.byPath.get(rel)!.at; m.look({ x: x + beside, y: y + beside, k: zoom * 390 }); }, [rel, zoom, beside] as const);
  return dot(page, rel);
};
/** The middle of a name on the map in the window. */
export const nameAt = (page: Page, key: string) => page.evaluate((key) => {
  const r = document.getElementById("mapCanvas")!.getBoundingClientRect(), b = window.__pageMap!.names().find((n) => n.key === key)?.box;
  return b ? { x: r.left + (b[0] + b[2]) / 2, y: r.top + (b[1] + b[3]) / 2 } : null;
}, key);
/** Counts the steps for Back from here on. The history's length does not say it: a step after Back takes the place of the one ahead. */
export const countSteps = async (page: Page) => {
  await page.evaluate(() => {
    const w = window as unknown as { steps?: number }, real = history.pushState;
    if (w.steps === undefined) history.pushState = function (...a: Parameters<typeof real>) { w.steps!++; return real.apply(this, a); };
    w.steps = 0;
  });
  return () => page.evaluate(() => (window as unknown as { steps: number }).steps);
};
