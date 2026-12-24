/**
 * The work map loop's extra check, the one at the end of a longer wait after a slept run: what each
 * wiki gets in it, state by state. The real loop on a virtual clock (`src/test/sleepy-mac.ts`) with
 * stub runs. The machine wakes at 06:00 (minute 0 below), and `x`, which waits four minutes, brings
 * the extra check at minute 4.
 */
import { afterEach, expect, test } from "bun:test";
import { SleepyMac } from "../../test/sleepy-mac.ts";
import { watchAwake } from "../../utils/slept.ts";
import { startWorkMapLoop, stopWorkMapLoop } from "./loop.ts";
import { __resetWorkMapRunsForTest, type WorkMapRunResult } from "./run.ts";
import type { WorkMapAttempt, WorkMapState } from "./state.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 05:00 Europe/Oslo, the day's hour, and the real wake an hour later. */
const FIVE = Date.parse("2026-10-20T03:00:00Z");
const WAKE = FIVE + HOUR;
const YESTERDAY = FIVE - 24 * HOUR;

afterEach(async () => {
  await stopWorkMapLoop(10);
  // The stop aborts every later run in this process, another file's too.
  __resetWorkMapRunsForTest();
});

type Outcome = "ok" | "refused" | "failed" | "slept";
interface Case {
  /** In the list's order, each with how many runs in a row it slept through before the wake. */
  wikis: Record<string, number>;
  /** Wikis with a map from today, and how many tries others spent before the wake. */
  built?: string[];
  spent?: Record<string, number>;
  /** Wikis with a counted failure from yesterday still in their state. */
  failedYesterday?: string[];
  /** One run's outcome, started at that minute; `took` minutes long, `began` the minute a Run now it joins started. */
  run: (wiki: string, min: number) => Outcome | { outcome: Outcome; took?: number; began?: number };
  /** Run now, started and over between two ticks. */
  byHand?: { wiki: string; min: number; outcome: Outcome };
  /** `fag`, an areas wiki over `code`; what `code`'s work map, made before the wake, is to `fag`'s. */
  areas?: "built from it" | "behind it";
  /** Minutes [from, to] the machine is awake after the wake; default one of 100. */
  awake?: [number, number][];
  want: string[];
}

const AREAS_CONFIG = JSON.stringify({
  workMap: { kind: "areas" },
  areas: {
    workWiki: "code",
    folders: ["topics"],
    areas: [{ id: "alpha", name: "Alpha", tags: ["alpha"], words: ["apple"] }],
    fallback: "alpha",
    wholeWiki: [],
    catchAllEpics: [],
    jira: { projectKey: "PROJ", epicTypes: ["Epic"], doneStatuses: ["Done"] },
    logJoin: { stopWords: ["generically"], minTokenLength: 8, prefixTrim: 3, tokenScore: 3, titleKeyScore: 3, bodyKeysScore: 1, bodyKeysMin: 2, minScore: 2 },
  },
});

