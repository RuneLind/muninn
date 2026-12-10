/**
 * The Stale check's counts everywhere (plan muninn-wiki-drift-check, PR 2b),
 * end to end.
 *
 * What no unit test can prove, and this spec exists for:
 *
 *   1. **Every surface shows the STALE tab's two numbers (D26, D31)**: the
 *      rail badge and the home's line and Stale tab read the wiki-wide
 *      summary route, the article pill reads the page report, and all of
 *      them equal what the tab shows.
 *   2. **Marks land in the browser on the said words (D21)**: in a list item,
 *      in a paragraph line (bare text: the reader emits no `<p>`) and in a
 *      table row (the link in one cell, the word in the next). A confirmed
 *      line beats a longer line that holds all its words; a hit two identical
 *      lines share gets no mark while the tab still lists it.
 *   3. **Navigation paints no other page's counts**: a page's report that is
 *      still in flight shows no pill and no marks, and a report for a page
 *      the reader left that answers late paints nothing.
 *   4. **Not a status drops every surface with the tab.**
 *   5. **A read-only instance shows none of it (D25)** and never asks for the
 *      summary.
 *
 * **What is stubbed and why.** Nothing reaches a model: the confirm loop's
 * one output, a `status-line` verdict row, is inserted under the key D22
 * defines (sha256 over `status-line/v3`, the page, the line's text, its
 * status words, the target, its `plan_status` and its own title, NUL-joined),
 * as `wiki-stale-tab.spec.ts` does.
 *
 * Ports from `e2e/ports.ts`; `e2eEnv()` blanks the platform tokens and the
 * instance-profile flags; the bot lives under a temp `MUNINN_BOTS_DIR`.
 */

import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast, token } from "./contrast.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-stale-counts");
const RO_PORT = e2ePort("wiki-stale-counts/readonly");
const BASE = `http://127.0.0.1:${PORT}`;
const RO_BASE = `http://127.0.0.1:${RO_PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2estalecounts";
const BOT = "e2estalecountsbot";
const DAY = 86_400_000;

const LI_LINE = "- [[p]] is in-flight, two PRs open";
const PARA_LINE = "The plan [[q]] pågår fortsatt i år.";
const ROW_LINE = "| [[p]] | blokkert |";
/** Two identical lines: one key, two hits, no unique mark for either. */
const TWIN_LINE = "- [[q]] is a draft still";
const UNCONFIRMED_LINE = "- [[p]] is proposed per the old note";
/** A confirmed line and, before it, an unconfirmed line holding all its words
 *  and more: both score 1, the exact line fits better, so the mark lands on
 *  NEAR_LINE and never on the decoy above it. */
const NEAR_DECOY_LINE = "- [[p]] is a draft still, per the review";
const NEAR_LINE = "- [[p]] is a draft still";
const HUB2_LINE = "- [[p]] is blocked now";

/** hub.md: 6 confirmed stale lines (the twins count twice) and 1 page to check. */
/** The spec's «now»: the hubs change a day before it. */
const NOW = Date.now();
/** `DD.MM` in Oslo, as the pill dates a change (slice R, D36). */
const ddmm = (ms: number) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", day: "2-digit", month: "2-digit" }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month}`;
};
const CHANGED = ddmm(NOW - DAY);
const HUB_TEXT = `⚠ 6 stale status lines · 1 linking page to check against the change on ${CHANGED}`;
/** hub2.md is not a changed page: its stale line alone, never «0 linking pages» beside it. */
const HUB2_TEXT = "⚠ 1 stale status line";
/** hub3.md: a changed page with three To-check linking pages (slice R's acceptance test). */
const HUB3_LINKS = ["notes/h3a.md", "notes/h3b.md", "notes/h3c.md"];

const page = (title: string, body: string, extra = "") => `---\ntitle: ${title}\n${extra}---\n\n${body}\n`;

let root = "";
let botsRoot = "";
let server: ChildProcess | undefined;
let roServer: ChildProcess | undefined;
let sql: ReturnType<typeof postgres> | null = null;

