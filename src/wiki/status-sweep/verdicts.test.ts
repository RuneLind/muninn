/**
 * The verdict table (mimir plan `muninn-wiki-status-loop`, «Design» →
 * «Verdicts», and the tests «PR slate» → PR 3 names), one test per table row,
 * each from a row of the copied sweep fixture (`__fixtures__/status-sweep-output.json`,
 * made-up keys) or a variant of one with the field the case turns on changed.
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import { setFrontmatterScalar } from "../../plans/frontmatter.ts";
import { contentHash, decodedStatusNote } from "./page-hash.ts";
import { jiraCommentText, sortStatusRows, statusRow, sweptJira, sweptPrs, sweptRowFor, type StatusRow } from "./status-row.ts";
import { planVerdicts, VERDICT_IDS, VERDICT_TABLE, type CurrentHalf, type VerdictContext, type VerdictId } from "./verdicts.ts";

type Row = Record<string, unknown>;
const fixture = (await Bun.file(path.join(import.meta.dir, "..", "__fixtures__", "status-sweep-output.json")).json()) as { report: Row[] };
/** A deep copy of the fixture's row for `page`, so a variant never leaks into another test. */
const row = (page: string): Row => structuredClone(fixture.report.find((r) => r.page === `plans/${page}.mdx`)!) as Row;
/** The current half as the sweep saw it: nothing changed since. */
const asSwept = (r: Row): CurrentHalf => ({
  planStatus: (r.plan_status as string) ?? null,
  statusDate: (r.status_date as string) ?? null,
  statusNote: (r.status_note as string) ?? null,
  contentHash: (r.contentHash as string) ?? null,
});
const KODE: VerdictContext = { jiraOn: true, prodClaimOn: true, lineBehindOn: true, today: "2026-12-12" };
const MIMIR: VerdictContext = { jiraOn: false, prodClaimOn: false, lineBehindOn: true, today: "2026-12-12" };
const ids = (r: Row, cur: CurrentHalf = asSwept(r), ctx: VerdictContext = KODE): VerdictId[] => planVerdicts(r, cur, ctx).verdicts.map((v) => v.id);
const unknownIds = (r: Row, cur: CurrentHalf = asSwept(r), ctx: VerdictContext = KODE): VerdictId[] => planVerdicts(r, cur, ctx).unknown.map((v) => v.id);
const jiraRow = (r: Row, key: string) => (r.jira as Row[]).find((j) => j.key === key)!;

test("the table covers every verdict but Quiet, which is decided last from the others", () => {
  expect(Object.keys(VERDICT_TABLE)).toEqual(VERDICT_IDS.filter((id) => id !== "quiet"));
});

