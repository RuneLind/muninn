/**
 * The Sync tab's entries (status-loop plan, PR 2): each row's shape from plain
 * facts, the rows a machine does not have (`off`, never red), the ages against
 * each budget, the Jira row's amber at 2 days, and the pill's worst-of rule.
 */

import { describe, expect, test } from "bun:test";
import {
  ageText,
  ageTone,
  buildSources,
  budgetText,
  CLOCK_SKEW_TOLERANCE_MS,
  JIRA_SNAPSHOT_AMBER_MS,
  NIGHTLY_AMBER_MS,
  NIGHTLY_RED_MS,
  parseJiraSnapshot,
  REPO_SYNC_TABLE,
  sourcesPill,
  SWEEP_TABLE,
  sweepKey,
  type SourceEntry,
  type SourceFacts,
  type SourceId,
  type RepoSyncTone as RepoSyncToneT,
} from "./entries.ts";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const H = 3_600_000;

/** Every source set up and fresh. */
function facts(over: Partial<SourceFacts> = {}): SourceFacts {
  return {
    wiki: "w",
    workMap: { organizable: true, mapRunAt: NOW - 2 * H, lastSuccessAt: NOW - 2 * H, lastAttempt: { at: NOW - 2 * H, outcome: "ok" } },
    github: { off: null, lastAnswerAt: NOW - 10 * 60_000 },
    facts: { mtimeMs: NOW - 3 * H, writer: true, prs: 9, keys: 15, error: null },
    sweep: { off: null, runnable: true, live: null, lastSuccessAt: NOW - 3 * H, lastAttempt: { startedAt: NOW - 3 * H, finishedAt: NOW - 3 * H + 90_000, outcome: "success", pages: 14 } },
    jira: { snapshot: new Date(NOW - 5 * H).toISOString().slice(0, 19) },
    triage: { off: null, lastRun: { at: NOW - 6 * H, outcome: "ok", reason: "MODEL_OFF", cards: 4 }, nextDueAt: NOW + 17 * H },
    stale: { off: null, newestAt: NOW - 30 * H },
    muninn: { start: { known: true, commit: "e5f4123ea411", pr: 979, at: NOW - 5 * H }, line: { text: "started from #979, up to date", restart: false, readAt: NOW - 60_000 } },
    repoSync: { repo: "w", ledger: { state: "ok", syncTone: "ok", label: "in sync", lastSuccessMs: NOW - 5 * 60_000, lastRunMs: NOW - 5 * 60_000 } },
    index: { collections: ["w-wiki"] },
    ...over,
  };
}

const byId = (entries: SourceEntry[], id: SourceId) => entries.find((e) => e.id === id)!;