function git(args: string[], atMs?: number): void {
  const date = atMs === undefined ? undefined : new Date(atMs).toISOString();
  execFileSync("git", ["-C", root, ...args], {
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "e2e",
      GIT_AUTHOR_EMAIL: "e2e@example.invalid",
      GIT_COMMITTER_NAME: "e2e",
      GIT_COMMITTER_EMAIL: "e2e@example.invalid",
      ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
    },
  });
}

async function write(rel: string, body: string): Promise<void> {
  await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
  await writeFile(path.join(root, rel), body, "utf8");
}

/** D22's status-line key, spelled out independently of the server. */
const statusLineKey = (pageRel: string, text: string, said: string[], target: string, now: string, title: string) =>
  createHash("sha256")
    .update(["status-line/v3", pageRel, text, said.join(","), target, now, title].join("\0"))
    .digest("hex");

function boot(port: number, extra: Record<string, string>): ChildProcess {
  return spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(port),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: botsRoot,
      WIKI_EXTRA: `${WIKI}=${root}=${WIKI}=${BOT}`,
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      HAIKU_BACKEND: "",
      ...extra,
    },
    stdio: "ignore",
  });
}

async function waitUp(base: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/api/live`)).ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`muninn did not start at ${base}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-stale-counts-"));
  botsRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-stale-counts-bots-"));
  await mkdir(path.join(botsRoot, BOT), { recursive: true });
  await writeFile(path.join(botsRoot, BOT, "CLAUDE.md"), "# e2e stale counts bot\n");
  await writeFile(path.join(botsRoot, BOT, "config.json"), JSON.stringify({ connector: "claude-cli" }));

  const now = NOW;
  git(["init", "-q", "-b", "main"]);
  await write("hub3.md", page("Hub three", "First."));
  for (const l of HUB3_LINKS) await write(l, page(l, "The pin in [[hub3]] landed on 23.05."));
  await write("plans/p.md", page("P", "The plan.", "plan_status: shipped\n"));
  await write("plans/q.md", page("Q", "The other plan.", "plan_status: shipped\n"));
  await write("notes/old.md", page("Old", "The pin in [[hub]] landed on 23.05."));
  await write("hub.md", page("Hub", "First."));
  await write("hub2.md", page("Hub two", `${HUB2_LINE}\n\nThe second hub.`));
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "seed"], now - 30 * DAY);
  await write(
    "hub.md",
    page(
      "Hub",
      [
        LI_LINE,
        "- another item",
        "",
        PARA_LINE,
        "A second line of the same paragraph.",
        "",
        "| Plan | State |",
        "|---|---|",
        ROW_LINE,
        "",
        TWIN_LINE,
        TWIN_LINE,
        "",
        UNCONFIRMED_LINE,
        "",
        NEAR_DECOY_LINE,
        NEAR_LINE,
        "",
        "The pin moved.",
      ].join("\n"),
    ),
  );
  await write("hub3.md", page("Hub three", "The third hub moved the pin to 18.06."));
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "hub: the pin moves"], now - DAY);

  sql = postgres(TEST_DB, { max: 2 });
  await sql`DELETE FROM wiki_stale_verdicts WHERE wiki = ${WIKI}`;
  const rows: [string, string, string, string, string][] = [
    ["hub.md", LI_LINE, "in-flight", "plans/p.md", "P"],
    ["hub.md", PARA_LINE, "in-flight", "plans/q.md", "Q"],
    ["hub.md", ROW_LINE, "blocked", "plans/p.md", "P"],
    ["hub.md", TWIN_LINE, "proposed", "plans/q.md", "Q"],
    ["hub.md", NEAR_LINE, "proposed", "plans/p.md", "P"],
    ["hub2.md", HUB2_LINE, "blocked", "plans/p.md", "P"],
  ];
  for (const [pg, text, said, target, title] of rows) {
    await sql`
      INSERT INTO wiki_stale_verdicts (wiki, kind, page, key_hash, verdict, reason, checked_by)
      VALUES (${WIKI}, 'status-line', ${pg}, ${statusLineKey(pg, text, [said], target, "shipped", title)}, 'stale', 'E2E: the plan shipped', 'model:e2e')
    `;
  }

  server = boot(PORT, {});
  roServer = boot(RO_PORT, { MUNINN_WIKI_READONLY: "1" });
  await Promise.all([waitUp(BASE), waitUp(RO_BASE)]);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  roServer?.kill("SIGTERM");
  try {
    if (sql) await sql`DELETE FROM wiki_stale_verdicts WHERE wiki = ${WIKI}`;
  } finally {
    await sql?.end();
  }
  await rm(root, { recursive: true, force: true });
  await rm(botsRoot, { recursive: true, force: true });
});

