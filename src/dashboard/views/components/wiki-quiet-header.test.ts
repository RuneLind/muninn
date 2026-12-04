import { describe, expect, test } from "bun:test";
import { SL_UPDATED_CLASS, barMoreHtml, quietHeaderCss, statusLineHtml } from "./wiki-quiet-header.ts";

const now = new Date(2026, 11, 3, 12);

describe("statusLineHtml's date", () => {
  // A page's listing, as the reader passes it: `created` is on it.
  const created: { updated?: string; created: string } = { created: "2026-05-04" };
  const both = { created: "2026-02-01", updated: "2026-03-14" };
  test("a page with only `created` has no date item: a creation is no update", () => {
    expect(statusLineHtml(created, "no", now)).not.toContain(SL_UPDATED_CLASS);
    expect(statusLineHtml(created, "en", now)).not.toContain(SL_UPDATED_CLASS);
  });
  test("`updated` is the date item, its hover text the value as written", () => {
    const html = statusLineHtml(both, "no", now);
    expect(html).toContain(`<span class="${SL_UPDATED_CLASS}" title="2026-03-14">oppdatert 14.03</span>`);
  });
});

describe("barMoreHtml's titles", () => {
  // Titled for no lens (All's, the legend); the lens picks from the two data attributes.
  test.each([
    ["no", "Forklaring av merkene", "Flere verktøy og forklaring av merkene"],
    ["en", "What the marks mean", "More tools, and what the marks mean"],
  ] as const)("%s", (lang, legend, tools) => {
    const html = barMoreHtml(lang);
    expect(html).toContain(`title="${legend}"`);
    expect(html).toContain(`data-title-legend="${legend}"`);
    expect(html).toContain(`data-title-tools="${tools}"`);
  });
});

describe("quietHeaderCss sizes the head, never the article body", () => {
  // The selectors allowed a width; the body has no reading width (removed
  // after reader calm PR 2: 78ch prose beside full-column figures gave a
  // ragged right edge on a wide column). On the stylesheet text, because the text is
  // what decides for every element, not only the ones an e2e samples.
  test("only these rules set a width, min-width or max-width", () => {
    const css = quietHeaderCss().replace(/\/\*[\s\S]*?\*\//g, "");
    const sized = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => /(?:^|[\s;])(?:min-|max-)?width\s*:/.test(m[2]!))
      .map((m) => m[1]!.trim().replace(/\s+/g, " "));
    expect(sized).toEqual([
      '.wiki-breadcrumb[data-lens="overview"] > .wiki-bc-trail',
      ".wiki-bc-pop",
      ".wiki-sl-dot",
      ".wiki-status-line",
      ".wiki-about",
      ".wiki-article-head > h1",
    ]);
    expect(css).not.toContain("--wiki-measure-text");
  });
});
