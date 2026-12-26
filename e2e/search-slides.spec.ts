/**
 * `/search/slides`, and the line about slides on `/search`.
 *
 * Unit tests cover the matching and the route. Only a browser shows that the
 * page searches while you type, keeps its address and Back, drops a late
 * answer, puts the mark over the word on the picture, and fits a phone.
 *
 * It boots its own muninn, because the slides are read from the home folder:
 * HOME is a folder made here, with pictures drawn by the browser. huginn is a
 * stub in this process.
 */
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";
import { contrastOf } from "./contrast.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("search-slides");
const HUGINN_PORT = e2ePort("search-slides/huginn");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const HOSTILE = `<img src=x onerror="window.__ran=1"> crane`;

interface Drawn {
  id: string;
  title: string;
  date: string;
  category: string;
  dark?: boolean;
  /** 4:3 instead of 16:9. */
  square?: boolean;
  /** Second and text, drawn in the middle of the picture. */
  slides: [number, string][];
}

const VIDEOS: Drawn[] = [
  { id: "craneVideo1", title: "Cranes of the harbour", date: "2026-03-01", category: "ships", dark: true, slides: [[65, "The harbour crane"], [70, "One more crane"]] },
  { id: "craneVideo2", title: "Lifting things", date: "2026-02-01", category: "ai", square: true, slides: [[3700, "A crane in the snow"]] },
  { id: "hostileVid1", title: HOSTILE, date: "2026-01-01", category: "ai", slides: [[5, `Winch ${HOSTILE}`]] },
  ...Array.from({ length: 60 }, (_, i): Drawn => ({ id: `quay${String(i).padStart(7, "0")}`, title: `Quay ${i}`, date: "2025-01-01", category: ["ships", "health", "career", "entertainment"][i % 4]!, slides: [[1, "A quay"]] })),
];

let scratch: string;
let huginn: Server;
let muninn: ChildProcess;

function startHuginn(): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const documents = VIDEOS.map(({ id, title, date, category }) => ({ id: `${category}/${id}.md`, title, date, url: `https://www.youtube.com/watch?v=${id}` }));
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/api/collection/youtube-summaries/documents") res.end(JSON.stringify({ documents }));
    else if (url.pathname === "/api/search") res.end(JSON.stringify({ results: [{ id: "a.md", title: `About ${url.searchParams.get("q")}.md`, collection: "alpha", relevance: 0.5, matchedChunks: [{ content: "crane" }], metadata: {} }], reranked: true }));
    else res.end(JSON.stringify({ documents: [], collections: [], status: "ok" }));
  });
  return new Promise((resolve) => server.listen(HUGINN_PORT, "127.0.0.1", () => resolve(server)));
}

/** Draws the text on a picture; gives the picture and the box of the text in thousandths. */
async function draw(page: Page, text: string, { dark, square }: Drawn) {
  const { data, box } = await page.evaluate(([text, dark, square]) => {
    const canvas = document.createElement("canvas");
    canvas.width = square ? 960 : 1280;
    canvas.height = 720;
    const g = canvas.getContext("2d")!;
    g.fillStyle = dark ? "#101014" : "#ffffff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = dark ? "#ffffff" : "#101014";
    g.font = "60px sans-serif";
    g.fillText(text, 200, 380);
    const width = g.measureText(text).width;
    return { data: canvas.toDataURL("image/jpeg").split(",")[1]!, box: [200 / canvas.width, 330 / 720, width / canvas.width, 65 / 720].map((x) => Math.round(x * 1000)) };
  }, [text, dark, square] as const);
  return { picture: Buffer.from(data, "base64"), line: [text, ...box] };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  await assertPortFree(PORT);
  scratch = mkdtempSync(path.join(tmpdir(), "e2e-search-slides-"));
  const bot = path.join(scratch, "bots", "slidebot");
  mkdirSync(bot, { recursive: true });
  writeFileSync(path.join(bot, "CLAUDE.md"), "# Slide bot\n");
  const page = await browser.newPage();
  for (const video of VIDEOS) {
    const dir = path.join(scratch, "home", ".muninn", "frames", "youtube", video.id);
    mkdirSync(dir, { recursive: true });
    const slides: Record<string, object> = {};
    for (const [second, text] of video.slides) {
      const { picture, line } = await draw(page, text, video);
      writeFileSync(path.join(dir, `${second}.jpg`), picture);
      slides[second] = { bytes: picture.length, lines: [line] };
    }
    writeFileSync(path.join(dir, "text.json"), JSON.stringify({ v: 1, slides }));
  }
  await page.close();
  huginn = await startHuginn();
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: path.join(scratch, "home"),
      DATABASE_URL: TEST_DATABASE_URL,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: path.join(scratch, "bots"),
      KNOWLEDGE_API_URL: `http://127.0.0.1:${HUGINN_PORT}`,
      CLAUDE_USAGE_URL: "http://127.0.0.1:9",
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `${BASE}/api/live`);
});

