/**
 * /wiki rail — the reader's own **work-thread boundaries** (plan
 * `muninn-wiki-work-thread-grouping`, PR 4): Make own thread and Return to its
 * thread, Keep separate and Allow grouping, the Sessions stop (D19) and
 * `▸ split into N sessions`, Save as series with a write that lands and one
 * the route refuses (`k of N written`), the reverse through today's series
 * menu, a read-only wiki's row ⋯, two tabs, Reset, refused storage, reload
 * persistence, incomplete contributions and independent wiki settings.
 *
 * ONE muninn, TWELVE temp wikis, ONE fake `node:http` claude-usage:
 *
 *  - `wsbound` — thread T: `t-key` (b1, b2), `t-split` (b0, b1; b2 only
 *    touched it), `t-rest` (b2), one thread through the shared sessions; the RELATED pair
 *    `live-a` ↔ `live-b` (one session each, `related:`); a lone note.
 *  - `wsboundro` — the same files under `WIKI_READONLY_ROOTS`.
 *  - `wsbseries`, `wsbrefuse` — the related pair and the note only, for the
 *    two Save as series cases (each writes its own temp files).
 *  - `wsbcap` — four newer lone notes ahead of the related pair, so the pair
 *    is the fifth card (D20: the cap counts base cards).
 *  - `wsbcapf` — four busier lone plans ahead of a task thread whose key and
 *    rest pages sit in `drafts/`, so under `folder=plans` the thread is the
 *    fifth card showing two rows, `t-split` and `t-more`.
 *  - `wsbtwin` — the pair with an `.html` twin of `live-a` as the only page
 *    its session wrote (the twin's family, so `live-a` is the focus page);
 *    `wsbstale`, `wsbslow`, `wsbslowfail`, `wsbnorefresh`, `wsbgone`,
 *    `wsbcleared`, `wsbabort`, `wsbretry`, `wsbthrow` — the pair again, one per Save as
 *    series lifecycle case; `wsbtwinslow` — the pair, `live-a`'s session also
 *    writing a standalone `.html` (no markdown parent), whose row carries the
 *    row's own ⋯.
 *
 * Synthetic names only (D11: no NAV data). No model calls; the only wiki
 * writes are Save as series on the synthetic series wikis.
 *
 * SPAWN ENV: `e2eEnv()` blanks `CLAUDE_USAGE_URL`, so it is set AFTER it.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { workGroupKey } from "../src/dashboard/views/components/wiki-work-group-record.ts";

const PORT = e2ePort("wiki-rail-thread-boundaries");
const LEDGER_PORT = e2ePort("wiki-rail-thread-boundaries/ledger");
const BASE = `http://127.0.0.1:${PORT}`;
const LEDGER_BASE = `http://127.0.0.1:${LEDGER_PORT}`;
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const B = "wsbound";
const BRO = "wsboundro";
const S = "wsbseries";
const R = "wsbrefuse";
const C = "wsbcap";
const CF = "wsbcapf";
/** Fix round 1 batch 2: an `.html`-twin child, a concurrent series writer,
 *  and the popover's lifecycle during a write. One wiki per writing test. */
const TW = "wsbtwin";
const ST = "wsbstale";
const SL = "wsbslow";
const SF = "wsbslowfail";
const NR = "wsbnorefresh";
const NG = "wsbgone";
const CL = "wsbcleared";
/** Fix round 2 batch 2: a network error mid-write, refusals the reader
 *  resolves in place, and other ⋯ openers during a held write. */
const AB = "wsbabort";
const RT = "wsbretry";
const TWS = "wsbtwinslow";
const TH = "wsbthrow";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();

const TKEY = "plans/t-key.md";
const TSPLIT = "plans/t-split.md";
const TREST = "plans/t-rest.md";
const LA = "plans/live-a.md";
const LB = "plans/live-b.md";
const LONE = "notes/lone.md";
const LAH = "plans/live-a.html";
/** An `.html` with no markdown parent: a focus page of its own. */
const LXH = "plans/live-notes.html";
const OTHER = "notes/other.md";
const BUSY = [1, 2, 3, 4].map((i) => `notes/busy-${i}.md`);
const BUSYP = [1, 2, 3, 4].map((i) => `plans/busy-${i}.md`);
const FKEY = "drafts/t-key.md";
const FREST = "drafts/t-rest.md";
const FMORE = "plans/t-more.md";

/** Per wiki: each session's focus pages, newest session first (b0 is 1 h ago). */
const SESSIONS: Record<string, string[][]> = {
  [B]: [[TSPLIT], [TKEY, TSPLIT], [TREST, TKEY], [LA], [LB], [LONE]],
  [BRO]: [[TSPLIT], [TKEY, TSPLIT], [TREST, TKEY], [LA], [LB], [LONE]],
  [S]: [[LA], [LB], [LONE]],
  [R]: [[LA], [LB], [LONE]],
  [C]: [...BUSY.map((p) => [p]), [LA], [LB]],
  // Four sessions on each busy plan (newest), then the task thread, then the pair.
  [CF]: [...[1, 2, 3, 4].flatMap(() => BUSYP.map((p) => [p])), [TSPLIT], [FKEY, TSPLIT], [FREST, FKEY], [FMORE, FREST], [LA], [LB]],
  [TW]: [[LAH], [LB], [LONE]],
  [ST]: [[LA], [LB], [LONE]],
  [SL]: [[LA], [LB], [LONE]],
  [SF]: [[LA], [LB], [LONE]],
  [NR]: [[LA], [LB], [LONE]],
  [NG]: [[LA], [LB], [LONE]],
  [CL]: [[LA], [LB], [LONE]],
  [AB]: [[LA], [LB], [LONE]],
  [RT]: [[LA], [LB], [LONE]],
  [TH]: [[LA], [LB], [LONE]],
  [TWS]: [[LA, LXH], [LB], [LONE]],
};

