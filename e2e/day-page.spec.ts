/**
 * The page for a day (`/`): how it stands at two widths and in two themes, its
 * day links and keys, an old bookmark, a page and a source that cannot be read, and
 * the column beside the day, with a stand-in for the search.
 *
 * Boots its own muninn with a throwaway bot, a wiki on disk and a home folder of
 * its own, which holds the slides. The rows are two to seven days old, so no
 * test depends on what is saved today.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./page-scripts.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { fixtureTheme, fixtureThemeMap } from "../src/test/theme-map-fixture.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("day-page");
const BASE = `http://127.0.0.1:${PORT}`;
const BOT = "e2edayharbour";
const USER = "e2e-day-page";
const VIDEO = "harbour_-01";
const OLD_VIDEO = "harbour_-02";
const DAY_MS = 86_400_000;
/** Noon in Oslo or an hour from it, so a row is on its day in summer and winter. */
const noon = (daysAgo: number) => new Date(`${dayName(daysAgo)}T11:00:00Z`);
const dayName = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
const FULL = dayName(2);
/** One of its saves cannot be read: a folder stands where the page should be. The rest has words without a space. */
const BROKEN = dayName(3);
/** Nothing was saved, and there was news. */
const QUIET = dayName(4);
/** The same, and no test before its own opens it, so its search has not been asked. */
const UNASKED = dayName(5);
/** The same, and the page from the shelf has no slide. */
const BARE = dayName(6);
/** Nothing was saved, there was no news, and a mail came. */
const EMPTY = dayName(7);
const LONG = "harbour".repeat(72);
/** Two points of the theme map with a theme, and one without. */
const NEEDS = [
  { title: "Two pages give different heights for the quay", kind: "contradiction" as const, effort: "cranes", hubs: [], pages: ["sources/Theme 1.md", "sources/Theme 2.md"] },
  { title: "No page says how a lamp is lit", kind: "gap" as const, effort: "new", hubs: ["sources/Tide tables.md"], pages: ["sources/Theme 3.md"] },
  { title: "The tide tables are behind", kind: "drift" as const, hubs: ["sources/Tide tables.md"], pages: [] },
].map((n) => ({ why: "A reader is told two things.", action: "Look at both.", count: 2, ...n }));

let muninn: ChildProcess | undefined;
let search: Server | undefined;
/** While set, the search answers when it resolves. */
let silence: Promise<void> | undefined;
let root = "";
let sql: ReturnType<typeof postgres> | undefined;

