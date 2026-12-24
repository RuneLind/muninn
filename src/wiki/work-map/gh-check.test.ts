/**
 * The GitHub check against real temp wikis read through the real index, with a
 * stubbed `gh`. Repo names are made up.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { getWikiIndex, readWikiPage } from "../store.ts";
import { needGhMarks } from "../../dashboard/views/components/wiki-work-card.ts";
import {
  __resetGhCheckForTest,
  askPrsInBackground,
  cachedPrFacts,
  cardCheckCacheView,
  checkWorkMapPrs,
  GH_PRS_PER_HOUR,
  GH_PRS_PER_QUERY,
  GH_QUERIES_AT_ONCE,
  GH_STATE_TTL_MS,
  ghCheckDisabled,
  ghQueryArgs,
  isLiveCheckPage,
  prsRefsOf,
  readGhAnswer,
  spawnGhRunner,
  type GhCheckDeps,
  type GhResult,
  type GhRunner,
} from "./gh-check.ts";
import type { WorkMap } from "./schema.ts";
import { buildSources, type SourceFacts } from "../sources/entries.ts";
import * as ghCheck from "./gh-check.ts";

/** Waits for the flight that asks for the pages' `prs:`, which the card's request starts and does not wait for.
 *  Through the namespace, so the file still loads on a tree without the hook. */
const pagePrsSettled = (name = "w"): Promise<void> => (ghCheck as { __pagePrsSettledForTest?: (wiki: string) => Promise<void> }).__pagePrsSettledForTest?.(name) ?? Promise.resolve();

afterEach(() => __resetGhCheckForTest());

const url = (repo: string, n: number) => `[#${n}](https://github.com/${repo}/pull/${n})`;
const WIDGETS = "acme/widgets";
const GEARS = "acme/gears";
const AT = 1_800_000_000_000;

function wiki(pages: Record<string, string>): string {
  const root = testTempDirSync(path.join(tmpdir(), "gh-check-"));
  mkdirSync(path.join(root, "plans"), { recursive: true });
  for (const [rel, text] of Object.entries(pages)) writeFileSync(path.join(root, rel), text);
  return root;
}

const page = (status: string, rows: string[][], extra = "", header = ["PR", "What", "State", "Depends on"]) =>
  `---\ntitle: A plan\nplan_status: ${status}\n${extra}---\n\n**PR ledger.**\n\n| ${header.join(" | ")} |\n|${header.map(() => "---").join("|")}|\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}\n`;

function map(needsYou: { title: string; action?: string; pages: string[]; kind?: string }[] = []): WorkMap {
  return {
    version: 1,
    wiki: "w",
    runAtMs: AT,
    model: "m",
    coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, logEntriesInWindow: 0, digestChars: 0, warnings: [] },
    summary: "",
    needsYou: needsYou.map((n) => ({ kind: "followup", why: "", action: "", ...n })),
    themes: [],
    efforts: [],
    loose: [],
  } as unknown as WorkMap;
}

type Pr = { state: "OPEN" | "MERGED" | "CLOSED"; mergedAt?: string };

/** A `gh` that answers from a table, keyed `owner/repo#n`; a miss is NOT_FOUND with exit 1, as the real one. */
function stubGh(table: Record<string, Pr>, calls: string[][] = []): GhRunner {
  return async (args) => {
    calls.push(args);
    const owner = args.find((a) => a.startsWith("owner="))!.slice(6);
    const repo = args.find((a) => a.startsWith("repo="))!.slice(5);
    const q = args.find((a) => a.startsWith("query="))!;
    const fields: Record<string, unknown> = {};
    const errors: unknown[] = [];
    for (const m of q.matchAll(/pullRequest\(number:(\d+)\)/g)) {
      const pr = table[`${owner}/${repo}#${m[1]}`];
      fields[`p${m[1]}`] = pr ? { state: pr.state, mergedAt: pr.mergedAt ?? null } : null;
      if (!pr) errors.push({ type: "NOT_FOUND", path: ["repository", `p${m[1]}`], message: "Could not resolve" });
    }
    return { exitCode: errors.length ? 1 : 0, stdout: JSON.stringify({ data: { repository: fields }, ...(errors.length ? { errors } : {}) }), stderr: errors.length ? "gh: Could not resolve" : "" };
  };
}

function deps(runGh: GhRunner, over: Partial<GhCheckDeps> = {}): GhCheckDeps {
  return { index: (root) => getWikiIndex({ root, refresh: true }), readBody: readWikiPage, runGh, disabled: () => false, ...over };
}

const run = (root: string, d: GhCheckDeps, m: WorkMap = map(), now: () => number = () => AT) => checkWorkMapPrs({ wiki: "w", root, map: m }, d, now);

const MERGED_AT = "2026-10-29T08:44:22Z";

