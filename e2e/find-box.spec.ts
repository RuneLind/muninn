/**
 * The FIND BOX on every page but the reader (`find-box.ts`, `find-box-browser.ts`, `GET /api/wiki/find-names`).
 *
 * What the unit tests cannot reach, and the reason this file exists:
 *
 *  1. **The first letters.** The box is drawn before its code has come, so letters typed at once land in it and not in the
 *     chat's message, and an Enter pressed that early still opens the right page.
 *  2. **Keys pressed while the server is asked.** Enter opens the top row for what is typed, never for the letters before.
 *  3. **The page around it.** The box opens on every page with the header, keeps the page's own keys out, stays shut while
 *     a window lies above it, gives the focus back, and is gone when Back brings the page out of the browser's memory.
 *  4. **Lists that lack a page.** A page written from outside muninn comes when the wikis are read again.
 *  5. **The reader keeps its own.** There the button opens the reader's palette, and `find-names` is never asked.
 *
 * Fixture: two temp wikis through `WIKI_EXTRA` and a third with a map, one bot without a wiki, huginn and claude-usage at closed ports, and the
 * query log in a folder of its own. No model calls; nothing leaves the process.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { LAST_WIKI_KEY } from "../src/dashboard/views/components/wiki-home.ts";
import { FIND_ABOUT_DEBOUNCE_MS, FIND_AGAIN_FIRST_MS, FIND_AGAIN_MAX, FIND_AGAIN_MS } from "../src/dashboard/views/components/wiki-find-palette.ts";
import { FIND_LAST_KEY, type FindNamesResponse } from "../src/dashboard/views/components/wiki-find.ts";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { writeGardenWiki } from "./garden-wiki.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";

const PORT = e2ePort("find-box");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const NAMES = "**/api/wiki/find-names?*";
const md = (title: string, ...fm: string[]) => ["---", `title: ${title}`, SETTLED_CREATED_LINE, ...fm, "---", "", "x", ""].join("\n");
/** «harbour» stands in both, at the same path: only the wiki tells the two apart. */
const WIKIS: Record<string, [string, string][]> = {
  "box-north": [[".wiki-reader.json", '{"typeMap":{"plans":"plan"}}'], ["plans/harbour.mdx", md("Harbour plan of the north")], ["plans/2026-01-02-old-lantern.mdx", md("A light at night")], ["index.md", md("North")], ["notes/meadow-gate.md", md("Meadow gate")]],
  "box-south": [[".wiki-reader.json", '{"typeMap":{"plans":"plan"}}'], ["plans/harbour.mdx", md("Harbour plan of the south")], ["plans/orchard.mdx", md("Orchard count")], ["plans/meadow.mdx", md("Meadow notes")]],
};
const roots: Record<string, string> = {};
const temp: string[] = [];
const BOT = "e2e-box-bot", USER = "e2e-box-user";
let logDir = "";
let chat = "";
let server: ChildProcess | undefined;
let sql: ReturnType<typeof postgres> | undefined;
async function clean(): Promise<void> {
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

test.beforeAll(async () => {
  sql = postgres(TEST_DB, { max: 2 });
  const dir = async (name: string) => { const d = await mkdtemp(path.join(tmpdir(), `muninn-e2e-box-${name}-`)); temp.push(d); return d; };
  for (const [name, pages] of Object.entries(WIKIS)) {
    const root = (roots[name] = await dir(name));
    for (const [rel, body] of pages) {
      await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
      await writeFile(path.join(root, rel), body, "utf8");
    }
    await settleWikiMtimes(root);
  }
  await writeGardenWiki((roots["box-garden"] = await dir("garden")));
  const bots = await dir("bots");
  await mkdir(path.join(bots, BOT));
  await writeFile(path.join(bots, BOT, "CLAUDE.md"), "# throwaway e2e bot, no wiki\n", "utf8");
  logDir = await dir("log");
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env, ...e2eEnv(),
      DATABASE_URL: TEST_DB, DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: Object.entries(roots).map(([n, r]) => `${n}=${r}`).join(","),
      WIKI_FIND_LOG_DIR: logDir, MUNINN_BOTS_DIR: bots,
      KNOWLEDGE_API_URL: `http://127.0.0.1:${e2ePort("find-box/dead-huginn")}`, CLAUDE_USAGE_URL: `http://127.0.0.1:${e2ePort("find-box/dead-ledger")}`,
    },
    stdio: "ignore",
  });
  // The message field is locked until a conversation is open.
  await clean();
  await sql!`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'Box', 'Box', 'web')`;
  const [thread] = await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, 'main') RETURNING id`;
  chat = `/chat?bot=${BOT}&user=${USER}&thread=${thread!.id}`;
  await expect(async () => {
    const res = await fetch(`${BASE}/api/wiki/find-names?q=harbour&again=1`);
    const body = (await res.json()) as FindNamesResponse;
    expect(body.lists.loading).toEqual([]);
    expect(body.groups).toHaveLength(2);
  }).toPass({ timeout: 25_000 });
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (sql) await clean();
  await sql?.end();
  await Promise.all(temp.map((d) => rm(d, { recursive: true, force: true })));
});

const box = (page: Page) => page.locator("#wikiFind");
const field = (page: Page) => page.locator("#wikiFindInput");
const rows = (page: Page) => page.locator("#wikiFindList .wiki-find-row");
const names = (page: Page) => page.locator(".wiki-find-names .wiki-find-row");
const title = (page: Page) => page.locator(".wiki-article-head h1");
const press = (page: Page) => page.keyboard.press("ControlOrMeta+k");
/** A page with nothing from another server: Chat has fonts and more that a test must not wait for. */
async function open(page: Page, where: string, lastWiki = ""): Promise<void> {
  await page.route((url) => url.hostname !== "127.0.0.1", (r) => r.abort());
  if (lastWiki) await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [LAST_WIKI_KEY, lastWiki]);
  await page.goto(BASE + where);
}
const logged = async () => (await readFile(path.join(logDir, "queries.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

/** Every page with the header but the reader. Not `/benchmark`: it reads a table `db/init.sql` does not make. */
const PAGES = ["/", "/chat", "/summaries", "/search/slides", "/research", "/search", "/plans", "/agents", "/traces", "/logs", "/usage",
  "/wiki/gardener", "/wiki/issues", "/wiki/map?wiki=box-garden", "/summaries/discover", "/graph", "/answer-checks", "/models", "/indexing", "/summaries/prompts", "/jira", "/serena", "/mcp-debug"];

for (let at = 0; at < PAGES.length; at += 8) {
  const some = PAGES.slice(at, at + 8);
  test(`the key and the button open it, and the page's own keys stay out: ${some.join(" ")}`, async ({ context }) => {
    const bad = await Promise.all(some.map(async (where) => {
      const page = await context.newPage(), errors: string[] = [];
      // A page may say that huginn, which is not there, did not answer.
      page.on("pageerror", (e) => { if (!/^HTTP 5\d\d$/.test(e.message)) errors.push(e.message); });
      await open(page, where);
      const before = errors.length;
      await press(page);
      await expect(field(page), where).toBeFocused();
      // ⇧M hides the header, `t` changes the theme and `f` fills the screen.
      const state = () => page.evaluate(() => [document.documentElement.className, document.documentElement.dataset.theme, !!document.fullscreenElement].join());
      const was = await state();
      await page.keyboard.type("Mtf");
      await expect(field(page), where).toHaveValue("Mtf");
      expect([where, await state()]).toEqual([where, was]);
      await field(page).fill("harbour");
      await expect(names(page), where).toHaveCount(2);
      await page.keyboard.press("Escape");
      await expect(box(page), where).toHaveCount(0);
      await page.locator("#navFind").click();
      await expect(field(page), where).toBeFocused();
      await press(page);
      await expect(box(page), where).toHaveCount(0);
      const out = errors.slice(before).map((e) => `${where}: ${e}`);
      await page.close();
      return out;
    }));
    expect(bad.flat()).toEqual([]);
  });
}

test("on the map, letters go in the box and the map stays; Escape closes the box alone, and the next key is the map's", async ({ page }) => {
  await open(page, "/wiki/map?wiki=box-garden#page=sources/trees-01.md");
  const canvas = page.locator("main canvas"), chosen = page.getByRole("heading", { name: "trees 01", exact: true });
  const shown = () => canvas.evaluate((c: HTMLCanvasElement) => [location.hash, c.toDataURL()].join(" "));
  const still = async () => {
    let last = "";
    await expect.poll(async () => { const now = await shown(), same = now === last; last = now; return same; }, { intervals: [300] }).toBe(true);
    return last;
  };
  await expect(chosen).toBeVisible();
  await canvas.focus();
  const was = await still();
  await press(page);
  await expect(field(page)).toBeFocused();
  // «+», «-» and «0» zoom the map.
  await page.keyboard.type("-tree+0");
  await expect(field(page)).toHaveValue("-tree+0");
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  expect(await still() === was).toBe(true);
  await expect(chosen).toBeVisible();
  await expect(canvas).toBeFocused();
  await page.keyboard.press("-");
  await expect.poll(async () => (await shown()) === was).toBe(false);
});

