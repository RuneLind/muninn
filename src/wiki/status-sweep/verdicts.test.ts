/**
 * The verdict table (mimir plan `muninn-wiki-status-loop`, «Design» →
 * «Verdicts», and the tests «PR slate» → PR 3 names), one test per table row,
 * each from a row of the copied sweep fixture (`__fixtures__/status-sweep-output.json`,
 * made-up keys) or a variant of one with the field the case turns on changed.
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import { setFrontmatterScalar } from "../../plans/frontmatter.ts";
import { prMentions } from "../live-facts.ts";
import { nothingBehind } from "./nothing-behind.ts";
import { contentHash, decodedStatusNote } from "./page-hash.ts";
import { jiraCommentText, sortStatusRows, statusRow, sweptJira, sweptPrs, sweptRowFor, type StatusRow } from "./status-row.ts";
import { planVerdicts, titleNamesKey, VERDICT_IDS, VERDICT_TABLE, type CurrentHalf, type VerdictContext, type VerdictId } from "./verdicts.ts";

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

describe("rule U: a failed PR lookup leaves no «no» it could have changed", () => {
  const TLS = "gh pr view failed: net/http: TLS handshake timeout";
  const failed = (r: Row, id: string, failure = TLS): Row => ({ ...r, failedLookups: [{ id, failure }] });

  test("Jira is behind turns unknown only with an own key not done", () => {
    const r = row("escaped-note"); // one own key, «Under utvikling», no PR
    expect(unknownIds(r)).toEqual([]);
    expect(unknownIds(failed(r, "example/app#50"))).toEqual(["line-behind", "jira-behind", "facts-moved"]);
    jiraRow(r, "TEST-601").status = "Ferdig";
    expect(unknownIds(failed(r, "example/app#50"))).toEqual(["line-behind", "facts-moved"]);
  });

  test("a verdict that is off stays off, and one that fired stays", () => {
    const r = failed(row("line-says"), "example/app#50");
    expect(ids(r)).toContain("line-behind");
    expect(unknownIds(r, asSwept(r), { ...KODE, lineBehindOn: false })).not.toContain("line-behind");
  });

  test("Prod claim turns unknown when the note names the PR, also when only its release lookup failed", () => {
    const r = { ...row("escaped-note"), status_note: "app #50 er i prod" };
    const cur = asSwept(r);
    for (const failure of [TLS, "release list for example/app failed"]) expect(unknownIds(failed(r, "example/app#50", failure), cur)).toContain("prod-claim");
    expect(unknownIds(failed(r, "example/app#5"), cur)).not.toContain("prod-claim");
    expect(unknownIds(failed(r, "example/app#50"), cur, { ...KODE, prodClaimOn: false })).not.toContain("prod-claim");
  });

  test("a PR GitHub does not know and a failed release lookup are no «not checked»", () => {
    for (const failure of ["gh pr view failed: GraphQL: Could not resolve to a PullRequest with the number of 50.", "compare abc...1.0 in example/app failed"]) {
      const v = planVerdicts(failed(row("escaped-note"), "example/app#50", failure), asSwept(row("escaped-note")), KODE);
      expect([v.notChecked, v.unknown]).toEqual([[], []]);
    }
  });

  const NO_REL = "release list for example/app failed";
  /** One own key not done, and app#50 merged before both `status_date` and the key's last change. */
  const read = (inProd: boolean | null): Row => ({ ...row("escaped-note"), prs: [{ repo: "example/app", number: 50, state: "MERGED", mergedAt: "2026-10-01T10:00:00Z", title: "Fifty", inProd }] });

  test("a failed release lookup turns «A line is behind» unknown, and no verdict that reads no release state", () => {
    for (const failure of [NO_REL, "compare abc...1.0 in example/app failed", "merge commit lookup on main in example/app failed"]) {
      const v = planVerdicts(failed(read(null), "example/app#50", failure), asSwept(read(null)), KODE);
      expect(v.unknown.map((u) => [u.id, u.reason])).toEqual([["line-behind", "the release lookup of app#50 failed, so whether it is in prod is not known"]]);
      expect([v.notChecked, v.releaseUnknown, nothingBehind(v)]).toEqual([[], ["example/app#50"], false]);
    }
  });

  test("a release lookup that failed after the sweep knew whether the PR is in prod leaves the row as it is", () => {
    for (const inProd of [true, false]) {
      const v = planVerdicts(failed(read(inProd), "example/app#50", "compare abc...1.0 in example/app failed"), asSwept(read(inProd)), KODE);
      expect([v.unknown, nothingBehind(v)]).toEqual([[], true]);
    }
  });

  test("with both release verdicts off, a failed release lookup still keeps the row from «nothing behind» and Quiet", () => {
    const off = { ...KODE, lineBehindOn: false, prodClaimOn: false };
    const r = failed(read(null), "example/app#50", NO_REL);
    const v = planVerdicts(r, asSwept(r), off);
    expect([v.verdicts, v.unknown, nothingBehind(v)]).toEqual([[], [], false]);
    const old = planVerdicts(r, { ...asSwept(r), statusDate: "2026-11-01" }, off);
    expect([old.verdicts, old.unknown.map((u) => u.reason)]).toEqual([[], ["status_date 2026-11-01 is 41 days old, but the release lookup of app#50 failed, so whether it is in prod is not known"]]);
  });

  test("Facts moved stays «no» when status_date is the sweep's day or later; the row still says the PR was not checked", () => {
    const r = failed(row("escaped-note"), "example/app#50");
    const at = (statusDate: string | null, sweptAt: string | null, today = "2026-12-12") => planVerdicts(r, { ...asSwept(r), statusDate }, { ...KODE, today, sweptAt });
    const facts = (v: ReturnType<typeof at>) => v.unknown.some((u) => u.id === "facts-moved");
    expect(["2026-12-10", "2026-12-11", "2026-12-12"].map((d) => facts(at(d, "2026-12-11 05:00")))).toEqual([true, false, false]);
    // The sweep's day is not known: nothing rules a later merge out.
    expect(facts(at("2026-12-12", null))).toBe(true);
    const v = at("2026-12-12", "2026-12-11 05:00");
    expect([v.notChecked, nothingBehind(v)]).toEqual([["example/app#50"], false]);
    // An old sweep: no other verdict waits for the PR, and Quiet must still not say nothing moved.
    const old = planVerdicts(r, { ...asSwept(r), statusDate: "2026-12-11" }, { ...MIMIR, lineBehindOn: false, today: "2027-02-01", sweptAt: "2026-12-11 05:00" });
    expect([old.verdicts, old.unknown.map((u) => u.id)]).toEqual([[], ["quiet"]]);
  });

  test("Prod claim: a note that writes a repo names that repo's PR only; a bare number matches on the number", () => {
    const prGrammar = { owner: "example", aliases: { lib: "lib", web: "app", ext: "other/app" }, noProd: [] };
    const names = (note: string, grammar: typeof prGrammar | null = prGrammar) => {
      const r = { ...failed(row("escaped-note"), "example/app#50"), status_note: note };
      return unknownIds(r, asSwept(r), { ...KODE, prGrammar: grammar }).includes("prod-claim");
    };
    const mine = ["example/app#50 er i prod", "Example/App#50", "app#50", "app #50", "web #50", "web#50", "https://github.com/example/app/pull/50 er i prod", "#50 er i prod", "PR #50", "PR#50", "merget #50", "lib #50 og app #50", "lib #50, #50", "tool#50"];
    const others = ["example/lib#50 er i prod", "other/app#50", "lib #50", "lib#50", "ext #50", "my-lib #50", "https://github.com/example/lib/pull/50", "lib PR #50", "app #5", "#500"];
    expect(mine.filter((n) => !names(n))).toEqual([]);
    expect(others.filter((n) => names(n))).toEqual([]);
    // A one-digit short form is past the reader's pattern; its alias still says which repo.
    const five = (note: string) => {
      const r = { ...failed(row("escaped-note"), "example/app#5"), status_note: note };
      return unknownIds(r, asSwept(r), { ...KODE, prGrammar }).includes("prod-claim");
    };
    expect(["web #5", "app #5", "lib #5", "ext #5"].map(five)).toEqual([true, true, false, false]);
    // With no grammar the owner-qualified and hyphenated forms still say which repo; the sweep's own aliases are not known here.
    expect(["example/lib#50", "my-lib #50", "my-app#50", "app #50", "lib#50"].map((n) => names(n, null))).toEqual([false, false, false, true, true]);
    const own = { ...failed(row("escaped-note"), "example/my-app#50"), status_note: "my-app #50 er i prod" };
    expect(unknownIds(own)).toContain("prod-claim");
  });

  test("Prod claim: only a word the sweep reads as a repo makes a «#n» another repo's", () => {
    const prGrammar = { owner: "example", aliases: { app: "app", web: "app", lib: "lib" }, noProd: [] };
    /** Note → is the claim unknown, and does the sweep's reader find app#150 in it. */
    const TABLE: [string, boolean, boolean][] = [
      ["#150", true, true],
      ["(#150)", true, true],
      ["PR #150", true, true],
      ["PR-en #150", true, true],
      ["PR-ene #149 og #150", true, true],
      ["PR-lib #150", true, true],
      ["TEST-9 #150", true, true],
      ["nr.#150", true, true],
      ["tool #150", true, true],
      ["app#150", true, true],
      ["app #150", true, true],
      ["app PR #150", true, true],
      ["web#150", true, true],
      ["web #150", true, true],
      ["lib #149 og #150", true, true],
      ["https://github.com/example/app/pull/150", true, true],
      // The sweep reads no PR in these, so nothing says whose they are.
      ["PR#150", true, false],
      ["TEST-9#150", true, false],
      ["tool#150", true, false],
      ["lib#150", false, false],
      ["lib #150", false, false],
      ["lib PR #150", false, false],
      ["my-lib #150", false, false],
      ["my-lib#150", false, false],
      ["owner/lib#150", false, false],
      ["owner/app#150", false, false],
      ["https://github.com/example/lib/pull/150", false, false],
      ["#1500", false, false],
    ];
    const got = TABLE.map(([note]) => {
      const r = { ...failed(row("escaped-note"), "example/app#150"), status_note: `${note} er i prod` };
      const unknown = unknownIds(r, asSwept(r), { ...KODE, prGrammar }).includes("prod-claim");
      return [note, unknown, prMentions(`${note} er i prod`, prGrammar, "app").some((m) => m.id === "example/app#150")];
    });
    expect(got).toEqual(TABLE);
  });

  test("Prod claim: a release lookup that failed after the row could tell leaves the claim as it is", () => {
    const claim = (state: string, inProd: boolean | null) => {
      const r: Row = { ...failed(read(null), "example/app#50", "compare abc...1.0 in example/app failed"), status_note: "app #50 er i prod" };
      r.prs = [{ repo: "example/app", number: 50, state, mergedAt: state === "MERGED" ? "2026-10-01T10:00:00Z" : null, title: "Fifty", inProd }];
      return unknownIds(r).includes("prod-claim");
    };
    expect([claim("MERGED", true), claim("MERGED", false), claim("OPEN", null), claim("CLOSED", null), claim("MERGED", null)]).toEqual([false, false, false, false, true]);
  });

  test("Facts moved is unknown on a page with no status_date, also when the sweep's day is known", () => {
    const r = { ...failed(row("escaped-note"), "example/app#50"), jira: [] };
    const v = planVerdicts(r, { ...asSwept(r), statusDate: null }, { ...MIMIR, sweptAt: "2026-12-11 05:00" });
    expect(v.unknown.find((u) => u.id === "facts-moved")?.reason).toBe("the lookup of app#50 failed, so its state is not known");
  });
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
  // The fixture row's flag: L11 of its page names app#13; swept with plan_status blocked, status_date 2026-12-01, no status_note.
  const asSweptLine = "L11 of the page as swept says app#13 is «open», which its PR state contradicts";
  const lineReason = (r: Row, cur: Partial<CurrentHalf> = {}) =>
    planVerdicts(r, { ...asSwept(r), ...cur }, KODE).verdicts.find((v) => v.id === "line-behind")!.reason;
  test("A line is behind: a line-says flag, the page unchanged: the number is the swept page's", () => {
    expect(lineReason(row("line-says"))).toBe(asSweptLine);
  });
  test("A line is behind: the number stays the swept page's whatever the status values now (the hash skips their lines)", () => {
    const r = row("line-says");
    // Still right moved the date; a status_note added, empty or not; the status changed.
    for (const cur of [{ statusDate: "2026-12-12" }, { statusNote: "" }, { statusNote: "added" }, { planStatus: "in-flight" }]) expect(lineReason(r, cur)).toBe(asSweptLine);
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
    expect(planVerdicts(null, cur, KODE)).toEqual({ swept: false, verdicts: [], unknown: [], notChecked: [], releaseUnknown: [], pageChanged: false, noteChanged: false });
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
    expect(sweptPrs(r)).toEqual([{ id: "example/app#11", url: "https://github.com/example/app/pull/11", title: "TEST-101: first part", state: "MERGED", mergedDay: "2026-12-03", release: "26.338.1", releaseDay: "2026-12-04", inProd: true, noProd: false }]);
    const flag = (noProd: unknown) => sweptPrs({ prs: [{ repo: "o/r", number: 1, state: "MERGED", inProd: null, noProd }] })[0]!.noProd;
    expect([flag(true), flag(false), flag(undefined), flag("true"), flag(1)]).toEqual([true, false, false, false, false]);
    // the release's day is read only with its tag, and only from a day
    const pr = (firstProd: unknown) => sweptPrs({ prs: [{ repo: "o/r", number: 1, state: "MERGED", inProd: true, firstProd }] })[0]!;
    expect([pr({ tag: "t1", publishedAt: "2026-12-04T08:00:00Z" }).releaseDay, pr({ tag: "t1", publishedAt: "soon" }).releaseDay, pr({ publishedAt: "2026-12-04T08:00:00Z" }).releaseDay, pr(null).releaseDay]).toEqual(["2026-12-04", null, null, null]);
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

describe("titleNamesKey: the key in full, no letter, digit or _ on either side", () => {
  test("a longer number on the right does not name the shorter key", () => {
    expect(titleNamesKey("TEST-110: more", "TEST-11")).toBe(false);
  });
  test("a _ on the left does not name the key", () => {
    expect(titleNamesKey("fix_TEST-11 now", "TEST-11")).toBe(false);
  });
  test("spaces on both sides name it", () => {
    expect(titleNamesKey("fix TEST-11 now", "TEST-11")).toBe(true);
  });
});
