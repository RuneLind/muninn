/** The judge on a real database, with a made-up model and a clock that is moved by hand. */
import { afterEach, describe, expect, test } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { ModelTimeoutError } from "../../ai/connectors/openai-compat-errors.ts";
import { getDb } from "../../db/client.ts";
import { deleteSummaries, forgetSummary, storeSummaryPoints, type SummaryDocKey } from "../../db/summary-points.ts";
import { summariesSavedBetween } from "../../db/summary-verdicts.ts";
import type { HaikuResult } from "../../scheduler/executor.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import type { LoopTimers } from "../../utils/loop.ts";
import { SUMMARY_SOURCES } from "../sources.ts";
import { EMBED_MODEL } from "./embed-client.ts";
import { createSummaryPointsJob, startSummaryPointsJob, stopSummaryPointsJob } from "./job.ts";
import { COMPARISONS_A_DAY, createSummaryJudge, judgeSummary, nextTryAt, type JudgeDeps } from "./judge.ts";
import type { ModelQuestion } from "./looks.ts";
import { newReadMemory, readSummaries, type ReadDeps } from "./read.ts";

setupTestDb();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const C = "youtube-summaries";
const NOW = new Date("2026-12-22T12:00:00Z").getTime();
const key = (docId: string): SummaryDocKey => ({ collection: C, docId });

/** All points stand in one direction, so each older one is a neighbour; `far` ones stand across. */
async function save(docId: string, day: string, texts: string[], opts: { url?: string; far?: boolean } = {}) {
  const embedding = Float32Array.from({ length: 768 }, (_, i) => (i === (opts.far ? 1 : 0) ? 1 : 0));
  await storeSummaryPoints({
    ...key(docId), url: opts.url ?? `https://example.com/${docId}`, copyKey: opts.url ?? docId, author: "Ann", day, modifiedTime: day,
    savedAt: new Date(`${day}T10:00:00Z`).getTime(), pointsHash: texts.join("|"), model: EMBED_MODEL,
    points: texts.map((text, i) => ({ heading: `H${i}`, text, embedding })),
  });
}

type Say = (q: ModelQuestion, count: number) => unknown[] | string;
const all = (v: string, extra: object = {}): Say => (q, count) =>
  Array.from({ length: count }, (_, i) => ({ [q.look === 1 ? "i" : "n"]: i + 1, v: q.look === 3 && v === "same" ? "hide" : v, o: "a", ...extra }));

function world(say: Say = all("same")) {
  const w = { now: NOW, asked: [] as ModelQuestion[], say, before: async (_q: ModelQuestion) => {} };
  const deps: JudgeDeps = {
    now: () => w.now,
    botName: "testbot",
    async ask(q): Promise<HaikuResult> {
      w.asked.push(q);
      await w.before(q);
      const count = q.look === 1 ? Number(/points 1 to (\d+)\.$/.exec(q.prompt)![1]) : q.prompt.split("\nEARLIER (").length - 1;
      const said = w.say(q, count);
      return { result: typeof said === "string" ? said : JSON.stringify(said), inputTokens: 100, outputTokens: 10, model: q.model, backend: "cli", stop: "end", costUsd: 0.01 };
    },
  };
  return { w, deps, judge: createSummaryJudge(deps) };
}

const row = async (docId: string) =>
  (await getDb()`
    SELECT compare_state AS state, compare_attempts AS attempts, compare_next_at AS next, compare_error AS code, compare_error_text AS text,
           compared_at, compare_models AS models, points_counted AS counted, points_had AS had, points_part AS part
    FROM summary_compares WHERE doc_id = ${docId}`)[0]!;
const points = async (docId: string) =>
  (await getDb()`
    SELECT n, verdict, news, older_collection, older_doc_id, older_heading, older_text, older_author, older_day::text
    FROM summary_points WHERE doc_id = ${docId} ORDER BY n`).map((r) => ({ ...r }));
const summaryIds = async () => (await getDb()`SELECT doc_id FROM summary_compares ORDER BY doc_id`).map((r) => r.doc_id);
const verdictsOf = async (docId: string) => (await points(docId)).map((p: Record<string, unknown>) => p.verdict);