describe("one test per table row", () => {
  test("Close the plan?: every own key done, the plan in-flight", () => {
    const r = row("two-own-keys");
    jiraRow(r, "TEST-102").status = "Lukket";
    expect(ids(r)).toContain("close-plan");
    const v = planVerdicts(r, asSwept(r), KODE).verdicts.find((x) => x.id === "close-plan")!;
    expect(v.reason).toBe("TEST-101 «Ferdig», TEST-102 «Lukket» in Jira, and the plan is in-flight");
    for (const s of ["blocked", "ready"]) expect(ids(r, { ...asSwept(r), planStatus: s })).toContain("close-plan");
  });
  test("Jira task done: only a fallback key, and it is done; a plain fact", () => {
    const r = row("fallback-key");
    expect(ids(r)).toContain("jira-done");
    expect(ids(r)).not.toContain("close-plan");
  });
  // The fixture row's page: L11 names app#13; swept with plan_status blocked, status_date 2026-12-01, no status_note.
  const LINE_PAGE = ["---", "title: x", "plan_status: blocked", "status_date: 2026-12-01", "owns: [TEST-501]", "---", "", "# x", "", "", "app #13 er åpen.", "app #13 again.", ""];
  const lineReason = (r: Row, lines: string[] | null, note: string | null = null) =>
    planVerdicts(r, { ...asSwept(r), statusNote: note, pageLines: lines }, KODE).verdicts.find((v) => v.id === "line-behind")!.reason;
  test("A line is behind: a line-says flag, the page unchanged", () => {
    expect(lineReason(row("line-says"), LINE_PAGE)).toBe("L11 says app#13 is «open», which its PR state contradicts");
  });
  test("A line is behind: the swept line is shown as current only while the status values are the swept ones", () => {
    const r = row("line-says");
    const asSweptLine = "L11 of the page as swept says app#13 is «open», which its PR state contradicts";
    // Still right moved the date: the frontmatter is not the one the sweep saw.
    expect(lineReason(r, LINE_PAGE.map((l) => l.replace("2026-12-01", "2026-12-12")))).toBe(asSweptLine);
    // A status_note added (one line more), and a page that could not be read.
    expect(lineReason(r, [...LINE_PAGE.slice(0, 5), "status_note: added", ...LINE_PAGE.slice(5)], "added")).toBe(asSweptLine);
    expect(lineReason(r, null)).toBe(asSweptLine);
    // An empty status_note is the sweep's absent one; the date written in double quotes reads the same.
    expect(lineReason(r, [...LINE_PAGE.slice(0, 5), "status_note:", ...LINE_PAGE.slice(5)], "")).toBe("L11 says app#13 is «open», which its PR state contradicts");
    expect(lineReason(r, LINE_PAGE.map((l) => l.replace("status_date: 2026-12-01", 'status_date: "2026-12-01"')))).toBe("L11 says app#13 is «open», which its PR state contradicts");
  });
  test("A line is behind: an empty status_date line is the sweep's \"\", not a line it missed", () => {
    const r = { ...row("line-says"), status_date: "" };
    for (const empty of ["status_date:", 'status_date: ""', "status_date : 2026-12-01"]) {
      expect(lineReason(r, LINE_PAGE.map((l) => (l === "status_date: 2026-12-01" ? empty : l)))).toBe("L11 says app#13 is «open», which its PR state contradicts");
    }
  });
  test("Prod claim to check: a prod-claim flag, the note unchanged, the wiki opted in", () => {
    const r = row("prod-claim");
    expect(ids(r)).toContain("prod-claim");
    // Not opted in: nothing, not «unknown».
    const off = { ...KODE, prodClaimOn: false };
    expect(ids(r, asSwept(r), off)).not.toContain("prod-claim");
    expect(unknownIds(r, asSwept(r), off)).not.toContain("prod-claim");
    // The note changed since the sweep: hidden.
    const changed = planVerdicts(r, { ...asSwept(r), statusNote: "TEST-401: app #12 merget, ikke i prod" }, KODE);
    expect(changed.verdicts.map((v) => v.id)).not.toContain("prod-claim");
    expect(changed.noteChanged).toBe(true);
  });
  test("Prod claim on a PR prs[] does not hold (a note-only PR): no join against prs[]", () => {
    const r = row("note-only-pr");
    expect(r.prs).toEqual([]);
    const v = planVerdicts(r, asSwept(r), KODE).verdicts.find((x) => x.id === "prod-claim")!;
    expect(v.reason).toContain("app#17");
  });
  test("Jira is behind: an own key not done, last changed before the newest merge that counts for it", () => {
    const r = row("two-own-keys");
    // Two own keys: app#11 («TEST-101: first part») counts for TEST-101 only.
    expect(ids(r)).not.toContain("jira-behind");
    (r.prs as Row[])[0]!.title = "TEST-102: second part";
    const v = planVerdicts(r, asSwept(r), KODE).verdicts.find((x) => x.id === "jira-behind")!;
    expect(v.reason).toBe("TEST-102 «Under utvikling» last changed 2026-11-25, before app#11 merged 2026-12-03");
    jiraRow(r, "TEST-102").updated = "2026-12-04T10:00:00";
    expect(ids(r)).not.toContain("jira-behind");
  });
  test("Facts moved: a merge after the current status_date", () => {
    const r = row("prod-claim");
    expect(ids(r)).toContain("facts-moved");
    expect(ids(r, { ...asSwept(r), statusDate: "2026-12-03" })).not.toContain("facts-moved");
  });
  test("Facts moved on a Jira wiki also reads the own keys' change days", () => {
    const r = row("fallback-key"); // TEST-301 changed 12-02 but is a fallback key: not own
    expect(ids(r)).not.toContain("facts-moved");
    const own = row("code-drift"); // TEST-701 (strong) changed 11-01
    expect(ids(own, { ...asSwept(own), statusDate: "2026-10-15" })).toContain("facts-moved");
    expect(ids(own, { ...asSwept(own), statusDate: "2026-10-15" }, MIMIR)).not.toContain("facts-moved");
  });
  test("PR not on the page: a merged PR off the page names an own key", () => {
    const r = row("two-own-keys");
    expect(ids(r)).not.toContain("pr-not-on-page"); // app#14 is open
    (r.untracked as Row[])[0]!.state = "merged";
    const v = planVerdicts(r, asSwept(r), KODE).verdicts.find((x) => x.id === "pr-not-on-page")!;
    expect(v.reason).toBe("merged app#14 names TEST-101, and the page does not name it");
    expect(planVerdicts(r, { ...asSwept(r), contentHash: "0".repeat(64) }, KODE).verdicts.map((x) => x.id)).not.toContain("pr-not-on-page");
  });
  test("Quiet: in-flight, status_date over 30 days old, no other verdict", () => {
    const r = row("code-drift");
    const cur = { ...asSwept(r), statusDate: "2026-11-01" };
    expect(ids(r, cur)).toEqual(["quiet"]);
    expect(ids(r, { ...cur, statusDate: "2026-11-12" })).toEqual([]); // exactly 30 days: not over
    expect(ids(r, { ...cur, planStatus: "blocked" })).toEqual([]);
    // Another verdict takes its place.
    expect(ids(r, { ...cur, statusDate: "2026-10-01" })).toEqual(["facts-moved"]);
  });
});

