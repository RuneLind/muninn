/**
 * The STALE tab's pure half (`wiki-stale-tab.ts`): the two counts (D26), only
 * confirmed hits shown (D11), the buckets with To check open, Draft fix
 * read-only, and the hide rules on the read slice and a read-only instance.
 */
import { describe, expect, test } from "bun:test";
import { CHAT_PALETTE_TOKENS, PALETTE_ONLY_TOKENS, PALETTE_REQUIRED_TOKENS } from "./palettes.ts";
import { confirmedHits, draftFixHtml, openUnknown, STALE_SHELL_HTML, STALE_TAB_TITLE, staleBodyHtml, staleChangeHtml, staleCounts, staleCountsShown, staleFixKey, staleFixResultNotice, staleOpenCount, staleOpenToken, stalePassageHtml, staleRecState, staleTabBadge, staleWhyLine, wikiStaleTabStyles, type StaleLinkingView, type StaleReportView } from "./wiki-stale-tab.ts";
import * as tab from "./wiki-stale-tab.ts";
import { staleOpenState } from "../../../wiki/stale-open.ts";
import { dateSpans } from "../../../wiki/date-dm.ts";
import { maskLineCodeSpans } from "../../../format/code-spans.ts";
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
    expect(stalePassageHtml("Run [[plans/hub|the run]] on 23.10, see [[plans/other]] and [x](../plans/hub.md).", self, "notes/a.md")).toBe(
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

  describe("fix round 1 batch 2: the passage renderer", () => {
    const self = { relPath: "plans/foo.mdx", title: "Foo" };
    const from = "plans/bar.md";
    const selfMarks = (h: string) => (h.match(/data-stale-self/g) ?? []).length;
    const dates = (h: string) => [...h.matchAll(/data-stale-date>([^<]*)</g)].map((m) => m[1]);

    test("1: an external URL or a same-stem page in another folder is not this page; a relative link that resolves to it is", () => {
      for (const t of ["[docs](https://example.com/foo)", "[docs](//example.com/foo.md)", "[x](../archive/foo.md)", "[x](foo.html)", "[[archive/foo]]", "[x](/plans/foo.md)", "[x](mailto:/../foo.md)"]) {
        expect([t, selfMarks(stalePassageHtml(t, self, from))]).toEqual([t, 0]);
      }
      expect(selfMarks(stalePassageHtml("[the docs](https://example.com/guide/index.html)", { relPath: "plans/index.md", title: "I" }, from))).toBe(0);
      for (const t of ["[y](foo.md)", "[y](./foo.mdx#part)", "[y](../plans/foo.mdx)", "[y](foo%2Emdx)", "[[plans/foo]]", "[[foo]]"]) {
        expect([t, selfMarks(stalePassageHtml(t, self, from))]).toEqual([t, 1]);
      }
      // A wikilink by the page's title is the page's own, as the index resolves titles.
      expect(selfMarks(stalePassageHtml("[[the foo page]]", { relPath: "plans/foo.mdx", title: "The Foo Page" }, from))).toBe(1);
      // Resolved from the LINKING page's folder: the same text from another folder is another page.
      expect(selfMarks(stalePassageHtml("[y](foo.md)", self, "archive/bar.md"))).toBe(0);
      expect(selfMarks(stalePassageHtml("[y](../plans/foo.md)", self, "archive/bar.md"))).toBe(1);
    });

    test("2: a wikilink the window cut off is a chip, never raw `[[`, and its path holds no date", () => {
      const tail = stalePassageHtml("… slutter i [[plans/2026-10-13-melosys-8351-da…", self, from);
      expect(tail).not.toContain("[[");
      expect(tail).not.toContain("data-stale-date");
      expect(tail).toContain('<span class="wiki-stale-wl wiki-stale-cut">2026-10-13-melosys-8351-da</span>…');
      const head = stalePassageHtml("…45-inspeksjon-sql|første simulering 03.07]] til 13.10", self, from);
      expect(head).not.toContain("]]");
      expect(dates(head)).toEqual(["13.10"]);
      // Not at a cut edge: a stray `[[` is the page's own text, left as it is.
      expect(stalePassageHtml("a [[b 23.10", self, from)).toContain("[[b");
    });

    test("3: code spans are literal, a date in a markdown label is marked, a target with balanced parentheses is one link", () => {
      const code = stalePassageHtml("kode `[[foo]]` og `23.10` her", self, from);
      expect(code).toBe('kode <code class="wiki-stale-code">[[foo]]</code> og <code class="wiki-stale-code">23.10</code> her');
      expect(dates(stalePassageHtml("[shipped 07.12](foo.mdx)", self, from))).toEqual(["07.12"]);
      expect(stalePassageHtml("[x](https://ex.com/a_(b)_c) etter", self, from)).toBe('<span class="wiki-stale-wl">x</span> etter');
      const hostile = stalePassageHtml("<script>a</script> [<script>](foo.md) `<b>` [[x|<i>]]", self, from);
      expect(hostile).not.toMatch(/<script|<b>|<i>/);
      expect(hostile).toContain("→ &lt;script&gt;");
      // Text before a date or code mark is escaped too.
      expect(stalePassageHtml("<img src=x> 23.10 <i>`c`", self, from)).not.toMatch(/<img|<i>/);
    });

    // Parity (D37): the dates marked are exactly the dates the claim rule reads,
    // on the text masked as `passageClaimSpan` masks it (its own regexes, copied):
    // code spans, whole wikilinks, `](target)`. A link the window cut was whole on
    // the full line the claim rule read, so it is masked whole here too.
    const claimMasked = (t: string) => {
      const fill = (x: string) => "·".repeat(x.length);
      let m = maskLineCodeSpans(t).replace(/\[\[[^\]\n]*\]\]/g, fill).replace(/\]\([^)\n]*\)/g, fill);
      if (t.startsWith("…")) m = m.replace(/^…[^[\]\n]*\]\]/, (x) => "…" + fill(x.slice(1)));
      if (t.endsWith("…")) m = m.replace(/(\[\[[^\]\n]*|\]\([^)\n]*)…$/, (x) => fill(x.slice(0, -1)) + "…");
      return m;
    };
    const PASSAGES = [
      "Run [[plans/foo|the run]] on 23.10, see [[plans/other]] and [x](../plans/foo.md).",
      "[[foo]] on Opus 4.6 and v1.2, kjørt 2026-10-23 og 4.11.2026",
      "… slutter i [[plans/2026-10-13-melosys-8351-da…",
      "…45-inspeksjon-sql|første simulering 03.07]] til [[plans/2026-10-13-x|skarp kjøring 13.10]]. Det som gjenstår, 28.10: [[plans/foo|samlesiden]].",
      "28.10.2026. Alle PR-ene fra 16.10 er i prod; hele bildet står på [[plans/foo]].",
      "kode `[[foo]]` og `23.10` her, men 24.10 er en dato",
      "[shipped 07.12](foo.mdx) og [v1.2](x.md) 08.12 [Opus 4.6](y.md)",
      "[x](https://ex.com/a_(b)_c) 12.11 og [y](plans/2026-11-12-z.md)",
      "…ny 03.07](../plans/foo.mdx) rest 2026-11-30",
      "se [ny 03.07](../plans/2026-11-01-fo…",
      "<script>1.2</script> [[a|<b>05.05</b>]] 05.06 `` `x` 06.06 ``",
      "status 9.5–10.6 min, 4.4-versjon, 08.09-sakene, section 4.2, GPT‑5.6, over 3.10",
    ];
    test("parity: every date the claim rule reads gets a mark, and nothing else does", () => {
      for (const t of PASSAGES) {
        const want = dateSpans(claimMasked(t)).map(([s, e]) => t.slice(s, e));
        expect([t, dates(stalePassageHtml(t, self, from))]).toEqual([t, want]);
      }
    });
  });

  test("each card says why it is there", () => {
    expect(staleWhyLine({ passages: [{ line: 1, text: "", claim: "date" }], lastChangeMs: AT })).toBe("Names a date next to a link to this page · last changed 07.12");
    expect(staleWhyLine({ passages: [{ line: 1, text: "", claim: "in-flight" }, { line: 2, text: "", claim: "PR" }, { line: 3, text: "", claim: "count" }] })).toBe(
      "Names a status word («in-flight»), a PR and a count next to a link to this page",
    );
  });

  // Fix round 1: the recommendation names only an action the reader can take.
  const recOf = (html: string) => html.match(/<div class="wiki-stale-rec[^"]*" data-stale-rec="[^"]+"><div>([\s\S]*?)<\/div>/)?.[1] ?? "";
  const model = (verdict: string, extra: Record<string, unknown> = {}) => ({ verdict: { verdict, checkedBy: "model:jarvis", ...extra } }) as Partial<StaleLinkingView>;

  test("fix 1: an `unsure` row Check already read asks the reader, and the bar counts it unchecked like the meter", () => {
    const html = staleBodyHtml(rep([row("a", undefined, model("unsure"))]));
    expect(html).toContain('data-stale-meter="0·0·1"');
    expect(html).toContain('data-stale-rec="read"');
    expect(recOf(html)).not.toContain("Run Check");
    expect(recOf(html)).toContain("mark it Still true or Not a status");
    // Check would not ask again: no «Check again» button, no «1 of 1 checked».
    expect(html).not.toContain('id="wikiStaleCheckBtn"');
    expect(html).not.toContain("1 of 1 checked");
    // Mixed: Check reads the unread one, the reader the unsure one; the bar counts the same.
    const mixed = staleBodyHtml(rep([row("a", undefined, model("unsure")), row("b"), row("c", "true")]));
    expect(mixed).toContain('data-stale-rec="check"');
    expect(recOf(mixed)).toContain("let Check read the 1 page it has not read");
    expect(recOf(mixed)).toContain("Check read 1 and could not tell: read it against the change above and mark it Still true or Not a status");
    expect(mixed).toContain(">Check 1 page</button>");
    expect(mixed).toContain(">1 of 3 checked · 1 unsure</span>");
    // Check's live line counts an `unsure` verdict the same way.
    expect(typeof tab.staleCheckProgress === "function" && tab.staleCheckProgress({ checked: 2, unsure: 1, total: 2, failed: 0 })).toBe("1 of 2 checked · 1 unsure");
  });

  test("fix 2: a confirmed stale status line keeps the recommendation open with every linking page settled", () => {
    const hit = { line: 7, target: "plans/p.mdx", said: ["proposed"], now: "shipped", text: "- [[plans/p]] proposed", confirmation: { verdict: "stale", edit: { old: "proposed", new: "shipped" } } } as const;
    const html = staleBodyHtml(rep([row("a", "true")], { hits: [hit] as never }));
    expect(html).not.toContain('data-stale-rec="done"');
    expect(html).toContain('data-stale-rec="fix"');
    expect(recOf(html)).toContain("<b>Fix 1 stale status line.</b>");
    expect(recOf(html)).toContain("open the Draft fix on 1 status line above");
  });

  test("fix 3: a `stale` verdict with no draft says edit by hand, not the Draft fix", () => {
    const noDraft = staleBodyHtml(rep([row("a", undefined, { title: "Alpha", ...model("stale", { edit: null }) })]));
    expect(noDraft).not.toContain("<summary>Draft fix</summary>");
    expect(recOf(noDraft)).not.toContain("Draft fix");
    expect(recOf(noDraft)).not.toContain("Apply");
    expect(recOf(noDraft)).toContain("edit Alpha by hand");
  });

  test("fix 3: a read-only root or instance recommends no Apply, Send or Check", () => {
    for (const readonly of ["root", "instance"] as const) {
      const fix = recOf(staleBodyHtml(rep([row("a", undefined, model("stale", { edit: { old: "x", new: "y" } }))], { readonly })));
      expect(fix).not.toMatch(/Apply or Send|open the Draft fix/);
      expect(fix).toContain("read-only on this instance");
      const check = recOf(staleBodyHtml(rep([row("a")], { readonly })));
      expect(check).not.toMatch(/Run Check|let Check read/);
      expect(check).toContain("read-only on this instance");
    }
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

// Fix round 1 batch 4: the change box is compact, so the recommendation is on
// the first screen, and every surface speaks one tone.
describe("fix round 1 batch 4: a compact change box and one tone", () => {
  const AT = Date.UTC(2026, 11, 7, 12); // 07.12 in Oslo
  const commits = (n: number) => Array.from({ length: n }, (_, i) => ({ ms: AT, subject: `c${i}` }));
  const outside = (html: string) => html.replace(/<details[\s\S]*?<\/details>/g, "");
  const diffFold = (html: string): (string | undefined)[] | undefined => html.match(/<details class="wiki-stale-net" data-stale-net data-stale-open="change:diff"( open)?><summary>([^<]*)<\/summary>/) ?? undefined;

  test("three commits are listed; the rest fold under «+N more commits», with the ones the server did not list counted", () => {
    const box = staleChangeHtml({ commits: commits(5), moreCommits: 2, diff: null, note: "new page" });
    expect(outside(box).match(/data-stale-commit/g)).toHaveLength(3);
    expect(box).toMatch(/<details class="wiki-stale-more" data-stale-more-commits data-stale-open="change:commits"><summary>\+4 more commits<\/summary>/);
    expect(box.match(/data-stale-commit/g)).toHaveLength(5);
    expect(box).toContain("+2 not listed");
    // Three or fewer: no fold.
    expect(staleChangeHtml({ commits: commits(3), diff: null, note: "new page" })).not.toContain("wiki-stale-more");
    // The reader's fold state is kept.
    expect(staleChangeHtml({ commits: commits(4), diff: null }, { open: { "change:commits": true } })).toContain('data-stale-open="change:commits" open>');
  });

  test("the net diff folds under «Net change: −R / +A lines», open only when small (≤ 4 lines, ≤ 480 characters, none beyond the cap)", () => {
    const box = (removed: string[], added: string[], more = 0, open?: Record<string, boolean>) => staleChangeHtml({ commits: commits(1), diff: { removed, added, more } }, { open });
    expect(diffFold(box(["a"], ["b"]))?.slice(1)).toEqual([" open", "Net change: −1 / +1 lines"]);
    expect(diffFold(box([], ["b"]))?.slice(1)).toEqual([" open", "Net change: −0 / +1 line"]);
    expect(diffFold(box(["a", "b"], ["c", "d"]))?.[1]).toBe(" open");
    // Five lines, or 481 characters, or lines beyond the server's cap: folded.
    expect(diffFold(box(["a", "b"], ["c", "d", "e"]))?.slice(1)).toEqual([undefined, "Net change: −2 / +3 lines"]);
    expect(diffFold(box(["x".repeat(240)], ["y".repeat(241)]))?.[1]).toBeUndefined();
    expect(diffFold(box(["x".repeat(240)], ["y".repeat(240)]))?.[1]).toBe(" open");
    expect(diffFold(box(["a"], ["b"], 3))?.slice(1)).toEqual([undefined, "Net change: 5 lines (−1 / +1 shown)"]);
    // The reader's last state wins both ways.
    expect(diffFold(box(["a", "b"], ["c", "d", "e"], 0, { "change:diff": true }))?.[1]).toBe(" open");
    expect(diffFold(box(["a"], ["b"], 0, { "change:diff": false }))?.[1]).toBeUndefined();
    // The tab passes its fold state to the box.
    const rep = { page: { relPath: "h.md", title: "H" }, hits: [], buckets: { changedAtMs: AT, counts: { toCheck: 0 }, linking: [] }, change: { commits: commits(1), diff: { removed: ["a"], added: ["b", "c", "d", "e"], more: 0 } } } as StaleReportView;
    expect(diffFold(staleBodyHtml(rep))?.[1]).toBeUndefined();
    expect(diffFold(staleBodyHtml(rep, { open: { "change:diff": true } }))?.[1]).toBe(" open");
  });

  test("one tone per state: warn when something is wrong, open for unchecked pages alone, quiet when nothing is open", () => {
    const row = (verdict?: string) => ({ relPath: `n${verdict}.md`, title: "n", bucket: "toCheck", passages: [], ...(verdict ? { verdict: { verdict } } : {}) }) as unknown as StaleLinkingView;
    const rep = (vs: (string | undefined)[], extra: Partial<StaleReportView> = {}): StaleReportView => ({ hits: [], buckets: { changedAtMs: AT, counts: { toCheck: vs.length }, linking: vs.map(row) }, ...extra });
    const cases: [StaleReportView, tab.StaleTone][] = [
      [rep([undefined, "unsure"]), "open"],
      [rep(["true", undefined]), "open"],
      [rep(["stale", undefined]), "warn"],
      [rep([undefined], { hits: [{ line: 1, target: "a.md", text: "x", now: "shipped", confirmation: { verdict: "stale" } } as never] }), "warn"],
      [rep([undefined], { verdicts: "unavailable" }), "warn"],
      [rep(["true", "not-status"]), "quiet"],
      [rep([]), "quiet"],
    ];
    for (const [r, tone] of cases) {
      expect(tab.staleTone(staleCounts(r))).toBe(tone);
      expect(staleTabBadge(r).tone).toBe(tone);
    }
  });
});
