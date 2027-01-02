/**
 * What is new in a summary, on `/summaries`: the share in the lists, and the marks and folds
 * drawn over an open summary. Its own muninn has a bot with `"summaryCompare": true` (the switch)
 * and no scheduler, so nothing compares: each test seeds `summary_compares` and `summary_points`.
 * A fake huginn serves the texts, which are all invented.
 */
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { faint, paintedMeasure, THEMES } from "./contrast.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("summaries-new");
const HUGINN_PORT = e2ePort("summaries-new/huginn");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const BOT = "e2enew";

const WIDE = "harbour/A wide block.md";
const WIDE_TEXT = [
  "## The command",
  "The pump is started from the quay with one long command that nobody remembers.",
  "",
  "```",
  `start-the-harbour-pump ${"--with-another-long-option=value ".repeat(20)}`,
  "```",
  "",
  `- [example.test/${"a_long_name_".repeat(20)}](https://example.test/long)`,
].join("\n");

const PUMP = "harbour/The pump on the quay.md";
const PUMP_TEXT = [
  "*A harbour master explains how one old pump keeps the whole quay dry through the winter.*",
  "",
  "## Key takeaways",
  "- 🚤 **The pump runs at night:** it is cheaper then, and the harbour saves $5 million a year.",
  "- ⚓ **Two seals wear out:** the crew changes both of them every spring.",
  "- **Salt is the worst enemy:** it eats the steel from the inside.",
  "- **A new sensor** tells the crew when the water rises too fast.",
  "",
  "## Why the quay floods",
  "- The tide comes in through the old drains under the market.",
  "- The wall was built for a harbour that was half as large.",
  "",
  "## The repair plan",
  "",
  "| Year | Work |",
  "|---|---|",
  "| 2030 | New seals |",
  "",
  "Short line.",
  "",
  "The crew means to replace the whole pump in the third year of the plan.",
  "",
  "1. First the crew drains the chamber below the market hall.",
  "2. Then a diver looks at the intake under the quay wall.",
  "3. Last the new motor is lowered in from a boat with a crane.",
].join("\n");
const PUMP_VERDICTS = ["new", "part:the harbour saves $5 million a year", "had", "had", "new", "had", "had", "part:in the third year", "new", "had", "new"];
const PUMP_AGAIN = "harbour/Another pump.md";
const PLAIN = "harbour/Never compared.md";
const OLD = "harbour/The old seals.md";
const OLD_MD = `The older summary ${"says a little more about seals. ".repeat(3)}`;

/** id -> text. */
let texts: Record<string, string> = {};
const DATES: Record<string, string> = { [PUMP]: "2026-12-02", [PUMP_AGAIN]: "2026-12-02", [PLAIN]: "2026-12-02", [WIDE]: "2026-12-01", [OLD]: "2026-10-21" };
const MODIFIED: Record<string, string> = { [PUMP]: "T08:00:00", [PUMP_AGAIN]: "T07:00:00", [PLAIN]: "T12:00:00" };

const sql = postgres(TEST_DB, { max: 1, onnotice: () => {} });
const clean = () => sql`DELETE FROM summary_compares WHERE doc_id LIKE 'harbour/%'`;
const url = (id: string) => `https://example.test/${encodeURIComponent(id)}`;

/** What the job reads from the text. In a process of its own: Playwright runs on node, which cannot load `read.ts`. */
function jobReads(text: string): { points: { heading: string; text: string }[]; hash: string } {
  const code = `
    import { pointsOf } from "./src/summaries/compare/points.ts";
    import { pointsHashOf } from "./src/summaries/compare/read.ts";
    const points = pointsOf(await Bun.stdin.text());
    console.log(JSON.stringify({ points, hash: pointsHashOf(points) }));`;
  return JSON.parse(execFileSync("bun", ["-e", code], { cwd: REPO_ROOT, input: text, env: { ...process.env, DATABASE_URL: TEST_DB }, encoding: "utf8" }));
}