/** The runs the loop starts, as «wiki@minute outcome». */
async function nightOf(c: Case): Promise<string[]> {
  const awake = (c.awake ?? [[0, 100]]).map(([a, b]) => [WAKE + a * MIN, WAKE + b * MIN] as const);
  const end = awake.at(-1)![1];
  const mac = new SleepyMac(FIVE - 10 * MIN, awake.map(([a], i) => [i ? awake[i - 1]![1] : FIVE - 7 * MIN, a] as const));
  const names = Object.keys(c.wikis);
  const states = new Map<string, WorkMapState>(
    names.map((wiki) => {
      const slept = Array.from({ length: c.wikis[wiki]! }, (_, i): WorkMapAttempt => ({ at: FIVE + (9 - i) * MIN, outcome: "failed", slept: true }));
      const spent = [9, 5].slice(0, c.spent?.[wiki] ?? 0).map((m): WorkMapAttempt => ({ at: FIVE + m * MIN, outcome: "failed" }));
      const old: WorkMapAttempt[] = c.failedYesterday?.includes(wiki) ? [{ at: YESTERDAY, outcome: "failed" }] : [];
      return [wiki, { wiki, attempts: [...spent, ...slept, ...old], ...(c.built?.includes(wiki) ? { lastSuccessAt: FIVE } : {}) }];
    }),
  );
  /** When `code`'s map was made, and the one `fag`'s was built from. */
  let codeAt = FIVE;
  let fagFrom = c.areas === "behind it" ? YESTERDAY : FIVE;
  const store = (wiki: string, at: number, outcome: Outcome) => {
    const a: WorkMapAttempt = outcome === "slept" ? { at, outcome: "failed", slept: true } : { at, outcome };
    const prev = states.get(wiki)!;
    states.set(wiki, { ...prev, ...(outcome === "ok" ? { lastSuccessAt: at } : {}), attempts: [a, ...prev.attempts] });
    if (outcome !== "ok") return;
    if (wiki === "code") codeAt = at;
    if (wiki === "fag") fagFrom = codeAt;
  };
  const log: string[] = [];
  const registry = names.map((name) => ({ name, root: `/w/${name}`, source: "extra" }) as never);
  startWorkMapLoop(
    { schedulerEnabled: true, workMapWikis: names, workMapHour: 5, profile: "default" },
    {
      deps: {
        now: mac.now,
        setTimer: mac.setTimer,
        clearTimer: mac.clearTimer,
        awakeFor: watchAwake(mac.clocks),
        registry: () => registry,
        isReadonly: () => false,
        isReadonlyRoot: () => false,
        readState: async (wiki) => states.get(wiki)!,
        readText: async (abs) => {
          if (!c.areas) return null;
          if (abs === "/w/fag/.wiki-reader.json") return AREAS_CONFIG;
          if (abs === "/w/fag/.work-map.json")
            return JSON.stringify({ version: 1, kind: "areas", runAtMs: 1, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "code", runAtMs: fagFrom }, snapshotAt: null, areas: [], wholeWiki: [], pageJira: {}, warnings: [] });
          if (abs !== "/w/code/.work-map.json") return null;
          const coverage = { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] };
          // The check before the sleep still reads yesterday's work map.
          return JSON.stringify({ version: 1, wiki: "code", runAtMs: mac.now() < WAKE ? YESTERDAY : codeAt, model: "m", coverage, summary: "", needsYou: [], themes: [], efforts: [], loose: [] });
        },
        run: async (wiki): Promise<WorkMapRunResult> => {
          const min = (mac.now() - WAKE) / MIN;
          const said = c.run(wiki, min);
          const { outcome, took = 0, began = min } = typeof said === "string" ? { outcome: said } : said;
          if (took) await mac.delay(took * MIN);
          store(wiki, WAKE + began * MIN, outcome);
          log.push(`${wiki}@${min} ${outcome}`);
          if (outcome === "ok") return { outcome, map: {} as never, written: true };
          return { outcome: outcome === "slept" ? "failed" : outcome, reason: "r" };
        },
      },
    },
  );
  if (c.byHand) {
    await mac.runUntil(WAKE + c.byHand.min * MIN);
    store(c.byHand.wiki, mac.now(), c.byHand.outcome);
  }
  await mac.runUntil(end);
  return log;
}

/** The model's API is down for the first 20 minutes after the wake, for `down` only. */
const outageFor = (down: string) => (wiki: string, min: number): Outcome => (wiki === down && min < 20 ? "failed" : "ok");
const ok = (): Outcome => "ok";