async function open(p: Page, rel: string, text: string, base = BASE): Promise<void> {
  await p.goto(`${base}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`);
  await expect(p.locator(".wiki-article")).toContainText(text);
}

const pill = (p: Page) => p.locator("#wikiStalePill [data-stale-pill]");
const marks = (p: Page) => p.locator(".wiki-article mark.wiki-stale-mark");
/** The status date line beside the pill (first-screen-claims P3). */
const dateLine = (p: Page) => p.locator("#wikiStatusDate [data-status-date]");
/** What the pill's slot and the line's slot hold, and that the line's slot comes right after the pill's. */
const slots = (p: Page) =>
  p.evaluate(() => {
    const tags = (id: string) => Array.from(document.getElementById(id)?.children ?? [], (c) => c.tagName);
    return { pill: tags("wikiStalePill"), line: tags("wikiStatusDate"), next: document.getElementById("wikiStalePill")?.nextElementSibling?.id };
  });
const LATE = { verdict: "late", statusDate: "2026-11-03", newest: { pr: "RuneLind/muninn#802", repo: "RuneLind/muninn", n: 802, mergedAt: "2026-11-04T09:12:00Z", mergedDay: "2026-11-04" } };
const LATE_TEXT = "⚠ status older than a merged PR (muninn#802, 04.11)";
const CLEAR = { ...LATE, verdict: "clear", statusDate: "2026-11-05" };
const CLEAR_TEXT = "status dated on or after its last merged PR (muninn#802, 04.11)";

/** Answer the status date check for `rel` with `json`, once `gate` (if any) lets it through. Returns the URLs asked. */
async function answerClaimCheck(p: Page, rel: string, answer: { status?: number; json: unknown }, gate?: Promise<void>): Promise<string[]> {
  const asked: string[] = [];
  await p.route(
    (u) => u.pathname === "/api/wiki/claim-check" && u.searchParams.get("relPath") === rel,
    async (route: Route) => {
      asked.push(route.request().url());
      await gate;
      await route.fulfill({ status: answer.status ?? 200, json: answer.json }).catch(() => {});
    },
  );
  return asked;
}
const railBadge = (p: Page, rel: string) => p.locator(`.wiki-list-item[data-relpath="${rel}"] .wiki-stale-rail`);

/** Each mark's text and where it sits: its list item, table row, or neither (a paragraph line). */
async function markPlaces(p: Page): Promise<string[]> {
  return marks(p).evaluateAll((els) =>
    els.map((m) => `${m.textContent}@${m.closest("tr") ? "tr" : m.closest("li") ? "li" : "text"}`),
  );
}

/** The near pair and the twins: the draft mark sits on NEAR_LINE, not on its
 *  decoy, and neither twin (target q) holds a mark. */
async function expectDraftMarks(p: Page): Promise<void> {
  const items = await marks(p).evaluateAll((els) =>
    els.filter((m) => m.textContent === "draft").map((m) => m.closest("li")?.textContent?.trim() ?? ""),
  );
  expect(items).toHaveLength(1);
  expect(items[0]).toMatch(/is a draft still$/);
  await expect(p.locator('.wiki-article li:has(a[data-relpath="plans/q.md"]) mark.wiki-stale-mark')).toHaveCount(0);
}

/** Hold the page report for `rel` until the returned release is called. */
async function holdReport(p: Page, rel: string): Promise<() => void> {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  await p.route(
    (u) => u.pathname === "/api/wiki/stale" && u.searchParams.get("page") === rel,
    async (route: Route) => {
      await gate;
      await route.continue().catch(() => {});
    },
  );
  return release;
}

