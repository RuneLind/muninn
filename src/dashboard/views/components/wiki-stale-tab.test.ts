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

  test("an unconfirmed hit and a not-a-status hit are not shown; the confirmed one is, with its Draft fix", () => {
    expect(confirmedHits(report).map((h) => h.line)).toEqual([124]);
    const html = staleBodyHtml(report);
    expect(html).toContain("L124");
    expect(html).not.toContain("UNCONFIRMED LINE");
    expect(html).not.toContain("NOT A STATUS LINE");
    expect(html).toContain("⚠ 1 stale status line · 2 linking pages to check");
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