async function clean(): Promise<void> {
  for (const table of ["held_alerts", "messages", "wiki_proposals", "bot_default_user"]) await sql!`DELETE FROM ${sql!(table)} WHERE bot_name = ${BOT}`;
}

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-day-page-"));
  const bot = path.join(root, "bots", BOT);
  const wikiDir = path.join(root, "wiki");
  const framesOf = (video: string) => path.join(root, "home", ".muninn", "frames", "youtube", video);
  const [frames, oldFrames] = [framesOf(VIDEO), framesOf(OLD_VIDEO)];
  for (const dir of [bot, path.join(wikiDir, "sources", "Broken.md"), frames, oldFrames]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(bot, "CLAUDE.md"), "# e2e day bot\n");
  writeFileSync(path.join(bot, "config.json"), JSON.stringify({ wikiDir, wikiCollections: ["harbour"] }));
  const page = (name: string, text: string, title = name) => writeFileSync(path.join(wikiDir, "sources", `${name}.md`), `# ${title}\n\n${text}\n`);
  page("Harbour cranes", "Four small cranes empty a ship faster than two large ones. The gain is less waiting: 12, 34, 56 and 78 minutes.");
  page("Tide tables", "A tide table says when the water is high.");
  page("Long words", `A ${LONG} and 12 more.`, LONG);
  page("Longer words", `The ${LONG}.`, LONG);
  writeFileSync(path.join(wikiDir, "sources", "Old quay.md"), `---\ntitle: Old quay\ntype: source\ncreated: ${dayName(100)}\nurl: https://www.youtube.com/watch?v=${OLD_VIDEO}\n---\n\nThe old quay had two cranes. ${"It was built of stone and stood for a long time. ".repeat(12)}\n`);
  writeFileSync(path.join(wikiDir, "sources", "Old wharf.md"), `---\ntitle: Old wharf\ntype: source\ncreated: ${dayName(100)}\nurl: https://example.com/wharf\n---\n\nThe old wharf had no crane.\n`);
  const pages = [1, 2, 3, 12].map((ago) => {
    writeFileSync(path.join(wikiDir, "sources", `Theme ${ago}.md`), `---\ntype: source\ncreated: ${dayName(ago)}\n---\n\nA page.\n`);
    return { id: `sources/Theme ${ago}.md`, role: "source" as const };
  });
  const themes = [fixtureTheme("cranes", { name: "Cranes, quays and how ships are emptied", pages }), fixtureTheme("long", { name: LONG, pages: pages.slice(3) }), fixtureTheme("new", { name: "Lamps", pages: pages.slice(2, 3) })];
  writeFileSync(path.join(wikiDir, ".work-map.json"), JSON.stringify(fixtureThemeMap({ runAtMs: Date.now(), efforts: themes, needsYou: NEEDS })));
  const canvas = await browser.newPage({ viewport: { width: 640, height: 360 } });
  await canvas.setContent('<body style="font: 28px Georgia; background: #f7f3e8; padding: 24px"><h1>Lifting plan</h1><p>Two large: 78 minutes</p><p>Four small: 34 minutes</p>');
  const slide = await canvas.screenshot({ type: "jpeg", path: path.join(frames, "754.jpg") });
  await canvas.close();
  const lines = [["Lifting plan", 40, 60, 500, 90], ["Two large: 78 minutes", 40, 400, 500, 60], ["Four small: 34 minutes", 40, 520, 500, 60]];
  for (const dir of [frames, oldFrames]) {
    writeFileSync(path.join(dir, "754.jpg"), slide);
    writeFileSync(path.join(dir, "text.json"), JSON.stringify({ v: 1, slides: { 754: { bytes: slide.length, lines } } }));
  }

  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO bot_default_user (bot_name, user_id) VALUES (${BOT}, ${USER})`;
  const save = (name: string, url: string, status: string, at: Date) => sql!`
    INSERT INTO wiki_proposals (bot_name, topic_key, kind, mode, target_path, draft, source_docs, status, created_at)
    VALUES (${BOT}, ${`source:${name}`}, 'source', 'create', ${`sources/${name}.md`}, '', ${sql!.json([{ collection: "videos", docId: `harbour/${name}.md`, title: name, url }])}, ${status}, ${at})`;
  await save("Harbour cranes", `https://www.youtube.com/watch?v=${VIDEO}`, "applied", noon(2));
  await save("Tide tables", "https://example.com/tides", "applied", noon(2));
  await save("A film about lamps", "https://example.com/lamps", "rejected", noon(2));
  await save("Broken", "https://example.com/broken", "applied", noon(3));
  await save("Long words", "https://example.com/long", "applied", noon(3));
  await save("Longer words", "https://example.com/longer", "applied", noon(3));
  const message = (alerts: string, at: Date) => sql!`
    INSERT INTO messages (user_id, bot_name, role, content, source, created_at)
    VALUES (${USER}, ${BOT}, 'assistant', ${`E2E\n${alerts}`}, 'watcher:email', ${at})`;
  await message(" 🔴 **Fra:** Harbour Office — Storm at nine\n\n 🟡 **Fra:** Keeper — The lamp is out", noon(2));
  await message(" 🟡 **Fra:** Keeper — The bell is cracked", noon(7));
  await message(` 🔴 **Fra:** ${LONG} — ${LONG}`, noon(3));
  let n = 0;
  const alert = (type: string, over: { headline?: string; url?: string; sender?: string; subject?: string }, at: Date) => sql!`
    INSERT INTO held_alerts (bot_name, user_id, watcher_type, watcher_name, alert_id, headline, url, sender, subject, urgency, body, queued_at)
    VALUES (${BOT}, ${USER}, ${type}, 'E2E', ${`a${++n}`}, ${over.headline ?? null}, ${over.url ?? null}, ${over.sender ?? null}, ${over.subject ?? null}, 'low', '', ${at})`;
  const posts = [
    "A keeper paints the lighthouse red", "Snow closes the mountain road", "The library opens on Sundays", "New bread recipe wins a prize", "Two foxes seen in the park", "Chess club finds a new room",
    "Ferry gets electric engines", "School garden grows pumpkins", "An old film is shown again", "Rowers cross the lake at night", "The clock tower rings at noon", "A very long post about averylongwordwithoutanyspaceinitthatmustneverpushthepagewiderthanthephone",
  ];
  for (const [i, headline] of posts.entries()) await alert("x", { headline, url: `https://x.com/keeper${i}/status/${i}` }, noon(2));
  await alert("anthropic", { headline: "Overview", url: "https://example.com/docs/en/harbour/files/overview" }, noon(2));
  await alert("email", { sender: "Harbour Office <office@example.com>", subject: "Berth 4 is free" }, noon(2));
  await alert("x", { headline: LONG, url: "https://x.com/keeper/status/98" }, noon(3));
  await alert("x", { headline: "Fog lies on the water", url: "https://x.com/keeper/status/97" }, noon(4));
  await alert("x", { headline: "Gulls follow the ferry", url: "https://x.com/keeper/status/96" }, noon(5));
  await alert("x", { headline: "Herons nest by the wharf", url: "https://x.com/keeper/status/95" }, noon(6));
  await alert("x", { headline: "Swans rest on the quay", url: "https://x.com/keeper/status/99" }, noon(3));

  search = createServer(async (req, res) => {
    await silence;
    res.setHeader("content-type", "application/json").end(JSON.stringify({ results: [{ id: `sources/${req.url!.includes("Herons") ? "Old wharf" : "Old quay"}.md`, relevance: 0.67 }] }));
  });
  await new Promise<void>((resolve) => search!.listen(0, "127.0.0.1", resolve));
  await assertPortFree(PORT);
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: path.join(root, "home"),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: path.join(root, "bots"),
      SUMMARIZER_BOT: BOT,
      KNOWLEDGE_API_URL: `http://127.0.0.1:${(search.address() as AddressInfo).port}`,
      CLAUDE_USAGE_URL: "http://127.0.0.1:9",
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `${BASE}/api/live`);
  // The first load goes on without the wiki, which is read behind it, and without a page from the shelf that comes late.
  for (const day of [FULL, QUIET, BARE]) await expect.poll(async () => (await fetch(`${BASE}/?day=${day}`)).text(), { timeout: 60_000 }).toMatch(/What you follow[^]*Old (?:quay|wharf)|Old (?:quay|wharf)[^]*What you follow/);
});