test.afterAll(async () => {
  muninn?.kill();
  await new Promise((resolve) => (huginn ? huginn.close(resolve) : resolve(null)));
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const cards = (page: Page) => page.locator(".card");
const count = (page: Page) => page.locator("#count");
const field = (page: Page) => page.getByRole("searchbox", { name: "Search the slides" });
const queryOf = (page: Page) => new URL(page.url()).search;

test("it searches while you type, and a card leads to the video at that second", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(count(page)).toHaveText("Newest first · one from each video. 64 slides in 63 videos.");
  await expect(cards(page).first()).toHaveAccessibleName("Cranes of the harbour, at 1:05");
  await field(page).pressSequentially("crane");
  await expect(count(page)).toContainText("4 slides in 3 videos");
  await field(page).press("Home");
  await field(page).pressSequentially("harbour ");
  await expect(count(page)).toContainText("1 slide in 1 video");
  await expect.poll(() => queryOf(page)).toBe("?q=harbour+crane");
  const card = cards(page).first();
  await expect(card).toHaveAttribute("href", "https://www.youtube.com/watch?v=craneVideo1&t=65s");
  await expect(card).toHaveAttribute("target", "_blank");
  await expect(card).toHaveAttribute("rel", "noopener noreferrer");
  await expect(card).toHaveAccessibleDescription("«The harbour crane»");
  await expect(card.locator("img")).toHaveAttribute("alt", "Slide at 1:05: The harbour crane");
  await expect(card).toContainText("1:05 · 1 Mar 2026");
  await field(page).fill("snow");
  await expect(cards(page)).toHaveAccessibleName("Lifting things, at 1:01:40");
});

test("the mark lies over the word, also on a picture of another shape", async ({ page }) => {
  for (const [q, share] of [["harbour", 1], ["snow", 0.75]] as const) {
    await page.goto(`${BASE}/search/slides?q=${q}`);
    const img = page.locator(".card img");
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    const [shot, picture, mark] = await Promise.all([".shot", ".card img", ".shot mark"].map(async (s) => (await page.locator(s).boundingBox())!));
    expect(picture!.width / shot!.width).toBeCloseTo(share, 2);
    // Where the word was drawn: canvas text starts at 200 px, and its width was measured with the same font.
    const word = await page.evaluate((q) => {
      const g = document.createElement("canvas").getContext("2d")!;
      g.font = "60px sans-serif";
      const [before, wide] = q === "harbour" ? ["The ", 1280] : ["A crane in the ", 960];
      return { left: (200 + g.measureText(before).width) / wide, width: g.measureText(q).width / wide };
    }, q);
    expect(Math.abs((mark!.x + 2 - picture!.x) / picture!.width - word.left)).toBeLessThan(0.03);
    expect(Math.abs((mark!.width - 4) / picture!.width - word.width)).toBeLessThan(0.03);
  }
});

test("a late answer does not replace a newer one", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/slides/search?q=crane&*", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page).first()).toBeVisible();
  const asked = page.waitForRequest(/q=crane&/);
  await field(page).fill("crane");
  await asked;
  await field(page).fill("harbour");
  await expect(count(page)).toContainText("1 slide in 1 video");
  const late = page.waitForResponse(/q=crane&/);
  release();
  await (await late).finished();
  await page.waitForTimeout(100);
  await expect(count(page)).toContainText("1 slide in 1 video");
  await expect(cards(page)).toHaveCount(1);
});