/** Stores a finished comparison: a verdict for each of the points the job would read from the text. */
async function compared(id: string, text: string, verdicts: string[], at = new Date("2026-12-02T10:00:00Z")): Promise<void> {
  const { points, hash } = jobReads(text);
  expect(points).toHaveLength(verdicts.length);
  const kinds = verdicts.map((v) => v.split(":")[0]!);
  const count = (kind: string) => kinds.filter((k) => k === kind).length;
  await sql`DELETE FROM summary_compares WHERE doc_id = ${id}`;
  await sql`
    INSERT INTO summary_compares (collection, doc_id, url, saved_at, modified_time, points_hash, point_count, model, compare_state, compared_at, points_counted, points_had, points_part)
    VALUES ('youtube-summaries', ${id}, ${url(id)}, '2026-12-20', 'm', ${hash}, ${points.length}, 'm', 'done', ${at}, ${points.length - count("opens")}, ${count("had")}, ${count("part")})`;
  for (const [n, verdict] of verdicts.entries()) {
    const [kind, ...news] = verdict.split(":");
    // One of the older summaries is not there any more.
    const older = kind === "new" ? null : n === 2 ? "harbour/Gone.md" : OLD;
    await sql`
      INSERT INTO summary_points (collection, doc_id, n, heading, text, embedding, verdict, news, older_collection, older_doc_id, older_url, older_heading, older_text, older_author, older_day)
      VALUES ('youtube-summaries', ${id}, ${n}, ${points[n]!.heading}, ${points[n]!.text}, array_fill(0.1, ARRAY[768])::halfvec, ${kind!}, ${news},
        ${older && "youtube-summaries"}, ${older}, ${older && url(older)}, ${older && ""}, ${older && `What was said before, number ${n}.`}, ${older && "A. Keeper"}, ${older && "2026-10-21"})`;
  }
}

let server: ChildProcess | undefined;
let huginn: Server | undefined;
let botsRoot = "";

