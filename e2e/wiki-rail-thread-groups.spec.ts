/**
 * /wiki rail — **grouped Work threads** (plan
 * `muninn-wiki-work-thread-grouping`, PR 3): the Group control and its menu
 * (mouse and keyboard), the Related and Areas stops, the group and child
 * cards, `+ N more threads`, the shared context line, the lift out of Activity
 * and its return when a child or the group closes, pins inside groups, facets
 * before the five-card cap with names that do not move, the preference record
 * (D17) across a reload, another tab, a refused write and a malformed value,
 * relations incomplete (Threads with a reason), no ledger (no section), a
 * read-only wiki, and the two new headers' width table at the 260 and 300 px
 * rails in both themes.
 *
 * ONE muninn, FIVE temp wikis, ONE fake `node:http` claude-usage:
 *
 *  - `wsgroups` — eleven sessions, one focus page each, so eleven threads.
 *    `alpha-1`…`alpha-4` share `series: alpha` (a SERIES group of four, the
 *    first card); `misc/rel-1` and `notes/rel-2` are joined by `rel-2`'s
 *    `related:` entry (a RELATED group named by its anchor); `solo-1`…`solo-5`
 *    are lone threads, `solo-1` and `solo-2` sharing `project: proj-b` (a
 *    PROJECT group at Areas). The alpha-1 and alpha-2 sessions also touch
 *    `plans/ctx.md` (the shared context line).
 *  - `wsgroupsro` — the same files under `WIKI_READONLY_ROOTS`.
 *  - `wsgplain` — the ledger 404s the sessions form: no section (D11).
 *  - `wsgbroad` — five threads in one series `big` (`big-1`…`big-5`): a group
 *    whose pinned fifth child shows past the first three beside `+ 1 more`.
 *  - `wsgfocus` — the focus table's wiki: a series and a thread whose keys
 *    carry a `"` (see the last describe block).
 *
 * Synthetic names only (D11 of the plan: no NAV data). No model calls, and the
 * only writes are the reader's own localStorage.
 *
 * Screenshots for the prototype comparison are written only when
 * `WIKI_GROUP_SHOTS` names a directory outside the repo; the case that takes
 * them asserts either way, so CI runs it and never skips.
 *
 * SPAWN ENV: `e2eEnv()` blanks `CLAUDE_USAGE_URL`, so it is set AFTER it.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { RAIL_WIDTH_KEY } from "../src/dashboard/views/components/wiki-rail-width.ts";
import { foldsKey, threadPinKey, type RailGroupCard, type RailThreadCard } from "../src/dashboard/views/components/wiki-recents.ts";
import { threadCardHeaderHtml, threadGroupHeaderHtml } from "../src/dashboard/views/components/wiki-thread-view.ts";
import { workGroupKey } from "../src/dashboard/views/components/wiki-work-group-record.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";

const PORT = e2ePort("wiki-rail-thread-groups");
const LEDGER_PORT = e2ePort("wiki-rail-thread-groups/ledger");
const BASE = `http://127.0.0.1:${PORT}`;
const LEDGER_BASE = `http://127.0.0.1:${LEDGER_PORT}`;
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const GROUPS = "wsgroups";
const RO = "wsgroupsro";
const PLAIN = "wsgplain";
const BROAD = "wsgbroad";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.now();

const A = ["plans/alpha-1.md", "plans/alpha-2.md", "plans/alpha-3.md", "plans/alpha-4.md"];
const REL1 = "misc/rel-1.md";
const REL2 = "notes/rel-2.md";
const SOLO = ["notes/solo-1.md", "notes/solo-2.md", "notes/solo-3.md", "notes/solo-4.md", "notes/solo-5.md"];
const CTX = "plans/ctx.md";
/** One session per focus page, newest first: the order of the threads. */
const FOCUS = [...A, REL1, REL2, ...SOLO];
const BIG = [1, 2, 3, 4, 5].map((i) => `plans/big-${i}.md`);
/** Five pages the first two `big` sessions only touch: a shared context past three. */
const BCTX = [1, 2, 3, 4, 5].map((i) => `notes/bctx-${i}.md`);
/** `wsgfocus` (the focus-restore table): a series whose name and a lone
 *  thread whose path carry a `"`, so every key the restore looks up needs
 *  `CSS.escape`. Five series threads (`+ 2 more`), three lone ones. */