describe("the plan's explicit cases", () => {
  test("no own key, mixed keys or only a fallback key: never «Close the plan?»", () => {
    for (const page of ["no-key", "two-own-keys", "fallback-key", "draft-and-owned"]) {
      const r = row(page);
      expect(ids(r, { ...asSwept(r), planStatus: "in-flight" })).not.toContain("close-plan");
    }
    // draft-and-owned: TEST-101 is «Ferdig» but only a mention there.
    expect(jiraRow(row("draft-and-owned"), "TEST-101").status).toBe("Ferdig");
  });
  test("an own key missing from the snapshot (status ?) gets no «Close the plan?»", () => {
    const r = row("owner-clash");
    expect(jiraRow(r, "TEST-901").status).toBe("?");
    expect(ids(r)).not.toContain("close-plan");
  });
  test("a missing or unknown swept field reads «unknown», not «nothing behind»", () => {
    const r = row("two-own-keys");
    delete r.jira;
    expect(unknownIds(r)).toEqual(expect.arrayContaining(["close-plan", "jira-behind", "facts-moved", "pr-not-on-page"]));
    const flags = row("line-says");
    delete flags.flags;
    expect(unknownIds(flags)).toContain("line-behind");
    const hash = row("line-says");
    delete hash.contentHash;
    expect(unknownIds(hash)).toContain("line-behind");
    const status = row("two-own-keys");
    delete jiraRow(status, "TEST-102").status;
    jiraRow(status, "TEST-101").status = "Ferdig";
    expect(unknownIds(status)).toContain("close-plan");
    const merge = row("prod-claim");
    delete (merge.prs as Row[])[0]!.mergedAt;
    expect(unknownIds(merge)).toEqual(expect.arrayContaining(["facts-moved", "jira-behind"]));
    // An own key the snapshot lacks: Jira is behind cannot be decided.
    expect(unknownIds(row("lookups-fail"))).toContain("jira-behind");
  });
  test("a `proposed` plan gets neither «Close the plan?» nor «Jira task done»", () => {
    const own = row("two-own-keys");
    jiraRow(own, "TEST-102").status = "Ferdig";
    expect(ids(own, { ...asSwept(own), planStatus: "proposed" })).not.toContain("close-plan");
    const fb = row("fallback-key");
    expect(ids(fb, { ...asSwept(fb), planStatus: "proposed" })).not.toContain("jira-done");
  });
  test("a plan with no swept row is «not swept yet»: no verdict, Quiet included", () => {
    const cur: CurrentHalf = { planStatus: "in-flight", statusDate: "2026-01-01", statusNote: null, contentHash: "x" };
    expect(planVerdicts(null, cur, KODE)).toEqual({ swept: false, verdicts: [], unknown: [], pageChanged: false, noteChanged: false });
  });
  test("on a wiki with no Jira project the Jira verdicts are off and Facts moved counts merges only", () => {
    const r = row("two-own-keys");
    jiraRow(r, "TEST-102").status = "Ferdig";
    (r.untracked as Row[])[0]!.state = "merged";
    expect(ids(r, asSwept(r), MIMIR)).toEqual(["facts-moved"]);
    expect(unknownIds(r, asSwept(r), MIMIR)).toEqual([]);
    const fb = row("fallback-key");
    expect(ids(fb, asSwept(fb), MIMIR)).toEqual([]);
  });
});

