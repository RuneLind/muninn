import { describe, expect, test } from "bun:test";
import {
  areaPaneHtml,
  areasRailHtml,
  areaView,
  issueInWindow,
  issueIsMine,
  parseAreaPrefs,
  plainOneLine,
  statusBand,
  type AreasCtx,
  type AreasGetBody,
} from "./wiki-areas.ts";
import type { AreasIssue, AreasMap } from "../../../wiki/work-map/areas-schema.ts";
import { stateHtml } from "./wiki-effort-page.ts";

const DAY = 86_400_000;
const RUN = Date.parse("2026-03-20T12:00:00Z");
const ago = (d: number) => new Date(RUN - d * DAY).toISOString().replace(/\.\d{3}Z$/, "Z");

const iss = (key: string, days: number | null, extra: Partial<AreasIssue> = {}): AreasIssue => ({
  key,
  summary: `Summary ${key}`,
  status: "Open",
  assignee: "Bo Byte",
  reporter: "Cy Cache",
  ...(days === null ? {} : { updated: ago(days) }),
  ...extra,
});

function fixture(): AreasMap {
  const i1 = iss("DEMO-1", 3, { assignee: "Ada Admin", status: "Done" });
  const i2 = iss("DEMO-2", 20, { reporter: "Ada Admin", status: "In Progress" });
  const i3 = iss("DEMO-3", 45);
  const i4 = iss("DEMO-4", null);
  const i5 = iss("DEMO-5", -2); // newer than the work map's run: in every window
  return {
    version: 1,
    kind: "areas",
    runAtMs: RUN + DAY,
    windows: { logDays: 45, jiraDays: 60 },
    workWiki: { name: "code-wiki", runAtMs: RUN },
    snapshotAt: ago(1),
    areas: [
      {
        id: "billing",
        name: "Billing",
        pages: ["concepts/Invoice.md", "concepts/Gone.md"],
        efforts: [
          { id: "quiet-one", name: "Quiet one", oneLine: "", state: "quiet", pages: [] },
          { id: "invoices", name: "Invoice rework", oneLine: "Rework ⟦plans/invoice.mdx⟧ now.", state: "active", pages: [] },
        ],
        epics: [
          { key: "DEMO-10", summary: "Small epic", status: "Open", efforts: [], issues: [i3] },
          { key: "DEMO-11", summary: "Big epic", status: "Open", efforts: ["invoices"], issues: [i1, i2] },
        ],
        issues: [i5, i1, i2, i3, i4],
        people: ["Ada Admin", "Bo Byte", "Cy Cache"],
        log: [{ date: ago(2).slice(0, 10), kind: "update", title: "Invoice page rewritten", pages: ["concepts/Invoice.md"] }],
      },
      { id: "empty", name: "Empty area", pages: [], efforts: [], epics: [], issues: [], people: [], log: [] },
    ],
    wholeWiki: [{ id: "sweep", name: "Wiki sweep", oneLine: "", state: "active", pages: [{ relPath: "concepts/Invoice.md", via: ["log"] }] }],
    pageJira: {},
    warnings: [],
  };
}

const body = (map: AreasMap = fixture()): AreasGetBody & { map: AreasMap } => ({ map, withoutMe: "Ada Admin" });

function ctx(over: Partial<AreasCtx> = {}): AreasCtx {
  return {
    lang: "en",
    wiki: "fag",
    prefs: { days: 30, withoutMe: false },
    now: RUN,
    areaHref: (id) => `/wiki?wiki=fag&area=${id}`,
    effortHref: (id) => `/wiki?wiki=code-wiki&effort=${id}`,
    page: (rel) => (rel === "concepts/Invoice.md" ? { href: "/wiki?wiki=fag&relPath=x", title: "Invoice" } : null),
    keyPage: (key) => (key === "DEMO-11" ? { href: "/wiki?wiki=fag&relPath=s", relPath: "sources/jira/DEMO-11.md" } : null),
    ...over,
  };
}

