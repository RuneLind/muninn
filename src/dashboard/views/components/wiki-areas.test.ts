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
    expect(issueInWindow({ updated: ago(14.01) }, RUN, 14)).toBe(false);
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
    expect(title("no")).toBe("Skjul Jira-saker der Ada Admin er tildelt eller har meldt inn");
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
