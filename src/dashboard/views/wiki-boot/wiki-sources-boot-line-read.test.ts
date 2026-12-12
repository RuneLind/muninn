/**
 * When a boot line landing on the Your work card reads `GET /api/wiki/sources`
 * again (`wiki-start-cards.ts`'s `placeLandedBootLine`, table row 2 of
 * `components/sources-refresh.ts`), driven through the real card on happy-dom
 * with a fake clock. Each test is a fresh page load: a fresh instance of the
 * card module (a query-string import), since the first line a page sees is the
 * case under test. `wiki-sources-refresh-boot.test.ts` pins the rest.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): this
 * file installs happy-dom's globals over Bun's own for the life of the process,
 * so it runs in a `bun test` link of its own in every chain.
 */
import { beforeAll, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";

type Cards = typeof import("../components/wiki-start-cards.ts");
let E: typeof import("../../../wiki/sources/entries.ts");
let S: typeof import("../../../wiki/work-map/schema.ts");

const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const bunSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => bunSetTimeout(r, 0));
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

let fakeNow = Date.now();
let timers: { id: number; at: number; fn: () => void }[] = [];
let nextTimer = 1;
/** Timer firings one advance may run: a timer that re-arms at 0 ms would loop forever on a fake clock. */
const MAX_FIRINGS = 1_000;
/** Firings at one fake instant: a timer re-armed at 0 ms trips this within bun's 5 s test timeout
 *  (each firing settles over 20 real turns), which the total alone would not. */
const MAX_SAME_INSTANT = 50;
async function advance(ms: number): Promise<void> {
  const end = fakeNow + ms;
  for (let fired = 0, still = 0; ; fired++) {
    if (fired > MAX_FIRINGS || still > MAX_SAME_INSTANT) throw new Error(`advance(${ms}): ${fired} timer firings, ${still} at one instant: a timer re-arms without moving the clock`);
    await settle();
    const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    still = due.at > fakeNow ? 0 : still + 1;
    fakeNow = Math.max(fakeNow, due.at);
    timers = timers.filter((t) => t !== due);
    due.fn();
  }
  fakeNow = end;
  await settle();
}

// ── The server ──
const RUN = fakeNow - 3_600_000;
/** The last boot line the server answered, as `GET /api/wiki/sources` reads it. */
let serverLine: { text: string; restart: boolean; readAt: number } | null = null;
/** Held sources reads, each with the body the server built when the request came in. */
let holdSources: (() => void)[] | null = null;
let heldBootLine: ((r: Response) => void) | null = null;
let calls: string[] = [];

function workBody() {
  return {
    map: {
      version: S.WORK_MAP_VERSION,
      wiki: "w",
      runAtMs: RUN,
      model: "m",
      coverage: { sessionsSinceMs: RUN - 8 * 86400000, sessionsAsOfMs: RUN, touchWindowDays: 28, activePages: 1, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 1, warnings: [] },
      summary: "s",
      needsYou: [],
      themes: [],
      efforts: [],
      loose: [],
    },
    organizable: true,
  };
}
function sourcesBody() {
  const now = Date.now();
  const facts = {
    wiki: "w",
    workMap: { organizable: true, mapRunAt: RUN, lastSuccessAt: RUN },
    github: { off: null, lastAnswerAt: null },
    facts: { mtimeMs: null, writer: true },
    sweep: { off: null, runnable: true, live: null, lastSuccessAt: now - 3_600_000 },
    jira: { snapshot: null },
    triage: { off: "x", lastRun: null, nextDueAt: null },
    stale: { off: null, newestAt: null },
    muninn: { start: { known: true, commit: "abc1234", pr: null, at: now - 60_000 }, line: serverLine },
    repoSync: { repo: null, ledger: null },
    index: { collections: [] },
  } as never;
  const entries = E.buildSources(facts, now);
  return { wiki: "w", now, pill: E.sourcesPill(entries), entries };
}

beforeAll(async () => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki?wiki=w" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    const id = nextTimer++;
    timers.push({ id, at: fakeNow + ms, fn });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers = timers.filter((t) => t.id !== id);
  }) as unknown as typeof clearTimeout;
  Date.now = () => fakeNow;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push((init?.method ?? "GET") + " " + url);
    if (url.startsWith("/api/wiki/sources")) {
      const body = sourcesBody();
      if (holdSources) return new Promise<Response>((r) => holdSources!.push(() => r(json(body))));
      return Promise.resolve(json(body));
    }
    if (url.startsWith("/api/wiki/work-map/checks")) return Promise.resolve(json({}, 404));
    if (url.startsWith("/api/wiki/work-map")) return Promise.resolve(json(workBody()));
    if (url.startsWith("/api/wiki/boot-line")) return new Promise<Response>((r) => (heldBootLine = r));
    return Promise.resolve(json({}, 404));
  }) as typeof fetch;
  E = await import("../../../wiki/sources/entries.ts");
  S = await import("../../../wiki/work-map/schema.ts");
});