/** Per wiki: pages a session only TOUCHED (one edit, unnamed), by session
 *  index. b2 touches t-split after b0 and b1 first worked on it, so the touch
 *  is not the page's earliest edit (the created rule) and stays a touch row on
 *  T's focus page: a split of t-split must not count b2 (fix round 1, batch 6). */
const TOUCHES: Record<string, Record<number, string[]>> = {
  [B]: { 2: [TSPLIT] },
};

/** P2 (plan `muninn-fag-wiki-areas`): the section draws only when some thread
 *  holds two sessions. A wiki whose threads all have one gets a second, old
 *  session of 0.01 edits (raw ≈ 0.001) on its top page, which moves no card
 *  and adds no thread. */
const SECOND: Record<string, string> = {
  [S]: LA,
  [R]: LA,
  [C]: BUSY[0]!,
  [TW]: LAH,
  ...Object.fromEntries([ST, SL, SF, NR, NG, CL, AB, RT, TH, TWS].map((w) => [w, LA])),
};

const roots: Record<string, string> = {};
let server: ChildProcess | undefined;
let ledger: Server | undefined;

function ledgerAnswer(res: import("node:http").ServerResponse, url: URL): void {
  const root = url.searchParams.get("root") ?? "";
  const wiki = Object.keys(roots).find((k) => roots[k] === root);
  const json = (body: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const spec = (wiki && SESSIONS[wiki]) || [];
  if (url.searchParams.get("sessions") === "1") {
    if (!spec.length) return json({ error: "not found" }, 404);
    const sessions = spec.map((focus, i) => {
      const at = NOW - (i + 1) * HOUR;
      return {
        id: `b${i}`,
        provider: "claude",
        title: `session b${i}`,
        first: at - 30 * 60_000,
        last: at,
        bulk: false,
        text: { from: "prompt", paths: focus, links: [], files: [] },
        files: [
          ...focus.map((p) => ({ p, edits: 5, firstMs: at - 30 * 60_000, lastMs: at })),
          ...(TOUCHES[wiki!]?.[i] ?? []).map((p) => ({ p, edits: 1, firstMs: NOW - 20 * 60_000, lastMs: NOW - 10 * 60_000 })),
        ],
      };
    });
    const second = wiki ? SECOND[wiki] : undefined;
    if (second) {
      const at = NOW - 180 * HOUR;
      sessions.push({
        id: "bx",
        provider: "claude",
        title: "session bx",
        first: at - 30 * 60_000,
        last: at,
        bulk: false,
        text: { from: "prompt", paths: [second], links: [], files: [] },
        files: [{ p: second, edits: 0.01, firstMs: at - 30 * 60_000, lastMs: at }],
      });
    }
    const since = Number(url.searchParams.get("since"));
    const until = url.searchParams.has("until") ? Number(url.searchParams.get("until")) : Date.now();
    return json({ form: "sessions", root, since, until, limit: 200, truncated: false, sessions });
  }
  const until = url.searchParams.get("until");
  if (until) return json({ root, pages: [], pageCount: 0, bulk: 10, limit: 5000, truncated: false, until: Number(until) });
  const pages = [...new Set(spec.flat())].map((p, i) => ({ p, w: NOW - (i + 1) * HOUR, s: 1 }));
  json({ root, pages, pageCount: pages.length, bulk: 10, limit: 5000, truncated: false });
}

function startLedger(): Promise<Server> {
  const srv = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/api/files") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unexpected path" }));
      return;
    }
    ledgerAnswer(res, url);
  });
  return new Promise((resolve) => srv.listen(LEDGER_PORT, "127.0.0.1", () => resolve(srv)));
}

