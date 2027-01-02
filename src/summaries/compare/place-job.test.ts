/** The places of a summary's points on a real database, with a made-up huginn and model and a clock that is moved by hand. */
import { afterEach, describe, expect, test } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { ModelConnectionError } from "../../ai/connectors/openai-compat-errors.ts";
import { FAILURE_SENTENCES } from "../../ai/failure-text.ts";
import { getDb } from "../../db/client.ts";
import { getSummaryPlay } from "../../db/summary-places.ts";
import { forgetSummary, storeSummaryPoints, touchSummary, type SummaryDocKey } from "../../db/summary-points.ts";
import { countComparisonTries, noteComparisonTry, storeVerdicts, summaryToJudge, type StoredVerdict } from "../../db/summary-verdicts.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import type { LoopTimers } from "../../utils/loop.ts";
import { EMBED_MODEL } from "./embed-client.ts";
import { startSummaryPointsJob, stopSummaryPointsJob } from "./job.ts";
import { COMPARISONS_A_DAY } from "./judge.ts";
import type { ModelQuestion } from "./looks.ts";
import { createSummaryPlacer, placeSummary, type PlaceDeps } from "./place-job.ts";

setupTestDb();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const C = "youtube-summaries";
const SINCE = "2026-12-18";
/** After `read_at`, which the database stamps with its own clock. */
const NOW = Date.now() + HOUR;
const URL_OF = (id: string) => `https://www.youtube.com/watch?v=${id.padEnd(11, "0")}`;
const key = (docId: string, collection = C): SummaryDocKey => ({ collection, docId });
const axis = (i: number) => Float32Array.from({ length: 768 }, (_, k) => (k === i ? 1 : 0));
const FILE = `---\nduration_sec: 90\n---\n\n- a point\n\n## Transcript\n\n### [00:00:00]\n\nferns are tall\n\n### [00:01:00]\n\nmoss is green\n`;

type Facts = Parameters<typeof storeSummaryPoints>[0];
const facts = (docId: string, over: Partial<Facts> = {}): Facts => ({
  collection: C, docId, url: URL_OF(docId), copyKey: docId, author: null, day: "2026-12-20", modifiedTime: "1",
  savedAt: new Date("2026-12-20T10:00:00Z").getTime(), pointsHash: "first", model: EMBED_MODEL,
  points: ["ferns", "moss", "stones"].map((text, i) => ({ heading: "H", text, embedding: axis(i) })), ...over,
});
/** A summary whose comparison is finished: new, had, new in part. */
async function compared(docId: string, over: Partial<Facts> = {}) {
  await storeSummaryPoints(facts(docId, over));
  await verdicts(docId, over.collection);
}
async function verdicts(docId: string, collection = C) {
  const s = (await summaryToJudge(key(docId, collection)))!;
  const given = (["new", "had", "part"] as const).map((verdict, n): StoredVerdict => ({ n, verdict, news: [], older: null }));
  await storeVerdicts(s, given, { now: NOW, models: [] });
}

function world() {
  const w = {
    now: NOW, asked: [] as ModelQuestion[], read: 0, file: FILE as string | null,
    answer: [{ n: 1, at: "a" }, { n: 2, at: "b" }, { n: 3, at: "-" }] as unknown[] | Error,
    before: async () => {},
  };
  const deps: PlaceDeps = {
    now: () => w.now,
    botName: "testbot",
    readFile: async () => (w.read++, w.file),
    embed: async (texts) => texts.map((_, i) => axis(i)),
    async ask(q) {
      w.asked.push(q);
      await w.before();
      if (w.answer instanceof Error) throw w.answer;
      return { result: JSON.stringify(w.answer), inputTokens: 100, outputTokens: 10, model: q.model, backend: "cli", stop: "end", costUsd: 0.01 };
    },
  };
  return { w, deps, place: createSummaryPlacer({ ...deps, refusal: () => null }) };
}

const row = async (docId: string) =>
  ({ ...(await getDb()`
    SELECT compare_state AS compare, place_state AS state, place_attempts AS attempts, place_next_at AS next, place_error AS code, place_error_text AS text, placed_at
    FROM summary_compares WHERE doc_id = ${docId}`)[0]! });
const places = async (docId: string) =>
  (await getDb()`SELECT said_from, said_to FROM summary_points WHERE doc_id = ${docId} ORDER BY n`).map((r) => [r.said_from, r.said_to]);
