/**
 * The Status row's facts text for Discuss (mimir plan `muninn-wiki-status-loop`,
 * PR 5): what the row shows, as text; the bound and its cut marker; each
 * missing-facts case said, never silent. Made-up keys and repos only.
 */
import { describe, expect, test } from "bun:test";
import { STATUS_FACTS_MAX } from "../discuss-bounds.ts";
import { contentHash } from "./page-hash.ts";
import { statusRow } from "./status-row.ts";
import { nothingBehind } from "./nothing-behind.ts";
import { currentHalfOf, STATUS_FACTS_CUT, statusFactsFor, statusFactsText, type StatusFactsInput } from "./status-facts.ts";
import type { VerdictContext } from "./verdicts.ts";

const REL = "plans/ferry.mdx";
const TEXT = "---\ntitle: Ferry plan\nplan_status: in-flight\nstatus_date: 2026-11-01\nowns: [TEST-11]\n---\n\n# Ferry plan\n\napp #21 is open.\n";
const CTX: VerdictContext = { jiraOn: true, prodClaimOn: false, lineBehindOn: true, today: "2026-12-12" };
const pr = (n: number, title = `Ferry change ${n}`) => ({ repo: "example/app", number: n, state: "MERGED", mergedAt: "2026-12-05T10:00:00Z", url: `https://github.com/example/app/pull/${n}`, title, inProd: false, firstProd: null });
const sweptRow = (prs: unknown[] = [pr(21)]) => ({
  page: REL,
  plan_status: "in-flight",
  status_date: "2026-11-01",
  contentHash: contentHash(TEXT),
  jira: [{ key: "TEST-11", source: "strong", status: "Under utvikling", updated: "2026-11-20T10:00:00" }],
  prs,
  untracked: [],
  flags: [{ kind: "line-says", line: 10, pr: "example/app#21", says: "open" }],
});
const result = (rows: unknown[] = [sweptRow()]) => ({ version: 1, meta: { checkedAt: "2026-12-12 05:00" }, report: rows });
const input = (o: Partial<StatusFactsInput> = {}): StatusFactsInput => ({ wiki: "e2e", relPath: REL, title: "Ferry plan", text: TEXT, result: result(), ctx: CTX, runOff: null, ...o });

describe("the facts text", () => {
  test("holds what the row shows: the status lines now, the sweep's time, every verdict with its reason, the PRs and the Jira keys", () => {
    const text = statusFactsText(input());
    const row = statusRow({ relPath: REL, title: "Ferry plan" }, currentHalfOf(TEXT), sweptRow(), CTX);
    expect(row.verdicts.length).toBeGreaterThan(1);
    expect(text).toContain("The page now: plan_status in-flight, status_date 2026-11-01.");
    expect(text).toContain("Status sweep as of 2026-12-12 06:00 Oslo time (UTC+01:00): the facts below are as of then");
    for (const v of row.verdicts) expect(text).toContain(`- ${v.label}: ${v.reason}`);
    expect(text).toContain("- example/app#21 MERGED 2026-12-05, in no published release yet — «Ferry change 21»");
    expect(text).toContain("- TEST-11 (own) Under utvikling, last changed 2026-11-20");
    // Jira keys before PRs, so a cut that takes the end never drops the keys.
    expect(text.indexOf("Jira keys (1)")).toBeGreaterThan(-1);
    expect(text.indexOf("Jira keys (1)")).toBeLessThan(text.indexOf("PRs (1)"));
    expect(text.length).toBeLessThanOrEqual(STATUS_FACTS_MAX);
    expect(text).not.toContain(STATUS_FACTS_CUT);
  });
  test("Jira off on the wiki: no Jira keys, as the row shows none", () => {
    expect(statusFactsText(input({ ctx: { ...CTX, jiraOn: false } }))).not.toContain("TEST-11");
  });
  test("past the bound: cut at a line end to at most 2,000 characters, and the cut says so", () => {
    const many = Array.from({ length: 80 }, (_, k) => pr(100 + k, `A long made-up title for change ${k} that runs on and on`));
    const text = statusFactsText(input({ result: result([sweptRow(many)]) }));
    expect(text.length).toBeLessThanOrEqual(STATUS_FACTS_MAX);
    expect(text.endsWith(STATUS_FACTS_CUT)).toBe(true);
    expect(text).toContain("[… cut at 2,000 characters");
    // The line before the marker is whole.
    expect(text.slice(0, -STATUS_FACTS_CUT.length).split("\n").at(-1)).toMatch(/»$/);
  });
  test("a backtick from a title cannot end the prompt's fence", () => {
    const text = statusFactsText(input({ result: result([sweptRow([pr(21, "Fix ```js``` block")])]) }));
    expect(text).not.toContain("`");
  });
});