describe("windows", () => {
  test("count back from the work map's run with no upper end; undated is in none", () => {
    expect(issueInWindow({ updated: ago(14) }, RUN, 14)).toBe(true);
    // Calendar days, not 24-hour spans: later on day 14 is still day 14.
    expect(issueInWindow({ updated: ago(14.01) }, RUN, 14)).toBe(true);
    expect(issueInWindow({ updated: ago(15) }, RUN, 14)).toBe(false);
    expect(issueInWindow({ updated: ago(-30) }, RUN, 14)).toBe(true);
    expect(issueInWindow({}, RUN, 60)).toBe(false);
  });

  test("a window filters issues, epics and people", () => {
    const map = fixture();
    const a = map.areas[0]!;
    const v14 = areaView(a, map, { days: 14, withoutMe: false }, "Ada Admin");
    expect(v14.issues.map((i) => i.key)).toEqual(["DEMO-5", "DEMO-1"]);
    expect(v14.epics.map((e) => e.key)).toEqual(["DEMO-11"]);
    expect(v14.epics[0]!.issues.map((i) => i.key)).toEqual(["DEMO-1"]);
    const v60 = areaView(a, map, { days: 60, withoutMe: false }, "Ada Admin");
    expect(v60.issues.map((i) => i.key)).toEqual(["DEMO-5", "DEMO-1", "DEMO-2", "DEMO-3"]);
    // Most issues first, so the big epic leads the small one listed before it.
    expect(v60.epics.map((e) => e.key)).toEqual(["DEMO-11", "DEMO-10"]);
    expect(v60.people).toEqual(["Bo Byte", "Cy Cache", "Ada Admin"]);
    expect(v60.loose.map((i) => i.key)).toEqual(["DEMO-5"]);
    expect(v60.efforts.map((e) => e.id)).toEqual(["invoices", "quiet-one"]);
  });

  test("«Without me» hides an issue the owner is assigned to or reported", () => {
    expect(issueIsMine({ assignee: "Ada Admin" }, "Ada Admin")).toBe(true);
    expect(issueIsMine({ reporter: "Ada Admin" }, "Ada Admin")).toBe(true);
    expect(issueIsMine({ assignee: "Bo Byte", reporter: "Cy Cache" }, "Ada Admin")).toBe(false);
    expect(issueIsMine({ assignee: "Ada Admin" }, null)).toBe(false);
    const map = fixture();
    const v = areaView(map.areas[0]!, map, { days: 30, withoutMe: true }, "Ada Admin");
    expect(v.issues.map((i) => i.key)).toEqual(["DEMO-5"]);
    expect(v.people).not.toContain("Ada Admin");
    expect(v.epics).toEqual([]);
  });

  test("stored prefs fall back field by field", () => {
    expect(parseAreaPrefs({ days: 60, withoutMe: true })).toEqual({ days: 60, withoutMe: true });
    expect(parseAreaPrefs({ days: 7, withoutMe: "yes" })).toEqual({ days: 30, withoutMe: false });
    expect(parseAreaPrefs(null)).toEqual({ days: 30, withoutMe: false });
  });
});

describe("status bands", () => {
  // Every status the bar must place, Norwegian and English. Closed-without-doing
  // (won't do, cancelled, henlagt) goes with done: the work is off the table.
  const TABLE: [string, "done" | "work" | "open"][] = [
    ["Done", "done"],
    ["Resolved", "done"],
    ["Closed", "done"],
    ["Rejected", "done"],
    ["Won't Do", "done"],
    ["Won’t Fix", "done"],
    ["Cancelled", "done"],
    ["Canceled", "done"],
    ["Ferdig", "done"],
    ["Ferdigstilt", "done"],
    ["Lukket", "done"],
    ["Produksjonsatt", "done"],
    ["Avvist", "done"],
    ["Kansellert", "done"],
    ["Henlagt", "done"],
    ["Avsluttet", "done"],
    ["In Progress", "work"],
    ["In Review", "work"],
    ["Code Review", "work"],
    ["Testing", "work"],
    ["In Test", "work"],
    ["Ready for QA", "work"],
    ["In Development", "work"],
    ["Utvikle og teste", "work"],
    ["Under utvikling", "work"],
    ["Til Utvikle", "work"],
    ["Til produksjonssette", "work"],
    ["Kvalitetssikring", "work"],
    ["Etter QA", "work"],
    ["Akseptanse test", "work"],
    ["Akseptansetest", "work"],
    // Inflections and compounds: each row's only match is one list entry or
    // one tail rule, so dropping that entry or rule fails the row.
    ["Complete", "done"],
    ["Completed", "done"],
    ["Wont Do", "done"],
    ["Reviewing", "work"],
    ["Tested", "work"],
    ["Testes", "work"],
    ["Klar til å teste", "work"],
    ["Ready to develop", "work"],
    ["Developing", "work"],
    ["Developed", "work"],
    ["Utvikles", "work"],
    ["Kvalitetssikres", "work"],
    ["Til akseptanse", "work"],
    ["Systemtest", "work"],
    ["Til systemtest", "work"],
    ["Integrasjonstest", "work"],
    ["Akseptansetesting", "work"],
    ["Open", "open"],
    ["To Do", "open"],
    ["Backlog", "open"],
    ["Avklare behov", "open"],
    ["Analysere", "open"],
    ["Under analyse", "open"],
    ["UX-Design", "open"],
    ["Kø", "open"],
    ["Prioritert (migrated)", "open"],
    ["Til attestering", "open"],
    ["Contested", "open"],
    ["Not done", "open"],
    ["Ikke ferdig", "open"],
    // A «…test» tail needs a compound head of four letters or more, and an
    // «…attest» (a certificate) is not a test.
    ["Protest", "open"],
    ["Venter på legeattest", "open"],
    ["", "open"],
  ];
  test.each(TABLE)("%p is %s", (status, band) => {
    expect(statusBand(status)).toBe(band);
  });
});

test("one-liners read their path markers as file names", () => {
  expect(plainOneLine("Rework ⟦plans/invoice.mdx⟧ now.")).toBe("Rework invoice now.");
});

