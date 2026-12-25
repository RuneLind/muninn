/**
 * The Your work card in happy-dom against the real routes and the test database,
 * for `wiki-inbox-note-boot.test.ts`, `wiki-inbox-picture-boot.test.ts` and
 * `wiki-lost-reply-boot.test.ts`: the pages, the network between card and routes ({@link h}), and what a test clicks and reads.
 * Importing it registers the hooks. It installs happy-dom's globals over Bun's own
 * for the life of the process, so each importer runs in a `bun test` link of its own.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Window } from "happy-dom";
import { Hono } from "hono";
import type { Config } from "../../../config.ts";
import { listWikiAnswerHistory } from "../../../db/wiki-answers.ts";
import { setupTestDb } from "../../../test/setup-db.ts";
import { testTempDir } from "../../../test/temp-dir.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../../wiki/registry-memo.ts";
import { __resetWikiCacheForTest, getWikiIndex } from "../../../wiki/store.ts";
import { WORK_MAP_VERSION } from "../../../wiki/work-map/schema.ts";
import { registerWikiAnswerRoutes } from "../../routes/wiki-answers.ts";
import { realDecisionInboxDeps, registerWikiDecisionInboxRoute } from "../../routes/wiki-decision-inbox.ts";
import { registerWikiPlanStatusRoutes, type PlanStatusDeps } from "../../routes/wiki-plan-status.ts";

setupTestDb();

export const WIKI = "note-wiki";
export const REL = "plans/cards.mdx";
export const PLAN = "plans/open-plan.mdx";
export const q = (id: string, body: string, choices = "A|B") => `<Question id="${id}" choices="${choices}">\n\n${body}\n\n</Question>\n`;
const TABLE = ["| Part | Price | A | B |", "| --- | --- | --- | --- |", "| Spade | $20 | ✓ | ✓ |", "| [[plans/open-plan\\|Wheelbarrow]] | $60 | | ✓ |", "| Small tractor | $400 | | |", "| **Total** | $480 | | |"].join("\n");
const PAGE = [
  "---\ntitle: Cards\n---\n",
  ...["O1", "O2", "O3", "O4", "O5", "O6"].map((id) => q(id, `**Which way for ${id}?**\n\n**Recommendation:** A`)),
  q("P1", `**Which tools?**\n\n${TABLE}\n\n- **A — Few:** cheap\n- **B — More:** faster\n\n**Recommendation: B.** It lasts.`),
  '<Question id="N1" to="Someone Else (X999999)">\n\nFor someone else?\n\n</Question>\n',
].join("\n");
const PLAN_PAGE = "---\ntitle: An open plan\nplan_status: in-flight\nstatus_date: 2026-12-01\n---\n\nBody.\n";

const NEEDS = [
  { title: "Merge tools #4", kind: "decision", why: "", action: "Merge #4.", pages: [REL], effort: "tools" },
  { title: "Paint the shed", kind: "followup", why: "", action: "Paint it.", pages: [REL], effort: "tools" },
];
/** GitHub says the first one is merged. */
export const CHECKS = { at: 1, checked: 1, compared: 0, unchecked: 0, unlinked: 0, skipped: 0, contradictions: [], prs: {}, needs: [{ kind: "decision", title: "Merge tools #4", pr: 4, state: "MERGED", mergedAt: "2026-12-01T10:00:00Z", asksForIt: true, repo: "o/r" }], uncheckedRows: [], unlinkedRows: [] };