test.each<[string, Case]>([
  ["1 built today, or closed after two tries: skipped", { wikis: { built: 0, closed: 0, x: 1 }, built: ["built"], spent: { closed: 2 }, run: ok, want: ["x@4 ok"] }],
  ["2 waited, and now awake long enough: runs", { wikis: { x: 1 }, run: ok, want: ["x@4 ok"] }],
  ["3 needs a longer wait still: keeps waiting", { wikis: { y: 2, x: 1 }, run: ok, want: ["x@4 ok", "y@8 ok"] }],
  [
    "4 refused since the last ordinary check: asked again, the planned retries at 7, 12 and 17 kept",
    { wikis: { r: 0, x: 1 }, run: (w) => (w === "r" ? "refused" : "ok"), want: ["r@2 refused", "r@4 refused", "x@4 ok", "r@7 refused", "r@12 refused", "r@17 refused", "r@77 refused"] },
  ],
  [
    "4 refused since, with a try spent before the last ordinary check: asked again",
    { wikis: { b: 0, x: 1 }, spent: { b: 1 }, run: (w, min) => (w === "b" && min < 4 ? "refused" : "ok"), want: ["b@2 refused", "b@4 ok", "x@4 ok"] },
  ],
  ["5 a counted failure since: skipped, and tried at the hourly check", { wikis: { b: 0, x: 1 }, run: outageFor("b"), want: ["b@2 failed", "x@4 ok", "b@62 ok"] }],
  ["5 the same with yesterday's failure still in the state", { wikis: { b: 0, x: 1 }, failedYesterday: ["b"], run: outageFor("b"), want: ["b@2 failed", "x@4 ok", "b@62 ok"] }],
  ["5 … or at the next wake", { wikis: { b: 0, x: 1 }, run: outageFor("b"), awake: [[0, 10], [30, 50]], want: ["b@2 failed", "x@4 ok", "b@32 ok"] }],
  [
    "5 … or at a wake retry another wiki's refusal planned",
    { wikis: { b: 0, r: 0, x: 1 }, run: (w, min) => (min >= 7 || w === "x" ? "ok" : w === "b" ? "failed" : "refused"), want: ["b@2 failed", "r@2 refused", "r@4 refused", "x@4 ok", "b@7 ok", "r@7 ok"] },
  ],
  [
    "5 the failure was Run now's",
    { wikis: { b: 0, x: 1 }, run: (w, min) => (w === "b" && min < 7 ? "refused" : "ok"), byHand: { wiki: "b", min: 3.5, outcome: "failed" }, want: ["b@2 refused", "x@4 ok", "b@7 ok"] },
  ],
  [
    "5 the failure was a Run now's from before the wake check, which that check joined",
    { wikis: { b: 0, x: 1 }, run: (w, min) => (w === "b" && min < 20 ? { outcome: "failed", took: 1, began: 1 } : "ok"), want: ["b@2 failed", "x@4 ok", "b@62 ok"] },
  ],
  ["6 an areas wiki whose work map was just rebuilt: rebuilt", { wikis: { code: 1, fag: 0 }, built: ["fag"], areas: "built from it", run: ok, want: ["code@4 ok", "fag@4 ok"] }],
  [
    "7 an areas wiki whose own rebuild failed since: skipped, and tried at the hourly check",
    { wikis: { code: 0, fag: 0, x: 1 }, built: ["code", "fag"], areas: "behind it", run: outageFor("fag"), want: ["fag@2 failed", "x@4 ok", "fag@62 ok"] },
  ],
  [
    "8 slept through again: waits twice as long in the next wake",
    { wikis: { b: 0, x: 1 }, run: (w, min) => (w === "x" && min < 5 ? { outcome: "slept", took: 5 } : "ok"), awake: [[0, 5], [30, 50]], want: ["b@2 ok", "x@4 slept", "x@38 ok"] },
  ],
  [
    "9 a Run now in flight, refused: joined, the planned retry at 7 kept",
    { wikis: { r: 0, x: 1 }, run: (w, min) => (w !== "r" || min >= 7 ? "ok" : min < 4 ? "refused" : { outcome: "refused", took: 1, began: 3 }), want: ["r@2 refused", "r@4 refused", "x@5 ok", "r@7 ok"] },
  ],
  ["10 one of three waiting wikis fails at its own extra check: skipped at the later two", { wikis: { x: 1, y: 2, z: 3 }, run: outageFor("x"), want: ["x@4 failed", "y@8 ok", "z@16 ok", "x@62 ok"] }],
])("%s", async (_name, c) => {
  expect(await nightOf(c)).toEqual(c.want);
});