let loads = 0;
let cards: Cards;
const card = () => document.getElementById("wikiWorkCard")!;
const srcGets = () => calls.filter((c) => c.startsWith("GET /api/wiki/sources")).length;
const muninnRow = () => card().querySelector('[data-src="muninn"]')!.textContent;

/** A fresh page load: a new card module on a new document, mounted, its map read. */
async function load(): Promise<void> {
  // The boot line module is shared across loads: answer a previous load's ask so this one's goes out.
  if (heldBootLine) heldBootLine(json(null, 500));
  heldBootLine = null;
  await settle();
  timers = [];
  calls = [];
  cards = (await import(`../components/wiki-start-cards.ts?load=${++loads}`)) as Cards;
  cards.initStartCards({ withWiki: (u: string) => u + (u.includes("?") ? "&" : "?") + "wiki=w", resolvePageName: () => null, workMapRunAt: () => RUN, pages: () => [] } as never);
  document.body.innerHTML = '<div class="wiki-start"><h1>K</h1><div id="wikiWorkCard"></div><div id="wikiWhatsNew"></div></div>';
  localStorage.clear();
  localStorage.setItem("muninn.wiki.workTab.v1:w", "sync");
  cards.mountStartCards();
  await advance(0);
}

/** A return to the card asks the line again; the reads its landing adds (a remount may read on its own). */
async function landing(body: unknown): Promise<number> {
  await advance(10_000);
  cards.mountStartCards();
  await advance(0);
  expect(heldBootLine).not.toBeNull();
  const before = srcGets();
  heldBootLine!(json(body));
  heldBootLine = null;
  await advance(0);
  return srcGets() - before;
}

const LINE = "up to date with origin";
const peers = (why: string, answered = false) => ({
  row: "r1",
  text: LINE,
  restart: false,
  machine: "laptop",
  peers: [answered ? { machine: "mini", answered: true, text: "2 commits behind origin: restart", restart: true, row: "r2" } : { machine: "mini", answered: false, why }],
});

test("the first boot line a load sees, already in the sources answer in hand, reads nothing more", async () => {
  serverLine = { text: LINE, restart: false, readAt: Date.now() };
  holdSources = null;
  await load();
  expect(srcGets()).toBe(1);
  expect(heldBootLine).not.toBeNull();
  heldBootLine!(json({ row: "r1", text: LINE, restart: false }));
  heldBootLine = null;
  await advance(0);
  expect(srcGets()).toBe(1);
  expect(muninnRow()).toContain(LINE);
  // A later line whose text alone changed is a new line: read again.
  serverLine = { text: "1 commit behind origin", restart: false, readAt: Date.now() };
  expect(await landing({ row: "r1", text: "1 commit behind origin", restart: false })).toBe(1);
  expect(muninnRow()).toContain("1 commit behind origin");
});

test("the first boot line landing while the read is in flight reads nothing more when that answer carries it", async () => {
  serverLine = { text: LINE, restart: false, readAt: Date.now() };
  holdSources = [];
  await load();
  expect(srcGets()).toBe(1);
  heldBootLine!(json({ row: "r1", text: LINE, restart: false }));
  heldBootLine = null;
  await advance(0);
  expect(srcGets()).toBe(1); // the read in flight is kept, not dropped for a second one
  const held = holdSources;
  holdSources = null;
  for (const r of held) r();
  await advance(0);
  expect(srcGets()).toBe(1);
  expect(muninnRow()).toContain(LINE);
});

test("the first boot line landing while the read is in flight reads once more when that answer lacks it", async () => {
  serverLine = null;
  holdSources = [];
  await load();
  expect(srcGets()).toBe(1);
  // The server records the line as it answers it, after it took the sources read.
  serverLine = { text: "3 commits behind origin: restart", restart: true, readAt: Date.now() };
  heldBootLine!(json({ row: "r1", text: "3 commits behind origin: restart", restart: true }));
  heldBootLine = null;
  await advance(0);
  const held = holdSources;
  holdSources = null;
  for (const r of held) r();
  await advance(0);
  expect(srcGets()).toBe(2);
  expect(muninnRow()).toContain("3 commits behind origin: restart");
});

test("a peer's no-answer reason alternating between asks reads nothing; a shown change does", async () => {
  serverLine = { text: LINE, restart: false, readAt: Date.now() };
  holdSources = null;
  await load();
  heldBootLine!(json(peers("timed out")));
  heldBootLine = null;
  await advance(0);
  for (const why of ["unreachable a moment ago", "timed out", "unreachable a moment ago"]) expect(await landing(peers(why))).toBe(0);
  expect(card().querySelector('[data-boot-machine="mini"]')!.getAttribute("title")).toBe("unreachable a moment ago");
  expect(await landing(peers("", true))).toBe(1); // the peer answered: a shown change reads again
});