/** A package with a visit, its rows links. Only a file that sets `h.tail` has it: others count the cards. */
export const VISIT_CARD = q("V1", `**Which tools for one day?**\n\nSee [[plans/open-plan|the plan]].\n\n| Part | Price | Needs | A | B |\n|---|---|---|---|---|\n| Spade | $20 | | ✓ | ✓ |\n| [[plans/open-plan\\|Wheelbarrow]] | $60 | Spade | | ✓ |\n| **Total** | $80 | | | |\n\n| Step | Who | Today | With it | Row |\n|---|---|---|---|---|\n| Digs | You | By hand | Fast | Spade |\n| Carries | A friend | In a bag | In one go | Wheelbarrow |\n| Rests | You | At noon | — | |\n\n- **A — Few:** cheap\n- **B — More:** faster\n\n**Recommendation: A.** It is enough.`);
/** What a test sets on the way between the card and the app. */
export const h = {
  /** Set at the top of a test file: more cards on the page. */
  tail: "",
  map: {} as Record<string, unknown>,
  /** The GitHub check's reply, held until a test gives it. */
  giveChecks: null as ((r: Response) => void) | null,
  struckMoved: 0,
  /** The listing holds no map. */
  mapGone: false,
  /** The listing's `waitsCounted`: a change makes the card draw itself again. */
  waits: false,
  /** How long a request waits for its answer, where a test cannot wait 30 s. */
  bound: null as number | null,
  /** What a request meets on its way back; the app has answered by then. */
  onReply: null as ((url: string, method: string, res: Response, signal?: AbortSignal | null) => Response | Promise<Response>) | null,
  /** A request that never reaches the app. */
  onSend: null as ((url: string, method: string, signal?: AbortSignal | null) => Response | Promise<Response> | null) | null,
};
export let root = "";
export let app: Hono;
export let cards: typeof import("../components/wiki-start-cards.ts");
export let inbox: typeof import("../components/wiki-work-inbox.ts");
export const calls: string[] = [];
export const RUN = Date.now() - 3_600_000;

export const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
/** Requests the app has not answered yet. */
let inFlight = 0;
/** Nothing is out, and the card has had time to ask for more after the last answer. */
export const settle = async () => {
  for (let i = 0, quiet = 0; quiet < 5; i++) {
    if (i > 2_000) throw new Error(`still out: ${calls.join(", ")}`);
    await Bun.sleep(1);
    quiet = inFlight ? 0 : quiet + 1;
  }
};
export async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 4_000; Date.now() < end; ) {
    if (ok()) return;
    await Bun.sleep(1);
  }
  throw new Error(`never: ${what}\n${card().textContent?.slice(0, 1500)}`);
}

export const card = () => document.getElementById("wikiWorkCard")!;
export const row = (id: string) => card().querySelector<HTMLElement>(`[data-wi-key="${REL}#${id}"]`);
export const note = (id: string) => row(id)!.querySelector<HTMLTextAreaElement>("[data-wi-note]")!;
export const act = (id: string, name: string) => row(id)!.querySelector<HTMLButtonElement>(`[data-wi-act="${name}"]`)!;
export const pick = (id: string, letter: string) => row(id)!.querySelector<HTMLButtonElement>(`[data-wi-choice="${letter}"]`)!;
export const msg = (id: string) => row(id)?.querySelector(".wiki-wi-msg")?.textContent ?? "";
/** The text a row shows because no field and no answer holds it. */
export const unsent = (id: string) => row(id)?.querySelector(".wiki-wi-unsent .wiki-wi-quote")?.textContent ?? null;
export const reads = (route: string) => calls.filter((c) => c.startsWith(`GET ${route}`)).length;
export const INBOX = "/api/wiki/decision-inbox?";
export const STATUS = "/api/wiki/status?";
/** The wait between two reads after a lost reply, short while `run` runs. */
export async function shortWaits(run: () => Promise<void>): Promise<void> {
  const real = globalThis.setTimeout;
  const realBound = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => realBound.call(AbortSignal, ms === 30_000 ? (h.bound ?? ms) : ms);
  globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 5_000 ? 1 : ms)) as never;
  try {
    await run();
  } finally {
    globalThis.setTimeout = real;
    AbortSignal.timeout = realBound;
    h.bound = null;
  }
}
/** The write is saved and its reply lost; the next `down` reads of `route` fail. */
export function lose(route: string, down: () => boolean): void {
  h.onReply = (_url, method, res) => (method === "POST" ? new Response("", { status: 502 }) : res);
  h.onSend = (url, method) => (method === "GET" && url.startsWith(route) && down() ? new Response("", { status: 502 }) : null);
}
export const posts = (route: string) => calls.filter((c) => c.startsWith(`POST ${route}`)).length;

