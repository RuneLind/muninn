/**
 * A sweep whose GitHub lookups failed, end to end but for GitHub: the real run, store, list and
 * verdicts over a child that prints what `sweep.ts` prints when `gh pr view` fails. No row with an
 * unanswered lookup says «nothing behind» or «Quiet», a bare `#n` included; the other rows stand.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { statusListFor, type PlanStatusDeps } from "../../dashboard/routes/wiki-plan-status.ts";
import { statusTabHtml } from "../../dashboard/views/components/wiki-status-tab.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { getWikiIndex } from "../store.ts";
import { nothingBehind } from "./nothing-behind.ts";
import { contentHash } from "./page-hash.ts";
import { __resetStatusSweepRunsForTest, startStatusSweepRun, type StatusSweepDeps } from "./run.ts";
import { fileStatusSweepStore } from "./state.ts";
import type { StatusSweepAttempt } from "./state.ts";
import { lastFailureOf } from "./status-row.ts";
import { statusFactsText } from "./status-facts.ts";

const NOW = Date.parse("2026-12-20T09:00:00Z");
const TLS = 'gh pr view failed: Post "https://api.github.com/graphql": net/http: TLS handshake timeout';
const NONE = "gh pr view failed: GraphQL: Could not resolve to a PullRequest with the number of 11. (repository.pullRequest)";
const page = (title: string, date: string, body: string, fm = "") => `---\ntitle: ${title}\nplan_status: in-flight\nstatus_date: ${date}\nrepos: [example/app]\n${fm}---\n\n# ${title}\n\n${body}\n`;
/** `old-*` are past Quiet's 30 days; `new-*` would read «nothing behind». */
const PAGES: Record<string, string> = {
  "plans/old-named.mdx": page("Old named", "2026-10-01", "app #21 is under way."),
  "plans/new-named.mdx": page("New named", "2026-12-18", "app #21 is under way."),
  "plans/old-bare.mdx": page("Old bare", "2026-10-01", "The change is in #310."),
  "plans/new-bare.mdx": page("New bare", "2026-12-18", "The change is in #310."),
  "plans/new-gone.mdx": page("New gone", "2026-12-18", "app #11 was never a PR."),
  "plans/old-release.mdx": page("Old release", "2026-10-01", "app #23 er merget, ikke i prod."),
  "plans/new-release.mdx": page("New release", "2026-12-18", "app #23 er merget, ikke i prod."),
  // `status_date` as «Still right» writes it, and a note about another repo's PR of the same number.
  "plans/new-today.mdx": page("New today", "2026-12-20", "app #21 is under way.", 'status_note: "tool #21 er i prod"\n'),
  "plans/old-clean.mdx": page("Old clean", "2026-10-01", "app #22 landed."),
  "plans/new-clean.mdx": page("New clean", "2026-12-18", "app #22 landed."),
};

afterEach(() => __resetStatusSweepRunsForTest());

/** Each sweep an hour after the one before. */
let clockAt = NOW;
type Failure = { id: string; failure: string };
/** What the child prints: `lookups` by page, and the run's own list, which holds no bare `#n`. */
function printed(lookups: Record<string, Failure[]> | null, missing: Failure[], answered = true): string {
  const merged = (number: number) => ({ repo: "example/app", number, state: "MERGED", mergedAt: "2026-09-01T10:00:00Z", title: "Landed", url: null, inProd: null });
  return JSON.stringify({
    version: 1,
    meta: { checkedAt: "2026-12-20 09:00", jiraSnapshot: "none", facts: { error: null, kept: [], missing, searched: [], searchFailures: {} }, stale: { error: "muninn not reachable" } },
    report: Object.entries(PAGES).map(([rel, text]) => ({
      page: rel,
      contentHash: contentHash(text),
      jira: [],
      prs: !answered ? [] : rel.includes("clean") ? [merged(22)] : rel.includes("release") ? [merged(23)] : [],
      untracked: [],
      flags: [],
      ...(rel.includes("today") ? { status_note: "tool #21 er i prod" } : {}),
      ...(lookups ? { failedLookups: lookups[rel] ?? [] } : {}),
    })),
  });
}

