/**
 * The STALE tab's pure half (`wiki-stale-tab.ts`): the two counts (D26), only
 * confirmed hits shown (D11), the buckets with To check open, Draft fix
 * read-only, and the hide rules on the read slice and a read-only instance.
 */
import { describe, expect, test } from "bun:test";
import { CHAT_PALETTE_TOKENS, PALETTE_ONLY_TOKENS, PALETTE_REQUIRED_TOKENS } from "./palettes.ts";
import { confirmedHits, draftFixHtml, openUnknown, STALE_SHELL_HTML, STALE_TAB_TITLE, staleBodyHtml, staleChangeHtml, staleCounts, staleCountsShown, staleFixKey, staleFixResultNotice, staleOpenCount, staleOpenToken, stalePassageHtml, staleRecState, staleTabBadge, staleWhyLine, wikiStaleTabStyles, type StaleLinkingView, type StaleReportView } from "./wiki-stale-tab.ts";
import { staleOpenState } from "../../../wiki/stale-open.ts";
import { WIKI_READ_SLICE_HIDDEN_SELECTOR } from "./wiki-read-slice.ts";
import {
  WIKI_READONLY_BLOCKED_SELECTOR,
  WIKI_READONLY_EGRESS_SELECTOR,
  WIKI_READONLY_INSTANCE_CLASS,
  WIKI_READONLY_INSTANCE_HIDDEN_SELECTOR,
  wikiReadonlyStyles,
} from "./wiki-readonly-client.ts";

const report: StaleReportView = {
  page: { relPath: "repos/x.md", title: "X" },
  changed: true,
  hits: [
    { line: 124, target: "plans/p.mdx", said: ["proposed"], now: "shipped", text: "- [[plans/p]] — forslag 22.10", confirmation: { verdict: "stale", reason: "shipped 22.10", edit: { old: "forslag 22.10", new: "levert 22.10", home: "" } } },
    { line: 128, target: "plans/q.mdx", said: ["proposed"], now: "in-flight", text: "UNCONFIRMED LINE", confirmation: "unconfirmed" },
    { line: 131, target: "plans/q.mdx", said: ["proposed"], now: "in-flight", text: "NOT A STATUS LINE", confirmation: { verdict: "not-status", reason: "two drafts" } },
  ],
  buckets: {
    counts: { toCheck: 2, mentions: 1, pointers: 0, history: 1, changedSince: 0 },
    linking: [
      { relPath: "repos/api.md", title: "API", bucket: "toCheck", passages: [{ line: 59, text: "merge queue since 03.10", claim: "date" }], verdict: { verdict: "stale", reason: "misses the pin rule", edit: { old: "merge queue", new: "merge queue and pins" } } },
      { relPath: "repos/console.md", title: "Console", bucket: "toCheck", passages: [{ line: 43, text: "ikke merget", claim: "in-flight" }] },
      { relPath: "notes/m.md", title: "M", bucket: "mentions", passages: [] },
      { relPath: "archive/a.md", title: "A", bucket: "history", passages: [] },
    ],
  },
};

describe("the STALE tab", () => {

  test("an unconfirmed hit and a not-a-status hit are not shown; the confirmed one is, with its Draft fix", () => {
    expect(confirmedHits(report).map((h) => h.line)).toEqual([124]);
    const html = staleBodyHtml(report);
    expect(html).toContain("L124");
    expect(html).not.toContain("UNCONFIRMED LINE");
    expect(html).not.toContain("NOT A STATUS LINE");
    expect(html).toContain("⚠ 1 stale status line · 1 linking page out of date · 1 unchecked");
    expect(html).toContain('data-stale-verdict="true" data-kind="status-line" data-stale-page="repos/x.md" data-line="124" data-target="plans/p.mdx"');
  });

  test("Draft fix shows both styles read-only and escapes the text", () => {
    const html = draftFixHtml({ old: "<b>x</b>", new: "y", home: "" });
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("Update the text");
    expect(html).toContain("Point to the home");
    expect(html).toContain("<em>(removed)</em>");
    expect(html).not.toContain("<button");
    expect(draftFixHtml(null)).toBe("");
  });
});