test("on Chat, with the box's code held back, every letter lands in the box, and Enter opens the page once it has come", async ({ page }) => {
  await open(page, chat);
  await expect(page.locator("#chatInput")).toBeEnabled();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/find-box.js", async (r) => { await held; await r.continue(); });
  await page.locator("#chatInput").fill("half a message ");
  await page.locator("#chatInput").focus();
  await press(page);
  await page.keyboard.type("orchard");
  await expect(field(page)).toHaveValue("orchard");
  await expect(page.locator("#chatInput")).toHaveValue("half a message ");
  // The empty box is whole: the ground covers the page, and the field lies on top.
  expect(await page.evaluate(() => {
    const s = document.getElementById("wikiFindScrim")!, f = document.getElementById("wikiFindInput")!.getBoundingClientRect();
    return [getComputedStyle(s).position, document.elementFromPoint(f.left + 40, f.top + f.height / 2)?.id, f.width > 300];
  })).toEqual(["fixed", "wikiFindInput", true]);
  await page.keyboard.press("Enter");
  release();
  await expect(title(page)).toHaveText("Orchard count");
});

test("Escape before the code has come gives the focus and the text back, and the box does not come up afterwards", async ({ page }) => {
  await open(page, chat);
  await expect(page.locator("#chatInput")).toBeEnabled();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/find-box.js", async (r) => { await held; await r.continue(); });
  await page.locator("#chatInput").fill("half a message");
  await press(page);
  await page.keyboard.type("orc");
  await page.keyboard.press("Escape");
  await expect(page.locator("#chatInput")).toBeFocused();
  await expect(page.locator("#chatInput")).toHaveValue("half a message");
  release();
  await expect.poll(() => page.evaluate(() => !!window.__find?.code)).toBe(true);
  await expect(box(page)).toHaveCount(0);
  await press(page);
  await expect(field(page)).toHaveValue("");
});

/** A key of a composition: Safari says 229 and no `isComposing`. */
const composed = (page: Page, key: string) => page.evaluate((key) => {
  const n = document.getElementById("wikiFindInput")!;
  n.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true }));
  n.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode: 229, bubbles: true, cancelable: true } as KeyboardEventInit));
}, key);

test("before the code has come: one more letter takes an Enter back, and a composition's Enter and Escape are not the box's", async ({ page }) => {
  await open(page, "/traces");
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/find-box.js", async (r) => { await held; await r.continue(); });
  await press(page);
  await page.keyboard.type("orc");
  await page.keyboard.press("Enter");
  await page.keyboard.type("h");
  await composed(page, "Enter");
  await composed(page, "Escape");
  await expect(field(page)).toHaveValue("orch");
  release();
  await expect(names(page)).toHaveCount(1);
  // The box's own half of the same.
  await composed(page, "Enter");
  await composed(page, "Escape");
  await expect(names(page)).toHaveCount(1);
  expect(page.url()).toBe(`${BASE}/traces`);
});

test("code that does not come: the box says so, a key comes to muninn's own pages, and Enter tries again with what is typed", async ({ page }) => {
  await open(page, "/traces");
  await page.route("**/find-box.js", (r) => r.abort());
  await press(page);
  await expect(page.locator("#wikiFindList")).toContainText("did not come");
  const link = page.locator("#wikiFindList a");
  await expect(link.filter({ hasText: "Slides" })).toHaveAttribute("href", "/search/slides");
  // Tab goes round inside the box.
  await page.keyboard.press("Tab");
  await expect(link.first()).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(link.last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("orchard");
  await page.unroute("**/find-box.js");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Orchard count");
});

test("trying again without luck leaves the focus on the link it was on, and Escape closes the box", async ({ page }) => {
  await open(page, "/traces");
  let tries = 0, drop = () => {};
  await page.route("**/find-box.js", async (r) => { if (tries++) await new Promise<void>((go) => (drop = go)); await r.abort(); });
  await press(page);
  const link = page.locator("#wikiFindList a").first();
  await expect(link).toBeVisible();
  await page.keyboard.type("orchard");
  await page.keyboard.press("Enter");
  await expect.poll(() => tries).toBe(2);
  await page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  const failed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/find-box.js"));
  drop();
  await failed;
  await page.waitForTimeout(100);
  await expect(link).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
});

for (const how of ["a key", "a click"]) {
  test(`the Enter that tries again is off when one goes to a link with ${how} instead`, async ({ page }) => {
    await open(page, "/traces");
    let tries = 0, come = () => {}, slides = 0;
    await page.route("**/find-box.js", async (r) => { if (!tries++) return r.abort(); await new Promise<void>((go) => (come = go)); await r.continue().catch(() => {}); });
    // The page the link goes to is slow: the box's code comes first.
    await page.route("**/search/slides", async (r) => { slides++; await new Promise((go) => setTimeout(go, 1500)); await r.continue(); });
    await press(page);
    const link = page.locator("#wikiFindList a", { hasText: "Slides" });
    await expect(link).toBeVisible();
    await page.keyboard.type("orchard");
    await page.keyboard.press("Enter");
    await expect.poll(() => tries).toBe(2);
    if (how === "a key") { await link.focus(); await page.keyboard.press("Enter"); }
    // Safari gives a link no focus at a click.
    else await link.evaluate((n: HTMLElement) => { n.addEventListener("mousedown", (e) => e.preventDefault()); const r = n.getBoundingClientRect(); return [r.left + 5, r.top + 5]; }).then(([x, y]) => page.mouse.click(x!, y!));
    await expect.poll(() => slides).toBe(1);
    come();
    await expect(page).toHaveURL(`${BASE}/search/slides`);
    await page.waitForTimeout(300);
    expect(page.url()).toBe(`${BASE}/search/slides`);
  });
}

test("the Enter that tries again is off when Tab has moved on to a link", async ({ page }) => {
  await open(page, "/traces");
  let tries = 0, come = () => {};
  await page.route("**/find-box.js", async (r) => { if (!tries++) return r.abort(); await new Promise<void>((go) => (come = go)); await r.continue(); });
  await press(page);
  await expect(page.locator("#wikiFindList a").first()).toBeVisible();
  await page.keyboard.type("orchard");
  await page.keyboard.press("Enter");
  await expect.poll(() => tries).toBe(2);
  await page.keyboard.press("Tab");
  await expect(page.locator("#wikiFindList a").first()).toBeFocused();
  come();
  await expect(names(page)).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(page.url()).toBe(`${BASE}/traces`);
});

test("an Enter that waits is taken back by a letter, also when that letter goes again, and by Escape", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  const { letGo, asked } = await holdNames(page);
  await field(page).fill("orchard");
  await page.keyboard.press("Enter");
  await page.keyboard.type("s");
  await page.keyboard.press("Backspace");
  await expect.poll(() => asked.length).toBeGreaterThan(1);
  await expect.poll(() => asked.at(-1)).toBe("orchard");
  letGo();
  await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(1);
  expect(page.url()).toBe(`${BASE}/traces`);
  await field(page).fill("meadow");
  await page.keyboard.press("Enter");
  await expect.poll(() => asked.at(-1)).toBe("meadow");
  await page.keyboard.press("Escape");
  letGo();
  await expect(box(page)).toHaveCount(0);
  await press(page);
  await expect(field(page)).toHaveValue("");
  expect(page.url()).toBe(`${BASE}/traces`);
});

/** Holds back each answer about names until `letGo`. */
async function holdNames(page: Page) {
  const waiting: (() => void)[] = [], asked: string[] = [];
  await page.route(NAMES, async (r) => {
    asked.push(new URL(r.request().url()).searchParams.get("q")!);
    await new Promise<void>((go) => waiting.push(go));
    await r.continue().catch(() => {});
  });
  return { asked, letGo: () => waiting.splice(0).forEach((go) => go()) };
}

test("Enter before the answer opens the top row for what is typed; one more letter or Escape takes it back", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await field(page).fill("harbour");
  await expect(names(page)).toHaveCount(2);
  const { letGo, asked } = await holdNames(page);
  // The rows of the letters before are still there, and none is chosen.
  await field(page).fill("meadow");
  await expect(page.locator(".wiki-find-names.waiting .wiki-find-row")).toHaveCount(2);
  await expect(page.locator(".wiki-find-row.active")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("s");
  await expect.poll(() => asked.at(-1)).toBe("meadows");
  letGo();
  await expect(page.locator(".wiki-find-names")).toContainText("No ");
  expect(page.url()).toBe(`${BASE}/traces`);
  await field(page).fill("orchard");
  await page.keyboard.press("Enter");
  await expect.poll(() => asked.at(-1)).toBe("orchard");
  expect(page.context().pages()).toHaveLength(1);
  letGo();
  await expect(title(page)).toHaveText("Orchard count");
});

