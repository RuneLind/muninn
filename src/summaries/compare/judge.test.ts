/** The judge on a real database, with a made-up model and a clock that is moved by hand. */
import { afterEach, describe, expect, onTestFinished, test } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import type { TransactionSql } from "postgres";
import { ModelCallError, ModelConnectionError, ModelTimeoutError } from "../../ai/connectors/openai-compat-errors.ts";
import { FAILURE_SENTENCES } from "../../ai/failure-text.ts";
import { assembleAgentsLedger } from "../../dashboard/agents-ledger.ts";
import { getDb } from "../../db/client.ts";
import { deleteSummaries, forgetSummary, nearestOlderPoints, storeSummaryPoints, touchSummary, type SummaryDocKey } from "../../db/summary-points.ts";
import { lockVerdicts, storeVerdicts, summariesSavedBetween, summaryToJudge } from "../../db/summary-verdicts.ts";
import type { HaikuResult } from "../../scheduler/executor.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import type { LoopTimers } from "../../utils/loop.ts";
import { SUMMARY_SOURCES } from "../sources.ts";
import { EMBED_MODEL } from "./embed-client.ts";
import { createSummaryPointsJob, startSummaryPointsJob, stopSummaryPointsJob } from "./job.ts";
import { COMPARISONS_A_DAY, createSummaryJudge, judgeSummary, nextTryAt, routerAsk, type JudgeDeps } from "./judge.ts";
import type { ModelQuestion } from "./looks.ts";
import { newReadMemory, readSummaries, type ReadDeps } from "./read.ts";

setupTestDb();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const C = "youtube-summaries";
const NOW = new Date("2026-12-22T12:00:00Z").getTime();
const key = (docId: string): SummaryDocKey => ({ collection: C, docId });

/** All points stand in one direction, so each older one is a neighbour; `far` ones stand across. */
async function save(docId: string, day: string, texts: string[], opts: { url?: string | null; far?: boolean; collection?: string; model?: string } = {}) {
  const embedding = Float32Array.from({ length: 768 }, (_, i) => (i === (opts.far ? 1 : 0) ? 1 : 0));
  await storeSummaryPoints({
    collection: opts.collection ?? C, docId, url: opts.url === undefined ? `https://example.com/${docId}` : opts.url, copyKey: opts.url ?? docId, author: "Ann", day, modifiedTime: day,
    savedAt: new Date(`${day}T10:00:00Z`).getTime(), pointsHash: texts.join("|"), model: opts.model ?? EMBED_MODEL,
    points: texts.map((text, i) => ({ heading: `H${i}`, text, embedding })),
  });
}

type Say = (q: ModelQuestion, count: number) => unknown[] | string;
const all = (v: string, extra: object = {}): Say => (q, count) =>
  Array.from({ length: count }, (_, i) => ({ [q.look === 1 ? "i" : "n"]: i + 1, v: q.look === 3 && v === "same" ? "hide" : v, o: "a", both: "it grows", ...extra }));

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
  return { w, deps, judge: createSummaryJudge({ ...deps, refusal: () => null }) };
}

const row = async (docId: string) =>
  (await getDb()`
    SELECT compare_state AS state, compare_attempts AS attempts, compare_next_at AS next, compare_error AS code, compare_error_text AS text,
           compared_at, compare_models AS models, points_counted AS counted, points_had AS had, points_part AS part
    FROM summary_compares WHERE doc_id = ${docId}`)[0]!;
const points = async (docId: string) =>
  (await getDb()`
    SELECT n, verdict, news, older_collection, older_doc_id, older_url, older_heading, older_text, older_author, older_day::text
    FROM summary_points WHERE doc_id = ${docId} ORDER BY n`).map((r) => ({ ...r }));
/** Read again with the same points, as `save` stored it but for `over`. */
const touch = (docId: string, over: Partial<Parameters<typeof touchSummary>[0]>) =>
  touchSummary({
    ...key(docId), modifiedTime: "later", url: `https://example.com/${docId}`, day: "2026-12-20",
    savedAt: new Date("2026-12-20T10:00:00Z").getTime(), copyKey: docId, author: "Ann", ...over,
  });