test.afterAll(async () => {
  muninn?.kill("SIGTERM");
  search?.close();
  try {
    if (sql) await clean();
  } finally {
    await sql?.end();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

const open = (page: Page, day: string) => page.goto(`${BASE}/?day=${day}`);
const atDay = async (page: Page, day: string) => {
  await expect(page).toHaveURL(`${BASE}/?day=${day}`);
  await page.waitForLoadState();
};

/** Expects the page to refuse `key`. It answers a key before the next line here runs, so one that is followed has taken
 *  the first mark away by then, or the whole page, however slow the machine is. The second mark says that the key came. */
const refuses = async (page: Page, key: string, press = () => page.keyboard.press(key)) => {
  await page.evaluate(() => {
    const marks = document.body.dataset;
    marks.same = "yes";
    delete marks.key;
    document.addEventListener("click", () => delete marks.same, true);
    document.addEventListener("keydown", (e) => (marks.key = e.key + (e.repeat ? " again" : "")), true);
  });
  await press();
  expect(await page.evaluate(() => ({ ...document.body.dataset })), key).toEqual({ same: "yes", key: key.split("+").at(-1) });
};

for (const theme of ["light", "dark"]) {
  for (const width of [1440, 375]) {
    test(`the day at ${width} px, ${theme}: nothing is wider than the screen, headings in order, every link has a name`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => localStorage.setItem("muninn-theme", t), theme);
      await open(page, FULL);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(await page.locator("main :is(h1, h2, h3)").evaluateAll((all) => all.map((h) => `${h.tagName} ${h.textContent}`).slice(1))).toEqual([
        "H2 Harbour cranes", "H2 Also saved", "H3 Tide tables", "H3 A film about lamps", "H2 From X", "H2 From Anthropic", "H2 Waits for you", "H2 What you follow", "H2 From the shelf", "H3 Old quay", "H2 muninn itself",
      ]);
      const slide = page.getByRole("img", { name: "Slide at 12:34 from Harbour cranes" });
      await expect.poll(() => slide.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      await expect(page.locator(".day-lead .day-slide")).toHaveAttribute("href", `https://www.youtube.com/watch?v=${VIDEO}&t=754s`);
      await expect(page.locator(".day-lead h2 a")).toHaveAttribute("href", /^\/wiki\?wiki=.+&relPath=sources%2FHarbour%20cranes\.md$/);
      await expect(page.getByRole("link", { name: "A film about lamps" })).toHaveAttribute("href", "https://example.com/lamps");
      await expect(page.locator(".day-waits li > span").first()).toHaveText("Urgent. Harbour Office. Storm at nine");
      await expect(page.locator(".day-waits li", { hasText: "Keeper. The lamp is out" })).toBeVisible();
      await page.getByText("2 more new stories").click();

      const seen = await page.evaluate(() => {
        // A closed fold gives its links no text to compare.
        for (const fold of document.querySelectorAll("details")) fold.open = true;
        const links = [...document.querySelectorAll<HTMLElement>("main a, main summary")];
        /** How far the text of a link is from the middle of its box. */
        const off = (a: HTMLElement) => {
          const text = document.createRange();
          text.selectNodeContents(a);
          const [inner, box] = [text.getBoundingClientRect(), a.getBoundingClientRect()];
          return Math.abs(inner.top + inner.bottom - box.top - box.bottom) / 2;
        };
        return {
          wider: document.documentElement.scrollWidth - innerWidth,
          unnamed: links.filter((a) => !a.textContent!.trim() && !a.querySelector("img[alt]")).length,
          low: links.filter((a) => a.getBoundingClientRect().height < 44).map((a) => a.textContent),
          // In a flex box each piece of a link's text gets a column of its own, and `innerText` a line break between them.
          split: links.filter((a) => a.innerText.replace(/\s+/g, " ").trim() !== a.textContent!.replace(/\s+/g, " ").trim()).map((a) => a.innerText),
          off: links.filter((a) => a.matches("a:not(.day-slide)") && off(a) > 2).map((a) => a.textContent),
          small: [...document.querySelectorAll("main *")].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 12).length,
          columns: getComputedStyle(document.querySelector(".day-cards")!).gridTemplateColumns.split(" ").length,
          // WebKit centres no text of a link inside a multi-column box, also one of a single column; Chromium, which runs this, does.
          list: getComputedStyle(document.querySelector(".day-list")!).columnCount,
          bar: (([track, fill, mark]) => ({
            // With no colour at all and the page's own that makes five.
            colours: new Set(["rgba(0, 0, 0, 0)", ...[document.body, track!, fill!, mark!].map((e) => getComputedStyle(e).backgroundColor)]).size,
            fill: fill!.offsetWidth > 20 && fill!.offsetWidth <= track!.offsetWidth && fill!.offsetHeight === track!.offsetHeight,
            mark: mark!.offsetWidth === 2 && mark!.offsetHeight > track!.offsetHeight,
          }))([...document.querySelectorAll<HTMLElement>(".day-follows li:first-child :is(.day-bar, i, u)")]),
        };
      });
      expect(seen).toMatchObject({ wider: 0, unnamed: 0, small: 0, split: [], off: [], columns: width === 375 ? 1 : 3, list: width === 375 ? "auto" : "2", bar: { colours: 5, fill: true, mark: true } });
      if (width === 375) expect(seen.low).toEqual([]);
    });
  }
}

/** The headings from the top of the screen down, those of the column marked, each only once it is under the one before. */
const downTheScreen = (page: Page) => page.evaluate(() => {
  const all = [...document.querySelectorAll<HTMLElement>("main h2")].map((h) => ({ name: h.textContent!, top: h.getBoundingClientRect().top, left: h.getBoundingClientRect().left }));
  return all.sort((a, b) => a.left - b.left || a.top - b.top).map((h) => h.name);
});

test("the column stands beside the day from 1000 px, and under it on anything narrower; on a phone what waits comes right after the lead", async ({ page }) => {
  const main = ["Harbour cranes", "Also saved", "From X", "From Anthropic"];
  const beside = ["Waits for you", "What you follow", "From the shelf", "muninn itself"];
  const at = async (width: number) => {
    await page.setViewportSize({ width, height: 900 });
    const box = (sel: string) => page.locator(sel).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}`).toBe(0);
    const line = await page.locator(".day-beside").evaluate((el) => getComputedStyle(el).borderTop);
    return { main: await box(".day-main"), aside: await box(".day-beside"), line };
  };
  await open(page, FULL);
  for (const width of [1440, 1000]) {
    const { main, aside, line } = await at(width);
    expect(line).toMatch(/^0px /);
    expect(aside.width).toBe(312);
    expect(aside.left).toBeGreaterThan(main.right);
    expect(aside.top).toBe(main.top);
  }
  for (const width of [999, 721]) {
    const { main, aside, line } = await at(width);
    expect(line).toMatch(/^1px solid rgb\(/);
    expect(aside.top).toBeGreaterThanOrEqual(main.bottom);
    expect(aside.width).toBe(main.width);
  }
  await page.setViewportSize({ width: 720, height: 900 });
  expect(await downTheScreen(page)).toEqual([main[0], beside[0], ...main.slice(1), ...beside.slice(1)]);
});

test("in the column's lists of points a thin line stands between two of them, the one between the news, and none at the ends", async ({ page }) => {
  /** Of each item the line above it and the one under it. */
  const lines = (items: Locator) => items.evaluateAll((all) => all.map((li) => {
    const { borderTopWidth, borderTopStyle, borderTopColor, borderBottomWidth } = getComputedStyle(li);
    return [parseFloat(borderTopWidth) === 0 ? "" : `${borderTopWidth} ${borderTopStyle} ${borderTopColor}`, parseFloat(borderBottomWidth)];
  }));
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, FULL);
    const news = await page.locator(".day-list li").first().evaluate((li) => getComputedStyle(li).borderBottom);
    expect(news).toMatch(/^1px solid /);
    const [none, line] = [["", 0], [news, 0]];
    expect(await lines(page.locator(".day-waits li"))).toEqual([none, line, line]);
    // Their bars part the themes.
    expect(await lines(page.locator(".day-follows li"))).toEqual([none, none, none]);
    await open(page, BROKEN);
    expect(await lines(page.locator(".day-waits li"))).toEqual([none]);
    await open(page, dayName(0));
    const needs = page.locator("section", { has: page.getByRole("heading", { name: "Where the wiki needs you" }) }).locator("li");
    expect(await lines(needs)).toEqual([none, line, line]);
  }
});

test("cards stand three in a row only where each is at least 244 px wide, and one alone is as wide as one of three", async ({ page }) => {
  await open(page, FULL);
  const alone: Record<number, number> = {};
  for (const cards of [1, 2, 3, 4]) {
    await page.locator(".day-cards").evaluate((box, n) => {
      const all = [...box.children];
      box.replaceChildren(...Array.from({ length: n }, (_, i) => all[i % all.length]!.cloneNode(true)));
    }, cards);
    for (const [width, inARow] of [[375, 1], [720, 1], [721, 2], [823, 2], [824, 3], [999, 3], [1000, 2], [1100, 2], [1179, 2], [1180, 3], [1440, 3]] as const) {
      await page.setViewportSize({ width, height: 900 });
      const seen = await page.locator(".day-cards").evaluate((box) => ({
        inARow: getComputedStyle(box).gridTemplateColumns.split(" ").length,
        narrow: [...box.children].map((c) => c.getBoundingClientRect().width).filter((w) => w < 244),
        wider: document.documentElement.scrollWidth - innerWidth,
        first: box.children[0]!.getBoundingClientRect().width,
      }));
      alone[width] ??= seen.first;
      expect(seen, `${cards} at ${width}`).toEqual({ inARow, narrow: [], wider: 0, first: alone[width] });
    }
  }
});

test("a number of sources and its word stand on one line, wherever the title before them ends", async ({ page }) => {
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, dayName(0));
    const seen = await page.getByRole("link", { name: NEEDS[0]!.title }).evaluate((title) => {
      const item = title.parentElement!;
      const count = item.lastChild!;
      const range = document.createRange();
      const [parted, starts]: [string[], Set<number>] = [[], new Set()];
      for (let n = 1; n <= 80; n++) {
        title.textContent = "to ".repeat(n).trim();
        range.setStart(count, count.textContent!.search(/\d/));
        range.setEnd(count, count.textContent!.length);
        const lines = new Set([...range.getClientRects()].map((r) => r.top));
        if (lines.size > 1 || item.scrollWidth > item.clientWidth) parted.push(`${n} words, ${lines.size} lines`);
        starts.add(Math.round(range.getBoundingClientRect().left - item.getBoundingClientRect().left));
      }
      return { count: count.textContent, parted, starts: starts.size };
    });
    expect(seen).toMatchObject({ count: " · 2\u00a0sources", parted: [] });
    // It stood at many places of the line, so also at its end.
    expect(seen.starts).toBeGreaterThan(5);
  }
});

test("a point where the wiki needs the owner leads to its theme, whose page shows it on the first screen; without a theme to a page", async ({ page }) => {
  for (const [width, height] of [[1440, 900], [375, 812]] as const) {
    await page.setViewportSize({ width, height });
    for (const { title, effort } of NEEDS) {
      await open(page, dayName(0));
      await page.getByRole("link", { name: title }).click();
      if (effort === undefined) {
        await expect(page).toHaveURL(/&relPath=sources%2FTide%20tables\.md/);
        continue;
      }
      await expect(page).toHaveURL(new RegExp(`&effort=${effort}$`));
      await expect(page.locator(".wiki-ef-need", { hasText: title })).toBeInViewport({ ratio: 1 });
    }
  }
});

test("a day with nothing saved: a page from the shelf leads, and says which news it was picked by", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await open(page, QUIET);
  const lead = page.locator(".day-lead");
  await expect(lead.getByRole("heading", { name: "Old quay" })).toBeVisible();
  await expect(lead).toContainText("Picked because of this day's news: Fog lies on the water");
  await expect(page.locator(".day-beside")).not.toContainText("From the shelf");
  expect((await downTheScreen(page))[0]).toBe("Old quay");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("a quiet page without a slide stands in one column, no wider than is good to read", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, BARE);
  const lead = page.locator(".day-lead");
  await expect(lead.getByRole("heading", { name: "Old wharf" })).toBeVisible();
  expect(await lead.evaluate((el) => getComputedStyle(el).gridTemplateColumns)).toBe("640px");
});

test("on a phone «Nothing was saved» stands above what waits", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await open(page, EMPTY);
  const top = async (what: Locator) => (await what.boundingBox())!.y;
  await expect(page.locator(".day-waits")).toContainText("The bell is cracked");
  expect(await top(page.getByText("Nothing was saved on this day."))).toBeLessThan(await top(page.getByRole("heading", { name: "Waits for you" })));
});

test("with no day asked for and nothing saved today, the first line leads to what waits from today, and yesterday's mails stand under their own label", async ({ page }) => {
  const now = new Date();
  const mail = (id: string, subject: string, urgency: string, at: Date) => sql!`INSERT INTO held_alerts (bot_name, user_id, watcher_type, watcher_name, alert_id, sender, subject, urgency, body, queued_at)
      VALUES (${BOT}, ${USER}, 'email', 'E2E', ${`today${id}`}, 'Harbour Office', ${subject}, ${urgency}, '', ${at})`;
  for (const [i, urgency] of ["high", "high", "low", "low", "low"].entries()) await mail(`${i}`, `Berth ${i}`, urgency, now);
  // The day before the owner's today: `noon(1)` is two days back between midnight in Oslo and midnight in UTC.
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Europe/Oslo" });
  await mail(" before", "The quay is wet", "high", new Date(Date.parse(`${today}T11:00:00Z`) - DAY_MS));
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${BASE}/`);
      const line = page.locator(".day-waits li").first();
      await expect(line).toHaveText("2 urgent mails and 3 other mails from today.");
      const link = line.getByRole("link", { name: "2 urgent mails and 3 other mails from today." });
      const colour = (of: Locator) => of.evaluate((el) => getComputedStyle(el).color);
      const red = await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.color = "var(--ink-error)";
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
      });
      expect(red).not.toBe(await colour(link));
      expect(await colour(line.locator(".day-urgent"))).toBe(red);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
      if (width === 390) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const label = page.getByRole("heading", { name: "From yesterday", level: 3 });
      const top = async (of: Locator) => (await of.boundingBox())!.y;
      expect(await top(line)).toBeLessThan(await top(label));
      expect(await top(label)).toBeLessThan(await top(page.locator(".day-waits li", { hasText: "The quay is wet" })));
      const grey = page.locator(".day-beside .day-meta").first();
      const small = (of: Locator) => of.evaluate((el) => { const { color, fontFamily, fontSize, fontWeight, lineHeight } = getComputedStyle(el); return { color, fontFamily, fontSize, fontWeight, lineHeight }; });
      expect(await small(label)).toEqual(await small(grey));
      await link.click();
      await expect(page).toHaveURL(/\/\?day=\d{4}-\d\d-\d\d$/);
      await expect(page.locator("main h1")).toContainText(", so far");
      await expect(page.locator(".day-waits .day-done")).toHaveCount(5);
    }
  } finally {
    await sql!`DELETE FROM held_alerts WHERE bot_name = ${BOT} AND alert_id LIKE 'today%'`;
  }
});