describe("the rows", () => {
  const root = () =>
    wiki({
      "plans/alpha.mdx": page("in-flight", [
        [url(WIDGETS, 1), "merged on GitHub", "open", ""],
        [url(WIDGETS, 2), "closed on GitHub", "planned", ""],
        [url(WIDGETS, 3), "still open", "open", ""],
        [url(WIDGETS, 4), "GitHub does not know it", "not started", ""],
        [url(WIDGETS, 5), "merged both ways", "merged", ""],
        ["7", "depends on a merged PR", "open", url(WIDGETS, 1)],
        ["PR #8", "a bare number", "open", ""],
        [url(WIDGETS, 9), "MEL-1 owned elsewhere", "[[owner]]", ""],
      ]),
      "plans/owner.mdx": "---\ntitle: Owner\nowns: [MEL-1]\n---\n\nBody.\n",
    });
  const table = { [`${WIDGETS}#1`]: { state: "MERGED", mergedAt: MERGED_AT }, [`${WIDGETS}#2`]: { state: "CLOSED" }, [`${WIDGETS}#3`]: { state: "OPEN" }, [`${WIDGETS}#5`]: { state: "MERGED", mergedAt: MERGED_AT } } as Record<string, Pr>;

  test("an owner or repo with a leading dash is never passed to gh and the row is unlinked", async () => {
    const r = wiki({ "plans/a.mdx": page("ready", [[`[#1](https://github.com/-x/widgets/pull/1)`, "x", "open", ""]]) });
    const calls: string[][] = [];
    const body = await run(r, deps(stubGh({}, calls)));
    expect(body.unlinked).toBe(1);
    expect(calls).toEqual([]);
  });
});

describe("the lookups", () => {
  test("one query per repo per 50 PRs, four at a time, arguments as an array", async () => {
    const rows = Array.from({ length: GH_PRS_PER_QUERY + 1 }, (_, i) => [url(WIDGETS, i + 1), "x", "open", ""]);
    const r = wiki({ "plans/a.mdx": page("ready", [...rows, [url(GEARS, 1), "x", "open", ""]]) });
    const calls: string[][] = [];
    await run(r, deps(stubGh({}, calls)));
    expect(calls.length).toBe(3);
    expect(calls.every((c) => c[0] === "api" && c[1] === "graphql")).toBe(true);
    expect(calls.map((c) => [...c.join(" ").matchAll(/number:/g)].length).sort((a, b) => a - b)).toEqual([1, 1, GH_PRS_PER_QUERY]);

    let running = 0;
    let peak = 0;
    const slow: GhRunner = async (args) => {
      peak = Math.max(peak, ++running);
      await Bun.sleep(5);
      running--;
      return stubGh({})(args);
    };
    const many = Array.from({ length: GH_PRS_PER_QUERY * (GH_QUERIES_AT_ONCE + 3) }, (_, i) => [url(WIDGETS, i + 1), "x", "open", ""]);
    __resetGhCheckForTest();
    await run(wiki({ "plans/a.mdx": page("ready", many) }), deps(slow));
    expect(peak).toBe(GH_QUERIES_AT_ONCE);
  });

  test("the slug travels in variables, so it can break out of nothing", () => {
    expect(ghQueryArgs("acme/widgets", [1, 2])).toEqual([
      "api",
      "graphql",
      "-f",
      "query=query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){p1:pullRequest(number:1){state mergedAt} p2:pullRequest(number:2){state mergedAt}}}",
      "-f",
      "owner=acme",
      "-f",
      "repo=widgets",
    ]);
  });

  test("past the hourly cap the rest count as unchecked, and a second request asks nothing more", async () => {
    const rows = Array.from({ length: GH_PRS_PER_HOUR + 1 }, (_, i) => [url(WIDGETS, i + 1), "x", "open", ""]);
    const table = Object.fromEntries(rows.map((_, i) => [`${WIDGETS}#${i + 1}`, { state: "OPEN" } as Pr]));
    const r = wiki({ "plans/a.mdx": page("ready", rows) });
    const calls: string[][] = [];
    const first = await run(r, deps(stubGh(table, calls)));
    expect([first.checked, first.unchecked]).toEqual([GH_PRS_PER_HOUR, 1]);
    const n = calls.length;
    const second = await run(r, deps(stubGh(table, calls)));
    expect(calls.length).toBe(n);
    expect(second.unchecked).toBe(1);
    // An hour on the budget is back, and the states are due again.
    const later = await run(r, deps(stubGh(table, calls)), map(), () => AT + GH_STATE_TTL_MS);
    expect(calls.length).toBeGreaterThan(n);
    expect(later.checked).toBe(GH_PRS_PER_HOUR);
  });
});