const gaveUp = () => new ModelCallError("Claude error: too long", undefined, "max_output_tokens");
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
    await touch("old", { savedAt: new Date("2026-11-30T23:30:00Z").getTime() }); // 1 December in Oslo
    await save("new", "2026-12-20", ["ferns grow tall here", "ferns grow 12 metres", "about ferns:", "moss is green"]);
    const { deps } = world((q) =>
      q.look === 1
        ? [{ i: 1, v: "same", o: "a" }, { i: 2, v: "same", o: "a" }, { i: 3, v: "opens" }, { i: 4, v: "new" }]
        : q.look === 2
          ? [{ n: 1, both: "it grows", v: "same" }, { n: 2, both: "it grows", v: "part", add: ["12 metres", "not there"] }]
          : [{ n: 1, v: "hide" }]);
    const r = await judgeSummary(key("new"), deps);
    expect(r).toMatchObject({ outcome: "done", counts: { counted: 3, had: 1, part: 1 } });
    const older = { older_collection: C, older_doc_id: "old", older_url: "https://example.com/old", older_heading: "H0", older_text: "ferns grow tall", older_author: "Ann", older_day: "2026-12-01" };
    const none = { older_collection: null, older_doc_id: null, older_url: null, older_heading: null, older_text: null, older_author: null, older_day: null };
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

  test("one without a url is judged once, and has its turn no more", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"], { url: null });
    await touch("new", { url: null, copyKey: null });
    const { judge } = world();
    expect(await judge(null)).toMatchObject({ outcome: "done", counts: { had: 1 } });
    expect(await judge(null)).toBeNull();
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

  for (const [what, err, text, cause] of [
    ["an overloaded service", new Error('API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"secret"}}'), FAILURE_SENTENCES.busy.en, "Error"],
    ["a used-up limit", new ModelCallError("You've hit your weekly limit · secret", undefined, "rate_limit"), FAILURE_SENTENCES.limit.en, "ModelCallError rate_limit"],
    ["no connection", new ModelConnectionError("secret"), FAILURE_SENTENCES.down.en, "ModelConnectionError"],
    ["a login that ended", new Error("OAuth token has expired: secret"), FAILURE_SENTENCES.login.en, "Error"],
    ["a model that is not allowed", new ModelCallError("API Error: 403 secret", 403, "invalid_request"), FAILURE_SENTENCES.login.en, "ModelCallError 403 invalid_request"],
    ["a server error", new ModelCallError("API Error: 500 secret", 500, "server_error"), FAILURE_SENTENCES.down.en, "ModelCallError 500 server_error"],
  ] as const) {
    test(`${what} is told in the words a chat uses for it, with the cause beside them in the log and the trace`, async () => {
      await save("old", "2026-12-01", ["ferns"]);
      await save("new", "2026-12-20", ["ferns"]);
      const { w, deps } = world();
      w.before = async () => { throw err; };
      const told = await logs(async () => expect(await judgeSummary(key("new"), deps)).toMatchObject({ error: { code: "error", text } }));
      expect(await row("new")).toMatchObject({ code: "error", text });
      const root = async () => (await getDb()`SELECT attributes AS a FROM traces WHERE parent_id IS NULL`)[0]?.a;
      const end = Date.now() + 5000;
      while (!(await root())?.outcome && Date.now() < end) await Bun.sleep(10);
      // The place behind the class is there or not: Bun makes some stacks without the message.
      expect(await root()).toMatchObject({ error: text, cause: expect.stringMatching(new RegExp(`^${cause}( src/\\S+:\\d+)?$`)) });
      expect(told.find((l) => l.startsWith("A summary could not"))).toEndWith(`try 1 of 5): ${text} (${(await root())!.cause})`);
      expect(JSON.stringify([told, await root()])).not.toContain("secret");
    });
  }

  test("a database error is no failure of the model's service, whatever it says", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    await getDb().unsafe(`
      CREATE FUNCTION test_refuse_verdict() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'read ECONNRESET'; END $$;
      CREATE TRIGGER test_refuse_verdict BEFORE UPDATE OF verdict ON summary_points FOR EACH ROW WHEN (NEW.verdict IS NOT NULL) EXECUTE FUNCTION test_refuse_verdict()`);
    onTestFinished(async () => { await getDb().unsafe("DROP FUNCTION test_refuse_verdict CASCADE"); });
    for (const gaveUpFirst of [false, true]) {
      const { w, deps } = world();
      w.before = async () => { if (gaveUpFirst && w.asked.length === 1) throw gaveUp(); };
      const told = await logs(async () => expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "failed", error: { code: "error" } }));
      expect((await row("new")).text).toStartWith("PostgresError P0001");
      expect(told.find((l) => l.startsWith("A summary could not"))).toEndWith((await row("new")).text);
    }
  });
});

