/**
 * The Status row's facts text for Discuss (mimir plan `muninn-wiki-status-loop`,
 * PR 5): what the row shows, as text; the bound and its cut marker; each
 * missing-facts case said, never silent. Made-up keys and repos only.
 */
import { describe, expect, test } from "bun:test";
import { STATUS_FACTS_MAX } from "../discuss-bounds.ts";
import { contentHash } from "./page-hash.ts";
import { statusRow } from "./status-row.ts";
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
    expect(text).toContain("Status sweep as of 2026-12-12 05:00: the facts below are as of then");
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
    expect(text).toContain("The stored sweep (as of 2026-12-12 05:00) has no row for this page: it is not swept yet");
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