async function sweep(stdout: string, dir = testTempDirSync(path.join(tmpdir(), "sweep-lookups-"))) {
  const root = path.join(dir, "wiki");
  mkdirSync(path.join(root, "plans"), { recursive: true });
  for (const [rel, text] of Object.entries(PAGES)) writeFileSync(path.join(root, rel), text);
  writeFileSync(path.join(root, ".wiki-reader.json"), JSON.stringify({ prGrammar: { owner: "example", aliases: { app: "app", tool: "tool" } } }));
  const bin = path.join(dir, "sweep.ts");
  writeFileSync(path.join(dir, "out.json"), stdout);
  writeFileSync(bin, `process.stdout.write(await Bun.file(${JSON.stringify(path.join(dir, "out.json"))}).text());`);
  const entry = { name: "w", root, source: "extra" } as WikiRegistryEntry;
  const store = fileStatusSweepStore(path.join(dir, "state"));
  let clock = (clockAt += 3_600_000);
  const deps: StatusSweepDeps = {
    config: { bin, wikis: ["w"], profile: "default", schedulerEnabled: true, hour: 5, port: 3010, host: undefined, jiraDir: null },
    now: () => clock,
    registry: () => [entry],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    binExists: () => true,
    openPlans: async () => Object.keys(PAGES),
    store,
    sleep: async (ms) => void (clock += ms),
  };
  const started = startStatusSweepRun("w", deps);
  if ("busy" in started) throw new Error("busy");
  const res = await started.flight.promise;
  __resetStatusSweepRunsForTest();
  const body = (await statusListFor(entry, {
    now: () => NOW,
    index: (r: string) => getWikiIndex({ root: r }),
    sweepResult: (w: string) => store.readResult(w),
    sweepState: (w: string) => store.read(w),
    prodClaimWikis: () => ["w"],
    lineBehindWikis: () => ["w"],
    readFile: (abs: string) => Bun.file(abs).text(),
  } as unknown as PlanStatusDeps))!;
  const row = (name: string) => body.rows.find((r) => r.relPath === `plans/${name}.mdx`)!;
  const quiet = (name: string) => nothingBehind(row(name)) || row(name).verdicts.some((v) => v.id === "quiet");
  return { res, body, row, quiet, dir, result: await store.readResult("w"), state: await store.read("w") };
}

const named: Failure = { id: "example/app#21", failure: TLS };
const bare: Failure = { id: "example/app#310", failure: TLS };
const gone: Failure = { id: "example/app#11", failure: NONE };
const BY_PAGE = { "plans/old-named.mdx": [named], "plans/new-named.mdx": [named], "plans/old-bare.mdx": [bare], "plans/new-bare.mdx": [bare], "plans/new-gone.mdx": [gone] };