test("arrows pressed before the answer choose among the rows that come, never past the last name, and a letter takes them back", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  const { letGo, asked } = await holdNames(page);
  const chosen = () => names(page).evaluateAll((all) => all.map((n) => n.getAttribute("aria-selected") === "true"));
  const D = "ArrowDown", U = "ArrowUp";
  for (const [keys, at] of [[[D], 1], [[D, D, D, D], 1], [[U, D], 1], [[D, U], 0], [[U], 0]] as const) {
    await field(page).fill("");
    const before = asked.length;
    await field(page).fill("harbour");
    for (const k of keys) await page.keyboard.press(k);
    await expect.poll(() => asked.length).toBe(before + 1);
    letGo();
    await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(2);
    expect([keys, await chosen()]).toEqual([keys, [at === 0, at === 1]]);
  }
  await field(page).fill("harbou");
  await page.keyboard.press(D);
  await page.keyboard.type("r");
  await expect.poll(() => asked.at(-1)).toBe("harbour");
  letGo();
  await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(2);
  expect(await chosen()).toEqual([true, false]);
});

for (const [keys, at] of [["ArrowDown Enter", 1], ["Enter ArrowDown", 0], ["ArrowDown s Backspace Enter", 0]] as const) {
  for (const late of ["the answer", "the code"]) {
    test(`${keys} before ${late} has come opens row ${at + 1}`, async ({ page }) => {
      await open(page, "/traces");
      const second = (await (await page.request.get(`${BASE}/api/wiki/find-names?q=harbour&again=1`)).json()) as FindNamesResponse;
      const want = second.groups.flatMap((g) => g.rows)[at]!.page.title;
      let go = () => {};
      const held = new Promise<void>((r) => (go = r));
      await page.route(late === "the code" ? "**/find-box.js" : NAMES, async (r) => { await held; await r.continue().catch(() => {}); });
      await press(page);
      if (late === "the answer") await expect.poll(() => page.evaluate(() => !!window.__find?.code)).toBe(true);
      await page.keyboard.type("harbour");
      for (const k of keys.split(" ")) await page.keyboard.press(k);
      go();
      await expect(title(page)).toHaveText(want);
    });
  }
}

test("arrows count again when the code an Enter waited for did not come", async ({ page }) => {
  await open(page, "/traces");
  await page.route("**/find-box.js", (r) => r.abort());
  await press(page);
  await expect(page.locator("#wikiFindList a").first()).toBeVisible();
  await page.keyboard.type("harbour");
  const failed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/find-box.js"));
  await page.keyboard.press("Enter");
  await failed;
  await page.waitForTimeout(100);
  await page.unroute("**/find-box.js");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Harbour plan of the south");
});

test("«Read them again» before the answer: the choice is at the top or where the arrows are, not at a row for the letters before", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await field(page).fill("harbour south");
  await expect(names(page).first()).toContainText("Harbour plan of the south");
  const { letGo, asked } = await holdNames(page);
  const chosen = page.locator('.wiki-find-names:not(.waiting) .wiki-find-row[aria-selected="true"]');
  await field(page).fill("harbour");
  await expect.poll(() => asked.length).toBe(1);
  await page.locator("#wikiFindRead").click();
  await expect.poll(() => asked.length).toBe(2);
  letGo();
  await expect(chosen).toContainText("Harbour plan of the north");
  await field(page).fill("harbou");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
  await expect.poll(() => asked.length).toBe(3);
  await page.locator("#wikiFindRead").click();
  await expect.poll(() => asked.length).toBe(4);
  letGo();
  await expect(chosen).toContainText("Harbour plan of the south");
});

test("arrows before the answer go from muninn's own page on top to the first name", async ({ page }) => {
  await page.route(NAMES, async (r) => {
    const body = (await (await r.fetch()).json()) as FindNamesResponse;
    const other = (await (await page.request.get(`${BASE}/api/wiki/find-names?q=harbour&again=1`)).json()) as FindNamesResponse;
    await new Promise((go) => setTimeout(go, 400));
    await r.fulfill({ json: { ...body, groups: other.groups } }).catch(() => {});
  });
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  await field(page).fill("slides");
  await expect(rows(page).first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(rows(page).first()).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText(/^Harbour plan/);
});

test("a held Enter counts once: on the header's button, in the field and on «Read them again»", async ({ page }) => {
  await open(page, "/traces");
  let codes = 0, reads = 0;
  await page.route("**/find-box.js", (r) => { codes++; return r.abort(); });
  const hold = async () => { for (let i = 0; i < 5; i++) await page.keyboard.down("Enter"); await page.keyboard.up("Enter"); };
  await page.locator("#navFind").focus();
  await hold();
  await expect(page.locator("#wikiFindList")).toContainText("did not come");
  expect(codes).toBe(1);
  await page.keyboard.type("harbour");
  await hold();
  await expect.poll(() => codes).toBe(2);
  await page.waitForTimeout(100);
  expect(codes).toBe(2);
  await page.unroute("**/find-box.js");
  await page.keyboard.press("Escape");
  await press(page);
  await field(page).fill("harbour");
  await expect(names(page)).toHaveCount(2);
  page.on("request", (r) => { if (/read=1/.test(r.url())) reads++; });
  await page.locator("#wikiFindRead").focus();
  await hold();
  await page.waitForTimeout(200);
  expect([reads, page.url()]).toEqual([1, `${BASE}/traces`]);
});

test("a click on an empty spot in the box leaves an Enter that waits for the code", async ({ page }) => {
  await open(page, "/traces");
  let come = () => {};
  const held = new Promise<void>((r) => (come = r));
  await page.route("**/find-box.js", async (r) => { await held; await r.continue(); });
  await press(page);
  await page.keyboard.type("orchard");
  await page.keyboard.press("Enter");
  const foot = (await box(page).boundingBox())!;
  await page.mouse.click(foot.x + 6, foot.y + foot.height - 6);
  await expect(field(page)).not.toBeFocused();
  come();
  await expect(title(page)).toHaveText("Orchard count");
});

for (const [where, width] of [["/traces", 1280], ["/traces", 390], ["/wiki?wiki=box-south", 1280]] as const) {
  test(`with the header's menu open the key closes it and opens the box, and Escape gives the menu's button the focus: ${where} at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, where);
    const menu = page.locator(width > 900 ? "details.nav-more" : "details.nav-menu"), button = menu.locator("> summary");
    for (const inside of [false, true]) {
      await button.click();
      await expect(menu).toHaveAttribute("open", "");
      if (inside) await menu.locator(".nav-item").first().focus();
      await press(page);
      await expect(field(page)).toBeFocused();
      await expect(menu).not.toHaveAttribute("open", "");
      await page.keyboard.press("Escape");
      await expect(box(page)).toHaveCount(0);
      await expect(button).toBeFocused();
    }
  });
}

test("no answer: the box says so, an Enter is dropped, and muninn's own pages are still found", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await page.route("**/api/wiki/find-*", (r) => r.abort());
  await field(page).fill("orchard");
  await page.keyboard.press("Enter");
  await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer");
  expect(page.url()).toBe(`${BASE}/traces`);
  await field(page).fill("slid");
  await expect(rows(page)).toHaveText([/Slides/, /Search the texts for «slid»/]);
  await page.unroute("**/api/wiki/find-*");
  await field(page).fill("orchard");
  await expect(names(page)).toHaveCount(1);
});

test("one of muninn's own pages opens at once, also by its Norwegian name, and is logged with the page the box was on", async ({ page }) => {
  await open(page, "/chat", "box-south");
  const { asked } = await holdNames(page);
  await press(page);
  // Before the code has come, what is typed is asked for as the box is handed over.
  await expect.poll(() => page.evaluate(() => !!window.__find?.code)).toBe(true);
  await field(page).fill("lysb");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${BASE}/search/slides`);
  expect(asked.filter(Boolean)).toEqual([]);
  await page.unroute(NAMES);
  // One letter is enough for a log line when something was opened. «Wiki» goes to the wiki opened last.
  await press(page);
  await field(page).fill("w");
  await expect(rows(page).first()).toContainText("Wiki");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/wiki\?wiki=box-south/);
  await expect.poll(async () => (await logged()).slice(-2).map((l) => [l.page, l.wiki, l.q, l.opened])).toEqual([
    ["/chat", "box-south", "lysb", { section: "page", href: "/search/slides", rank: 0 }],
    ["/search/slides", "box-south", "w", { section: "page", href: "/wiki", rank: 0 }],
  ]);
});

test("the wiki opened last comes first, each row says its wiki, and the right one of two at one path opens", async ({ page }) => {
  for (const [last, other] of [["box-south", "box-north"], ["box-north", "box-south"]] as const) {
    await open(page, "/graph");
    await page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [LAST_WIKI_KEY, last]);
    await press(page);
    await field(page).fill("harbour");
    await expect(names(page).locator(".wiki-find-wiki")).toHaveText([last, other]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(title(page)).toHaveText(`Harbour plan of the ${other.slice(4)}`);
    const line = (await logged()).at(-1)!;
    expect([line.page, line.wiki, line.opened]).toEqual(["/graph", last, { section: "local", wiki: other, relPath: "plans/harbour.mdx", rank: 1 }]);
  }
});