describe("what happens under way", () => {
  test("points changed meanwhile: the late answer is thrown away, and it is judged again", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns", "moss"]);
    const { w, judge } = world();
    w.before = async (q) => { if (q.look === 3) await save("new", "2026-12-20", ["other ferns"]); };
    expect(await judge(null)).toMatchObject({ outcome: "changed" });
    expect(await verdictsOf("new")).toEqual([null]);
    expect(await row("new")).toMatchObject({ state: "waiting", counted: null });
    w.before = async () => {};
    expect(await judge(null)).toMatchObject({ outcome: "done" });
    expect(await verdictsOf("new")).toEqual(["had"]);
  });

  test("a failure on points that changed meanwhile is not counted against the new ones", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world(() => "no json");
    w.before = async () => { await save("new", "2026-12-20", ["other ferns"]); };
    expect(await judge(null)).toMatchObject({ outcome: "changed" });
    expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0, code: null });
  });

  for (const [what, change] of [
    ["page", () => touch("new", { copyKey: "another video" })],
    ["saved time", () => touch("new", { savedAt: new Date("2026-11-20T10:00:00Z").getTime() })],
    ["vectors' model", () => save("new", "2026-12-20", ["ferns"], { model: "another" })],
  ] as const) {
    test(`its ${what} changed meanwhile, its points the same: the late answer or failure is thrown away`, async () => {
      await save("old", "2026-12-01", ["ferns"]);
      await save("new", "2026-12-20", ["ferns"]);
      const { w, deps } = world();
      w.before = async (q) => { if (q.look === 3) await change(); };
      expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "changed" });
      await save("new", "2026-12-20", ["ferns"]);
      w.before = async () => { await change(); throw new Error("no answer"); };
      expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "changed" });
      expect(await verdictsOf("new")).toEqual([null]);
      expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0, compared_at: null, code: null });
    });
  }

  for (const url of ["https://example.com/old", null]) {
    test(`the older summary ${url ? "moved" : "without a url made again"} meanwhile: the verdict rests on its copy`, async () => {
      await save("old", "2026-12-01", ["ferns"], { url });
      await save("new", "2026-12-20", ["ferns"]);
      const { w, deps } = world();
      w.before = async (q) => {
        if (q.look !== 3) return;
        if (url) await deleteSummaries([key("old")]);
        else await save("old", "2026-12-01", ["other ferns"], { url });
      };
      expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "done", counts: { had: 1 } });
      expect(await points("new")).toMatchObject([{ verdict: "had", older_doc_id: "old", older_url: url, older_text: "ferns" }]);
    });
  }

  for (const url of ["https://example.com/old", null]) {
    test(`the older summary ${url ? "" : "without a url "}deleted meanwhile, another page under its name: no verdict rests on it`, async () => {
      await save("old", "2026-12-01", ["ferns"], { url });
      await save("other", "2026-12-01", ["stones"], { far: true, url: null });
      // Its url was saved again later, and as an article.
      await save("again", "2026-12-21", ["stones"], { far: true, url: url ?? undefined });
      await save("article", "2026-12-01", ["stones"], { far: true, url, collection: "x-articles" });
      await save("new", "2026-12-20", ["ferns"]);
      const { w, deps } = world();
      w.before = async (q) => {
        if (q.look !== 3) return;
        await forgetSummary(key("old"));
        await save("old", "2026-12-01", ["ferns"], { url: "https://example.com/another" });
      };
      expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "done", counts: { counted: 1, had: 0, part: 0 } });
      expect(await points("new")).toMatchObject([{ verdict: null, older_text: null, older_doc_id: null }]);
    });
  }

  test("a failed new try leaves the finished comparison of the same points as it was", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    await judgeSummary(key("new"), world().deps);
    const before = [await points("new"), await row("new")];
    const { deps } = world(() => "no json");
    const told = await logs(async () => expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "failed", error: { code: "not-json" } }));
    expect([await points("new"), await row("new")]).toEqual(before);
    expect(told.filter((l) => l.startsWith("A summary"))).toEqual([
      "A summary could not be compared with what was saved before (not-json, its finished comparison stands): Look 1: an answer for 1 points was wrong twice (not-json, then not-json)",
    ]);
  });

  test("two at once, and the one that ends last fails: the finished one stands", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, deps } = world(() => "no json");
    w.before = async () => {
      w.before = async () => {};
      expect(await judgeSummary(key("new"), world().deps)).toMatchObject({ outcome: "done" });
    };
    expect(await judgeSummary(key("new"), deps)).toMatchObject({ outcome: "failed" });
    expect(await row("new")).toMatchObject({ state: "done", attempts: 0, next: null, code: null, counted: 1, had: 1 });
  });

  test("a stop stores nothing, not even a failure", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world();
    const stop = new AbortController();
    w.before = async () => { stop.abort(new Error("stopped")); throw new Error("killed"); };
    expect(await judge(null, stop.signal)).toBeNull();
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
    expect(left.find((p) => p.verdict === null)).toMatchObject({ news: null, older_collection: null, older_doc_id: null, older_url: null, older_heading: null, older_text: null, older_author: null, older_day: null });
    expect(await row("new")).toMatchObject({ state: "done", counted: 2, had: 1, part: 0 });
  });

  test("one that is made again leaves the copy as it was", async () => {
    await judged();
    const before = await points("new");
    await save("old", "2026-12-01", ["all other words"]);
    expect(await points("new")).toEqual(before);
  });

  test("a page huginn no longer lists, moved or missed: every verdict and its whole copy stay", async () => {
    const ferns = "ferns are said here in a line that is long enough";
    await save("old", "2026-12-01", [ferns]);
    await save("new", "2026-12-20", [ferns]);
    const { deps, w } = world();
    await judgeSummary(key("new"), deps);
    const before = [await points("new"), await row("new")];
    const listed = [["new", "https://example.com/new", "2026-12-20"], ["other", "https://example.com/other", "2026-12-01"]];
    const huginn: ReadDeps = {
      now: () => w.now,
      list: async (collections) => ({
        byCollection: Object.fromEntries(collections.map((c) => [c, c === C ? listed.map(([id, url, day]) => ({ id: id!, url: url!, date: day!, modifiedTime: day! })) : []])),
        errors: [],
      }),
      readFile: async () => `- ${ferns}\n`,
      embed: async (texts) => texts.map(() => Float32Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0))),
    };
    const ids = async () => (await getDb()`SELECT doc_id FROM summary_compares ORDER BY doc_id`).map((r) => r.doc_id);
    await readSummaries(huginn, newReadMemory(), { limit: 25 });
    expect(await ids()).toEqual(["new", "other"]);
    expect([await points("new"), await row("new")]).toEqual(before);
    // The same page saved again after the judged one is no older page.
    listed.push(["again", "https://example.com/old", "2026-12-21"]);
    await readSummaries(huginn, newReadMemory(), { limit: 25 });
    expect(await ids()).toEqual(["again", "new", "other"]);
    expect([await points("new"), await row("new")]).toEqual(before);
  });

  test("moved, and then deleted under its new id: its verdicts go", async () => {
    await judged();
    await deleteSummaries([key("old")]);
    await save("moved/old", "2026-12-01", ["ferns", "moss"], { url: "https://example.com/old" });
    await forgetSummary(key("moved/old"));
    expect((await verdictsOf("new")).sort()).toEqual(["had", null].sort());
    expect(await row("new")).toMatchObject({ counted: 2, had: 1 });
  });

  test("another page under the older one's name, or its url in another collection: a delete of that takes no verdict", async () => {
    await judged();
    const before = await points("new");
    await save("old", "2026-12-02", ["stones"], { url: "https://example.com/another" });
    await forgetSummary(key("old"));
    await save("old", "2026-12-02", ["stones"], { collection: "x-articles", url: "https://example.com/old" });
    await forgetSummary({ collection: "x-articles", docId: "old" });
    expect(await points("new")).toEqual(before);
  });

  test("a deleted page without a url, or with no row left, is known by its name", async () => {
    await save("old", "2026-12-01", ["ferns"], { url: null });
    await save("new", "2026-12-20", ["ferns"]);
    const { deps } = world();
    await judgeSummary(key("new"), deps);
    await touch("old", { url: "https://example.com/found-later", savedAt: new Date("2026-12-01T10:00:00Z").getTime() });
    await forgetSummary(key("old"));
    expect(await verdictsOf("new")).toEqual([null]);

    await save("old", "2026-12-01", ["ferns"]);
    await judgeSummary(key("new"), deps);
    expect(await verdictsOf("new")).toEqual(["had"]);
    await deleteSummaries([key("old")]);
    await forgetSummary(key("other"));
    expect(await verdictsOf("new")).toEqual(["had"]);
    await forgetSummary(key("old"));
    expect(await verdictsOf("new")).toEqual([null]);
    expect(await row("new")).toMatchObject({ counted: 1, had: 0 });
  });

  test("another page or saved time with the same points: judged again; another author is not", async () => {
    await judged();
    await save("third", "2026-12-19", ["ferns"]);
    await judgeSummary(key("third"), world().deps);
    const before = [await points("new"), await row("new")];
    await touch("new", { author: "Bea", url: "https://example.com/new?again" });
    expect([await points("new"), await row("new")]).toEqual(before);
    for (const change of [{ copyKey: "old" }, { savedAt: new Date("2026-11-20T10:00:00Z").getTime() }, { copyKey: null }]) {
      await save("new", "2026-12-20", ["ferns", "moss"]);
      expect(await judgeSummary(key("new"), world().deps)).toMatchObject({ outcome: "done", counts: { had: 2 } });
      await touch("new", change);
      expect(await points("new")).toMatchObject([0, 1].map(() => ({ verdict: null, news: null, older_collection: null, older_url: null, older_text: null })));
      expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0, compared_at: null, counted: null, had: null });
    }
    expect(await verdictsOf("third")).toEqual(["had"]);
  });

  test("new points put a judged summary back in the queue, with nothing of the old comparison", async () => {
    await judged();
    await save("new", "2026-12-20", ["ferns, rewritten"]);
    expect(await verdictsOf("new")).toEqual([null]);
    expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0, compared_at: null, models: null, counted: null, had: null, part: null });
  });
});