test("«Done» takes a mail off the list for good, «Undo» puts it back, and a mark that is not saved says so", async ({ page }) => {
  const row = page.locator(".day-waits li", { hasText: "The bell is cracked" });
  const said = page.locator(".day-waits [role=status]");
  const text = page.getByText("The bell is cracked");
  try {
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, EMPTY);
      const button = page.getByRole("button", { name: "Done" });
      await expect(button).toHaveAccessibleDescription("Keeper. The bell is cracked");
      if (width === 375) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(said).toHaveText("Marked as done.");
      await expect(text).toBeHidden();
      await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
      await page.waitForTimeout(600);
      await page.keyboard.press("Enter");
      await expect(text).toBeVisible();
      await expect(said).toHaveText("");
    }
    await page.waitForTimeout(600);
    await page.route("**/api/day/done", (route) => route.fulfill({ status: 500 }));
    await row.getByRole("button", { name: "Done" }).click();
    await expect(said).toHaveText("That could not be saved. Try again.");
    await expect(text).toBeVisible();
    await page.unroute("**/api/day/done");
    await row.getByRole("button", { name: "Done" }).click();
    await expect(said).toHaveText("Marked as done.");
    await page.reload();
    await expect(page.getByText("Nothing was saved on this day.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Waits for you" })).toHaveCount(0);
  } finally {
    await sql!`DELETE FROM done_alerts WHERE message_id IN (SELECT id FROM messages WHERE bot_name = ${BOT})`;
  }
});