describe("slice R: counts, the change box, the recommendation and readable passages", () => {
  const AT = Date.UTC(2026, 11, 7, 12); // 07.12 in Oslo
  const row = (relPath: string, verdict?: string, extra: Partial<StaleLinkingView> = {}): StaleLinkingView =>
    ({ relPath, title: relPath, bucket: "toCheck", passages: [{ line: 3, text: `see [[hub]] on 23.05`, claim: "date" }], ...(verdict ? { verdict: { verdict, checkedBy: "reader" } } : {}), ...extra }) as StaleLinkingView;
  const rep = (rows: StaleLinkingView[], extra: Partial<StaleReportView> = {}): StaleReportView => ({
    page: { relPath: "plans/hub.md", title: "The Hub" },
    hits: [],
    buckets: { changedAtMs: AT, counts: { toCheck: rows.filter((r) => r.bucket === "toCheck").length }, linking: rows },
    ...extra,
  });

  test("D35: every verdict sorts a To-check page into settled, out of date or unchecked", () => {
    expect(["true", "not-status", "fixed", "stale", "unsure", undefined, null, "other"].map((v) => staleOpenState(v))).toEqual(["settled", "settled", "settled", "outOfDate", "unchecked", "unchecked", "unchecked", "unchecked"]);
    // A `fixed` page sits in Changed since on the report and still counts as settled; toCheck stays the bucket size.
    const c = staleCounts(rep([row("a", "true"), row("b", "stale"), row("c", "unsure"), row("d"), row("e", "fixed", { bucket: "changedSince" })]));
    expect(c).toMatchObject({ toCheck: 4, settled: 2, outOfDate: 1, unchecked: 2, changedAtMs: AT });
    expect(staleOpenCount(c)).toBe(3);
  });

  test("D35: unavailable verdicts or `fixed` rows make the open counts unknown, never 0", () => {
    const down = staleCounts(rep([row("a"), row("b")], { verdicts: "unavailable" }));
    expect({ unknown: openUnknown(down), token: staleOpenToken(down), shown: staleCountsShown(down) }).toEqual({ unknown: true, token: "?", shown: true });
    const fixedDown = staleCounts(rep([row("a", "true")], { fixed: "unavailable" }));
    expect({ unknown: openUnknown(fixedDown), token: staleOpenToken(fixedDown), rec: staleRecState(fixedDown) }).toEqual({ unknown: true, token: "?", rec: "unknown" });
    // Nothing to check: 0 is exact whatever the store.
    expect(openUnknown(staleCounts(rep([], { verdicts: "unavailable" })))).toBe(false);
  });

  test("the recommendation follows the state; Done says it compares this change only", () => {
    const html = (rows: StaleLinkingView[]) => staleBodyHtml(rep(rows));
    expect(html([row("a"), row("b", "true")])).toContain('data-stale-rec="check"');
    expect(html([row("a"), row("b", "true")])).toContain("<b>Run Check.</b>");
    expect(html([row("a"), row("b", "true")])).toContain('id="wikiStaleCheckBtn"');
    const fix = html([row("a", "stale"), row("b")]);
    expect(fix).toContain('data-stale-rec="fix"');
    expect(fix).toContain("<b>Fix 1 page.</b>");
    expect(fix).toContain("1 still unchecked.");
    const done = html([row("a", "true"), row("b", "not-status")]);
    expect(done).toContain('data-stale-rec="done"');
    expect(done).toContain("All 2 linking pages agree with the change on 07.12. This compares the links with this change only");
    expect(done).not.toContain('id="wikiStaleCheckBtn"');
    // While Check runs, its bar shows whatever the state.
    expect(staleBodyHtml(rep([row("a", "true")]), { checking: true })).toContain('id="wikiStaleCheckBtn"');
    expect(done).toContain('data-stale-meter="2·0·0"');
  });

  test("open pages first, out of date before unchecked; settled ones folded under «Agree (N)»", () => {
    const html = staleBodyHtml(rep([row("a", "true"), row("b"), row("c", "stale"), row("d", "fixed", { bucket: "changedSince" })]));
    const order = [...html.matchAll(/data-stale-linking="([^"]+)"/g)].map((m) => m[1]);
    expect(order).toEqual(["c", "b", "a", "d"]);
    expect(html).toMatch(/<details class="wiki-stale-bucket" data-bucket="agree" data-stale-open="bucket:agree"><summary>Agree \(2\)<\/summary>/);
    // The reader's last fold state is kept.
    expect(staleBodyHtml(rep([row("a", "true")]), { open: { "bucket:agree": true } })).toContain('data-stale-open="bucket:agree" open>');
  });

  test("the change box: commits with their dates, the bounded diff, and each note", () => {
    const box = staleChangeHtml({ commits: [{ ms: AT, subject: "hub: <the pin> moves" }], moreCommits: 2, diff: { removed: ["- old <b>"], added: ["+ new"], more: 3 } });
    expect(box).toContain('<span class="wiki-stale-cdate">07.12</span> <code>hub: &lt;the pin&gt; moves</code>');
    expect(box).toContain("+2 more commits");
    expect(box).toContain('<div class="del">− - old &lt;b&gt;</div>');
    expect(box).toContain('<div class="ins">+ + new</div>');
    expect(box).toContain("+3 more changed lines");
    expect(staleChangeHtml({ commits: [], diff: null, note: "uncommitted edits" })).toContain("Uncommitted edits");
    expect(staleChangeHtml({ commits: [], diff: null, note: "new page" })).toContain("A new page");
    expect(staleChangeHtml({ commits: [], diff: null, note: "diff unavailable" })).toContain("The net diff is unavailable.");
    expect(staleChangeHtml({ commits: [], commitsUnavailable: true, diff: null })).toContain("The commits could not be read.");
    expect(staleChangeHtml(undefined)).toBe("");
    // The tab shows it right after the head on a changed page.
    expect(staleBodyHtml(rep([row("a")], { change: { commits: [{ ms: AT, subject: "s" }], diff: null, note: "new page" } }))).toContain("data-stale-change");
  });

  test("a passage: links as labels, the link to this page marked, dates by the claim rule, all escaped", () => {
    const self = { relPath: "plans/hub.md", title: "The Hub" };
    expect(stalePassageHtml("Run [[plans/hub|the run]] on 23.10, see [[plans/other]] and [x](../plans/hub.md).", self)).toBe(
      'Run <span class="wiki-stale-self" data-stale-self>→ the run</span> on <span class="wiki-stale-date" data-stale-date>23.10</span>, see <span class="wiki-stale-wl">other</span> and <span class="wiki-stale-self" data-stale-self>→ x</span>.',
    );
    // A bare stem link to this page shows its title; the claim rule's non-dates stay plain.
    expect(stalePassageHtml("[[hub]] on Opus 4.6 and v1.2, kjørt 2026-10-23 og 4.11.2026", self)).toBe(
      '<span class="wiki-stale-self" data-stale-self>→ The Hub</span> on Opus 4.6 and v1.2, kjørt <span class="wiki-stale-date" data-stale-date>2026-10-23</span> og <span class="wiki-stale-date" data-stale-date>4.11.2026</span>',
    );
    // Dates in code spans and link paths are not marked (masked as the claim rule masks them).
    expect(stalePassageHtml("`23.10` [[plans/2026-10-23-x|x]]", self)).not.toContain("wiki-stale-date");
    const hostile = stalePassageHtml(`<img src=x onerror=1> [[a|<b>"</b>]] [[hub|<i>]]`, self);
    expect(hostile).not.toMatch(/<img|<b>|<i>/);
    expect(hostile).toContain("&lt;img src=x onerror=1&gt;");
  });

  test("each card says why it is there", () => {
    expect(staleWhyLine({ passages: [{ line: 1, text: "", claim: "date" }], lastChangeMs: AT })).toBe("Names a date next to a link to this page · last changed 07.12");
    expect(staleWhyLine({ passages: [{ line: 1, text: "", claim: "in-flight" }, { line: 2, text: "", claim: "PR" }, { line: 3, text: "", claim: "count" }] })).toBe(
      "Names a status word («in-flight»), a PR and a count next to a link to this page",
    );
  });
});