async function logs(run: () => Promise<unknown>): Promise<string[]> {
  const records: LogRecord[] = [];
  await configure({
    reset: true,
    sinks: { memory: (r) => void records.push(r) },
    loggers: [{ category: ["muninn"], sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape", "meta"], lowestLevel: "error" }],
  });
  try {
    await run();
  } finally {
    await reset();
  }
  return records.map((r) => r.message.join(""));
}

describe("one summary", () => {
  test("is stored with its verdicts, a copy of the older point, and its counts", async () => {
    await save("old", "2026-12-01", ["ferns grow tall"]);
    await save("new", "2026-12-20", ["ferns grow tall here", "ferns grow 12 metres", "about ferns:", "moss is green"]);
    const { deps } = world((q) =>
      q.look === 1
        ? [{ i: 1, v: "same", o: "a" }, { i: 2, v: "same", o: "a" }, { i: 3, v: "opens" }, { i: 4, v: "new" }]
        : q.look === 2
          ? [{ n: 1, v: "same" }, { n: 2, v: "part", add: ["12 metres", "not there"] }]
          : [{ n: 1, v: "hide" }]);
    const r = await judgeSummary(key("new"), deps);
    expect(r).toMatchObject({ outcome: "done", counts: { counted: 3, had: 1, part: 1 } });
    const older = { older_collection: C, older_doc_id: "old", older_heading: "H0", older_text: "ferns grow tall", older_author: "Ann", older_day: "2026-12-01" };
    const none = { older_collection: null, older_doc_id: null, older_heading: null, older_text: null, older_author: null, older_day: null };
    expect(await points("new")).toEqual([
      { n: 0, verdict: "had", news: [], ...older },
      { n: 1, verdict: "part", news: ["12 metres"], ...older },
      { n: 2, verdict: "opens", news: [], ...none },
      { n: 3, verdict: "new", news: [], ...none },
    ]);
    expect(await row("new")).toMatchObject({
      state: "done", attempts: 0, next: null, code: null, text: null, compared_at: new Date(NOW), counted: 3, had: 1, part: 1,
      models: ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"],
    });
  });

  test("with nothing like it before is all new, and no model is asked", async () => {
    await save("old", "2026-12-01", ["across"], { far: true });
    await save("new", "2026-12-20", ["ferns", "moss"]);
    await save("empty", "2026-12-21", []);
    const { w, deps } = world();
    expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "done", counts: { counted: 2, had: 0, part: 0 } });
    expect(await judgeSummary(key("empty"), deps)).toMatchObject({ outcome: "done", counts: { counted: 0, had: 0, part: 0 } });
    expect(w.asked).toEqual([]);
    expect(await verdictsOf("new")).toEqual(["new", "new"]);
  });

  test("an answer that stays wrong leaves no verdict, and the error says which look and why", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["secret ferns", "moss"]);
    const { deps } = world((q, count) => (q.look === 2 ? [{ n: 1, v: "same" }] : all("same")(q, count)));
    expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "failed", error: { code: "missing" }, points: [] });
    expect(await verdictsOf("new")).toEqual([null, null]);
    expect(await row("new")).toMatchObject({
      state: "failed", attempts: 1, next: new Date(NOW + 10 * MINUTE), code: "missing", counted: null, had: null,
      text: "Look 2: an answer for 2 points was wrong twice (missing, then missing)",
    });
  });

  test("a failed call is stored by its class, never by its text", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, deps } = world();
    w.before = async () => { throw new Error("stdout: secret ferns"); };
    await judgeSummary(key("new"), deps);
    const failed = await row("new");
    expect(failed.code).toBe("error");
    expect(failed.text).toStartWith("Error");
    expect(failed.text).not.toContain("secret");
    w.before = async () => { throw new ModelTimeoutError(180_000, "Haiku"); };
    await judgeSummary(key("new"), deps);
    expect(await row("new")).toMatchObject({ code: "late", text: "Haiku timed out after 180000ms", attempts: 2 });
  });
});