export async function open(id: string): Promise<void> {
  if (!row(id)!.querySelector(".wiki-wi-detail")) row(id)!.querySelector<HTMLElement>(".wiki-wi-row")!.click();
  await until(`${id} opens`, () => !!row(id)?.querySelector("[data-wi-note]"));
}
export function type(id: string, text: string): void {
  const t = note(id);
  t.focus();
  t.value = text;
  t.dispatchEvent(new Event("input", { bubbles: true }));
}
/** A request that never answers: it ends only with the bound the card gave it. */
export const never = (signal?: AbortSignal | null) => new Promise<Response>((_, no) => signal?.addEventListener("abort", () => no(new DOMException("timed out", "TimeoutError"))));
/** An answer sent past the card: another tab, the page, or a save that lands late. */
export const answerElsewhere = (questionId: string, choice: string | null, body: string, relPath = REL) =>
  app.request("/api/wiki/answers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wiki: WIKI, relPath, questionId, choice, body }) });
/** The live answers the route stored for a card. */
export const stored = async (id: string) => (await listWikiAnswerHistory(WIKI)).filter((v) => v.questionId === id).map((v) => [v.choice, v.body]);

/** The card's own refresh, as the five-minute tick ends in: it draws itself again. */
export const redraw = () => {
  h.waits = !h.waits;
  cards.refreshWorkCardFromListing();
};
export const heading = () => card().querySelector<HTMLElement>(".wiki-wn-title")!;
const lane = () => card().querySelector<HTMLDetailsElement>('[data-wi-lane="close"]');
/** A press on the «close?» lane's heading: the click, then the browser's own toggle. happy-dom's `click()` does them the other way round. */
export const fold = () => {
  const d = lane()!;
  d.querySelector("summary")!.dispatchEvent(new Event("click", { bubbles: true }));
  d.open = !d.open;
};
let realVisibility: typeof HTMLElement.prototype.checkVisibility | null = null;
/** O1 is answered and moves to the «close?» lane, which the reader has shut: its row cannot take focus, and the heading has it. {@link unpark} after it. */
export async function park(): Promise<void> {
  // happy-dom calls an element in a shut fold visible; a browser does not.
  realVisibility = HTMLElement.prototype.checkVisibility;
  HTMLElement.prototype.checkVisibility = function (this: HTMLElement) {
    const fold = this.closest("details:not([open])");
    return !fold || this === fold.querySelector(":scope > summary");
  };
  // Another answered card, so the lane is there to shut.
  await answerElsewhere("O3", "A", "");
  inbox.reloadInbox();
  await until("the lane is there", () => !!lane());
  if (lane()!.open) fold();
  await open("O1");
  act("O1", "take").click();
  await until("O1 has moved", () => row("O1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
  await settle();
  expect(document.activeElement === heading()).toBe(true);
}
export function unpark(): void {
  if (!realVisibility) return;
  HTMLElement.prototype.checkVisibility = realVisibility;
  realVisibility = null;
  // The lane's state outlives a test, by design.
  if (lane()?.open === false) fold();
}

beforeAll(async () => {
  root = path.resolve(await testTempDir(path.join(tmpdir(), "muninn-inbox-note-")));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await Bun.write(path.join(root, REL), PAGE + h.tail);
  await Bun.write(path.join(root, PLAN), PLAN_PAGE);
  execFileSync("git", ["-C", root, "init", "-q", "-b", "main"]);
  __setWikiRegistryForTest([{ name: WIKI, root, source: "extra" }]);
  __resetWikiCacheForTest();
  const config = { dashboardPort: 3010, profile: "default", workMapWikis: [WIKI], wikiAnswers: { wikis: new Set([WIKI]), owner: "Test Owner (T000001)", groups: new Map() } } as unknown as Config;
  app = new Hono();
  registerWikiAnswerRoutes(app, config);
  // Seven `git log` a read, half of each test's time, only to say that this repo has no commit: answered here.
  registerWikiDecisionInboxRoute(app, config, () => ({ ...realDecisionInboxDeps(config), git: async () => ({ ok: false, stdout: "", stderr: "your current branch 'main' does not have any commits yet", exitCode: 128 }) }), { readonlyRefusal: () => null, egressRefusal: () => null });
  const readText = async (abs: string) => {
    try {
      return await Bun.file(abs).text();
    } catch {
      return null;
    }
  };
  registerWikiPlanStatusRoutes(app, config, () => ({
    now: Date.now,
    registry: () => [{ name: WIKI, root, source: "extra" }],
    index: (r: string) => getWikiIndex({ root: r, refresh: true }),
    sweepResult: async () => null,
    sweepState: async () => null,
    prodClaimWikis: () => [],
    lineBehindWikis: () => [],
    readFile: readText,
    isReadonlyRoot: () => false,
    committer: { warning: async () => null, blocker: async () => null, gitBlock: async () => null, commit: async () => ({ committed: true }) },
    lockWaitMs: 50,
  }) as unknown as PlanStatusDeps);

  // Only the DOM half comes from happy-dom: the routes and the database run on Bun's own fetch types and timers.
  const win = new Window({ url: `http://localhost:3011/wiki?wiki=${WIKI}` });
  const g = globalThis as unknown as Record<string, unknown>;
  for (const k of ["document", "location", "localStorage", "HTMLElement", "HTMLTextAreaElement", "HTMLInputElement", "HTMLDetailsElement", "Element", "Node", "Event", "getSelection"]) {
    const v = (win as unknown as Record<string, unknown>)[k];
    g[k] = k === "getSelection" ? (v as () => unknown).bind(win) : v;
  }
  g.CSS = { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") };
  h.map = {
    version: WORK_MAP_VERSION,
    wiki: WIKI,
    runAtMs: RUN,
    model: "m",
    coverage: { sessionsSinceMs: RUN - 8 * 86_400_000, sessionsAsOfMs: RUN, touchWindowDays: 28, activePages: 1, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 1, warnings: [] },
    summary: "s",
    needsYou: NEEDS,
    themes: [],
    efforts: [{ id: "tools", name: "Tools", aliases: [], oneLine: "", state: "active", pages: [{ id: REL, role: "plan" }], why: "", confidence: 1, next: "", related: [], daily: [] }],
    loose: [],
  };
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    const early = h.onSend?.(url, method, init?.signal);
    if (early) return early;
    if (url.startsWith("/api/wiki/work-map/checks")) return new Promise<Response>((r) => (h.giveChecks = r));
    if (url.startsWith("/api/wiki/work-map?")) return json({ map: h.map, organizable: true });
    inFlight++;
    try {
      const res = await app.request(url, init);
      return h.onReply ? await h.onReply(url, method, res, init?.signal) : res;
    } finally {
      inFlight--;
    }
  }) as unknown as typeof fetch;
  cards = await import("../components/wiki-start-cards.ts");
  cards.initStartCards({ withWiki: (u: string) => u + (u.includes("?") ? "&" : "?") + `wiki=${WIKI}`, resolvePageName: () => null, workMapRunAt: () => (h.mapGone ? null : RUN), pages: () => [], waitsCounted: () => h.waits, onStruckMoved: () => void h.struckMoved++ });
  inbox = await import("../components/wiki-work-inbox.ts");
  document.body.innerHTML = '<div class="wiki-start"><div id="wikiWorkCard"></div><div id="wikiWhatsNew"></div></div>';
  document.body.addEventListener("click", (e) => void cards.handleWorkCardClick(e.target as Element));
});

beforeEach(async () => {
  h.onReply = h.onSend = null;
  cards.mountStartCards();
  card().querySelector<HTMLElement>("#wikiWorkTab-overview")?.click();
  // The database is empty again: every card is back in its first lane. Another wiki's inbox between drops the last test's notes.
  inbox.loadInbox("/api/wiki/decision-inbox?wiki=another");
  inbox.loadInbox(`/api/wiki/decision-inbox?wiki=${WIKI}`);
  await until("the inbox loads and no card is answered", () => !!row("O1") && !!row("P1") && !card().querySelector('[data-wi-lane="close"] [data-wi-key]'));
  await settle();
  calls.length = 0;
});
afterEach(() => settle());
afterAll(() => {
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
});