/** Until `n` calls wait for a lock. */
async function waiting(n: number) {
  const end = Date.now() + 3000;
  const count = async () => (await getDb()`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND a.datname = current_database()`)[0]!.n;
  while ((await count()) < n && Date.now() < end) await Bun.sleep(5);
  expect(await count()).toBe(n);
}

describe("two at the same time", () => {
  /** Hold one row of `new` while `run` goes on with it held. */
  async function holding(table: "summary_compares" | "summary_points", run: (held: TransactionSql) => Promise<void>) {
    await getDb().begin(async (tx) => {
      await tx`SELECT 1 FROM ${tx(table)} WHERE doc_id = 'new' FOR UPDATE`;
      await run(tx);
    });
  }

  test("new points stored while the page they rest on is deleted: each waits, none is given up", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    await judgeSummary(key("new"), world().deps);
    let deleted: Promise<void>;
    await holding("summary_compares", async (held) => {
      deleted = forgetSummary(key("old"));
      deleted.catch(() => {});
      await waiting(1);
      // What a store does next: its points, after its row.
      await held`UPDATE summary_points SET heading = 'again' WHERE doc_id = 'new'`;
    });
    await deleted!;
    expect(await verdictsOf("new")).toEqual([null]);
    expect(await row("new")).toMatchObject({ counted: 1, had: 0 });
  });

  test("a page deleted while a verdict on it is stored: the delete comes after, and clears it", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const summary = (await summaryToJudge(key("new")))!;
    const older = (await nearestOlderPoints(key("new"))).get(0)![0]!;
    const all: Promise<unknown>[] = [];
    await holding("summary_points", async () => {
      all.push(storeVerdicts(summary, [{ n: 0, verdict: "had", news: [], older }], { now: NOW, models: [] }));
      await waiting(1);
      all.push(forgetSummary(key("old")));
      await waiting(2);
      all.push(deleteSummaries([key("gone")]));
      await waiting(3);
    });
    expect((await Promise.all(all))[0]).toMatchObject({ had: 1 });
    expect(await verdictsOf("new")).toEqual([null]);
  });
});