describe("what happens under way", () => {
  test("points changed meanwhile: the late answer is thrown away, and it is judged again", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns", "moss"]);
    const { w, judge } = world();
    w.before = async (q) => { if (q.look === 3) await save("new", "2026-12-20", ["other ferns"]); };
    expect(await judge(0)).toMatchObject({ outcome: "changed" });
    expect(await verdictsOf("new")).toEqual([null]);
    expect(await row("new")).toMatchObject({ state: "waiting", counted: null });
    w.before = async () => {};
    expect(await judge(0)).toMatchObject({ outcome: "done" });
    expect(await verdictsOf("new")).toEqual(["had"]);
  });

  test("a failure on points that changed meanwhile is not counted against the new ones", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world(() => "no json");
    w.before = async () => { await save("new", "2026-12-20", ["other ferns"]); };
    expect(await judge(0)).toMatchObject({ outcome: "changed" });
    expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0, code: null });
  });

  test("the older summary deleted meanwhile: no verdict rests on it", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, deps } = world();
    w.before = async (q) => { if (q.look === 3) await deleteSummaries([key("old")]); };
    expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "done", counts: { counted: 1, had: 0, part: 0 } });
    expect(await points("new")).toMatchObject([{ verdict: null, older_text: null, older_doc_id: null }]);
  });

  test("a stop stores nothing, not even a failure", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world();
    const stop = new AbortController();
    w.before = async () => { stop.abort(new Error("stopped")); throw new Error("killed"); };
    expect(await judge(0, stop.signal)).toBeNull();
    expect(w.asked).toHaveLength(1);
    expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0, code: null });
  });
});

describe("new points and deleted summaries", () => {
  async function judged() {
    await save("old", "2026-12-01", ["ferns", "moss"]);
    await save("older", "2026-11-01", ["stones"]);
    await save("new", "2026-12-20", ["ferns", "moss"]);
    const { deps } = world((q, count) => (q.look === 1 ? [{ i: 1, v: "same", o: "a" }, { i: 2, v: "same", o: "c" }] : all("same")(q, count)));
    await judgeSummary(key("new"), deps);
  }

  test("an older summary that is deleted takes the verdicts that rest on it, and the counts follow", async () => {
    await judged();
    expect((await points("new")).map((p: Record<string, unknown>) => p.older_doc_id).sort()).toEqual(["old", "older"]);
    await forgetSummary(key("old"));
    const left = (await points("new")) as Record<string, unknown>[];
    expect(left.filter((p) => p.verdict === "had").map((p) => p.older_doc_id)).toEqual(["older"]);
    expect(left.find((p) => p.verdict === null)).toMatchObject({ news: null, older_collection: null, older_heading: null, older_text: null, older_author: null, older_day: null });
    expect(await row("new")).toMatchObject({ state: "done", counted: 2, had: 1, part: 0 });
  });

  test("one that is made again leaves the copy as it was", async () => {
    await judged();
    const before = await points("new");
    await save("old", "2026-12-01", ["all other words"]);
    expect(await points("new")).toEqual(before);
  });

  test("moved in huginn's listing: the new id is read before the old one's verdicts are looked at", async () => {
    const ferns = "ferns are said here in a line that is long enough";
    await save("old", "2026-12-01", [ferns]);
    await save("new", "2026-12-20", [ferns]);
    const { deps, w } = world();
    await judgeSummary(key("new"), deps);
    const memory = newReadMemory();
    const listed = [["moved/old", "https://example.com/old", "2026-12-01"], ["new", "https://example.com/new", "2026-12-20"]];
    const huginn: ReadDeps = {
      now: () => w.now,
      list: async (collections) => ({
        byCollection: Object.fromEntries(collections.map((c) => [c, c === C ? listed.map(([id, url, day]) => ({ id: id!, url: url!, date: day!, modifiedTime: day! })) : []])),
        errors: [],
      }),
      readFile: async () => `- ${ferns}\n`,
      embed: async (texts) => texts.map(() => Float32Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0))),
    };
    for (let hour = 0; hour < 3; hour++) await readSummaries(huginn, memory, { limit: 25 });
    expect(await summaryIds()).toEqual(["moved/old", "new"]);
    expect((await points("new")).map((p: Record<string, unknown>) => [p.verdict, p.older_doc_id])).toEqual([["had", "moved/old"]]);
  });
  test("one that moved to another category keeps them, under its new id", async () => {
    await judged();
    await save("moved/old", "2026-12-01", ["ferns", "moss"], { url: "https://example.com/old" });
    await save("moved/older", "2026-11-01", ["rewritten"], { url: "https://example.com/older" });
    await deleteSummaries([key("old"), key("older")]);
    const left = (await points("new")) as Record<string, unknown>[];
    expect(left.map((p) => [p.verdict, p.older_doc_id]).sort()).toEqual([["had", "moved/old"], [null, null]].sort());
    expect(await row("new")).toMatchObject({ counted: 2, had: 1 });
  });

  test("new points put a judged summary back in the queue, with nothing of the old comparison", async () => {
    await judged();
    await save("new", "2026-12-20", ["ferns, rewritten"]);
    expect(await verdictsOf("new")).toEqual([null]);
    expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0, compared_at: null, models: null, counted: null, had: null, part: null });
  });
});