test.beforeAll(async () => {
  await assertPortFree(PORT);
  await assertPortFree(HUGINN_PORT);
  botsRoot = mkdtempSync(path.join(tmpdir(), "muninn-e2e-new-"));
  mkdirSync(path.join(botsRoot, BOT));
  writeFileSync(path.join(botsRoot, BOT, "CLAUDE.md"), "# A bot for one spec\n");
  writeFileSync(path.join(botsRoot, BOT, "config.json"), JSON.stringify({ summaryCompare: true }));
  huginn = createServer((req, res) => {
    const asked = new URL(req.url ?? "/", "http://x");
    const p = decodeURIComponent(asked.pathname);
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (p === "/api/collection/youtube-summaries/documents") return json({ documents: Object.keys(texts).map((id) => ({ id, url: url(id), date: DATES[id], modifiedTime: `${DATES[id]}${MODIFIED[id] ?? "T00:00:00"}` })) });
    const id = p.split("/api/document/youtube-summaries/")[1];
    if (id && texts[id] !== undefined) {
      if (asked.searchParams.get("raw") !== "1") return json({ id, text: texts[id], metadata: {} });
      res.writeHead(200, { "content-type": "text/markdown" });
      return res.end(`---\ndate: "2026-12-01"\n---\n\n${texts[id]}\n`);
    }
    return json({});
  });
  await new Promise<void>((resolve) => huginn!.listen(HUGINN_PORT, "127.0.0.1", resolve));
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: botsRoot,
      SUMMARIZER_BOT: BOT,
      KNOWLEDGE_API_URL: `http://127.0.0.1:${HUGINN_PORT}`,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/live`);
});

test.afterAll(async () => {
  await clean();
  await sql.end();
  server?.kill("SIGTERM");
  huginn?.close();
  if (botsRoot) rmSync(botsRoot, { recursive: true, force: true });
});

/** The day after the newest: the rail shows 14 days. */
const NOW = "2026-12-03T12:00:00Z";

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  texts = { [WIDE]: WIDE_TEXT, [PUMP]: PUMP_TEXT, [PUMP_AGAIN]: "The second pump stands on the other side of the harbour.", [PLAIN]: PUMP_TEXT, [OLD]: OLD_MD };
  await clean();
  await compared(PUMP, PUMP_TEXT, PUMP_VERDICTS);
  await compared(PUMP_AGAIN, texts[PUMP_AGAIN]!, ["new"]);
  await compared(OLD, OLD_MD, ["new"]);
});

const main = (page: Page) => page.locator("#sumArticleMain");
const point = (page: Page, words: string) => main(page).locator(".sum-new-pt", { hasText: words });
const fold = (page: Page, words: string) => main(page).getByRole("button", { name: words });
const onSwitch = (page: Page, name: string) => main(page).locator(".sum-new-switch").getByRole("button", { name });

async function open(page: Page, id: string, { marked = true } = {}): Promise<void> {
  const answer = page.waitForResponse((r) => r.url().includes("/api/summaries/new/doc"));
  await page.goto(`${BASE}/summaries?doc=${encodeURIComponent(id)}&source=youtube`);
  await (await answer).finished();
  await expect(page.locator("#sumArticleBody")).toBeVisible();
  if (marked) await expect(page.locator("#sumNewLine")).toBeVisible();
  // The panel slides in: its boxes are read when it stands still.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
}
const sideways = (page: Page) =>
  page.evaluate(() => ["html", "#docPanelBody"].map((s) => document.querySelector(s)!).map((e) => e.scrollWidth - e.clientWidth));

test("a wide code block never draws the text under the side panels", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, WIDE, { marked: false });
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  const [left, text, right] = [await box("#sumLatestRail"), await box("#sumArticleMain"), await box("#sumRightRail")];
  expect(text.x).toBeGreaterThanOrEqual(left.x + left.width);
  expect(text.x + text.width).toBeLessThanOrEqual(right.x);
  await expect(main(page).locator("pre")).toBeVisible();
  // A long address breaks inside the text; the code block scrolls in itself.
  const link = await main(page).locator("li a").boundingBox();
  expect(link!.x + link!.width).toBeLessThanOrEqual(text.x + text.width);
  expect(await sideways(page)).toEqual([0, 0]);
});

test("the lists: the share of what is all new, sorted within the day on a press, and remembered", async ({ page }) => {
  await page.goto(`${BASE}/summaries#shelf`);
  const rows = page.locator(".recent-item");
  const row = (id: string) => page.locator(`.recent-item[data-doc-id="${id}"]`);
  const order = () => rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-doc-id")));
  await expect(row(PUMP).locator(".sum-new-share")).toHaveText("36% new");
  await expect(row(PUMP).locator(".sum-new-share")).toHaveAttribute("title", "4 of 11 points are new to your library, 2 are new in part, and 5 you had.");
  await expect(row(PUMP_AGAIN).locator(".sum-new-share")).toHaveText("100% new");
  await expect(row(PLAIN)).toBeVisible();
  await expect(row(PLAIN).locator(".sum-new-share")).toHaveCount(0);
  expect(await order()).toEqual([PLAIN, PUMP, PUMP_AGAIN, WIDE, OLD]);

  const first = page.getByRole("button", { name: "Most new first" });
  await first.press("Enter");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  // The oldest day has one that is all new: it stays last.
  const sorted = [PUMP_AGAIN, PUMP, PLAIN, WIDE, OLD];
  await expect.poll(order).toEqual(sorted);
  await page.reload();
  await expect.poll(order).toEqual(sorted);
  await expect(first).toHaveAttribute("aria-pressed", "true");

  // The rail has the share, and keeps its order.
  await row(PUMP).click();
  await expect(page.locator(`.sum-latest-row[data-doc-id="${PUMP}"] .sum-new-share`)).toHaveText("36% new");
  expect(await page.locator(".sum-latest-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-doc-id")))).toEqual([PLAIN, PUMP, PUMP_AGAIN, WIDE]);
});