describe("the cache", () => {
  const one = () => wiki({ "plans/a.mdx": page("ready", [[url(WIDGETS, 1), "x", "open", ""]]) });
  const merged = { [`${WIDGETS}#1`]: { state: "MERGED", mergedAt: MERGED_AT } } as Record<string, Pr>;

  test("two concurrent cold calls share one lookup", async () => {
    const r = one();
    const calls: string[][] = [];
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const d = deps(async (args) => {
      await gate;
      return stubGh(merged, calls)(args);
    });
    const both = Promise.all([run(r, d), run(r, d)]);
    // Held, so a second lookup could only come from a missing single-flight.
    await Bun.sleep(100);
    release();
    const [a, b] = await both;
    expect(calls.length).toBe(1);
    expect(a.checked).toBe(1);
    expect(b.checked).toBe(1);
  });

  test("a failed flight is not asked again by the call that joined it", async () => {
    const r = one();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const d = deps(async () => {
      calls++;
      await gate;
      return { exitCode: 2, stdout: "", stderr: "" };
    });
    const both = Promise.all([run(r, d), run(r, d)]);
    // Long enough for both calls to read the pages and meet at the flight.
    await Bun.sleep(100);
    release();
    const [a, b] = await both;
    expect(calls).toBe(1);
    expect([a.unchecked, b.unchecked]).toEqual([1, 1]);
  });

  test("a state under an hour is served without a spawn", async () => {
    const r = one();
    const calls: string[][] = [];
    await run(r, deps(stubGh(merged, calls)));
    const body = await run(r, deps(stubGh(merged, calls)), map(), () => AT + GH_STATE_TTL_MS - 1);
    expect(calls.length).toBe(1);
    expect(body.checked).toBe(1);
  });

  test("past the hour a request waits for the refresh and gets the new state", async () => {
    const r = one();
    await run(r, deps(stubGh({ [`${WIDGETS}#1`]: { state: "OPEN" } })));
    const body = await run(r, deps(stubGh(merged)), map(), () => AT + GH_STATE_TTL_MS);
    expect(body.refreshing).toBeUndefined();
    expect(body.contradictions.length).toBe(1);
  });

  test("past the hour a refresh that outlasts the wait returns the old state with refreshing", async () => {
    const r = one();
    await run(r, deps(stubGh({ [`${WIDGETS}#1`]: { state: "OPEN" } })));
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const later = () => AT + GH_STATE_TTL_MS;
    const slow = deps(
      async (args) => {
        await gate;
        return stubGh(merged)(args);
      },
      { refreshWaitMs: 10 },
    );
    const waited = await run(r, slow, map(), later);
    expect(waited.refreshing).toBe(true);
    expect(waited.prs[`${WIDGETS}#1`]!.state).toBe("OPEN");
    expect(waited.contradictions).toEqual([]);
    release();
    await Bun.sleep(5);
    const after = await run(r, slow, map(), later);
    expect(after.refreshing).toBeUndefined();
    expect(after.contradictions.length).toBe(1);
  });

  test("on a cold process a refresh that outlasts the wait returns every PR unchecked with refreshing", async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const body = await run(
      one(),
      deps(
        async (args) => {
          await gate;
          return stubGh(merged)(args);
        },
        { refreshWaitMs: 10 },
      ),
    );
    expect(body.refreshing).toBe(true);
    expect([body.checked, body.unchecked]).toEqual([0, 1]);
    release();
  });

  test("a refresh that fails past the hour leaves the row unchecked, not checked on an old state", async () => {
    const r = one();
    await run(r, deps(stubGh(merged)));
    const body = await run(r, deps(async () => ({ exitCode: 2, stdout: "", stderr: "" })), map(), () => AT + GH_STATE_TTL_MS);
    expect([body.checked, body.unchecked, body.contradictions.length]).toEqual([0, 1, 0]);
  });

  test("a new map gets its marks without waiting for the cache", async () => {
    const r = wiki({ "plans/a.mdx": page("ready", [[url(WIDGETS, 1), "x", "open", ""], [url(WIDGETS, 2), "x", "open", ""]]) });
    const calls: string[][] = [];
    const table = { ...merged, [`${WIDGETS}#2`]: { state: "CLOSED" } } as Record<string, Pr>;
    await run(r, deps(stubGh(table, calls)), map([{ title: "Old", action: "Merge #1", pages: ["plans/a.mdx"] }]));
    const n = calls.length;
    const body = await run(r, deps(stubGh(table, calls)), map([{ title: "New", action: "Close #2", pages: ["plans/a.mdx"] }]), () => AT + 1);
    expect(calls.length).toBe(n);
    expect(body.needs).toEqual([{ kind: "followup", title: "New", pr: 2, state: "CLOSED", mergedAt: null, asksForIt: true, repo: WIDGETS }]);
  });

  test("a PR only a new map names is looked up in that request", async () => {
    const r = wiki({ "plans/a.mdx": page("ready", [[url(WIDGETS, 1), "x", "open", ""]]), "plans/b.mdx": `---\ntitle: B\n---\n\nSee https://github.com/${GEARS}/pull/7 here.\n` });
    const calls: string[][] = [];
    const table = { ...merged, [`${GEARS}#7`]: { state: "MERGED", mergedAt: MERGED_AT } } as Record<string, Pr>;
    await run(r, deps(stubGh(table, calls)));
    expect(calls.length).toBe(1);
    const body = await run(r, deps(stubGh(table, calls)), map([{ title: "T", action: "Merge #7", pages: ["plans/b.mdx"] }]), () => AT + 1);
    expect(calls.length).toBe(2);
    expect(body.needs[0]!.state).toBe("MERGED");
  });

  test("an entry names its repo; a bare #n two repos share gets none, and no state", async () => {
    const r = wiki({ "plans/a.mdx": page("ready", [[url(WIDGETS, 1), "x", "open", ""], [url(GEARS, 1), "y", "open", ""], [url(GEARS, 7), "z", "open", ""]]) });
    const table = { [`${WIDGETS}#1`]: { state: "MERGED", mergedAt: MERGED_AT }, [`${GEARS}#1`]: { state: "MERGED", mergedAt: MERGED_AT }, [`${GEARS}#7`]: { state: "OPEN" } } as Record<string, Pr>;
    const body = await run(r, deps(stubGh(table)), map([{ title: "Both", action: "Merge #1", pages: ["plans/a.mdx"] }, { title: "One", action: "Merge #7", pages: ["plans/a.mdx"] }]));
    expect(body.needs.map((n) => [n.title, n.pr, n.state, n.repo])).toEqual([["Both", 1, null, null], ["One", 7, "OPEN", GEARS]]);
  });
});