describe("whose turn it is", () => {
  test("the newest first, one a turn, none saved before the day, none twice", async () => {
    for (const [id, day] of [["a", "2026-12-17"], ["b", "2026-12-18"], ["c", "2026-12-20"], ["d", "2026-12-19"]] as const) await save(id, day, ["ferns"]);
    const { judge } = world();
    const turns: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) turns.push((await judge(0))?.docId);
    expect(turns).toEqual(["c", "d", "b", undefined]);
    expect(await row("a")).toMatchObject({ state: "waiting" });
  });

  test("none while it waits, and each reason is a warning once a day", async () => {
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world();
    const listing = "No summary is judged: huginn has listed none of the collections since the start";
    const reading = (n: number) => `No summary is judged: ${n} are still to be read first`;
    const turn = (unread: number | null, later = 0) => {
      w.now += later;
      return logs(async () => expect(await judge(unread)).toBeNull());
    };
    expect(await turn(null)).toEqual([listing]);
    expect(await turn(null, 24 * HOUR - 1)).toEqual([]);
    expect(await turn(null, 1)).toEqual([listing]);
    expect(await turn(2)).toEqual([reading(2)]);
    expect(await turn(1)).toEqual([]);
    expect(await turn(null, 24 * HOUR)).toEqual([reading(1)]);
    expect(await judge(0)).toMatchObject({ outcome: "done" });
  });

  test("a failed one is tried again after 10 minutes, an hour and two nights, five times in all", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world(() => "no json");
    const night = (days: number) => { const d = new Date(NOW); d.setDate(d.getDate() + days); d.setHours(3, 0, 0, 0); return d.getTime(); };
    for (const wait of [NOW + 10 * MINUTE, NOW + 70 * MINUTE, night(1), night(2)]) {
      expect(await judge(0)).toMatchObject({ outcome: "failed" });
      expect(await judge(0)).toBeNull();
      w.now = wait - 1;
      expect(await judge(0)).toBeNull();
      w.now = wait;
    }
    expect(await judge(0)).toMatchObject({ outcome: "failed" });
    expect(await row("new")).toMatchObject({ state: "failed", attempts: 5, next: null });
    w.now += 100 * 24 * HOUR;
    expect(await judge(0)).toBeNull();
  });

  test("the night is at least an hour away", () => {
    const at = (h: number, m: number) => new Date(2026, 11, 22, h, m).getTime();
    expect(nextTryAt(3, at(1, 0))).toBe(at(3, 0));
    expect(nextTryAt(3, at(2, 30))).toBe(new Date(2026, 11, 23, 3).getTime());
    expect(nextTryAt(4, at(23, 0))).toBe(new Date(2026, 11, 23, 3).getTime());
  });

  test("at most 60 in 24 hours, failures and new points too, told once; then it goes on", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    const { w, judge } = world();
    const told = await logs(async () => {
      for (let i = 0; i < COMPARISONS_A_DAY; i++) {
        await save("new", "2026-12-20", [`ferns ${i}`]);
        expect(await judge(0)).toMatchObject({ outcome: "done" });
        w.now += MINUTE;
      }
      await save("new", "2026-12-20", ["ferns at last"]);
      const asked = w.asked.length;
      expect(await judge(0)).toBeNull();
      expect(await judge(0)).toBeNull();
      // Another process, or this one started again, holds the same limit.
      expect(await world().judge(0)).toBeNull();
      expect(w.asked.length).toBe(asked);
    });
    expect(told.filter((l) => l.includes("which is the limit"))).toHaveLength(2);
    w.now = NOW + 24 * HOUR;
    expect(await judge(0)).toMatchObject({ outcome: "done" });
    expect((await getDb()`SELECT cardinality(compare_tries) AS n FROM summary_compares WHERE doc_id = 'new'`)[0]!.n).toBe(COMPARISONS_A_DAY);
  });
});