test("an open summary: what the reader had is folded, and opens with the older point and its summary", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, PUMP);
  await expect(page.locator("#sumNewLine p")).toHaveText("4 of 11 points are new to your library, 2 are new in part, and 5 you had.");
  const seals = fold(page, "2 points you had: Two seals wear out; Salt is the worst enemy");
  await expect(seals).toHaveAttribute("aria-expanded", "false");
  await expect(point(page, "Two seals wear out")).toBeHidden();
  // In the card, in its list; the lede is not folded and has its mark.
  expect(await seals.evaluate((b) => [b.parentElement!.localName, b.parentElement!.parentElement!.localName, !!b.closest(".sum-takeaways")])).toEqual(["li", "ul", true]);
  await expect(page.locator(".sum-tldr .sum-new-new")).toContainText("New: A harbour master explains");
  await expect(point(page, "The pump runs at night").locator("mark")).toHaveText("new: the harbour saves $5 million a year");

  // The heading over nothing but folded points says so; the table and the short line are as they were.
  await expect(main(page).getByRole("heading", { name: "Why the quay floods · you had all of it" })).toBeVisible();
  await expect(main(page).getByRole("heading", { name: "The repair plan", exact: true })).toBeVisible();
  await expect(main(page).locator("table")).toBeVisible();
  expect(await main(page).locator("p", { hasText: /^Short line\.$/ }).getAttribute("class")).toBeNull();
  // The numbers of the numbered list stand, with one of them folded.
  expect(await point(page, "Last the new motor").getAttribute("value")).toBe("3");
  await expect(page.locator("#sumOutline a")).toHaveText(["Key takeaways", "Why the quay floods", "The repair plan"]);

  // By mouse.
  await seals.click();
  await expect(seals).toHaveAttribute("aria-expanded", "true");
  const wear = point(page, "Two seals wear out");
  await expect(wear).toBeVisible();
  await expect(wear.locator("summary")).toHaveText(/^You had this: 21 Oct, A\. Keeper$/);
  await expect(wear.locator(".sum-new-old")).toContainText("What was said before, number 2.");
  await expect(wear.locator(".sum-new-old")).toContainText("Gone · YouTube");
  await expect(wear.locator("a")).toHaveCount(0);
  await seals.click();
  await expect(wear).toBeHidden();

  // By keyboard, to the older summary, which opens in place.
  const floods = fold(page, "2 points you had: The tide comes in");
  await floods.focus();
  await page.keyboard.press("Enter");
  await expect(point(page, "The tide comes in")).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(point(page, "The tide comes in").getByRole("link", { name: "The old seals" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#docPanelTitle")).toHaveText("The old seals");
  await expect(page.locator("#sumNewLine p")).toHaveText("The one point is new to your library.");
  await expect(page.locator("#sumNewFrom")).toHaveCount(0);
  await expect(page.locator(".sum-new-switch")).toBeHidden();
});

test("the panel over Similar names where most came from", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, PUMP);
  const from = page.getByRole("region", { name: "Where most of it came from" });
  await expect(from.locator("li")).toHaveText(["The old seals21 Oct, A. Keeper · 6 points", "Gone21 Oct, A. Keeper · 1 point"]);
  const [a, b] = [await from.boundingBox(), await page.locator("#docSimilarPanel").boundingBox()];
  expect(a!.y + a!.height).toBeLessThanOrEqual(b!.y);
  await from.getByRole("link", { name: "The old seals" }).click();
  await expect(page.locator("#docPanelTitle")).toHaveText("The old seals");
});

test("«Show all» is remembered, and leaves nothing folded", async ({ page }) => {
  await open(page, PUMP);
  await onSwitch(page, "Show all").press("Space");
  await expect(onSwitch(page, "Show all")).toBeFocused();
  await expect(main(page).locator(".sum-new-fold, .sum-new-all, .sum-new-folded")).toHaveCount(0);
  await page.reload();
  await expect(onSwitch(page, "Show all")).toHaveAttribute("aria-pressed", "true");
  const wear = point(page, "Two seals wear out");
  await expect(wear).toBeVisible();
  await expect(wear.locator(".sum-new-old")).toBeHidden();
  await onSwitch(page, "Fold what I had").click();
  await expect(wear).toBeHidden();
});

test("a summary that is not compared, or whose comparison failed, is as it was before", async ({ page }) => {
  const html = async (id: string) => {
    await open(page, id, { marked: false });
    await expect(page.locator("#docPanelBody [class*='sum-new']:not(.sum-latest-row *)")).toHaveCount(0);
    return main(page).locator("#sumArticleBody").innerHTML();
  };
  const plain = await html(PLAIN);
  expect(plain).toContain("The pump runs at night");
  await sql`UPDATE summary_compares SET compare_state = 'failed' WHERE doc_id = ${PUMP}`;
  expect(await html(PUMP)).toBe(plain);
  await expect(page.locator(`.sum-latest-row[data-doc-id="${PUMP}"] .sum-new-share`)).toHaveCount(0);
});