const NONE = [[null, null], [null, null], [null, null]];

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
  test("each point gets the seconds of its piece, or none, and the page reads them with the verdicts", async () => {
    await compared("a");
    const { w, deps } = world();
    expect(await placeSummary(key("a"), deps)).toMatchObject({ outcome: "done", placed: 2, points: 3 });
    expect(await places("a")).toEqual([[0, 60], [60, 90], [null, null]]);
    expect(await row("a")).toEqual({ compare: "done", state: "done", attempts: 0, next: null, code: null, text: null, placed_at: new Date(NOW) });
    expect(w.asked[0]!.prompt).toStartWith("POINT 1 (under «H»): ferns\n  a [0:00] ferns are tall\n  b [1:00] moss is green\n\nPOINT 2");
    expect(await getSummaryPlay(key("a"), SINCE)).toEqual({
      url: URL_OF("a"), pointsHash: "first", isPlaced: true, isDue: false, byJob: true,
      points: [{ n: 0, verdict: "new", from: 0, to: 60 }, { n: 1, verdict: "had", from: 60, to: 90 }],
    });
  });

  test("it is a run of its own on /agents, with its price", async () => {
    await compared("a");
    await placeSummary(key("a"), world().deps);
    await Bun.sleep(50); // the trace is written behind the call
    const [trace] = await getDb()`SELECT name, status, attributes FROM traces WHERE name = 'summary-places'`;
    expect(trace!.attributes).toMatchObject({ agentKind: "summary_compare", agentName: "Summary places", outcome: "done", placed: 2, costUsd: 0.01 });
  });

  test("without a transcript that has times, or a video id, it is none, and no model is asked", async () => {
    const { w, deps } = world();
    for (const [id, file, url] of [["flat", "- a\n\n## Transcript\n\nonly words", undefined], ["no-section", "- a\n\n### [00:00:00]\n\nwords", undefined], ["other", FILE, "https://example.com/a"]] as const) {
      await compared(id, url ? { url } : {});
      w.file = file;
      expect(await placeSummary(key(id), deps)).toMatchObject({ outcome: "none", placed: 0 });
      expect(await row(id)).toMatchObject({ compare: "done", state: "none", attempts: 0 });
    }
    expect(w.asked).toEqual([]);
    expect(await getSummaryPlay(key("flat"), SINCE)).toMatchObject({ isPlaced: false, isDue: false, points: [] });
  });

  test("a failure leaves the comparison as it was, and says what it was", async () => {
    await compared("a");
    const { w, deps } = world();
    w.answer = [];
    expect(await placeSummary(key("a"), deps)).toMatchObject({ outcome: "failed", error: { code: "missing" } });
    expect(await row("a")).toEqual({
      compare: "done", state: "failed", attempts: 1, next: new Date(NOW + 10 * MINUTE), code: "missing",
      text: "Places: an answer for 3 points was wrong twice (missing, then missing)", placed_at: null,
    });
    w.answer = new ModelConnectionError("refused");
    await placeSummary(key("a"), deps);
    expect(await row("a")).toMatchObject({ attempts: 2, next: new Date(NOW + HOUR), code: "error", text: FAILURE_SENTENCES.down.en });
    w.file = null;
    await placeSummary(key("a"), deps);
    expect(await row("a")).toMatchObject({ attempts: 3, code: "error" });
    expect(await places("a")).toEqual(NONE);
    expect(await getSummaryPlay(key("a"), SINCE)).toMatchObject({ isPlaced: false, isDue: true });
  });

  test("a failure does not take places that are there", async () => {
    await compared("a");
    const { w, deps } = world();
    await placeSummary(key("a"), deps);
    w.answer = [];
    await placeSummary(key("a"), deps);
    expect(await row("a")).toMatchObject({ state: "done" });
    expect(await places("a")).toEqual([[0, 60], [60, 90], [null, null]]);
  });
});

describe("when the summary changes", () => {
  test("another text or another video takes the places with the verdicts, and both are made again", async () => {
    const changes: [string, () => Promise<unknown>][] = [
      ["text", () => storeSummaryPoints(facts("text", { pointsHash: "second" }))],
      ["video", () => touchSummary(facts("video", { copyKey: "another", url: URL_OF("another") }))],
    ];
    for (const [id, change] of changes) {
      await compared(id);
      await placeSummary(key(id), world().deps);
      await change();
      expect(await row(id)).toEqual({ compare: "waiting", state: "waiting", attempts: 0, next: null, code: null, text: null, placed_at: null });
      expect(await places(id)).toEqual(NONE);
    }
  });

  test("the same points read again, a comparison made again, or a deleted older summary: the places stand", async () => {
    await compared("a");
    await placeSummary(key("a"), world().deps);
    await touchSummary(facts("a", { modifiedTime: "2" }));
    await verdicts("a");
    await getDb()`UPDATE summary_points SET older_collection = ${C}, older_url = 'https://example.com/old', older_doc_id = 'old' WHERE n = 1`;
    await forgetSummary(key("old"));
    await getDb()`UPDATE summary_points SET older_url = NULL WHERE n = 1`;
    await forgetSummary(key("old"));
    expect((await getDb()`SELECT verdict FROM summary_points WHERE n = 1`)[0]!.verdict).toBeNull();
    expect(await row("a")).toMatchObject({ state: "done" });
    expect(await places("a")).toEqual([[0, 60], [60, 90], [null, null]]);
  });

  test("changed or removed while the model was asked: the answer is thrown away", async () => {
    for (const [id, change] of [
      ["text", () => storeSummaryPoints(facts("text", { pointsHash: "second" }))],
      ["gone", () => forgetSummary(key("gone"))],
    ] as const) {
      await compared(id);
      const { w, deps } = world();
      w.before = async () => void (await change());
      expect(await placeSummary(key(id), deps)).toMatchObject({ outcome: "changed" });
    }
    expect(await row("text")).toMatchObject({ state: "waiting" });
    expect(await places("text")).toEqual(NONE);
  });

  test("a stop stores nothing", async () => {
    await compared("a");
    const { w, place } = world();
    const stop = new AbortController();
    w.before = async () => stop.abort(new Error("stopped"));
    expect(await place(stop.signal)).toBeNull();
    expect(await row("a")).toMatchObject({ state: "waiting", attempts: 0 });
  });
});