describe("missing facts are said", () => {
  test("no stored sweep", () => {
    const text = statusFactsText(input({ result: null }));
    expect(text).toContain("No status sweep result is stored for this wiki");
    expect(text).toContain("The page now: plan_status in-flight");
  });
  test("the page not in the sweep: not swept yet, with the sweep's time", () => {
    const text = statusFactsText(input({ result: result([]) }));
    expect(text).toContain("The stored sweep (as of 2026-12-12 06:00 Oslo time (UTC+01:00)) has no row for this page: it is not swept yet");
  });
  test("the run off for the wiki: said, beside the stored facts", () => {
    const text = statusFactsText(input({ runOff: "STATUS_SWEEP_WIKIS does not list this wiki" }));
    expect(text).toContain("The status run is off for this wiki (STATUS_SWEEP_WIKIS does not list this wiki)");
    expect(text).toContain("Status sweep as of");
  });
  test("a page that is not an open plan: no row, said; no sweep facts", () => {
    for (const fm of ["plan_status: shipped", "type: note"]) {
      const text = statusFactsText(input({ text: `---\ntitle: X\n${fm}\n---\n\nBody.\n` }));
      expect(text).toContain("This page is not an open plan");
      expect(text).not.toContain("Verdicts");
    }
  });
  test("a read that throws is said in the text, never thrown", async () => {
    const text = await statusFactsFor(
      { wiki: "e2e", relPath: REL, title: "Ferry plan", text: TEXT, index: null },
      { sweepResult: async () => { throw new Error("disk gone"); }, prodClaimWikis: [], lineBehindWikis: [], runOff: () => null, now: () => Date.parse("2026-12-12T12:00:00Z") },
    );
    expect(text).toContain("the facts could not be read (disk gone)");
  });
  test("the wiki's opt-in lists are matched by name, any case", async () => {
    const text = await statusFactsFor(
      { wiki: "E2E", relPath: REL, title: "Ferry plan", text: TEXT, index: { readerConfig: { trackers: [{ id: "jira", projects: ["TEST"] }] } } as never },
      { sweepResult: async () => result(), prodClaimWikis: [], lineBehindWikis: ["e2e"], runOff: () => null, now: () => Date.parse("2026-12-12T12:00:00Z") },
    );
    expect(text).toContain("A line is behind");
    expect(text).toContain("TEST-11 (own)");
  });
  // Fix round 1 batch 4: the context statusFactsFor builds, each switch both ways.
  test("Jira is on only where the wiki declares a Jira project; the prod claim only where its list names the wiki", async () => {
    const noted = { ...sweptRow(), status_note: "a note from before" };
    const facts = (index: unknown, prodClaimWikis: string[]) =>
      statusFactsFor(
        { wiki: "e2e", relPath: REL, title: "Ferry plan", text: TEXT, index: index as never },
        { sweepResult: async () => result([noted]), prodClaimWikis, lineBehindWikis: [], runOff: () => null, now: () => Date.parse("2026-12-12T12:00:00Z") },
      );
    const off = await facts({ readerConfig: { trackers: [{ id: "jira", projects: [] }] } }, ["other"]);
    expect(off).not.toContain("TEST-11");
    expect(off).not.toContain("The status note changed since the sweep");
    expect(await facts(null, [])).not.toContain("TEST-11");
    const on = await facts({ readerConfig: { trackers: [{ id: "jira", projects: ["TEST"] }] } }, ["E2E"]);
    expect(on).toContain("TEST-11 (own)");
    expect(on).toContain("The status note changed since the sweep");
  });
});

