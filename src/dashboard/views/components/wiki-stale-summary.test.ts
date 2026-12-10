/**
 * The wiki home's Stale tab reaches the DOM by `innerHTML`, so a page's title
 * and path (author-controlled) must arrive escaped. Restored after #948, which
 * deleted this file and with it the only escaping test (architecture review
 * 2026-12-07, F2).
 */
import { describe, expect, test } from "bun:test";
import { staleCountMap, staleHomeBodyHtml, staleHomeLineHtml, stalePillHtml, staleRailBadgeHtml } from "./wiki-stale-summary.ts";
import { staleCounts, staleTabBadge } from "./wiki-stale-tab.ts";

const HOSTILE = `<img src=x onerror=alert(1)>"'`;

test("the home tab escapes a page's title, path and the error text", () => {
  const html = staleHomeBodyHtml({
    pages: [{ relPath: `plans/${HOSTILE}.md`, title: HOSTILE, staleLines: 1, toCheck: 0, changed: true }],
    totals: { staleLines: 1, toCheck: 0 },
  });
  // The row rendered at all (the test is not vacuous) …
  expect(html).toContain("wiki-stale-home-row");
  // … and no hostile tag or attribute break-out reached it.
  expect(html).not.toContain("<img");
  expect(html).not.toMatch(/data-relpath="[^"]*"'/);
  expect(staleHomeBodyHtml({ error: HOSTILE })).not.toContain("<img");
});

// D8 (mimir plans/muninn-wiki-effort-line-and-page-chain): the pill's zero
// form names one count and moves the other into its title, in the wiki's
// language; an unknown or non-zero count keeps the full words.
const toCheckRow = (relPath: string, verdict?: string, checkedBy?: string) => ({ relPath, title: relPath, bucket: "toCheck", passages: [], ...(verdict ? { verdict: { verdict, checkedBy } } : {}) }) as never;
const hit = (verdict: "stale" | "ok") => ({ line: 3, target: "a.md", text: "status", confirmation: { verdict } }) as never;
const pillOf = (html: string) => ({
  text: html.replace(/<[^>]+>/g, ""),
  title: html.match(/title="([^"]*)"/)?.[1],
  none: /class="wiki-stale-pill none"/.test(html),
});

test("the pill's zero form, both languages: one count in the text, both and the action in the title", () => {
  const zero = { hits: [hit("ok")], buckets: { counts: { toCheck: 0 }, linking: [] } };
  expect(pillOf(stalePillHtml(zero, "no"))).toEqual({
    text: "0 utdaterte statuslinjer",
    title: "0 utdaterte statuslinjer · 0 lenkende sider å sjekke · Åpne STALE-fanen",
    none: true,
  });
  expect(pillOf(stalePillHtml(zero, "en"))).toEqual({
    text: "0 stale status lines",
    title: "0 stale status lines · 0 linking pages to check · Open the STALE tab",
    none: true,
  });
  // No language given: English, as before D8.
  expect(pillOf(stalePillHtml(zero)).text).toBe("0 stale status lines");
});

test("the pill with verdicts unavailable keeps today's words, in both languages", () => {
  const unknown = { hits: [hit("ok")], verdicts: "unavailable" as const, buckets: { counts: { toCheck: 0 }, linking: [] } };
  // Text AND title as on base 47fa078c, so one pill speaks one language (F5).
  for (const lang of ["no", "en"] as const) {
    expect(pillOf(stalePillHtml(unknown, lang))).toEqual({
      text: "⚠ stale status lines unknown (verdicts unavailable)",
      title: "Open the STALE tab",
      none: false,
    });
  }
});

test("the pill with something stale leads with the open numbers, English text and title, in both languages", () => {
  // Linking rows carry the verdicts: two To-check pages with none.
  const rows = [toCheckRow("a.md"), toCheckRow("b.md")];
  const stale = { hits: [hit("stale")], buckets: { counts: { toCheck: 2 }, linking: rows } };
  expect(pillOf(stalePillHtml(stale, "no"))).toEqual({ text: "⚠ 1 stale status line · 2 linking pages to check", title: "Open the STALE tab", none: false });
  expect(pillOf(stalePillHtml(stale, "en"))).toEqual({ text: "⚠ 1 stale status line · 2 linking pages to check", title: "Open the STALE tab", none: false });
  // A page to check and no stale line is not the zero form, and «0 stale status lines» is not printed beside it.
  const toCheck = { hits: [], buckets: { counts: { toCheck: 1 }, linking: [toCheckRow("a.md")] } };
  expect(pillOf(stalePillHtml(toCheck, "no")).text).toBe("1 linking page to check");
});