test("who stores verdicts waits for its turn before it holds a row", async () => {
  await save("new", "2026-12-20", ["ferns"]);
  const summary = (await summaryToJudge(key("new")))!;
  let stored: Promise<unknown>;
  await getDb().begin(async (tx) => {
    await lockVerdicts(tx);
    stored = storeVerdicts(summary, [{ n: 0, verdict: "new", news: [], older: null }], { now: NOW, models: [] });
    stored.catch(() => {});
    await waiting(1);
    expect(await tx`SELECT 1 FROM summary_compares WHERE doc_id = 'new' FOR UPDATE SKIP LOCKED`).toHaveLength(1);
  });
  expect(await stored!).toMatchObject({ counted: 1 });
});

describe("whose turn it is", () => {
  test("the newest first, one a turn, none saved before the day, none twice", async () => {
    for (const [id, day] of [["a", "2026-12-17"], ["b", "2026-12-18"], ["c", "2026-12-20"], ["d", "2026-12-19"]] as const) await save(id, day, ["ferns"]);
    const { judge } = world();
    const turns: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) turns.push((await judge(null))?.docId);
    expect(turns).toEqual(["c", "d", "b", undefined]);
    expect(await row("a")).toMatchObject({ state: "waiting" });
  });

  test("none while the backend cannot be asked, with one warning a day and no try spent, and then it goes on", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, deps } = world();
    let refusal: string | null = "the backend is no good";
    const judge = createSummaryJudge({ ...deps, refusal: () => refusal });
    expect(await logs(async () => expect([await judge(null), await judge(null)]).toEqual([null, null]))).toEqual(["No summary is judged: the backend is no good"]);
    expect(w.asked).toEqual([]);
    expect(await row("new")).toMatchObject({ state: "waiting", attempts: 0 });
    expect((await getDb()`SELECT count(*)::int AS n FROM summary_compare_tries`)[0]!.n).toBe(0);
    refusal = null;
    expect(await judge(null)).toMatchObject({ outcome: "done" });
  });

  test("vertex is refused in the call itself too, with an error that says so", async () => {
    const env = process.env.HAIKU_BACKEND;
    delete process.env.HAIKU_BACKEND;
    onTestFinished(() => void (env === undefined || (process.env.HAIKU_BACKEND = env)));
    const question: ModelQuestion = { look: 1, model: "claude-haiku-5-5", system: "", prompt: "", signal: AbortSignal.abort(new Error("the router was called")) }; // stopped already: the router starts no program
    const said = (bot: Parameters<typeof routerAsk>[0], backend?: "vertex" | "cli") => routerAsk(bot, { backend })(question).catch((err: Error) => err.message);
    const refused = "No model was asked: the backend is vertex, which does not serve these models";
    const vertexBot = { name: "testbot", haikuBackend: "vertex" } as const;
    expect([await said(vertexBot), await said(undefined, "vertex")]).toEqual([refused, refused]);
    expect([await said(vertexBot, "cli"), await said(undefined)]).toEqual(["the router was called", "the router was called"]);
  });

  test("none while it waits, and each reason is a warning once a day", async () => {
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world();
    const turn = (kind: string, says: string, later = 0) => {
      w.now += later;
      return logs(async () => expect(await judge({ kind, says })).toBeNull());
    };
    expect(await turn("a", "one")).toEqual(["No summary is judged: one"]);
    expect(await turn("a", "two", 24 * HOUR - 1)).toEqual([]);
    expect(await turn("b", "three")).toEqual(["No summary is judged: three"]);
    expect(await turn("a", "two", 1)).toEqual(["No summary is judged: two"]);
    expect(await judge(null)).toMatchObject({ outcome: "done" });
  });

  test("a failed one is tried again after 10 minutes, an hour and two nights, five times in all", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world(() => "no json");
    const night = (days: number) => { const d = new Date(NOW); d.setDate(d.getDate() + days); d.setHours(3, 0, 0, 0); return d.getTime(); };
    for (const wait of [NOW + 10 * MINUTE, NOW + 70 * MINUTE, night(1), night(2)]) {
      expect(await judge(null)).toMatchObject({ outcome: "failed" });
      expect(await judge(null)).toBeNull();
      w.now = wait - 1;
      expect(await judge(null)).toBeNull();
      w.now = wait;
    }
    expect(await judge(null)).toMatchObject({ outcome: "failed" });
    expect(await row("new")).toMatchObject({ state: "failed", attempts: 5, next: null });
    w.now += 100 * 24 * HOUR;
    expect(await judge(null)).toBeNull();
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
        expect(await judge(null)).toMatchObject({ outcome: "done" });
        w.now += MINUTE;
      }
      await save("new", "2026-12-20", ["ferns at last"]);
      const asked = w.asked.length;
      expect(await judge(null)).toBeNull();
      expect(await judge(null)).toBeNull();
      // Another process, or this one started again, holds the same limit.
      const other = world();
      other.w.now = w.now;
      expect(await other.judge(null)).toBeNull();
      expect(w.asked.length).toBe(asked);
    });
    expect(told.filter((l) => l.includes("which is the limit"))).toHaveLength(2);
    w.now = NOW + 24 * HOUR;
    expect(await judge(null)).toMatchObject({ outcome: "done" });
    expect((await getDb()`SELECT count(*)::int AS n FROM summary_compare_tries`)[0]!.n).toBe(COMPARISONS_A_DAY);
  });

  test("tries written down while the clock was ahead do not count until then", async () => {
    await save("new", "2026-12-20", ["ferns"]);
    await getDb()`INSERT INTO summary_compare_tries (at) SELECT ${new Date(NOW + MINUTE)}::timestamptz FROM generate_series(1, ${COMPARISONS_A_DAY})`;
    const { w, judge } = world();
    w.now = NOW + MINUTE;
    expect(await judge(null)).toBeNull();
    w.now = NOW;
    expect(await judge(null)).toMatchObject({ outcome: "done" });
  });

  test("a try is written down before the first call", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    await save("new", "2026-12-20", ["ferns"]);
    const { w, judge } = world();
    const tries: number[] = [];
    w.before = async () => void tries.push((await getDb()`SELECT count(*)::int AS n FROM summary_compare_tries`)[0]!.n);
    await judge(null);
    expect(tries).toEqual([1, 1, 1]);
  });

  test("summaries that are removed and come back do not lift the limit", async () => {
    const { w, judge } = world();
    const come = () => save("new", "2026-12-20", ["ferns"]);
    for (let i = 0; i < COMPARISONS_A_DAY; i++) {
      await come();
      expect(await judge(null)).toMatchObject({ outcome: "done" });
      await (i % 2 ? deleteSummaries([key("new")]) : forgetSummary(key("new")));
      w.now += MINUTE;
    }
    await come();
    expect(await judge(null)).toBeNull();
    w.now = NOW + 24 * HOUR;
    expect(await judge(null)).toMatchObject({ outcome: "done" });
  });

  test("how many were given up is a warning once a day, also while it waits for something else", async () => {
    await save("old", "2026-12-01", ["ferns"]);
    for (const id of ["a", "b"]) await save(id, "2026-12-20", ["ferns"]);
    const { w, deps, judge } = world(() => "no json");
    const given = async (run: () => Promise<unknown>) => (await logs(run)).filter((l) => l.includes("given up"));
    const warning = (n: number) => `Summaries given up after 5 failed tries: ${n}. scripts/compare-summaries.ts tries them again`;
    const failFive = async (id: string) => { for (let i = 0; i < 5; i++) await judgeSummary(key(id), deps); };
    for (let i = 0; i < 4; i++) await judgeSummary(key("a"), deps);
    expect(await given(() => judge({ kind: "unread", says: "" }))).toEqual([]);
    await judgeSummary(key("a"), deps);
    expect(await given(() => judge({ kind: "unread", says: "" }))).toEqual([warning(1)]);
    await failFive("b");
    w.now += 24 * HOUR - 1;
    expect(await given(() => judge({ kind: "unread", says: "" }))).toEqual([]);
    w.now += 1;
    expect(await given(() => judge({ kind: "unread", says: "" }))).toEqual([warning(2)]);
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

test("two backends in one look, and a look whose call failed: the trace names both, and no price or tokens it does not know", async () => {
  await save("old", "2026-12-01", ["ferns"]);
  await save("new", "2026-12-20", Array.from({ length: 31 }, (_, i) => `ferns ${i}`));
  const { w, deps } = world((q, count) => (q.look === 1 ? [{ i: 1, v: "same", o: "a" }, ...Array.from({ length: count - 1 }, (_, i) => ({ i: i + 2, v: "new" }))] : ""));
  w.before = async (q) => { if (q.look === 2) throw new Error("no answer"); };
  await judgeSummary(key("new"), { ...deps, ask: async (q) => ({ ...(await deps.ask(q)), backend: w.asked.length === 1 ? "anthropic" : "cli" }) });
  const spans = async () => await getDb()`SELECT name, attributes AS a FROM traces ORDER BY parent_id NULLS FIRST, name`;
  const end = Date.now() + 5000;
  while (((await spans()).length < 3 || (await spans()).some((s) => s.a.calls === undefined && s.a.outcome === undefined)) && Date.now() < end) await Bun.sleep(10);
  const [root, first, second] = await spans();
  expect(first!.a).toMatchObject({ calls: 2, connector: "mixed", backends: ["anthropic", "cli"], inputTokens: 200, costUsd: 0.02 });
  expect(second!.a).toMatchObject({ calls: 1, backends: [] });
  for (const a of [root!.a, second!.a]) for (const name of ["inputTokens", "outputTokens", "costUsd"]) expect(a).not.toHaveProperty(name);
  expect(second!.a).not.toHaveProperty("connector");
});

test("on /agents a known part of the price is never the whole: a call failed, or was given up and asked again", async () => {
  await save("old", "2026-12-01", ["ferns"]);
  await save("new", "2026-12-20", ["ferns"]);
  const seen: unknown[] = [];
  for (const fails of [null, new Error("no answer"), gaveUp()]) {
    const { w, deps } = world();
    w.before = async (q) => { if (fails && q.look === 2 && w.asked.length === 2) throw fails; };
    await getDb()`TRUNCATE traces`;
    const r = await judgeSummary(key("new"), deps);
    const end = Date.now() + 5000;
    while ((await getDb()`SELECT 1 FROM traces WHERE attributes ? 'outcome'`).length === 0 && Date.now() < end) await Bun.sleep(10);
    const [run] = (await assembleAgentsLedger(7)).rows;
    seen.push([r!.outcome, run!.costUsd, run!.partlyPricedRuns]);
  }
  expect(seen).toEqual([["done", 0.03, 0], ["failed", 0.01, 1], ["done", 0.02, 1]]);
});

describe("what it waits for, with the reader", () => {
  const text = (words: string) => `${words} are said here in a line that is long enough`;
  const LAST = SUMMARY_SOURCES.at(-1)!.collection;

  /** `days` ago each document was saved; «ferns» are alike, all else stands across. */
  function reader() {
    const { w, deps, judge } = world();
    const h = { down: new Set<string>(), cut: new Map<string, number>(), listings: 0, docs: [] as { id: string; words: string | null; ago: number; collection: string }[] };
    const all = SUMMARY_SOURCES.map((s) => s.collection);
    const job = createSummaryPointsJob({
      now: deps.now,
      async list(names) {
        h.listings++;
        const of = (c: string) => h.docs.filter((d) => d.collection === c).slice(0, h.cut.get(c)).map((d) => {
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
        await job.tick();
        const c = await judge(job.wait());
        if (c) judged.push(c.docId);
      }
      return judged;
    };
    return { w, h, all, job, put, go };
  }

  const reads = (n: number, where = C) => `${n} are still to be read first, in ${where}`;
  const again = (where = C) => `. This ends when huginn lists all of ${where} again, or muninn is restarted`;

  /** «new», and `n` older ones in `collection`: 25 of all are read at once, the others are left. */
  async function backlog(n: number, collection = C) {
    const made = reader();
    made.put("new", 1, "ferns");
    for (let i = 0; i < n; i++) made.put(`old-${i}`, 10 + i, "ferns", collection);
    expect(await made.go(1)).toEqual([]);
    expect(made.job.wait()).toEqual({ kind: "unread", says: reads(n - 24, collection) });
    return made;
  }

  test("50 unread: the newest is judged only when the oldest is read too", async () => {
    const { put, go } = reader();
    put("new", 1, "ferns");
    for (let i = 0; i < 48; i++) put(`between-${i}`, 10 + i, "stones");
    put("old", 100, "ferns");
    expect(await go(60)).toEqual([]);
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

  test("row 1, a listing that fails: nothing is known of it from the start, and what was unread before stays so", async () => {
    const first = reader();
    first.h.down.add(LAST);
    first.put("new", 1, "ferns");
    expect(await first.go(1)).toEqual(["new"]);
    await getDb()`DELETE FROM summary_compares`;

    const { h, job, go } = await backlog(26, LAST);
    h.down.add(LAST);
    expect(await go(60)).toEqual([]);
    expect(job.wait()).toEqual({ kind: "doubted", says: reads(2, LAST) + again(LAST) });
    h.down.clear();
    expect(await go(60)).toEqual(["new"]);
  });

  test("row 2, empty: no answer from the start, and what was unread before stays so", async () => {
    const first = reader();
    await save("new", "2026-12-20", ["ferns"]);
    expect(await first.go(5)).toEqual([]);
    expect(first.job.wait()).toEqual({ kind: "unlisted", says: "huginn lists no summaries" });
    expect(first.h.listings).toBe(1);
    await first.go(1);
    expect(first.h.listings).toBe(2);
    await getDb()`DELETE FROM summary_compares`;

    const { h, job, go } = await backlog(49);
    h.cut.set(C, 0);
    expect(await go(24 * 60)).toEqual([]);
    expect(job.wait()).toEqual({ kind: "doubted", says: reads(25) + again() });
    h.cut.clear();
    expect(await go(60)).toEqual(["new"]);
  });

  test("row 2, empty once, and nothing of the collection is kept yet: its unread one is waited for", async () => {
    const { h, put, go } = reader();
    put("new", 1, "ferns");
    for (let i = 0; i < 24; i++) put(`between-${i}`, 10 + i, "stones");
    put("old", 100, "ferns", LAST);
    expect(await go(1)).toEqual([]);
    h.cut.set(LAST, 0);
    expect(await go(60)).toEqual([]);
    h.cut.clear();
    expect(await go(60)).toEqual(["new"]);
    expect(await verdictsOf("new")).toEqual(["had"]);
  });

  test("row 2, all empty after a start, and one collection never had a summary: nothing is judged", async () => {
    const { h, all, put, go } = reader();
    await save("new", "2026-12-20", ["ferns"]);
    put("new", 1, "ferns");
    put("old", 100, "ferns");
    for (const c of all) if (c !== LAST) await save(`kept-${c}`, "2026-12-01", ["stones"], { collection: c, far: true });
    for (const c of all) h.cut.set(c, 0);
    expect(await go(5)).toEqual([]);
    h.cut.clear();
    expect(await go(1)).toEqual(["new"]);
    expect(await verdictsOf("new")).toEqual(["had"]);
  });

  test("row 3, a listing that names only the few that are kept, once: the unread ones are waited for", async () => {
    const { h, put, go } = reader();
    put("new", 1, "ferns");
    for (let i = 0; i < 4; i++) put(`kept-${i}`, 5 + i, "stones", LAST);
    for (let i = 0; i < 20; i++) put(`between-${i}`, 10 + i, "stones");
    for (let i = 0; i < 20; i++) put(`unread-${i}`, 50 + i, "stones", LAST);
    put("old", 100, "ferns", LAST);
    expect(await go(1)).toEqual([]);
    h.cut.set(LAST, 3);
    let judged: string[] = [];
    const told = await logs(async () => { judged = await go(60); });
    expect(judged).toEqual([]);
    expect(told.join("\n")).toContain("where 22 of 25 are not listed: too many at once to be believed");
    h.cut.clear();
    expect(await go(60)).toEqual(["new"]);
    expect(await verdictsOf("new")).toEqual(["had"]);
  });

  test("row 3, far too short: what it names is waited for, and what was unread before with it", async () => {
    const { h, job, put, go } = await backlog(49);
    put("named", 5, null);
    h.docs.unshift(h.docs.pop()!);
    h.docs.splice(1, 0, ...h.docs.splice(-1));
    h.cut.set(C, 2); // «named», and the last of those still unread
    await go(60);
    expect(job.wait()).toEqual({ kind: "doubted", says: reads(24) + again() });
    h.cut.clear();
    expect(await go(60)).toEqual(["new"]);
  });

  test("row 3 from the start: what it names is waited for", async () => {
    const { h, job, put, go } = reader();
    await save("new", "2026-12-20", ["ferns"]);
    for (let i = 0; i < 30; i++) await save(`kept-${i}`, "2026-12-01", ["ferns"]);
    for (let i = 0; i < 26; i++) put(`old-${i}`, 10 + i, "ferns");
    expect(await go(1)).toEqual([]);
    expect(job.wait()).toEqual({ kind: "doubted", says: reads(1) + again() });
  });

  test("row 4, believed: one that it no longer names is not waited for", async () => {
    const { h, go } = await backlog(50);
    h.docs.pop();
    expect(await go(59)).toEqual([]);
    expect(await go(1)).toEqual(["new"]);
    await getDb()`DELETE FROM summary_compares`;

    const many = await backlog(1061);
    many.h.cut.set(C, 1062 - 21); // less than 2% of all, and most of the kept
    await many.go(60);
    expect(many.job.wait()).toEqual({ kind: "unread", says: reads(1037 - 21 - 25) });
  });

  test("row 5, a look at one that was just stored: that one is no longer unread, read or failed", async () => {
    const { h, job, go } = await backlog(26);
    job.stored(key("old-25"));
    expect(await go(1)).toEqual([]);
    expect(job.wait()).toEqual({ kind: "unread", says: reads(1) });
    h.docs.find((d) => d.id === "old-24")!.words = null;
    job.stored(key("old-24"));
    expect(await go(1)).toEqual(["new"]);
  });

  test("row 6, deleted in muninn: no longer unread, also while huginn does not list", async () => {
    const { h, job, go } = await backlog(25);
    h.down.add(C);
    await job.deleted(key("old-24"));
    expect(await go(1)).toEqual(["new"]);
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

  test("it runs after the read, and is told whether it waits", async () => {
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
    const turns: unknown[] = [];
    const told = Promise.withResolvers<void>();
    startSummaryPointsJob({ knowledgeApiUrl: "", schedulerEnabled: true }, { summaryCompare: true }, {
      deps: read, timers,
      judge: async (wait, signal) => {
        turns.push(wait);
        const r = await judge(wait, signal);
        told.resolve();
        return r;
      },
    });
    tick();
    await told.promise;
    expect(turns).toEqual([null]);
    expect(w.asked.map((q) => q.look)).toEqual([1, 2, 3]);
    expect(await verdictsOf("new")).toEqual(["had"]);
  });
});