describe("buildSources", () => {
  test("one entry per source, in the plan's table order, each with every field", () => {
    const entries = buildSources(facts(), NOW);
    expect(entries.map((e) => e.id)).toEqual(["work-map", "github", "facts", "status-sweep", "jira", "triage", "stale", "muninn", "repo-sync", "index"]);
    for (const e of entries) {
      expect(typeof e.name).toBe("string");
      expect(typeof e.feeds).toBe("string");
      expect(typeof e.clock).toBe("string");
      expect(typeof e.atLabel).toBe("string");
      expect(typeof e.note).toBe("string");
      expect(["good", "amber", "red", "off"]).toContain(e.tone);
      expect(e.ageMs === null ? e.at === null : e.ageMs === NOW - e.at!).toBe(true);
      expect(["run", "text"]).toContain(e.refresh.kind);
    }
    // Fresh everywhere: every recorded source is good, the index has no time.
    expect(entries.filter((e) => e.tone !== "good").map((e) => e.id)).toEqual(["index"]);
    expect(byId(entries, "status-sweep").refresh).toEqual({ kind: "run", action: "status-sweep", label: "Run now" });
    expect(byId(entries, "work-map").refresh).toEqual({ kind: "run", action: "work-map", label: "Re-organize" });
    expect(byId(entries, "jira").refresh).toEqual({ kind: "text", text: "by hand: refresh huginn's Jira snapshot" });
    expect(byId(entries, "muninn").note).toBe("runs e5f4123e (#979); started from #979, up to date");
  });

  test("a source this machine does not have is off and says so, and never counts as red", () => {
    const entries = buildSources(
      facts({
        workMap: { organizable: false, reason: "WORK_MAP_WIKIS does not list w on this instance", mapRunAt: null },
        github: { off: "WORK_MAP_GH_CHECK is off", lastAnswerAt: null },
        facts: { mtimeMs: null, writer: false },
        sweep: { off: "STATUS_SWEEP_BIN is not set", runnable: false, live: null },
        jira: null,
        triage: { off: "no decision triage here: not in WORK_MAP_WIKIS", lastRun: null, nextDueAt: null },
        stale: { off: null, newestAt: null },
        muninn: { start: { known: false, reason: "this process took no boot record", at: NOW }, line: null },
        repoSync: { repo: null, ledger: null },
        index: { collections: [] },
      }),
      NOW,
    );
    for (const e of entries) {
      expect(e.tone).toBe("off");
      expect(e.at).toBeNull();
      expect(e.ageMs).toBeNull();
      expect(e.note).toMatch(/^(not set up on this machine|not recorded)/);
    }
    expect(byId(entries, "facts").note).toBe("not recorded: this wiki has no facts file");
    expect(byId(entries, "status-sweep").refresh).toEqual({ kind: "text", text: "off here: STATUS_SWEEP_BIN is not set" });
    expect(byId(entries, "repo-sync").note).toBe("not set up on this machine: SYNC_REPOS does not cover this wiki");
    expect(sourcesPill(entries)).toEqual({ tone: "off", label: "no source recorded", red: 0, amber: 0 });
  });

  test("ages turn amber and red at each budget", () => {
    const old = (ms: number) => NOW - ms;
    const entries = buildSources(
      facts({
        workMap: { organizable: true, mapRunAt: old(NIGHTLY_AMBER_MS + H), lastSuccessAt: old(NIGHTLY_AMBER_MS + H) },
        sweep: { off: null, runnable: true, live: null, lastSuccessAt: old(NIGHTLY_RED_MS + H) },
        facts: { mtimeMs: old(80 * H), writer: true },
        github: { off: null, lastAnswerAt: old(30 * H) },
        repoSync: { repo: "w", ledger: { state: "ok", syncTone: "ok", label: "in sync", lastSuccessMs: old(2 * H), lastRunMs: old(2 * H) } },
      }),
      NOW,
    );
    expect(byId(entries, "work-map").tone).toBe("amber");
    expect(byId(entries, "status-sweep").tone).toBe("red");
    expect(byId(entries, "facts").tone).toBe("red");
    // The card's check is asked again whenever the card loads: amber at most.
    expect(byId(entries, "github").tone).toBe("amber");
    expect(byId(entries, "repo-sync").tone).toBe("amber");
    // A facts file no status run here writes says so rather than «ok».
    expect(byId(buildSources(facts({ facts: { mtimeMs: old(H), writer: false } }), NOW), "facts")).toMatchObject({ tone: "good", note: "the status run does not write it here", refresh: { kind: "text", text: "by hand: the plan-status sweep with --write-facts" } });
    expect(byId(entries, "status-sweep").ageMs).toBe(NIGHTLY_RED_MS + H);
    expect(budgetText(byId(entries, "status-sweep").budget)).toBe("amber after 26 h, red after 50 h");
    expect(budgetText(byId(entries, "jira").budget)).toBe("amber after 2 d");
    expect(budgetText(byId(entries, "stale").budget)).toBe("");
  });

  test("the Jira row is the snapshot's newest issue change, named so, amber after 2 days and never red", () => {
    const at = (ms: number) => new Date(NOW - ms).toISOString().slice(0, 19);
    const jira = (snapshot: string | null) => byId(buildSources(facts({ jira: { snapshot } }), NOW), "jira");
    // The snapshot has no zone: read as this machine's local time.
    const under = jira(at(JIRA_SNAPSHOT_AMBER_MS - 15 * H).replace("T", " "));
    expect(under.atLabel).toBe("newest issue change");
    expect(under.tone).toBe("good");
    expect(under.budget).toEqual({ amberMs: JIRA_SNAPSHOT_AMBER_MS, redMs: null });
    const local = new Date(NOW - JIRA_SNAPSHOT_AMBER_MS - H);
    const pad = (n: number) => String(n).padStart(2, "0");
    const localStamp = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`;
    const over = jira(localStamp);
    expect(over.tone).toBe("amber");
    expect(over.ageMs).toBe(JIRA_SNAPSHOT_AMBER_MS + H);
    expect(jira(new Date(NOW - 40 * 24 * H).toISOString().slice(0, 19)).tone).toBe("amber");
    expect(jira(null)).toMatchObject({ tone: "off", note: "not recorded: the sweep read no Jira snapshot" });
    expect(jira("not a date")).toMatchObject({ tone: "off" });
    expect(byId(buildSources(facts({ jira: null }), NOW), "jira")).toMatchObject({ tone: "off", note: "not recorded: no status sweep result to read it from" });
    expect(parseJiraSnapshot(localStamp)).toBe(NOW - JIRA_SNAPSHOT_AMBER_MS - H);
  });

  test("a failed or partial newest run is at least amber; a run in flight is said", () => {
    const failedAfter = buildSources(
      facts({
        sweep: {
          off: null,
          runnable: true,
          live: "here",
          lastSuccessAt: NOW - 3 * H,
          lastAttempt: { startedAt: NOW - H, finishedAt: NOW - H + 1000, outcome: "failed", error: "no JSON", pages: 14, staleError: "muninn not reachable" },
        },
        workMap: { organizable: true, mapRunAt: NOW - 3 * H, lastSuccessAt: NOW - 3 * H, lastAttempt: { at: NOW - H, outcome: "failed", error: "timeout" } },
      }),
      NOW,
    );
    // This boot's flight is newer than every stored attempt: it is the newest run (fix round 2 batch 1).
    const sweep = byId(failedAfter, "status-sweep");
    expect(sweep.tone).toBe("good");
    expect(sweep.running).toBe(true);
    expect(sweep.note).toBe("a run is in flight; the Stale check could not be read: muninn not reachable");
    const notLive = byId(buildSources(facts({ sweep: { ...facts().sweep, live: null, lastSuccessAt: NOW - 3 * H, lastAttempt: { startedAt: NOW - H, finishedAt: NOW - H + 1000, outcome: "failed", error: "no JSON", pages: 14 } } }), NOW), "status-sweep");
    expect(notLive).toMatchObject({ tone: "amber", note: "the newest run failed 1 h ago: no JSON" });
    expect(byId(failedAfter, "work-map")).toMatchObject({ tone: "amber", note: "the newest run failed 1 h ago: timeout; the card shows the last good map" });
    const partial = byId(
      buildSources(facts({ sweep: { off: null, runnable: true, live: null, lastSuccessAt: NOW - H, lastAttempt: { startedAt: NOW - H, finishedAt: NOW, outcome: "partial", error: "1 search failed", pages: 3 } } }), NOW),
      "status-sweep",
    );
    expect(partial).toMatchObject({ tone: "amber", note: "partial: 1 search failed" });
    // Failed with no good run ever: a fault, amber, not an unset source.
    const never = byId(buildSources(facts({ sweep: { off: null, runnable: true, live: null, lastAttempt: { startedAt: NOW - H, finishedAt: NOW - H, outcome: "failed", error: "x", pages: 1 } } }), NOW), "status-sweep");
    expect(never).toMatchObject({ tone: "amber", at: null });
  });

  test("restart, a triage failure, a broken sync and an unreadable Stale check are amber", () => {
    const entries = buildSources(
      facts({
        muninn: { start: { known: true, commit: "abcdef123456", pr: null, at: NOW - H }, line: { text: "restart: 2 merges since start", restart: true, readAt: NOW } },
        triage: { off: null, lastRun: { at: NOW - H, outcome: "failed", reason: "no card gathered", cards: 0 }, nextDueAt: null },
        repoSync: { repo: "w", ledger: { state: "error", syncTone: "bad", label: "error", lastSuccessMs: NOW - 10 * 60_000, lastRunMs: NOW, lastError: "push refused" } },
        stale: { off: null, newestAt: null, error: "db down" },
      }),
      NOW,
    );
    expect(byId(entries, "muninn")).toMatchObject({ tone: "amber", note: "runs abcdef12; restart: 2 merges since start" });
    expect(byId(entries, "triage")).toMatchObject({ tone: "amber", note: "failed (no card gathered): 0 cards" });
    expect(byId(entries, "repo-sync")).toMatchObject({ tone: "amber", note: "error: push refused" });
    expect(byId(entries, "stale")).toMatchObject({ tone: "amber", note: "could not be read: db down" });
  });
});

describe("fix round 1 batch 2: faults vs unset sources, and clocks ahead", () => {
  test("a time more than the skew tolerance ahead of this clock is amber and never «just now»", () => {
    const ahead = byId(buildSources(facts({ github: { off: null, lastAnswerAt: NOW + 20 * 60_000 } }), NOW), "github");
    expect(ahead.tone).toBe("amber");
    expect(ahead.note).toContain("the time is 20 min ahead of this machine's clock");
    expect(ageText(ahead.ageMs!)).not.toBe("just now");
    expect(ageText(ahead.ageMs!)).toBe("20 min ahead");
    // A facts file written on the other machine, 3 h ahead: amber even though it is young.
    const facts3h = byId(buildSources(facts({ facts: { mtimeMs: NOW + 3 * H, writer: true, error: null } }), NOW), "facts");
    expect(facts3h).toMatchObject({ tone: "amber" });
    expect(facts3h.note).toContain("3 h ahead of this machine's clock");
    // Within the tolerance a small skew is still good and «just now».
    const near = byId(buildSources(facts({ github: { off: null, lastAnswerAt: NOW + 30_000 } }), NOW), "github");
    expect(near).toMatchObject({ tone: "good", note: "answering" });
    expect(ageText(near.ageMs!)).toBe("just now");
    expect(ageTone(NOW + 20 * 60_000, NOW, { amberMs: null, redMs: null })).toBe("amber");
  });

  test("no facts file is off, unless the status run writes it here and its last write failed", () => {
    expect(byId(buildSources(facts({ facts: { mtimeMs: null, writer: true, error: "EACCES" } }), NOW), "facts")).toMatchObject({
      tone: "amber",
      at: null,
      note: "the last write failed: EACCES",
    });
    expect(byId(buildSources(facts({ facts: { mtimeMs: null, writer: true, error: null } }), NOW), "facts")).toMatchObject({ tone: "off", note: "not recorded: this wiki has no facts file" });
    // Not the writer here: an error is someone else's run, so the file is simply absent.
    expect(byId(buildSources(facts({ facts: { mtimeMs: null, writer: false, error: "EACCES" } }), NOW), "facts")).toMatchObject({ tone: "off" });
  });
});

describe("fix round 1 batch 3: an unfinished status run", () => {
  const sweep = (s: Partial<SourceFacts["sweep"]>) => byId(buildSources(facts({ sweep: { off: null, runnable: true, live: null, ...s } }), NOW), "status-sweep");
  const unfinished = { startedAt: NOW - 2 * H, outcome: "aborted", pages: 0 };

  test("a first run that started and never finished is amber and says so, not «no run yet»", () => {
    expect(sweep({ lastAttempt: unfinished })).toMatchObject({ tone: "amber", at: null, note: "a run started 2 h ago and never finished" });
    expect(sweep({ lastAttempt: { ...unfinished, error: "killed" } }).note).toBe("a run started 2 h ago and never finished: killed");
    // In flight here: the same unfinished row is the live run, not a fault.
    expect(sweep({ live: "here", lastAttempt: unfinished })).toMatchObject({ tone: "off", note: "not recorded: no good run yet; a run is in flight" });
    expect(sweep({})).toMatchObject({ tone: "off", note: "not recorded: no run yet" });
  });

  test("an unfinished run after a good one is amber; in flight it is not", () => {
    const after = sweep({ lastSuccessAt: NOW - 5 * H, lastAttempt: unfinished });
    expect(after).toMatchObject({ tone: "amber", at: NOW - 5 * H, note: "the newest run started 2 h ago and never finished" });
    expect(sweep({ live: "here", lastSuccessAt: NOW - 5 * H, lastAttempt: unfinished })).toMatchObject({ tone: "good", note: "a run is in flight" });
  });
});

describe("sourcesPill", () => {
  const e = (tone: SourceEntry["tone"]) => ({ tone }) as SourceEntry;
  test("the worst entry wins; off never counts", () => {
    expect(sourcesPill([e("good"), e("off"), e("good")])).toEqual({ tone: "good", label: "sources fresh", red: 0, amber: 0 });
    expect(sourcesPill([e("good"), e("amber"), e("off")])).toEqual({ tone: "amber", label: "1 source to look at", red: 0, amber: 1 });
    expect(sourcesPill([e("amber"), e("red"), e("amber"), e("red")])).toEqual({ tone: "red", label: "2 sources out of date", red: 2, amber: 2 });
    expect(sourcesPill([e("off"), e("off")]).tone).toBe("off");
  });

  test("ageTone: no time is off; the bounds are strict", () => {
    const b = { amberMs: 10, redMs: 20 };
    expect(ageTone(null, 100, b)).toBe("off");
    expect(ageTone(90, 100, b)).toBe("good");
    expect(ageTone(89, 100, b)).toBe("amber");
    expect(ageTone(80, 100, b)).toBe("amber");
    expect(ageTone(79, 100, b)).toBe("red");
    expect(ageTone(0, 100, { amberMs: null, redMs: null })).toBe("good");
  });
});

describe("fix round 2 batch 1: the status sweep row's table, one test per row", () => {
  const SUCCESS = NOW - 3 * H;
  type Case = { attempt: Partial<SourceFacts["sweep"]>; key: string };
  const ended = (outcome: string, startedAt: number) => ({ lastAttempt: { startedAt, finishedAt: startedAt + 1000, outcome, error: "e", pages: 14 } });
  const cases = (success: boolean): Case[] => {
    const s = success ? "some" : "none";
    return [
      { key: `${s}/none`, attempt: {} },
      { key: `${s}/live-here`, attempt: { live: "here", lastAttempt: { startedAt: NOW - 60_000, outcome: "aborted", pages: 14 } } },
      { key: `${s}/live-elsewhere`, attempt: { live: "elsewhere", lastAttempt: { startedAt: NOW - 2 * 60_000, outcome: "aborted", pages: 14 } } },
      { key: `${s}/unfinished-dead`, attempt: { lastAttempt: { startedAt: NOW - 2 * H, outcome: "aborted", pages: 14, error: "killed" } } },
      ...(["success", "partial", "failed", "aborted"] as const).flatMap((o) => [
        { key: `${s}/${o}/newer`, attempt: ended(o, NOW - H) },
        // `none` has nothing to be older than; a success or partial is older only as the success itself.
        ...(success ? [{ key: `${s}/${o}/older`, attempt: ended(o, o === "success" || o === "partial" ? SUCCESS : NOW - 4 * H) }] : []),
      ]),
    ];
  };
  // [key, tone, note, running]: written from the plan's rule, not read off the table.
  const expected: Record<string, [string, string, boolean]> = {
    "none/none": ["off", "not recorded: no run yet", false],
    "none/live-here": ["off", "not recorded: no good run yet; a run is in flight", true],
    "none/live-elsewhere": ["off", "not recorded: no good run yet; a run is in flight in another process", true],
    "none/unfinished-dead": ["amber", "a run started 2 h ago and never finished: killed", false],
    "none/success/newer": ["amber", "no good run yet; the newest success: e", false],
    "none/partial/newer": ["amber", "no good run yet; the newest partial: e", false],
    "none/failed/newer": ["amber", "no good run yet; the newest failed: e", false],
    "none/aborted/newer": ["amber", "no good run yet; the newest aborted: e", false],
    "some/none": ["good", "ok", false],
    "some/live-here": ["good", "a run is in flight", true],
    "some/live-elsewhere": ["good", "a run is in flight in another process", true],
    "some/unfinished-dead": ["amber", "the newest run started 2 h ago and never finished: killed", false],
    "some/success/newer": ["good", "14 open plans", false],
    "some/success/older": ["good", "14 open plans", false],
    "some/partial/newer": ["amber", "partial: e", false],
    "some/partial/older": ["amber", "partial: e", false],
    "some/failed/newer": ["amber", "the newest run failed 1 h ago: e", false],
    "some/failed/older": ["good", "ok", false],
    "some/aborted/newer": ["amber", "the newest run was aborted 1 h ago: e", false],
    "some/aborted/older": ["good", "ok", false],
  };
  const row = (f: Partial<SourceFacts["sweep"]>) => byId(buildSources(facts({ sweep: { off: null, runnable: true, live: null, ...f } }), NOW), "status-sweep");

  for (const gate of ["on", "off"] as const) {
    for (const success of [false, true]) {
      for (const c of cases(success)) {
        test(`gate ${gate}, ${c.key}`, () => {
          const f = { ...c.attempt, ...(success ? { lastSuccessAt: SUCCESS } : {}), ...(gate === "off" ? { off: "STATUS_SWEEP_BIN is not set", runnable: false } : {}) };
          const r = row(f);
          // Gate off with no success: only a row with nothing to say is unset here (R3: off never hides a fault).
          if (gate === "off" && !success && expected[c.key]![0] === "off") {
            expect(sweepKey({ off: "x", live: null, ...f })).toBeNull();
            expect(r).toMatchObject({ tone: "off", note: "not set up on this machine: STATUS_SWEEP_BIN is not set", at: null });
            return;
          }
          expect(sweepKey({ off: gate === "off" ? "x" : null, live: null, ...f })).toBe(c.key as never);
          const [tone, note, running] = expected[c.key]!;
          expect(r).toMatchObject({ tone, note, at: success ? SUCCESS : null });
          expect(!!r.running).toBe(running);
        });
      }
    }
  }

  test("the table holds exactly the reachable keys: no none/*/older row (nothing to be older than)", () => {
    expect(Object.keys(SWEEP_TABLE).sort()).toEqual(Object.keys(expected).sort());
  });

  test("an `age+amber` row keeps the age's red; an `age` row is the age alone", () => {
    expect(row({ lastSuccessAt: NOW - NIGHTLY_RED_MS - H, ...ended("failed", NOW - H) }).tone).toBe("red");
    expect(row({ lastSuccessAt: NOW - NIGHTLY_AMBER_MS - H, ...ended("aborted", NOW - NIGHTLY_AMBER_MS - 2 * H) }).tone).toBe("amber");
    expect(row({ lastSuccessAt: NOW - NIGHTLY_RED_MS - H, live: "here" }).tone).toBe("red");
  });
});

describe("fix round 2 batch 1: the repo sync row's table, one test per row", () => {
  type Ledger = NonNullable<SourceFacts["repoSync"]["ledger"]>;
  const sync = (l: Ledger | null, repo: string | null = "w") => byId(buildSources(facts({ repoSync: { repo, ledger: l } }), NOW), "repo-sync");
  const SUCCESS = NOW - 10 * 60_000;
  const rows: [string, Ledger, string, string][] = [
    ["none/neutral", { state: "unknown", syncTone: "neutral", label: "not synced yet", lastSuccessMs: null, lastRunMs: null }, "off", "not recorded: w has not synced since this muninn started"],
    ["none/ok", { state: "deferred", syncTone: "ok", label: "deferred", lastSuccessMs: null, lastRunMs: NOW - 60_000 }, "off", "not recorded: w deferred; no good sync yet since this muninn started"],
    ["none/warn", { state: "retrying", syncTone: "warn", label: "retrying", lastSuccessMs: null, lastRunMs: NOW - 60_000, lastError: "remote moved" }, "amber", "retrying: remote moved"],
    ["none/bad", { state: "error", syncTone: "bad", label: "error", lastSuccessMs: null, lastRunMs: NOW - 60_000, lastError: "push refused" }, "amber", "error: push refused"],
    ["some/neutral", { state: "unknown", syncTone: "neutral", label: "not synced yet", lastSuccessMs: SUCCESS, lastRunMs: SUCCESS }, "good", "not synced yet"],
    ["some/ok", { state: "ok", syncTone: "ok", label: "in sync", lastSuccessMs: SUCCESS, lastRunMs: SUCCESS }, "good", "in sync"],
    ["some/warn", { state: "retrying", syncTone: "warn", label: "retrying", lastSuccessMs: SUCCESS, lastRunMs: NOW, lastError: "remote moved" }, "amber", "retrying: remote moved"],
    ["some/bad", { state: "error", syncTone: "bad", label: "error", lastSuccessMs: SUCCESS, lastRunMs: NOW, lastError: "push refused" }, "amber", "error: push refused"],
  ];
  for (const [key, l, tone, note] of rows) {
    test(key, () => {
      expect(Object.keys(REPO_SYNC_TABLE)).toContain(key);
      expect(sync(l)).toMatchObject({ tone, note, at: l.lastSuccessMs });
    });
  }
  test("the rows cover the table; age+amber keeps the age's red", () => {
    expect(rows.map((r) => r[0]).sort()).toEqual(Object.keys(REPO_SYNC_TABLE).sort());
    // An error the label already says is not said twice.
    expect(sync({ state: "blocked", syncTone: "bad", label: "blocked: no upstream", lastSuccessMs: null, lastRunMs: NOW, lastError: "no upstream" }).note).toBe("blocked: no upstream");
    expect(sync(null, null)).toMatchObject({ tone: "off", note: "not set up on this machine: SYNC_REPOS does not cover this wiki" });
    const old = NOW - 7 * H;
    expect(sync({ state: "ok", syncTone: "ok", label: "in sync", lastSuccessMs: old, lastRunMs: old }).tone).toBe("red");
    expect(sync({ state: "paused", syncTone: "warn", label: "paused", lastSuccessMs: old, lastRunMs: NOW }).tone).toBe("red");
    expect(sync({ state: "ok", syncTone: "ok", label: "in sync", lastSuccessMs: NOW - 2 * H, lastRunMs: NOW }).tone).toBe("amber");
  });
});

describe("fix round 2 batch 2: a clock ahead is the source's age only", () => {
  // An attempt time ahead of this clock is reported by no note: «just now», never «ahead».
  test("the work map's failed-run note reads «just now» for an attempt time ahead of this clock", () => {
    const wm = byId(buildSources(facts({ workMap: { organizable: true, mapRunAt: NOW - 3 * H, lastSuccessAt: NOW - 3 * H, lastAttempt: { at: NOW + 10 * 60_000, outcome: "failed", error: "boom" } } }), NOW), "work-map");
    expect(wm.note).toBe("the newest run failed just now: boom; the card shows the last good map");
  });

  test("the status sweep's attempt notes read «just now» for a start ahead of this clock", () => {
    const sweep = (s: Partial<SourceFacts["sweep"]>) => byId(buildSources(facts({ sweep: { off: null, runnable: true, live: null, ...s } }), NOW), "status-sweep");
    expect(sweep({ lastAttempt: { startedAt: NOW + 30 * 60_000, outcome: "aborted", pages: 0 } }).note).toBe("a run started just now and never finished");
    expect(sweep({ lastSuccessAt: NOW - 5 * H, lastAttempt: { startedAt: NOW + 30 * 60_000, finishedAt: NOW + 31 * 60_000, outcome: "failed", error: "x", pages: 1 } }).note).toBe("the newest run failed just now: x");
  });

  test("ageText's skew boundary: at the tolerance and just under read «just now», just over reads ahead", () => {
    expect(ageText(-CLOCK_SKEW_TOLERANCE_MS)).toBe("just now");
    expect(ageText(-(CLOCK_SKEW_TOLERANCE_MS - 1))).toBe("just now");
    expect(ageText(-(CLOCK_SKEW_TOLERANCE_MS + 1))).toBe("2 min ahead");
  });

  test("entry()'s tone at the skew boundary: good at and under the tolerance, amber with the note just over", () => {
    const gh = (at: number) => byId(buildSources(facts({ github: { off: null, lastAnswerAt: at } }), NOW), "github");
    expect(gh(NOW + CLOCK_SKEW_TOLERANCE_MS)).toMatchObject({ tone: "good", note: "answering" });
    expect(gh(NOW + CLOCK_SKEW_TOLERANCE_MS - 1)).toMatchObject({ tone: "good", note: "answering" });
    expect(gh(NOW + CLOCK_SKEW_TOLERANCE_MS + 1)).toMatchObject({ tone: "amber", note: "answering; the time is 2 min ahead of this machine's clock" });
  });

  test("a muninn start ahead of this clock is amber with the ahead note, though its own tone is good", () => {
    const m = byId(buildSources(facts({ muninn: { start: { known: true, commit: "e5f4123ea411", pr: 979, at: NOW + 10 * 60_000 }, line: { text: "up to date", restart: false, readAt: NOW } } }), NOW), "muninn");
    expect(m).toMatchObject({ tone: "amber", note: "runs e5f4123e (#979); up to date; the time is 10 min ahead of this machine's clock" });
  });
});

describe("fix round 3: every cell of both tables against the plan's rules R1-R4", () => {
  // R1: no time → «not recorded»/«not set up», tone off, unless a fault. R2: a fault is at least amber.
  // R3: off never hides a fault. R4: a time → its age tone, worsened to amber by a fault.
  const breaks = (e: SourceEntry, fault: boolean): string[] => {
    const out: string[] = [];
    if (fault && e.tone !== "amber" && e.tone !== "red") out.push(`R2: fault reads ${e.tone}`);
    if (!fault && e.at === null && (e.tone !== "off" || !/^not (recorded|set up)/.test(e.note))) out.push(`R1: no time reads ${e.tone} «${e.note}»`);
    if (e.at !== null) {
      const age = ageTone(e.at, NOW, e.budget);
      const want = fault ? (age === "red" ? "red" : "amber") : age;
      if (e.tone !== want) out.push(`R4: ${e.tone}, want ${want}`);
    }
    return out;
  };
  // `success/newer` is a store that contradicts itself (record() sets the last success to a success's start):
  // a fault with no success to show, and only a newer success beside a shown one.
  const SWEEP_FAULT = (state: string, success: boolean) => ["unfinished-dead", "partial/newer", "partial/older", "failed/newer", "aborted/newer"].includes(state) || (!success && state === "success/newer");
  const ended = (outcome: string, startedAt: number) => ({ startedAt, finishedAt: startedAt + 1000, outcome, pages: 2, error: "e" });

  test("the status sweep row: every reachable cell, gate on and off, fresh and past both budgets", () => {
    const wrong: string[] = [];
    for (const success of [undefined, NOW - 3 * H, NOW - NIGHTLY_RED_MS - H]) {
      const attempts: [string, Partial<SourceFacts["sweep"]>][] = [
        ["none", {}],
        ["live-here", { live: "here", lastAttempt: { startedAt: NOW - 60_000, outcome: "aborted", pages: 2 } }],
        ["live-elsewhere", { live: "elsewhere", lastAttempt: { startedAt: NOW - 60_000, outcome: "aborted", pages: 2 } }],
        ["unfinished-dead", { lastAttempt: { startedAt: NOW - 2 * H, outcome: "aborted", pages: 2 } }],
        ...(["success", "partial", "failed", "aborted"] as const).flatMap((o): [string, Partial<SourceFacts["sweep"]>][] => [
          [`${o}/newer`, { lastAttempt: ended(o, NOW - H) }],
          ...(success !== undefined ? ([[`${o}/older`, { lastAttempt: ended(o, success - (o === "success" || o === "partial" ? 0 : H)) }]] as [string, Partial<SourceFacts["sweep"]>][]) : []),
        ]),
      ];
      for (const off of [null, "STATUS_SWEEP_BIN is not set"]) {
        for (const [state, f] of attempts) {
          const e = byId(buildSources(facts({ sweep: { off, runnable: !off, live: null, ...f, ...(success !== undefined ? { lastSuccessAt: success } : {}) } }), NOW), "status-sweep");
          for (const b of breaks(e, SWEEP_FAULT(state, success !== undefined))) wrong.push(`success=${success !== undefined} off=${!!off} ${state}: ${b}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  test("the repo sync row: every SyncState the ledger can hold, with and without a success", () => {
    type Ledger = NonNullable<SourceFacts["repoSync"]["ledger"]>;
    // [state, syncTone] pairs syncTone gives (src/sync/decide.ts); `running` is never recorded and `unknown` never has a success.
    const pairs: [string, RepoSyncToneT][] = [["unknown", "neutral"], ["ok", "ok"], ["status-only", "ok"], ["deferred", "ok"], ["transient", "ok"], ["deferred", "warn"], ["paused", "warn"], ["retrying", "warn"], ["blocked", "bad"], ["error", "bad"]];
    const wrong: string[] = [];
    for (const success of [null, NOW - 10 * 60_000, NOW - 7 * H]) {
      for (const [state, tone] of pairs) {
        if (state === "unknown" && success !== null) continue;
        // ok and status-only set the last success (recordLedger): never without one.
        if ((state === "ok" || state === "status-only") && success === null) continue;
        const l: Ledger = { state, syncTone: tone, label: state, lastSuccessMs: success, lastRunMs: state === "unknown" ? null : NOW - 60_000 };
        const e = byId(buildSources(facts({ repoSync: { repo: "w", ledger: l } }), NOW), "repo-sync");
        for (const b of breaks(e, tone === "warn" || tone === "bad")) wrong.push(`success=${success} ${state}/${tone}: ${b}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a sync that has run but never succeeded is off and not recorded, and alone never makes the pill fresh", () => {
    for (const state of ["deferred", "transient"]) {
      const f = facts({ repoSync: { repo: "w", ledger: { state, syncTone: "ok", label: state === "transient" ? "busy: index.lock" : state, lastSuccessMs: null, lastRunMs: NOW - 60_000 } } });
      const e = byId(buildSources(f, NOW), "repo-sync");
      expect(e).toMatchObject({ tone: "off", at: null, note: `not recorded: w ${state === "transient" ? "busy: index.lock" : state}; no good sync yet since this muninn started` });
      const onlyIt = buildSources(f, NOW).map((x) => (x.id === "repo-sync" ? x : { ...x, tone: "off" as const }));
      expect(sourcesPill(onlyIt)).toMatchObject({ tone: "off", label: "no source recorded" });
    }
  });

  test("gate off with no success: a stored fault still reads amber with its note; nothing stored reads not set up", () => {
    const off = { off: "STATUS_SWEEP_WIKIS does not list this wiki", runnable: false, live: null } as const;
    const row = (f: Partial<SourceFacts["sweep"]>) => byId(buildSources(facts({ sweep: { ...off, ...f } }), NOW), "status-sweep");
    expect(row({ lastAttempt: ended("failed", NOW - H) })).toMatchObject({ tone: "amber", at: null, note: "no good run yet; the newest failed: e", refresh: { kind: "text", text: "off here: STATUS_SWEEP_WIKIS does not list this wiki" } });
    expect(row({ lastAttempt: { startedAt: NOW - 2 * H, outcome: "aborted", pages: 2 } })).toMatchObject({ tone: "amber", note: "a run started 2 h ago and never finished" });
    expect(row({})).toMatchObject({ tone: "off", note: "not set up on this machine: STATUS_SWEEP_WIKIS does not list this wiki" });
    expect(row({ live: "elsewhere", lastAttempt: { startedAt: NOW - 60_000, outcome: "aborted", pages: 2 } })).toMatchObject({ tone: "off", note: "not set up on this machine: STATUS_SWEEP_WIKIS does not list this wiki" });
  });
});

test("a run record that could not be read is amber beside what is known, red when that is old enough, and promises no run where the sweep is off", () => {
  const sweep = (over: Partial<SourceFacts["sweep"]>) => byId(buildSources(facts({ sweep: { off: null, runnable: true, live: null, fault: "the file is not JSON", ...over } }), NOW), "status-sweep");
  const next = "the run record could not be read: the file is not JSON; the next run writes it again";
  expect(sweep({})).toMatchObject({ tone: "amber", at: null, note: next });
  expect(sweep({ lastSuccessAt: NOW - 3 * H })).toMatchObject({ tone: "amber", at: NOW - 3 * H, note: next });
  expect(sweep({ lastSuccessAt: NOW - NIGHTLY_RED_MS - H }).tone).toBe("red");
  expect(sweep({ off: "STATUS_SWEEP_BIN is not set", runnable: false })).toMatchObject({ tone: "amber", note: "the run record could not be read: the file is not JSON" });
});
