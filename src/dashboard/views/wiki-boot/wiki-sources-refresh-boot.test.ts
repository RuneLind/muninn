/**
 * When the Your work card reads `GET /api/wiki/sources` again
 * (`components/sources-refresh.ts`'s table, wired in `wiki-start-cards.ts`),
 * driven through the real card on happy-dom with a fake clock: a run started
 * elsewhere, a tab trip during a run, a failed read, a read that never answers, the card leaving the
 * document, an adopted map, the boot line landing late, Run now's button and
 * message, Re-organize's run and outcome on Sync. The table's rows are
 * unit-tested beside it; this pins the wiring.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): this
 * file installs happy-dom's globals over Bun's own for the life of the process,
 * so it runs in a `bun test` link of its own in every chain.
 */
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";

type Cards = typeof import("../components/wiki-start-cards.ts");
let cards: Cards;
let E: typeof import("../../../wiki/sources/entries.ts");
let S: typeof import("../../../wiki/work-map/schema.ts");

const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const bunSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => bunSetTimeout(r, 0));
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

// ── A fake clock for the card's timers and Date.now ──
let fakeNow = Date.now();
let timers: { id: number; at: number; fn: () => void }[] = [];
let nextTimer = 1;
async function advance(ms: number): Promise<void> {
  const end = fakeNow + ms;
  for (;;) {
    await settle();
    const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    fakeNow = Math.max(fakeNow, due.at);
    timers = timers.filter((t) => t !== due);
    due.fn();
  }
  fakeNow = end;
  await settle();
}

// ── The server ──
let RUN = fakeNow - 3_600_000;
let sweepRunning = false;
let failNextSources = 0;
let holdSources: ((r: Response) => void)[] | null = null;
/** The abort signal of each held read, in order (null: sent without one). */
const heldSignals: (AbortSignal | null)[] = [];
let workRefreshAnswer: { status: number; body: unknown } = { status: 403, body: { error: "not organizable here", organizable: false } };
let serverLine: { text: string; restart: boolean; readAt: number } | null = null;
let heldBootLine: ((r: Response) => void) | null = null;
const calls: string[] = [];

function workBody(runAt: number) {
  return {
    map: {
      version: S.WORK_MAP_VERSION,
      wiki: "w",
      runAtMs: runAt,
      model: "m",
      coverage: { sessionsSinceMs: runAt - 8 * 86400000, sessionsAsOfMs: runAt, touchWindowDays: 28, activePages: 1, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 1, warnings: [] },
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
    sweep: { off: null, runnable: true, live: sweepRunning ? "here" : null, lastSuccessAt: now - 3_600_000 },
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
      if (failNextSources > 0) {
        failNextSources--;
        return Promise.resolve(json({ error: "down" }, 500));
      }
      if (holdSources) {
        const signal = init?.signal ?? null;
        heldSignals.push(signal);
        return new Promise<Response>((r, reject) => {
          holdSources!.push(r);
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }
      return Promise.resolve(json(sourcesBody()));
    }
    if (url.startsWith("/api/wiki/work-map/checks")) return Promise.resolve(json({}, 404));
    if (url.startsWith("/api/wiki/work-map/refresh")) return Promise.resolve(json(workRefreshAnswer.body, workRefreshAnswer.status));
    if (url.startsWith("/api/wiki/work-map")) return Promise.resolve(json(workBody(RUN)));
    if (url.startsWith("/api/wiki/status-sweep/run")) {
      sweepRunning = true;
      return Promise.resolve(json({ joined: false, startedAt: Date.now() }, 202));
    }
    if (url.startsWith("/api/wiki/boot-line")) return new Promise<Response>((r) => (heldBootLine = r));
    return Promise.resolve(json({}, 404));
  }) as typeof fetch;
  E = await import("../../../wiki/sources/entries.ts");
  S = await import("../../../wiki/work-map/schema.ts");
  cards = await import("../components/wiki-start-cards.ts");
  cards.initStartCards({ withWiki: (u: string) => u + (u.includes("?") ? "&" : "?") + "wiki=w", resolvePageName: () => null, workMapRunAt: () => RUN, pages: () => [] } as never);
  document.body.innerHTML = '<div class="wiki-start"><h1>K</h1><div id="wikiWorkCard"></div><div id="wikiWhatsNew"></div></div>';
  document.body.addEventListener("click", (e) => cards.handleWorkCardClick(e.target as Element));
  localStorage.clear();
  cardEl = card();
  cards.mountStartCards();
  await advance(0);
});