test("the address keeps the search, and Back steps through searches, not letters", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page).first()).toBeVisible();
  await field(page).pressSequentially("crane", { delay: 130 });
  await expect(count(page)).toContainText("4 slides");
  await page.waitForTimeout(1_600);
  await field(page).fill("quay");
  await expect(count(page)).toContainText("60 slides");
  await page.goBack();
  await expect(count(page)).toContainText("4 slides");
  await expect(field(page)).toHaveValue("crane");
  await page.goBack();
  await expect(count(page)).toContainText("Newest first");
  await expect(field(page)).toHaveValue("");
  await page.goForward();
  await expect(field(page)).toHaveValue("crane");
  await page.reload();
  await expect(field(page)).toHaveValue("crane");
  await expect(count(page)).toContainText("4 slides");
});

test("a chip narrows the search, says how many, and a second press takes it off", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=crane`);
  const chip = (name: string) => page.getByRole("button", { name });
  await expect(chip("All")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#chips button")).toHaveText(["All", "Ships 2", "AI 2"]);
  await chip("AI 2").click();
  await expect(count(page)).toContainText("2 slides in 2 videos");
  await expect(chip("AI 2")).toHaveAttribute("aria-pressed", "true");
  await expect(chip("AI 2")).toBeFocused();
  await expect(chip("Ships 2")).toBeVisible();
  expect(queryOf(page)).toBe("?q=crane&cat=ai");
  await chip("AI 2").click();
  await expect(count(page)).toContainText("4 slides in 3 videos");
  await page.goBack();
  await expect(count(page)).toContainText("2 slides in 2 videos");
});

test("«Show more» after 48, and / puts the cursor in the field", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=quay`);
  await expect(cards(page)).toHaveCount(48);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(cards(page)).toHaveCount(60);
  await expect(cards(page).nth(48)).toBeFocused();
  await expect(page.getByRole("button", { name: "Show more" })).toBeHidden();
  await page.keyboard.press("/");
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("quay");
});

test("nothing found, and the way to the same search in documents and back", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(page.locator("#elsewhere")).toBeHidden();
  await field(page).fill("nowhere & never");
  await expect(count(page)).toContainText("No slide says that");
  await expect(cards(page)).toHaveCount(0);
  await expect(page.locator("#elsewhere a")).toBeVisible();
  await expect(page.locator("#elsewhere a")).toHaveAttribute("href", "/search?q=nowhere+%26+never");
  await page.getByRole("navigation", { name: "Search in" }).getByRole("link", { name: "Documents" }).click();
  await expect(page.locator("#searchInput")).toHaveValue("nowhere & never");
  await page.locator("#searchInput").fill("harbour");
  await page.getByRole("navigation", { name: "Search in" }).getByRole("link", { name: "Slides" }).click();
  await expect(field(page)).toHaveValue("harbour");
  await expect(cards(page)).toHaveCount(1);
});