const FOCUSW = "wsgfocus";
const FSERIES = 'q"t';
const FQ = [1, 2, 3, 4, 5].map((i) => `plans/fq-${i}.md`);
const FLONE = ['notes/l"one.md', "notes/lone-2.md", "notes/lone-3.md"];
const FFOCUS = [...FQ, ...FLONE];
/** The focus pages a wiki's ledger serves, newest first. */
const focusOf = (wiki: string | undefined) =>
  wiki === GROUPS || wiki === RO ? FOCUS : wiki === BROAD ? BIG : wiki === FOCUSW ? FFOCUS : [];
/** Pages the first two sessions only touch (a shared context past three). */
const ctxOf = (wiki: string | undefined) => (wiki === BROAD || wiki === FOCUSW ? BCTX : []);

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
  const live = wiki === GROUPS || wiki === RO;
  const focus = focusOf(wiki);
  if (url.searchParams.get("sessions") === "1") {
    if (!focus.length) return json({ error: "not found" }, 404);
    const sessions = focus.map((p, i) => {
      const at = NOW - (i + 1) * HOUR;
      const files: [string, number][] = [[p, 5]];
      if (live && i < 2) files.push([CTX, 1]);
      if (i < 2) for (const c of ctxOf(wiki)) files.push([c, 1]);
      return {
        id: `g${i}`,
        provider: "claude",
        title: `session ${i}`,
        first: at - 30 * 60_000,
        last: at,
        bulk: false,
        text: { from: "prompt", paths: [p], links: [], files: [] },
        files: files.map(([f, edits]) => ({ p: f, edits, firstMs: at - 30 * 60_000, lastMs: at })),
      };
    });
    // PR 4's focus rows: a second session on the focus wiki's first lone
    // thread, so that card offers `▸ split into 2 sessions`. One edit, 7.5
    // days old (named in its prompt, so a focus): it adds 0.07 raw, which
    // leaves the card order as it was.
    if (wiki === FOCUSW) {
      const at = NOW - 180 * HOUR;
      sessions.push({
        id: "gx",
        provider: "claude",
        title: "session gx",
        first: at - 30 * 60_000,
        last: at,
        bulk: false,
        text: { from: "prompt", paths: [FLONE[0]!], links: [], files: [] },
        files: [{ p: FLONE[0]!, edits: 1, firstMs: at - 30 * 60_000, lastMs: at }],
      });
    }
    // P2 (plan `muninn-fag-wiki-areas`): the section draws only when some
    // thread holds two sessions, so the other wikis get a second session too:
    // on `solo-5`, past the five-card cap, and on `big-1`, already the top.
    // Old and 0.01 edits (raw ≈ 0.001), so no card moves.
    const extra = wiki === GROUPS || wiki === RO ? SOLO[4]! : wiki === BROAD ? BIG[0]! : null;
    if (extra) {
      const at = NOW - 180 * HOUR;
      sessions.push({
        id: "gy",
        provider: "claude",
        title: "session gy",
        first: at - 30 * 60_000,
        last: at,
        bulk: false,
        text: { from: "prompt", paths: [extra], links: [], files: [] },
        files: [{ p: extra, edits: 0.01, firstMs: at - 30 * 60_000, lastMs: at }],
      });
    }
    const since = Number(url.searchParams.get("since"));
    const until = url.searchParams.has("until") ? Number(url.searchParams.get("until")) : Date.now();
    return json({ form: "sessions", root, since, until, limit: 200, truncated: false, sessions });
  }
  const until = url.searchParams.get("until");
  if (until) {
    // ctx.md had a write before the window, so the sessions only TOUCH it.
    const pre = live ? [{ p: CTX, w: NOW - 20 * DAY, s: 1 }] : ctxOf(wiki).map((p) => ({ p, w: NOW - 20 * DAY, s: 1 }));
    return json({ root, pages: pre, pageCount: pre.length, bulk: 10, limit: 5000, truncated: false, until: Number(until) });
  }
  const pages = focus.map((p, i) => ({ p, w: NOW - (i + 1) * HOUR, s: 1 }));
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

