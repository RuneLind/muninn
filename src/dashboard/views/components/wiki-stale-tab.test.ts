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

  // The server computes the segments (`src/wiki/stale-passage.ts`, pinned in
  // `stale-passage.test.ts`); the tab only draws them, escaping every text.
  test("a passage is drawn from its segments: labels, the link to this page, dates, code, cut links, the gap", () => {
    const html = stalePassageHtml({
      text: "ignored",
      segments: [
        { kind: "text", text: "Run " },
        { kind: "self", text: "the run" },
        { kind: "text", text: " on " },
        { kind: "date", text: "23.10" },
        { kind: "text", text: ", see " },
        { kind: "link", text: "shipped 07.12", parts: [{ kind: "text", text: "shipped " }, { kind: "date", text: "07.12" }] },
        { kind: "text", text: " " },
        { kind: "code", text: "[[foo]]" },
        { kind: "gap", text: " … " },
        { kind: "cut", text: "simulering 03.07", parts: [{ kind: "date", text: "03.07" }] },
        { kind: "text", text: "…" },
      ],
    });
    expect(html).toBe(
      'Run <span class="wiki-stale-self" data-stale-self>→ the run</span> on <span class="wiki-stale-date" data-stale-date>23.10</span>, see ' +
        '<span class="wiki-stale-wl">shipped <span class="wiki-stale-date" data-stale-date>07.12</span></span> <code class="wiki-stale-code">[[foo]]</code>' +
        '<span class="wiki-stale-gap"> … </span><span class="wiki-stale-wl wiki-stale-cut">simulering 03.07</span>…',
    );
  });

  test("every segment text is escaped, and a passage without segments shows its text escaped", () => {
    const hostile = stalePassageHtml({
      text: "",
      segments: [
        { kind: "text", text: "<img src=x onerror=1> " },
        { kind: "self", text: "<b>", parts: [{ kind: "code", text: "<i>" }, { kind: "date", text: "<s>" }] },
        { kind: "link", text: '"<script>' },
        { kind: "cut", text: "<u>" },
        { kind: "gap", text: "<p>" },
        { kind: "date", text: "<q>" },
        { kind: "code", text: "<em>" },
      ],
    });
    expect(hostile).not.toMatch(/<(img|b|i|s|script|u|p|q|em)[ >]/);
    expect(hostile).toContain("&lt;img src=x onerror=1&gt;");
    expect(stalePassageHtml({ text: "[[a|<b>]] 23.10" })).toBe("[[a|&lt;b&gt;]] 23.10");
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

// Fix round 2 batch 2: Check's bar shows only when Check has a page to read,
// each fix names what it disagrees with, and an `unsure` page asks the reader
// in every state.
describe("fix round 2 batch 2: the bar, the wording and the reader's step", () => {
  const AT = Date.UTC(2026, 11, 7, 12);
  const PAGE = "plans/hub.md";
  type Kind = "none" | "unsure" | "staleEdit" | "staleNoEdit" | "inReview" | "true" | "notStatus" | "fixed";
  const KINDS: Kind[] = ["none", "unsure", "staleEdit", "staleNoEdit", "inReview", "true", "notStatus", "fixed"];
  const mk = (kind: Kind, i: number): StaleLinkingView => {
    const base = { relPath: `notes/${kind}${i}.md`, title: `${kind}${i}`, bucket: "toCheck", passages: [{ line: 3, text: "see [[hub]] on 23.05", claim: "date" }] } as StaleLinkingView;
    const model = (verdict: string, edit: unknown) => ({ ...base, verdict: { verdict, checkedBy: "model:jarvis", edit } }) as StaleLinkingView;
    switch (kind) {
      case "none": return base;
      case "unsure": return model("unsure", null);
      case "staleEdit": return model("stale", { old: `old${i}`, new: "new" });
      case "staleNoEdit": return model("stale", null);
      case "inReview": return model("stale", { old: `rev${i}`, new: "new" });
      case "true": return { ...base, verdict: { verdict: "true", checkedBy: "reader" } } as StaleLinkingView;
      case "notStatus": return { ...base, verdict: { verdict: "not-status", checkedBy: "reader" } } as StaleLinkingView;
      case "fixed": return { ...base, bucket: "changedSince", verdict: { verdict: "fixed", checkedBy: "reader" } } as StaleLinkingView;
    }
  };
  const HIT = { line: 7, target: "plans/p.mdx", said: ["proposed"], now: "shipped", text: "- [[plans/p]] proposed", confirmation: { verdict: "stale", edit: { old: "proposed", new: "shipped" } } };
  const build = (kinds: Kind[], o: { lines?: number; readonly?: "root" } = {}): StaleReportView => {
    const rows = kinds.map(mk);
    const edits = rows.filter((l, i) => kinds[i] === "inReview").map((l) => ({ kind: "passage", page: l.relPath, link: PAGE, old: (l.verdict!.edit as { old: string }).old }));
    return {
      page: { relPath: PAGE, title: "The Hub" },
      hits: (o.lines ? [HIT] : []) as never,
      buckets: { changedAtMs: AT, counts: { toCheck: rows.filter((l) => l.bucket === "toCheck").length }, linking: rows },
      ...(edits.length ? { inReview: { fixes: edits.length, edits } } : {}),
      ...(o.readonly ? { readonly: o.readonly } : {}),
    };
  };
  const recOf = (html: string) => html.match(/<div class="wiki-stale-rec[^"]*" data-stale-rec="[^"]+"><div>([\s\S]*?)<\/div>/)?.[1] ?? "";
  /** The line a finished Check leaves for `r`, streamed through the controller's tally. */
  const leftLine = (r: StaleReportView): string => {
    const t = tab.staleCheckTally(r);
    const rows = r.buckets!.linking.filter((l) => l.bucket === "toCheck");
    tab.tallyStaleCheckFrame(t, "start", { toCheck: rows.length });
    for (const l of rows) if (l.verdict) tab.tallyStaleCheckFrame(t, "verdict", { verdict: l.verdict.verdict });
    return tab.staleCheckTallyLine(t);
  };

  test("finding 1: an all-`unsure` page with the line Check left shows no Check button", () => {
    const html = staleBodyHtml(build(["unsure"]), { progress: "0 of 1 checked · 1 unsure" });
    expect(html).toContain('data-stale-rec="read"');
    expect(html).not.toContain(">Check again</button>");
    expect(html).not.toContain('id="wikiStaleCheckBtn"');
  });

  test("finding 2: a stale status line and an out-of-date page each name what they disagree with", () => {
    const rec = recOf(staleBodyHtml(build(["staleEdit"], { lines: 1 })));
    expect(rec).toContain("<b>Fix 1 stale status line and 1 page.</b>");
    expect(rec).toContain("The status line no longer matches the status of the page it names, and the linking page no longer agrees with this change");
    expect(rec).not.toContain("They no longer agree with this change");
    const many = recOf(staleBodyHtml(build(["staleEdit", "staleNoEdit"], { lines: 1 })));
    expect(many).toContain("The status line no longer matches the status of the page it names, and the 2 linking pages no longer agree with this change");
  });

  test("finding 3: an out-of-date page beside an `unsure` one asks the reader to mark it, and offers no Check", () => {
    const html = staleBodyHtml(build(["staleEdit", "unsure"]), { progress: "1 of 2 checked · 1 unsure" });
    expect(html).toContain('data-stale-rec="fix"');
    expect(recOf(html)).toContain("Check read 1 and could not tell: read it against the change above and mark it Still true or Not a status.");
    expect(recOf(html)).not.toContain("still unchecked");
    expect(html).not.toContain(">Check again</button>");
    expect(html).not.toContain('id="wikiStaleCheckBtn"');
  });

  test("Check's tally counts a streamed `unsure` verdict apart, and a fixed page as settled like the meter", () => {
    const t = tab.staleCheckTally(build(["fixed"]));
    tab.tallyStaleCheckFrame(t, "start", { toCheck: 3 });
    tab.tallyStaleCheckFrame(t, "verdict", { verdict: "unsure" });
    tab.tallyStaleCheckFrame(t, "verdict", { verdict: "true" });
    tab.tallyStaleCheckFrame(t, "error", { message: "x" });
    expect(tab.staleCheckTallyLine(t)).toBe("2 of 4 checked · 1 unsure · 1 failed");
  });

  test("a read-only root in the `read` state names no control: no mark step, no Check", () => {
    const html = staleBodyHtml(build(["unsure", "true"], { readonly: "root" }));
    expect(html).toContain('data-stale-rec="read"');
    const rec = recOf(html);
    expect(rec).toContain("<b>Read the passage.</b>");
    expect(rec).toContain("read-only on this instance");
    expect(rec).not.toContain("mark it Still true");
    expect(html).not.toContain('id="wikiStaleCheckBtn"');
  });

  test("over the state space the recommendation, the Check button, the bar and the meter agree", () => {
    const combos: Kind[][] = [];
    for (let a = 0; a < KINDS.length; a++) for (let b = a; b < KINDS.length; b++) {
      combos.push([KINDS[a]!, KINDS[b]!]);
      for (let c = b; c < KINDS.length; c++) combos.push([KINDS[a]!, KINDS[b]!, KINDS[c]!]);
    }
    const bad: string[] = [];
    let states = 0;
    for (const kinds of combos) for (const lines of [0, 1]) for (const readonly of [undefined, "root"] as const) for (const checking of [false, true]) for (const withProgress of [false, true]) {
      states++;
      const r = build(kinds, { lines, readonly });
      const html = staleBodyHtml(r, { checking, ...(withProgress ? { progress: leftLine(r) } : {}) });
      const rec = recOf(html);
      const ro = readonly === "root";
      const id = `${kinds.join("+")} lines=${lines} ro=${ro} checking=${checking} progress=${withProgress}`;
      const fail = (why: string) => bad.push(`${id}: ${why}`);
      const btn = html.match(/<button[^>]*id="wikiStaleCheckBtn"[^>]*>([^<]*)<\/button>/);
      const unread = kinds.filter((k) => k === "none").length;
      // The button: only while a page has no verdict, or while Check runs; never «Check again».
      if (!!btn !== (unread > 0 || checking)) fail(`button ${btn ? "shown" : "missing"} with ${unread} unread`);
      if (btn && btn[1] !== (checking ? "Checking…" : `Check ${unread} page${unread === 1 ? "" : "s"}`)) fail(`button reads «${btn[1]}»`);
      // The recommendation names only controls the tab renders, and none on a read-only root.
      if (/Run Check|let Check read/.test(rec) && (ro || !btn)) fail("names Check");
      if (/open the Draft fix/.test(rec) && (ro || !html.includes("data-stale-apply"))) fail("names the Draft fix");
      if (/mark it Still true or Not a status/.test(rec) && (ro || !/data-stale-verdict="true" data-kind="passage"/.test(html))) fail("names the mark step");
      if (/in review in the Gardener/.test(rec) && !html.includes("data-stale-in-review")) fail("names a fix in review");
      if (ro && /Apply|Send to Gardener|Run Check|mark it/.test(rec.replace(/<b>[^<]*<\/b>/, "").replace(/This wiki is read-only[^]*$/, ""))) fail("names an action on a read-only root");
      // Each unsure page gets the reader's step (none on a read-only root).
      const unsure = kinds.filter((k) => k === "unsure").length;
      if (unsure && !ro && !rec.includes("mark it Still true or Not a status")) fail("no mark step for an unsure page");
      // The bar's numbers are the meter's, and the head's open count too.
      const meter = html.match(/<span>(\d+) agree · (\d+) out of date · (\d+) unchecked<\/span>/);
      if (!meter) { fail("no meter"); continue; }
      const [agree, out, unchecked] = meter.slice(1).map(Number) as [number, number, number];
      const bar = html.match(/id="wikiStaleProgress">(\d+) of (\d+) checked(?: · (\d+) unsure)?</);
      if (bar) {
        const [checked, total, u] = [Number(bar[1]), Number(bar[2]), Number(bar[3] ?? 0)];
        if (checked !== agree + out || total !== agree + out + unchecked || u !== unsure) fail(`bar ${bar[0]} vs meter ${meter[0]}`);
      }
      const head = html.match(/data-stale-open="(\d+)"/);
      if (Number(head?.[1]) !== lines + out + unchecked) fail(`head ${head?.[1]} vs meter`);
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(states).toBe(156 * 16);
  });

  // Fix round 2 batch 3: Check reads at most CHECK_MAX_CALLS pages a run, so
  // no phrase names more, and every «Check …» phrase is the button's label.
  test("past the call limit, the button, the recommendation and the cap note name what one run reads", () => {
    const CAP = 10;
    const twelve = staleBodyHtml(build(Array(12).fill("none")));
    expect(twelve).toContain(">Check 10 of 12 pages</button>");
    expect(recOf(twelve)).toContain("let Check read 10 of the 12 with the same evidence (at most 10 a run).");
    expect(recOf(twelve)).not.toContain("all 12");
    // After a capped run: the note names the button as it is labelled.
    const after = staleBodyHtml(build(Array(2).fill("none")), { capLeft: 2 });
    expect(after).toContain(">Check 2 pages</button>");
    expect(after).toContain("2 pages still to check. «Check 2 pages» reads the rest.");
    expect(after).not.toContain("Check again");
    const bad: string[] = [];
    let states = 0;
    for (const unread of [1, 2, 9, 10, 11, 12, 25]) for (const extra of [[], ["unsure"], ["staleEdit"], ["unsure", "true"]] as Kind[][]) for (const capLeft of [0, 2, 15]) for (const checking of [false, true]) {
      states++;
      const html = staleBodyHtml(build([...Array(unread).fill("none"), ...extra]), { capLeft, checking });
      const id = `unread=${unread} +${extra.join("+")} capLeft=${capLeft} checking=${checking}`;
      const fail = (why: string) => bad.push(`${id}: ${why}`);
      const btn = html.match(/<button[^>]*id="wikiStaleCheckBtn"[^>]*>([^<]*)<\/button>/)?.[1];
      const want = checking ? "Checking…" : unread > CAP ? `Check ${CAP} of ${unread} pages` : `Check ${unread} page${unread === 1 ? "" : "s"}`;
      if (btn !== want) fail(`button reads «${btn}», want «${want}»`);
      const n = Number(btn?.match(/^Check (\d+)/)?.[1] ?? 0);
      if (n > CAP) fail(`button names ${n} pages`);
      const rec = recOf(html);
      const named = rec.match(/let Check read (?:all |the )?(\d+)/);
      if (named && Number(named[1]) > CAP) fail(`recommendation lets Check read ${named[1]}`);
      if (/let Check read/.test(rec) && unread > CAP && !rec.includes(`at most ${CAP} a run`)) fail("recommendation omits the cap");
      // Every «Check …» phrase is the rendered button; no «Check again» anywhere.
      for (const m of html.matchAll(/«(Check[^»]*)»/g)) if (m[1] !== btn) fail(`names «${m[1]}» beside «${btn}»`);
      if (/Check again/.test(html)) fail("names «Check again»");
      const note = html.match(/data-stale-cap="\d+">([^<]*)</)?.[1];
      if (capLeft > 0 && !note) fail("no cap note");
      if (note && !note.includes(`at most ${CAP} calls`)) fail(`cap note «${note}»`);
      if (note && !checking && !note.includes(`«${btn}»`)) fail(`cap note does not name «${btn}»`);
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(states).toBe(7 * 4 * 3 * 2);
  });
});
