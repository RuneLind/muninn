/**
 * `/plans`: which running plans stand still, and the count of how often the
 * board is opened.
 *
 * What only a real page can prove:
 *
 *   1. **Every state of the ledger, three ways in**: a plain load, a load with
 *      `?still=1`, and the board's own Reload, which copies only the fields its
 *      parser knows. While the ledger cannot tell, no card is said to stand
 *      still, the toggle is disabled with the reason in words, and a saved
 *      `?still=1` does not leave an empty board.
 *   2. **The count is one line per opening**, in a file, and a failure of it is
 *      not on the board.
 *   3. **The line and the toggle fit** on a laptop and a phone.
 *
 * The ledger is an in-process server that answers what `ledger` holds; the
 * muninn is this spec's own, on a mkdtemp wiki registered as `mimir`. Playwright
 * drives the browser, so `navigator.webdriver` is true and nothing is counted
 * unless a test says otherwise (`asPerson`).
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { todayOslo } from "../src/utils/date-hash.ts";

const PORT = e2ePort("plans-still");
const LEDGER_PORT = e2ePort("plans-still/ledger");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const DAY = 86_400_000;
/** Noon UTC some days ago: the same calendar day in Oslo all year. */
const noon = (daysAgo: number) => new Date(Math.floor(Date.now() / DAY) * DAY - daysAgo * DAY + DAY / 2);
/** The page says 47 or 48 days for a fixture 47 UTC days old, in the hour or two
 *  when Oslo has the next day already. The day itself is fixed. */
const DAYS = "4[78] days";
const inWords = (d: Date) => {
  // The page's year is Oslo's, an hour ahead of the runner's at New Year.
  const year = String(d.getUTCFullYear()) === todayOslo(Date.now()).slice(0, 4) ? {} : ({ year: "numeric" } as const);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", ...year, timeZone: "UTC" }).format(d);
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

const pr = (prNumber: number, at: Date | null) => ({ repo: "RuneLind/muninn", prNumber, state: "merged", mergedAt: at?.toISOString() ?? null, url: `https://example.test/pull/${prNumber}` });
/** Three shipped plans with a cost: the fewest that let the board show money. */
const PRICED = [1, 2, 3].map((n) => ({ slug: `shed-${n}-plan`, planStatus: "shipped", costUSD: 30, landed: 1, merges: 1, prs: [pr(n, noon(90))] }));
const ROWS = [
  { slug: "lantern-plan", prs: [pr(12, noon(47)), pr(11, noon(100))] },
  { slug: "kettle-plan", prs: [pr(13, noon(3))] },
  // A merged pull request with no date: when the last one was is not known.
  { slug: "bucket-plan", prs: [pr(14, noon(80)), pr(15, null)] },
  { slug: "saddle-plan", prs: [pr(16, noon(80))] },
  // `ladder-plan` has no row.
];
const built = { configured: true, generatedAt: noon(0).toISOString(), refreshedAt: noon(0).toISOString(), refreshError: null };

/** What the made-up ledger answers; null cuts the connection. */
type Answer = Record<string, unknown> | null;
let ledger: Answer = null;

const CAN_TELL = {
  "answers": { ...built, plans: [...PRICED, ...ROWS] },
  "too few prices to show money": { ...built, plans: ROWS },
};
const CANNOT_TELL: Record<string, [Answer, RegExp]> = {
  "does not answer": [null, /did not answer/],
  "the last rebuild failed": [{ ...built, refreshError: "boom", plans: [...PRICED, ...ROWS] }, /last rebuild failed/],
  "no folder of plans": [{ ...built, configured: false, refreshedAt: null, plans: [] }, /no plans directory/],
  "nothing built yet": [{ ...built, refreshedAt: null, plans: [] }, /has not built anything yet/],
};

const plan = (slug: string, status: string, date: string | null, body = "") =>
  `---\ntitle: ${slug.replace("-", " ")}\nplan_status: ${status}\n${date ? `status_date: ${date}\n` : ""}---\n\n# ${slug}\n\n${body}\n`;
const YOU = '<NextMoves>\n\n<Lane kind="you" who="Owner">\n\n- **Oil the hinges.** Before the frost.\n\n</Lane>\n\n</NextMoves>';

let root = "";
let logDir = "";
let muninn: ChildProcess | undefined;
let stub: Server | undefined;

const queueFile = () => path.join(root, "plans", "queue.yaml");
const opened = async () => (await readFile(path.join(logDir, "opened.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean);

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-still-"));
  logDir = await mkdtemp(path.join(tmpdir(), "muninn-e2e-still-log-"));
  await mkdir(path.join(root, "plans"));
  const files: Record<string, string> = {
    "lantern-plan": plan("lantern-plan", "in-flight", iso(noon(2)), YOU),
    "kettle-plan": plan("kettle-plan", "in-flight", iso(noon(60)), YOU),
    "ladder-plan": plan("ladder-plan", "in-flight", iso(noon(37))),
    "bucket-plan": plan("bucket-plan", "in-flight", iso(noon(60))),
    "saddle-plan": plan("saddle-plan", "ready", iso(noon(60))),
  };
  for (const [slug, text] of Object.entries(files)) await writeFile(path.join(root, "plans", `${slug}.mdx`), text, "utf8");

  await Promise.all([assertPortFree(PORT), assertPortFree(LEDGER_PORT)]);
  stub = createServer((req, res) => {
    if (ledger === null || !req.url?.startsWith("/api/plans")) return void req.socket.destroy();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ledger));
  });
  await new Promise<void>((up) => stub!.listen(LEDGER_PORT, "127.0.0.1", up));
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env, ...e2eEnv(),
      DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `mimir=${root}`, CLAUDE_USAGE_URL: `http://127.0.0.1:${LEDGER_PORT}`, PLAN_BOARD_LOG_DIR: logDir,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `${BASE}/api/plans/board`, 40_000);
});

