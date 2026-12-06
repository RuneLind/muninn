import { describe, expect, test } from "bun:test";
import { SL_UPDATED_CLASS, barMoreHtml, quietHeaderCss, statusLineHtml } from "./wiki-quiet-header.ts";
import { barDatesHtml, barOneDateHtml } from "./wiki-bar-dates.ts";
import { headerKeyAction, keySheetTemplateHtml } from "./wiki-key-sheet.ts";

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
    // Each title names the key that opens it (D3, plans/muninn-wiki-page-header-more).
    expect(html).toContain(`title="${legend} (m)"`);
    expect(html).toContain(`data-title-legend="${legend} (m)"`);
    expect(html).toContain(`data-title-tools="${tools} (m)"`);
    expect(html).toContain('aria-keyshortcuts="m"');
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
      ".wiki-breadcrumb > .wiki-explained-crumb",
      ".wiki-bc-pop",
      ".wiki-sl-dot",
      ".wiki-status-line",
      ".wiki-about",
      ".wiki-article-head > h1",
    ]);
    expect(css).not.toContain("--wiki-measure-text");
  });
});

describe("the bar's dates (D8: one date in Overview, every slot in All)", () => {
  const dates = { created: "2026-09-15", worked: "2026-12-02", updated: "2026-12-03" };
  test("Overview's one date is the worked day, relative, with every slot in its title", () => {
    const html = barOneDateHtml(dates, "en", now);
    expect(html).toContain('title="created 2026-09-15 · worked 2026-12-02 · updated 2026-12-03"');
    expect(html).toContain('<span class="wiki-bc-date-one wiki-bc-worked" title=');
    expect(html).toContain(">worked 1 day ago</span>");
    expect(barOneDateHtml(dates, "no", now)).toContain(">jobbet med for 1 dag siden</span>");
  });
  test("falls back to updated, then created, and is empty with no date", () => {
    expect(barOneDateHtml({ created: "2026-09-15", updated: "2026-12-03" }, "en", now)).toContain(">updated today</span>");
    expect(barOneDateHtml({ created: "2026-12-01" }, "en", now)).toContain(">created 2 days ago</span>");
    expect(barOneDateHtml({}, "en", now)).toBe("");
  });
  // Class check (round 3, PR 940): the one date follows the rail's rule for a
  // touched page — its real date and word, with a dotted mark — in every state.
  const touch = { ms: 0, label: "2026-12-02", pass: false };
  test("touched, with a worked day: the worked day, worked ink, a dotted mark; the title names the touch", () => {
    const html = barOneDateHtml({ worked: "2026-11-20", touched: touch }, "en", now);
    expect(html).toContain('class="wiki-bc-date-one wiki-bc-worked wiki-bc-date-touched"');
    expect(html).toContain(">worked 13 days ago</span>");
    expect(html).toMatch(/title="[^"]*worked 2026-11-20[^"]*touched 2026-12-02/);
  });
  test("touched, no worked day, a dated status line: no bar date", () => {
    expect(barOneDateHtml({ created: "2024-01-02", updated: "2024-03-01", touched: touch }, "en", now, true)).toBe("");
  });
  test("touched, no worked day, no dated status line: the update, marked; never the touch's day", () => {
    const html = barOneDateHtml({ created: "2026-11-01", updated: "2026-11-23", touched: touch }, "no", now);
    expect(html).toContain('class="wiki-bc-date-one wiki-bc-date-touched"');
    expect(html).toContain(">oppdatert for 10 dager siden</span>");
  });
  test("not touched: no mark", () => {
    expect(barOneDateHtml({ worked: "2026-12-02" }, "en", now)).not.toContain("wiki-bc-date-touched");
  });
  test("a frontmatter date with a time reads as its day (fix round 1 batch 4)", () => {
    expect(barOneDateHtml({ created: "2026-12-01 10:30" }, "en", now)).toContain(">created 2 days ago</span>");
    expect(barOneDateHtml({ updated: "2026-12-02T08:00:00Z" }, "no", now)).toContain(">oppdatert for 1 dag siden</span>");
  });
  test("no second «updated»: with no worked day and a dated status line, no bar date", () => {
    expect(barOneDateHtml({ created: "2026-09-15", updated: "2026-12-03" }, "en", now, true)).toBe("");
    expect(barOneDateHtml(dates, "en", now, true)).toContain(">worked 1 day ago</span>");
  });
  test("All's slots are unchanged: created, worked, updated", () => {
    expect(barDatesHtml(dates)).toMatch(/^<span class="wiki-bc-date">created 2026-09-15 · <span class="wiki-bc-worked"[^>]*>worked 2026-12-02<\/span> · updated 2026-12-03<\/span>$/);
    expect(barDatesHtml({})).toBe("");
  });
});

describe("the header's keys (D3)", () => {
  const ev = (key: string, more: Partial<Parameters<typeof headerKeyAction>[0]> = {}) => ({
    key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...more,
  });
  test("m opens «Mer», Caps Lock's M too; ⇧M is the site menu's", () => {
    expect(headerKeyAction(ev("m"))).toBe("more");
    expect(headerKeyAction(ev("M"))).toBe("more");
    expect(headerKeyAction(ev("M", { shiftKey: true }))).toBeNull();
    expect(headerKeyAction(ev("m", { shiftKey: true }))).toBeNull();
  });
  test("? opens the sheet", () => {
    expect(headerKeyAction(ev("?", { shiftKey: true }))).toBe("sheet");
  });
  test("refused with a modifier, on repeat, under a dialog and in a typing target", () => {
    for (const more of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true }, { targetInDialog: true }, { targetTag: "INPUT" }, { targetEditable: true }]) {
      expect(headerKeyAction(ev("m", more))).toBeNull();
      expect(headerKeyAction(ev("?", { shiftKey: true, ...more }))).toBeNull();
    }
  });
  test("the sheet names the find key of the reader's platform: ⌘K on a Mac, Ctrl K elsewhere (fix round 1 batch 3)", () => {
    expect(keySheetTemplateHtml("en", undefined, true)).toContain("<kbd>⌘K</kbd>");
    expect(keySheetTemplateHtml("en", undefined, true)).not.toContain("Ctrl K");
    expect(keySheetTemplateHtml("en", undefined, false)).toContain("<kbd>Ctrl K</kbd>");
    expect(keySheetTemplateHtml("en", undefined, false)).not.toContain("⌘K");
  });
  test("the sheet's template is inert and carries the keys and the legend", () => {
    const html = keySheetTemplateHtml("en");
    expect(html.startsWith('<template id="wikiKeySheetTpl">')).toBe(true);
    expect(html).toContain("<kbd>⇧M</kbd>");
    expect(html).toContain('class="wiki-legend"');
  });
});