test("made again while it is open: the old marks go at once, and the new ones come by themselves", async ({ page }) => {
  await page.clock.install({ time: NOW });
  await open(page, PUMP);
  const again = "*Another text about the same pump, written afresh by another kind of summary.*\n\n- The crew has a plan for the next ten years of the harbour.";
  texts[PUMP] = again;
  await page.evaluate((id) => (window as unknown as { openSummaryDoc: (...a: string[]) => void }).openSummaryDoc(id, "", "youtube"), PUMP);
  await expect(main(page)).toContainText("written afresh");
  await expect(page.locator("#sumNewLine")).toHaveCount(0);
  await expect(main(page).locator("[class*='sum-new']")).toHaveCount(0);
  await compared(PUMP, again, ["new", "new"], new Date("2026-12-02T11:00:00Z"));
  await expect(page.locator("#sumNewLine")).toHaveCount(0);
  await page.clock.runFor(31_000);
  await expect(page.locator("#sumNewLine p")).toHaveText("All 2 points are new to your library.");
  await expect(page.locator(`.sum-latest-row[data-doc-id="${PUMP}"] .sum-new-share`)).toHaveText("100% new");
});

test("made again with a line more, and every old one kept: nothing is drawn until the new comparison is there", async ({ page }) => {
  await page.clock.install({ time: NOW });
  const again = `${PUMP_TEXT}\n4. A new drain is dug under the market hall before the next winter.`;
  texts[PUMP] = again;
  await open(page, PUMP, { marked: false });
  const second = page.waitForResponse((r) => r.url().includes("/api/summaries/new/doc"));
  await page.clock.runFor(31_000);
  await (await second).finished();
  await expect(main(page)).toContainText("A new drain is dug");
  await expect(page.locator("#docPanelBody [class*='sum-new']:not(.sum-latest-row *)")).toHaveCount(0);
  await compared(PUMP, again, [...PUMP_VERDICTS, "new"], new Date("2026-12-02T11:00:00Z"));
  await page.clock.runFor(31_000);
  await expect(page.locator("#sumNewLine p")).toContainText("5 of 12 points");
  await expect(main(page).locator(".sum-new-pt.sum-new-new", { hasText: "A new drain is dug" })).toBeVisible();
});

test("an ask that fails is made again, and none after the comparison is there", async ({ page }) => {
  await page.clock.install({ time: NOW });
  // A stored point that stands nowhere in the text has no mark, and nothing else.
  await sql`UPDATE summary_points SET text = 'Words that stand nowhere in the whole text' WHERE doc_id = ${PUMP} AND n = 10`;
  let asked = 0;
  await page.route("**/api/summaries/new/doc?*", (route) => {
    asked++;
    if (asked === 1) return route.abort();
    if (asked === 2) return route.fulfill({ status: 500, body: "no" });
    if (asked === 3) return route.fulfill({ json: { waiting: false, comparison: null, error: "What is new could not be read." } });
    return route.continue();
  });
  await page.goto(`${BASE}/summaries?doc=${encodeURIComponent(PUMP)}&source=youtube`);
  for (const times of [1, 2, 3]) {
    await expect.poll(() => asked).toBe(times);
    await expect(page.locator("#sumNewLine")).toHaveCount(0);
    await page.clock.runFor(31_000);
  }
  await expect(page.locator("#sumNewLine p")).toContainText("4 of 11 points");
  await expect(main(page).locator(".sum-new-pt")).toHaveCount(10);
  // The question to the server after it: an ask made before that is counted by then.
  const later = async () => {
    await page.clock.runFor(95_000);
    await page.evaluate(() => fetch("/api/live"));
    return asked;
  };
  expect(await later()).toBe(4);

  // Refused: the same question gets the same answer.
  await page.route("**/api/summaries/new/doc?*", (route) => (asked++, route.fulfill({ status: 400, json: { error: "no" } })));
  await page.reload();
  await expect.poll(() => asked).toBe(5);
  await expect(page.locator("#sumArticleBody")).toBeVisible();
  expect(await later()).toBe(5);
});