// Fix round 1 batch 1: the text says «nothing behind» exactly when the tab's chip does.
describe("«nothing behind» only on a clean row", () => {
  const CALM = "---\ntitle: Calm plan\nplan_status: in-flight\nstatus_date: 2026-12-10\nowns: [TEST-12]\n---\n\n# Calm plan\n\nNothing named.\n";
  const calmRow = (o: Record<string, unknown> = {}) => ({ page: REL, plan_status: "in-flight", status_date: "2026-12-10", contentHash: contentHash(CALM), jira: [{ key: "TEST-12", source: "strong", status: "Under utvikling", updated: "2026-12-09T10:00:00" }], prs: [], untracked: [], flags: [], ...o });
  const calm = (row: unknown) => statusFactsText(input({ text: CALM, title: "Calm plan", result: result([row]) }));
  const rowOf = (row: unknown) => statusRow({ relPath: REL, title: "Calm plan" }, currentHalfOf(CALM), row, CTX);
  test("a clean row still says nothing behind", () => {
    const r = rowOf(calmRow());
    expect([r.verdicts.length, r.unknown.length, r.pageChanged, r.noteChanged]).toEqual([0, 0, false, false]);
    expect(nothingBehind(r)).toBe(true);
    expect(calm(calmRow())).toContain("Verdicts: none (nothing behind).");
  });
  test("no decided verdict but an undecided one: not «nothing behind», the undecided one named", () => {
    const { flags: _f, ...noFlags } = calmRow();
    const r = rowOf(noFlags);
    expect(r.verdicts.length).toBe(0);
    expect(r.unknown.length).toBeGreaterThan(0);
    expect(nothingBehind(r)).toBe(false);
    const text = calm(noFlags);
    expect(text).not.toContain("nothing behind)");
    expect(text).toContain("Verdicts: none decided, but the Status tab does not say nothing is behind:");
    expect(text).toContain("- A line is behind: the sweep kept no flags");
  });
  test("the page changed since the sweep: not «nothing behind», the hidden verdicts said", () => {
    const changed = calmRow({ contentHash: "a-hash-from-before" });
    const r = rowOf(changed);
    expect([r.verdicts.length, r.unknown.length, r.pageChanged]).toEqual([0, 0, true]);
    expect(nothingBehind(r)).toBe(false);
    const text = calm(changed);
    expect(text).not.toContain("nothing behind)");
    expect(text).toContain("Verdicts: none decided, but the Status tab does not say nothing is behind:");
    expect(text).toContain("The page's text changed since the sweep");
  });
  test("the status note changed since the sweep (prod claim on): not «nothing behind»", () => {
    const noted = calmRow({ status_note: "a note from before" });
    const ctx = { ...CTX, prodClaimOn: true };
    const r = statusRow({ relPath: REL, title: "Calm plan" }, currentHalfOf(CALM), noted, ctx);
    expect([r.verdicts.length, r.unknown.length, r.pageChanged, r.noteChanged]).toEqual([0, 0, false, true]);
    const text = statusFactsText(input({ text: CALM, title: "Calm plan", result: result([noted]), ctx }));
    expect(text).not.toContain("nothing behind)");
    expect(text).toContain("The status note changed since the sweep");
  });
});