test("a page written from outside is not in the lists until the wikis are read again, and then comes without another letter", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindLists")).toHaveText(/^Lists from \d\d:\d\d$/);
  await writeFile(path.join(roots["box-south"]!, "plans/quarry.mdx"), md("Quarry survey"), "utf8");
  await field(page).fill("quarry");
  await expect(page.locator(".wiki-find-names")).toContainText("No ");
  await page.locator("#wikiFindRead").click();
  await expect(page.locator("#wikiFindLists")).toContainText("reading them again");
  await expect(names(page)).toHaveText([/Quarry survey/], { timeout: 10_000 });
  await expect(page.locator("#wikiFindLists")).not.toContainText("reading");
});

test("while the server reads the wikis the box asks again by itself, keeps the chosen row, and stops after five", async ({ page }) => {
  await page.clock.install();
  await open(page, "/traces");
  const asked: string[] = [];
  let first = true;
  await page.route(NAMES, async (r) => {
    const u = new URL(r.request().url());
    if (u.searchParams.get("q")) asked.push(u.searchParams.has("again") ? "again" : "typed");
    const res = await r.fetch(), body = (await res.json()) as FindNamesResponse;
    body.lists = { ...body.lists, reading: true };
    // One row less at first: the one that comes later stands above the chosen one.
    if (first && u.searchParams.get("q")) body.groups = body.groups.slice(1);
    await r.fulfill({ json: body });
  });
  await press(page);
  await page.clock.runFor(500);
  await field(page).fill("harbour");
  await page.clock.runFor(200);
  await expect(names(page)).toHaveCount(1);
  const chosen = await page.locator(".wiki-find-row.active .wiki-find-wiki").textContent();
  first = false;
  await page.clock.runFor(FIND_AGAIN_FIRST_MS + 100);
  await expect(names(page)).toHaveCount(2);
  await expect(page.locator(".wiki-find-row.active .wiki-find-wiki")).toHaveText(chosen!);
  for (let i = 0; i < 8; i++) {
    const n = asked.length;
    await page.clock.runFor(FIND_AGAIN_MS + 100);
    await page.waitForTimeout(80);
    if (asked.length === n && i > 5) break;
  }
  expect(asked).toEqual(["typed", ...Array(FIND_AGAIN_MAX).fill("again")]);
});

const inBox = (page: Page) => page.evaluate(() => { const n = document.activeElement!; return n.closest("#wikiFind") ? n.getAttribute("data-find-chip") ?? n.getAttribute("data-find-tab") ?? n.getAttribute("data-relpath") ?? n.id : n.tagName; });

test("rows that come by themselves, and another chosen row, leave the focus on the panel's filter, and in the field when that is gone", async ({ page }) => {
  await page.clock.install();
  await open(page, "/traces");
  let series: string | undefined = "b";
  await page.route(NAMES, async (r) => {
    const body = (await (await r.fetch()).json()) as FindNamesResponse;
    for (const row of body.groups.flatMap((g) => g.rows)) row.page.series = series ? { label: series, token: `series:${series}` } : undefined;
    await r.fulfill({ json: { ...body, lists: { ...body.lists, reading: true } } });
  });
  const again = async (ms: number) => { const answer = page.waitForResponse(/again=1/); await page.clock.runFor(ms); await answer; };
  await press(page);
  await field(page).fill("harbour");
  await page.clock.runFor(200);
  await page.locator('[data-find-chip="series:b"]').focus();
  await again(FIND_AGAIN_FIRST_MS + 100);
  expect(await inBox(page)).toBe("series:b");
  const heading = page.locator("#wikiFindSide .wiki-find-side-top"), was = await heading.textContent();
  await names(page).nth(0).hover();
  await names(page).nth(1).hover();
  await expect(heading).not.toHaveText(was!);
  expect(await inBox(page)).toBe("series:b");
  series = undefined;
  await again(FIND_AGAIN_MS + 100);
  await expect(page.locator("[data-find-chip]")).toHaveCount(0);
  expect(await inBox(page)).toBe("wikiFindInput");
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
});

const tab = (page: Page) => page.locator('[data-find-tab][aria-pressed="true"]');
const side = (page: Page) => page.locator("#wikiFindSide");

test("Tab goes through the tabs, each with its own pages, then to the buttons, and back to the field at the first; Shift+Tab goes the other way", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  await field(page).fill("meadow");
  await expect(names(page)).toHaveCount(2);
  const at = async () => [await tab(page).textContent(), await inBox(page)];
  const seen: unknown[] = [];
  for (const count of [1, 1, 0, 0]) {
    await page.keyboard.press("Tab");
    await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(count);
    seen.push(await at(), await names(page).locator(".wiki-find-title").allTextContents());
  }
  expect(seen).toEqual([["Wiki pages", "wikiFindInput"], ["Meadow gate"], ["Plans", "wikiFindInput"], ["Meadow notes"], ["Slides", "wikiFindInput"], [], ["Muninn", "wikiFindInput"], []]);
  await page.keyboard.press("Tab");
  expect(await at()).toEqual(["Muninn", "wikiFindRead"]);
  await page.keyboard.press("Tab");
  expect(await at()).toEqual(["All", "wikiFindInput"]);
  await expect(names(page)).toHaveCount(2);
  await page.keyboard.press("Shift+Tab");
  expect(await at()).toEqual(["All", "wikiFindRead"]);
  // A letter goes to the field from there.
  await page.keyboard.type("x");
  await expect(field(page)).toHaveValue("meadowx");
  await page.keyboard.press("Backspace");
  await page.locator('[data-find-tab="own"]').click();
  expect(await at()).toEqual(["Muninn", "wikiFindInput"]);
  await field(page).fill("");
  await expect(rows(page).first()).toContainText("Dashboard");
  expect(await rows(page).count()).toBeGreaterThan(10);
  await page.keyboard.press("Shift+Tab");
  expect(await at()).toEqual(["Slides", "wikiFindInput"]);
});