async function makeRoot(name: string): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-groups-${name}-`));
  roots[name] = root;
  await writeFile(
    path.join(root, ".wiki-reader.json"),
    JSON.stringify({ activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 8 }, project: { frontmatter: ["project"] } }),
    "utf8",
  );
  const write = async (rel: string, fm: string[], ago: number, body = "Body.") => {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", ...fm, "created: 2025-01-01", "---", "", body, ""].join("\n"), "utf8");
    const stamp = new Date(NOW - ago);
    await utimes(abs, stamp, stamp);
  };
  await write(A[0]!, ["title: Alpha one — the lead", "series: alpha", "series_label: Alpha series", "project: proj-a"], HOUR);
  await write(A[1]!, ["title: Alpha two", "series: alpha"], 2 * HOUR);
  await write(A[2]!, ["title: Alpha three", "series: alpha"], 3 * HOUR);
  await write(A[3]!, ["title: Alpha four", "series: alpha"], 4 * HOUR);
  await write(REL1, ["title: Rel one"], 5 * HOUR);
  await write(REL2, ["title: Rel two", 'related: ["[[misc/rel-1]]"]'], 6 * HOUR);
  for (const [i, rel] of SOLO.entries()) await write(rel, [`title: Solo ${i + 1}`, ...(i < 2 ? ["project: proj-b"] : [])], (7 + i) * HOUR);
  await write(CTX, ["title: Shared context page"], 20 * DAY);
  for (let i = 1; i <= 4; i++) await write(`notes/old-${i}.md`, [`title: Old ${i}`], (10 + i) * DAY);
}

async function makeBroadRoot(): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-groups-${BROAD}-`));
  roots[BROAD] = root;
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 8 } }), "utf8");
  for (const [i, rel] of BIG.entries()) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", `title: Big ${i + 1}`, "series: big", "created: 2025-01-01", "---", "", "Body.", ""].join("\n"), "utf8");
    const stamp = new Date(NOW - (i + 1) * HOUR);
    await utimes(abs, stamp, stamp);
  }
  for (const [i, rel] of BCTX.entries()) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", `title: Broad context ${i + 1}`, "created: 2025-01-01", "---", "", "Body.", ""].join("\n"), "utf8");
    const stamp = new Date(NOW - 20 * DAY);
    await utimes(abs, stamp, stamp);
  }
}

async function makeFocusRoot(): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-groups-${FOCUSW}-`));
  roots[FOCUSW] = root;
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 8 } }), "utf8");
  const write = async (rel: string, fm: string[], ago: number) => {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", ...fm, "created: 2025-01-01", "---", "", "Body.", ""].join("\n"), "utf8");
    const stamp = new Date(NOW - ago);
    await utimes(abs, stamp, stamp);
  };
  for (const [i, rel] of FQ.entries()) await write(rel, [`title: Quote ${i + 1}`, `series: '${FSERIES}'`], (i + 1) * HOUR);
  for (const [i, rel] of FLONE.entries()) await write(rel, [`title: Lone ${i + 1}`], (6 + i) * HOUR);
  for (const [i, rel] of BCTX.entries()) await write(rel, [`title: Focus context ${i + 1}`], 20 * DAY);
  // Bookkeeping pages: the rail's foldable section header.
  for (const rel of ["index.md", "log.md"]) await write(rel, [`title: ${rel}`], 30 * DAY);
}

const cards = (page: Page) => page.locator("#wikiList > .wiki-thread-card");
const groupCard = (page: Page, key: string) => page.locator(`#wikiList > .wiki-thread-card[data-thread-group="${key}"]`);
const body = (page: Page, key: string) => page.locator(`.wiki-thread-gbody[data-thread-group-body="${key}"]`);
const relsIn = (page: Page, s: string) =>
  page.locator(`.wiki-list-item[data-section="${s}"]`).evaluateAll((els) => els.map((e) => e.getAttribute("data-relpath")));
const groupBtn = (page: Page) => page.locator("[data-work-group-menu]");
const menu = (page: Page) => page.locator(".wiki-work-menu");
const stored = (page: Page, wiki = GROUPS) => page.evaluate((k) => localStorage.getItem(k), workGroupKey(wiki));
/** Top-level cards as `kind:key`, the shape a test compares. */
const cardKeys = (page: Page) =>
  cards(page).evaluateAll((els) => els.map((e) => (e.hasAttribute("data-thread-group") ? `group:${e.getAttribute("data-thread-group")}` : `thread:${e.getAttribute("data-thread")}`)));

async function openReader(page: Page, wiki: string = GROUPS): Promise<void> {
  await fetch(`${BASE}/api/wiki/pages?wiki=${wiki}&refresh=1`);
  const listing = page.waitForResponse((r) => r.url().includes("/api/wiki/pages") && r.url().includes(`wiki=${wiki}`) && r.ok());
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  await listing;
  await expect(page.locator('.wiki-list-sec[data-section="activity"]')).toHaveCount(1);
}

/** How one header fits (the threads spec's harness, for the two new headers):
 *  every text run inside the fold and the rail, the fold clear of the 📌,
 *  nothing cut by a clipping box, and each declared line's line count. */