describe("the shown page's one writer (A9)", () => {
  // Leaving the shown page aborts its Check in `setCurrentRelPath`, so a new
  // way off a page that assigned `currentRelPath` itself would skip the abort.
  test("wiki-browser.ts assigns currentRelPath only inside setCurrentRelPath", async () => {
    const src = await Bun.file(new URL("./wiki-browser.ts", import.meta.url)).text();
    const writes = src.split("\n").filter((l) => /\bcurrentRelPath\s*=(?!=)/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    expect(writes.map((l) => l.trim())).toEqual(["currentRelPath = relPath;"]);
    // Every view change moves the STALE tab with it; which view may paint is `enterView`'s token (R2B4).
    expect(src).toMatch(/function setCurrentRelPath\(relPath: string \| null\): void \{\n  currentRelPath = relPath;\n  staleFollowShownPage\(relPath\);\n\}/);
    // The tab's half lives in the stale controller since the split (C3): another page's Check ends there.
    const ctl = await Bun.file(new URL("./wiki-stale-controller.ts", import.meta.url)).text();
    expect(ctl).toMatch(/export function staleFollowShownPage\(relPath: string \| null\): void \{\n  if \(staleCheckRun && staleCheckRun\.relPath !== relPath\) abortStaleCheck\(\);\n  staleFollowPage\(relPath\);\n\}/);
  });
});
