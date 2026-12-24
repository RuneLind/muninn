/**
 * The Your work card's writes, from a click in the real card to the real routes
 * and the test database: the note goes with a taken recommendation, a reply that
 * is lost after the save reads as unknown and is settled by the next read, and a
 * repaint keeps the caret in a note. Pages and cards are made up.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): this
 * file installs happy-dom's globals over Bun's own for the life of the process,
 * so it runs in a `bun test` link of its own.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Window } from "happy-dom";
import { Hono } from "hono";
import type { Config } from "../../../config.ts";
import { getDb } from "../../../db/client.ts";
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

const WIKI = "note-wiki";
const REL = "plans/cards.mdx";
const PLAN = "plans/open-plan.mdx";
const q = (id: string, body: string, choices = "A|B") => `<Question id="${id}" choices="${choices}">\n\n${body}\n\n</Question>\n`;
const TABLE = ["| Part | Price | A | B |", "| --- | --- | --- | --- |", "| Spade | $20 | ✓ | ✓ |", "| [[plans/open-plan\\|Wheelbarrow]] | $60 | | ✓ |", "| Small tractor | $400 | | |", "| **Total** | $480 | | |"].join("\n");
const PAGE = [
  "---\ntitle: Cards\n---\n",
  ...["O1", "O2", "O3", "O4", "O5", "O6"].map((id) => q(id, `**Which way for ${id}?**\n\n**Recommendation:** A`)),
  q("P1", `**Which tools?**\n\n${TABLE}\n\n- **A — Few:** cheap\n- **B — More:** faster\n\n**Recommendation: B.** It lasts.`),
].join("\n");
const PLAN_PAGE = "---\ntitle: An open plan\nplan_status: in-flight\nstatus_date: 2026-12-01\n---\n\nBody.\n";

const NEEDS = [
  { title: "Merge tools #4", kind: "decision", why: "", action: "Merge #4.", pages: [REL], effort: "tools" },
  { title: "Paint the shed", kind: "followup", why: "", action: "Paint it.", pages: [REL], effort: "tools" },
];
/** GitHub says the first one is merged. */
const CHECKS = { at: 1, checked: 1, compared: 0, unchecked: 0, unlinked: 0, skipped: 0, contradictions: [], prs: {}, needs: [{ kind: "decision", title: "Merge tools #4", pr: 4, state: "MERGED", mergedAt: "2026-12-01T10:00:00Z", asksForIt: true, repo: "o/r" }], uncheckedRows: [], unlinkedRows: [] };

let map: Record<string, unknown> = {};
/** The GitHub check's reply, held until a test gives it. */
let giveChecks: ((r: Response) => void) | null = null;
let struckMoved = 0;
/** The listing holds no map. */
let mapGone = false;
let root = "";
let app: Hono;
let cards: typeof import("../components/wiki-start-cards.ts");
let inbox: typeof import("../components/wiki-work-inbox.ts");
/** The listing's `waitsCounted`: a change makes the card draw itself again. */
let waits = false;
/** What a request meets on its way back; the app has answered by then. */
let onReply: ((url: string, method: string, res: Response) => Response | Promise<Response>) | null = null;
/** A request that never reaches the app. */
let onSend: ((url: string, method: string) => Response | null) | null = null;
const calls: string[] = [];
const RUN = Date.now() - 3_600_000;

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
/** Requests the app has not answered yet. */
let inFlight = 0;
/** Nothing is out, and the card has had time to ask for more after the last answer. */
const settle = async () => {
  for (let i = 0, quiet = 0; quiet < 5; i++) {
    if (i > 2_000) throw new Error(`still out: ${calls.join(", ")}`);
    await Bun.sleep(1);
    quiet = inFlight ? 0 : quiet + 1;
  }
};
async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 4_000; Date.now() < end; ) {
    if (ok()) return;
    await Bun.sleep(1);
  }
  throw new Error(`never: ${what}\n${card().textContent?.slice(0, 1500)}`);
}