const forgetMarks = () => sql!`DELETE FROM done_alerts WHERE message_id IN (SELECT id FROM messages WHERE bot_name = ${BOT})`;
const said = (page: Page) => page.locator(".day-waits [role=status]");

/** Two clicks, as far apart as a slow double click and as a finger that moves a little. */
const twice = async (page: Page, button: Locator) => {
  await button.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await button.boundingBox())!;
  for (const [wait, off] of [[250, 0], [0, 6]] as const) {
    await page.mouse.click(x + width / 2 + off, y + height / 2 + off);
    await page.waitForTimeout(wait);
  }
  // Long enough for a second request to have come back.
  await page.waitForTimeout(400);
};
const marks = async () => (await sql!`SELECT m.content FROM done_alerts d JOIN messages m ON m.id = d.message_id WHERE m.bot_name = ${BOT}`).length;

test("a double click on «Done» marks the mail and does not take the mark back", async ({ page }) => {
  try {
    await open(page, EMPTY);
    await twice(page, page.getByRole("button", { name: "Done" }));
    await expect(said(page)).toHaveText("Marked as done.");
    expect(await marks()).toBe(1);
  } finally {
    await forgetMarks();
  }
});

test("a double click on «Undo» takes the mark back and does not mark anew, and a second click before the answer is left out", async ({ page }) => {
  try {
    await open(page, EMPTY);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(said(page)).toHaveText("Marked as done.");
    await page.waitForTimeout(600);
    await twice(page, page.getByRole("button", { name: "Undo" }));
    await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
    expect(await marks()).toBe(0);
    let asked = 0;
    await page.route("**/api/day/done", () => void asked++);
    await twice(page, page.getByRole("button", { name: "Done" }));
    expect(asked).toBe(1);
  } finally {
    await forgetMarks();
  }
});