test("the names are there again after a look among muninn's own pages, and the box still asks again while the wikis are read", async ({ page }) => {
  await page.clock.install();
  await open(page, "/traces");
  await page.route(NAMES, async (r) => {
    const body = (await (await r.fetch()).json()) as FindNamesResponse;
    await r.fulfill({ json: { ...body, lists: { ...body.lists, reading: true } } });
  });
  await press(page);
  await field(page).fill("meadow");
  await page.clock.runFor(200);
  await expect(names(page)).toHaveCount(2);
  for (const [t, count] of [["all", 2], ["plans", 1]] as const) {
    for (const to of [t, "own", t]) await page.locator(`[data-find-tab="${to}"]`).click();
    await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row"), t).toHaveCount(count);
    const again = page.waitForRequest(/again=1/, { timeout: 5000 });
    await page.clock.runFor(FIND_AGAIN_FIRST_MS + 100);
    await again;
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("back from muninn's own pages: names that failed are asked for again, and lists read again there do not empty the tab one left", async ({ page }) => {
  let fail = false, hold: Promise<void> | null = null, go = () => {};
  await open(page, "/traces");
  await page.route(NAMES, async (r) => { await hold; return fail ? r.fulfill({ status: 500, body: "" }) : r.continue(); });
  const to = (t: string) => page.locator(`[data-find-tab="${t}"]`).click();
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  fail = true;
  await field(page).fill("meadow");
  await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer.");
  fail = false;
  await to("own");
  await to("all");
  await expect(names(page)).toHaveCount(2);
  await to("own");
  const read = page.waitForResponse(/read=1/);
  await page.locator("#wikiFindRead").click();
  await read;
  hold = new Promise((f) => (go = f));
  await to("all");
  // The rows are those of the same word still, at once.
  await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(2);
  go();
});

/** What the box asks the server for its names and lists, in order, with the lists as `lists` says and an answer that `held` or `fail` stops. */
async function watchNames(page: Page) {
  const w = { asked: [] as string[], open: 0, lists: {} as Partial<FindNamesResponse["lists"]>, fail: false, held: null as Promise<void> | null };
  await page.route(NAMES, async (r) => {
    const q = new URL(r.request().url()).searchParams, { lists, fail, held } = w;
    w.asked.push([q.get("tab") ?? "all", q.get("q"), q.has("read") ? "read" : q.has("again") ? "again" : ""].join("|"));
    w.open++;
    await held;
    if (fail) await r.fulfill({ status: 500, body: "" }).catch(() => {});
    else {
      const body = (await (await r.fetch()).json()) as FindNamesResponse;
      await r.fulfill({ json: { ...body, lists: { ...body.lists, ...lists } } }).catch(() => {});
    }
    w.open--;
  });
  return w;
}
/** Lets the clock run until the box has asked as many times as it does by itself. An answer on its way is waited for. */
async function rounds(page: Page, w: { open: number }) {
  for (let i = 0; i < FIND_AGAIN_MAX + 2; i++) {
    await page.clock.runFor(FIND_AGAIN_FIRST_MS + 100);
    await page.waitForTimeout(30);
    await expect.poll(() => w.open).toBe(0);
    await page.waitForTimeout(30);
  }
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));
const toTab = (page: Page, t: string) => page.locator(`[data-find-tab="${t}"]`).click();

test("lists read again among muninn's own pages: the names one left stay, are asked for anew when the lists became newer, and stay when the read fails", async ({ page }) => {
  const w = await watchNames(page);
  await open(page, "/traces");
  await press(page);
  await field(page).fill("meadow");
  await expect(names(page)).toHaveCount(2);
  const read = async () => { await toTab(page, "own"); w.asked.length = 0; await page.locator("#wikiFindRead").click(); await expect.poll(() => w.asked).toEqual(["own|meadow|read"]); };
  w.fail = true;
  await read();
  await expect(page.locator("#wikiFindLists")).toContainText("Muninn does not answer.");
  await toTab(page, "all");
  await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(2);
  await page.waitForTimeout(200);
  expect(w.asked).toEqual(["own|meadow|read"]);
  Object.assign(w, { fail: false, lists: { at: Date.now() + 60_000 } });
  await read();
  await expect(page.locator("#wikiFindLists")).not.toContainText("Muninn does not answer.");
  await toTab(page, "all");
  await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(2);
  await expect.poll(() => w.asked).toEqual(["own|meadow|read", "all|meadow|again"]);
});

test("the same question again without an answer leaves the rows and what the foot says", async ({ page }) => {
  await page.clock.install();
  const w = await watchNames(page);
  w.lists = { reading: true };
  await open(page, "/traces");
  await press(page);
  await field(page).fill("meadow");
  await expect(names(page)).toHaveCount(2);
  w.fail = true;
  w.asked.length = 0;
  await page.locator("#wikiFindRead").click();
  for (const count of [1, 2]) {
    await expect.poll(() => w.asked.length).toBe(count);
    await page.waitForTimeout(100);
    await expect(page.locator("#wikiFindLists")).toContainText("Muninn does not answer.");
    await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(2);
    if (count === 1) await page.clock.runFor(FIND_AGAIN_MS + 100);
  }
});

test("Enter on the search of the texts, alone in the list: not while a wiki is read, but when the box has stopped asking, and after an arrow when muninn does not answer", async ({ page }) => {
  await page.clock.install();
  const w = await watchNames(page);
  const texts = `${BASE}/search?q=zqzq`;
  await page.route("**/search?q=*", (r) => r.fulfill({ contentType: "text/html", body: "the texts" }));
  const start = async () => { await open(page, "/traces"); await press(page); await expect(page.locator("#wikiFindRead")).toBeVisible(); };
  w.lists = { loading: ["box-north"] };
  await start();
  await field(page).fill("zqzq");
  await page.clock.runFor(400);
  await expect(page.locator(".wiki-find-names")).toContainText("No ");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  expect(page.url()).toBe(`${BASE}/traces`);
  const stays = async () => { await page.keyboard.press("Enter"); await page.waitForTimeout(150); expect(page.url()).toBe(`${BASE}/traces`); };
  // A «Read them again» that a letter stopped is about to be asked about, and then it is.
  // Not in All, where the slides are waited for too.
  await toTab(page, "pages");
  await expect(page.locator(".wiki-find-names:not(.waiting)")).toContainText("No ");
  await page.locator("#wikiFindRead").click();
  await field(page).focus();
  // The clock stands still, or the letter's own delay may be over before Enter.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  await page.keyboard.press("x");
  await page.keyboard.press("Backspace");
  await stays();
  await page.clock.resume();
  let go = () => {};
  w.held = new Promise((f) => (go = f));
  const before = w.asked.length;
  await page.clock.runFor(200);
  await expect.poll(() => w.asked.length).toBe(before + 1);
  await stays();
  w.held = null;
  go();
  await rounds(page, w);
  await expect(page.locator("#wikiFind")).not.toContainText("Looking on the slides");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(texts);
  w.lists = {};
  await start();
  w.fail = true;
  await field(page).fill("zqzq");
  await page.clock.runFor(400);
  await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer.");
  // An arrow pressed for other words says nothing about these.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("q");
  await page.clock.runFor(400);
  await expect(page.locator(".wiki-find-names:not(.waiting)")).toContainText("Muninn does not answer.");
  await page.waitForTimeout(100);
  const failed = w.asked.length;
  await page.keyboard.press("Enter");
  await expect.poll(() => w.asked.length).toBe(failed + 1);
  await page.waitForTimeout(150);
  expect(page.url()).toBe(`${BASE}/traces`);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(texts);
});

test("an empty box asks once about the page opened last", async ({ page }) => {
  let asked = 0;
  await page.route("**/api/wiki/find-card?*", (r) => { asked++; return r.continue(); });
  await page.route(NAMES, async (r) => { await new Promise((f) => setTimeout(f, 300)); await r.continue().catch(() => {}); });
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify([{ page: { title: "Kept name", type: "note", relPath: "notes/meadow-gate.md", wiki: "box-north" } }])]);
  await open(page, "/traces");
  await press(page);
  await expect(side(page).locator("h3")).not.toHaveText("Kept name");
  await page.waitForTimeout(600);
  expect(asked).toBe(1);
});

test("rows of other words say so in the log: words typed among muninn's own pages are not theirs", async ({ page }) => {
  const w = await watchNames(page);
  let log: { q: string; shown: string } | null = null;
  await page.route("**/api/wiki/find-log", (r) => { log = r.request().postDataJSON(); return r.fulfill({ json: {} }); });
  await open(page, "/traces");
  await press(page);
  await field(page).fill("meadow");
  await expect(names(page)).toHaveCount(2);
  await toTab(page, "own");
  await field(page).fill("harbour");
  await page.locator("#wikiFindRead").click();
  await expect.poll(() => w.asked.at(-1)).toBe("own|harbour|read");
  let go = () => {};
  w.held = new Promise((f) => (go = f));
  await toTab(page, "all");
  await page.locator(".wiki-find-names.waiting .wiki-find-row").first().click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(() => log && [log.q, log.shown]).toEqual(["harbour", "meadow"]);
  go();
});

test("a «Read them again» that a letter or a tab stops is asked about; no lists yet is one question for a run of letters; after a failure an empty box asks nothing", async ({ page }) => {
  await page.clock.install();
  const w = await watchNames(page);
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  for (const stop of [async () => { await page.keyboard.press("x"); await page.keyboard.press("Backspace"); }, () => toTab(page, "plans"), () => toTab(page, "own"), () => page.keyboard.press("x")]) {
    w.asked.length = 0;
    w.held = new Promise(() => {});
    await page.locator("#wikiFindRead").click();
    await expect.poll(() => w.asked.length).toBe(1);
    w.held = null;
    await field(page).focus();
    await stop();
    await expect.poll(() => w.asked.at(-1), String(stop)).toMatch(/again$/);
    await page.clock.runFor(1000);
  }
  // Failed for a word: an empty box and muninn's own pages have nothing to ask it again for.
  await toTab(page, "all");
  w.fail = true;
  await field(page).fill("meadow");
  await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer.");
  w.asked.length = 0;
  await toTab(page, "own");
  await field(page).fill("");
  await toTab(page, "all");
  await page.clock.runFor(1000);
  expect(w.asked).toEqual([]);
  // A new box with no lists.
  await page.keyboard.press("Escape");
  await press(page);
  await toTab(page, "own");
  await expect.poll(() => w.asked.at(-1)).toBe("own||again");
  w.asked.length = 0;
  await page.keyboard.type("dashboard");
  await page.clock.runFor(1000);
  await expect.poll(() => w.asked.at(-1)).toBe("own|dashboard|again");
  expect(w.asked.length).toBeLessThan(4);
});

test("after its rounds of asking while the lists are read, a tab starts them over", async ({ page }) => {
  await page.clock.install();
  const w = await watchNames(page);
  w.lists = { reading: true };
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindLists")).toContainText("reading them again");
  await rounds(page, w);
  const before = w.asked.length;
  await rounds(page, w);
  expect(w.asked.length).toBe(before);
  await toTab(page, "own");
  await rounds(page, w);
  expect(w.asked.length).toBeGreaterThan(before);
  // Also when the way back asks for names that the lists have become newer than.
  await toTab(page, "all");
  await field(page).fill("meadow");
  await expect(names(page)).toHaveCount(2);
  await toTab(page, "own");
  w.lists = { reading: true, at: Date.now() + 60_000 };
  await rounds(page, w);
  w.asked.length = 0;
  await toTab(page, "all");
  await rounds(page, w);
  expect(w.asked.length).toBeGreaterThan(2);
});

test("names that failed are asked for again and leave the row chosen meanwhile", async ({ page }) => {
  const w = await watchNames(page);
  w.fail = true;
  await open(page, "/traces");
  await press(page);
  await field(page).fill("p");
  await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer.");
  const chosen = page.locator('#wikiFind [aria-selected="true"]');
  await expect(chosen).toHaveAttribute("href", "/plans");
  let go = () => {};
  Object.assign(w, { fail: false, held: new Promise<void>((f) => (go = f)) });
  const asked = w.asked.length;
  await page.keyboard.press("x");
  await page.keyboard.press("Backspace");
  await expect.poll(() => w.asked.length).toBe(asked + 1);
  await page.keyboard.press("ArrowDown");
  await expect(chosen).toHaveAttribute("href", "/search?q=p");
  go();
  await expect(page.locator(".wiki-find-names")).not.toContainText("Muninn does not answer.");
  await expect(chosen).toHaveAttribute("href", "/search?q=p");
});