const card = () => document.getElementById("wikiWorkCard")!;
const row = (id: string) => card().querySelector<HTMLElement>(`[data-wi-key="${REL}#${id}"]`);
const note = (id: string) => row(id)!.querySelector<HTMLTextAreaElement>("[data-wi-note]")!;
const act = (id: string, name: string) => row(id)!.querySelector<HTMLButtonElement>(`[data-wi-act="${name}"]`)!;
const pick = (id: string, letter: string) => row(id)!.querySelector<HTMLButtonElement>(`[data-wi-choice="${letter}"]`)!;
const msg = (id: string) => row(id)?.querySelector(".wiki-wi-msg")?.textContent ?? "";
/** The text a row shows because no field and no answer holds it. */
const unsent = (id: string) => row(id)?.querySelector(".wiki-wi-unsent .wiki-wi-quote")?.textContent ?? null;
const reads = (route: string) => calls.filter((c) => c.startsWith(`GET ${route}`)).length;
const INBOX = "/api/wiki/decision-inbox?";
const STATUS = "/api/wiki/status?";
/** The wait between two reads after a lost reply, short while `run` runs. */
async function shortWaits(run: () => Promise<void>): Promise<void> {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 5_000 ? 20 : ms)) as never;
  try {
    await run();
  } finally {
    globalThis.setTimeout = real;
  }
}
/** The write is saved and its reply lost; the next `down` reads of `route` fail. */
function lose(route: string, down: () => boolean): void {
  onReply = (_url, method, res) => (method === "POST" ? new Response("", { status: 502 }) : res);
  onSend = (url, method) => (method === "GET" && url.startsWith(route) && down() ? new Response("", { status: 502 }) : null);
}
const posts = (route: string) => calls.filter((c) => c.startsWith(`POST ${route}`)).length;

async function open(id: string): Promise<void> {
  if (!row(id)!.querySelector(".wiki-wi-detail")) row(id)!.querySelector<HTMLElement>(".wiki-wi-row")!.click();
  await until(`${id} opens`, () => !!row(id)?.querySelector("[data-wi-note]"));
}
function type(id: string, text: string): void {
  const t = note(id);
  t.focus();
  t.value = text;
  t.dispatchEvent(new Event("input", { bubbles: true }));
}
/** The live answers the route stored for a card. */
const stored = async (id: string) => (await listWikiAnswerHistory(WIKI)).filter((v) => v.questionId === id).map((v) => [v.choice, v.body]);

beforeAll(async () => {
  root = path.resolve(await testTempDir(path.join(tmpdir(), "muninn-inbox-note-")));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await Bun.write(path.join(root, REL), PAGE);
  await Bun.write(path.join(root, PLAN), PLAN_PAGE);
  execFileSync("git", ["-C", root, "init", "-q", "-b", "main"]);
  __setWikiRegistryForTest([{ name: WIKI, root, source: "extra" }]);
  __resetWikiCacheForTest();
  const config = { dashboardPort: 3010, profile: "default", workMapWikis: [WIKI], wikiAnswers: { wikis: new Set([WIKI]), owner: "Test Owner (T000001)", groups: new Map() } } as unknown as Config;
  app = new Hono();
  registerWikiAnswerRoutes(app, config);
  // Seven `git log` a read, half of each test's time, only to say that this repo has no commit: answered here.
  registerWikiDecisionInboxRoute(app, config, () => ({ ...realDecisionInboxDeps(config), git: async () => ({ ok: false, stdout: "", stderr: "your current branch 'main' does not have any commits yet", exitCode: 128 }) }));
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
  map = {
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
    const early = onSend?.(url, method);
    if (early) return early;
    if (url.startsWith("/api/wiki/work-map/checks")) return new Promise<Response>((r) => (giveChecks = r));
    if (url.startsWith("/api/wiki/work-map?")) return json({ map, organizable: true });
    inFlight++;
    try {
      const res = await app.request(url, init);
      return onReply ? await onReply(url, method, res) : res;
    } finally {
      inFlight--;
    }
  }) as unknown as typeof fetch;
  cards = await import("../components/wiki-start-cards.ts");
  cards.initStartCards({ withWiki: (u: string) => u + (u.includes("?") ? "&" : "?") + `wiki=${WIKI}`, resolvePageName: () => null, workMapRunAt: () => (mapGone ? null : RUN), pages: () => [], waitsCounted: () => waits, onStruckMoved: () => void struckMoved++ });
  inbox = await import("../components/wiki-work-inbox.ts");
  document.body.innerHTML = '<div class="wiki-start"><div id="wikiWorkCard"></div><div id="wikiWhatsNew"></div></div>';
  document.body.addEventListener("click", (e) => void cards.handleWorkCardClick(e.target as Element));
});