async function makeRoot(name: string, withTask: boolean, busy = false, twin = false): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-bounds-${name}-`));
  roots[name] = root;
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 8 } }), "utf8");
  const write = async (rel: string, fm: string[], ago: number) => {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", ...fm, "created: 2025-01-01", "---", "", "Body.", ""].join("\n"), "utf8");
    const stamp = new Date(NOW - ago);
    await utimes(abs, stamp, stamp);
  };
  if (withTask) {
    await write(TKEY, ["title: Task key"], 2 * HOUR);
    await write(TSPLIT, ["title: Task split"], HOUR);
    await write(TREST, ["title: Task rest"], 3 * HOUR);
  }
  await write(LA, ["title: Living facts", "plan_status: active", "status_date: 2026-10-14"], 4 * HOUR);
  await write(LB, ["title: Reader lenses", "plan_status: active", "status_date: 2026-10-10", `related: ["[[${twin ? "plans/live-a.html" : "plans/live-a"}]]"]`], 5 * HOUR);
  if (twin) await writeFile(path.join(root, LAH), "<!doctype html><title>Living facts page</title><p>Twin.</p>\n", "utf8");
  if (name === TWS) await writeFile(path.join(root, LXH), "<!doctype html><title>Living notes page</title><p>Notes.</p>\n", "utf8");
  if (name === ST) await write(OTHER, ["title: Other note", "series: other"], 7 * HOUR);
  await write(LONE, ["title: Lone note", "type: note"], 6 * HOUR);
  for (let i = 1; i <= 3; i++) await write(`notes/old-${i}.md`, [`title: Old ${i}`], (10 + i) * DAY);
  if (busy) for (const [i, rel] of BUSY.entries()) await write(rel, [`title: Busy ${i + 1}`, "type: note"], (i + 1) * 60_000);
}

/** `wsbcapf`: the busy plans, the task thread with its key and rest in
 *  `drafts/`, the related pair. */
async function makeFolderCapRoot(): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-bounds-${CF}-`));
  roots[CF] = root;
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 8 } }), "utf8");
  const write = async (rel: string, fm: string[], ago: number) => {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", ...fm, "created: 2025-01-01", "---", "", "Body.", ""].join("\n"), "utf8");
    const stamp = new Date(NOW - ago);
    await utimes(abs, stamp, stamp);
  };
  await write(FKEY, ["title: Task key"], 2 * HOUR);
  await write(TSPLIT, ["title: Task split"], HOUR);
  await write(FREST, ["title: Task rest"], 3 * HOUR);
  await write(FMORE, ["title: Task more"], 3 * HOUR);
  await write(LA, ["title: Living facts"], 4 * HOUR);
  await write(LB, ["title: Reader lenses", `related: ["[[plans/live-a]]"]`], 5 * HOUR);
  for (const [i, rel] of BUSYP.entries()) await write(rel, [`title: Busy ${i + 1}`], (i + 1) * 60_000);
}

const card = (page: Page, rel: string) => page.locator(`#wikiList .wiki-thread-card[data-thread="thread:${rel}"]`);
const groupCard = (page: Page, key: string) => page.locator(`#wikiList .wiki-thread-card[data-thread-group="${key}"]`);
const threadRow = (page: Page, rel: string) => page.locator(`#wikiList .wiki-list-item.thread-row[data-relpath="${rel}"]`);
const groupBtn = (page: Page) => page.locator("[data-work-group-menu]");
const stored = (page: Page, wiki = B) => page.evaluate((k) => localStorage.getItem(k), workGroupKey(wiki));
const record = async (page: Page, wiki = B) => JSON.parse((await stored(page, wiki)) ?? "null");
const topKeys = (page: Page) =>
  page.locator("#wikiList > .wiki-thread-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-group") ?? e.getAttribute("data-thread")));

async function openReader(page: Page, wiki: string = B): Promise<void> {
  await fetch(`${BASE}/api/wiki/pages?wiki=${wiki}&refresh=1`);
  const listing = page.waitForResponse((r) => r.url().includes("/api/wiki/pages") && r.url().includes(`wiki=${wiki}`) && r.ok());
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  await listing;
  await expect(page.locator('.wiki-list-sec[data-section="activity"]')).toHaveCount(1);
}

/** Open a focus row's ⋯ (the series opener on a writable wiki, the row's own
 *  opener on a read-only one), revealed by the row's hover. */
async function rowMenu(page: Page, rel: string): Promise<void> {
  await threadRow(page, rel).hover();
  await threadRow(page, rel).locator("[data-series-menu], [data-thread-row-menu]").click();
}

/** Click a ⋯ opener once it is still in view. Its popover closes on a scroll
 *  that moves the opener; settling the scroll first keeps the click's own
 *  scroll out of the way. */
async function openMenu(loc: ReturnType<Page["locator"]>): Promise<void> {
  await loc.scrollIntoViewIfNeeded();
  await loc.page().waitForTimeout(150);
  await loc.click();
  await expect(loc.page().locator("#wikiWorkPop")).toHaveCount(1);
}

async function stop(page: Page, s: string): Promise<void> {
  await groupBtn(page).click();
  await page.locator(`[data-work-stop="${s}"]`).click();
  await expect(groupBtn(page)).toContainText(s[0]!.toUpperCase() + s.slice(1));
}