test("the pill, the rail badge, the marks and the home show the STALE tab's numbers (D26, D21)", async ({ page: p }) => {
  await open(p, "hub.md", "The pin moved.");
  // Slice R: the badges count open work — 6 stale lines and 1 unchecked page.
  await expect(p.locator("#wikiStaleCount")).toHaveText("7");
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  const head = p.locator("#staleBody .wiki-stale-head");
  await expect(head).toHaveText(HUB_TEXT);
  // The tab lists all six confirmed lines, the unmarked ones included.
  await expect(p.locator("#staleBody [data-stale-hit]")).toHaveCount(6);
  await expect(pill(p)).toHaveText(HUB_TEXT);
  await expect(railBadge(p, "hub.md")).toHaveText("⚠ 7");
  await expect(railBadge(p, "hub2.md")).toHaveText("⚠ 1");
  // Four marks: two list items, a paragraph line and a table row. The near
  // line beats its decoy (exact over superset); the twins tie, so neither is
  // marked; nor are unconfirmed lines.
  await expect(marks(p)).toHaveCount(4);
  expect((await markPlaces(p)).sort()).toEqual(["blokkert@tr", "draft@li", "in-flight@li", "pågår@text"]);
  await expectDraftMarks(p);
  // The pill opens the tab.
  await p.locator('.wiki-conn-tab[data-conntab="conn"]').click();
  await pill(p).click();
  await expect(p.locator('.wiki-conn-tab[data-conntab="stale"]')).toHaveClass(/\bactive\b/);

  // The home: the line's totals and the Stale tab's rows say the same.
  await p.goto(`${BASE}/wiki?wiki=${WIKI}`);
  // hub3.md's three unchecked pages count too, until the next test settles them.
  await expect(p.locator("#wikiStaleHome [data-stale-home-totals]")).toHaveText("⚠ 7 stale status lines · 4 linking pages to check on 3 pages");
  // On the home no page report exists: the rail's badges come from the summary alone.
  await expect(railBadge(p, "hub.md")).toHaveText("⚠ 7");
  await p.locator("#wikiStaleHome [data-stale-home-open]").click();
  await expect(p.locator('.wiki-tab[data-tab="stale"]')).toHaveClass(/\bactive\b/);
  await expect(p.locator('.wiki-stale-home-row[data-relpath="hub.md"] .wiki-stale-home-counts')).toHaveText(HUB_TEXT);
  await expect(p.locator('.wiki-stale-home-row[data-relpath="hub2.md"] .wiki-stale-home-counts')).toHaveText(HUB2_TEXT);
  // A row opens its page.
  await p.locator('.wiki-stale-home-row[data-relpath="hub2.md"]').click();
  await expect(p.locator(".wiki-article")).toContainText("The second hub.");
  await expect(pill(p)).toHaveText(HUB2_TEXT);
});

/** Where the pill sits: the status line beside «About this page», or the meta row. */
const pillPlace = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector("#wikiStalePill [data-stale-pill]");
    if (!el) return "none";
    return el.closest(".wiki-status-line") ? "status" : el.closest(".wiki-meta-row") ? "meta" : "elsewhere";
  });