beforeEach(async () => {
  onReply = onSend = null;
  cards.mountStartCards();
  card().querySelector<HTMLElement>("#wikiWorkTab-overview")?.click();
  await until("the inbox loads", () => !!row("O1") && !!row("P1"));
  // The database is empty again: every card is back in its first lane. Another wiki's inbox between drops the last test's notes.
  inbox.loadInbox("/api/wiki/decision-inbox?wiki=another");
  inbox.loadInbox(`/api/wiki/decision-inbox?wiki=${WIKI}`);
  await until("no card is answered", () => !card().querySelector('[data-wi-lane="close"] [data-wi-key]'));
  await settle();
  calls.length = 0;
});
afterEach(() => settle());
afterAll(() => {
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
});

describe("the note goes with the recommendation", () => {
  test("a note is typed, «Take A (the recommendation)» is pressed: the stored answer holds the note", async () => {
    await open("O1");
    type("O1", "Only until the summer.");
    expect(act("O1", "take").textContent).toBe("Take A (the recommendation)");
    act("O1", "take").click();
    await until("O1 is answered", () => row("O1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("O1")).toEqual([["A", "Only until the summer."]]);
  });

  test("a package card: Take sends the letter with the note and leaves the own-mix line out", async () => {
    await open("P1");
    type("P1", "My own mix: Spade · Small tractor\nThe tractor can wait.");
    act("P1", "take").click();
    await until("P1 is answered", () => row("P1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("P1")).toEqual([["B", "The tractor can wait."]]);
  });

  test("a package card: a typed mix unpicks the letter and is saved as text; a picked letter drops the mix", async () => {
    await open("P1");
    pick("P1", "A").click();
    expect(pick("P1", "A").getAttribute("aria-pressed")).toBe("true");
    // Wheelbarrow is a wikilink's label in the table: the row's name is what the page prints.
    type("P1", "My own mix: Wheelbarrow\n");
    expect(pick("P1", "A").getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement === note("P1")).toBe(true);
    pick("P1", "A").click();
    expect(note("P1").value).toBe("");
    type("P1", "My own mix: Wheelbarrow\n");
    act("P1", "answer").click();
    await until("P1 is answered", () => row("P1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("P1")).toEqual([[null, "My own mix: Wheelbarrow"]]);
  });

  test("a card with no such table keeps a text that starts like a mix", async () => {
    await open("O2");
    type("O2", "My own mix: Spade");
    act("O2", "take").click();
    await until("O2 is answered", () => row("O2")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("O2")).toEqual([["A", "My own mix: Spade"]]);
  });

  test("a second click on a row that is sending does nothing", async () => {
    await open("O2");
    type("O2", "Once.");
    const take = act("O2", "take");
    take.click();
    take.click();
    act("O2", "take").click();
    await until("O2 is answered", () => row("O2")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(posts("/api/wiki/answers")).toBe(1);
  });
});

describe("a reply that is lost", () => {
  const LOST: [string, () => Response][] = [
    ["a 502 page from the proxy", () => new Response("<html>Bad gateway</html>", { status: 502 })],
    ["a 200 that is not JSON", () => new Response("<html>Sign in</html>", { status: 200 })],
    ["a dropped connection", () => { throw new TypeError("Failed to fetch"); }],
  ];
  for (const [what, reply] of LOST) {
    test(`${what} after the save: unknown, and the next read shows the answer`, async () => {
      let hold!: () => void;
      const held = new Promise<void>((r) => (hold = r));
      onReply = async (url, method, res) => {
        if (method === "POST") return reply();
        if (url.startsWith("/api/wiki/decision-inbox")) await held;
        return res;
      };
      await open("O3");
      type("O3", "Kept.");
      act("O3", "take").click();
      await until("O3 says something", () => msg("O3") !== "");
      expect(msg("O3")).toContain("may or may not have been saved");
      expect(msg("O3")).not.toContain("Couldn’t save");
      expect(note("O3").value).toBe("Kept.");
      hold();
      await until("the next read settles O3", () => msg("O3") === "Your answer to O3 was saved.");
      expect(await stored("O3")).toEqual([["A", "Kept."]]);
    });
  }

  test("nothing was saved: the next read says so and keeps the note", async () => {
    onSend = (_url, method) => (method === "POST" ? new Response("", { status: 503 }) : null);
    await open("O4");
    type("O4", "Still mine.");
    act("O4", "take").click();
    await until("O4 is settled", () => msg("O4").startsWith("The inbox shows no answer from you on O4"));
    expect(note("O4").value).toBe("Still mine.");
    expect(await stored("O4")).toEqual([]);
  });

  test("muninn restarts during the save: the read is tried again until it answers", () =>
    shortWaits(async () => {
      let down = 3;
      lose(INBOX, () => down-- > 0);
      await open("O4");
      act("O4", "take").click();
      await until("O4 is settled", () => msg("O4") === "Your answer to O4 was saved.");
      expect(down).toBe(-1);
    }));

  test("a note that was saved as sent is dropped, so the card offers an empty field when the answer is gone", async () => {
    lose(INBOX, () => false);
    for (const [id, typed, sent] of [["O3", "Kept.", "Kept."], ["P1", "My own mix: Spade\nAnd a rake.", "And a rake."]] as const) {
      await open(id);
      type(id, typed);
      act(id, "take").click();
      await until(`${id} is settled`, () => msg(id) === `Your answer to ${id} was saved.`);
      expect((await stored(id)).map((v) => v[1])).toEqual([sent]);
      expect(unsent(id)).toBeNull();
    }
    await getDb()`DELETE FROM wiki_answers`;
    inbox.reloadInbox();
    await until("the fields are back", () => !!row("O3")?.closest('[data-wi-lane="default"]') && !!row("P1")?.closest('[data-wi-lane="default"]'));
    for (const id of ["O3", "P1"]) {
      await open(id);
      expect(note(id).value).toBe("");
    }
  });

  test("text typed after the reply was lost is not dropped with the note that was saved", async () => {
    let hold!: () => void;
    const held = new Promise<void>((r) => (hold = r));
    onReply = async (url, method, res) => {
      if (method === "POST") return new Response("", { status: 502 });
      if (url.startsWith(INBOX)) await held;
      return res;
    };
    await open("O1");
    type("O1", "Kept.");
    act("O1", "take").click();
    await until("O1 says something", () => msg("O1") !== "");
    type("O1", "Kept. And a second thought.");
    hold();
    await until("O1 is settled", () => msg("O1") === "Your answer to O1 was saved.");
    expect(await stored("O1")).toEqual([["A", "Kept."]]);
    expect(unsent("O1")).toBe("Kept. And a second thought.");
    expect(row("O1")!.querySelector(".wiki-wi-unsent")!.textContent).toContain("This text has not been saved.");
  });

  for (const [what, other, says] of [
    ["another choice with the same text", { choice: "B", body: "Only for now." }, "B"],
    ["the same choice with another text", { choice: "A", body: "From the other tab." }, "A, with another text"],
    ["a text", { choice: null, body: "Neither." }, "a text"],
  ] as const) {
    test(`the card already had ${what} from the reader and the refusal was lost: not «saved», and the note stays`, async () => {
      const res = await app.request("/api/wiki/answers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wiki: WIKI, relPath: REL, questionId: "O5", ...other }) });
      expect(res.status).toBe(201);
      let refused = 0;
      onReply = (_url, method, r) => {
        if (method !== "POST") return r;
        refused = r.status;
        return new Response("", { status: 502 });
      };
      await open("O5");
      type("O5", "Only for now.");
      act("O5", "take").click();
      await until("O5 is settled", () => msg("O5").startsWith(`O5 holds a different answer from you (${says}) than the one you sent`));
      expect(refused).toBe(409);
      expect(unsent("O5")).toBe("Only for now.");
      expect(await stored("O5")).toEqual([[other.choice, other.body]]);
    });
  }

  const respondBox = () => card().querySelector("#wikiRsBatchBox")?.textContent ?? "";
  async function sendBatch(): Promise<void> {
    card().querySelector<HTMLElement>("#wikiWorkTab-respond")!.click();
    await until("the batch is offered", () => !!card().querySelector('[data-rs-batch="open"]'));
    card().querySelector<HTMLElement>('[data-rs-batch="open"]')!.click();
    card().querySelector<HTMLElement>('[data-rs-batch="send"]')!.click();
  }

  test("a note typed while the batch runs holds its card back, and stays", async () => {
    let give!: () => void;
    const held = new Promise<void>((r) => (give = r));
    onReply = async (_url, method, res) => (method === "POST" && (await held), res);
    await sendBatch();
    await until("the first is sent", () => posts("/api/wiki/answers") === 1);
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
    await open("O4");
    type("O4", "Not this one.");
    card().querySelector<HTMLElement>("#wikiWorkTab-respond")!.click();
    give();
    await until("the batch ends", () => respondBox().includes("6 answered, 0 not answered, 1 not sent."));
    expect(respondBox()).toContain("O4: not sent, it has a note you have not sent");
    expect(await stored("O4")).toEqual([]);
    await settle();
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
    expect(note("O4").value).toBe("Not this one.");
  });

  test("a lost reply in the batch: read again until a read answers, and the box and the row say what was saved", () =>
    shortWaits(async () => {
      let down = 3;
      lose(INBOX, () => down-- > 0);
      await sendBatch();
      await until("the batch stops", () => /1 unknown/.test(respondBox()));
      const first = (await listWikiAnswerHistory(WIKI)).map((v) => v.questionId!)[0]!;
      await until("the box settles", () => respondBox().includes(`Your answer to ${first} was saved.`));
      expect(respondBox()).toContain("1 answered, 0 not answered, 6 not sent.");
      expect(respondBox()).not.toContain("may or may not");
      expect(down).toBe(-1);
      expect(posts("/api/wiki/answers")).toBe(1);
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      expect(msg(first)).toBe(`Your answer to ${first} was saved.`);
    }));

  test("a lost reply in the batch, the tab left before it came: still read again until it settles", () =>
    shortWaits(async () => {
      let down = 2;
      lose(INBOX, () => down-- > 0);
      await sendBatch();
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      await until("a row settles", () => /Your answer to \w+ was saved\./.test(card().textContent ?? ""));
      expect(down).toBe(-1);
    }));

  test("a lost reply in the batch, the card gone from the page before it came: read for at once, and settled when the card is back", async () => {
    let lost!: () => void;
    const held = new Promise<void>((r) => (lost = r));
    onReply = async (_url, method, res) => {
      if (method !== "POST") return res;
      await held;
      return new Response("", { status: 502 });
    };
    await sendBatch();
    await until("the first is sent", () => posts("/api/wiki/answers") === 1);
    calls.length = 0;
    mapGone = true;
    cards.refreshWorkCardFromListing();
    lost();
    await until("it is read for", () => reads(INBOX) === 1);
    mapGone = false;
    cards.refreshWorkCardFromListing();
    const first = (await listWikiAnswerHistory(WIKI)).map((v) => v.questionId!)[0]!;
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")?.click();
    await until("the row settles", () => msg(first) === `Your answer to ${first} was saved.`);
  });

  test("no read answers: the row and the batch say so and name the control, and that control settles both", () =>
    shortWaits(async () => {
      let down = true;
      lose(INBOX, () => down);
      calls.length = 0;
      await sendBatch();
      await until("the box gives up", () => respondBox().includes("could not be read"));
      expect(reads(INBOX)).toBe(6);
      const first = (await listWikiAnswerHistory(WIKI)).map((v) => v.questionId!)[0]!;
      const said = `The reply was lost and the inbox could not be read: whether your answer to ${first} was saved is not known. ↻ on the Respond tab reads it again.`;
      expect(respondBox()).toContain(said);
      expect(respondBox()).toContain("1 unknown (may have been saved)");
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      expect(msg(first)).toBe(said);
      down = false;
      card().querySelector<HTMLElement>("#wikiWorkTab-respond")!.click();
      card().querySelector<HTMLElement>("#wikiRespondReload")!.click();
      await until("the box settles", () => respondBox().includes(`Your answer to ${first} was saved.`));
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      expect(msg(first)).toBe(`Your answer to ${first} was saved.`);
    }));

  test("muninn's own refusal reads as before: not saved, with its words", async () => {
    onSend = (_url, method) => (method === "POST" ? json({ error: "WIKI_ANSWER_OWNER is not set", code: "owner_unset" }, 503) : null);
    await open("O5");
    act("O5", "take").click();
    await until("O5 is refused", () => msg("O5") !== "");
    expect(msg("O5")).toBe("Couldn’t save the answer: WIKI_ANSWER_OWNER is not set.");
  });

  test("the Status tab: unknown, then the rows are read again and the row can be written", async () => {
    const statusRow = () => card().querySelector<HTMLElement>(`[data-st-still="${PLAN}"]`)?.closest("li") ?? null;
    card().querySelector<HTMLElement>("#wikiWorkTab-status")!.click();
    await until("the plan's row", () => !!statusRow());
    let hold!: () => void;
    const held = new Promise<void>((r) => (hold = r));
    onReply = async (url, method, res) => {
      if (method === "POST") return json({ message: "Bad gateway" }, 502);
      if (url.startsWith("/api/wiki/status?")) await held;
      return res;
    };
    const before = await readFile(path.join(root, PLAN), "utf8");
    calls.length = 0;
    statusRow()!.querySelector<HTMLElement>("[data-st-still]")!.click();
    await until("the row says unknown", () => /may or may not have been saved/.test(statusRow()?.textContent ?? ""));
    expect(statusRow()!.textContent).not.toContain("Not saved");
    expect(statusRow()!.querySelector<HTMLButtonElement>("[data-st-still]")!.disabled).toBe(true);
    expect(await readFile(path.join(root, PLAN), "utf8")).not.toBe(before);
    await until("the status is read again", () => calls.some((c) => c.startsWith("GET /api/wiki/status?")));
    hold();
    await until("the row can be written", () => statusRow()!.querySelector<HTMLButtonElement>("[data-st-still]")!.disabled === false);
    const saved = /status_date: (\S+)/.exec(await readFile(path.join(root, PLAN), "utf8"))![1];
    expect(statusRow()!.textContent).toContain(`Read again: the page says in-flight, status date ${saved}.`);
    // The same for a dropped connection.
    onReply = (_url, method, res) => {
      if (method === "POST") throw new TypeError("Failed to fetch");
      return res;
    };
    statusRow()!.querySelector<HTMLElement>("[data-st-still]")!.click();
    await until("the row says unknown again", () => /may or may not have been saved/.test(statusRow()?.textContent ?? ""));
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
  });
});

describe("the Status tab after a lost reply, while muninn restarts", () => {
  const statusRow = () => card().querySelector<HTMLElement>(`[data-st-row="${PLAN}"]`)!;
  async function write(down: () => boolean): Promise<void> {
    card().querySelector<HTMLElement>("#wikiWorkTab-status")!.click();
    await until("the row can be written", () => statusRow()?.querySelector<HTMLButtonElement>("[data-st-still]")?.disabled === false);
    lose(STATUS, down);
    calls.length = 0;
    statusRow().querySelector<HTMLElement>("[data-st-still]")!.click();
    await until("the row says unknown", () => /may or may not have been saved/.test(statusRow().textContent ?? ""));
  }
  const settled = () => /Read again: the page says in-flight/.test(statusRow().textContent ?? "");

  test("the pages are read again until a read answers", () =>
    shortWaits(async () => {
      let down = 3;
      await write(() => down-- > 0);
      await until("the row settles", settled);
      expect(reads(STATUS)).toBe(4);
    }));

  test("no read answers: the row says so and names ↻, and ↻ settles it", () =>
    shortWaits(async () => {
      let down = true;
      await write(() => down);
      await until("the row gives up", () => /could not be read/.test(statusRow().textContent ?? ""));
      expect(reads(STATUS)).toBe(6);
      expect(statusRow().textContent).toContain("The reply was lost and the pages could not be read: whether this one was saved is not known. ↻ reads them again.");
      expect(statusRow().textContent).not.toContain("Reading the pages again");
      down = false;
      card().querySelector<HTMLElement>("#wikiStatusReload")!.click();
      await until("the row settles", settled);
    }));
});

describe("a repaint keeps the reader in the field", () => {
  test("focus, the selection and the scroll of a half-typed note survive the card's own refresh", async () => {
    await open("O6");
    type("O6", "One line\nand a second one");
    const old = note("O6");
    old.setSelectionRange(4, 8, "backward");
    old.scrollTop = 17;
    // What the five-minute tick ends in: the card draws itself again.
    waits = !waits;
    cards.refreshWorkCardFromListing();
    expect(note("O6") === old).toBe(false);
    expect(document.activeElement === note("O6")).toBe(true);
    const t = note("O6");
    expect([t.value, t.selectionStart, t.selectionEnd, t.selectionDirection, t.scrollTop]).toEqual(["One line\nand a second one", 4, 8, "backward", 17]);
  });

  /** The card's own refresh, as the five-minute tick ends in. */
  const redraw = () => {
    waits = !waits;
    cards.refreshWorkCardFromListing();
  };
  /** Before the browser dispatches a next event of the reader's. */
  const nextTask = () => Bun.sleep(1);
  const compose = (t: Element, type: string) => t.dispatchEvent(new Event(type, { bubbles: true }));

  for (const [how, end] of [
    ["ends", (t) => compose(t, "compositionend")],
    ["loses its field's focus", (t) => t.blur()],
  ] as [string, (t: HTMLTextAreaElement) => void][])
    test(`a composition (´ then e) holds every paint of the card until it ${how}`, async () => {
      await open("O6");
      type("O6", "Caf");
      const field = note("O6");
      compose(field, "compositionstart");
      field.value = "Caf´";
      compose(field, "compositionupdate");
      compose(field, "input");
      redraw();
      expect(note("O6") === field, "the card's own refresh").toBe(true);
      inbox.reloadInbox();
      await settle();
      expect(note("O6") === field, "a paint after an await").toBe(true);
      cards.mountStartCards();
      expect(note("O6") === field, "a paint that asks for no change first").toBe(true);
      field.value = "Café";
      compose(field, "input");
      end(field);
      // Not inside the event: the browser is still ending the composition.
      expect(note("O6") === field).toBe(true);
      await nextTask();
      await nextTask();
      expect(note("O6") === field).toBe(false);
      expect(note("O6").value).toBe("Café");
    });

  test("a composition holds from its first event: a draw due before any update waits", async () => {
    await open("O6");
    type("O6", "Caf");
    const field = note("O6");
    compose(field, "compositionstart");
    redraw();
    expect(note("O6") === field).toBe(true);
    compose(field, "compositionend");
    await nextTask();
    await nextTask();
    expect(note("O6") === field).toBe(false);
  });

  test("a composition whose field left the page without an end holds nothing", async () => {
    await open("O6");
    type("O6", "Caf");
    compose(note("O6"), "compositionstart");
    note("O6").remove();
    redraw();
    expect(row("O6")!.querySelector("[data-wi-note]")).not.toBeNull();
  });

  test("a composition that goes on after the window lost focus and got it back holds again", async () => {
    await open("O6");
    type("O6", "Caf");
    const field = note("O6");
    compose(field, "compositionstart");
    compose(field, "focusout");
    compose(field, "compositionupdate");
    redraw();
    expect(note("O6") === field).toBe(true);
    compose(field, "compositionend");
    await nextTask();
    await nextTask();
    expect(note("O6") === field).toBe(false);
  });

  const CONTROLS: [string, () => HTMLElement][] = [
    ["a choice's letter", () => pick("O6", "B")],
    ["Answer", () => act("O6", "answer")],
    ["a card's row", () => row("O6")!.querySelector<HTMLElement>(".wiki-wi-row")!],
    ["a lane's heading", () => card().querySelector<HTMLElement>('[data-wi-lane="default"] > summary')!],
    ["Run now, which is on no card", () => card().querySelector<HTMLElement>('[data-wi-act="tri-run"]')!],
  ];
  test("a control of the Decisions section keeps focus over a draw", async () => {
    onSend = (url) => (url.startsWith("/api/wiki/decision-triage/status") ? json({ wiki: WIKI, nights: [], pass: { on: true, modelOff: true }, lastRun: null, reposNotFound: [], nextDueAt: null }) : null);
    inbox.reloadInbox();
    await until("the triage line", () => !!card().querySelector('[data-wi-act="tri-run"]'));
    await open("O6");
    type("O6", "So Answer is on.");
    for (const [what, find] of CONTROLS) {
      const old = find();
      old.focus();
      expect(document.activeElement === old, what).toBe(true);
      cards.mountStartCards();
      expect(old.isConnected, what).toBe(false);
      expect(document.activeElement === find(), what).toBe(true);
    }
  });

  test("a composition in a field outside the card holds nothing", async () => {
    await open("O6");
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    compose(other, "compositionstart");
    const old = note("O6");
    redraw();
    expect(note("O6") === old).toBe(false);
    other.remove();
  });
});

describe("the reply to a sent answer moves focus only if the reader has not gone elsewhere", () => {
  /** The card is sent, `meanwhile` runs, and then the reply comes and what it asks for is drawn. */
  async function replyAfter(id: string, meanwhile: () => Promise<void> | void): Promise<void> {
    let give!: () => void;
    const held = new Promise<void>((r) => (give = r));
    onReply = async (_url, method, res) => (method === "POST" && (await held), res);
    await open(id);
    act(id, "take").click();
    await until("it is sending", () => act(id, "answer").textContent === "Saving…");
    try {
      await meanwhile();
    } finally {
      give();
    }
    await until("it is answered", () => row(id)?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    await settle();
  }

  test("still on the row that was sent: focus stays on that row", async () => {
    await replyAfter("O1", () => {});
    expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
  });

  test("a draw of the card between the press and the reply does not count as gone elsewhere", async () => {
    await replyAfter("O1", () => {
      const old = document.activeElement!;
      cards.mountStartCards();
      expect(old.isConnected).toBe(false);
      expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
    });
    expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
  });

  test("a note being written on another card keeps focus and its caret", async () => {
    await replyAfter("O1", async () => {
      await open("O2");
      type("O2", "Half a sentence");
      note("O2").setSelectionRange(4, 4);
    });
    expect(document.activeElement === note("O2")).toBe(true);
    expect([note("O2").value, note("O2").selectionStart, note("O2").selectionEnd]).toEqual(["Half a sentence", 4, 4]);
  });

  test("the reader has clicked where nothing takes focus: focus is not pulled back", async () => {
    const got: string[] = [];
    const onFocus = (e: Event) => got.push((e.target as Element).className);
    await replyAfter("O1", () => {
      (document.activeElement as HTMLElement).blur();
      document.addEventListener("focusin", onFocus);
    });
    document.removeEventListener("focusin", onFocus);
    expect(got).toEqual([]);
    expect(document.activeElement === document.body).toBe(true);
  });
});

describe("a step the GitHub check found done", () => {
  test("Overview, the rail, the effort page and the head card count the same, before and after the answer", async () => {
    const work = map as unknown as import("../../../wiki/work-map/schema.ts").WorkMap;
    const { effortNeedsOpen } = await import("../components/wiki-effort-rail.ts");
    const { effortNeedItems } = await import("../components/wiki-work-card.ts");
    const { effortView } = await import("../components/wiki-effort-page.ts");
    const { headCardHtml } = await import("../components/wiki-head-card.ts");
    const { headCardInput } = await import("../components/wiki-head-card-input.ts");
    const listing = { relPath: REL, name: "cards", title: "Cards", mtimeMs: RUN } as never;
    const count = () => {
      const settled = cards.workMapSettledSet(work);
      const view = effortView({ map: work, pages: [listing], id: "tools", wiki: WIKI, startHref: "/", hrefFor: String, effortHref: String, done: cards.workMapDoneSet(RUN), struck: cards.workMapStruckSet(work), now: Date.now() }).article;
      return {
        overview: card().querySelectorAll("[data-wm-need]").length - card().querySelectorAll(".wiki-wm-need.gh-done").length,
        rail: effortNeedsOpen({ needs: effortNeedItems(work.needsYou, "tools").map((n) => n.key) }, settled),
        effort: (view.match(/class="wiki-ef-need"/g) ?? []).length,
        head: (headCardHtml(headCardInput({ page: listing, pages: [listing], now: Date.now(), map: work, hrefFor: String, editable: false })).match(/data-need=/g) ?? []).length,
      };
    };
    expect(count()).toEqual({ overview: 2, rail: 2, effort: 2, head: 2 });
    const asked = calls.length;
    giveChecks!(json(CHECKS));
    await until("Overview strikes it", () => !!card().querySelector(".wiki-wm-need.gh-done"));
    expect(count()).toEqual({ overview: 1, rail: 1, effort: 1, head: 1 });
    expect(struckMoved).toBe(1);
    expect(calls.length).toBe(asked);
  });

  test("a map that went and came back with the same run: the same answer is told again", async () => {
    const told = struckMoved;
    mapGone = true;
    cards.refreshWorkCardFromListing();
    expect(card().style.display).toBe("none");
    giveChecks = null;
    mapGone = false;
    cards.refreshWorkCardFromListing();
    await until("the check is asked again", () => !!giveChecks);
    expect(cards.workMapStruckSet(map as never).size).toBe(0);
    giveChecks!(json(CHECKS));
    await until("Overview strikes it again", () => !!card().querySelector(".wiki-wm-need.gh-done"));
    expect(struckMoved).toBe(told + 1);
  });
});