describe("the rail section", () => {
  test("no map and an unreadable map say different things", () => {
    const none = areasRailHtml({ kind: "no-map" }, ctx(), null);
    const bad = areasRailHtml({ kind: "map-error" }, ctx(), null);
    expect(none).toContain('data-areas-state="no-map"');
    expect(none).toContain("No areas map yet");
    expect(bad).toContain('data-areas-state="map-error"');
    expect(bad).toContain("Could not read the areas map");
    expect(bad).not.toContain("No areas map yet");
  });

  test("cards per area, the window's counts and «Whole wiki»", () => {
    const html = areasRailHtml({ kind: "map", body: body() }, ctx(), "billing");
    expect(html.match(/data-area-link="/g)?.length).toBe(2);
    expect(html).toContain('class="wiki-area-card sel" href="/wiki?wiki=fag&amp;area=billing"');
    expect(html).toContain("<span>2 efforts</span> · <span>1 epic</span> · <span>3 Jira issues</span>");
    expect(html).toContain("◆ Invoice rework");
    expect(html).not.toContain("◆ Quiet one");
    expect(html).toContain("✎ 1 content change");
    expect(html).toContain("Whole wiki");
    expect(html).toContain('data-area-whole="sweep"');
    expect(html).toContain('data-area-without-me aria-pressed="false"');
    expect(html).toContain("as of 20 Mar");
  });

  test("the card's ✎ count leaves out lint lines and follows the window chip", () => {
    const map = fixture();
    const day = (d: number) => ago(d).slice(0, 10);
    map.areas[0]!.log = [
      { date: day(2), kind: "update", title: "a", pages: [] },
      { date: day(3), kind: "lint", title: "lint sweep", pages: [] },
      { date: day(20), kind: "ingest", title: "b", pages: [] },
      { date: day(40), kind: "update", title: "c", pages: [] },
    ];
    const count = (days: 14 | 30 | 60) =>
      areasRailHtml({ kind: "map", body: body(map) }, ctx({ prefs: { days, withoutMe: false } }), null).match(/✎ (\d+) content change/)?.[1];
    expect([count(14), count(30), count(60)]).toEqual(["1", "2", "3"]);
  });

  test("Norwegian chrome under language no", () => {
    const html = areasRailHtml({ kind: "map", body: body() }, ctx({ lang: "no" }), null);
    for (const s of ["Områder", "Hele wikien", "Uten meg", "14 d", "30 d", "60 d", "innsatser", "Jira-saker", "per 20.03"]) expect(html).toContain(s);
    expect(areasRailHtml({ kind: "no-map" }, ctx({ lang: "no" }), null)).toContain("Ingen områdekart ennå");
  });

  test("no owner name: no «Without me»", () => {
    expect(areasRailHtml({ kind: "map", body: { ...body(), withoutMe: null } }, ctx(), null)).not.toContain("data-area-without-me");
  });
});

describe("the pane", () => {
  test("three columns; an effort links when the work wiki is registered, else plain text", () => {
    const linked = areaPaneHtml(body(), ctx(), "billing", "/wiki?wiki=fag");
    for (const col of ["wiki", "work", "jira"]) expect(linked).toContain(`data-area-col="${col}"`);
    expect(linked).toContain('<a class="wiki-area-effort-link" href="/wiki?wiki=code-wiki&amp;effort=invoices"');
    expect(linked).toContain("Rework invoice now.");
    // A page the listing lacks is text; one it holds is a reader link.
    expect(linked).toContain('data-relpath="concepts/Invoice.md">Invoice</a>');
    expect(linked).toContain("concepts/Gone.md");
    // An epic key with a stub page links to it.
    expect(linked).toContain('data-relpath="sources/jira/DEMO-11.md">DEMO-11</a>');
    expect(linked).toContain("Jira <span class=\"wiki-area-h-date\">as of 19 Mar</span>");
    const plain = areaPaneHtml(body(), ctx({ effortHref: () => null }), "billing", "/wiki?wiki=fag");
    expect(plain).not.toContain("wiki-area-effort-link");
    expect(plain).toContain('<span class="wiki-area-effort-text" data-area-effort="invoices"');
  });

  test("an epic's <summary> holds no link; the epic page link sits in the body", () => {
    const html = areaPaneHtml(body(), ctx(), "billing", "/wiki?wiki=fag");
    const summaries = [...html.matchAll(/<summary>([\s\S]*?)<\/summary>/g)].map((m) => m[1]!);
    expect(summaries.length).toBeGreaterThan(0);
    for (const s of summaries) expect(s).not.toMatch(/<a[\s>]/);
    const epic = html.match(/<details class="wiki-area-epic" data-area-epic="DEMO-11">[\s\S]*?<\/details>/)![0];
    expect(epic.slice(epic.indexOf("</summary>"))).toContain('data-relpath="sources/jira/DEMO-11.md">DEMO-11</a>');
  });

  test("an epic with no page has no page link in its body", () => {
    // 60 d brings DEMO-10 (its one issue is 45 d old) into view; ctx's keyPage has no page for it.
    const html = areaPaneHtml(body(), ctx({ prefs: { days: 60, withoutMe: false } }), "billing", "/wiki?wiki=fag");
    const epic = html.match(/<details class="wiki-area-epic" data-area-epic="DEMO-10">[\s\S]*?<\/details>/)![0];
    expect(epic).not.toContain("wiki-area-epic-page");
    expect(html.match(/<details class="wiki-area-epic" data-area-epic="DEMO-11">[\s\S]*?<\/details>/)![0]).toContain("wiki-area-epic-page");
  });

  test("an id the map does not hold lists the areas", () => {
    const html = areaPaneHtml(body(), ctx(), "nope", "/wiki?wiki=fag");
    expect(html).toContain('data-area-status="unknown"');
    expect(html).toContain('data-area-link="billing"');
  });
});

describe("wording (fix round 1, batch 5)", () => {
  const text = (html: string) => html.replace(/<[^>]*>/g, "");

  test("the Jira column's heading says Jira once, then its date", () => {
    const h2 = (lang: "en" | "no") =>
      text(areaPaneHtml(body(), ctx({ lang }), "billing", "/wiki?wiki=fag").match(/data-area-col="jira"><h2>([\s\S]*?)<\/h2>/)![1]!);
    expect(h2("no")).toBe("Jira per 19.03");
    expect(h2("en")).toBe("Jira as of 19 Mar");
    // No snapshot date: the heading is the bare word.
    const map = fixture();
    delete (map as { snapshotAt?: string }).snapshotAt;
    expect(text(areaPaneHtml(body(map), ctx({ lang: "no" }), "billing", "/wiki?wiki=fag").match(/data-area-col="jira"><h2>([\s\S]*?)<\/h2>/)![1]!)).toBe("Jira");
  });

  test("the open band reads «åpne» in the bar's label and title", () => {
    const html = areaPaneHtml(body(), ctx({ lang: "no", prefs: { days: 60, withoutMe: false } }), "billing", "/wiki?wiki=fag");
    const bar = html.match(/data-area-epic="DEMO-11">[\s\S]*?<span class="wiki-area-bar"[^>]*>/)![0];
    expect(bar).toContain('aria-label="1 ferdig · 1 under arbeid · 0 åpne"');
    expect(bar).toContain('title="1 ferdig · 1 under arbeid · 0 åpne"');
    expect(html).not.toContain("avklare");
  });

  test("the bar counts open issues as «1 åpen», «2 åpne» and «N open»", () => {
    const withOpen = (n: number) => {
      const map = fixture();
      const area = map.areas[0]!;
      const extra = Array.from({ length: n }, (_, k) => iss(`DEMO-${20 + k}`, 5));
      area.epics[1]!.issues.push(...extra);
      area.issues.push(...extra);
      return body(map);
    };
    const bar = (n: number, lang: "en" | "no") =>
      areaPaneHtml(withOpen(n), ctx({ lang, prefs: { days: 60, withoutMe: false } }), "billing", "/wiki?wiki=fag")
        .match(/data-area-epic="DEMO-11">[\s\S]*?<span class="wiki-area-bar"[^>]*>/)![0];
    for (const [n, lang, words] of [
      [1, "no", "1 ferdig · 1 under arbeid · 1 åpen"],
      [2, "no", "1 ferdig · 1 under arbeid · 2 åpne"],
      [1, "en", "1 done · 1 in progress · 1 open"],
      [2, "en", "1 done · 1 in progress · 2 open"],
    ] as const) {
      expect(bar(n, lang)).toContain(`aria-label="${words}"`);
      expect(bar(n, lang)).toContain(`title="${words}"`);
    }
  });

  test("a «Whole wiki» row does not call every wiki-wide effort maintenance", () => {
    for (const lang of ["en", "no"] as const) {
      const html = areasRailHtml({ kind: "map", body: body() }, ctx({ lang }), null);
      const row = html.match(/<div class="wiki-area-card whole"[\s\S]*?<\/div>/)![0];
      expect(row).not.toMatch(/maintenance|vedlikehold/);
      expect(text(row)).toContain(lang === "no" ? "1 side" : "1 page");
    }
  });
});

describe("wording (fix round 1, batch 6)", () => {
  const text = (html: string) => html.replace(/<[^>]*>/g, "");

  test("an effort's state chip is the reader's shared one, in English in both languages", () => {
    for (const lang of ["en", "no"] as const) {
      const pane = areaPaneHtml(body(), ctx({ lang }), "billing", "/wiki?wiki=fag");
      const chips = pane.match(/<span class="wiki-wm-state [^"]*">[^<]*<\/span>/g)!;
      expect(chips).toContain(stateHtml("active"));
      expect(chips).toContain(stateHtml("quiet"));
      const rail = areasRailHtml({ kind: "map", body: body() }, ctx({ lang }), null);
      // The card's «moving» row and the «Whole wiki» row each carry a chip.
      const moving = rail.match(/◆ Invoice rework<\/span>(<span class="wiki-wm-state[^>]*>[^<]*<\/span>)/)![1];
      expect(moving).toBe(stateHtml("active"));
      const whole = rail.match(/<div class="wiki-area-card whole"[\s\S]*?<\/div>/)![0];
      expect(whole).toContain(stateHtml("active"));
      for (const word of ["aktiv<", "stille<"]) expect(pane + rail).not.toContain(word);
    }
  });

  test("the pages heading reads «Sider»; «Uten meg» says who is assigned or has reported", () => {
    const no = areaPaneHtml(body(), ctx({ lang: "no" }), "billing", "/wiki?wiki=fag");
    expect(no).toContain("<h3>Sider (2)</h3>");
    expect(no).not.toContain("Sidene");
    const title = (lang: "en" | "no") => areasRailHtml({ kind: "map", body: body() }, ctx({ lang }), null).match(/data-area-without-me[^>]*title="([^"]*)"/)![1];
    expect(title("no")).toBe("Skjul Jira-saker som Ada Admin er tildelt eller har meldt inn");
    expect(title("en")).toBe("Hide the Jira issues Ada Admin is assigned to or reported");
  });

  test("the window chips' group is labelled by what it chooses", () => {
    const group = (lang: "en" | "no", me: string | null) =>
      areaPaneHtml({ ...body(), withoutMe: me }, ctx({ lang }), "billing", "/wiki?wiki=fag").match(/<span class="wiki-area-controls"[^>]*>/)![0];
    expect(group("no", "Ada Admin")).toBe('<span class="wiki-area-controls" role="group" aria-label="Tidsvindu og filter">');
    expect(group("en", "Ada Admin")).toBe('<span class="wiki-area-controls" role="group" aria-label="Time window and filter">');
    expect(group("no", null)).toBe('<span class="wiki-area-controls" role="group" aria-label="Tidsvindu">');
    expect(group("en", null)).toBe('<span class="wiki-area-controls" role="group" aria-label="Time window">');
    expect(text(group("no", null))).toBe("");
  });
});

describe("dates west of UTC", () => {
  // A child process: TZ cannot be set and restored inside this one (see wiki-work-card.test.ts).
  const PROBE = `
    const { areaDate } = await import(process.env.AREAS_MODULE);
    const now = Date.parse("2026-06-01T12:00:00Z");
    console.log(JSON.stringify({
      offset: new Date(Date.parse("2026-02-10T12:00:00Z")).getTimezoneOffset(),
      dayNo: areaDate("2026-02-10", "no", now),
      dayEn: areaDate("2026-02-10", "en", now),
      dayOtherYear: areaDate("2025-01-01", "no", now),
      stampNoon: areaDate("2026-02-10T12:00:00Z", "no", now),
      stampEarly: areaDate("2026-02-10T02:00:00Z", "no", now),
    }));
  `;
  test("a date-only value keeps its day; a timestamp reads on the local calendar", () => {
    const out = Bun.spawnSync([process.execPath, "-e", PROBE], {
      cwd: import.meta.dir,
      env: { ...process.env, TZ: "America/New_York", AREAS_MODULE: `${import.meta.dir}/wiki-areas.ts` },
    });
    expect(out.stderr.toString()).toBe("");
    const got = JSON.parse(out.stdout.toString());
    // The zone really moved the child's clock (EST, UTC−5), or the rest proves nothing.
    expect(got.offset).toBe(300);
    expect(got).toEqual({ offset: 300, dayNo: "10.02", dayEn: "10 Feb", dayOtherYear: "01.01.2025", stampNoon: "10.02", stampEarly: "09.02" });
  }, 30_000);
});

describe("change lines and age (fix round 2, batch 1)", () => {
  const day = (d: number) => ago(d).slice(0, 10);
  const wikiCol = (html: string) => html.match(/<section class="wiki-area-col" data-area-col="wiki">[\s\S]*?<\/section>/)![0];

  test("the pane lists exactly the content changes the card counts, for every window", () => {
    const map = fixture();
    map.areas[0]!.log = [
      { date: day(2), kind: "update", title: "a", pages: [] },
      { date: day(3), kind: "lint", title: "lint sweep", pages: [] },
      { date: day(14), kind: "ingest", title: "edge", pages: [] },
      { date: day(20), kind: "ingest", title: "b", pages: [] },
      { date: day(40), kind: "update", title: "c", pages: [] },
    ];
    for (const days of [14, 30, 60] as const) {
      const c = ctx({ prefs: { days, withoutMe: false } });
      const card = Number(areasRailHtml({ kind: "map", body: body(map) }, c, null).match(/✎ (\d+) content change/)![1]);
      const col = wikiCol(areaPaneHtml(body(map), c, "billing", "/wiki?wiki=fag"));
      expect(col.match(/<div class="wiki-area-line">/g)?.length ?? 0).toBe(card);
      expect(col).not.toContain("lint sweep");
    }
    // An entry exactly 14 days before a midnight run is in the 14-day window.
    map.workWiki.runAtMs = Date.parse("2026-03-20");
    map.areas[0]!.log = [{ date: "2026-03-06", kind: "update", title: "edge", pages: [] }];
    const c14 = ctx({ prefs: { days: 14, withoutMe: false }, now: map.workWiki.runAtMs });
    expect(wikiCol(areaPaneHtml(body(map), c14, "billing", "/wiki?wiki=fag"))).toContain("<span>edge</span>");
    expect(areasRailHtml({ kind: "map", body: body(map) }, c14, null)).toContain("✎ 1 content change");
  });

  test("past ten lines the pane's «+N more» makes up the card's count; empty text says the chip's days", () => {
    const map = fixture();
    map.areas[0]!.log = Array.from({ length: 12 }, (_, k) => ({ date: day(1 + k), kind: "update", title: `t${k}`, pages: [] }));
    map.areas[0]!.log.push({ date: day(1), kind: "lint", title: "lint sweep", pages: [] }, { date: day(50), kind: "update", title: "old", pages: [] });
    const col = wikiCol(areaPaneHtml(body(map), ctx(), "billing", "/wiki?wiki=fag"));
    expect(col.match(/<div class="wiki-area-line">/g)!.length).toBe(10);
    expect(col).toContain("+2 more");
    map.areas[0]!.log = [{ date: day(20), kind: "update", title: "c", pages: [] }, { date: day(1), kind: "lint", title: "lint sweep", pages: [] }];
    const empty = wikiCol(areaPaneHtml(body(map), ctx({ prefs: { days: 14, withoutMe: false } }), "billing", "/wiki?wiki=fag"));
    expect(empty).toContain("No content changes in the last 14 days.");
    expect(empty).not.toContain("wiki-area-line");
  });

  test("the card's age chip counts only content changes in the window, not lint lines", () => {
    const map = fixture();
    const a = map.areas[0]!;
    a.issues = [];
    a.epics = [];
    a.log = [{ date: day(2), kind: "lint", title: "lint sweep", pages: [] }, { date: day(40), kind: "update", title: "c", pages: [] }];
    const chip = (days: 14 | 30 | 60) =>
      areasRailHtml({ kind: "map", body: body(map) }, ctx({ prefs: { days, withoutMe: false } }), null)
        .match(/data-area-link="billing"[\s\S]*?<\/a>/)![0]
        .match(/class="wiki-area-age"[^>]*>(\d+)d</)?.[1];
    expect(chip(30)).toBeUndefined();
    expect(chip(60)).toBe("40");
    expect(areaView(a, map, { days: 30, withoutMe: false }, null).last).toBeNull();
  });

  // A child process per zone: TZ cannot be set and restored inside this one.
  const PROBE = `
    const { ageDays, areasRailHtml } = await import(process.env.AREAS_MODULE);
    const map = JSON.parse(process.env.AREAS_MAP);
    const ctx = { lang: "en", wiki: "fag", prefs: { days: 30, withoutMe: false }, now: map.workWiki.runAtMs,
      areaHref: (id) => id, effortHref: () => null, page: () => null, keyPage: () => null };
    const title = (stamp) => {
      map.areas[0].issues = [{ key: "DEMO-1", summary: "s", status: "Open", updated: stamp }];
      return areasRailHtml({ kind: "map", body: { map, withoutMe: null } }, ctx, null).match(/class="wiki-area-age" title="([^"]*)"/)[1];
    };
    console.log(JSON.stringify({
      offset: new Date(Date.parse("2026-06-01T12:00:00Z")).getTimezoneOffset(),
      ny: ageDays("2026-06-01", Date.parse("2026-06-01T20:00:00Z")),
      tokyo: ageDays("2026-06-01", Date.parse("2026-06-01T14:00:00Z")),
      noon: ageDays("2026-06-01", Date.parse("2026-06-01T12:00:00Z")),
      yesterday: ageDays("2026-05-31", Date.parse("2026-06-01T12:00:00Z")),
      titleA: title("2026-03-20T02:00:00Z"),
      titleB: title("2026-03-19T20:00:00Z"),
      titleDay: title("2026-03-18"),
    }));
  `;
  const run = (TZ: string) => {
    const map = fixture();
    map.areas[0]!.epics = [];
    map.areas[0]!.log = [];
    const out = Bun.spawnSync([process.execPath, "-e", PROBE], {
      cwd: import.meta.dir,
      env: { ...process.env, TZ, AREAS_MODULE: `${import.meta.dir}/wiki-areas.ts`, AREAS_MAP: JSON.stringify(map) },
    });
    expect(out.stderr.toString()).toBe("");
    return JSON.parse(out.stdout.toString());
  };
  // [zone, offset in June (proves the zone took), date-only age, title of each stamp]
  test.each([
    ["America/New_York", 240, { ny: 0, tokyo: 0, noon: 0, yesterday: 1 }, ["2026-03-19", "2026-03-19"]],
    ["Asia/Tokyo", -540, { ny: 1, tokyo: 0, noon: 0, yesterday: 1 }, ["2026-03-20", "2026-03-20"]],
    ["UTC", 0, { ny: 0, tokyo: 0, noon: 0, yesterday: 1 }, ["2026-03-20", "2026-03-19"]],
  ] as const)("a date-only age counts local calendar days; the title is the local date (%s)", (TZ, offset, ages, [titleA, titleB]) => {
    expect(run(TZ)).toEqual({ offset, ...ages, titleA, titleB, titleDay: "2026-03-18" });
  }, 30_000);
});

describe("one day model (class check)", () => {
  // Spec: every value is a day on the reader's local calendar (date-only = that
  // label, timestamp = its local day, impossible date = none). Window = days back
  // from the run's local day, no upper end, at most the map's stored days; age =
  // local today − day, ≥ 0; the chip shows the least age in the window. The
  // oracle builds values with Intl (explicit zone), the module runs in a child
  // with TZ set (TZ cannot be set and restored in this process).
  type Kind = "date" | "tsEarly" | "tsLate" | "badDate" | "badStamp";
  const ZONES = ["America/New_York", "UTC", "Asia/Tokyo"] as const;
  const RUNS = { midnight: "2026-03-20T00:00:00Z", noon: "2026-03-20T12:00:00Z", late: "2026-03-20T23:30:00Z" } as const;
  const STORED = { log: 45, jira: 60 };
  const BAD = { badDate: "2026-02-30", badStamp: "2026-02-30T12:00:00Z" } as const;
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const parts = (ms: number, tz: string) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .formatToParts(ms)
        .map((x) => [x.type, Number(x.value)]),
    );
    return p as { year: number; month: number; day: number; hour: number; minute: number };
  };
  const dayN = (ms: number, tz: string) => {
    const p = parts(ms, tz);
    return Date.UTC(p.year, p.month - 1, p.day) / DAY;
  };
  const label = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
  /** The UTC stamp of local `hh:mm` on day `n` in `tz`. */
  const stampAt = (n: number, hh: number, mm: number, tz: string) => {
    const wall = n * DAY + (hh * 60 + mm) * 60_000;
    const off = (t: number) => {
      const p = parts(t, tz);
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(t / 60_000) * 60_000;
    };
    let t = wall - off(wall);
    t = wall - off(t);
    return new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
  };

  interface Item { kind: Kind; offset: number }
  interface Row { name: string; tz: string; run: number; now: number; window: 14 | 60; items: Item[] }
  const isLog = (k: Kind) => k === "date" || k === "badDate";
  const valueOf = (it: Item, r: Row): string => {
    if (it.kind === "badDate" || it.kind === "badStamp") return BAD[it.kind];
    const n = dayN(r.run, r.tz) - it.offset;
    return it.kind === "date" ? label(n) : stampAt(n, it.kind === "tsEarly" ? 0 : 23, 30, r.tz);
  };

  const rows: Row[] = [];
  for (const tz of ZONES)
    for (const [runName, runIso] of Object.entries(RUNS))
      for (const window of [14, 60] as const) {
        const run = Date.parse(runIso);
        for (const kind of ["date", "tsEarly", "tsLate", "badDate", "badStamp"] as const) {
          const eff = Math.min(window, isLog(kind) ? STORED.log : STORED.jira);
          // An impossible date has no day, so its offset means nothing: one row each.
          const offsets = kind.startsWith("bad") ? [0] : [...new Set([0, 1, eff - 1, eff, eff + 1, window - 1, window, window + 1, -2])];
          for (const offset of offsets) rows.push({ name: `${tz} ${runName} ${window}d ${kind} ${offset}`, tz, run, now: run, window, items: [{ kind, offset }] });
        }
        // Mixed rows: the chip shows the least age, whichever instant is later.
        for (const [a, b, kind] of [[1, 2, "tsLate"], [2, 1, "tsEarly"], [0, 0, "tsEarly"]] as const)
          rows.push({ name: `${tz} ${runName} ${window}d date ${a} + ${kind} ${b}`, tz, run, now: run, window, items: [{ kind: "date", offset: a }, { kind, offset: b }] });
      }
  // The named example: an issue at 02:00Z and an entry dated the same day, read
  // at 15:00Z the next day, are both 1 day old.
  const c = Date.parse("2026-03-21T15:00:00Z");
  rows.push({ name: "UTC named: stamp 02:00Z and entry the same day, read next day", tz: "UTC", run: c, now: c, window: 14, items: [{ kind: "date", offset: 1 }, { kind: "tsEarly", offset: 1 }] });

  /** What the spec says a row shows. */
  function expected(r: Row) {
    const vals = r.items.map((it) => ({ it, v: valueOf(it, r) }));
    const eff = (k: Kind) => Math.min(r.window, isLog(k) ? STORED.log : STORED.jira);
    const valid = (k: Kind) => !k.startsWith("bad");
    // now === run in every row, so an age is the offset, clamped.
    const inWin = vals.filter(({ it }) => valid(it.kind) && it.offset <= eff(it.kind));
    const logs = inWin.filter(({ it }) => isLog(it.kind));
    const issues = inWin.filter(({ it }) => !isLog(it.kind));
    const ages = inWin.map(({ it }) => Math.max(0, it.offset));
    const minAge = ages.length ? Math.min(...ages) : null;
    const newest = inWin.find(({ it }) => Math.max(0, it.offset) === minAge);
    const nOf = (it: Item) => dayN(r.run, r.tz) - it.offset;
    return {
      chip: minAge === null ? null : `${minAge}d`,
      chipTitle: newest ? label(nOf(newest.it)) : null,
      pencil: logs.length ? logs.length : null,
      pencilTitle: logs.length ? `Content changes in the last ${eff("date")} days` : null,
      cardIssues: issues.length,
      paneLogLines: logs.length,
      paneIssueLines: issues.length,
      issueAges: issues.map(({ it }) => `${Math.max(0, it.offset)}d`),
      emptyText: logs.length ? null : `No content changes in the last ${eff("date")} days.`,
      dates: vals.map(({ it, v }) => {
        if (!valid(it.kind)) return [v, v];
        const l = label(nOf(it));
        return [`${l.slice(8, 10)}.${l.slice(5, 7)}`, `${Number(l.slice(8, 10))} ${MON[Number(l.slice(5, 7)) - 1]}`];
      }),
    };
  }

  const CHILD = `
    const m = await import(process.env.AREAS_MODULE);
    const rows = JSON.parse(process.env.AREAS_ROWS);
    console.log(JSON.stringify(rows.map((r) => {
      const map = { version: 1, kind: "areas", runAtMs: r.run, windows: { logDays: ${STORED.log}, jiraDays: ${STORED.jira} },
        workWiki: { name: "code-wiki", runAtMs: r.run }, snapshotAt: null, wholeWiki: [], pageJira: {}, warnings: [],
        areas: [{ id: "a", name: "A", pages: [], efforts: [], epics: [], people: [],
          issues: r.issues.map((u, k) => ({ key: "DEMO-" + (k + 1), summary: "s", status: "Open", updated: u })),
          log: r.logs.map((d) => ({ date: d, kind: "update", title: "t", pages: [] })) }] };
      const ctx = { lang: "en", wiki: "fag", prefs: { days: r.window, withoutMe: false }, now: r.now,
        areaHref: (id) => id, effortHref: () => null, page: () => null, keyPage: () => null };
      const body = { map, withoutMe: null };
      return { offset: new Date(r.run).getTimezoneOffset(), rail: m.areasRailHtml({ kind: "map", body }, ctx, null),
        pane: m.areaPaneHtml(body, ctx, "a", "/"), dates: r.values.map((v) => [m.areaDate(v, "no", r.now), m.areaDate(v, "en", r.now)]) };
    })));
  `;
  const results = new Map<string, Map<string, { offset: number; rail: string; pane: string; dates: string[][] }>>();
  function observe(r: Row) {
    if (!results.has(r.tz)) {
      const mine = rows.filter((x) => x.tz === r.tz);
      const payload = mine.map((x) => {
        const vals = x.items.map((it) => ({ it, v: valueOf(it, x) }));
        return { run: x.run, now: x.now, window: x.window, logs: vals.filter(({ it }) => isLog(it.kind)).map(({ v }) => v), issues: vals.filter(({ it }) => !isLog(it.kind)).map(({ v }) => v), values: vals.map(({ v }) => v) };
      });
      const out = Bun.spawnSync([process.execPath, "-e", CHILD], {
        cwd: import.meta.dir,
        env: { ...process.env, TZ: r.tz, AREAS_MODULE: `${import.meta.dir}/wiki-areas.ts`, AREAS_ROWS: JSON.stringify(payload) },
      });
      expect(out.stderr.toString()).toBe("");
      const got = JSON.parse(out.stdout.toString()) as { offset: number; rail: string; pane: string; dates: string[][] }[];
      results.set(r.tz, new Map(mine.map((x, k) => [x.name, got[k]!])));
    }
    const g = results.get(r.tz)!.get(r.name)!;
    // The zone really moved the child's clock, or the row proves nothing.
    const p = parts(r.run, r.tz);
    expect(g.offset).toBe((r.run - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)) / 60_000);
    const card = g.rail.match(/data-area-link="a"[\s\S]*?<\/a>/)![0];
    const chip = card.match(/class="wiki-area-age" title="([^"]*)">([^<]*)</);
    const pencil = card.match(/(?:title="([^"]*)">)?✎ (\d+) content change/);
    const col = (k: string) => g.pane.match(new RegExp(`<section class="wiki-area-col" data-area-col="${k}">[\\s\\S]*?</section>`))![0];
    return {
      chip: chip?.[2] ?? null,
      chipTitle: chip?.[1] ?? null,
      pencil: pencil ? Number(pencil[2]) : null,
      pencilTitle: pencil?.[1] ?? null,
      cardIssues: Number(card.match(/(\d+) Jira issues?/)![1]),
      paneLogLines: col("wiki").match(/<div class="wiki-area-line">/g)?.length ?? 0,
      paneIssueLines: col("jira").match(/data-area-issue=/g)?.length ?? 0,
      issueAges: [...col("jira").matchAll(/class="wiki-area-via">(?:[^<]*· )?(\d+d)</g)].map((x) => x[1]!),
      emptyText: col("wiki").match(/No content changes in the last \d+ days\./)?.[0] ?? null,
      dates: g.dates,
    };
  }

  test("the table has every dimension", () => {
    expect(rows.length).toBe(442);
  });

  test.each(rows.map((r) => [r.name, r] as const))("%s", (_name, r) => {
    expect(observe(r)).toEqual(expected(r));
  }, 30_000);

  test("ten changes list without «+0 more»; a month-boundary stamp titles the local day", () => {
    const map = fixture();
    map.areas[0]!.issues = [];
    map.areas[0]!.epics = [];
    map.areas[0]!.log = Array.from({ length: 10 }, (_, k) => ({ date: ago(k).slice(0, 10), kind: "update", title: `t${k}`, pages: [] }));
    const pane = areaPaneHtml(body(map), ctx(), "billing", "/wiki?wiki=fag");
    expect(pane.match(/<div class="wiki-area-line">/g)!.length).toBe(10);
    expect(pane).not.toContain("more");
    const PROBE = `
      const m = await import(process.env.AREAS_MODULE);
      const now = Date.parse("2026-03-01T12:00:00Z");
      console.log(JSON.stringify([m.areaDate("2026-03-01T02:00:00Z", "no", now), m.areaDate("2026-03-01T02:00:00Z", "en", now), m.ageDays("2026-03-01T02:00:00Z", now)]));
    `;
    const out = Bun.spawnSync([process.execPath, "-e", PROBE], { cwd: import.meta.dir, env: { ...process.env, TZ: "America/New_York", AREAS_MODULE: `${import.meta.dir}/wiki-areas.ts` } });
    expect(out.stderr.toString()).toBe("");
    expect(JSON.parse(out.stdout.toString())).toEqual(["28.02", "28 Feb", 1]);
  }, 30_000);
});