test("the script's range: both days with it, one collection, and judged ones only when asked for", async () => {
  for (const [id, day] of [["a", "2026-12-17"], ["b", "2026-12-18"], ["c", "2026-12-20"], ["d", "2026-12-19"]] as const) await save(id, day, ["ferns"]);
  await judgeSummary(key("d"), world().deps);
  const ids = async (o: Parameters<typeof summariesSavedBetween>[0]) => (await summariesSavedBetween(o)).map((k) => k.docId);
  expect(await ids({ since: "2026-12-18" })).toEqual(["c", "b"]);
  expect(await ids({ since: "2026-12-17", until: "2026-12-19", judgedToo: true })).toEqual(["d", "b", "a"]);
  expect(await ids({ since: "2026-12-17", collection: "other" })).toEqual([]);
});

test("a comparison is one trace with a span for each look, and failed when it failed", async () => {
  await save("old", "2026-12-01", ["ferns"]);
  await save("new", "2026-12-20", ["ferns"]);
  await judgeSummary(key("new"), world((q, count) => (q.look === 2 ? "no json" : all("same")(q, count))).deps);
  const spans = async () => await getDb()`SELECT name, status, parent_id, bot_name, attributes AS a FROM traces ORDER BY parent_id NULLS FIRST, name`;
  const end = Date.now() + 5000;
  while ((await spans()).some((s) => s.a.outputTokens === undefined) && Date.now() < end) await Bun.sleep(10);
  const [root, first, second, ...more] = await spans();
  expect(more).toEqual([]);
  expect(root).toMatchObject({ name: "summary-compare", status: "error", parent_id: null, bot_name: "testbot" });
  expect(root!.a).toMatchObject({
    agentKind: "summary_compare", agentName: "Summary compare", docId: "new", points: 1, outcome: "failed", code: "not-json",
    inputTokens: 300, outputTokens: 30, costUsd: 0.03,
  });
  expect(first).toMatchObject({ name: "look-1", status: "ok", a: { model: "claude-haiku-5-5", calls: 1, points: 1, outputTokens: 10, connector: "claude-cli" } });
  expect(second).toMatchObject({ name: "look-2", status: "error", a: { model: "claude-sonnet-5-6", calls: 2, wrong: ["not-json", "not-json"] } });
});