test("what is copied is the summary's own text, whole, however the folds stand", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  const press = async () => {
    await page.keyboard.press("ControlOrMeta+c");
    return page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const read = async (type: string) => (await item!.getType(type)).text();
      return { text: await read("text/plain"), html: await read("text/html") };
    });
  };
  /** From what stands over our line to the end of the text. */
  const copy = async () => {
    await page.evaluate(() => {
      const body = document.querySelector("#sumArticleBody")!;
      getSelection()!.setBaseAndExtent(document.querySelector("#sumHero")!, 0, body, body.childNodes.length);
    });
    const copied = await press();
    // The names of our marks go along in the html; their looks do not.
    return { ...copied, html: copied.html.replace(/<\/?mark[^>]*>| class="sum-new[^"]*"| value="\d"/g, "") };
  };
  await open(page, PLAIN, { marked: false });
  const before = await copy();
  expect(before.text).toContain("it eats the steel from the inside.");
  await open(page, PUMP);
  const same = async () => {
    const { text, html } = await copy();
    expect(text).toBe(before.text);
    expect(html).toBe(before.html);
  };
  await same();
  // With all open, and an older point, which is gone for the copy, first on the screen: the text must not move.
  for (const button of await main(page).locator(".sum-new-fold button").all()) await button.click();
  await page.setViewportSize({ width: 1280, height: 400 });
  const scrolled = () => page.evaluate(() => document.querySelector("#docPanelBody")!.scrollTop);
  await main(page).locator("li.sum-new-had .sum-new-old").nth(2).evaluate((e) => e.scrollIntoView());
  const at = await scrolled();
  expect(at).toBeGreaterThan(0);
  await same();
  await expect(page.locator("#docPanelBody")).not.toHaveClass(/sum-new-copying/);
  expect(await scrolled()).toBe(at);
  await onSwitch(page, "Show all").click();
  await same();

  // An older point alone, as a press three times marks it: to the start of what comes after it.
  await onSwitch(page, "Fold what I had").click();
  await fold(page, "2 points you had: Two seals wear out").click();
  await page.evaluate(() => {
    const [old, next] = [document.querySelector(".sum-takeaways li.sum-new-had .sum-new-old")!, document.querySelector(".sum-takeaways li.sum-new-had + li")!];
    getSelection()!.setBaseAndExtent(old.firstChild!, 0, next, 0);
  });
  expect((await press()).text).toMatch(/^What was said before, number 2\.\s*Gone · YouTube\s*$/);

  // From the whole page, also what is beside the text.
  await page.evaluate(() => getSelection()!.selectAllChildren(document.body));
  const all = (await press()).text;
  expect(all).toContain("it eats the steel from the inside.");
  expect(all).not.toMatch(/What was said before|Where most of it came from/);
});

test("what is printed has no marks, and the folded points are there", async ({ page }) => {
  await open(page, PUMP);
  await page.emulateMedia({ media: "print" });
  for (const words of ["Two seals wear out", "The tide comes in", "Then a diver looks"]) {
    const line = point(page, words);
    await expect(line).toBeVisible();
    // Its words, not an empty box.
    expect((await line.boundingBox())!.height).toBeGreaterThan(10);
    expect(await line.evaluate((e) => [getComputedStyle(e).display, getComputedStyle(e).contentVisibility])).toEqual(["list-item", "visible"]);
  }
  await expect(page.locator("#sumNewLine, .sum-new-fold, .sum-new-under, #sumNewFrom").filter({ visible: true })).toHaveCount(0);
  expect(await point(page, "Two seals wear out").evaluate((e) => getComputedStyle(e, "::before").content)).toBe("none");
});