test("by keyboard: a second Enter on the same button is left out, and the next mail can be marked at once", async ({ page }) => {
  const at = new Date(noon(7).getTime() - 60_000);
  try {
    await sql!`INSERT INTO messages (user_id, bot_name, role, content, source, created_at) VALUES (${USER}, ${BOT}, 'assistant', ${"E2E\n 🟡 **Fra:** Harbour — Berth 4"}, 'watcher:email', ${at})`;
    await open(page, EMPTY);
    const buttons = page.locator(".day-done");
    await buttons.first().focus();
    await page.keyboard.press("Enter");
    await expect(buttons).toHaveText(["Undo", "Done"]);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(buttons).toHaveText(["Undo", "Undo"]);
    await page.waitForTimeout(400);
    await expect(buttons).toHaveText(["Undo", "Undo"]);
    expect(await marks()).toBe(2);
  } finally {
    await sql!`DELETE FROM messages WHERE bot_name = ${BOT} AND created_at = ${at}`;
    await forgetMarks();
  }
});

test("on a phone a double tap marks one mail, though the next one moves up under the finger; the next is marked at once from its own place", async ({ page }) => {
  const at = new Date(noon(7).getTime() - 60_000);
  try {
    await sql!`INSERT INTO messages (user_id, bot_name, role, content, source, created_at) VALUES (${USER}, ${BOT}, 'assistant', ${`E2E\n 🟡 **Fra:** Harbour — ${"a long text about the quay ".repeat(6)}`}, 'watcher:email', ${at})`;
    await page.setViewportSize({ width: 320, height: 900 });
    await open(page, EMPTY);
    const buttons = page.locator(".day-done");
    await expect(buttons).toHaveCount(2);
    // Tall enough that the next button comes to stand where the first one was.
    expect((await page.locator(".day-waits li").first().boundingBox())!.height).toBeGreaterThan(138);
    await twice(page, buttons.first());
    await expect(buttons).toHaveText(["Undo", "Done"]);
    expect(await marks()).toBe(1);
    await forgetMarks();
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, EMPTY);
    await buttons.first().click();
    await expect(said(page).first()).toHaveText("Marked as done.");
    await buttons.last().click();
    await expect(buttons).toHaveText(["Undo", "Undo"]);
  } finally {
    await sql!`DELETE FROM messages WHERE bot_name = ${BOT} AND created_at = ${at}`;
    await forgetMarks();
  }
});