test.beforeEach(async () => {
  ledger = CAN_TELL.answers;
  await rm(queueFile(), { force: true });
  await rm(path.join(logDir, "opened.jsonl"), { force: true });
});

test.afterAll(async () => {
  muninn?.kill("SIGTERM");
  await new Promise((done) => (stub ? stub.close(done) : done(null)));
  for (const dir of [root, logDir]) if (dir) await rm(dir, { recursive: true, force: true });
});

const toggle = (page: Page) => page.locator(".pb-still-toggle");
const line = (page: Page, slug: string) => page.locator(`.pb-card[data-slug="${slug}"] .pb-still`);
const slugs = (page: Page) => page.locator(".pb-card").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.slug).sort());
const running = (page: Page) => page.locator("#pbMeters .pb-meter", { has: page.locator(".pb-k", { hasText: "In flight" }) }).locator(".pb-n");
const EVERY = ["bucket-plan", "kettle-plan", "ladder-plan", "lantern-plan", "saddle-plan"];

/** Press the board's own Reload. It is offered after a lost write, so one is made. */
async function reload(page: Page): Promise<void> {
  await writeFile(queueFile(), `# ${Math.random()}\nblocked:\n  - saddle-plan\n`, "utf8");
  await page.locator('.pb-cardwrap[data-slug="lantern-plan"] .pb-nudge button[data-dir="up"]').click();
  const button = page.locator("#pbNotice button.pb-reload");
  await button.click();
  await expect(button).toBeHidden();
}

async function saysWhichStandStill(page: Page, on: boolean): Promise<void> {
  await expect(toggle(page)).toBeEnabled();
  await expect(toggle(page)).toHaveText("Nothing merged for 3 weeks2");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", String(on));
  await expect(page.locator(".pb-still-why")).toHaveCount(0);
  await expect(line(page, "lantern-plan")).toHaveText(new RegExp(`^No pull request since ${inWords(noon(47))} · ${DAYS}$`));
  await expect(line(page, "ladder-plan")).toHaveText(`No pull request found · status from ${inWords(noon(37))}`);
  await expect(page.locator(".pb-still")).toHaveCount(2);
  await expect(running(page)).toHaveText(on ? "2 of them stand still" : "2 of them stand still · 1 not known");
  expect(await slugs(page)).toEqual(on ? ["ladder-plan", "lantern-plan"] : EVERY);
  expect(new URL(page.url()).search).toBe(on ? "?still=1" : "");
}