test("the zero form with fixes waiting in the Gardener speaks the wiki's language throughout (F5)", () => {
  const zero = { hits: [hit("ok")], inReview: { fixes: 2 }, buckets: { counts: { toCheck: 0 }, linking: [] } } as never;
  expect(pillOf(stalePillHtml(zero, "no")).text).toBe("0 utdaterte statuslinjer ⧗ 2 rettelser til gjennomgang");
  expect(pillOf(stalePillHtml(zero, "en")).text).toBe("0 stale status lines ⧗ 2 fixes in review");
  const one = { hits: [hit("ok")], inReview: { fixes: 1 }, buckets: { counts: { toCheck: 0 }, linking: [] } } as never;
  expect(pillOf(stalePillHtml(one, "no")).text).toBe("0 utdaterte statuslinjer ⧗ 1 rettelse til gjennomgang");
  // A non-zero pill keeps today's English suffix on a `no` wiki, like its text.
  const stale = { hits: [hit("stale")], inReview: { fixes: 2 }, buckets: { counts: { toCheck: 0 }, linking: [] } } as never;
  expect(pillOf(stalePillHtml(stale, "no")).text).toBe("⚠ 1 stale status line ⧗ 2 fixes in review");
});

// Slice R (D36): the pill leads with the open number in words; the settled
// form is quiet and in the wiki's language; every badge counts open work.
describe("slice R: the pill's forms and the badges count open work", () => {
  const AT = Date.UTC(2026, 11, 7, 12); // 07.12 in Oslo
  const report = (verdicts: (string | undefined)[], extra: Record<string, unknown> = {}) =>
    ({
      hits: [],
      buckets: { changedAtMs: AT, counts: { toCheck: verdicts.length }, linking: verdicts.map((v, i) => toCheckRow(`n${i}.md`, v)) },
      ...extra,
    }) as never;

  test("each form, by the open counts", () => {
    expect(pillOf(stalePillHtml(report([undefined, undefined, undefined]))).text).toBe("3 linking pages to check against the change on 07.12");
    expect(pillOf(stalePillHtml(report(["true", undefined, undefined]))).text).toBe("1 of 3 linking pages checked against the change on 07.12");
    expect(pillOf(stalePillHtml(report(["stale", "unsure", "true"]))).text).toBe("⚠ 1 linking page out of date · 1 unchecked");
    expect(pillOf(stalePillHtml(report(["stale", "stale", "true"]))).text).toBe("⚠ 2 linking pages out of date");
    // Confirmed stale status lines keep their own part.
    expect(pillOf(stalePillHtml(report([undefined], { hits: [hit("stale")] }))).text).toBe("⚠ 1 stale status line · 1 linking page to check against the change on 07.12");
  });

  test("the settled form: quiet, no ✓ or ⚠, its title scoped to this change, in the wiki's language", () => {
    const all = report(["true", "not-status", "fixed"]);
    expect(pillOf(stalePillHtml(all, "en"))).toEqual({
      text: "3 linking pages agree with the change on 07.12",
      title: "Checked against this page&#39;s change on 07.12 only: it says nothing about the rest of the page · Open the STALE tab",
      none: false,
    });
    expect(stalePillHtml(all, "en")).toContain('class="wiki-stale-pill none settled"');
    expect(pillOf(stalePillHtml(all, "no")).text).toBe("3 lenkende sider stemmer med endringen 07.12");
    expect(pillOf(stalePillHtml(report(["true"]), "no")).text).toBe("1 lenkende side stemmer med endringen 07.12");
    expect(pillOf(stalePillHtml(report(["true"]), "en")).text).toBe("1 linking page agrees with the change on 07.12");
    for (const lang of ["en", "no"] as const) expect(pillOf(stalePillHtml(all, lang)).text).not.toMatch(/[✓⚠]/);
    // A stale status line beside settled pages is no settled form, and English.
    expect(pillOf(stalePillHtml(report(["true"], { hits: [hit("stale")] }), "no")).text).toBe("⚠ 1 stale status line · 1 linking page agrees with the change on 07.12");
  });

  test("verdicts unavailable: the open counts are unknown, never «agree»", () => {
    const down = report([undefined, undefined], { verdicts: "unavailable" });
    expect(pillOf(stalePillHtml(down)).text).toBe("⚠ linking pages to check unknown (at most 2, verdicts unavailable)");
    expect(staleTabBadge(down).text).toBe("?");
    const fixedDown = report(["true", "true"], { fixed: "unavailable" });
    expect(pillOf(stalePillHtml(fixedDown)).text).not.toContain("agree");
  });

  test("the tab badge counts stale lines + out of date + unchecked; nothing open ⇒ no badge", () => {
    expect(staleTabBadge(report([undefined, undefined, undefined])).text).toBe("3");
    expect(staleTabBadge(report(["true", undefined, undefined])).text).toBe("2");
    expect(staleTabBadge(report(["stale", undefined, "true"], { hits: [hit("stale")] })).text).toBe("3");
    expect(staleTabBadge(report(["true", "not-status", "fixed"]))).toMatchObject({ text: "", title: "Nothing open" });
    expect(staleTabBadge(report(["true", undefined])).title).toBe("1 of 2 linking pages checked against the change on 07.12");
  });

  test("the rail badge and the home: open work only, words on hover", () => {
    const summary = {
      pages: [
        { relPath: "a.md", title: "A", staleLines: 0, toCheck: 3, unchecked: 2, outOfDate: 0, settled: 1, changed: true, lastChangeMs: AT },
        { relPath: "b.md", title: "B", staleLines: 1, toCheck: 2, unchecked: 0, outOfDate: 1, settled: 1, changed: true, lastChangeMs: AT },
        { relPath: "c.md", title: "C", staleLines: 0, toCheck: 2, unchecked: 0, outOfDate: 0, settled: 2, changed: true, lastChangeMs: AT },
      ],
      totals: { staleLines: 1, toCheck: 7, unchecked: 2, outOfDate: 1 },
    };
    const m = staleCountMap(summary);
    const a = staleRailBadgeHtml(m.get("a.md"));
    expect(a.replace(/<[^>]+>/g, "")).toBe("2");
    expect(a).toContain('title="2 linking pages to check against the change on 07.12"');
    expect(staleRailBadgeHtml(m.get("b.md")).replace(/<[^>]+>/g, "")).toBe("⚠ 2");
    // All settled: no badge.
    expect(staleRailBadgeHtml(m.get("c.md"))).toBe("");
    // A row from a server without the open counts fails toward showing its bucket.
    expect(staleRailBadgeHtml(staleCountMap({ pages: [{ relPath: "d.md", title: "D", staleLines: 0, toCheck: 2 }] }).get("d.md")).replace(/<[^>]+>/g, "")).toBe("2");
    const body = staleHomeBodyHtml(summary);
    expect(body).toContain('data-relpath="a.md"');
    expect(body).toContain('data-relpath="b.md"');
    expect(body).not.toContain('data-relpath="c.md"');
    expect(body).toContain("+ 1 changed page with nothing open.");
    expect(staleHomeLineHtml(summary).replace(/<[^>]+>/g, "")).toContain("⚠ 1 stale status line · 1 linking page out of date · 2 unchecked on 2 pages");
  });

  test("a To check the row's counts do not cover counts as unchecked, as the page report's floor does (no false «agree»)", () => {
    // A row whose buckets could not be read: toCheck 2, nothing counted.
    const summary = { pages: [{ relPath: "e.md", title: "E", staleLines: 0, toCheck: 2, unchecked: 0, outOfDate: 0, settled: 0, changed: true, lastChangeMs: AT }] };
    expect(staleCountMap(summary).get("e.md")).toMatchObject({ toCheck: 2, unchecked: 2, outOfDate: 0 });
    expect(staleRailBadgeHtml(staleCountMap(summary).get("e.md")).replace(/<[^>]+>/g, "")).toBe("2");
    expect(staleHomeBodyHtml(summary)).toContain('data-relpath="e.md"');
    expect(staleHomeBodyHtml(summary)).not.toContain("with nothing open");
    // One out of date, one settled, one the counts miss: that one is unchecked.
    expect(staleCountMap({ pages: [{ relPath: "f.md", title: "F", staleLines: 0, toCheck: 3, unchecked: 0, outOfDate: 1, settled: 1 }] }).get("f.md")).toMatchObject({ unchecked: 1, outOfDate: 1 });
  });
});