const headerFit = (cardEl: Element) => {
  const r = (e: Element | Range) => e.getBoundingClientRect();
  const fold = cardEl.querySelector(".wiki-thread-fold")!;
  const pin = cardEl.querySelector(".wiki-thread-pin")!;
  const rail = document.querySelector(".wiki-layout > .wiki-pane:first-child")!;
  const label = cardEl.querySelector(".wiki-thread-label")!;
  const name = cardEl.querySelector(".wiki-thread-name")!;
  const issues: string[] = [];
  const linesOf = (el: Element) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = r(el);
    const tops = new Set(
      Array.from(range.getClientRects())
        .filter((b) => b.width > 0 && b.top + b.height / 2 <= box.bottom)
        .map((b) => Math.round(b.top + b.height / 2)),
    );
    const sorted = [...tops].sort((a, b) => a - b);
    return sorted.filter((t, i) => i === 0 || t - sorted[i - 1]! > 3).length;
  };
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  const parts: Array<{ text: string; width: number }> = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (!t.data.trim() || t.parentElement!.closest(".wiki-sr-only")) continue;
    const range = document.createRange();
    range.selectNodeContents(t);
    const rects = Array.from(range.getClientRects()).filter((b) => b.width > 0);
    const byLine = new Map<number, { l: number; r: number }>();
    for (const b of rects) {
      const k = Math.round(b.top + b.height / 2);
      const o = byLine.get(k);
      byLine.set(k, { l: Math.min(o?.l ?? b.left, b.left), r: Math.max(o?.r ?? b.right, b.right) });
    }
    parts.push({ text: t.data, width: [...byLine.values()].reduce((s, x) => s + x.r - x.l, 0) });
    if (!rects.length) issues.push(`"${t.data}" draws no glyph`);
    for (const b of rects) {
      if (b.left < r(fold).left - 0.5 || b.right > r(fold).right + 0.5) issues.push(`"${t.data}" leaves the fold`);
      if (b.right > r(rail).right + 0.5) issues.push(`"${t.data}" leaves the rail`);
      for (let a = t.parentElement!; a !== cardEl; a = a.parentElement!) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== "visible" && (b.left < r(a).left - 0.5 || b.right > r(a).right + 0.5)) issues.push(`"${t.data}" cut by .${a.className}`);
        const clampedName = a === name && linesOf(name) === 2;
        if (cs.overflowY !== "visible" && !clampedName && (b.top < r(a).top - 0.5 || b.bottom > r(a).bottom + 0.5)) issues.push(`"${t.data}" cut vertically by .${a.className}`);
      }
    }
  }
  if (r(fold).right > r(pin).left + 0.5) issues.push("the fold runs under the 📌");
  if (r(pin).right > r(rail).right + 0.5) issues.push("the 📌 leaves the rail");
  const lines = Array.from(cardEl.querySelectorAll(".wiki-thread-line")).map((l) => ({ cls: l.className, lines: linesOf(l) }));
  const partLines = Array.from(cardEl.querySelectorAll(".wiki-thread-line > span")).map((q) => ({ text: q.textContent, lines: linesOf(q) }));
  return { issues, nameLines: linesOf(name), lines, partLines, label: r(label).width, parts };
};

/** The two new headers' width table rows, built by the real renderers. */
const TABLE_NOW = new Date(2026, 9, 15, 10, 0).getTime();
const at = (mo: number, d: number, h: number, m: number) => new Date(2026, mo, d, h, m).getTime();
const SPANS = [
  { form: "cross-day, older → yesterday", first: at(9, 12, 5, 21), last: at(9, 14, 23, 51) },
  { form: "cross-day, yesterday → today", first: at(9, 14, 5, 21), last: at(9, 15, 9, 45) },
] as const;
const NAMES = ["Alpha", "Alpha work on the long-running migration of every remaining reader surface to the new store"];
const sessionsOf = (n: number, span: (typeof SPANS)[number]) =>
  Array.from({ length: n }, (_, i) => ({ id: `w${i}`, provider: "claude", title: "", first: i === 0 ? span.first : span.first + 1000, last: i === 0 ? span.last : span.last - 1000 }));