async function saysItDoesNotKnow(page: Page, why: RegExp): Promise<void> {
  await expect(page.locator(".pb-still-why")).toHaveText(why);
  await expect(page.locator(".pb-still-why")).toBeVisible();
  await expect(toggle(page)).toBeDisabled();
  await expect(toggle(page)).toHaveText("Nothing merged for 3 weeks");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".pb-still")).toHaveCount(0);
  await expect(running(page)).toHaveText("not known if any stand still");
  // The filter is off, so the board is whole, and the address says so.
  expect(await slugs(page)).toEqual(EVERY);
  expect(new URL(page.url()).search).toBe("");
}

for (const [state, answer] of Object.entries(CAN_TELL)) {
  test(`the ledger can tell: ${state}`, async ({ page }) => {
    ledger = answer;
    await page.goto(`${BASE}/plans`);
    const cost = page.locator('.pb-seg button[data-key="Sort:cost"]');
    if (answer === CAN_TELL.answers) await expect(cost).toBeEnabled();
    else await expect(cost).toBeDisabled();
    await saysWhichStandStill(page, false);
    await reload(page);
    await saysWhichStandStill(page, false);

    await page.goto(`${BASE}/plans?still=1`);
    await saysWhichStandStill(page, true);
    await reload(page);
    await saysWhichStandStill(page, true);
  });
}

for (const [state, [answer, why]] of Object.entries(CANNOT_TELL)) {
  test(`the ledger cannot tell: ${state}`, async ({ page }) => {
    ledger = answer;
    for (const search of ["", "?still=1"]) {
      await page.goto(`${BASE}/plans${search}`);
      await saysItDoesNotKnow(page, why);
      await reload(page);
      await saysItDoesNotKnow(page, why);
    }
    // A Reload that finds the ledger back, and one that finds it gone while the
    // filter is on.
    ledger = CAN_TELL.answers;
    await reload(page);
    await saysWhichStandStill(page, false);
    await toggle(page).click();
    await saysWhichStandStill(page, true);
    ledger = answer;
    await reload(page);
    await saysItDoesNotKnow(page, why);
  });
}

test("the filter joins «Waiting on you», keeps the scope, and the arrows still write the column's order", async ({ page }) => {
  await page.goto(`${BASE}/plans`);
  await toggle(page).focus();
  await page.keyboard.press("Enter");
  await expect(toggle(page)).toBeFocused();
  await expect(page.locator('.pb-seg button[data-key="Show:active"]')).toHaveAttribute("aria-pressed", "true");
  await page.locator('.pb-cardwrap[data-slug="lantern-plan"] .pb-nudge button[data-dir="up"]').click();
  await expect.poll(() => readFile(queueFile(), "utf8").catch(() => "")).toBe("in-flight:\n  - lantern-plan\n");
  await page.locator(".pb-waiting-toggle").click();
  expect(await slugs(page)).toEqual(["lantern-plan"]);
  // A word in the search box filters without a new row of controls, by the same rule.
  await page.locator(".pb-waiting-toggle").click();
  await page.locator(".pb-search").fill("plan");
  expect(await slugs(page)).toEqual(["ladder-plan", "lantern-plan"]);
  await page.locator(".pb-search").fill("");
  await toggle(page).click();
  await saysWhichStandStill(page, false);
});