// Fix round 1 batch 4: the pill, the tab badge and the rail badge share one
// tone per state — warning tint only when something is wrong, a neutral tint
// for unchecked pages alone, quiet when settled.
test("one tone on the pill, the tab badge and the rail badge, per state", () => {
  const AT = Date.UTC(2026, 11, 7, 12);
  const report = (verdicts: (string | undefined)[], extra: Record<string, unknown> = {}) =>
    ({ hits: [], buckets: { changedAtMs: AT, counts: { toCheck: verdicts.length }, linking: verdicts.map((v, i) => toCheckRow(`n${i}.md`, v)) }, ...extra }) as never;
  const pillClass = (html: string) => html.match(/class="(wiki-stale-pill[^"]*)"/)?.[1];
  const railClass = (r: never) => staleRailBadgeHtml(staleCounts(r)).match(/class="(wiki-stale-rail[^"]*)"/)?.[1];
  const states: [string, never, { pill: string; tab: ReturnType<typeof staleTabBadge>["tone"]; rail: string | undefined }][] = [
    ["unchecked only", report([undefined, undefined]), { pill: "wiki-stale-pill unchecked-only", tab: "open", rail: "wiki-stale-rail unchecked-only" }],
    ["one settled, the rest unchecked", report(["true", undefined]), { pill: "wiki-stale-pill unchecked-only", tab: "open", rail: "wiki-stale-rail unchecked-only" }],
    ["out of date", report(["stale", undefined]), { pill: "wiki-stale-pill", tab: "warn", rail: "wiki-stale-rail" }],
    ["a stale status line", report([undefined], { hits: [hit("stale")] }), { pill: "wiki-stale-pill", tab: "warn", rail: "wiki-stale-rail" }],
    ["all settled", report(["true", "not-status"]), { pill: "wiki-stale-pill none settled", tab: "quiet", rail: undefined }],
  ];
  for (const [name, r, want] of states) {
    expect({ name, pill: pillClass(stalePillHtml(r)), tab: staleTabBadge(r).tone, rail: railClass(r) }).toEqual({ name, ...want });
  }
});