test("/search says how many slides say it too, and its results do not wait for that", async ({ page }) => {
  await page.goto(`${BASE}/search`);
  const line = page.locator("#slidesLine");
  await expect(line).toBeHidden();
  const search = async (q: string) => {
    await page.locator("#searchInput").fill(q);
    await page.locator("#searchInput").press("Enter");
  };
  await search("crane");
  await expect(line.getByRole("link")).toHaveText("4 slides in 3 videos say this too");
  await expect(line.getByRole("link")).toHaveAttribute("href", "/search/slides?q=crane");
  await search("harbour");
  await expect(line).toHaveText("1 slide in 1 video says this too");
  const answered = page.waitForResponse(/slides\/search\?q=nowhere/);
  await search("nowhere");
  await answered;
  await expect(page.locator(".result-card")).toContainText("About nowhere");
  await expect(line).toBeHidden();

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/slides/search?q=snow*", async (route) => {
    await held;
    await route.continue();
  });
  await search("snow");
  await expect(page.locator(".result-card")).toContainText("About snow");
  await expect(line).toBeHidden();
  await search("harbour");
  await expect(line).toHaveText("1 slide in 1 video says this too");
  const late = page.waitForResponse(/slides\/search\?q=snow/);
  release();
  await (await late).finished();
  await page.waitForTimeout(100);
  await expect(line.getByRole("link")).toHaveAttribute("href", "/search/slides?q=harbour");
  await page.goto(`${BASE}/search?q=crane`);
  await expect(line).toHaveText("4 slides in 3 videos say this too");
});

test("markup in a title or on a slide is shown as text", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=winch`);
  await expect(cards(page).locator("b")).toHaveText(HOSTILE);
  await expect(cards(page).locator(".said")).toHaveText(`«Winch ${HOSTILE}»`);
  await expect(cards(page).locator("img")).toHaveCount(1);
  expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBeUndefined();
});

test("a phone: one column, nothing wider than the screen, targets to press", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(`${BASE}/search/slides?q=crane`);
  await expect(cards(page)).toHaveCount(3);
  const lefts = await cards(page).evaluateAll((all) => all.map((c) => c.getBoundingClientRect().left));
  expect(new Set(lefts).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  const heights = await page.locator(".slides a, .slides button:visible, .slides input").evaluateAll((all) => all.filter((e) => !e.closest("p")).map((e) => e.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(6);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(40);
  // Every chip is on one line then, which scrolls by itself.
  await page.goto(`${BASE}/search/slides`);
  await expect(page.locator("#chips button")).toHaveCount(6);
  expect(await page.locator("#chips").evaluate((chips) => chips.scrollWidth > chips.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.goto(`${BASE}/search?q=crane`);
  await expect(page.locator("#slidesLine a")).toBeVisible();
  for (const target of ["#slidesLine a", ".search-switch a >> nth=0", ".search-switch a >> nth=1"]) {
    expect((await page.locator(target).boundingBox())!.height).toBeGreaterThanOrEqual(40);
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme}: every text can be read, and the mark is seen on a dark and on a light slide`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto(`${BASE}/search/slides?q=crane`);
    await expect(cards(page)).toHaveCount(3);
    for (const text of ["#count", "#count b", ".lead", ".card b", ".card .said", ".card > span:last-child", "#chips button[aria-pressed=true]", "#chips button[aria-pressed=false]", ".search-switch a[aria-current]", ".search-switch a:not([aria-current])", "#elsewhere", "#elsewhere a"]) {
      expect(await contrastOf(page.locator(text).first()), text).toBeGreaterThanOrEqual(4.5);
    }
    const rings = await page.locator(".shot mark").first().evaluate((mark) => getComputedStyle(mark).boxShadow.match(/rgba?\([^)]+\)/g)!);
    const luminance = (rgb: string) => {
      const [r, g, b] = rgb.match(/[\d.]+/g)!.map((v) => (Number(v) / 255 <= 0.04045 ? Number(v) / 255 / 12.92 : ((Number(v) / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    for (const slide of ["rgb(16, 16, 20)", "rgb(255, 255, 255)"]) {
      const contrast = (ring: string) => (Math.max(luminance(ring), luminance(slide)) + 0.05) / (Math.min(luminance(ring), luminance(slide)) + 0.05);
      expect(Math.max(...rings.map(contrast)), slide).toBeGreaterThanOrEqual(4.5);
    }
  });
}