describe("whose turn it is", () => {
  const turns = async (place: ReturnType<typeof world>["place"], count: number) => {
    const ids: (string | null)[] = [];
    for (let i = 0; i < count; i++) ids.push((await place())?.docId ?? null);
    return ids;
  };

  test("the newest first, only videos from YouTube, compared, and saved since the job compares", async () => {
    await compared("older", { savedAt: new Date("2026-12-19T10:00:00Z").getTime() });
    await compared("newer");
    await compared("before", { savedAt: new Date("2026-12-17T10:00:00Z").getTime() });
    await compared("vimeo", { collection: "vimeo-summaries" });
    await compared("other-model", { model: "another" });
    await storeSummaryPoints(facts("not-compared"));
    expect(await turns(world().place, 3)).toEqual(["newer", "older", null]);
  });

  test("a failed one waits for its next try, and after five it is given up", async () => {
    await compared("a");
    const { w, place } = world();
    w.answer = [];
    const told = await logs(async () => {
      expect(await turns(place, 2)).toEqual(["a", null]);
      w.now += 10 * MINUTE;
      expect(await turns(place, 2)).toEqual(["a", null]);
      w.now += HOUR;
      expect(await turns(place, 2)).toEqual(["a", null]);
      for (let night = 0; night < 2; night++) {
        w.now += 24 * HOUR + HOUR;
        expect(await turns(place, 2)).toEqual(["a", null]);
      }
      w.now += 48 * HOUR;
      expect(await turns(place, 1)).toEqual([null]);
    });
    expect(await row("a")).toMatchObject({ state: "failed", attempts: 5, next: null });
    expect(told.at(-1)).toContain("given up after 5 tries");
    expect(await getSummaryPlay(key("a"), SINCE)).toMatchObject({ isDue: false });
  });

  test("one without a transcript is looked at again only once its file was written since", async () => {
    await compared("a");
    const { w, place } = world();
    w.file = "- a point";
    expect(await turns(place, 2)).toEqual(["a", null]);
    w.file = FILE;
    await touchSummary(facts("a", { modifiedTime: "2" }));
    await getDb()`UPDATE summary_compares SET read_at = ${new Date(w.now + MINUTE)}`;
    w.now += HOUR;
    expect(await turns(place, 2)).toEqual(["a", null]);
    expect(await row("a")).toMatchObject({ state: "done" });
  });

  test("its tries count in the day's limit with the comparisons', when a model is asked", async () => {
    await compared("flat");
    const { w, place } = world();
    w.file = "- a point";
    await place();
    expect(await countComparisonTries(w.now - HOUR, w.now)).toBe(0);
    w.file = FILE;
    await compared("a");
    w.answer = [];
    await place(); // two calls, one try
    expect(w.asked).toHaveLength(2);
    expect(await countComparisonTries(w.now - HOUR, w.now)).toBe(1);

    for (let i = 1; i < COMPARISONS_A_DAY; i++) await noteComparisonTry(w.now, w.now - 24 * HOUR);
    w.now += 11 * MINUTE;
    const told = await logs(async () => expect(await turns(place, 2)).toEqual([null, null]));
    expect(told).toEqual([`The day's ${COMPARISONS_A_DAY} tries are used: the places of points in their videos wait`]);
    w.now += 24 * HOUR;
    expect(await turns(place, 1)).toEqual(["a"]);
  });

  test("when no model can be asked, nothing is read", async () => {
    await compared("a");
    const { w, deps } = world();
    expect(await createSummaryPlacer({ ...deps, refusal: () => "vertex" })()).toBeNull();
    expect(w.read).toBe(0);
  });
});

describe("in the job", () => {
  afterEach(stopSummaryPointsJob);

  test("it follows the judge in the same minute, and runs while the judge waits", async () => {
    await compared("a");
    let tick = () => {};
    const timers: LoopTimers = { setTimeout: () => 0, clearTimeout() {}, setInterval: (fn) => void (tick = fn), clearInterval() {} };
    const order: string[] = [];
    const done = Promise.withResolvers<void>();
    const { deps, place } = world();
    startSummaryPointsJob({ knowledgeApiUrl: "", schedulerEnabled: true }, { summaryCompare: true }, {
      timers,
      deps: { ...deps, list: async (names) => ({ byCollection: Object.fromEntries(names.map((c) => [c, []])), errors: [] }) },
      judge: async (wait) => (order.push(`judge waits: ${wait?.kind}`), null),
      place: async (signal) => {
        const r = await place(signal);
        order.push(`place ${r?.docId}`);
        done.resolve();
        return r;
      },
    });
    tick();
    await done.promise;
    expect(order).toEqual(["judge waits: unlisted", "place a"]);
  });
});