describe("times: Oslo, labelled, and the Jira snapshot's own", () => {
  const at = (checkedAt: string, extra: Record<string, unknown> = {}) => statusFactsText(input({ result: { version: 1, meta: { checkedAt, ...extra }, report: [sweptRow()] } }));
  test("winter: the UTC sweep time is shown as Oslo time, UTC+01:00", () => {
    expect(at("2026-12-12 21:01")).toContain("Status sweep as of 2026-12-12 22:01 Oslo time (UTC+01:00)");
  });
  test("summer: UTC+02:00, and a time past midnight in Oslo moves the day", () => {
    expect(at("2026-07-01 21:01")).toContain("Status sweep as of 2026-07-01 23:01 Oslo time (UTC+02:00)");
    expect(at("2026-07-01 22:30")).toContain("Status sweep as of 2026-07-02 00:30 Oslo time (UTC+02:00)");
  });
  // `meta.jiraSnapshot` is the newest `updated` across the snapshot's issues, not when it was read (fix round 2).
  test("the Jira snapshot's time is named as its newest change, never as the snapshot's own time or age", () => {
    const text = at("2026-12-13 04:46", { jiraSnapshot: "2026-12-11T08:56:40.380+0100" });
    expect(text).toContain("Jira keys (1), from huginn's Jira snapshot, whose newest Jira change is from 2026-12-11 08:56 Oslo time (UTC+01:00); when the snapshot was read is not stored, and Jira changes after it are not visible:");
    expect(text).not.toContain("as of the Jira snapshot");
    expect(text).not.toContain("not the sweep's time");
    expect(text).toContain("- TEST-11 (own) Under utvikling, last changed 2026-11-20");
  });
  test("a snapshot time missing or «none»: said with the Jira lines", () => {
    for (const extra of [{}, { jiraSnapshot: "none" }]) {
      expect(at("2026-12-13 04:46", extra)).toContain("Jira keys (1), from huginn's Jira snapshot; the sweep stored no newest Jira change for it, and Jira changes after the snapshot was read are not visible:");
    }
  });
  test("a snapshot time stored with no zone: shown as stored, said to have no zone", () => {
    expect(at("2026-12-13 04:46", { jiraSnapshot: "2026-12-11T08:56:40" })).toContain("Jira keys (1), from huginn's Jira snapshot, whose newest Jira change is from 2026-12-11T08:56:40 (zone not stored); when the snapshot was read is not stored");
  });
  test("no Jira lines: no snapshot line", () => {
    const text = statusFactsText(input({ ctx: { ...CTX, jiraOn: false }, result: { version: 1, meta: { checkedAt: "2026-12-13 04:46", jiraSnapshot: "2026-12-11T08:56:40.380+0100" }, report: [sweptRow()] } }));
    expect(text).not.toContain("Jira snapshot");
  });
});