function groupRows(): { id: string; html: string }[] {
  const rows: { id: string; html: string }[] = [];
  for (const threads of [2, 17])
    for (const n of [1, 12, 123])
      for (const moves of [0, 999])
        for (const span of SPANS)
          for (const [ni, name] of NAMES.entries())
            for (const label of ["series", "related", "project"] as const) {
              const card: RailGroupCard = {
                group: true, key: "x", foldKey: "group:anchor:x", toggleKey: "group:anchor:x", open: false, label, name,
                pinned: false, pinAnchor: "x", anchorVisible: !(threads === 17 && n === 123), threads,
                sessions: sessionsOf(n, span), movesYou: moves, children: [], hidden: 0, context: [], witnesses: [], score: 1,
                ageMs: span.last,
              };
              rows.push({ id: `group ${threads}t ${n}s ✋${moves || "-"} ${span.form} name${ni} ${label}`, html: threadGroupHeaderHtml(card, true, TABLE_NOW, moves > 0) });
            }
  return rows;
}
const WHYS = ["anchor", "↔ 1 link", "↔ 12 links · ABCD-12345 +3 · series · project"];
const ALSO = [[], ["A long series label that names a whole piece of work"]];
function childRows(): { id: string; html: string }[] {
  const rows: { id: string; html: string }[] = [];
  for (const n of [1, 12, 123])
    for (const moves of [0, 999])
      for (const span of SPANS)
        for (const [ni, name] of NAMES.entries())
          for (const why of WHYS)
            for (const also of ALSO) {
              const card: RailThreadCard = {
                key: "x", foldKey: "thread:x", toggleKey: "thread:x", name, open: false, pinned: false, pinAnchor: "x",
                focus: [], created: [], touched: [], movesYou: moves, score: 1, sessions: sessionsOf(n, span), ageMs: span.last,
                child: { anchor: why === "anchor", why, witnesses: [], also },
              };
              rows.push({ id: `child ${n}s ✋${moves || "-"} ${span.form} name${ni} why${WHYS.indexOf(why)} also${also.length}`, html: threadCardHeaderHtml(card, true, TABLE_NOW, moves > 0) });
            }
  return rows;
}