describe("the two halves, on a real page text", () => {
  const PAGE = [
    "---",
    "title: Line says",
    "plan_status: blocked",
    "status_date: 2026-12-01",
    "status_note: app #13 åpen",
    "owns: [TEST-501]",
    "---",
    "",
    "# Line says",
    "",
    "app #13 er åpen.",
    "",
  ].join("\n");
  const halfOf = (text: string): CurrentHalf => ({ planStatus: "blocked", statusDate: text.match(/status_date: (\S+)/)![1]!, statusNote: decodedStatusNote(text) ?? null, contentHash: contentHash(text) });
  const swept = () => ({ ...row("line-says"), contentHash: contentHash(PAGE), status_note: "app #13 åpen" });

  test("a row loses «Facts moved» right after «Still right» and keeps «A line is behind»", () => {
    expect(ids(swept(), halfOf(PAGE))).toEqual(expect.arrayContaining(["line-behind", "facts-moved"]));
    const edit = setFrontmatterScalar(PAGE, "status_date", "2026-12-12", { bareDay: true });
    expect(edit.kind).toBe("changed");
    const after = (edit as { content: string }).content;
    const v = planVerdicts(swept(), halfOf(after), KODE);
    expect(v.verdicts.map((x) => x.id)).toContain("line-behind");
    expect(v.verdicts.map((x) => x.id)).not.toContain("facts-moved");
    expect(v.pageChanged).toBe(false);
  });
  test("a row loses «A line is behind» right after a body edit, and says the page changed", () => {
    const after = PAGE.replace("app #13 er åpen.", "app #13 er merget.");
    const v = planVerdicts(swept(), halfOf(after), KODE);
    expect(v.verdicts.map((x) => x.id)).not.toContain("line-behind");
    expect(v.unknown.map((x) => x.id)).not.toContain("line-behind");
    expect(v.pageChanged).toBe(true);
  });
});

describe("the row around the verdicts", () => {
  test("the facts summary: PRs with merge day and release, own and fallback keys with status and change day", () => {
    const r = row("two-own-keys");
    expect(sweptPrs(r)).toEqual([{ id: "example/app#11", url: "https://github.com/example/app/pull/11", title: "TEST-101: first part", state: "MERGED", mergedDay: "2026-12-03", release: "26.338.1", inProd: true }]);
    expect(sweptJira(r)).toEqual([
      { key: "TEST-101", status: "Ferdig", changedDay: "2026-11-20", own: true },
      { key: "TEST-102", status: "Under utvikling", changedDay: "2026-11-25", own: true },
    ]);
    expect(sweptJira(row("fallback-key")).map((j) => [j.key, j.own])).toEqual([["TEST-301", false]]);
  });
  test("Copy Jira comment: the PRs merged since an open own key last changed, with release words", () => {
    const r = row("two-own-keys");
    expect(jiraCommentText("Two own keys", sweptPrs(r), sweptJira(r))).toBeNull(); // app#11 carries TEST-101 only
    (r.prs as Row[])[0]!.title = "TEST-101/TEST-102: both parts";
    expect(jiraCommentText("Two own keys", sweptPrs(r), sweptJira(r))).toBe(
      "Two own keys\n\nTEST-102: merget siden saken sist ble endret (25.11.2026):\n- app #11, merget 03.12.2026, i release 26.338.1",
    );
    const lf = row("lookups-fail");
    // TEST-703 is not in the snapshot: no change day, no comment.
    expect(jiraCommentText("x", sweptPrs(lf), sweptJira(lf))).toBeNull();
    const pc = row("prod-claim");
    expect(jiraCommentText("P", sweptPrs(pc), sweptJira(pc))).toContain("app #12, merget 03.12.2026, ikke i en publisert release ennå");
  });
  test("statusRow: no Jira keys or comment on a wiki with no Jira project", () => {
    const r = row("two-own-keys");
    const s = statusRow({ relPath: "plans/two-own-keys.mdx", title: "Two own keys" }, { ...asSwept(r), fileHash: "h" }, r, MIMIR);
    expect(s.jira).toEqual([]);
    expect(s.jiraComment).toBeNull();
    expect(s.prs).toHaveLength(1);
  });
  test("the list order: a verdict first, then the other swept rows, «not swept yet» last", () => {
    const mk = (title: string, swept: boolean, n: number): StatusRow =>
      ({ relPath: `plans/${title}.mdx`, title, swept, verdicts: Array.from({ length: n }, () => ({ id: "quiet", label: "Quiet", reason: "" })) }) as unknown as StatusRow;
    expect(sortStatusRows([mk("c", false, 0), mk("b", true, 0), mk("z", true, 1), mk("a", true, 2)]).map((r) => r.title)).toEqual(["a", "z", "b", "c"]);
  });
  test("sweptRowFor finds the page's row; a page the run did not sweep has none", () => {
    expect(sweptRowFor(fixture, "plans/bom.mdx")?.title).toBe("TEST-103: A page that opens with a byte-order mark");
    expect(sweptRowFor(fixture, "plans/deleted-since-the-index.mdx")).toBeNull();
    expect(sweptRowFor(null, "plans/bom.mdx")).toBeNull();
  });
});
