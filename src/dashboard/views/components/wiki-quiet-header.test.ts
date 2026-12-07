/**
 * The status line reaches the DOM by `innerHTML`, and a blocked plan's reason
 * is cut out of the author's `status_note`, unescaped (`blockedReason` says
 * so). #948 deleted the only test that held its escape (architecture review
 * 2026-12-07, F2); the note's `title` attribute is covered by
 * `e2e/wiki-status-facet.spec.ts`.
 */
import { expect, test } from "bun:test";
import { SL_REASON_CLASS, SL_TWINS_CLASS, statusLineHtml, twinsHtml } from "./wiki-quiet-header.ts";

test("a blocked plan's reason reaches the status line escaped", () => {
  const html = statusLineHtml(
    { plan_status: "blocked", status_date: "2026-11-01", status_note: "blocked on <img src=x onerror=alert(1)> review" },
    "en",
    new Date("2026-12-01T12:00:00Z"),
  );
  // The reason span rendered (the test is not vacuous) …
  expect(html).toContain(SL_REASON_CLASS);
  // … and the note's tag did not.
  expect(html).not.toContain("<img");
});

// The twins reach the DOM by `innerHTML` too: a page title and a wiki name
// are author text (`GET /api/wiki/page`'s `twins`).
test("the status line holds an empty twins slot before «Om siden»", () => {
  const html = statusLineHtml({}, "en");
  expect(html).toContain(`<span class="${SL_TWINS_CLASS}"></span><button`);
});

test("one twin is one chip, with no list", () => {
  const html = twinsHtml([{ wiki: "melosys", title: "Årsavregning", href: "/wiki?wiki=melosys&relPath=concepts%2F%C3%85rsavregning.md" }], "no");
  expect(html).toContain('<a class="wiki-sl-twin" href="/wiki?wiki=melosys&amp;relPath=concepts%2F%C3%85rsavregning.md" data-xwiki="melosys" title="Tvillingside i melosys: Årsavregning">');
  expect(html).not.toContain("<details");
  // Nothing the shell's click delegate reads as a page of the wiki on screen.
  expect(html).not.toMatch(/data-relpath|data-wiki-page|data-page|class="wiki-link/);
});

test("more twins go behind +N, each a link", () => {
  const html = twinsHtml(
    [
      { wiki: "a", title: "One", href: "/wiki?wiki=a&relPath=1.md" },
      { wiki: "a", title: "Two", href: "/wiki?wiki=a&relPath=2.md" },
      { wiki: "b", title: "Three", href: "/wiki?wiki=b&relPath=3.md" },
    ],
    "en",
  );
  expect(html).toContain('<summary title="More twin pages">+2</summary>');
  expect(html.match(/class="wiki-sl-twin-item"/g)?.length).toBe(2);
  expect(html.match(/class="wiki-sl-twin"/g)?.length).toBe(1);
});

test("no twins is an empty slot, and a twin's text is escaped", () => {
  expect(twinsHtml([], "en")).toBe("");
  const html = twinsHtml([{ wiki: 'w"x', title: "<img src=x onerror=alert(1)>", href: '/wiki?wiki=w"><b>' }], "en");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<b>");
  expect(html).toContain('data-xwiki="w&quot;x"');
  // Only a reader URL is drawn as a twin.
  expect(twinsHtml([{ wiki: "w", title: "T", href: "javascript:alert(1)" }], "en")).toBe("");
});