let cardEl: HTMLElement;
const card = () => document.getElementById("wikiWorkCard")!;
const srcGets = () => calls.filter((c) => c.startsWith("GET /api/wiki/sources")).length;
const posts = () => calls.filter((c) => c.startsWith("POST /api/wiki/status-sweep/run")).length;
const sweepBtn = () => card().querySelector<HTMLButtonElement>("#wikiSourcesRun-status-sweep");
const click = (sel: string) => (card().querySelector(sel) as HTMLElement).click();

// Each test starts on an open Sync tab with a settled answer and no run, so a failure stays its own.
let started = false;
beforeEach(async () => {
  if (!started) return void (started = true);
  sweepRunning = false;
  failNextSources = 0;
  holdSources = null;
  const start = document.querySelector<HTMLElement>(".wiki-start")!;
  start.style.display = "";
  if (!document.getElementById("wikiWorkCard")) {
    start.insertBefore(cardEl, document.getElementById("wikiWhatsNew"));
    cards.mountStartCards();
  }
  if (!card().querySelector('[data-wm-panel="sync"]')) click("#wikiWorkTab-sync");
  await advance(0);
  click("#wikiSourcesReload");
  await advance(60_000);
});

test("the boot line landing after the sources answer re-reads them: the Running muninn row shows it", async () => {
  expect(srcGets()).toBe(1);
  expect(heldBootLine).not.toBeNull();
  click("#wikiWorkTab-sync");
  await advance(0);
  expect(card().querySelector('[data-src="muninn"]')!.textContent).toContain("how far behind origin is read when the card shows its boot line");
  // The server records the line as it answers it, after the sources were read.
  serverLine = { text: "3 commits behind origin: restart", restart: true, readAt: Date.now() };
  heldBootLine!(json({ row: "r1", text: "3 commits behind origin: restart", restart: true }));
  await advance(0);
  expect(card().querySelector('[data-src="muninn"]')!.textContent).toContain("3 commits behind origin: restart");
  expect(card().querySelector('[data-src="muninn"]')!.className).toContain("amber");
});

test("a run started elsewhere turns the open Sync row good without a reload", async () => {
  sweepRunning = true; // the nightly loop, /models or another tab started it
  click("#wikiSourcesReload");
  await advance(0);
  expect(sweepBtn()!.textContent).toBe("Running…");
  sweepRunning = false;
  await advance(4_000);
  expect(sweepBtn()!.textContent).toBe("Run now");
  expect(sweepBtn()!.disabled).toBe(false);
});

/** Run now on this card: a run this page started (the case the card polled for before). */
async function startOwnRun(): Promise<void> {
  sweepBtn()!.click();
  await advance(0);
  expect(sweepBtn()!.textContent).toBe("Running…");
}

test("Sync → Overview → Sync during a run keeps reading, and the row turns good", async () => {
  await startOwnRun();
  click("#wikiWorkTab-overview");
  const before = srcGets();
  await advance(4_000);
  expect(srcGets()).toBe(before + 1); // the pill shows on Overview: it keeps reading
  click("#wikiWorkTab-sync");
  await advance(4_000);
  expect(srcGets()).toBe(before + 2);
  sweepRunning = false;
  await advance(4_000);
  expect(sweepBtn()!.textContent).toBe("Run now");
});

test("a failed read during a run backs off and reads again", async () => {
  await startOwnRun();
  failNextSources = 1;
  const before = srcGets();
  await advance(4_000);
  expect(srcGets()).toBe(before + 1); // failed
  await advance(14_000);
  expect(srcGets()).toBe(before + 1); // backing off: 15 s after a failure
  sweepRunning = false;
  await advance(1_000);
  expect(srcGets()).toBe(before + 2);
  expect(sweepBtn()!.textContent).toBe("Run now");
});

test("no read while the card is hidden, and one when it comes back", async () => {
  await startOwnRun();
  card().parentElement!.style.display = "none"; // the reader opened an article
  const before = srcGets();
  await advance(120_000);
  expect(srcGets()).toBe(before);
  card().parentElement!.style.display = "";
  cards.mountStartCards();
  await advance(0);
  expect(srcGets()).toBe(before + 1);
});

test("no read after the card leaves the document", async () => {
  await startOwnRun();
  const wc = card();
  const parent = wc.parentElement!;
  wc.remove();
  const before = srcGets();
  await advance(120_000);
  expect(srcGets()).toBe(before);
  parent.insertBefore(wc, document.getElementById("wikiWhatsNew"));
  cards.mountStartCards();
  await advance(0);
  expect(srcGets()).toBe(before + 1);
});