describe("the live pages' prs:", () => {
  const PRS_PAGE = (prs: string, rows: string[][] = []) => page("in-flight", rows, `prs: ${prs}\n`);
  const refsOf = (prs: string[]) => prsRefsOf({ prs }).refs;
  const cached = (prs: string[], at = AT, name = "w") => cachedPrFacts(name, refsOf(prs), at);
  /** A card request, then the end of the flight it started for the pages' `prs:`. */
  const ran = async (...args: Parameters<typeof run>) => {
    const body = await run(...args);
    await pagePrsSettled();
    return body;
  };

  test("prsRefsOf: each entry once whatever its spelling, and what is no PR reference apart", () => {
    const read = prsRefsOf({ prs: [`${GEARS}#7`, `https://github.com/${GEARS}/pull/7`, "Acme/Gears#7", `${WIDGETS}#3`, " TBD ", "#838", "TBD", ""] });
    expect(read.refs.map((r) => r.key)).toEqual([`${GEARS}#7`, `${WIDGETS}#3`]);
    expect(read.unreadable).toEqual(["TBD", "#838"]);
    expect(prsRefsOf({ prs: undefined })).toEqual({ refs: [], unreadable: [] });
  });

  test("the cache holds nothing before the check has run, and nothing for another wiki after it", async () => {
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7]`) });
    expect(cached([`${GEARS}#7`])).toEqual({ facts: new Map(), failures: new Map() });
    await ran(r, deps(stubGh({ [`${GEARS}#7`]: { state: "MERGED", mergedAt: MERGED_AT } })));
    expect(cached([`${GEARS}#7`]).facts).toEqual(new Map([[`${GEARS}#7`, { state: "MERGED", mergedAt: MERGED_AT }]]));
    expect(cached([`${GEARS}#7`], AT, "W").facts.size).toBe(1);
    expect(cached([`${GEARS}#7`], AT, "other").facts.size).toBe(0);
    // A wiki asked under a mixed-case name is read under any case.
    await checkWorkMapPrs({ wiki: "Mixed", root: r, map: map() }, deps(stubGh({ [`${GEARS}#7`]: { state: "OPEN" } })), () => AT);
    await pagePrsSettled("Mixed");
    expect(cached([`${GEARS}#7`], AT, "mixed").facts.size).toBe(1);
  });

  test("a state is read for an hour; NOT_FOUND reads null; a PR never asked has no entry", async () => {
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7, ${GEARS}#99]`) });
    await ran(r, deps(stubGh({ [`${GEARS}#7`]: { state: "OPEN" } })));
    const asked = [`${GEARS}#7`, `${GEARS}#99`, `${GEARS}#100`];
    expect(cached(asked).facts).toEqual(new Map<string, unknown>([[`${GEARS}#7`, { state: "OPEN", mergedAt: null }], [`${GEARS}#99`, null]]) as never);
    expect(cached(asked, AT + GH_STATE_TTL_MS - 1).facts.size).toBe(2);
    expect(cached(asked, AT + GH_STATE_TTL_MS).facts.size).toBe(0);
  });

  test("reading the cache never spawns", async () => {
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7]`) });
    const calls: string[][] = [];
    await ran(r, deps(stubGh({}, calls)));
    const n = calls.length;
    for (let i = 0; i < 3; i++) cached([`${GEARS}#7`, `${GEARS}#8`], AT + i * GH_STATE_TTL_MS);
    expect(calls.length).toBe(n);
  });

  test("a failed repo is reported by reason, for the repos asked about only", async () => {
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7, ${WIDGETS}#1]`) });
    const gh: GhRunner = async (args) => (args.includes("repo=gears") ? { exitCode: 4, stdout: "", stderr: "gh auth login" } : stubGh({ [`${WIDGETS}#1`]: { state: "OPEN" } })(args));
    await ran(r, deps(gh));
    expect(cached([`${GEARS}#7`, `${WIDGETS}#1`]).failures).toEqual(new Map([[GEARS, "auth"]]));
    expect(cached([`${WIDGETS}#1`]).failures.size).toBe(0);
  });

  test("a failure is read for an hour, from the pages' cache and from the card's", async () => {
    // gears is named by the page only, widgets by a row too: both logins are refused.
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7, ${WIDGETS}#1]`, [[url(WIDGETS, 1), "x", "open", ""]]) });
    await ran(r, deps(async () => ({ exitCode: 4, stdout: "", stderr: "gh auth login" })));
    const both = [`${GEARS}#7`, `${WIDGETS}#1`];
    expect(cached(both, AT + GH_STATE_TTL_MS - 1).failures).toEqual(
      new Map([
        [WIDGETS, "auth"],
        [GEARS, "auth"],
      ]),
    );
    expect(cached(both, AT + GH_STATE_TTL_MS).failures.size).toBe(0);
  });

  test("a repo that failed in both caches reads the card's reason", async () => {
    // The card's query (#1) finds no gh; the pages' query (#5) is refused the login.
    const gh: GhRunner = async (args) =>
      args.some((a) => a.startsWith("query=") && a.includes("number:5")) ? { exitCode: 4, stdout: "", stderr: "gh auth login" } : { exitCode: -1, stdout: "", stderr: "", noBinary: true };
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${WIDGETS}#5]`, [[url(WIDGETS, 1), "x", "open", ""]]) });
    await ran(r, deps(gh));
    expect(cached([`${WIDGETS}#5`]).failures).toEqual(new Map([[WIDGETS, "no-gh"]]));
  });

  test("a card record past its hour does not hide the pages' newer one for the same repo", async () => {
    const refused: GhRunner = async () => ({ exitCode: 4, stdout: "", stderr: "gh auth login" });
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${WIDGETS}#5]`, [[url(WIDGETS, 1), "x", "open", ""]]) });
    await ran(r, deps(refused));
    // The row goes, so the card stops asking widgets and its record stays at AT; the page's PR is asked again 50 minutes on.
    writeFileSync(path.join(r, "plans/a.mdx"), PRS_PAGE(`[${WIDGETS}#5]`));
    const later = AT + 50 * 60_000;
    await ran(r, deps(refused), map(), () => later);
    expect(cached([`${WIDGETS}#5`], AT + 70 * 60_000).failures).toEqual(new Map([[WIDGETS, "auth"]]));
    expect(cached([`${WIDGETS}#5`], later + GH_STATE_TTL_MS).failures.size).toBe(0);
  });

  test("the pages' prs: have an hourly cap of their own, and a PR the card asks for is not asked twice", async () => {
    const rows = Array.from({ length: GH_PRS_PER_HOUR }, (_, i) => [url(WIDGETS, i + 1), "x", "open", ""]);
    const prs = Array.from({ length: GH_PRS_PER_HOUR + 1 }, (_, i) => `${GEARS}#${i + 1}`);
    const table: Record<string, Pr> = {};
    for (let i = 1; i <= GH_PRS_PER_HOUR + 1; i++) table[`${WIDGETS}#${i}`] = table[`${GEARS}#${i}`] = { state: "OPEN" };
    const calls: string[][] = [];
    // The card's rows fill its hour; the page names one PR more than its own hour holds, and two of the card's.
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${WIDGETS}#1, ${WIDGETS}#2, ${prs.join(", ")}]`, rows) });
    const body = await ran(r, deps(stubGh(table, calls)));
    expect([body.checked, body.unchecked]).toEqual([GH_PRS_PER_HOUR, 0]);
    expect(cached(prs).facts.size).toBe(GH_PRS_PER_HOUR);
    expect(cached(prs).facts.has(`${GEARS}#${GH_PRS_PER_HOUR + 1}`)).toBe(false);
    // widgets#1 and #2 are read from the card's cache: every widgets number was asked once.
    expect(cached([`${WIDGETS}#1`, `${WIDGETS}#2`]).facts.size).toBe(2);
    const asked = calls.filter((c) => c.includes("repo=widgets")).flatMap((c) => [...c.find((a) => a.startsWith("query="))!.matchAll(/number:(\d+)/g)].map((m) => m[1]));
    expect(asked.length).toBe(GH_PRS_PER_HOUR);
    expect(new Set(asked).size).toBe(GH_PRS_PER_HOUR);
  });

  test("a PR both flights have asked reads as the newer answer, whichever cache holds it", async () => {
    const row = [[url(GEARS, 7), "x", "open", ""]];
    const later = () => AT + 10 * 60_000;
    const OPEN_7 = { [`${GEARS}#7`]: { state: "OPEN" } as Pr };
    const MERGED_7 = { [`${GEARS}#7`]: { state: "MERGED", mergedAt: MERGED_AT } as Pr };
    // First a page's PR only, then a row's: the card's answer is the newer one.
    let r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7]`) });
    await ran(r, deps(stubGh(OPEN_7)));
    writeFileSync(path.join(r, "plans/a.mdx"), PRS_PAGE(`[${GEARS}#7]`, row));
    await ran(r, deps(stubGh(MERGED_7)), map(), later);
    expect(cached([`${GEARS}#7`], later()).facts.get(`${GEARS}#7`)).toEqual({ state: "MERGED", mergedAt: MERGED_AT });
    __resetGhCheckForTest();
    // First a row's PR, then only a page's: the pages' answer is the newer one.
    r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7]`, row) });
    await ran(r, deps(stubGh(OPEN_7)));
    writeFileSync(path.join(r, "plans/a.mdx"), PRS_PAGE(`[${GEARS}#7]`));
    await ran(r, deps(stubGh(MERGED_7)), map(), later);
    expect(cached([`${GEARS}#7`], later()).facts.get(`${GEARS}#7`)).toEqual({ state: "MERGED", mergedAt: MERGED_AT });
  });

  test("while the card's own refresh outlasts its wait, the pages' prs: are left for the next request", async () => {
    const r = wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7]`, [[url(WIDGETS, 1), "x", "open", ""]]) });
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls: string[][] = [];
    const gh: GhRunner = async (args) => {
      calls.push(args);
      if (args.includes("repo=widgets")) await gate;
      return stubGh({ [`${WIDGETS}#1`]: { state: "OPEN" }, [`${GEARS}#7`]: { state: "OPEN" } })(args);
    };
    const first = await run(r, deps(gh, { refreshWaitMs: 30 }));
    expect(first.refreshing).toBe(true);
    await pagePrsSettled();
    expect(calls.filter((c) => c.includes("repo=gears")).length).toBe(0);
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await ran(r, deps(gh, { refreshWaitMs: 30 }));
    expect(second.refreshing).toBeUndefined();
    expect(cached([`${GEARS}#7`]).facts.size).toBe(1);
  });

  test("a page that is not live has its prs: left alone", async () => {
    const r = wiki({ "plans/a.mdx": page("shipped", [], `followups: none\nprs: [${GEARS}#7]\n`), "plans/b.mdx": `---\ntitle: No plan\nprs: [${GEARS}#8]\n---\n\nBody.\n` });
    const calls: string[][] = [];
    await ran(r, deps(stubGh({}, calls)));
    expect(calls.length).toBe(0);
  });

  test("no part of the card's body reads them", async () => {
    const rows = [[url(WIDGETS, 1), "x", "open", ""]];
    const table = { [`${WIDGETS}#1`]: { state: "OPEN" } as Pr, [`${GEARS}#7`]: { state: "MERGED", mergedAt: MERGED_AT } as Pr };
    const plain = await ran(wiki({ "plans/a.mdx": page("in-flight", rows) }), deps(stubGh(table)));
    __resetGhCheckForTest();
    const withPrs = await ran(wiki({ "plans/a.mdx": PRS_PAGE(`[${GEARS}#7, ${GEARS}#99]`, rows) }), deps(stubGh(table)));
    expect(withPrs).toEqual(plain);
    expect(Object.keys(withPrs.prs)).toEqual([`${WIDGETS}#1`]);
  });
});