describe("what it waits for, with the reader", () => {
  const text = (words: string) => `${words} are said here in a line that is long enough`;
  const LAST = SUMMARY_SOURCES.at(-1)!.collection;

  /** `days` ago each document was saved; «ferns» are alike, all else stands across. */
  function reader() {
    const { w, deps, judge } = world();
    const h = { down: new Set<string>(), listings: 0, left: null as number | null, docs: [] as { id: string; words: string | null; ago: number; collection: string }[] };
    const all = SUMMARY_SOURCES.map((s) => s.collection);
    const job = createSummaryPointsJob({
      now: deps.now,
      async list(names) {
        h.listings++;
        const of = (c: string) => h.docs.filter((d) => d.collection === c).map((d) => {
          const day = new Date(NOW - d.ago * 24 * HOUR).toISOString().slice(0, 10);
          return { id: d.id, url: `https://example.com/${d.id}`, date: day, modifiedTime: `${day}T10:00:00` };
        });
        return {
          byCollection: Object.fromEntries(names.map((c) => [c, h.down.has(c) ? [] : of(c)])),
          errors: names.filter((c) => h.down.has(c)).map((c) => ({ source: c, collection: c, error: "down" })),
        };
      },
      readFile: async ({ docId }) => {
        const words = h.docs.find((d) => d.id === docId)!.words;
        return words && `- ${text(words)}\n`;
      },
      embed: async (texts) => texts.map((t) => Float32Array.from({ length: 768 }, (_, i) => (i === (t.startsWith("ferns") ? 0 : 1) ? 1 : 0))),
    });
    const put = (id: string, ago: number, words: string | null, collection = C) => void h.docs.push({ id, ago, words, collection });
    /** What the loop does each minute, for `minutes`. Returns what was judged. */
    const go = async (minutes: number) => {
      const judged: string[] = [];
      for (let i = 0; i < minutes; i++, w.now += MINUTE) {
        const run = await job.tick();
        if (run) h.left = run.left;
        const c = await judge(run?.left ?? null);
        if (c) judged.push(c.docId);
      }
      return judged;
    };
    return { w, h, all, job, put, go };
  }

  test("50 unread: the newest is judged only when the oldest is read too", async () => {
    const { h, job, put, go } = reader();
    put("new", 1, "ferns");
    for (let i = 0; i < 48; i++) put(`between-${i}`, 10 + i, "stones");
    put("old", 100, "ferns");
    expect(await go(1)).toEqual([]);
    expect(h.left).toBe(25);
    job.stored(key("between-47")); // a look at one document says nothing of the rest
    expect(await go(1)).toEqual([]);
    expect(h.left).toBeNull();
    expect(await go(58)).toEqual([]);
    expect(await go(1)).toEqual(["new"]);
    expect(await verdictsOf("new")).toEqual(["had"]);
  });

  test("files that can never be read hold nothing up once each was tried", async () => {
    const { put, go } = reader();
    put("new", 1, "ferns");
    for (let i = 0; i < 30; i++) put(`never-${i}`, 10 + i, null);
    expect(await go(60)).toEqual([]);
    expect(await go(1)).toEqual(["new"]);
  });

  test("one listing that fails holds up nothing of the others", async () => {
    const { h, put, go } = reader();
    h.down.add(LAST);
    put("new", 1, "ferns");
    expect(await go(1)).toEqual(["new"]);
  });

  test("one that fails later, with some of it unread: they are waited for", async () => {
    const { h, put, go } = reader();
    put("new", 1, "ferns");
    for (let i = 0; i < 26; i++) put(`old-${i}`, 10 + i, "ferns", LAST);
    expect(await go(1)).toEqual([]);
    h.down.add(LAST);
    expect(await go(60)).toEqual([]);
    h.down.clear();
    expect(await go(60)).toEqual(["new"]);
  });

  test("huginn up after muninn: asked every five minutes until it has answered, then each hour", async () => {
    const { h, all, put, go } = reader();
    await save("read-before", "2026-12-19", ["ferns"]);
    put("new", 1, "ferns");
    for (const c of all) h.down.add(c);
    expect(await go(7)).toEqual([]);
    expect(h.listings).toBe(2);
    h.down.delete(C); // one answer is enough
    expect(await go(3)).toEqual([]);
    expect(await go(1)).toEqual(["new"]);
    expect(h.listings).toBe(3);
    await go(59);
    expect(h.listings).toBe(3);
    await go(1);
    expect(h.listings).toBe(4);
  });
});

describe("in the job", () => {
  afterEach(stopSummaryPointsJob);

  test("it runs after the read, and is told how many are left", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    let tick = () => {};
    const timers: LoopTimers = { setTimeout: () => 0, clearTimeout() {}, setInterval: (fn) => void (tick = fn), clearInterval() {} };
    const { w, deps, judge } = world();
    const known = ["old", "new"].map((id) => ({ id, url: `https://example.com/${id}`, modifiedTime: id === "old" ? "2026-12-01" : "2026-12-20" }));
    const read = {
      now: deps.now,
      list: async (names: string[]) => ({ byCollection: Object.fromEntries(names.map((c) => [c, c === C ? known : []])), errors: [] }),
      readFile: async () => null,
      embed: async () => [],
    };
    const turns: (number | null)[] = [];
    const told = Promise.withResolvers<void>();
    startSummaryPointsJob({ knowledgeApiUrl: "", schedulerEnabled: true }, { summaryCompare: true }, {
      deps: read, timers,
      judge: async (unread, signal) => {
        turns.push(unread);
        const r = await judge(unread, signal);
        told.resolve();
        return r;
      },
    });
    tick();
    await told.promise;
    expect(turns).toEqual([0]);
    expect(w.asked.map((q) => q.look)).toEqual([1, 2, 3]);
    expect(await verdictsOf("new")).toEqual(["had"]);
  });
});