describe("a sweep with failed GitHub lookups", () => {
  test("a failed lookup, by repo or as a bare #n, gives its rows no quiet verdict; the other rows keep theirs", async () => {
    const s = await sweep(printed(BY_PAGE, [named, gone]));
    for (const p of ["old-named", "new-named", "old-bare", "new-bare"]) expect([p, s.quiet(p)]).toEqual([p, false]);
    // The controls: the same pages with their PR read, and a reference GitHub says is no PR.
    for (const p of ["old-clean", "new-clean", "new-gone"]) expect([p, s.quiet(p)]).toEqual([p, true]);
    expect(s.row("new-bare").notChecked).toEqual(["example/app#310"]);
    expect(s.row("new-gone").notChecked).toEqual([]);
    expect(s.row("new-named").unknown.map((v) => [v.id, v.reason])).toEqual([
      ["line-behind", "the lookup of app#21 failed, so its state is not known"],
      ["facts-moved", "the lookup of app#21 failed, so its state is not known"],
    ]);
    const html = statusTabHtml(s.body, { runs: {}, open: new Set(), readonly: false, askOff: false }, false, (rel) => rel);
    expect(html.match(/not checked: app#310/g)).toHaveLength(2);
  });

  test("a failed release lookup, on a line that says «ikke i prod», gives no quiet verdict and is not «not checked»", async () => {
    const lost: Failure = { id: "example/app#23", failure: "release list for example/app failed" };
    const s = await sweep(printed({ "plans/old-release.mdx": [lost], "plans/new-release.mdx": [lost] }, [lost]));
    for (const p of ["old-release", "new-release"]) expect([p, s.quiet(p), s.row(p).notChecked]).toEqual([p, false, []]);
    expect(s.row("new-release").unknown.map((v) => v.id)).toEqual(["line-behind"]);
    const html = statusTabHtml(s.body, { runs: {}, open: new Set(), readonly: false, askOff: false }, false, (rel) => rel);
    expect(html.match(/release not known: app#23/g)).toHaveLength(2);
    expect(html).not.toContain("not checked:");
    // Control: the release list answered.
    expect((await sweep(printed({}, []))).quiet("new-release")).toBe(true);
  });

  test("the list and the Discuss facts know the sweep's day and the wiki's repo names", async () => {
    const rel = "plans/new-today.mdx";
    const s = await sweep(printed({ [rel]: [named] }, [named]));
    expect(s.row("new-today").unknown.map((v) => v.id)).toEqual(["line-behind"]);
    expect([s.row("new-today").notChecked, s.quiet("new-today")]).toEqual([["example/app#21"], false]);
    const text = statusFactsText({ wiki: "w", relPath: rel, title: "New today", text: PAGES[rel]!, result: s.result, ctx: { jiraOn: false, prodClaimOn: true, lineBehindOn: true, today: "2026-12-20" }, runOff: null, prGrammar: { owner: "example", aliases: { tool: "tool" }, noProd: [] } });
    expect(text).toContain("- A line is behind: the lookup of app#21 failed");
    expect(text).not.toContain("- Facts moved:");
    expect(text).not.toContain("- Prod claim to check:");
  });

  test("the run is partial and says so: one dead lookup does not fail it, and a PR that does not exist is no failure", async () => {
    const one = await sweep(printed({ "plans/new-bare.mdx": [bare] }, []));
    expect(one.res.outcome).toBe("partial");
    expect(one.state!.attempts[0]!.error).toBe(`1 PR lookup failed to answer, first example/app#310: ${TLS}`);
    expect((await sweep(printed({ "plans/new-gone.mdx": [gone] }, [gone]))).res.outcome).toBe("success");
  });

  test("one dead lookup in a sweep that read no other PR is partial too, not a failed run", async () => {
    const s = await sweep(printed({ "plans/new-named.mdx": [named] }, [named], false));
    expect(s.res.outcome).toBe("partial");
    expect(s.quiet("new-named")).toBe(false);
  });

  test("a sweep GitHub answered in part, with a PR or with «no such PR», is partial, not an outage", async () => {
    const two = { "plans/new-named.mdx": [named], "plans/new-bare.mdx": [bare] };
    expect((await sweep(printed(two, [], true))).res.outcome).toBe("partial");
    expect((await sweep(printed({ ...two, "plans/new-gone.mdx": [gone] }, [], false))).res.outcome).toBe("partial");
  });

  test("a result from a script that keeps no lookups by page: a named PR is matched from the run's list", async () => {
    const s = await sweep(printed(null, [named, gone]));
    for (const p of ["old-named", "new-named"]) expect([p, s.quiet(p)]).toEqual([p, false]);
    for (const p of ["old-clean", "new-clean", "new-gone"]) expect([p, s.quiet(p)]).toEqual([p, true]);
  });

  test("GitHub down for the whole sweep: the run fails, and the last good result stays", async () => {
    const good = await sweep(printed({}, []));
    expect(good.res.outcome).toBe("success");
    const down = await sweep(printed({ ...BY_PAGE, "plans/new-gone.mdx": [] }, [named], false), good.dir);
    expect(down.res.outcome).toBe("failed");
    expect(down.state!.attempts[0]).toMatchObject({ outcome: "failed", error: `GitHub answered none of the 2 PR lookups, first example/app#21: ${TLS}` });
    expect(down.result).toEqual(good.result);
    expect(good.body.lastFailure).toBeUndefined();
    expect(down.body.lastFailure).toMatchObject({ slept: false, error: expect.stringContaining("GitHub answered none") });
    expect(lastFailureOf({ wiki: "w", attempts: [{ startedAt: NOW, finishedAt: NOW + 1, outcome: "failed", slept: true, pages: 1 }] })).toEqual({ startedAt: "2026-12-20 09:00", error: "no message", slept: true });
  });

  test("the newest finished sweep's failure stays on the tab past an aborted start, and a success or partial run after it hides it", async () => {
    const at = (n: number, a: Partial<StatusSweepAttempt>): StatusSweepAttempt => ({ startedAt: NOW + n * 60_000, finishedAt: NOW + n * 60_000 + 1, outcome: "aborted", pages: 1, ...a });
    const failed = at(0, { outcome: "failed", error: "boom" });
    const shown = { startedAt: "2026-12-20 09:00", error: "boom", slept: false };
    // A start in flight, or killed with no end, has no `finishedAt`; one a later run ended has.
    const started = at(40, { finishedAt: undefined });
    const ended = at(20, { error: "left running by an earlier boot; its process group was killed" });
    const of = (...attempts: StatusSweepAttempt[]) => lastFailureOf({ wiki: "w", attempts });
    expect(of(started, failed)).toEqual(shown);
    expect(of(started, ended, failed)).toEqual(shown);
    for (const outcome of ["success", "partial"] as const) expect([outcome, of(started, at(10, { outcome }), failed)]).toEqual([outcome, undefined]);
    expect(of(started)).toBeUndefined();
  });

  test("the Discuss facts name the bare PR whose lookup failed, and do not say nothing is behind", async () => {
    const s = await sweep(printed(BY_PAGE, [named, gone]));
    const rel = "plans/new-bare.mdx";
    const text = statusFactsText({ wiki: "w", relPath: rel, title: "New bare", text: PAGES[rel]!, result: s.result, ctx: { jiraOn: false, prodClaimOn: false, lineBehindOn: true, today: "2026-12-20" }, runOff: null, prGrammar: { owner: "example", aliases: {}, noProd: [] } });
    expect(text).toContain("- example/app#310: named by the page, lookup failed to answer, state unknown");
    expect(text).not.toContain("(nothing behind)");
  });

  test("the Discuss facts write out what was not checked and what release is not known, also with no verdict undecided", async () => {
    const rel = "plans/new-release.mdx";
    const off = { jiraOn: false, prodClaimOn: false, lineBehindOn: false, today: "2026-12-20" };
    const facts = async (lost: Failure[]) => {
      const s = await sweep(printed({ [rel]: lost }, lost));
      return statusFactsText({ wiki: "w", relPath: rel, title: "New release", text: PAGES[rel]!, result: s.result, ctx: off, runOff: null, prGrammar: { owner: "example", aliases: { app: "app" }, noProd: [] } });
    };
    const release: Failure = { id: "example/app#23", failure: "release list for example/app failed" };
    const releaseWords = "the release lookup of app#23 failed, so whether it is in prod is not known.";
    expect(await facts([release])).toContain(`the Status tab does not say nothing is behind:\nNot known: ${releaseWords}\n`);
    expect(await facts([named, release])).toContain(`Not known: the lookup of app#21 failed, so its state is not known; ${releaseWords}\n`);
    expect(await facts([])).not.toContain("Not known:");
  });
});