test("a folded point takes no room, and the browser's search for its words opens its fold", async ({ page }) => {
  await open(page, PUMP);
  const wear = point(page, "Two seals wear out");
  await expect(wear).toBeHidden();
  // As high as when nothing of it is drawn at all.
  const high = () => main(page).evaluate((e) => e.getBoundingClientRect().height);
  const before = await high();
  const gone = await page.addStyleTag({ content: ".sum-new-folded { display: none !important; }" });
  expect(await high()).toBe(before);
  await gone.evaluate((e) => (e as Element).remove());
  // The two that stay and the fold: no empty bullet to a screen reader.
  await expect(main(page).locator(".sum-takeaways").getByRole("listitem")).toHaveCount(3);

  const seals = fold(page, "2 points you had: Two seals wear out");
  // A text in the address is looked for the same way as in the browser's own search field.
  await page.evaluate(() => { location.hash = ":~:text=eats%20the%20steel"; });
  await expect(seals).toHaveAttribute("aria-expanded", "true");
  await expect(wear).toBeVisible();
  await expect(point(page, "Salt is the worst enemy")).toBeVisible();
  await expect(main(page).locator(".sum-takeaways").getByRole("listitem")).toHaveCount(5);
  await expect(fold(page, "2 points you had: The tide comes in")).toHaveAttribute("aria-expanded", "false");
  await seals.click();
  await expect(wear).toBeHidden();
});

test("a link to an older summary: focus goes to the new text, and a modifier key opens a new tab", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const from = () => page.getByRole("region", { name: "Where most of it came from" }).getByRole("link", { name: "The old seals" });
  const inPoint = () => point(page, "The pump runs at night").getByRole("link", { name: "The old seals" });
  for (const link of [from, inPoint]) {
    await open(page, PUMP);
    await point(page, "The pump runs at night").locator("summary").press("Enter");
    const tab = context.waitForEvent("page");
    await link().press("ControlOrMeta+Enter");
    await (await tab).close();
    await expect(page.locator("#docPanelTitle")).toHaveText("The pump on the quay");
    await link().press("Enter");
    await expect(page.locator("#docPanelTitle")).toHaveText("The old seals");
    await expect(page.locator("#sumArticleBody")).toContainText("The older summary");
    await expect(main(page)).toBeFocused();
  }
});

test("a phone: nothing is wider than the page, in the list and in the text, folded or open", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${BASE}/summaries#shelf`);
  await expect(page.locator(".recent-item .sum-new-share").first()).toBeVisible();
  expect((await sideways(page))[0]).toBe(0);
  await open(page, PUMP);
  expect(await sideways(page)).toEqual([0, 0]);
  for (const button of await main(page).locator(".sum-new-fold button").all()) await button.click();
  await expect(point(page, "Two seals wear out")).toBeVisible();
  expect(await sideways(page)).toEqual([0, 0]);
  // The bars stand inside the page, clear of the letters.
  for (const id of await main(page).locator(".sum-new-pt").all()) {
    const left = await id.evaluate((e) => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e, "::before").left));
    expect(left).toBeGreaterThan(0);
  }
});

test("words have 4.5 to 1 and shapes 3 to 1, in every theme and on every ground", async ({ page }) => {
  await open(page, PUMP);
  for (const button of await main(page).locator(".sum-new-fold button").all()) await button.click();
  expect((await faint(page)).filter((f) => f.includes("sum-new"))).toEqual([]);
  const weak = await page.evaluate(([themes, contrast]) => {
    const out: string[] = [];
    let measured = 0;
    for (const host of document.querySelectorAll(".sum-new-pt")) {
      const kind = ["new", "part", "had"].find((k) => host.classList.contains(`sum-new-${k}`))!;
      const bar = document.createElement("i");
      bar.className = `sum-new-bar sum-new-bar-${kind}`;
      host.append(bar);
      for (const [theme, palette] of themes) {
        document.documentElement.dataset.theme = theme;
        if (palette) document.documentElement.dataset.palette = palette;
        else delete document.documentElement.dataset.palette;
        measured++;
        const same = getComputedStyle(host, "::before").backgroundColor === getComputedStyle(bar).backgroundColor;
        const ratio = contrast(bar, false, true);
        if (!same || ratio < 3) out.push(`${theme} ${palette} ${kind}: ${ratio.toFixed(2)}`);
      }
      bar.remove();
    }
    return { measured, out };
  }, [THEMES as [string, string][], await paintedMeasure(page)] as const);
  expect(weak.measured).toBe(11 * THEMES.length);
  expect(weak.out).toEqual([]);
});