test.beforeAll(async () => {
  await makeRoot(GROUPS);
  await makeRoot(RO);
  await makeRoot(PLAIN);
  await makeBroadRoot();
  await makeFocusRoot();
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
      WIKI_READONLY_ROOTS: roots[RO]!,
      CLAUDE_USAGE_URL: LEDGER_BASE,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${GROUPS}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
  for (const wiki of [GROUPS, RO, BROAD, FOCUSW]) {
    const warm = Date.now() + 20_000;
    for (;;) {
      const b = (await (await fetch(`${BASE}/api/wiki/pages?wiki=${wiki}&refresh=1`)).json()) as { work?: { threads: unknown[]; evidence?: unknown } };
      if (b.work?.threads.length === focusOf(wiki).length && b.work.evidence) break;
      if (Date.now() > warm) throw new Error("the work-sessions memo never warmed for " + wiki);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise<void>((resolve) => (ledger ? ledger.close(() => resolve()) : resolve()));
  for (const root of Object.values(roots)) await rm(root, { recursive: true, force: true });
});

test.describe("Wiki rail: grouped work threads", () => {
  test("defaults (D1): Related with every box checked; a series group first, open with its first child; five cards hold nine of eleven threads", async ({
    page,
  }) => {
    await openReader(page);
    await expect(groupBtn(page)).toContainText("Related");
    expect(await stored(page)).toBeNull();
    expect(await cardKeys(page)).toEqual([
      "group:group:series:alpha",
      `group:group:anchor:${REL1}`,
      `thread:thread:${SOLO[0]}`,
      `thread:thread:${SOLO[1]}`,
      `thread:thread:${SOLO[2]}`,
    ]);
    const alpha = groupCard(page, "group:series:alpha");
    await expect(alpha.locator(".wiki-thread-kind")).toHaveText("series");
    await expect(alpha.locator(".wiki-thread-name")).toContainText("Alpha series");
    await expect(alpha.locator(".wiki-thread-meta")).toContainText("4 threads · 4 sessions");
    await expect(alpha.locator(".wiki-thread-fold")).toHaveAttribute("aria-expanded", "true");
    await expect(alpha.locator(".wiki-thread-disclose")).toContainText("Hide 4 threads");
    // Three children show, the anchor open; `+ 1 more thread` holds the fourth.
    const kids = body(page, "group:series:alpha").locator(".wiki-thread-card");
    await expect(kids).toHaveCount(3);
    await expect(kids.nth(0).locator(".wiki-thread-fold")).toHaveAttribute("aria-expanded", "true");
    await expect(kids.nth(1).locator(".wiki-thread-fold")).toHaveAttribute("aria-expanded", "false");
    await expect(kids.nth(0).locator(".wiki-thread-why")).toHaveText("anchor");
    await expect(kids.nth(1).locator(".wiki-thread-why")).toContainText("↔ series");
    // Its text, then a screen-reader-only group name (the a11y case below).
    await expect(body(page, "group:series:alpha").locator(".wiki-thread-more")).toHaveText("+ 1 more thread in Alpha series");
    // Shared context: the touched page, once, not per child.
    await expect(body(page, "group:series:alpha").locator(".wiki-thread-context .wiki-thread-link")).toHaveText(["Shared context page"]);
    await expect(page.locator(".wiki-thread-touched")).toHaveCount(0);
    // The RELATED group is named by its anchor.
    const rel = groupCard(page, `group:anchor:${REL1}`);
    await expect(rel.locator(".wiki-thread-kind")).toHaveText("related");
    await expect(rel.locator(".wiki-thread-name")).toContainText("Rel one");
    // Parent and child folds have distinct accessible names.
    const parentName = await alpha.locator(".wiki-thread-fold").evaluate((e) => e.textContent);
    const childName = await kids.nth(0).locator(".wiki-thread-fold").evaluate((e) => e.textContent);
    expect(parentName).not.toBe(childName);
    // The menu: Related checked, all three boxes checked, card counts per stop.
    await groupBtn(page).click();
    await expect(menu(page)).toBeVisible();
    await expect(page.locator('[data-work-stop="related"]')).toHaveAttribute("aria-checked", "true");
    await expect(page.locator('[data-work-stop="threads"] .wiki-work-n')).toHaveText("11");
    await expect(page.locator('[data-work-stop="related"] .wiki-work-n')).toHaveText("7");
    for (const k of ["related", "issue", "series"]) await expect(page.locator(`[data-work-evidence="${k}"]`)).toHaveAttribute("aria-checked", "true");
  });

  // Fix round 1 batch 3 (focus loss): a repaint nobody in this tab asked for
  // keeps focus on the open menu's item, and Escape still closes the menu.
  const menuFocus = (p: Page) => p.evaluate(() => document.activeElement?.getAttribute("data-work-evidence") ?? document.activeElement?.tagName ?? null);
  async function openMenuOnSeries(p: Page): Promise<void> {
    await groupBtn(p).focus();
    await p.keyboard.press("Enter");
    await p.keyboard.press("End");
    expect(await menuFocus(p)).toBe("series");
  }
  async function escapeReturnsToButton(p: Page): Promise<void> {
    await p.keyboard.press("Escape");
    await expect(menu(p)).toHaveCount(0);
    expect(await p.evaluate(() => document.activeElement?.hasAttribute("data-work-group-menu"))).toBe(true);
  }

  // Fix round 2 batch 2. Safari does not focus a clicked button, so a JS
  // `.click()` stands in for its click on the options button.
  const optionsOpen = (p: Page) => p.evaluate(() => !(document.getElementById("wikiOptions") as HTMLElement).hidden);
  const clickOptionsWithoutFocus = (p: Page) => p.evaluate(() => document.getElementById("wikiOptionsBtn")!.click());
  /** Arm a flag that the next rail repaint sets. */
  const armRepaint = (p: Page) =>
    p.evaluate(() => {
      const w = window as unknown as { __repainted: boolean; __repaintObs?: MutationObserver };
      w.__repaintObs?.disconnect();
      w.__repainted = false;
      w.__repaintObs = new MutationObserver(() => (w.__repainted = true));
      w.__repaintObs.observe(document.getElementById("wikiList")!, { childList: true });
    });
  const repainted = (p: Page) => expect.poll(() => p.evaluate(() => (window as unknown as { __repainted: boolean }).__repainted)).toBe(true);
  /** Another tab flips Same issue; `b` repaints from the storage event. */
  async function writeInOtherTab(a: Page, b: Page): Promise<void> {
    await armRepaint(b);
    await groupBtn(a).click();
    await a.locator('[data-work-evidence="issue"]').click();
    await groupBtn(a).click();
    await repainted(b);
  }
  const activeAttr = (p: Page, attr: string) => p.evaluate((a) => document.activeElement?.getAttribute(a) ?? null, attr);

  test("Areas joins the shared project; a saved choice survives a reload per wiki and leaves the read-only copy on Related", async ({ page }) => {
    await openReader(page);
    await groupBtn(page).click();
    await page.locator('[data-work-stop="areas"]').click();
    await expect(groupBtn(page)).toContainText("Areas");
    await expect(groupCard(page, "group:project:proj-b")).toHaveCount(1);
    await expect(groupCard(page, "group:project:proj-b").locator(".wiki-thread-kind")).toHaveText("project");
    await page.reload();
    await expect(groupBtn(page)).toContainText("Areas");
    await expect(groupCard(page, "group:project:proj-b")).toHaveCount(1);
    await openReader(page, RO);
    await expect(groupBtn(page)).toContainText("Related");
  });

  test("a read-only wiki: the control works, and the choice is its own", async ({ page }) => {
    await openReader(page, RO);
    await expect(groupCard(page, "group:series:alpha")).toHaveCount(1);
    await groupBtn(page).click();
    await page.locator('[data-work-stop="threads"]').click();
    await expect(groupBtn(page)).toContainText("Threads");
    expect(JSON.parse((await stored(page, RO))!)).toEqual({ version: 1, stop: "threads" });
    expect(await stored(page, GROUPS)).toBeNull();
  });

  test("pins in groups: a child's 📌 moves its group first and marks the child; the group's 📌 clears it; both survive a reload", async ({ page }) => {
    await openReader(page);
    const rel = groupCard(page, `group:anchor:${REL1}`);
    await rel.locator(".wiki-thread-fold").click();
    const rel2 = body(page, `group:anchor:${REL1}`).locator(`.wiki-thread-card[data-thread="thread:${REL2}"]`);
    await rel2.locator(".wiki-thread-pin").click();
    expect(await page.evaluate((k) => localStorage.getItem(k), threadPinKey(GROUPS))).toBe(REL2);
    expect((await cardKeys(page))[0]).toBe(`group:group:anchor:${REL1}`);
    await expect(groupCard(page, `group:anchor:${REL1}`)).toHaveClass(/\bpinned\b/);
    await expect(groupCard(page, `group:anchor:${REL1}`).locator(".wiki-thread-pin")).toHaveAttribute("aria-pressed", "true");
    await expect(rel2.locator(".wiki-thread-pin")).toHaveAttribute("aria-pressed", "true");
    await expect(body(page, `group:anchor:${REL1}`).locator(`.wiki-thread-card[data-thread="thread:${REL1}"] .wiki-thread-pin`)).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    expect((await cardKeys(page))[0]).toBe(`group:group:anchor:${REL1}`);
    // The group's 📌, pressed, clears the pin; focus stays on it.
    const gpin = groupCard(page, `group:anchor:${REL1}`).locator(".wiki-thread-pin");
    await gpin.focus();
    await page.keyboard.press("Enter");
    expect(await page.evaluate((k) => localStorage.getItem(k), threadPinKey(GROUPS))).toBeNull();
    expect((await cardKeys(page))[0]).toBe("group:group:series:alpha");
    expect(await page.evaluate(() => document.activeElement?.closest(".wiki-thread-card")?.getAttribute("data-thread-group"))).toBe(`group:anchor:${REL1}`);
    // The group's 📌, unpressed, pins the anchor.
    await groupCard(page, `group:anchor:${REL1}`).locator(".wiki-thread-pin").click();
    expect(await page.evaluate((k) => localStorage.getItem(k), threadPinKey(GROUPS))).toBe(REL1);
  });

  test("across tabs: a stop change in one tab repaints the other, which writes nothing back", async ({ context }) => {
    await context.addInitScript(([key]) => {
      const w = window as unknown as { __recordWrites: number };
      w.__recordWrites = 0;
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === key) w.__recordWrites++;
        return set.call(this, k, v);
      };
    }, [workGroupKey(GROUPS)] as const);
    const a = await context.newPage();
    const b = await context.newPage();
    await openReader(a);
    await openReader(b);
    await groupBtn(a).click();
    await a.locator('[data-work-stop="threads"]').click();
    await expect(groupBtn(b)).toContainText("Threads");
    await expect(b.locator(".wiki-thread-group")).toHaveCount(0);
    expect(await b.evaluate(() => (window as unknown as { __recordWrites: number }).__recordWrites)).toBe(0);
    // b's next choice merges onto a's record.
    await groupBtn(b).click();
    await b.locator('[data-work-evidence="issue"]').click({ force: true }); // disabled at Threads: no write
    await b.locator('[data-work-stop="related"]').click();
    await groupBtn(b).click();
    await b.locator('[data-work-evidence="issue"]').click();
    await expect(groupBtn(a)).toContainText("Related");
    expect(JSON.parse((await stored(a))!)).toEqual({ version: 1, stop: "related", evidence: { issue: false } });
    expect(await a.evaluate(() => (window as unknown as { __recordWrites: number }).__recordWrites)).toBe(1);
  });

  test("a refused write keeps the choice in this tab and says so; a reload is back on D1", async ({ page }) => {
    await page.addInitScript(([key]) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === key) throw new DOMException("quota", "QuotaExceededError");
        return set.call(this, k, v);
      };
    }, [workGroupKey(GROUPS)] as const);
    await openReader(page);
    await groupBtn(page).click();
    await page.locator('[data-work-stop="threads"]').click();
    await expect(groupBtn(page)).toContainText("Threads");
    await expect(page.locator(".wiki-work-local")).toHaveText("this tab only");
    expect(await stored(page)).toBeNull();
    await page.reload();
    await expect(groupBtn(page)).toContainText("Related");
  });

  test("refused writes: a second edit keeps the first one this tab made", async ({ page }) => {
    await page.addInitScript(([key]) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === key) throw new DOMException("quota", "QuotaExceededError");
        return set.call(this, k, v);
      };
    }, [workGroupKey(GROUPS)] as const);
    await openReader(page);
    await groupBtn(page).click();
    await page.locator('[data-work-evidence="series"]').click();
    await expect(page.locator('[data-work-evidence="series"]')).toHaveAttribute("aria-checked", "false");
    await page.locator('[data-work-evidence="related"]').click();
    await expect(page.locator('[data-work-evidence="related"]')).toHaveAttribute("aria-checked", "false");
    await expect(page.locator('[data-work-evidence="series"]')).toHaveAttribute("aria-checked", "false");
    await page.locator('[data-work-stop="areas"]').click();
    await expect(groupBtn(page)).toContainText("Areas");
    await groupBtn(page).click();
    await expect(page.locator('[data-work-evidence="series"]')).toHaveAttribute("aria-checked", "false");
    await expect(page.locator('[data-work-evidence="related"]')).toHaveAttribute("aria-checked", "false");
    await expect(page.locator(".wiki-work-local")).toHaveText("this tab only");
    expect(await stored(page)).toBeNull();
  });

  test("a malformed record reads as D1, and the first edit replaces it", async ({ page }) => {
    await openReader(page);
    const raws = ["{", ...[null, "1", 0, 1.5].map((version) => JSON.stringify({ version, stop: "threads" }))];
    for (const raw of raws) {
      await page.evaluate(([k, v]) => localStorage.setItem(k as string, v as string), [workGroupKey(GROUPS), raw] as const);
      await openReader(page);
      await expect(groupBtn(page), raw).toContainText("Related");
      await expect(groupCard(page, "group:series:alpha"), raw).toHaveCount(1);
      await groupBtn(page).click();
      await page.locator('[data-work-stop="areas"]').click();
      await expect(groupBtn(page), raw).toContainText("Areas");
      await expect(page.locator(".wiki-work-local"), raw).toHaveCount(0);
      expect(JSON.parse((await stored(page))!), raw).toEqual({ version: 1, stop: "areas" });
    }
    // A version-1 record is held, whatever its fields: an invalid field reads as its D1 default.
    const invalid = JSON.stringify({ version: 1, stop: "nope", evidence: { series: "x" } });
    await page.evaluate(([k, v]) => localStorage.setItem(k as string, v as string), [workGroupKey(GROUPS), invalid] as const);
    await openReader(page);
    await expect(groupBtn(page)).toContainText("Related");
    await expect(groupCard(page, "group:series:alpha")).toHaveCount(1);
  });

  test("a later build's record reads as D1 and is never written over: an edit stays in this tab and says so (C4)", async ({ page }) => {
    const later = JSON.stringify({ version: 9, stop: "threads", newThing: 1 });
    await openReader(page);
    await page.evaluate(([k, v]) => localStorage.setItem(k as string, v as string), [workGroupKey(GROUPS), later] as const);
    await openReader(page);
    await expect(groupBtn(page)).toContainText("Related");
    await groupBtn(page).click();
    await page.locator('[data-work-stop="areas"]').click();
    await expect(groupBtn(page)).toContainText("Areas");
    await expect(page.locator(".wiki-work-local")).toHaveText("this tab only");
    expect(await stored(page)).toBe(later);
  });

  test("group folds are their own namespace: closing a group stores group:…, its child keeps thread:…", async ({ page }) => {
    await openReader(page);
    await groupCard(page, "group:series:alpha").locator(".wiki-thread-fold").click();
    await groupCard(page, "group:series:alpha").locator(".wiki-thread-fold").click();
    await body(page, "group:series:alpha").locator(".wiki-thread-card").nth(1).locator(".wiki-thread-fold").click();
    const folds = JSON.parse((await page.evaluate((k) => localStorage.getItem(k), foldsKey(GROUPS)))!) as string[];
    expect(folds).toContain(`thread:${A[1]}`);
    expect(folds.some((k) => k.includes("group:series:alpha"))).toBe(false);
    await groupCard(page, "group:series:alpha").locator(".wiki-thread-fold").click();
    const after = JSON.parse((await page.evaluate((k) => localStorage.getItem(k), foldsKey(GROUPS)))!) as string[];
    expect(after).toContain("closed:group:series:alpha");
  });
});
