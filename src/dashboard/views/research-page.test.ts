import { test, expect } from "bun:test";
import { renderResearchPage } from "./research-page.ts";
import { DECLINE_REASONS } from "../../wiki/ask-chat.ts";
import { isSafeLinkHref } from "../../format/safe-link-href.ts";
import { escHtml } from "../../utils/escape-html.ts";

// The /research client is an inline-script string (no DOM harness), so we pin the
// `answer_html` listener's behaviour at the source level: it must be wired, swap
// the answer body from the server-rendered HTML, and re-linkify [n] citations —
// without closing the stream (it closes on the 'end' sentinel). See PR
// "answer-blocks": the server emits `answer_html` between `done` and `end`.

let cachedHtml: string | undefined;
async function pageHtml(): Promise<string> {
  if (!cachedHtml) cachedHtml = await renderResearchPage();
  return cachedHtml;
}

/**
 * The inlined-function guard.
 *
 * `.toString()` serializes a body, NOT its dependencies. Round 4 of PR #485 added
 * a `toDeclineReason` call inside `askDeclineReason`, which is injected into this
 * page as source — the definition was never emitted, so the `done` handler threw
 * `ReferenceError` on EVERY ask (decline or not), in a handler with no try/catch:
 * the status line never left its streaming state, history stopped accumulating,
 * and the next ask deleted the previous card. It typechecked clean and no unit
 * test saw it. This EXECUTES what the page actually ships.
 */