// Fix round 1 batch 2: the facts that decide «can this plan close» survive the cut.
describe("what the cut keeps", () => {
  const at = (n: number, state: string, mergedAt: string | null, title = `A long made-up title for change ${n} that runs on and on`) => ({ repo: "example/app", number: n, state, mergedAt, url: null, title, inProd: state === "MERGED" ? false : null, firstProd: null });
  // Page order: merges oldest first, then the open PR last, as a long plan reads.
  const day = (k: number) => new Date(Date.parse("2026-09-01T10:00:00Z") + k * 86_400_000).toISOString();
  const long = [...Array.from({ length: 80 }, (_, k) => at(100 + k, "MERGED", day(k))), at(999, "OPEN", null)];
  test("an open PR last in page order survives the cut, and the summary by state stands before the list", () => {
    const text = statusFactsText(input({ result: result([sweptRow(long)]) }));
    expect(text.endsWith(STATUS_FACTS_CUT)).toBe(true);
    expect(text).toContain("PRs (81): 80 merged, 1 open, 0 closed; 80 not in a published release yet. Listed open and unmerged first, then merges newest first:");
    expect(text).toContain("- example/app#999 OPEN");
  });
  test("the cut takes the oldest merges: the newest merge is kept, the oldest is not", () => {
    const text = statusFactsText(input({ result: result([sweptRow(long)]) }));
    expect(text).toContain("- example/app#179 MERGED 2026-11-19");
    expect(text).not.toContain("- example/app#100 MERGED");
  });
  test("merges newest first, unmerged before them, whatever the page order", () => {
    const text = statusFactsText(input({ result: result([sweptRow([at(1, "MERGED", "2026-11-01T10:00:00Z", "a"), at(2, "MERGED", "2026-12-08T10:00:00Z", "b"), at(3, "CLOSED", null, "c"), at(4, "MERGED", "2026-11-17T10:00:00Z", "d")])]) }));
    const order = [...text.matchAll(/^- example\/app#(\d+) /gm)].map((m) => m[1]);
    expect(order).toEqual(["3", "2", "4", "1"]);
    expect(text).toContain("PRs (4): 3 merged, 0 open, 1 closed; 3 not in a published release yet.");
  });
});

describe("a stored result this muninn cannot read", () => {
  test("an unknown shape is said as unreadable, never as «not swept yet»", () => {
    for (const bad of [{ garbage: true }, "a string", { version: 1, meta: {}, report: { rows: [] } }, { version: 2, meta: {}, entries: [sweptRow()] }]) {
      const text = statusFactsText(input({ result: bad }));
      expect(text).not.toContain("not swept yet");
      expect(text).toContain("The stored sweep result cannot be read");
      expect(text).toContain("The page now: plan_status in-flight");
    }
  });
});

describe("a partial run is named", () => {
  test("the run's failed PR searches are said beside the sweep's time", () => {
    const text = statusFactsText(input({ result: { version: 1, meta: { checkedAt: "2026-12-12 05:00", facts: { searchFailures: { "TEST-98": "rate limit", "TEST-99": "rate limit" } } }, report: [sweptRow()] } }));
    const lines = text.split("\n");
    const asOf = lines.findIndex((l) => l.startsWith("Status sweep as of"));
    expect(lines[asOf + 1]).toBe("This sweep was a partial run: 2 PR searches failed, first TEST-98: rate limit. PRs that name a failed key but not the page were not searched.");
    expect(text).not.toContain("The PR search for this page");
  });
  // Fix round 2: a failed key search touches only PRs OFF the page, which this text never lists.
  test("a row whose own PR search failed says the off-page PRs were not searched, not that its list is incomplete", () => {
    const row = { ...sweptRow(), flags: [{ kind: "line-says", line: 10, pr: "example/app#21", says: "open" }, { kind: "search-failed", key: "TEST-11", text: "PR search for TEST-11 failed" }] };
    const text = statusFactsText(input({ result: result([row]) }));
    expect(text).toContain("The PR search for this page's key TEST-11 failed: PRs that name that key but not the page were not searched. The PRs below are only the ones the page names.");
    expect(text).not.toContain("may be incomplete");
    expect(text).not.toContain("partial run");
  });
});

// Fix round 2: a PR the page names whose `gh pr view` failed is dropped from the row's `prs`;
// the stored result records it only in `meta.facts.missing` (no older facts entry) or `kept` (one).
describe("PRs whose lookup failed", () => {
  const GRAMMAR = { owner: "example", aliases: { app: "app" }, noProd: [] };
  const PAGE = "---\ntitle: Ferry plan\nplan_status: in-flight\nstatus_date: 2026-11-01\nowns: [TEST-11]\nprs: [example/lib#5]\n---\n\n# Ferry plan\n\napp #21 and https://github.com/example/app/pull/22 and example/app#23.\n";
  const VIEW = "gh pr view failed: error connecting to api.github.com";
  const facts = (missing: string[], kept: string[] = []) => ({ missing: missing.map((id) => ({ id, failure: VIEW })), kept: kept.map((id) => ({ id, failure: VIEW })), searchFailures: {} });
  const withFacts = (prs: unknown[], f: unknown) => input({ text: PAGE, prGrammar: GRAMMAR, result: { version: 1, meta: { checkedAt: "2026-12-12 05:00", facts: f }, report: [{ ...sweptRow(prs), contentHash: contentHash(PAGE) }] } });
  test("named by the page, lookup failed, state unknown: listed and counted, never «none named»", () => {
    const text = statusFactsText(withFacts([], facts(["example/app#21", "example/app#77", "example/lib#5"], ["example/app#22"])));
    expect(text).not.toContain("none named by the page");
    for (const id of ["example/app#21", "example/app#22", "example/lib#5"]) expect(text).toContain(`- ${id}: named by the page, lookup failed to answer, state unknown`);
    // Not on the page: another page's failure.
    expect(text).not.toContain("example/app#77");
    expect(text).toContain("PRs (3): 0 merged, 0 open, 0 closed, 3 lookup failed (state unknown).");
  });
  test("the run line names the lookup failures as a partial run, with the first one", () => {
    const text = statusFactsText(withFacts([], facts(["example/app#21", "example/app#77"], ["example/app#22"])));
    expect(text).toContain("This sweep was a partial run: 3 PR lookups failed to answer, first example/app#21: gh pr view failed: error connecting to api.github.com. A PR whose lookup failed to answer has no state here unless the row lists it.");
  });
  test("beside PRs that were read: counted with them; a recorded failure whose PR the row holds (its release lookup failed) is not one", () => {
    const text = statusFactsText(withFacts([pr(21)], facts(["example/app#21", "example/app#23"])));
    expect(text).toContain("PRs (2): 1 merged, 0 open, 0 closed, 1 lookup failed (state unknown); 1 not in a published release yet.");
    expect(text).toContain("- example/app#23: named by the page, lookup failed to answer, state unknown");
    expect(text).not.toContain("- example/app#21: named by the page");
    expect(text).toContain("- example/app#21 MERGED 2026-12-05");
  });
  test("a result that does not record PR lookups: an empty list is «none found», never «none named»", () => {
    const text = statusFactsText(input({ result: result([sweptRow([])]) }));
    expect(text).toContain("PRs: none found by the sweep; this result does not record failed PR lookups, so the page may name PRs not listed.");
    expect(text).not.toContain("none named by the page");
  });
  test("statusFactsFor reads the page's short forms through the wiki's prGrammar", async () => {
    const f = facts(["example/app#21"]);
    const built = (index: unknown) => statusFactsFor(
      { wiki: "e2e", relPath: REL, title: "Ferry plan", text: PAGE, index: index as never },
      { sweepResult: async () => ({ version: 1, meta: { checkedAt: "2026-12-12 05:00", facts: f }, report: [{ ...sweptRow([]), contentHash: contentHash(PAGE) }] }), prodClaimWikis: [], lineBehindWikis: [], runOff: () => null, now: () => Date.parse("2026-12-12T12:00:00Z") },
    );
    expect(await built({ readerConfig: { prGrammar: GRAMMAR } })).toContain("- example/app#21: named by the page, lookup failed to answer, state unknown");
    // Without the grammar `app #21` is not a reference the page makes.
    expect(await built({ readerConfig: {} })).not.toContain("- example/app#21: named by the page");
  });
  test("a bare #n is not known to be the page's: its failed lookup is not listed (the sweep records none for it)", () => {
    const bare = PAGE.replace("prs: [example/lib#5]", "repos: [app]").replace("example/app#23.", "#310.");
    const text = statusFactsText(input({ text: bare, prGrammar: GRAMMAR, result: { version: 1, meta: { checkedAt: "2026-12-12 05:00", facts: facts(["example/app#310", "example/app#21"]) }, report: [{ ...sweptRow([]), contentHash: contentHash(bare) }] } }));
    expect(text).toContain("- example/app#21: named by the page, lookup failed to answer, state unknown");
    expect(text).not.toContain("- example/app#310:");
  });
  test("no failure on the page and lookups recorded: «none named by the page» still holds", () => {
    expect(statusFactsText(withFacts([], facts(["example/app#77"])))).toContain("PRs: none named by the page.");
  });
});

// Class check (round 3 on these lines): every failed lookup the sweep records is classified once —
// kind × whether this row holds the PR × the list it is under — and the run line and the row's PR
// lines read only that class. The table is the cross product over the sweep's own texts, plus other texts.
describe("the facts text's failed lookups, by class", () => {
  const GRAMMAR = { owner: "example", aliases: { app: "app" }, noProd: [] };
  const PAGE = "---\ntitle: Ferry plan\nplan_status: in-flight\nstatus_date: 2026-11-01\nowns: [TEST-11]\n---\n\n# Ferry plan\n\nexample/app#23 is the change.\n";
  const ID = "example/app#23";
  // The sweep's own failure texts: sweep.ts `getPR` ("gh pr view failed: <gh error>"), sweep-lib.ts `prodState` (a release list
  // or compare) and sweep.ts `lostMergeSha` (claude-skills #55: for a merged PR GitHub records no merge commit for, the read of
  // its base branch's commits failed or answered something that is no commit list; a commit that is merely not found is no failure).
  const KINDS = [
    { kind: "not found", failure: "gh pr view failed: GraphQL: Could not resolve to a PullRequest with the number of 23. (repository.pullRequest)" },
    { kind: "failed to answer", failure: "gh pr view failed: error connecting to api.github.com" },
    { kind: "release", failure: "compare 0123456789...v1.4.0 in example/app failed" },
    { kind: "release", failure: "merge commit lookup on main in example/app failed" },
  ] as const;
  type Kind = (typeof KINDS)[number]["kind"];
  const IN_ROW = [true, false] as const;
  const LISTS = ["missing", "kept"] as const;
  const held = { repo: "example/app", number: 23, state: "MERGED", mergedAt: "2026-12-05T10:00:00Z", url: null, title: "Ferry change 23", inProd: null, firstProd: null };
  const build = (failure: string, inRow: boolean, list: "missing" | "kept") => statusFactsText(input({
    text: PAGE,
    prGrammar: GRAMMAR,
    result: { version: 1, meta: { checkedAt: "2026-12-12 05:00", facts: { missing: [], kept: [], [list]: [{ id: ID, failure }], searchFailures: {} } }, report: [{ ...sweptRow(inRow ? [held] : []), contentHash: contentHash(PAGE) }] },
  }));
  const RUN: Record<Kind, (f: string) => string> = {
    "failed to answer": (f) => `This sweep was a partial run: 1 PR lookup failed to answer, first ${ID}: ${f}. A PR whose lookup failed to answer has no state here unless the row lists it.`,
    "not found": (f) => `1 PR reference on the swept pages does not resolve on GitHub, first ${ID}: ${f}. That is not a gap in the run: GitHub has no such PR.`,
    release: (f) => `The release lookup failed for 1 merged PR, first ${ID}: ${f}. Such a PR was read, and a row that lists it shows «release unknown».`,
  };
  const LOST: Record<Kind, string> = {
    "failed to answer": `- ${ID}: named by the page, lookup failed to answer, state unknown`,
    "not found": `- ${ID}: named by the page, not found on GitHub (no such PR or repository)`,
    release: `- ${ID}: named by the page, read by the sweep but not in this row (its release lookup failed), state unknown`,
  };
  const SUMMARY_LOST: Record<Kind, string> = {
    "failed to answer": "PRs (1): 0 merged, 0 open, 0 closed, 1 lookup failed (state unknown). Listed open and unmerged first, then failed lookups, then merges newest first:",
    "not found": "PRs (1): 0 merged, 0 open, 0 closed, 1 not found on GitHub. Listed open and unmerged first, then failed lookups, then merges newest first:",
    release: "PRs (1): 0 merged, 0 open, 0 closed, 1 lookup failed (state unknown). Listed open and unmerged first, then failed lookups, then merges newest first:",
  };
  const SUMMARY_HELD = "PRs (1): 1 merged, 0 open, 0 closed; 0 not in a published release yet, 1 release unknown. Listed open and unmerged first, then merges newest first:";
  const ROW_LINE = `- ${ID} MERGED 2026-12-05, release unknown — «Ferry change 23»`;

  const check = (kind: Kind, failure: string, inRow: boolean, list: "missing" | "kept") => {
    const text = build(failure, inRow, list);
    const lines = text.split("\n");
    // The run line: only a lookup that failed to answer makes the run partial; the other kinds are named apart.
    for (const k of KINDS.map((x) => x.kind)) {
      if (k === kind) expect(lines).toContain(RUN[k](failure));
      else expect(text).not.toContain(RUN[k](failure).slice(0, 30));
    }
    if (kind !== "failed to answer") expect(text).not.toContain("partial run");
    // The row's PR lines.
    if (inRow) {
      expect(lines).toContain(SUMMARY_HELD);
      expect(lines).toContain(ROW_LINE);
      expect(text).not.toContain(`- ${ID}:`);
    } else {
      expect(lines).toContain(SUMMARY_LOST[kind]);
      expect(lines).toContain(LOST[kind]);
      expect(text).not.toContain("none named by the page");
    }
    // Never «no state» for a PR the row holds, outside the partial line's «unless the row lists it».
    if (inRow) for (const l of lines.filter((x) => x.includes(ID) && !x.startsWith("This sweep was a partial run"))) expect(l).not.toMatch(/no state|state unknown/);
  };

  const CELLS = KINDS.flatMap(({ kind, failure }) => IN_ROW.flatMap((inRow) => LISTS.map((list) => ({ kind, failure, inRow, list }))));
  test("the table is the cross product: 4 texts of 3 kinds × in the row or not × missing or kept", () => {
    expect(CELLS).toHaveLength(16);
    expect(new Set(KINDS.map((k) => k.kind)).size).toBe(3);
  });
  for (const c of CELLS) {
    test(`${c.kind} («${c.failure.slice(0, 20)}…»), ${c.inRow ? "in the row" : "not in the row"}, under ${c.list}`, () => check(c.kind, c.failure, c.inRow, c.list));
  }
  // Other texts. The sweep's fallback and anything unrecognised read as «failed to answer»; the release list's text is a
  // release lookup; a text that only resembles the merge commit lookup's (more after «failed», more before «merge») is unrecognised.
  const EXTRA: { kind: Kind; failure: string }[] = [
    { kind: "failed to answer", failure: "the network ate it" },
    { kind: "failed to answer", failure: "gh pr view failed" },
    { kind: "release", failure: "release list for example/app failed" },
    { kind: "failed to answer", failure: "merge commit lookup on main in example/app failed: HTTP 502" },
    { kind: "failed to answer", failure: "the merge commit lookup on main in example/app failed" },
  ];
  for (const c of EXTRA) {
    test(`the text «${c.failure}» reads as ${c.kind}`, () => {
      check(c.kind, c.failure, false, "missing");
      check(c.kind, c.failure, true, "kept");
    });
  }

  test("a failed lookup is listed after the unmerged PRs and before the merges, which the cut takes first", () => {
    const page = PAGE.replace("example/app#23 is the change.", "example/app#23, example/app#21 and example/app#24.");
    const open = { ...held, number: 24, state: "OPEN", mergedAt: null, title: "Ferry change 24" };
    const text = statusFactsText(input({
      text: page,
      prGrammar: GRAMMAR,
      result: { version: 1, meta: { checkedAt: "2026-12-12 05:00", facts: { missing: [{ id: ID, failure: KINDS[1].failure }], kept: [], searchFailures: {} } }, report: [{ ...sweptRow([pr(21), open]), contentHash: contentHash(page) }] },
    }));
    const at = (s: string) => text.indexOf(s);
    expect(at("- example/app#24 OPEN")).toBeGreaterThan(-1);
    expect(at("- example/app#24 OPEN")).toBeLessThan(at(`- ${ID}:`));
    expect(at(`- ${ID}:`)).toBeLessThan(at("- example/app#21 MERGED"));
  });
});