// Fix round 1 batch 4: a large change keeps the recommendation and the meter
// on the first screen; the box's −/+ lines fold under one summary line.
test("a large change: the recommendation and the meter are on the first screen of a 1000 px viewport", async ({ page: p }) => {
  await p.setViewportSize({ width: 1500, height: 1000 });
  const line = (k: string, i: number) => `${k} ${i}: `.padEnd(160, "lorem ipsum dolor sit amet ");
  await p.route(
    (u) => u.pathname === "/api/wiki/stale" && u.searchParams.get("page") === "hub3.md",
    async (route: Route) => {
      const body = await (await route.fetch()).json();
      body.change = {
        commits: Array.from({ length: 10 }, (_, i) => ({ ms: NOW - DAY - i * 3_600_000, subject: `plan: a long commit subject that wraps in a narrow pane, number ${i}` })),
        moreCommits: 4,
        diff: { removed: Array.from({ length: 12 }, (_, i) => line("old", i)), added: Array.from({ length: 12 }, (_, i) => line("new", i)), more: 40 },
      };
      await route.fulfill({ json: body });
    },
  );
  await open(p, "hub3.md", "The third hub moved");
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  const body = p.locator("#staleBody");
  await expect(body.locator("[data-stale-rec]")).toBeVisible();
  const rec = await body.locator("[data-stale-rec]").boundingBox();
  const meter = await body.locator("[data-stale-meter]").boundingBox();
  expect(rec!.y).toBeGreaterThan(0);
  expect.soft(rec!.y + rec!.height, "the recommendation's bottom").toBeLessThanOrEqual(1000);
  expect.soft(meter!.y + meter!.height, "the meter's bottom").toBeLessThanOrEqual(1000);
  await expect(body.locator("[data-stale-net] > summary")).toHaveText("Net change: 64 lines (−12 / +12 shown)");
  await expect(body.locator("[data-stale-net]")).not.toHaveAttribute("open", "");
  // Opened, the lines are there, and the fold stays open across a repaint.
  await body.locator("[data-stale-net] > summary").click();
  await expect(body.locator("[data-stale-net]")).toHaveAttribute("open", "");
  await expect(body.locator("[data-stale-diff] .ins")).toHaveCount(12);
  await expect(body.locator("[data-stale-diff] .ins").first()).toBeVisible();
  // Check fails at once, which reloads the report and repaints the tab.
  await p.route("**/api/wiki/stale/check", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  const reloaded = p.waitForResponse((r) => new URL(r.url()).pathname === "/api/wiki/stale" && new URL(r.url()).searchParams.get("page") === "hub3.md");
  await p.evaluate(() => document.getElementById("wikiStaleCheckBtn")!.click());
  await reloaded;
  await expect(body.locator("[data-stale-net]")).toHaveAttribute("open", "");
});

/** Serve `rel`'s report with a large change: its «Net change» fold starts closed. */
async function largeChange(p: Page, rel: string): Promise<void> {
  const line = (k: string, i: number) => `${k} ${i}: `.padEnd(160, "lorem ipsum dolor sit amet ");
  await p.route(
    (u) => u.pathname === "/api/wiki/stale" && u.searchParams.get("page") === rel,
    async (route: Route) => {
      const body = await (await route.fetch()).json();
      body.change = {
        commits: [{ ms: NOW - DAY, subject: "plan: the change" }],
        moreCommits: 0,
        diff: { removed: Array.from({ length: 12 }, (_, i) => line("old", i)), added: Array.from({ length: 12 }, (_, i) => line("new", i)), more: 40 },
      };
      await route.fulfill({ json: body });
    },
  );
}

/** The next report for `rel` to answer: Check's reload after it fails. */
const nextReport = (p: Page, rel: string) =>
  p.waitForResponse((r) => new URL(r.url()).pathname === "/api/wiki/stale" && new URL(r.url()).searchParams.get("page") === rel);

// Fix round 3 (CI root cause): a repaint landing between a fold's click and its
// queued `toggle` event replaced the node and dropped the click.
test("a fold click survives a repaint that lands before its toggle event", async ({ page: p }) => {
  await largeChange(p, "hub3.md");
  await p.route("**/api/wiki/stale/check", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await open(p, "hub3.md", "The third hub moved");
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  const net = p.locator("#staleBody [data-stale-net]");
  await expect(net).not.toHaveAttribute("open", "");
  await expect(p.locator("#wikiStaleCheckBtn")).toBeEnabled();
  const reloaded = nextReport(p, "hub3.md");
  // One task: the click, then Check's synchronous repaint, before `toggle` can run.
  const replaced = await p.evaluate(() => {
    const fold = document.querySelector("#staleBody [data-stale-net]")!;
    (fold.querySelector(":scope > summary") as HTMLElement).click();
    document.getElementById("wikiStaleCheckBtn")!.click();
    return !fold.isConnected;
  });
  expect(replaced, "Check's repaint replaced the clicked fold in the same task").toBe(true);
  await expect(net).toHaveAttribute("open", "");
  await reloaded;
  await expect(net).toHaveAttribute("open", "");
});

test("Enter on a fold's summary survives a repaint in the same task, and Space folds it back", async ({ page: p }) => {
  await largeChange(p, "hub3.md");
  await p.route("**/api/wiki/stale/check", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await open(p, "hub3.md", "The third hub moved");
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  const net = p.locator("#staleBody [data-stale-net]");
  await expect(net).not.toHaveAttribute("open", "");
  await expect(p.locator("#wikiStaleCheckBtn")).toBeEnabled();
  // Enter fires the summary's click; a listener after the tab's runs Check, whose
  // repaint replaces the fold before its `toggle` event.
  await p.evaluate(() => {
    const hook = (e: Event) => {
      if (!(e.target as Element).closest?.("[data-stale-net] > summary")) return;
      document.removeEventListener("click", hook);
      document.getElementById("wikiStaleCheckBtn")!.click();
    };
    document.addEventListener("click", hook);
  });
  const reloaded = nextReport(p, "hub3.md");
  await net.locator(":scope > summary").focus();
  await p.keyboard.press("Enter");
  await expect(net).toHaveAttribute("open", "");
  await reloaded;
  await expect(net).toHaveAttribute("open", "");
  // Space on the summary closes it, and a repaint keeps it closed.
  await net.locator(":scope > summary").focus();
  await p.keyboard.press("Space");
  await expect(net).not.toHaveAttribute("open", "");
  const again = nextReport(p, "hub3.md");
  await p.evaluate(() => document.getElementById("wikiStaleCheckBtn")!.click());
  await again;
  await expect(net).not.toHaveAttribute("open", "");
});

test("a fold opened on one page does not open the same fold on the next page (R2B4)", async ({ page: p }) => {
  await largeChange(p, "hub3.md");
  await largeChange(p, "hub.md");
  await open(p, "hub3.md", "The third hub moved");
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  const net = p.locator("#staleBody [data-stale-net]");
  await net.locator(":scope > summary").click();
  await expect(net).toHaveAttribute("open", "");
  // In-app navigation: the module's state carries over, unlike a reload.
  const hubReport = nextReport(p, "hub.md");
  await p.locator('.wiki-list-item[data-relpath="hub.md"]').click();
  await expect(p.locator(".wiki-article")).toContainText("The pin moved.");
  await hubReport;
  await expect(p.locator("#staleBody [data-stale-content]")).toHaveAttribute("data-stale-for", "hub.md");
  await expect(net).toHaveCount(1);
  await expect(net).not.toHaveAttribute("open", "");
});

// Fix round 1 batch 4: the date mark, a «+» line and the why line read at
// ≥ 4.5:1 in every theme the reader offers, each on its token.
test("the date mark, the «+» line and the why line reach 4.5:1 in light, dark and both palettes", async ({ page: p }) => {
  await p.route("**/api/wiki/stale/check", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  for (const theme of ["light", "dark", "paper-light", "reading"]) {
    await p.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=hub3.md`);
    await p.evaluate((t) => localStorage.setItem("muninn-theme", t), theme);
    await open(p, "hub3.md", "The third hub moved");
    await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
    const card = p.locator(`#staleBody [data-stale-linking="${HUB3_LINKS[0]}"]`);
    const items: [string, ReturnType<Page["locator"]>, string][] = [
      ["date mark", card.locator("[data-stale-date]").first(), "--tone-warn"],
      ["why line", card.locator(".wiki-stale-why"), "--text-soft"],
      ["+ line", p.locator("#staleBody [data-stale-diff] .ins").first(), "--tone-good"],
      ["box label", p.locator("#staleBody [data-stale-change] .wiki-stale-k").first(), "--text-soft"],
    ];
    for (const [name, loc, tok] of items) {
      await expect(loc, `${theme} ${name}`).toBeVisible();
      expect.soft(await paintedContrast(loc), `${theme} ${name} contrast`).toBeGreaterThanOrEqual(4.5);
      expect.soft(await loc.evaluate((el) => getComputedStyle(el).color), `${theme} ${name} token`).toBe(await token(p, tok));
    }
  }
  await p.evaluate(() => localStorage.removeItem("muninn-theme"));
});

// Fix round 2 batch 3: the «+N not listed» and «+N more changed lines» notes
// inside the change box read at ≥ 4.5:1 on its --bg-surface in every theme.
test("the change box's two fold notes reach 4.5:1 in light, dark and both palettes", async ({ page: p }) => {
  await p.route("**/api/wiki/stale/check", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await p.route(
    (u) => u.pathname === "/api/wiki/stale" && u.searchParams.get("page") === "hub3.md",
    async (route: Route) => {
      const body = await (await route.fetch()).json();
      body.change = {
        commits: Array.from({ length: 5 }, (_, i) => ({ ms: NOW - DAY - i * 3_600_000, subject: `plan: commit ${i}` })),
        moreCommits: 4,
        diff: { removed: ["old line"], added: ["new line"], more: 7 },
      };
      await route.fulfill({ json: body });
    },
  );
  for (const theme of ["light", "dark", "paper-light", "reading"]) {
    await p.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=hub3.md`);
    await p.evaluate((t) => localStorage.setItem("muninn-theme", t), theme);
    await open(p, "hub3.md", "The third hub moved");
    await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
    const box = p.locator("#staleBody [data-stale-change]");
    await expect(box).toBeVisible();
    await p.evaluate(() => document.querySelectorAll<HTMLDetailsElement>("#staleBody [data-stale-change] details").forEach((d) => (d.open = true)));
    const items: [string, ReturnType<Page["locator"]>][] = [
      ["not listed", box.locator("[data-stale-more-commits] .wiki-stale-note", { hasText: "+4 not listed" })],
      ["more changed lines", box.locator("[data-stale-net] .wiki-stale-note", { hasText: "+7 more changed lines" })],
    ];
    for (const [name, loc] of items) {
      await expect(loc, `${theme} ${name}`).toBeVisible();
      expect.soft(await paintedContrast(loc), `${theme} ${name} contrast`).toBeGreaterThanOrEqual(4.5);
      expect.soft(await loc.evaluate((el) => getComputedStyle(el).color), `${theme} ${name} token`).toBe(await token(p, "--text-soft"));
    }
  }
  await p.evaluate(() => localStorage.removeItem("muninn-theme"));
});

// Slice R's named acceptance test (D35–D37): a reader verdict lowers the
// open count on every surface, and a page whose linking pages all agree
// shows the settled form and «Done».
test("marking linking pages Still true lowers the pill and the badge, and all settled reads «agree» and «Done»", async ({ page: p }) => {
  await open(p, "hub3.md", "The third hub moved");
  await expect(pill(p)).toHaveText(`3 linking pages to check against the change on ${CHANGED}`);
  await expect(p.locator("#wikiStaleCount")).toHaveText("3");
  // Unchecked pages alone: a neutral tone on the pill and the tab badge, as on the rail (batch 4).
  await expect.soft(pill(p)).toHaveClass(/\bunchecked-only\b/);
  await expect.soft(p.locator("#wikiStaleCount")).toHaveClass(/\bunchecked-only\b/);
  await expect(railBadge(p, "hub3.md")).toHaveClass(/\bunchecked-only\b/);
  expect(await pillPlace(p)).toBe("status");
  await expect(railBadge(p, "hub3.md")).toHaveText("3");
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  const body = p.locator("#staleBody");
  // What changed on this page: its commit and the net −/+ lines.
  await expect(body.locator("[data-stale-change] [data-stale-commit]")).toHaveText([`${CHANGED} hub: the pin moves`]);
  await expect(body.locator("[data-stale-diff] .del")).toHaveText(["− First."]);
  await expect(body.locator("[data-stale-diff] .ins")).toHaveText(["+ The third hub moved the pin to 18.06."]);
  await expect(body.locator("[data-stale-rec]")).toHaveAttribute("data-stale-rec", "check");
  // A passage reads as the reader compares it: the link to this page by title, the date marked.
  const a = body.locator(`[data-stale-linking="${HUB3_LINKS[0]}"]`);
  await expect(a.locator("[data-stale-self]")).toHaveText("→ Hub three");
  await expect(a.locator("[data-stale-date]")).toHaveText("23.05");
  await expect(a.locator(".wiki-stale-why")).toContainText("Names a date next to a link to this page");

  await a.locator('[data-stale-verdict="true"]').click();
  await expect(pill(p)).toHaveText(`1 of 3 linking pages checked against the change on ${CHANGED}`);
  await expect(p.locator("#wikiStaleCount")).toHaveText("2");
  expect(await pillPlace(p)).toBe("status");
  await expect(railBadge(p, "hub3.md")).toHaveText("2");
  await expect(body.locator('[data-bucket="agree"] > summary')).toHaveText("Agree (1)");
  await expect(body.locator("[data-stale-meter]")).toHaveAttribute("data-stale-meter", "1·0·2");

  for (const rel of HUB3_LINKS.slice(1)) {
    await body.locator(`[data-stale-linking="${rel}"] [data-stale-verdict="not-status"]`).click();
    await expect(body.locator(`.wiki-stale-open-list [data-stale-linking="${rel}"]`)).toHaveCount(0);
  }
  await expect(pill(p)).toHaveText(`3 linking pages agree with the change on ${CHANGED}`);
  await expect(pill(p)).toHaveClass(/\bsettled\b/);
  // D39: the settled pill is no warning, so it leaves the status line (reader-calm D12).
  expect.soft(await pillPlace(p)).toBe("meta");
  await expect(pill(p)).not.toContainText(/[✓⚠]/);
  await expect(p.locator("#wikiStaleCount")).toHaveText("");
  await expect(railBadge(p, "hub3.md")).toHaveCount(0);
  await expect(body.locator("[data-stale-rec]")).toHaveAttribute("data-stale-rec", "done");
  await expect(body.locator("[data-stale-rec]")).toContainText(`Done. All 3 linking pages agree with the change on ${CHANGED}. This compares the links with this change only`);
  // The home no longer lists it.
  await p.goto(`${BASE}/wiki?wiki=${WIKI}&view=stale`);
  await expect(p.locator('.wiki-stale-home-row[data-relpath="hub.md"]')).toBeVisible();
  await expect(p.locator('.wiki-stale-home-row[data-relpath="hub3.md"]')).toHaveCount(0);
});

/** Hold the Stale check's report for `rel` until `gate`; with `fail`, answer it with a page that is no JSON. */
async function holdStaleReport(p: Page, rel: string, gate: Promise<void>, fail = false): Promise<void> {
  await p.route(
    (u) => u.pathname === "/api/wiki/stale" && u.searchParams.get("page") === rel,
    async (route: Route) => {
      await gate;
      await (fail ? route.fulfill({ status: 502, contentType: "text/html", body: "<html>bad gateway</html>" }) : route.continue()).catch(() => {});
    },
  );
}
const twoFrames = (p: Page) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** Where the status date line is: `status` (the status line), `about` (the chip row under «Om siden»), or `none`. */
const linePlace = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector("#wikiStatusDate [data-status-date]");
    if (!el) return "none";
    const inLine = el.closest(".wiki-status-line") !== null;
    const inAbout = el.closest("#wikiAboutPage") !== null;
    return inLine && !inAbout ? "status" : inAbout && !inLine ? "about" : "both?";
  });
/** Answer the next status date check for hub.md with `json`, and ask again on the same page: Check fails at once, which reloads the report and the answer. */
async function reanswer(p: Page, json: unknown): Promise<void> {
  await p.unrouteAll({ behavior: "wait" });
  await answerClaimCheck(p, "hub.md", { json });
  await p.route("**/api/wiki/stale/check", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await p.evaluate(() => document.getElementById("wikiStaleCheckBtn")!.click());
}

test("a read-only instance shows no pill, badge, mark or home line (D25)", async ({ page: p }) => {
  const staleGets: string[] = [];
  p.on("request", (r) => {
    if (r.url().includes("/api/wiki/stale") || r.url().includes("/api/wiki/claim-check")) staleGets.push(r.url());
  });
  await open(p, "hub.md", "The pin moved.", RO_BASE);
  await expect(p.locator(".wiki-list-item[data-relpath='hub.md']")).toBeVisible();
  await expect(p.locator("#wikiStalePill")).toHaveCount(0);
  await expect(p.locator(".wiki-stale-rail")).toHaveCount(0);
  await expect(marks(p)).toHaveCount(0);
  await p.goto(`${RO_BASE}/wiki?wiki=${WIKI}&view=stale`);
  await expect(p.locator('.wiki-tab[data-tab="hubs"]')).toHaveClass(/\bactive\b/);
  await expect(p.locator("#wikiStaleHome")).toHaveCount(0);
  await expect(p.locator('.wiki-tab[data-tab="stale"]')).toHaveCount(0);
  expect(staleGets).toEqual([]);
});

/** Every wiki-wide summary request the page makes (no `page=`). */
function countSummaries(p: Page): string[] {
  const seen: string[] = [];
  p.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname === "/api/wiki/stale" && !u.searchParams.has("page")) seen.push(r.url());
  });
  return seen;
}