/** `playwright-cli` with no options, as far as the page can see: no `webdriver`, but `Headless`. */
const asExplorer = (page: Page) => page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
/** A browser no program drives, as far as the page can see. */
const asPerson = async (page: Page) => {
  await asExplorer(page);
  await page.addInitScript((ua) => Object.defineProperty(Navigator.prototype, "userAgent", { get: () => ua }), (await page.evaluate(() => navigator.userAgent)).replace("Headless", ""));
};
const OPENED = "**/api/plans/opened";

test("one line per opening: not for a Reload or a press, not with count=off in the tab, not for a program", async ({ page, context }) => {
  let posts = 0;
  context.on("request", (r) => void (r.url().endsWith("/api/plans/opened") && posts++));
  await page.goto(`${BASE}/plans`);
  await saysWhichStandStill(page, false);
  const explorer = await context.newPage();
  await asExplorer(explorer);
  await explorer.goto(`${BASE}/plans`);
  await saysWhichStandStill(explorer, false);
  expect(posts).toBe(0);

  const person = await context.newPage();
  await asPerson(person);
  await person.goto(`${BASE}/plans`);
  await expect.poll(opened).toHaveLength(1);
  await toggle(person).click();
  await reload(person);
  await saysWhichStandStill(person, true);
  expect(posts).toBe(1);

  const tester = await context.newPage();
  await asPerson(tester);
  await tester.goto(`${BASE}/plans?still=1&count=off`);
  // The board writes its own address over the word…
  await saysWhichStandStill(tester, true);
  // …and the tab remembers it.
  await tester.goto(`${BASE}/plans`);
  await saysWhichStandStill(tester, false);
  expect(posts).toBe(1);

  await person.goto(`${BASE}/plans`);
  await expect.poll(opened).toHaveLength(2);
  for (const l of await opened()) expect(Object.keys(JSON.parse(l))).toEqual(["at"]);
});

test("a count that fails, or a browser that refuses storage, leaves the board as it is", async ({ browser }) => {
  for (const how of ["500", "cut", "storage"]) {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await asPerson(page);
    let asked = 0;
    if (how === "storage") await page.addInitScript(() => Object.defineProperty(window, "sessionStorage", { get: () => { throw new Error("refused"); } }));
    await page.route(OPENED, (r) => (asked++, how === "500" ? r.fulfill({ status: 500, body: "{}" }) : how === "cut" ? r.abort() : r.continue()));
    await page.goto(`${BASE}/plans`);
    await expect.poll(() => asked, how).toBe(1);
    await saysWhichStandStill(page, false);
    await expect(page.locator("#pbNotice")).toHaveText("");
    // The full-screen button in every page's header reads the storage unguarded,
    // in a script of its own; that error is not the board's.
    if (how !== "storage") expect(errors, how).toEqual([]);
    await page.close();
  }
});

test("the line on the card is whole and the toggle can be pressed, on a laptop and a phone", async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const answer of [CANNOT_TELL["does not answer"]![0], CAN_TELL.answers]) {
      ledger = answer;
      await page.goto(`${BASE}/plans`);
      await toggle(page).scrollIntoViewIfNeeded();
      const over = await page.evaluate(() => {
        const wide = (n: Element) => n.scrollWidth > n.clientWidth + 1;
        const out = [...document.querySelectorAll(".pb-still-ctl, .pb-still-ctl *, .pb-meter")]
          .filter((n) => n.getBoundingClientRect().right > document.documentElement.clientWidth || n.getBoundingClientRect().left < 0);
        return { page: wide(document.documentElement), lines: [...document.querySelectorAll(".pb-still")].filter(wide).length,
          // A line that does not wrap makes its column wider than the others.
          columns: new Set([...document.querySelectorAll(".pb-col")].map((n) => Math.round(n.getBoundingClientRect().width))).size, out: out.map((n) => n.className) };
      });
      expect(over, String(width)).toEqual({ page: false, lines: 0, columns: 1, out: [] });
    }
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await line(page, "lantern-plan").scrollIntoViewIfNeeded();
    await expect(line(page, "lantern-plan")).toBeInViewport({ ratio: 1 });
  }
});