test("every function injected into the page can actually run there, on EVERY arm", async () => {
  const html = await pageHtml();
  // Bounded by the markers the page emits, not by "the next unrelated var": a
  // positional window silently stops guarding whatever is added below it.
  const start = html.indexOf("// --- injected-fns:start ---");
  const end = html.indexOf("// --- injected-fns:end ---");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const injected = html.slice(start, end);

  // Discovery only sees `var NAME = function`, so the block's own DECLARATIONS
  // are held to that grammar — otherwise the guard silently stops covering an
  // arrow- or const-form injection while the page comment promises it does. A
  // future author gets a red test here, not a ReferenceError in someone's
  // browser. Anchored to the injection indent so a `const` or `=>` INSIDE a
  // transpiled function body (which is ordinary and fine) is not caught.
  const declarations = injected.split("\n").filter((l) => /^\s{4}(?:var|const|let)\s/.test(l));
  expect(declarations.length).toBeGreaterThan(0);
  for (const line of declarations) {
    expect(line).toMatch(/^\s{4}var \w+ = (?:function\b|\[|\{|")/);
  }

  // Discovered, not listed: a fifth injection is covered the day it lands.
  // Derived from the DECLARATION lines, never from the raw block — the block
  // carries prose, and a comment quoting the grammar (this page's does) otherwise
  // yields a phantom name whose only symptom is a confusing ReferenceError from
  // the return-object composition below.
  const names = declarations
    .map((l) => l.match(/^\s{4}var (\w+) = function/)?.[1])
    .filter((n): n is string => Boolean(n));
  expect(names).toContain("askDeclineReason");
  expect(names).toContain("askStatusText");

  const api = new Function(
    injected + "\nreturn {" + names.map((n) => n + ": " + n).join(",") + "};",
  )() as Record<string, (...args: unknown[]) => unknown>;

  // `new Function` resolves a free identifier only when its BRANCH runs, so
  // calling one arm proves nothing about the others. Round 4's bug happened to
  // sit on the first line; a dependency added to the `low_confidence` arm would
  // have shipped green. Drive every reason through every injected function.
  const reasons = [...DECLINE_REASONS, undefined, "from_the_future"];
  for (const [name, fn] of Object.entries(api)) {
    for (const reason of reasons) {
      for (const args of [[reason, 0], [{ declineReason: reason, noHits: true }], [{ noHits: true, lowConfidence: reason === "low_confidence" }]]) {
        try {
          fn(...args);
        } catch (err) {
          // A wrong-shaped argument throwing a TypeError is fine — these are two
          // different signatures. A ReferenceError is the bug: an identifier the
          // page never injected.
          if (err instanceof ReferenceError) {
            throw new Error(`injected ${name} references an identifier the page does not define (reason=${String(reason)}): ${(err as Error).message}`);
          }
        }
      }
    }
  }

  // …and the values are right, for the payload shapes src/research/ask.ts emits.
  const decline = api.askDeclineReason as (p: Record<string, unknown>) => string | undefined;
  const status = api.askStatusText as (d: string | undefined, n: number) => string;
  expect(decline({ noHits: true, lowConfidence: false, unreachable: true, declineReason: "unreachable" })).toBe("unreachable");
  expect(decline({ noHits: true, lowConfidence: true })).toBe("low_confidence");
  expect(decline({ noHits: true })).toBe("no_hits");
  expect(decline({ noHits: false, lowConfidence: false })).toBeUndefined();
  expect(status(undefined, 2)).toBe("Answered from 2 sources");
  expect(status("unreachable", 0)).toMatch(/Search unavailable/);
});

/**
 * Browse's tag chips and document rows (arch review 2026-11-16, F69): a title,
 * url or tag name rides a data-* attribute read by one delegated listener per
 * container, never an inline onclick — the HTML-escaped quote decoded back
 * before the handler compiled, so a crafted title ran as script. Executes the
 * page's own renderTags/renderDocuments and listeners against stub elements.
 */
test("Browse renders values into data-* attributes and the delegated listeners read them back", async () => {
  const html = await pageHtml();
  const start = html.indexOf("    function renderTags()");
  const end = html.indexOf("// === Doc panel ===", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const browse = html.slice(start, end);
  // Neither sink may build an inline handler from data again.
  expect(browse).not.toMatch(/onclick="(toggleTag|openDoc)/);

  const PWN = "x');window.__pwn=1;('";
  type El = { innerHTML: string; value: string; handlers: Array<(e: unknown) => void>; addEventListener(t: string, h: (e: unknown) => void): void };
  const els: Record<string, El> = {};
  const el = (id: string): El =>
    (els[id] ??= { innerHTML: "", value: "c'1", handlers: [], addEventListener(_t, h) { this.handlers.push(h); } });
  const opened: unknown[][] = [];
  const api = new Function(
    "document", "esc", "docPanelSafeHref", "openDocPanel",
    `var activeTag = null; var allTags = []; var allDocuments = [];\n${browse}\n` +
      "return { renderTags, renderDocuments, set: function(t, d) { allTags = t; allDocuments = d; }, tag: function() { return activeTag; } };",
  )({ getElementById: el }, escHtml, isSafeLinkHref, (...a: unknown[]) => opened.push(a)) as {
    renderTags(): void; renderDocuments(): void; set(t: unknown[], d: unknown[]): void; tag(): string | null;
  };

  api.set([{ name: PWN, count: 1 }], [
    { id: `e2e/${PWN}.md`, url: "javascript:window.__pwn=1" },
    { id: "e2e/Rune's notes.md", url: "https://example.com/a" },
  ]);
  api.renderTags();
  api.renderDocuments();
  const grid = els.documentsGrid!.innerHTML;
  expect(grid).toContain('data-doc-id="e2e/x&#39;);window.__pwn=1;(&#39;.md"');
  expect(grid).toContain('data-collection="c&#39;1"');
  // The unsafe url is neither the row's data-url nor an Open link; the https one is both.
  expect(grid).not.toContain("javascript:");
  expect(grid).toContain('href="https://example.com/a"');
  expect(grid).toContain('data-url="https://example.com/a"');
  expect(els.tagChips!.innerHTML).toContain('data-tag="x&#39;);window.__pwn=1;(&#39;"');

  // The delegated listeners pass the DECODED dataset values through untouched.
  const target = (dataset: Record<string, string>) => ({ target: { closest: () => ({ dataset }) } });
  els.documentsGrid!.handlers[0]!(target({ collection: "c'1", docId: `e2e/${PWN}.md`, url: "" }));
  expect(opened).toEqual([["c'1", `e2e/${PWN}.md`, ""]]);
  els.tagChips!.handlers[0]!(target({ tag: PWN }));
  expect(api.tag()).toBe(PWN);
  // A click outside a row or chip does nothing.
  els.documentsGrid!.handlers[0]!({ target: { closest: () => null } });
  expect(opened).toHaveLength(1);

  // A non-string url (stored JSON of any shape) must not throw inside docs.map:
  // the page's own injected gate copy, so the whole grid still renders.
  const injected = /var docPanelSafeHref = (function[\s\S]*?\n\s*\});?\n/.exec(html);
  expect(injected).not.toBeNull();
  const pageGate = new Function(`return (${injected![1]});`)();
  const api2 = new Function(
    "document", "esc", "docPanelSafeHref", "openDocPanel",
    `var activeTag = null; var allTags = []; var allDocuments = [];\n${browse}\n` +
      "return { renderDocuments, set: function(d) { allDocuments = d; } };",
  )({ getElementById: el }, escHtml, pageGate, () => {}) as { renderDocuments(): void; set(d: unknown[]): void };
  api2.set([{ id: "e2e/numeric.md", url: 123 }, { id: "e2e/after.md", url: ["javascript:x"] }]);
  expect(() => api2.renderDocuments()).not.toThrow();
  const grid2 = els.documentsGrid!.innerHTML;
  expect(grid2).toContain('data-doc-id="e2e/numeric.md" data-url=""');
  expect(grid2).toContain('data-doc-id="e2e/after.md" data-url=""');
  expect(grid2).not.toContain("Open &rarr;");
});