describe("spawnGhRunner", () => {
  const script = (text: string) => {
    const dir = testTempDirSync(path.join(tmpdir(), "gh-runner-"));
    const file = path.join(dir, "gh");
    writeFileSync(file, `#!/bin/sh\n${text}\n`);
    chmodSync(file, 0o755);
    return file;
  };

  test("arguments arrive as one array, unsplit and unexpanded", async () => {
    const res = await spawnGhRunner(script('printf "%s|" "$@"; echo err >&2; exit 1'))(["a b", "$HOME", "c"]);
    expect(res).toEqual({ exitCode: 1, stdout: "a b|$HOME|c|", stderr: "err\n" });
  });

  describe("the child's environment", () => {
    const ALLOWED = ["PATH", "HOME", "GH_CONFIG_DIR", "XDG_CONFIG_HOME"];
    const EXCLUDED = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST", "DATABASE_URL", "TELEGRAM_BOT_TOKEN_JARVIS", "SLACK_BOT_TOKEN_JARVIS"];
    const MODULE = path.join(import.meta.dir, "gh-check.ts");

    /** The runner in a muninn-like process that STARTED with this env (a later
     *  `process.env` write does not reach Bun's default spawn env), printing what
     *  its own child printed. */
    async function inProcess(set: Record<string, string | undefined>, bin: string): Promise<{ stdout: string; noBinary?: boolean; failure?: string }> {
      const code = `import { spawnGhRunner, readGhAnswer } from ${JSON.stringify(MODULE)};
        const r = await spawnGhRunner(${bin})([]);
        process.stdout.write(JSON.stringify({ stdout: r.stdout, noBinary: r.noBinary, failure: readGhAnswer(r, [1]).failure }));`;
      const env = Object.fromEntries(Object.entries({ ...process.env, ...set }).filter(([, v]) => v !== undefined)) as Record<string, string>;
      const proc = Bun.spawn([process.execPath, "--no-env-file", "-e", code], { env, stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      await proc.exited;
      if (!out) throw new Error(`the process printed nothing: ${err}`);
      return JSON.parse(out);
    }

    /** What a real child sees: `/usr/bin/env` through the runner. */
    async function childEnv(set: Record<string, string | undefined>): Promise<Map<string, string>> {
      const { stdout } = await inProcess(set, '"/usr/bin/env"');
      return new Map(stdout.split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    }

    for (const name of ALLOWED) {
      test(`${name} arrives, as muninn has it`, async () => {
        expect((await childEnv({ [name]: `/sentinel/${name}` })).get(name)).toBe(`/sentinel/${name}`);
      });
    }

    for (const name of EXCLUDED) {
      test(`${name} does not arrive`, async () => {
        expect((await childEnv({ [name]: "secret" })).has(name)).toBe(false);
      });
    }

    test("nothing else arrives, and a name muninn does not have stays unset", async () => {
      const env = await childEnv({ HOME: "/sentinel/home", GH_CONFIG_DIR: "/sentinel/gh", XDG_CONFIG_HOME: undefined, SOME_OTHER_SECRET: "secret" });
      expect([...env.keys()].sort()).toEqual(["GH_CONFIG_DIR", "HOME", "PATH"]);
    });

    test("the default binary is found on muninn's PATH and gets the same env", async () => {
      const dir = path.dirname(script('echo "token=${GH_TOKEN:-none} home=$HOME"'));
      const res = await inProcess({ PATH: dir, GH_TOKEN: "secret", HOME: "/sentinel/home" }, "");
      expect(res.stdout.trim()).toBe("token=none home=/sentinel/home");
    });

    test("a PATH without gh is still no-gh", async () => {
      const res = await inProcess({ PATH: testTempDirSync(path.join(tmpdir(), "gh-nopath-")) }, "");
      expect(res.noBinary).toBe(true);
      expect(res.failure).toBe("no-gh");
    });
  });

  test("the call's own process is gone after its timeout", async () => {
    const dir = testTempDirSync(path.join(tmpdir(), "gh-runner-pid-"));
    const pidFile = path.join(dir, "pid");
    const res = await spawnGhRunner(script(`echo $$ > ${pidFile}\nexec sleep 30`), 500)([]);
    expect(res.timedOut).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(pid).toBeGreaterThan(0);
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      // The kill is sent before the race resolves, and the reap follows it.
      for (let i = 0; i < 40 && alive(); i++) await Bun.sleep(50);
      expect(alive()).toBe(false);
    } finally {
      if (alive()) process.kill(pid, "SIGKILL");
    }
  });

  test("a hung call is killed at its timeout, even with a child holding the pipes", async () => {
    const start = Date.now();
    const res = await spawnGhRunner(script("sleep 30"), 50)([]);
    expect(res.timedOut).toBe(true);
    expect(Date.now() - start).toBeLessThan(5_000);
    expect(readGhAnswer(res, [1]).unanswered).toBe(true);
  });
});

describe("the Sync tab's row: a current failure, per repo", () => {
  const MIN = 60_000;
  const LOGGED_OUT: GhResult = { exitCode: 4, stdout: "", stderr: "To get started with GitHub CLI, please run: gh auth login" };
  const TIMED_OUT: GhResult = { exitCode: -1, stdout: "", stderr: "", timedOut: true };
  const two = () => wiki({ "plans/a.mdx": page("ready", [[url(WIDGETS, 1), "x", "open", ""], [url(GEARS, 1), "x", "open", ""]]) });
  const open = { [`${WIDGETS}#1`]: { state: "OPEN" }, [`${GEARS}#1`]: { state: "OPEN" } } as Record<string, Pr>;
  /** `gh` answers, but for the repos in `bad`. */
  const gh = (bad: Record<string, GhResult>): GhRunner => async (args) => {
    const slug = `${args.find((a) => a.startsWith("owner="))!.slice(6)}/${args.find((a) => a.startsWith("repo="))!.slice(5)}`;
    return bad[slug] ?? stubGh(open)(args);
  };
  /** The row as the Sync tab gets it, `min` minutes after the start. */
  const rowAt = (min: number) => {
    const at = AT + min * MIN;
    const github: SourceFacts["github"] = { off: null, lastAnswerAt: cardCheckCacheView("w", at).lastAnswerAt };
    const { failure } = cardCheckCacheView("w", at);
    const none = { off: "x", lastRun: null, nextDueAt: null, newestAt: null };
    const facts = { wiki: "w", workMap: { organizable: false, mapRunAt: null }, github: { ...github, ...(failure ? { failure } : {}) }, facts: { mtimeMs: null, writer: false }, sweep: { off: "x", runnable: false, live: null }, jira: null, triage: none, stale: none, muninn: { start: { known: false, reason: "x", at }, line: null }, repoSync: { repo: null, ledger: null }, index: { collections: [] } } as SourceFacts;
    const { tone, note } = buildSources(facts, at).find((e) => e.id === "github")!;
    return `${tone}: ${note}`;
  };
  const ask = (root: string, bad: Record<string, GhResult>, min: number) => run(root, deps(gh(bad)), map(), () => AT + min * MIN);

  test("logged out since muninn started", async () => {
    await ask(two(), { [WIDGETS]: LOGGED_OUT, [GEARS]: LOGGED_OUT }, 0);
    expect(rowAt(1)).toBe("amber: not checked: acme/widgets: gh is logged out, and 1 more repo");
  });

  test("timing out since muninn started", async () => {
    await ask(two(), { [WIDGETS]: TIMED_OUT, [GEARS]: TIMED_OUT }, 0);
    expect(rowAt(1)).toBe("amber: not checked: acme/widgets: gh timed out, and 1 more repo");
  });

  test("one of two repos fails: the other's newer answer does not hide it", async () => {
    let tick = 0;
    const slowGears: GhRunner = async (args) => {
      if (args.includes("repo=gears")) await Bun.sleep(20);
      return gh({ [WIDGETS]: TIMED_OUT })(args);
    };
    await run(two(), deps(slowGears), map(), () => AT + tick++);
    expect(rowAt(1)).toBe("amber: a repo was not checked: acme/widgets: gh timed out");
  });

  test("failing after a good answer, then good after the failure", async () => {
    const root = two();
    await ask(root, {}, 0);
    expect(rowAt(1)).toBe("good: answering");
    await ask(root, { [WIDGETS]: LOGGED_OUT }, 61);
    expect(rowAt(62)).toBe("amber: a repo was not checked: acme/widgets: gh is logged out");
    await ask(root, {}, 63);
    expect(rowAt(64)).toBe("good: answering");
    await ask(root, { [WIDGETS]: TIMED_OUT }, 125);
    expect(rowAt(126)).toBe("amber: a repo was not checked: acme/widgets: gh timed out");
    await ask(root, {}, 127);
    expect(rowAt(128)).toBe("good: answering");
  });

  test("a repo that left the map does not keep the row amber", async () => {
    await ask(two(), { [GEARS]: TIMED_OUT }, 0);
    expect(rowAt(1)).toStartWith("amber: ");
    await ask(wiki({ "plans/a.mdx": page("ready", [[url(WIDGETS, 1), "x", "open", ""]]) }), {}, 2);
    expect(rowAt(3)).toBe("good: answering");
  });

  test("a failure is dropped after an hour", async () => {
    await ask(two(), { [WIDGETS]: LOGGED_OUT, [GEARS]: LOGGED_OUT }, 0);
    expect(rowAt(59)).toStartWith("amber: ");
    expect(rowAt(61)).toBe("off: not recorded: no answer since this muninn started");
  });

  test("two queries for one repo: the one that answered does not clear the one that failed", async () => {
    const rows = Array.from({ length: GH_PRS_PER_QUERY + 1 }, (_, i) => [url(WIDGETS, i + 1), "x", "open", ""]);
    let n = 0;
    const firstFails: GhRunner = async (args) => {
      if (n++ === 0) return TIMED_OUT;
      await Bun.sleep(5);
      return stubGh(open)(args);
    };
    await run(wiki({ "plans/a.mdx": page("ready", rows) }), deps(firstFails));
    expect(rowAt(1)).toContain("gh timed out");
  });

  // One batch per letter, answered in this order: `-` is not answered, `+` is.
  for (const [order, spawnsLater] of [["-+", 0], ["+-", 0], ["-++", 0], ["+-+", 0], ["++-", 0], ["++", 1]] as const) {
    test(`mentions in ${order.length} queries for one repo, answered ${order}: ${spawnsLater ? "asked again at once" : "the wait holds"}`, async () => {
      const ref = (n: number) => ({ repo: WIDGETS, n, id: `${WIDGETS}#${n}`, key: `widgets#${n}` });
      let spawns = 0;
      const runGh: GhRunner = async (args) => {
        const at = spawns++;
        await Bun.sleep(at * 5);
        return order[at] === "-" ? TIMED_OUT : stubGh({})(args);
      };
      const mention = async (from: number, count: number, min: number) => {
        askPrsInBackground("w", Array.from({ length: count }, (_, i) => ref(from + i)), { runGh, disabled: () => false }, () => AT + min * MIN);
        await ghCheck.__mentionPrsSettledForTest("w");
      };
      await mention(1, GH_PRS_PER_QUERY * (order.length - 1) + 1, 0);
      expect(spawns).toBe(order.length);
      await mention(5_000, 1, 1);
      expect(spawns - order.length).toBe(spawnsLater);
      // Past the wait the repo is asked again.
      await mention(6_000, 1, 6);
      expect(spawns - order.length).toBe(spawnsLater + 1);
    });
  }

  test("an answer ends the mentions' wait after an unanswered query", async () => {
    const ref = (n: number) => ({ repo: WIDGETS, n, id: `${WIDGETS}#${n}`, key: `widgets#${n}` });
    const asks: number[] = [];
    let answer: GhResult | null = TIMED_OUT;
    const runGh: GhRunner = async (args) => (asks.push(1), answer ?? stubGh({})(args));
    let at = AT;
    const mention = async (n: number) => {
      const started = askPrsInBackground("w", [ref(n)], { runGh, disabled: () => false }, () => at);
      await ghCheck.__mentionPrsSettledForTest("w");
      return started;
    };
    expect(await mention(1)).toBe(true);
    answer = null;
    // Past the wait, answered: the old silence is gone, whatever the clock then says.
    at = AT + 30 * MIN;
    expect(await mention(1)).toBe(true);
    at = AT + 1;
    expect(await mention(2)).toBe(true);
    expect(asks).toHaveLength(3);
  });
});