test("a «Read them again» that got no answer says so, and one that fails while names are waited for ends the wait", async ({ page }) => {
  await page.clock.install();
  const w = await watchNames(page);
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  const again = async () => { await field(page).focus(); await page.keyboard.press("x"); await page.keyboard.press("Backspace"); await page.clock.runFor(200); };
  w.fail = true;
  await field(page).fill("meadow");
  await page.clock.runFor(200);
  await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer.");
  w.fail = false;
  await again();
  await expect(names(page)).toHaveCount(2);
  // The read is stopped by the letter, and what is asked after it fails.
  w.held = new Promise(() => {});
  await page.locator("#wikiFindRead").click();
  await expect.poll(() => w.asked.at(-1)).toBe("all|meadow|read");
  Object.assign(w, { held: null, fail: true });
  await again();
  await expect.poll(() => w.asked.at(-1)).toBe("all|meadow|again");
  await expect(page.locator("#wikiFindLists")).toContainText("Muninn does not answer.");
  await expect(names(page)).toHaveCount(2);
  // The names of new words are waited for when the read fails.
  Object.assign(w, { held: new Promise(() => {}), fail: false });
  await field(page).fill("harbour");
  await page.clock.runFor(200);
  await expect.poll(() => w.asked.at(-1)).toBe("all|harbour|");
  Object.assign(w, { held: null, fail: true });
  await page.locator("#wikiFindRead").click();
  await expect(page.locator(".wiki-find-names:not(.waiting)")).toContainText("Muninn does not answer.");
});

test("in the reader another wiki's page has no button for its series, which would look in the open wiki", async ({ page }) => {
  const lamp = { title: "Lamp", type: "plan", relPath: "plans/lamp.mdx", wiki: "box-north", series: { label: "Lamps", token: "series:lamps" } };
  const kept = [{ page: lamp }];
  await page.route("**/api/wiki/find-card?*", (r) => r.fulfill({ json: { page: lamp } }));
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify(kept)]);
  await open(page, "/wiki?wiki=box-south");
  await expect(page.locator("#wikiList")).toContainText("Orchard count");
  await press(page);
  await expect(side(page).locator("li")).toHaveText(["series Lamps"]);
  await expect(page.locator("[data-find-chip]")).toHaveCount(0);
});

test("a very long wiki name leaves room for the title, and nothing runs out of the list", async ({ page }) => {
  await page.route(NAMES, async (r) => {
    const body = (await (await r.fetch()).json()) as FindNamesResponse;
    for (const row of body.groups.flatMap((g) => g.rows)) Object.assign(row.page, { wiki: "a-wiki-with-a-very-long-name-that-someone-gave-it-one-day-in-spring", status: "in-flight" });
    await r.fulfill({ json: body });
  });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "/traces");
    await press(page);
    await field(page).fill("harbour");
    await expect(names(page)).toHaveCount(2);
    const { title, over } = await names(page).first().evaluate((r) => ({ title: r.querySelector(".wiki-find-title")!.getBoundingClientRect().width, over: r.scrollWidth - r.clientWidth }));
    expect([width, title > 150, over]).toEqual([width, true, 0]);
  }
});

test("letters typed and deleted again, or typed among muninn's own pages, before the first answer: how old the lists are still comes, and the box still asks again", async ({ page }) => {
  await page.clock.install();
  let held = true;
  await page.route(NAMES, async (r) => {
    if (held) return;
    const body = (await (await r.fetch()).json()) as FindNamesResponse;
    await r.fulfill({ json: { ...body, lists: { ...body.lists, reading: true } } });
  });
  for (const t of ["all", "own"]) {
    held = true;
    await open(page, "/traces");
    await press(page);
    await expect(rows(page).first()).toBeVisible();
    await page.locator(`[data-find-tab="${t}"]`).click();
    held = false;
    await page.keyboard.press("m");
    if (t === "all") await page.keyboard.press("Backspace");
    await expect(page.locator("#wikiFindRead"), t).toBeVisible();
    // The lists are being read now: a letter more and it still looks for the new ones.
    await page.keyboard.press("x");
    await page.keyboard.press("Backspace");
    const again = page.waitForRequest(/again=1/, { timeout: 5000 });
    await page.clock.runFor(FIND_AGAIN_FIRST_MS + 100);
    await again;
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("what the server says of a page opened last takes the place of what was kept, also when its wiki was not read at first", async ({ page }) => {
  let asked = 0;
  await page.route("**/api/wiki/find-card?*", (r) => (asked++ ? r.continue() : r.fulfill({ status: 404, json: { error: "not read" } })));
  const kept = [{ page: { title: "Old count", displayTitle: "KEY-1 · Old count", about: "What it was about.", type: "plan", relPath: "plans/orchard.mdx", wiki: "box-south" } }];
  await page.addInitScript(([k, v]) => localStorage.getItem(k!) ?? localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify(kept)]);
  await open(page, "/traces");
  await press(page);
  await expect.poll(() => asked).toBe(1);
  await expect(side(page).locator("h3")).toHaveText("KEY-1 · Old count");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(side(page).locator("h3")).toHaveText("Orchard count");
  await expect(side(page)).not.toContainText("What it was about.");
  await page.keyboard.press("Enter");
  await page.waitForURL(/orchard/);
  const now = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!)[0].page, FIND_LAST_KEY);
  expect([now.title, now.displayTitle, now.about]).toEqual(["Orchard count", undefined, "x"]);
});

test("one of muninn's own pages opened last has the name and the words it has now", async ({ page }) => {
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify([{ own: { href: "/traces", label: "Its old name" } }, { own: { href: "/gone", label: "Gone" } }])]);
  await open(page, "/logs");
  await press(page);
  await expect(rows(page).first().locator(".wiki-find-title")).toHaveText("Traces");
  await expect(side(page).locator("h3")).toHaveText("Traces");
  await expect(side(page).locator("p")).toContainText("step by step");
  await expect(box(page)).not.toContainText("Gone");
});

test("outside the reader a page found by name is not asked about: its row came with all there is", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/wiki/find-card")) asked.push(r.url()); });
  await page.route(NAMES, async (r) => {
    const body = (await (await r.fetch()).json()) as FindNamesResponse;
    for (const row of body.groups.flatMap((g) => g.rows)) delete row.page.about;
    await r.fulfill({ json: body });
  });
  await open(page, "/traces");
  await press(page);
  await field(page).fill("orchard");
  await expect(side(page).locator("h3")).toHaveText("Orchard count");
  await page.waitForTimeout(FIND_ABOUT_DEBOUNCE_MS * 4);
  expect(asked).toEqual([]);
});

test("the panel's page is asked about again when the lists became newer, and when the choice left while it was on its way; one question at a time", async ({ page }) => {
  await page.clock.install();
  const w = await watchNames(page);
  let title = "First name", asked = 0, held: Promise<void> | null = null, known = true;
  await page.route("**/api/wiki/find-card?*", async (r) => {
    asked++;
    const now = title, ok = known;
    await held;
    await r.fulfill(ok ? { json: { page: { title: now, type: "plan", relPath: "plans/orchard.mdx", wiki: "box-south" } } } : { status: 404, json: {} }).catch(() => {});
  });
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify([{ page: { title: "Kept name", type: "plan", relPath: "plans/orchard.mdx", wiki: "box-south" } }])]);
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  await page.clock.runFor(200);
  await expect(side(page).locator("h3")).toHaveText("First name");
  // Newer lists: the name known so far stands until the new one has come.
  title = "Second name";
  let go = () => {};
  held = new Promise((f) => (go = f));
  w.lists = { at: Date.now() + 60_000 };
  let before = asked;
  await page.locator("#wikiFindRead").click();
  await expect.poll(() => w.asked.at(-1)).toBe("all||read");
  await page.clock.runFor(200);
  await expect.poll(() => asked).toBe(before + 1);
  await expect(side(page).locator("h3")).toHaveText("First name");
  // Drawn again meanwhile: still the one question.
  await page.locator("#wikiFindRead").click();
  await page.waitForTimeout(150);
  await page.clock.runFor(200);
  expect(asked).toBe(before + 1);
  go();
  await expect(side(page).locator("h3")).toHaveText("Second name");
  // The choice leaves while the server is asked, and comes back: asked anew. A page it does not know is no loop.
  Object.assign(w, { lists: { at: Date.now() + 120_000 } });
  held = new Promise(() => {});
  known = false;
  before = asked;
  await page.locator("#wikiFindRead").click();
  await expect.poll(async () => (await page.clock.runFor(100), asked)).toBe(before + 1);
  await field(page).focus();
  await page.keyboard.press("ArrowDown");
  held = null;
  await page.keyboard.press("ArrowUp");
  await page.clock.runFor(200);
  await expect.poll(() => asked).toBe(before + 2);
  await page.waitForTimeout(100);
  await page.clock.runFor(2500);
  expect(asked).toBe(before + 2);
  await expect(side(page).locator("h3")).toHaveText("Second name");
});