test("no read while the browser tab is hidden, and one when it is visible again", async () => {
  await startOwnRun();
  let state: DocumentVisibilityState = "hidden";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
  const before = srcGets();
  await advance(120_000);
  expect(srcGets()).toBe(before);
  state = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await advance(0);
  expect(srcGets()).toBe(before + 1);
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

test("an adopted new map re-reads the pill", async () => {
  const before = srcGets();
  RUN = Date.now();
  cards.refreshWorkCardFromListing();
  await advance(0);
  expect(srcGets()).toBeGreaterThan(before);
  expect(card().querySelector('[data-src="work-map"] .wiki-src-when')!.textContent).toContain("just now");
});

test("a remount (h) and opening Sync read again once the answer is 15 s old, not sooner", async () => {
  click("#wikiSourcesReload");
  await advance(0);
  const before = srcGets();
  await advance(10_000);
  cards.mountStartCards();
  await advance(0);
  expect(srcGets()).toBe(before); // 10 s old: no read
  await advance(10_000);
  cards.mountStartCards();
  await advance(0);
  expect(srcGets()).toBe(before + 1); // 20 s old: read
  click("#wikiWorkTab-overview");
  await advance(20_000);
  click("#wikiWorkTab-sync");
  await advance(0);
  expect(srcGets()).toBe(before + 2);
});

test("an open idle card reads again every 5 min, so the pill ages", async () => {
  const before = srcGets();
  await advance(5 * 60_000);
  expect(srcGets()).toBe(before + 1);
});

test("three fast Run now clicks post once; the button stays disabled until the read after the answer", async () => {
  sweepRunning = false;
  holdSources = [];
  const before = posts();
  sweepBtn()!.click();
  sweepBtn()!.click();
  await advance(0);
  sweepBtn()!.click();
  await advance(0);
  expect(posts()).toBe(before + 1);
  // The POST answered; the follow-up read is held: the old body says not running, yet the button waits.
  expect(holdSources.length).toBeGreaterThan(0);
  expect(sweepBtn()!.disabled).toBe(true);
  expect(card().querySelector('[data-src="status-sweep"] .wiki-src-msg')!.textContent).toContain("Started.");
  const held = holdSources;
  holdSources = null;
  for (const r of held) r(json(sourcesBody()));
  await advance(0);
  expect(sweepBtn()!.textContent).toBe("Running…");
  expect(sweepBtn()!.disabled).toBe(true);
});

test("the «Started…» message goes when the run ends", async () => {
  sweepBtn()!.click();
  await advance(0);
  expect(sweepBtn()!.textContent).toBe("Running…");
  expect(card().querySelector('[data-src="status-sweep"] .wiki-src-msg')!.textContent).toContain("Started.");
  sweepRunning = false;
  await advance(4_000);
  expect(sweepBtn()!.textContent).toBe("Run now");
  expect(card().querySelector('[data-src="status-sweep"] .wiki-src-msg')?.textContent ?? null).toBeNull();
});

test("Re-organize on the Sync tab shows its run and its outcome there", async () => {
  const btn = () => card().querySelector<HTMLButtonElement>("#wikiSourcesRun-work-map")!;
  const msg = () => card().querySelector('[data-wm-panel="sync"] [data-src="work-map"] .wiki-src-msg')?.textContent ?? null;
  // Refused: the route's words under the Work map row, and the button back.
  workRefreshAnswer = { status: 403, body: { error: "not organizable here", organizable: false } };
  btn().click();
  await advance(0);
  expect(msg()).toBe("Can’t re-organize here: not organizable here.");
  expect(btn().disabled).toBe(false);
  // Started: the button is held as running until the new map lands, then the message goes.
  workRefreshAnswer = { status: 202, body: { joined: false, startedAt: Date.now() } };
  btn().click();
  await advance(0);
  expect(btn().disabled).toBe(true);
  expect(btn().textContent).toBe("Running…");
  expect(msg()).toContain("Organizing…");
  RUN = Date.now();
  await advance(5_000);
  expect(btn().disabled).toBe(false);
  expect(btn().textContent).toBe("Re-organize");
  expect(msg()).toBeNull();
});

test("a read that never answers is aborted at 30 s as a failed one, and the card reads again 15 s later", async () => {
  holdSources = [];
  click("#wikiSourcesReload");
  await advance(0);
  const before = srcGets();
  await advance(29_999);
  expect(srcGets()).toBe(before); // still waiting: a slow read is not a dead one
  await advance(1);
  await advance(14_999);
  expect(srcGets()).toBe(before); // aborted at 30 s and counted failed: row 6's 15 s, not the 5 min idle read
  await advance(1);
  expect(srcGets()).toBe(before + 1);
  expect(heldSignals.at(-2)?.aborted).toBe(true);
  expect(heldSignals.at(-1)?.aborted).toBe(false);
  click("#wikiSourcesReload"); // a forced read replaces the one in flight, and aborts it
  await advance(0);
  expect(heldSignals.at(-2)?.aborted).toBe(true);
  holdSources = null;
});