test.beforeAll(async () => {
  await makeRoot(B, true);
  await makeRoot(BRO, true);
  await makeRoot(S, false);
  await makeRoot(R, false);
  await makeRoot(C, false, true);
  await makeFolderCapRoot();
  await makeRoot(TW, false, false, true);
  await makeRoot(TWS, false);
  for (const w of [ST, SL, SF, NR, NG, CL, AB, RT, TH]) await makeRoot(w, false);
  ledger = await startLedger();
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: Object.entries(roots)
        .map(([name, root]) => `${name}=${root}`)
        .join(","),
      WIKI_READONLY_ROOTS: roots[BRO]!,
      CLAUDE_USAGE_URL: LEDGER_BASE,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${B}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
  const want: Record<string, number> = { [B]: 4, [BRO]: 4, [S]: 3, [R]: 3, [C]: 6, [CF]: 7, [TW]: 3, [ST]: 3, [SL]: 3, [SF]: 3, [NR]: 3, [NG]: 3, [CL]: 3, [AB]: 3, [RT]: 3, [TH]: 3, [TWS]: 3 };
  for (const wiki of Object.keys(want)) {
    const warm = Date.now() + 20_000;
    for (;;) {
      const b = (await (await fetch(`${BASE}/api/wiki/pages?wiki=${wiki}&refresh=1`)).json()) as { work?: { threads: unknown[]; evidence?: unknown } };
      if (b.work?.threads.length === want[wiki]! && b.work?.evidence) break;
      if (Date.now() > warm) throw new Error(`the work-sessions memo never warmed for ${wiki}: ${JSON.stringify(b.work?.threads)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise<void>((resolve) => (ledger ? ledger.close(() => resolve()) : resolve()));
  for (const root of Object.values(roots)) await rm(root, { recursive: true, force: true });
});

test.describe("Wiki rail: work-thread boundaries", () => {

  test("a read-only wiki: the row ⋯ is its own opener holding Make own thread only, the split works, and no group offers Save as series", async ({ page }) => {
    await openReader(page, BRO);
    await expect(threadRow(page, TSPLIT).locator("[data-series-menu]")).toHaveCount(0);
    await expect(threadRow(page, TSPLIT).locator("[data-thread-row-menu]")).toHaveCount(1);
    await rowMenu(page, TSPLIT);
    await expect(page.locator("#wikiWorkPop [role=menuitem]")).toHaveCount(1);
    await page.locator("#wikiWorkPop [data-thread-split]").click();
    await expect(card(page, TSPLIT).locator(".wiki-thread-chip-own")).toHaveText("own thread");
    expect((await record(page, BRO)).splits).toHaveLength(1);
    await expect(groupCard(page, `group:anchor:${LA}`).locator("> .wiki-thread-acts [data-work-card-menu]")).toHaveCount(0);
    // Independent wiki settings: the writable copy holds nothing.
    expect(await stored(page, B)).toBeNull();
  });

  test("two tabs: a split in one and a kept-apart thread in the other both stay", async ({ context }) => {
    const a = await context.newPage();
    const b = await context.newPage();
    await openReader(a);
    await openReader(b);
    await rowMenu(a, TSPLIT);
    await a.locator("#wikiSeriesMenu [data-thread-split]").click();
    await expect(card(b, TSPLIT)).toHaveCount(1);
    await groupCard(b, `group:anchor:${LA}`).locator(".wiki-thread-fold").click();
    await openMenu(b.locator(`.wiki-thread-gbody .wiki-thread-card[data-thread="thread:${LB}"] [data-work-card-menu]`));
    await b.locator("#wikiWorkPop [data-work-keep]").click();
    await expect(card(a, LB).locator(".wiki-thread-chip-own")).toHaveText("kept separate");
    const rec = await record(a);
    expect(rec.splits.map((x: { page: string }) => x.page)).toEqual([TSPLIT]);
    expect(rec.keptApart).toEqual([LB]);
  });

  test("two tabs: a split one tab could not store survives the other tab's write and lands on its list once storage takes it (T4)", async ({ context }) => {
    const a = await context.newPage();
    const b = await context.newPage();
    // A's storage refuses the record until the test lets it through; A counts
    // as focused, so its next render may retry (R6).
    await a.addInitScript(([k]) => {
      const w = window as unknown as { __refuse: boolean };
      w.__refuse = true;
      document.hasFocus = () => true;
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === k && w.__refuse) throw new DOMException("quota", "QuotaExceededError");
        return set.call(this, key, value);
      };
    }, [workGroupKey(B)] as const);
    await openReader(a);
    await openReader(b);
    await rowMenu(a, TSPLIT);
    await a.locator("#wikiSeriesMenu [data-thread-split]").click();
    await expect(a.locator(".wiki-work-local")).toHaveText("this tab only");
    await groupCard(b, `group:anchor:${LA}`).locator(".wiki-thread-fold").click();
    await openMenu(b.locator(`.wiki-thread-gbody .wiki-thread-card[data-thread="thread:${LB}"] [data-work-card-menu]`));
    await b.locator("#wikiWorkPop [data-work-keep]").click();
    // A heard B's write: it shows B's kept-apart thread AND its own split.
    await expect(card(a, LB).locator(".wiki-thread-chip-own")).toHaveText("kept separate");
    await expect(card(a, TSPLIT).locator(".wiki-thread-chip-own")).toHaveText("own thread");
    await expect(a.locator(".wiki-work-local")).toHaveText("this tab only");
    await a.evaluate(() => ((window as unknown as { __refuse: boolean }).__refuse = false));
    // Any focused render retries: open and close the Group menu.
    await groupBtn(a).click();
    await a.keyboard.press("Escape");
    await expect(a.locator(".wiki-work-local")).toHaveCount(0);
    const rec = await record(b);
    expect(rec.splits.map((x: { page: string }) => x.page)).toEqual([TSPLIT]);
    expect(rec.keptApart).toEqual([LB]);
    await expect(card(b, TSPLIT).locator(".wiki-thread-chip-own")).toHaveText("own thread");
  });

  test("Reset keeps what this build does not read and a split another tab wrote since the menu opened", async ({ page }) => {
    await page.addInitScript(([k]) => {
      if (localStorage.getItem("__seeded")) return;
      localStorage.setItem("__seeded", "1");
      const record = {
        version: 1,
        stop: "threads",
        evidence: { series: false, future: 1 },
        splits: [{ id: "a1", page: "plans/t-split.md" }, { weird: true }],
        keptApart: ["notes/lone.md", 7],
        extra: "kept",
      };
      localStorage.setItem(k!, JSON.stringify(record));
    }, [workGroupKey(B)] as const);
    await openReader(page);
    await expect(card(page, TSPLIT)).toHaveCount(1);
    await groupBtn(page).click();
    // Another tab's write: a same-page setItem fires no storage event here.
    await page.evaluate((k) => {
      const r = JSON.parse(localStorage.getItem(k)!);
      r.splits.push({ id: "other", page: "gone/other.md" });
      localStorage.setItem(k, JSON.stringify(r));
    }, workGroupKey(B));
    await page.locator("[data-work-reset]").click();
    expect(await record(page)).toEqual({ version: 1, evidence: { future: 1 }, splits: [{ weird: true }, { id: "other", page: "gone/other.md" }], keptApart: [7], extra: "kept" });
    await expect(groupBtn(page)).toContainText("Related");
    await expect(card(page, TSPLIT)).toHaveCount(0);
  });

  test("a stale tab's Allow grouping removes only the anchor it showed: another tab's newer anchor on the thread's page stays (fix round 2, batch 3)", async ({ page }) => {
    await page.addInitScript(([k]) => {
      if (localStorage.getItem("__seeded")) return;
      localStorage.setItem("__seeded", "1");
      localStorage.setItem(k!, JSON.stringify({ version: 1, keptApart: ["plans/t-split.md"] }));
    }, [workGroupKey(B)] as const);
    await openReader(page);
    await expect(card(page, TKEY).locator(".wiki-thread-chip-own")).toHaveText("kept separate");
    await openMenu(card(page, TKEY).locator("[data-work-card-menu]"));
    // Another tab made t-key its own thread and kept it separate; a same-page
    // setItem fires no storage event here, so this tab still draws T whole.
    await page.evaluate((k) => {
      localStorage.setItem(k, JSON.stringify({ version: 1, keptApart: ["plans/t-split.md", "plans/t-key.md"], splits: [{ id: "s1", page: "plans/t-key.md" }] }));
    }, workGroupKey(B));
    await page.locator("#wikiWorkPop [data-work-allow]").click();
    expect(await record(page)).toEqual({ version: 1, keptApart: [TKEY], splits: [{ id: "s1", page: TKEY }] });
    await expect(card(page, TKEY).locator(".wiki-thread-chip-own")).toHaveText("own thread");
  });

  test("a stale tab's Reset removes only the anchor it showed: another tab's newer anchor and split stay (fix round 2, batch 3)", async ({ page }) => {
    await page.addInitScript(([k]) => {
      if (localStorage.getItem("__seeded")) return;
      localStorage.setItem("__seeded", "1");
      localStorage.setItem(k!, JSON.stringify({ version: 1, keptApart: ["plans/t-split.md"] }));
    }, [workGroupKey(B)] as const);
    await openReader(page);
    await expect(card(page, TKEY).locator(".wiki-thread-chip-own")).toHaveText("kept separate");
    await groupBtn(page).click();
    await page.evaluate((k) => {
      localStorage.setItem(k, JSON.stringify({ version: 1, keptApart: ["plans/t-split.md", "plans/t-key.md"], splits: [{ id: "s1", page: "plans/t-key.md" }] }));
    }, workGroupKey(B));
    await page.locator("[data-work-reset]").click();
    expect(await record(page)).toEqual({ version: 1, keptApart: [TKEY], splits: [{ id: "s1", page: TKEY }] });
  });

  test("Forget in the reset area removes that one definition, keeps the menu open, and keeps the rest (fix round 2, batch 3)", async ({ page }) => {
    await page.addInitScript(([k]) => {
      if (localStorage.getItem("__seeded")) return;
      localStorage.setItem("__seeded", "1");
      localStorage.setItem(
        k!,
        JSON.stringify({ version: 1, splits: [{ id: "a1", page: "plans/t-split.md" }, { id: "a2", page: "plans/gone.md" }], keptApart: ["notes/gone-k.md"] }),
      );
    }, [workGroupKey(B)] as const);
    await openReader(page);
    await groupBtn(page).click();
    await expect(page.locator(".wiki-work-def")).toHaveText(["Own thread: plans/gone.md — the page is gone", "Kept separate: notes/gone-k.md — the page is gone"]);
    await page.locator('[data-work-forget-split="a2"]').click();
    expect(await record(page)).toEqual({ version: 1, splits: [{ id: "a1", page: TSPLIT }], keptApart: ["notes/gone-k.md"] });
    await expect(page.locator(".wiki-work-def")).toHaveText(["Kept separate: notes/gone-k.md — the page is gone"]);
    await expect(page.locator("[data-work-reset]")).toContainText("Reset your splits and groups (2)");
    await page.locator('[data-work-forget-anchor="notes/gone-k.md"]').click();
    expect(await record(page)).toEqual({ version: 1, splits: [{ id: "a1", page: TSPLIT }] });
    await expect(page.locator(".wiki-work-def")).toHaveCount(0);
    await expect(card(page, TSPLIT)).toHaveCount(1);
  });

  test("storage refuses the write: the split lives in this tab only and says so; a reload is back on the server's thread", async ({ page }) => {
    await page.addInitScript(([k]) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === k) throw new DOMException("quota", "QuotaExceededError");
        return set.call(this, key, value);
      };
    }, [workGroupKey(B)] as const);
    await openReader(page);
    await rowMenu(page, TSPLIT);
    await page.locator("#wikiSeriesMenu [data-thread-split]").click();
    await expect(card(page, TSPLIT)).toHaveCount(1);
    await expect(page.locator(".wiki-work-local")).toHaveText("this tab only");
    await page.reload();
    await expect(card(page, TSPLIT)).toHaveCount(0);
  });

  test("Save as series: writes series: on both pages, the group re-forms by the series after the refresh, and today's series menu takes it back", async ({ page }) => {
    await openReader(page, S);
    const g = groupCard(page, `group:anchor:${LA}`);
    await expect(g).toHaveAttribute("class", /open/);
    await openMenu(g.locator("[data-work-card-menu]").first());
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    const key = page.locator("#wikiWorkPop [data-work-series-key]");
    await expect(key).toHaveValue("live-a");
    await expect(page.locator("#wikiWorkPop .wiki-work-series-child")).toHaveCount(2);
    await page.locator("#wikiWorkPop [data-work-series-go]").click();
    const sg = groupCard(page, "group:series:live-a");
    await expect(sg).toHaveCount(1);
    await expect(sg.locator(".wiki-thread-kind")).toHaveText("series");
    await expect(page.locator("#wikiWorkPop")).toHaveCount(0);
    // The open state moved onto the new fold key.
    await expect(sg).toHaveAttribute("class", /open/);
    for (const rel of [LA, LB]) expect(await readFile(path.join(roots[S]!, rel), "utf8")).toContain("series: live-a");
    // A series-named group offers no Save as series.
    await expect(sg.locator("[data-work-card-menu]")).toHaveCount(0);
    // The reverse is today's series menu, page by page.
    for (const rel of [LA, LB]) {
      const child = page.locator(`.wiki-thread-gbody .wiki-thread-card[data-thread="thread:${rel}"]`);
      if ((await child.count()) && !(await child.getAttribute("class"))!.includes("open")) await child.locator(".wiki-thread-fold").click();
      if (!(await threadRow(page, rel).count())) await card(page, rel).locator(".wiki-thread-fold").click();
      await rowMenu(page, rel);
      const listing = page.waitForResponse((r) => r.url().includes("/api/wiki/pages") && r.url().includes("refresh=1"));
      await page.locator('#wikiSeriesMenu [data-series-cmd="remove"]').click();
      await listing;
    }
    await expect(groupCard(page, `group:anchor:${LA}`)).toHaveCount(1);
    for (const rel of [LA, LB]) expect(await readFile(path.join(roots[S]!, rel), "utf8")).not.toContain("series:");
  });

  test("Save as series, refused on the second page: 1 of 2 written, the written page stays written, and the next offer joins that series", async ({ page }) => {
    let calls = 0;
    await page.route(
      (u) => u.pathname === "/api/wiki/series",
      async (route) => {
        calls++;
        if (calls === 2) return route.fulfill({ status: 409, json: { error: "the page changed (test)" } });
        return route.continue();
      },
    );
    await openReader(page, R);
    const g = groupCard(page, `group:anchor:${LA}`);
    await openMenu(g.locator("[data-work-card-menu]").first());
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    await page.locator("#wikiWorkPop [data-work-series-go]").click();
    const msg = page.locator("#wikiWorkPop .wiki-work-series-msg");
    await expect(msg).toContainText("1 of 2 written");
    await expect(msg).toContainText(`Not written: ${LB}`);
    expect(await readFile(path.join(roots[R]!, LA), "utf8")).toContain("series: live-a");
    expect(await readFile(path.join(roots[R]!, LB), "utf8")).not.toContain("series:");
    await page.keyboard.press("Escape");
    // One series among the pages now: the action joins it.
    await openMenu(groupCard(page, `group:anchor:${LA}`).locator("[data-work-card-menu]").first());
    await expect(page.locator("#wikiWorkPop [data-work-save-series]")).toContainText("Save as series «live-a»");
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    await expect(page.locator("#wikiWorkPop .wiki-work-series-key")).toContainText("Join the series «live-a»");
    await page.locator("#wikiWorkPop [data-work-series-go]").click();
    await expect(groupCard(page, "group:series:live-a")).toHaveCount(1);
    expect(await readFile(path.join(roots[R]!, LB), "utf8")).toContain("series: live-a");
  });
  // An `.html` twin is part of its markdown page's family (pick-up D1), so a
  // session that wrote only the twin anchors the group on the markdown page
  // and the twin is never a card or a group child of its own.
  test("Save as series on a group whose session wrote only an .html twin: its markdown parent is written, the refresh names the group by the series and the action leaves its menu", async ({ page }) => {
    await openReader(page, TW);
    const g = groupCard(page, `group:anchor:${LA}`);
    await expect(g).toHaveCount(1);
    await expect(page.locator(`#wikiList .wiki-thread-card[data-thread="thread:${LAH}"]`)).toHaveCount(0);
    await expect(groupCard(page, `group:anchor:${LAH}`)).toHaveCount(0);
    await openMenu(g.locator("[data-work-card-menu]").first());
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    await expect(page.locator("#wikiWorkPop [data-work-series-key]")).toHaveValue("live-a");
    await page.locator("#wikiWorkPop [data-work-series-go]").click();
    const sg = groupCard(page, "group:series:live-a");
    await expect(sg).toHaveCount(1);
    await expect(page.locator("#wikiWorkPop")).toHaveCount(0);
    await expect(groupCard(page, `group:anchor:${LA}`)).toHaveCount(0);
    await expect(sg.locator("[data-work-card-menu]")).toHaveCount(0);
    for (const rel of [LA, LB]) expect(await readFile(path.join(roots[TW]!, rel), "utf8")).toContain("series: live-a");
    expect(await readFile(path.join(roots[TW]!, LAH), "utf8")).not.toContain("series");
    // And after a reload, from the server's evidence alone.
    await openReader(page, TW);
    await expect(groupCard(page, "group:series:live-a")).toHaveCount(1);
  });

  test("Save as series re-checks the plan after the bases: a page another writer put into a series since the click is left alone, its label kept, and nothing is written", async ({ page }) => {
    await openReader(page, ST);
    const g = groupCard(page, `group:anchor:${LA}`);
    await openMenu(g.locator("[data-work-card-menu]").first());
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    await expect(page.locator("#wikiWorkPop .wiki-work-series-list.w")).toHaveCount(2);
    // The concurrent writer: Reader lenses becomes the labelled head of "other".
    const lb = path.join(roots[ST]!, LB);
    await writeFile(lb, ["---", "title: Reader lenses", "plan_status: active", "status_date: 2026-10-10", 'related: ["[[plans/live-a]]"]', "series: other", "series_label: Other work", "created: 2025-01-01", "---", "", "Body.", ""].join("\n"), "utf8");
    // The first rescan after the click: past any write the old snapshot made.
    const rescan = page.waitForResponse((r) => r.url().includes("/api/wiki/pages") && r.url().includes("refresh=1"));
    await page.locator("#wikiWorkPop [data-work-series-go]").click();
    await rescan;
    const msg = page.locator("#wikiWorkPop .wiki-work-series-msg");
    const after = await readFile(lb, "utf8");
    expect(after).toContain("series: other");
    expect(after).toContain("series_label: Other work");
    expect(await readFile(path.join(roots[ST]!, LA), "utf8")).not.toContain("series:");
    await expect(msg).toHaveText("Nothing written — joined another series since this menu opened: Reader lenses (in «Other work»)");
    await expect(page.locator("#wikiWorkPop [data-work-series-go]")).toBeDisabled();
  });
});

/** Fix round 2, batch 2: a network error mid-write, in-place retries, and
 *  the other ⋯ openers while a write runs. */
test.describe("Wiki rail: Save as series, network errors and retries", () => {
  test("the network drops the second write: 1 of 2 written with the error and the page left, the listing refreshed, the popover unlocked, no page error", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let calls = 0;
    await page.route(
      (u) => u.pathname === "/api/wiki/series",
      (route) => (++calls === 2 ? route.abort("connectionreset") : route.continue()),
    );
    await openReader(page, AB);
    await openMenu(groupCard(page, `group:anchor:${LA}`).locator("[data-work-card-menu]").first());
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    // The refresh after the writes, not the re-check's rescan before them.
    const refreshed = page.waitForRequest((r) => r.url().includes("/api/wiki/pages") && r.url().includes("refresh=1") && calls >= 2);
    await page.locator("#wikiWorkPop [data-work-series-go]").click();
    const msg = page.locator("#wikiWorkPop .wiki-work-series-msg");
    await expect(msg).toContainText(`1 of 2 written — stopped at ${LB}: Network error:`);
    await expect(msg).toContainText(`Not written: ${LB}`);
    await refreshed;
    await expect(page.locator("#wikiWorkPop [data-work-series-cancel]")).toBeEnabled();
    await expect(page.locator("#wikiWorkPop [data-work-series-go]")).toBeDisabled();
    expect(await readFile(path.join(roots[AB]!, LA), "utf8")).toContain("series: live-a");
    expect(await readFile(path.join(roots[AB]!, LB), "utf8")).not.toContain("series:");
    expect(errors).toEqual([]);
    await page.locator("#wikiWorkPop [data-work-series-cancel]").click();
    await expect(page.locator("#wikiWorkPop")).toHaveCount(0);
  });

  test("a refusal the reader can resolve in place keeps Write on: a failed re-read, then a key another writer took since; a new key then writes", async ({ page }) => {
    await openReader(page, RT);
    let failRescan = true;
    await page.route(
      (u) => u.pathname === "/api/wiki/pages" && u.searchParams.get("refresh") === "1",
      (route) => {
        if (!failRescan) return route.continue();
        failRescan = false;
        return route.fulfill({ status: 500, body: "boom" });
      },
    );
    await openMenu(groupCard(page, `group:anchor:${LA}`).locator("[data-work-card-menu]").first());
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    const key = page.locator("#wikiWorkPop [data-work-series-key]");
    const go = page.locator("#wikiWorkPop [data-work-series-go]");
    const msg = page.locator("#wikiWorkPop .wiki-work-series-msg");
    await expect(key).toHaveValue("live-a");
    await go.click();
    await expect(msg).toHaveText("Could not re-read the wiki listing — nothing written");
    await expect(go).toBeEnabled();
    await expect(key).toBeEnabled();
    // Another writer takes the key before the retry.
    await writeFile(path.join(roots[RT]!, "notes/late.md"), ["---", "title: Late note", "series: live-a", "created: 2025-01-01", "---", "", "Body.", ""].join("\n"), "utf8");
    await go.click();
    await expect(msg).toHaveText('"live-a" became a series here since this menu opened — nothing written; pick another key');
    await expect(go).toBeEnabled();
    await expect(key).toBeEnabled();
    for (const rel of [LA, LB]) expect(await readFile(path.join(roots[RT]!, rel), "utf8")).not.toContain("series:");
    await key.fill("fresh-key");
    await go.click();
    await expect(groupCard(page, "group:series:fresh-key")).toHaveCount(1);
    await expect(page.locator("#wikiWorkPop")).toHaveCount(0);
    for (const rel of [LA, LB]) expect(await readFile(path.join(roots[RT]!, rel), "utf8")).toContain("series: fresh-key");
  });

  test("anything unforeseen mid-run (a malformed re-read listing) still unlocks the popover and reports, with no page error", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await openReader(page, TH);
    await page.route(
      (u) => u.pathname === "/api/wiki/pages" && u.searchParams.get("refresh") === "1",
      (route) => route.fulfill({ status: 200, json: { pages: [null] } }),
    );
    await openMenu(groupCard(page, `group:anchor:${LA}`).locator("[data-work-card-menu]").first());
    await page.locator("#wikiWorkPop [data-work-save-series]").click();
    await page.locator("#wikiWorkPop [data-work-series-go]").click();
    const msg = page.locator("#wikiWorkPop .wiki-work-series-msg");
    await expect(msg).toContainText("Save as series stopped:");
    await expect(msg).toContainText("— reload to see what was written");
    await expect(page.locator("#wikiWorkPop [data-work-series-cancel]")).toBeEnabled();
    await expect(page.locator("#wikiWorkPop [data-work-series-go]")).toBeDisabled();
    expect(errors).toEqual([]);
    for (const rel of [LA, LB]) expect(await readFile(path.join(roots[TH]!, rel), "utf8")).not.toContain("series:");
  });
});