test("a page opened last says how it stands now, not how it stood then", async ({ page }) => {
  await page.route("**/api/wiki/find-card?*", async (r) => {
    const body = (await (await r.fetch()).json()) as { page: Record<string, unknown> };
    await r.fulfill({ json: { page: { ...body.page, status: "shipped" } } });
  });
  const kept = [{ page: { title: "Orchard count", type: "plan", relPath: "plans/orchard.mdx", wiki: "box-south", status: "in-flight", waits: 2 } }];
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify(kept)]);
  await open(page, "/traces");
  await press(page);
  await expect(rows(page).first()).toContainText("Orchard count");
  await expect(side(page).locator(".wiki-find-side-top")).toContainText("shipped");
  await expect(box(page)).not.toContainText(/in.flight/i);
});

test("Tab in an empty box before the first answer still brings how old the lists are", async ({ page }) => {
  await open(page, "/traces");
  let held = true;
  await page.route(NAMES, async (r) => { if (held) await new Promise((f) => setTimeout(f, 600)); held = false; await r.continue().catch(() => {}); });
  await press(page);
  await expect(page.locator(".wiki-find-go-row").first()).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(tab(page)).toHaveText("Wiki pages");
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  await expect(page.locator("#wikiFindLists")).toHaveText(/^Lists from/);
});

test("an arrow pressed before an empty answer has chosen nothing: the first page found everywhere is on top, not the search of the texts", async ({ page }) => {
  await open(page, "/traces");
  await page.route("**/api/wiki/find-everywhere?*", async (r) => {
    await new Promise((f) => setTimeout(f, 500));
    const body = (await (await r.fetch()).json()) as { results: unknown[] };
    const found = { wiki: "box-north", relPath: "notes/meadow-gate.md", title: "Meadow gate", type: "note", score: 1, head: true, legs: { text: { rank: 1 } } };
    await r.fulfill({ json: { ...body, results: [found] } });
  });
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  const { letGo, asked } = await holdNames(page);
  await field(page).fill("zqzq");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => asked.at(-1)).toBe("zqzq");
  letGo();
  await expect(page.locator(".wiki-find-names")).toContainText("No ");
  await expect(page.locator(".wiki-find-every-row")).toHaveCount(1);
  await expect(page.locator(".wiki-find-row.active")).toContainText("Meadow gate");
  // The reader ranks its own list, so there the arrow finds the shortcut alone in the list: that is no choice either, at once or once it is drawn.
  for (const drawn of [false, true]) {
    await open(page, "/wiki?wiki=box-north&relPath=index.md");
    await expect(page.locator("#wikiList .wiki-list-item").first()).toBeVisible();
    await press(page);
    await field(page).fill("zqzq");
    if (drawn) await expect(page.locator(".wiki-find-go-row")).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.locator(".wiki-find-every-row")).toHaveCount(1);
    await expect(page.locator(".wiki-find-row.active"), String(drawn)).toContainText("Meadow gate");
  }
});

test("arrows in an empty box before its code has come walk the rows that come, and stop at the last", async ({ page }) => {
  let held = Promise.resolve(), go = () => {};
  await page.route("**/find-box.js*", async (r) => { await held; await r.continue(); });
  for (const [times, want] of [[1, "1"], [40, "last"]] as const) {
    held = new Promise((f) => (go = f));
    await open(page, "/traces", "box-south");
    await press(page);
    await expect(field(page)).toBeFocused();
    for (let i = 0; i < times; i++) await page.keyboard.press("ArrowDown");
    go();
    // Also when the server has told how old the lists are, which draws the rows again.
    await expect(page.locator("#wikiFindRead")).toBeVisible();
    await expect(page.locator(".wiki-find-row.active")).toHaveAttribute("data-find-row", want === "last" ? String((await rows(page).count()) - 1) : want);
  }
});

test("a page the choice has left again is not asked about", async ({ page }) => {
  const asked: (string | null)[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname === "/api/wiki/find-card") asked.push(u.searchParams.get("relPath")); });
  await page.clock.install({ time: new Date("2026-01-02T08:00:00") });
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify([{ page: { title: "Orchard count", type: "plan", relPath: "plans/orchard.mdx", wiki: "box-south" } }])]);
  await open(page, "/traces");
  // Stands still, or a slow machine would let the choice rest on the first row.
  await page.clock.pauseAt(new Date("2026-01-02T09:00:00"));
  await press(page);
  await expect(rows(page).first()).toContainText("Orchard count");
  await page.keyboard.press("ArrowDown");
  await page.clock.runFor(1000);
  await page.waitForTimeout(100);
  expect(asked).toEqual([]);
  await page.keyboard.press("ArrowUp");
  await page.clock.runFor(1000);
  await expect.poll(() => asked).toEqual(["plans/orchard.mdx"]);
});

