import { describe, expect, test } from "bun:test";
import { SL_UPDATED_CLASS, barMarksHtml, barMoreHtml, quietHeaderCss, statusLineHtml } from "./wiki-quiet-header.ts";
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
    ["no", "Hva som er på siden", "Flere verktøy, og hva som er på siden"],
    ["en", "What is on this page", "More tools, and what is on this page"],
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

describe("the status line's age and reason (D6)", () => {
  const NOW = new Date(2026, 11, 6, 12);
  test("a blocked plan: the word, then «· 81 dager · on ROS approval» in one element of the state span", () => {
    const html = statusLineHtml(
      { plan_status: "blocked", status_date: "2026-09-16", status_note: "BLOCKED 2026-09-16 on ROS approval: PRs 1-2 landed." },
      "no",
      NOW,
    );
    expect(html).toContain('<span class="wiki-sl-since"><span class="wiki-sl-age" data-age-days="81">· 81 dager</span><span class="wiki-sl-reason">· on ROS approval</span></span></span>');
    // The note the chips row's status chip carried, now the state's hover.
    expect(html).toContain('title="2026-09-16 — BLOCKED 2026-09-16 on ROS approval: PRs 1-2 landed."');
  });
  test("in flight: the age, no reason, even with a note that reads like one", () => {
    const html = statusLineHtml({ plan_status: "in-flight", status_date: "2026-11-24", status_note: "Blocked on nothing" }, "en", NOW);
    expect(html).toContain('<span class="wiki-sl-age" data-age-days="12">· 12 days</span>');
    expect(html).not.toContain("wiki-sl-reason");
  });
  test("no status_date, or proposed: no age; no state: neither", () => {
    expect(statusLineHtml({ plan_status: "blocked", status_note: "Blocked on ROS" }, "en", NOW)).not.toContain("wiki-sl-age");
    expect(statusLineHtml({ plan_status: "blocked", status_note: "Blocked on ROS" }, "en", NOW)).toContain("· on ROS</span>");
    expect(statusLineHtml({ plan_status: "proposed", status_date: "2026-09-16" }, "en", NOW)).not.toContain("wiki-sl-since");
    expect(statusLineHtml({ status_date: "2026-09-16", status_note: "Blocked on ROS" }, "en", NOW)).not.toContain("wiki-sl-since");
  });
  test("the reason is escaped", () => {
    expect(statusLineHtml({ plan_status: "blocked", status_note: "Blocked on <b>x</b>" }, "en", NOW)).toContain("· on &lt;b&gt;x&lt;/b&gt;");
  });
  test("the age hides while a late status-date line is lifted onto the line, by CSS, not the renderer", () => {
    const css = quietHeaderCss().replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toContain('.wiki-status-line:has(> .wiki-sl-flags [data-status-date="late"]) .wiki-sl-age { display: none; }');
  });
  test("«Om siden» is not floated right (D9)", () => {
    const css = quietHeaderCss().replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = /\.wiki-about-btn \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).not.toContain("margin-left: auto");
  });
});

describe("«Mer»'s row (D4)", () => {
  test("«On this page» with the wiki's idLabels and a link to the ? sheet, no legend", () => {
    const html = barMarksHtml("no", { D: { one: "Beslutning", other: "Beslutninger" } });
    expect(html).toContain('<div class="wiki-page-marks" data-lang="no" data-id-labels="{&quot;D&quot;:{&quot;one&quot;:&quot;Beslutning&quot;,&quot;other&quot;:&quot;Beslutninger&quot;}}">');
    expect(html).toContain('<span class="wiki-pm-head">På siden</span><span class="wiki-pm-chips"></span>');
    expect(html).toContain('aria-keyshortcuts="?"');
    expect(html).not.toContain("wiki-legend");
    expect(barMarksHtml("en")).not.toContain("data-id-labels");
  });
});

describe("the reason on any casing of blocked (fix round 1 batch 3)", () => {
  test("plan_status «Blocked» reads its reason too", () => {
    expect(statusLineHtml({ plan_status: "Blocked", status_note: "BLOCKED on ROS" }, "en", new Date(2026, 11, 6))).toContain('<span class="wiki-sl-reason">· on ROS</span>');
  });
});
