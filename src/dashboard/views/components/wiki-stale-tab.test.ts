/**
 * The STALE tab's pure half (`wiki-stale-tab.ts`): the two counts (D26), only
 * confirmed hits shown (D11), the buckets with To check open, Draft fix
 * read-only, and the hide rules on the read slice and a read-only instance.
 */
import { describe, expect, test } from "bun:test";
import { CHAT_PALETTE_TOKENS, PALETTE_ONLY_TOKENS, PALETTE_REQUIRED_TOKENS } from "./palettes.ts";
import { confirmedHits, draftFixHtml, STALE_SHELL_HTML, STALE_TAB_TITLE, staleBodyHtml, staleCounts, staleFixKey, staleFixResultNotice, staleTabBadge, wikiStaleTabStyles, type StaleReportView } from "./wiki-stale-tab.ts";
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
  test("the two numbers count confirmed stale lines and the pages to check", () => {
    expect(staleCounts(report)).toEqual({ staleLines: 1, toCheck: 2 });
    expect(staleTabBadge(report)).toMatchObject({ text: "1 · 2", title: "1 stale status line · 2 linking pages to check" });
    expect(staleTabBadge({ hits: [report.hits![1]!], buckets: null })).toMatchObject({ text: "", title: "Nothing stale" });
    expect(staleCounts({ error: "x" })).toEqual({ staleLines: 0, toCheck: 0 });
  });

  test("an unconfirmed hit and a not-a-status hit are not shown; the confirmed one is, with its Draft fix", () => {
    expect(confirmedHits(report).map((h) => h.line)).toEqual([124]);
    const html = staleBodyHtml(report);
    expect(html).toContain("L124");
    expect(html).not.toContain("UNCONFIRMED LINE");
    expect(html).not.toContain("NOT A STATUS LINE");
    expect(html).toContain("⚠ 1 stale status line · 2 linking pages to check");
    expect(html).toContain('data-stale-verdict="true" data-kind="status-line" data-stale-page="repos/x.md" data-line="124" data-target="plans/p.mdx"');
  });

  test("buckets: To check open with passages, verdicts and Check; the rest folded", () => {
    const html = staleBodyHtml(report);
    expect(html).toContain('<details class="wiki-stale-bucket" data-bucket="toCheck" data-stale-open="bucket:toCheck" open><summary>To check (2)</summary>');
    expect(html).toContain('<details class="wiki-stale-bucket" data-bucket="mentions" data-stale-open="bucket:mentions"><summary>Mentions (1)</summary>');
    expect(html).toContain("misses the pin rule");
    expect(html).toContain('data-stale-check data-stale-page="repos/x.md"');
    expect(html).toContain("Check 1 page");
    expect(html).toContain("1 of 2 checked");
    expect(staleBodyHtml(report, { checking: true, progress: "1 of 2 checked" })).toContain("Checking…");
  });

  test("a page that did not change has no buckets and no Check; nothing at all reads ✓", () => {
    const html = staleBodyHtml({ ...report, buckets: null, hits: [] });
    expect(html).toContain(">0 stale status lines · 0 linking pages to check<");
    expect(html).toContain("Not changed in the last 14 days");
    expect(html).not.toContain("data-stale-check");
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

  test("PR 3: a stale verdict's Draft fix carries Apply and Send per variant, naming the fix; a fix on a live card says so instead", () => {
    const html = staleBodyHtml(report);
    // The status-line hit's fix (its page and target) and the passage fix (its linking page).
    expect(html).toContain('data-stale-apply data-kind="status-line" data-stale-page="repos/x.md" data-line="124" data-target="plans/p.mdx" data-variant="new" data-old="forslag 22.10"');
    expect(html).toContain('data-stale-send data-kind="status-line" data-stale-page="repos/x.md" data-line="124" data-target="plans/p.mdx" data-variant="home" data-old="forslag 22.10"');
    expect(html).toContain('data-stale-apply data-kind="passage" data-stale-page="repos/x.md" data-linking="repos/api.md" data-variant="new" data-old="merge queue"');
    expect(html).not.toContain("come later");
    const inReview = staleBodyHtml({ ...report, inReview: { fixes: 1, edits: [{ kind: "passage", page: "repos/api.md", link: "repos/x.md", old: "merge queue" }] } });
    expect(inReview).not.toContain('data-stale-apply data-kind="passage"');
    expect(inReview).toContain("data-stale-in-review");
    // The status-line fix is not on the card, so it keeps its buttons.
    expect(inReview).toContain('data-stale-apply data-kind="status-line"');
  });

  test("fix round 1 batch 6: a fix whose Apply or Send is in flight renders both its buttons disabled, every repaint, and no other fix's", () => {
    // The key is read off the button's own data attributes, as the click handler reads it.
    const hitKey = staleFixKey({ kind: "status-line", page: "repos/x.md", line: "124", target: "plans/p.mdx" });
    const html = staleBodyHtml(report, { pendingFixes: new Set([hitKey]) });
    const buttons = [...html.matchAll(/<button [^>]*data-stale-(?:apply|send) [^>]*>/g)].map((m) => m[0]);
    const hit = buttons.filter((b) => b.includes('data-kind="status-line"'));
    const passage = buttons.filter((b) => b.includes('data-kind="passage"'));
    // Two variants (new, home) × Apply and Send on the hit; Apply and Send on the passage.
    expect(hit).toHaveLength(4);
    expect(passage).toHaveLength(2);
    for (const b of hit) expect(b).toMatch(/ disabled>$/);
    for (const b of passage) expect(b).not.toContain("disabled");
    // Nothing in flight: nothing disabled.
    expect(staleBodyHtml(report)).not.toMatch(/data-stale-(?:apply|send) [^>]* disabled>/);
    // A passage key names its linking page, not the hit's target.
    const passageKey = staleFixKey({ kind: "passage", page: "repos/x.md", linking: "repos/api.md" });
    expect(passageKey).not.toBe(hitKey);
    // Each field names the fix: another line, target, linking page or page is another fix.
    expect(staleFixKey({ kind: "status-line", page: "repos/x.md", line: "125", target: "plans/p.mdx" })).not.toBe(hitKey);
    expect(staleFixKey({ kind: "status-line", page: "repos/x.md", line: "124", target: "plans/q.mdx" })).not.toBe(hitKey);
    expect(staleFixKey({ kind: "status-line", page: "repos/y.md", line: "124", target: "plans/p.mdx" })).not.toBe(hitKey);
    expect(staleFixKey({ kind: "passage", page: "repos/x.md", linking: "repos/console.md" })).not.toBe(passageKey);
    expect(staleFixKey({ kind: "passage", page: "repos/y.md", linking: "repos/api.md" })).not.toBe(passageKey);
    const onPassage = [...staleBodyHtml(report, { pendingFixes: new Set([passageKey]) }).matchAll(/<button [^>]*data-stale-(?:apply|send) [^>]*>/g)].map((m) => m[0]);
    expect(onPassage.filter((b) => b.includes(" disabled>")).every((b) => b.includes('data-linking="repos/api.md"'))).toBe(true);
    expect(onPassage.filter((b) => b.includes(" disabled>"))).toHaveLength(2);
  });

  test("fix round 1 batch 6: Send's answer is told — its group, the dropped edits with their reasons, an uncommitted write; Apply's too", () => {
    expect(staleFixResultNotice("send", 200, { ok: true, outcome: "sent", groupKey: "stale-check:repos/x.md:2", supersedes: "stale-check:repos/x.md:1", pages: ["a.md", "b.md"], fixes: 2, dropped: [] })).toEqual({
      tone: "ok",
      text: "Sent to the Gardener as group 2 (replaces group 1): 2 fixes on 2 pages.",
    });
    expect(staleFixResultNotice("send", 200, { ok: true, outcome: "sent", groupKey: "stale-check:repos/x.md:1", supersedes: null, pages: ["a.md"], fixes: 1, dropped: [] })).toEqual({
      tone: "ok",
      text: "Sent to the Gardener as group 1: 1 fix on 1 page.",
    });
    const dropped = staleFixResultNotice("send", 200, {
      ok: true, outcome: "sent", groupKey: "stale-check:repos/x.md:3", supersedes: "stale-check:repos/x.md:2", pages: ["b.md"], fixes: 1,
      dropped: [{ page: "a.md", old: "landed on 23.05", reason: "the text is no longer on the page" }],
    });
    expect(dropped.tone).toBe("warn");
    expect(dropped.text).toBe("Sent to the Gardener as group 3 (replaces group 2): 1 fix on 1 page. Dropped 1 earlier fix that no longer fits: «landed on 23.05» on a.md (the text is no longer on the page).");
    expect(staleFixResultNotice("apply", 200, { ok: true, page: "notes/d.md", committed: true })).toEqual({ tone: "ok", text: "Applied to notes/d.md." });
    expect(staleFixResultNotice("apply", 200, { ok: true, page: "notes/d.md", committed: false })).toEqual({
      tone: "warn",
      text: "Applied to notes/d.md, but the change is not committed: commit it by hand.",
    });
    // A failure names the action and the server's reason, or the status.
    expect(staleFixResultNotice("send", 409, { error: "This fix is already in review in the Gardener." })).toEqual({
      tone: "error",
      text: "The fix was not sent to the Gardener: This fix is already in review in the Gardener.",
    });
    expect(staleFixResultNotice("apply", 500, {})).toEqual({ tone: "error", text: "The fix was not applied: HTTP 500" });
    // An ok status with an answer that is not a success is not told as one:
    // no `ok`, or a Send answer that is not `sent`.
    expect(staleFixResultNotice("send", 200, { outcome: "sent" }).tone).toBe("error");
    expect(staleFixResultNotice("send", 200, { ok: true, outcome: "refused" }).tone).toBe("error");
  });

  test("fix round 1 batch 6: the notice's ok and warn tones have their own colours, from tokens both themes define", () => {
    const css = wikiStaleTabStyles();
    expect(css).toContain('.wiki-stale-notice[data-tone="ok"] { color: var(--status-success); }');
    expect(css).toContain('.wiki-stale-notice[data-tone="warn"] { color: var(--status-warning); }');
  });

  test("PR 3: Apply and Send are writes, dimmed and blocked on a read-only root", () => {
    for (const sel of ["[data-stale-apply]", "[data-stale-send]"]) expect(WIKI_READONLY_BLOCKED_SELECTOR.split(",")).toContain(sel);
  });

  test("hidden on the read slice and on a read-only instance; Check is egress, the verdicts are writes", () => {
    for (const sel of ['[data-conntab="stale"]', "#staleBody", "#wikiStalePill", ".wiki-stale-rail", "#wikiStaleHome", '.wiki-tab[data-tab="stale"]']) {
      expect(WIKI_READ_SLICE_HIDDEN_SELECTOR.split(",")).toContain(sel);
      expect(WIKI_READONLY_INSTANCE_HIDDEN_SELECTOR.split(",")).toContain(sel);
    }
    expect(wikiReadonlyStyles()).toContain(`body.${WIKI_READONLY_INSTANCE_CLASS} [data-conntab="stale"]`);
    expect(WIKI_READONLY_EGRESS_SELECTOR.split(",")).toContain("[data-stale-check]");
    expect(WIKI_READONLY_BLOCKED_SELECTOR.split(",")).toContain("[data-stale-verdict]");
  });

  // A12: the tooltip names the tab and adds the counts; it never loses the name.
  test("A12: the badge keeps the tab's own tooltip and adds the counts", () => {
    expect(staleTabBadge(report).tabTitle).toBe(`${STALE_TAB_TITLE}\n1 stale status line · 2 linking pages to check`);
    expect(staleTabBadge(null).tabTitle).toBe(STALE_TAB_TITLE);
    // The tab is an icon: its tooltip, with or without counts, opens with its name.
    expect(staleTabBadge(null).tabTitle).toStartWith("Stale: ");
    expect(staleTabBadge(report).tabTitle).toStartWith("Stale: ");
  });

  test("A12: a failed Check call shows on its row and does not count as checked", () => {
    const html = staleBodyHtml(report, { rowErrors: { "repos/console.md": "The check call failed or timed out." } });
    const row = html.slice(html.indexOf('data-stale-linking="repos/console.md"'));
    expect(row).toContain("Not checked: The check call failed or timed out.");
    expect(html.match(/data-stale-row-error/g)?.length).toBe(1);
    expect(html).toContain("1 of 2 checked");
    expect(html).toContain("Check 1 page");
  });

  test("A12: a Check that stopped at its call limit says how many pages remain", () => {
    const html = staleBodyHtml(report, { capLeft: 4, capCalls: 10 });
    expect(html).toContain('data-stale-cap="4"');
    expect(html).toContain("Check makes at most 10 calls at a time: 4 pages still to check.");
    expect(staleBodyHtml(report, { capLeft: 0 })).not.toContain("data-stale-cap");
  });

  test("A12: the notice is the shell's one alert node, outside the report a repaint replaces", () => {
    expect(STALE_SHELL_HTML).toBe('<div class="wiki-stale-error wiki-stale-notice" role="alert" data-stale-notice></div><div data-stale-content></div>');
    expect(staleBodyHtml(report)).not.toContain("data-stale-notice");
    expect(staleBodyHtml(report)).not.toContain('role="alert"');
  });

  test("A12: each details keeps the open state it was given", () => {
    const html = staleBodyHtml(report, { open: { "bucket:toCheck": false, "bucket:mentions": true, "fix:linking:repos/api.md": true } });
    expect(html).toContain('data-bucket="toCheck" data-stale-open="bucket:toCheck"><summary>');
    expect(html).toContain('data-bucket="mentions" data-stale-open="bucket:mentions" open><summary>');
    expect(html).toContain('<details class="wiki-stale-fix" data-stale-open="fix:linking:repos/api.md" open>');
    expect(html).toContain('<details class="wiki-stale-fix" data-stale-open="fix:hit:124:plans/p.mdx">');
  });

  test("A12: the tab's CSS uses only tokens every palette defines", () => {
    const defined = new Set([...PALETTE_REQUIRED_TOKENS].filter((t) => !PALETTE_ONLY_TOKENS.includes(t) && !CHAT_PALETTE_TOKENS.includes(t)));
    const used = [...new Set([...wikiStaleTabStyles().matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!))];
    expect(used.filter((t) => !defined.has(t) && !t.startsWith("--status-"))).toEqual([]);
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