test("the panel tells about the chosen row, by the arrows and by the mouse, and a mouse that lies still chooses nothing", async ({ page }) => {
  await open(page, "/traces", "box-south");
  await page.mouse.move(500, 260);
  await press(page);
  await field(page).fill("harbour");
  await expect(names(page)).toHaveCount(2);
  await expect(side(page).locator("h3")).toHaveText("Harbour plan of the south");
  await expect(side(page)).toContainText("box-south");
  await expect(side(page).locator("p")).toHaveText("x");
  await page.keyboard.press("ArrowDown");
  await expect(side(page).locator("h3")).toHaveText("Harbour plan of the north");
  // Rows drawn again under a mouse that lies still are not chosen by it.
  const at = (await names(page).nth(0).boundingBox())!;
  await names(page).nth(0).dispatchEvent("mousemove", { clientX: 500, clientY: 260 });
  await names(page).nth(0).dispatchEvent("mousemove", { clientX: 500, clientY: 260 });
  await expect(side(page).locator("h3")).toHaveText("Harbour plan of the north");
  await page.mouse.move(at.x + 40, at.y + 10);
  await expect(side(page).locator("h3")).toHaveText("Harbour plan of the south");
  await expect(names(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(field(page)).toBeFocused();
});

test("an empty box shows what was opened last and where one can go; Enter goes back there, and the log has it", async ({ page }) => {
  await open(page, "/traces", "box-south");
  await press(page);
  // This server's front page is the old dashboard, so there is no «Today so far».
  const go = ["Drafts that wait for a yes or no", "What waits for you in box-south", "The latest chat"];
  await expect(rows(page).locator(".wiki-find-title")).toHaveText(go);
  await field(page).fill("orchard");
  await expect(names(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Orchard count");
  // The page one is on is not a place to go back to.
  await press(page);
  await expect(page.locator(".wiki-find-go-row").first()).toBeVisible();
  await expect(rows(page).first()).toHaveClass(/wiki-find-go-row/);
  await page.keyboard.press("Escape");
  await page.goto(`${BASE}/graph`);
  await press(page);
  await expect(rows(page).first()).toContainText("Orchard count");
  await expect(side(page).locator("h3")).toHaveText("Orchard count");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Orchard count");
  await expect.poll(async () => { const l = (await logged()).at(-1)!; return [l.q, l.page, l.opened]; }).toEqual(["", "/graph", { section: "last", wiki: "box-south", relPath: "plans/orchard.mdx", rank: 0 }]);
});

test("with no page of that name Enter searches the texts, but not while something is still being looked for", async ({ page }) => {
  await open(page, "/traces");
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  await page.route("**/api/wiki/find-everywhere?*", async (r) => { await held; await r.continue().catch(() => {}); });
  await press(page);
  await field(page).fill("zqzq & co");
  await expect(page.locator(".wiki-find-names")).toContainText("No ");
  await expect(rows(page)).toHaveText([/Search the texts for «zqzq & co»/]);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  expect(page.url()).toBe(`${BASE}/traces`);
  go();
  await expect(page.locator("#wikiFindEvery")).not.toContainText("Searching");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${BASE}/search?q=zqzq%20%26%20co`);
  await expect.poll(async () => (await logged()).at(-1)!.opened).toEqual({ section: "go", href: "/search", rank: 0 });
});

test("in the reader the panel gets the page's first line, which its list has not, and only for the row the choice rests on", async ({ page }) => {
  const asked: (string | null)[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname === "/api/wiki/find-card") asked.push(u.searchParams.get("relPath")); });
  await open(page, "/wiki?wiki=box-south&relPath=plans%2Forchard.mdx");
  await expect(title(page)).toHaveText("Orchard count");
  await press(page);
  await field(page).fill("harbour");
  await expect(side(page).locator("p")).toHaveText("x");
  expect(asked).toEqual(["plans/harbour.mdx"]);
});

test("the answer comes while a row for the letters before has the focus: the row keeps it, or the field gets it", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await field(page).fill("harbour");
  await expect(names(page)).toHaveCount(2);
  const { letGo, asked } = await holdNames(page);
  for (const [text, count, at] of [["harbou", 2, "plans/harbour.mdx"], ["orchard", 1, "wikiFindInput"]] as const) {
    await field(page).fill(text);
    await names(page).first().focus();
    await expect.poll(() => asked.at(-1)).toBe(text);
    letGo();
    await expect(page.locator(".wiki-find-names:not(.waiting) .wiki-find-row")).toHaveCount(count);
    expect([text, await inBox(page)]).toEqual([text, at]);
  }
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
});

test("after a click on «Read them again» one can go on typing", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await field(page).fill("orc");
  await expect(names(page)).toHaveCount(1);
  await page.locator("#wikiFindRead").click();
  await page.keyboard.type("h");
  await expect(field(page)).toHaveValue("orch");
});

test("Enter twice on «Read them again» reads twice and opens nothing, and the focus stays there when the rows come", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await field(page).fill("orchard");
  await expect(names(page)).toHaveCount(1);
  const answers: string[] = [];
  page.on("response", (r) => { if (/read=1/.test(r.url())) answers.push(r.url()); });
  await page.locator("#wikiFindRead").focus();
  for (const n of [1, 2]) {
    await page.keyboard.press("Enter");
    await expect.poll(() => answers.length).toBe(n);
  }
  await expect(names(page)).toHaveCount(1);
  expect([page.url(), await inBox(page)]).toEqual([`${BASE}/traces`, "wikiFindRead"]);
});

test("the words that muninn does not answer stay while it does not, and are not said for a search that failed", async ({ page }) => {
  await page.clock.install();
  await open(page, "/traces");
  let up = true;
  await page.route(NAMES, async (r) => {
    if (!up) return r.abort();
    const body = (await (await r.fetch()).json()) as FindNamesResponse;
    await r.fulfill({ json: { ...body, lists: { ...body.lists, reading: true } } });
  });
  const foot = page.locator("#wikiFindLists"), silent = /^Muninn does not answer/;
  await press(page);
  await field(page).fill("orchard");
  await page.clock.runFor(200);
  await expect(names(page)).toHaveCount(1);
  up = false;
  await page.locator("#wikiFindRead").click();
  await expect(foot).toHaveText(silent);
  const again = page.waitForEvent("requestfailed", (r) => /again=1/.test(r.url()));
  await page.clock.runFor(FIND_AGAIN_MS + 100);
  await again;
  await page.waitForTimeout(100);
  await expect(foot).toHaveText(silent);
  up = true;
  await page.clock.runFor(FIND_AGAIN_MS + 100);
  await expect(foot).toHaveText(/^Lists from/);
  up = false;
  await field(page).fill("meadow");
  await page.clock.runFor(200);
  await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer");
  await expect(foot).toHaveText(/^Lists from/);
});

test("Enter while «Read them again» is on its way opens the top row for what is typed", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await expect(page.locator("#wikiFindRead")).toBeVisible();
  const { letGo, asked } = await holdNames(page);
  await field(page).fill("orchard");
  await expect.poll(() => asked).toEqual(["orchard"]);
  await page.locator("#wikiFindRead").click();
  await expect.poll(() => asked).toEqual(["orchard", "orchard"]);
  await page.keyboard.press("Enter");
  letGo();
  await expect(title(page)).toHaveText("Orchard count");
});

test("«Read them again» without an answer says so, keeps the rows, and the next answer takes the words away", async ({ page }) => {
  await open(page, "/traces");
  await press(page);
  await field(page).fill("orchard");
  await expect(names(page)).toHaveCount(1);
  await page.route(NAMES, (r) => r.abort());
  await page.locator("#wikiFindRead").click();
  await expect(page.locator("#wikiFindLists")).toHaveText(/^Muninn does not answer\. Lists from \d\d:\d\d$/);
  await expect(names(page)).toHaveCount(1);
  await page.unroute(NAMES);
  await field(page).fill("meadow");
  await expect(page.locator("#wikiFindLists")).toHaveText(/^Lists from /);
});

test("a wiki that is read for the first time: the box says so, drops an Enter, and the rows come by themselves", async ({ page }) => {
  await open(page, "/traces");
  let loading = true;
  await page.route(NAMES, async (r) => {
    const res = await r.fetch(), body = (await res.json()) as FindNamesResponse;
    if (loading) Object.assign(body, { groups: body.groups.slice(1), lists: { ...body.lists, reading: false, loading: ["box-north"] } });
    await r.fulfill({ json: body });
  });
  await press(page);
  await field(page).fill("harbour");
  await page.keyboard.press("Enter");
  await expect(page.locator("#wikiFindLists")).toContainText("reading box-north for the first time");
  await expect(names(page)).toHaveCount(1);
  loading = false;
  await expect(names(page)).toHaveCount(2);
  expect(page.url()).toBe(`${BASE}/traces`);
});

test("it stays shut while a window without a role lies above it, and Graph's side panel does not stop it", async ({ page }) => {
  for (const [where, what, cls] of [["/chat", "#docOverlay", "visible"], ["/search", "#docOverlay", "visible"], ["/research", "#docOverlay", "visible"], ["/summaries", "#docOverlay", "visible"],
    ["/chat", ".thread-modal-backdrop", "visible"], ["/traces", ".prompt-modal-backdrop", "visible"], ["/models", ".connector-modal-backdrop", "visible"], ["/status", "#detailOverlay", "open"]] as const) {
    await open(page, where);
    // All at once: Traces closes its own window when it has loaded. Some of them are made at the first use.
    const opened = await page.evaluate(([what, cls]) => {
      let n = document.querySelector(what!);
      if (!n) { n = document.createElement("div"); if (what![0] === "#") n.id = what!.slice(1); else n.className = what!.slice(1); document.body.append(n); }
      n.classList.add(cls!);
      const mac = /mac/i.test(navigator.platform);
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
      n.classList.remove(cls!);
      return !!document.getElementById("wikiFind");
    }, [what, cls]);
    expect([where, what, opened]).toEqual([where, what, false]);
    await press(page);
    await expect(field(page), `${where} ${what}`).toBeFocused();
  }
  await open(page, "/graph");
  await page.evaluate(() => document.querySelector(".detail-panel")?.classList.add("open"));
  await press(page);
  await expect(field(page)).toBeFocused();
});

test("a page that is left takes the box with it, before the code has come and after", async ({ page }) => {
  // Chromium does not keep a page here, so the test says what the browser says to one it keeps.
  const leave = () => page.evaluate(() => void window.dispatchEvent(new Event("pagehide")));
  await open(page, "/plans");
  await page.route("**/find-box.js", (r) => r.abort());
  await press(page);
  await expect(field(page)).toBeFocused();
  await leave();
  await expect(box(page)).toHaveCount(0);
  await page.unroute("**/find-box.js");
  await press(page);
  await field(page).fill("orchard");
  await expect(names(page)).toHaveCount(1);
  await leave();
  await expect(box(page)).toHaveCount(0);
});

test("Back comes to the page without the box", async ({ page }) => {
  await open(page, "/plans");
  await press(page);
  await field(page).fill("orchard");
  await expect(names(page)).toHaveCount(1);
  await page.goto(`${BASE}/search`);
  await page.goBack();
  await expect(page).toHaveURL(`${BASE}/plans`);
  await expect(box(page)).toHaveCount(0);
  await press(page);
  await expect(field(page)).toBeFocused();
});

test("on a phone the button opens a box that fills the screen, with a way out and rows a thumb can hit", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await open(page, "/chat");
  await page.locator("#navFind").tap();
  await field(page).fill("harbour");
  await expect(names(page)).toHaveCount(2);
  await expect(side(page)).toBeHidden();
  const m = await page.evaluate(() => {
    const r = (s: string) => document.querySelector(s)!.getBoundingClientRect(), b = r("#wikiFind");
    return { box: [b.left, b.top, b.width, b.height], letters: getComputedStyle(document.getElementById("wikiFindInput")!).fontSize, row: r(".wiki-find-names .wiki-find-row").height >= 44, close: [r(".wiki-find-close").width >= 44, r(".wiki-find-close").height >= 44], read: r("#wikiFindRead").height >= 44 };
  });
  expect(m).toEqual({ box: [0, 0, 390, 844], letters: "16px", row: true, close: [true, true], read: true });
  await page.locator(".wiki-find-close").tap();
  await expect(box(page)).toHaveCount(0);
  await context.close();
});

test("in the reader the button opens the reader's own box: `/` works, muninn's pages are in it, and find-names is not asked", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => { if (/find-(names|box)/.test(r.url())) asked.push(r.url()); });
  await open(page, "/wiki?wiki=box-south&relPath=plans%2Forchard.mdx");
  await expect(title(page)).toHaveText("Orchard count");
  await page.locator("#navFind").click();
  await field(page).fill("harbour");
  await expect(names(page)).toHaveText([/Harbour plan of the south/]);
  await expect(page.locator(".wiki-find-wiki")).toHaveCount(0);
  await press(page);
  await expect(box(page)).toHaveCount(0);
  await page.keyboard.press("/");
  // The page one is on is not offered.
  await field(page).fill("wiki");
  await expect(names(page).or(page.locator(".wiki-find-empty")).first()).toBeVisible();
  await expect(page.locator(".wiki-find-own-row")).toHaveCount(0);
  await field(page).fill("trac");
  await expect(page.locator(".wiki-find-own-row")).toHaveText([/Traces/]);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${BASE}/traces`);
  await expect.poll(async () => (await logged()).at(-1)).toMatchObject({ page: "/wiki", wiki: "box-south", opened: { section: "page", href: "/traces", rank: 0 } });
  expect(asked).toEqual([]);
});