test("a day that the browser kept in memory is loaded anew when it comes back", async ({ page }) => {
  await open(page, EMPTY);
  await page.evaluate(() => (document.body.dataset.kept = "yes"));
  const shown = (persisted: boolean) => page.evaluate((p) => void dispatchEvent(new PageTransitionEvent("pageshow", { persisted: p })), persisted);
  await shown(false);
  await page.waitForTimeout(300);
  await expect(page.locator("body")).toHaveAttribute("data-kept", "yes");
  await shown(true);
  await expect(page.locator("body")).not.toHaveAttribute("data-kept", "yes");
});

test("the browser's Back does not bring a marked mail back", async ({ page }) => {
  try {
    await open(page, EMPTY);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(said(page)).toHaveText("Marked as done.");
    await page.goto(`${BASE}/status`);
    await page.goBack();
    await expect(page.getByText("Nothing was saved on this day.")).toBeVisible();
    await expect(page.getByText("The bell is cracked")).toBeHidden();
  } finally {
    await forgetMarks();
  }
});

test("an «Undo» that fails says that the mail is still marked", async ({ page }) => {
  try {
    await open(page, EMPTY);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(said(page)).toHaveText("Marked as done.");
    await page.route("**/api/day/done", (route) => route.fulfill({ status: 500 }));
    await page.waitForTimeout(600);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(said(page)).toHaveText("Still marked as done: that could not be undone. Try again.");
  } finally {
    await forgetMarks();
  }
});

