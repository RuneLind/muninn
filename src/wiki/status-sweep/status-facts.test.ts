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
const sweptRow = (prs = [pr(21)]) => ({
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
  test("a Jira snapshot older than the sweep: its own time stands with the Jira lines", () => {
    const text = at("2026-12-13 04:46", { jiraSnapshot: "2026-12-11T08:56:40.380+0100" });
    expect(text).toContain("Jira keys (1), as of the Jira snapshot 2026-12-11 08:56 Oslo time (UTC+01:00), not the sweep's time:");
    expect(text).toContain("- TEST-11 (own) Under utvikling, last changed 2026-11-20");
  });
  test("a snapshot time missing or «none»: said with the Jira lines", () => {
    for (const extra of [{}, { jiraSnapshot: "none" }]) {
      expect(at("2026-12-13 04:46", extra)).toContain("Jira keys (1), from a Jira snapshot whose time the sweep did not store:");
    }
  });
  test("a snapshot time stored with no zone: shown as stored, said to have no zone", () => {
    expect(at("2026-12-13 04:46", { jiraSnapshot: "2026-12-11T08:56:40" })).toContain("Jira keys (1), as of the Jira snapshot 2026-12-11T08:56:40 (zone not stored), not the sweep's time:");
  });
  test("no Jira lines: no snapshot line", () => {
    const text = statusFactsText(input({ ctx: { ...CTX, jiraOn: false }, result: { version: 1, meta: { checkedAt: "2026-12-13 04:46", jiraSnapshot: "2026-12-11T08:56:40.380+0100" }, report: [sweptRow()] } }));
    expect(text).not.toContain("Jira snapshot");
  });
});
