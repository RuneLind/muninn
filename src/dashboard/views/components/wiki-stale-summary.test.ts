/**
 * The wiki home's Stale tab reaches the DOM by `innerHTML`, so a page's title
 * and path (author-controlled) must arrive escaped. Restored after #948, which
 * deleted this file and with it the only escaping test (architecture review
 * 2026-12-07, F2).
 */
import { expect, test } from "bun:test";
import { staleHomeBodyHtml, stalePillHtml } from "./wiki-stale-summary.ts";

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
      text: "⚠ stale status lines unknown (verdicts unavailable) · 0 linking pages to check",
      title: "Open the STALE tab",
      none: false,
    });
  }
});

test("the pill with something stale keeps today's form, text and title, in both languages", () => {
  const stale = { hits: [hit("stale")], buckets: { counts: { toCheck: 2 }, linking: [] } };
  expect(pillOf(stalePillHtml(stale, "no"))).toEqual({ text: "⚠ 1 stale status line · 2 linking pages to check", title: "Open the STALE tab", none: false });
  expect(pillOf(stalePillHtml(stale, "en"))).toEqual({ text: "⚠ 1 stale status line · 2 linking pages to check", title: "Open the STALE tab", none: false });
  // A page to check and no stale line is not the zero form either.
  const toCheck = { hits: [], buckets: { counts: { toCheck: 1 }, linking: [] } };
  expect(pillOf(stalePillHtml(toCheck, "no")).text).toBe("⚠ 0 stale status lines · 1 linking page to check");
});

test("the zero form with fixes waiting in the Gardener speaks the wiki's language throughout (F5)", () => {
  const zero = { hits: [hit("ok")], inReview: { fixes: 2 }, buckets: { counts: { toCheck: 0 }, linking: [] } } as never;
  expect(pillOf(stalePillHtml(zero, "no")).text).toBe("0 utdaterte statuslinjer ⧗ 2 rettelser til gjennomgang");
  expect(pillOf(stalePillHtml(zero, "en")).text).toBe("0 stale status lines ⧗ 2 fixes in review");
  const one = { hits: [hit("ok")], inReview: { fixes: 1 }, buckets: { counts: { toCheck: 0 }, linking: [] } } as never;
  expect(pillOf(stalePillHtml(one, "no")).text).toBe("0 utdaterte statuslinjer ⧗ 1 rettelse til gjennomgang");
  // A non-zero pill keeps today's English suffix on a `no` wiki, like its text.
  const stale = { hits: [hit("stale")], inReview: { fixes: 2 }, buckets: { counts: { toCheck: 0 }, linking: [] } } as never;
  expect(pillOf(stalePillHtml(stale, "no")).text).toBe("⚠ 1 stale status line · 0 linking pages to check ⧗ 2 fixes in review");
});