test("a new try takes the old error away, and one that gets no answer in ten seconds says that nobody knows", async ({ page }) => {
  const NO_ANSWER = "No answer, so this may or may not be saved. Try again.";
  try {
    await page.clock.install();
    await open(page, EMPTY);
    await page.route("**/api/day/done", (route) => route.fulfill({ status: 500 }));
    const done = page.getByRole("button", { name: "Done" });
    await done.click();
    await expect(said(page)).toHaveText("That could not be saved. Try again.");
    await page.unroute("**/api/day/done");
    // It is saved, and the answer never comes.
    let saved = 0;
    await page.route("**/api/day/done", async (route) => void (await route.fetch(), saved++));
    await done.click();
    await expect.poll(() => saved).toBe(1);
    await expect(said(page)).toHaveText("");
    await page.clock.runFor(8_000);
    await expect(said(page)).toHaveText("");
    await page.clock.runFor(2_000);
    await expect(said(page)).toHaveText(NO_ANSWER);
    expect(await marks()).toBe(1);
    await page.unroute("**/api/day/done");
    await done.click();
    await expect(said(page)).toHaveText("Marked as done.");
    // While an «Undo» is on its way the row still says what it is.
    await page.route("**/api/day/done", () => {});
    await page.clock.runFor(600);
    await page.getByRole("button", { name: "Undo" }).click();
    await page.waitForTimeout(200);
    await expect(said(page)).toHaveText("Marked as done.");
    await page.clock.runFor(10_000);
    await expect(said(page)).toHaveText(NO_ANSWER);
  } finally {
    await forgetMarks();
  }
});

test("the day links and the arrow keys go one day at a time, but not from a field", async ({ page }) => {
  await open(page, FULL);
  await page.getByRole("link", { name: /^← / }).click();
  await atDay(page, BROKEN);
  await page.keyboard.press("ArrowRight");
  await atDay(page, FULL);
  await page.evaluate(() => {
    const field = document.createElement("input");
    document.querySelector("main")!.prepend(field);
    field.focus();
  });
  await refuses(page, "ArrowLeft");
  await page.locator("main input").evaluate((el) => el.remove());
  await page.keyboard.press("ArrowLeft");
  await atDay(page, BROKEN);
});

test("the arrow keys work while the search is silent and the second piece of the page has not come", async ({ page }) => {
  let answer = () => {};
  silence = new Promise((resolve) => (answer = resolve));
  try {
    await page.goto(`${BASE}/?day=${UNASKED}`, { waitUntil: "commit" });
    await page.locator('.day-links a[rel="next"]').waitFor();
    // Once: a key that comes too early is lost.
    await page.keyboard.press("ArrowRight");
    await atDay(page, QUIET);
  } finally {
    silence = undefined;
    answer();
  }
});

test("an arrow key that is held goes one day, not one for each repeat", async ({ page }) => {
  await open(page, FULL);
  await page.keyboard.down("ArrowLeft");
  await atDay(page, BROKEN);
  await refuses(page, "ArrowLeft again", () => page.keyboard.down("ArrowLeft"));
  await page.keyboard.up("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await atDay(page, FULL);
});

test("a key of the browser, an open menu or a dialog keeps the day", async ({ page }) => {
  await open(page, FULL);
  for (const modifier of ["Alt", "Control", "Meta", "Shift"]) await refuses(page, `${modifier}+ArrowLeft`);
  await page.locator("header .nav-more > summary").click();
  await refuses(page, "ArrowLeft");
  await page.locator("header .nav-more > summary").click();
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div role="dialog" aria-modal="true" id="ask">Sure?</div>'));
  await refuses(page, "ArrowLeft");
  await page.evaluate(() => document.getElementById("ask")!.remove());
  await page.keyboard.press("ArrowLeft");
  await atDay(page, BROKEN);
});

test("an old bookmark to a section opens it on the status page, also when the day is open", async ({ page }) => {
  const opened = async () => {
    await expect(page).toHaveURL(`${BASE}/status#schedules-watchers`);
    await expect(page.locator('[data-section="schedules-watchers"]')).toBeVisible();
    await expect(page.locator("nav a.nav-link.active")).toHaveText("Status");
  };
  await page.goto(`${BASE}/#schedules-watchers`);
  await opened();
  await page.goto(`${BASE}/`);
  await page.goto(`${BASE}/#schedules-watchers`);
  await opened();
});

test("a page that cannot be read costs only itself, and a long word stays inside a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  const res = await open(page, BROKEN);
  expect(res!.status()).toBe(200);
  await expect(page.locator("article", { hasText: "Broken" })).toContainText("its wiki page cannot be read here");
  await expect(page.locator(".day-lead h2")).toContainText("harbourharbour");
  await expect(page.locator("article", { hasText: "harbourharbour" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Swans rest on the quay" })).toBeVisible();
  await expect(page.locator(".day-urgent")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("a source that does not answer says so in one line, and the rest stands", async ({ page }) => {
  await sql!.begin(async (held) => {
    await held`LOCK TABLE held_alerts IN ACCESS EXCLUSIVE MODE`;
    const res = await open(page, FULL);
    expect(res!.status()).toBe(200);
    await expect(page.getByText("The news of this day could not be read.")).toBeVisible();
    await expect(page.getByText("Some of the mails of this day could not be read.")).toBeVisible();
    await expect(page.getByText("Storm at nine")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Harbour cranes" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "muninn itself" })).toBeVisible();
  });
});