/**
 * Class check (round 3): focus after each reset-area action. Reset renders
 * above every entry, so a Forget whose focus fell to the first match of a
 * combined selector landed on Reset, and a second Enter wiped the record.
 * Each row: the record seeded, the key pressed on one control, the control
 * that must hold focus after the write and the repaint.
 */
test.describe("Wiki rail: reset-area focus (class check)", () => {
  const G = (i: number) => ({ id: `g${i}`, page: `gone/s-${i}.md` });
  const ANCHOR = "notes/gone-k.md";
  const FULL = { version: 1, stop: "areas", splits: [G(1), G(2), G(3)], keptApart: [ANCHOR] };
  const split = (id: string) => `[data-work-forget-split="${id}"]`;
  const anchor = (p: string) => `[data-work-forget-anchor="${p}"]`;
  const CHECKED_STOP = '[data-work-stop][aria-checked="true"]';

  async function seedAndOpen(page: Page, rec: unknown): Promise<void> {
    await page.addInitScript(
      ([k, v]) => {
        if (localStorage.getItem("__seeded")) return;
        localStorage.setItem("__seeded", "1");
        localStorage.setItem(k!, v!);
      },
      [workGroupKey(B), JSON.stringify(rec)] as const,
    );
    await openReader(page);
    await groupBtn(page).click();
    await expect(page.locator(".wiki-work-menu")).toHaveCount(1);
  }

  const forgets = (page: Page) =>
    page.locator("#wikiList .wiki-work-menu [data-work-forget-split], #wikiList .wiki-work-menu [data-work-forget-anchor]").evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-work-forget-split") ?? `anchor:${e.getAttribute("data-work-forget-anchor")}`),
    );

  const rows: { name: string; rec: unknown; on: string; key: string; focus: string; left: string[] }[] = [
    { name: "Forget the first entry (Enter): the next entry's Forget", rec: FULL, on: split("g1"), key: "Enter", focus: split("g2"), left: ["g2", "g3", `anchor:${ANCHOR}`] },
    { name: "Forget a middle entry (Enter): the next entry's Forget", rec: FULL, on: split("g2"), key: "Enter", focus: split("g3"), left: ["g1", "g3", `anchor:${ANCHOR}`] },
    { name: "Forget a middle entry (Space): the next entry's Forget", rec: FULL, on: split("g2"), key: " ", focus: split("g3"), left: ["g1", "g3", `anchor:${ANCHOR}`] },
    { name: "Forget the last entry (an anchor): the previous entry's Forget", rec: FULL, on: anchor(ANCHOR), key: "Enter", focus: split("g3"), left: ["g1", "g2", "g3"] },
    // An active split (t-split) and an active anchor (live-b) keep Reset in the
    // menu with no entry left under it, so the fallback must skip it.
    { name: "Forget the only entry (a split): the menu's checked stop, the menu open", rec: { version: 1, stop: "areas", splits: [{ id: "a1", page: TSPLIT }, G(1)] }, on: split("g1"), key: "Enter", focus: CHECKED_STOP, left: [] },
    { name: "Forget the only entry (an anchor): the menu's checked stop", rec: { version: 1, keptApart: [LB, ANCHOR] }, on: anchor(ANCHOR), key: "Enter", focus: CHECKED_STOP, left: [] },
  ];

  test("the repro: Enter on Forget, then Enter again forgets the next entry and never resets", async ({ page }) => {
    await seedAndOpen(page, FULL);
    await page.locator(split("g2")).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    expect(await record(page)).toEqual({ version: 1, stop: "areas", splits: [G(1)], keptApart: [ANCHOR] });
    await expect(page.locator(".wiki-work-menu")).toHaveCount(1);
    await expect(page.locator(anchor(ANCHOR))).toBeFocused();
  });
});
