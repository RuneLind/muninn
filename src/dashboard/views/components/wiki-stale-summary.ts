/**
 * The Stale check's counts outside the STALE tab (plan muninn-wiki-drift-check,
 * PR 2b): the rail badge, the article head's pill, the wiki home's line
 * beside the Index card and its Stale tab. Pure and DOM-free;
 * `wiki-stale-controller.ts` fetches and paints, and the shell's start view
 * (`wiki-browser.ts`) renders the home line and the Stale tab from it too.
 *
 * One source each, so every surface shows the tab's two numbers (D26):
 * confirmed stale status lines on the page, and its linking pages to check.
 * The rail and the home read the wiki-wide summary (`GET /api/wiki/stale`
 * with no page, D31); the pill reads the open page's report, the one the
 * STALE tab renders, and that report's counts overwrite the page's summary
 * row, so the rail never disagrees with the tab on the open page.
 */
import { escHtml as esc } from "./escape.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import {
  staleCounts,
  staleCountsShown,
  staleCountsText,
  staleCountsToken,
  staleDayMonth,
  staleLinesUnknown,
  staleOpenToken,
  staleTone,
  staleWarns,
  toCheckUnknown,
  type StalePageCounts,
  type StaleReportView,
} from "./wiki-stale-tab.ts";

export interface StaleSummaryRow {
  relPath: string;
  title: string;
  staleLines: number;
  toCheck: number;
  /** Slice R (D35): To-check pages with no verdict or `unsure`. */
  unchecked?: number;
  /** Slice R (D35): To-check pages with a `stale` verdict. */
  outOfDate?: number;
  /** To-check pages that agree; only the floor on `unchecked` reads it. */
  settled?: number;
  /** The passage verdicts could not be read: `unchecked`/`outOfDate` are unknown. */
  passages?: "unavailable";
  lastChangeMs?: number;
  /** The free hit count: the status-line hits, confirmed or not. */
  hits?: number;
  changed?: boolean;
  /** PR 3 (D31): fixes for this page waiting in the Gardener. */
  inReview?: number;
  /** The `fixed` rows could not be read: `toCheck` is an upper bound. */
  fixed?: "unavailable";
}

export interface StaleSummaryView {
  pages?: StaleSummaryRow[];
  totals?: { staleLines: number; toCheck: number; unchecked?: number; outOfDate?: number; hits?: number; changedPages?: number; inReview?: number };
  passages?: "unavailable";
  verdicts?: "unavailable";
  inReview?: "unavailable";
  error?: string;
}

/** The summary's counts by relPath; rows with nothing stale are kept, at 0 · 0. */
export function staleCountMap(s: StaleSummaryView | null | undefined): Map<string, StalePageCounts> {
  const out = new Map<string, StalePageCounts>();
  if (!s || s.error || !Array.isArray(s.pages)) return out;
  for (const { r, c } of countedRows(s)) out.set(r.relPath, c);
  return out;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** «N fixes in review» (PR 3, D31). */
export const inReviewText = (n: number) => `${plural(n, "fix", "fixes")} in review`;

/** The rail row's badge (slice R): the open work — stale status lines,
 *  linking pages out of date and unchecked — as one number, «⚠ K» when it
 *  warns ({@link staleWarns}) and «K» for unchecked pages alone, the words on
 *  hover; then «⧗ K» while K fixes wait in the Gardener (PR 3). "" when
 *  nothing is open: settled pages give no badge. */
export function staleRailBadgeHtml(c: StalePageCounts | undefined): string {
  const review = Number(c?.inReview) || 0;
  const stale = !!c && staleCountsShown(c);
  if (!c || (!stale && !review)) return "";
  const unknown = c.verdicts === "unavailable";
  const warn = stale && staleTone(c) === "warn";
  const words = [stale ? staleCountsText(c).replace(/^⚠ /, "") : "", review ? `${inReviewText(review)} in the Gardener` : ""].filter(Boolean).join(" · ");
  return (
    `<span lang="en" class="wiki-stale-rail${stale ? (warn ? "" : " unchecked-only") : " review-only"}${unknown ? " unavailable" : ""}" data-stale-rail="${staleCountsToken(c)}" data-stale-open="${staleOpenToken(c)}"${unknown ? ` data-stale-verdicts="unavailable"` : ""}${review ? ` data-stale-review="${review}"` : ""} title="${esc(words)}">` +
    (stale ? `${warn ? "⚠ " : ""}${staleOpenToken(c)}` : "") +
    (review ? `${stale ? " " : ""}<span class="wiki-stale-rail-review">⧗ ${review}</span>` : "") +
    `</span>`
  );
}

/** The pill's own words (D8 in mimir `plans/muninn-wiki-effort-line-and-page-chain`):
 *  its action, the zero form with the linking-pages count it moves into the
 *  `title`, and the settled form (slice R, D36) with what it compared. */
const PILL_WORDS: Record<
  QuestionLanguage,
  { open: string; zero: string; toCheck: (n: number) => string; inReview: (n: number) => string; agree: (n: number, day: string) => string; agreeTitle: (day: string) => string }
> = {
  no: {
    open: "Åpne STALE-fanen",
    zero: "0 utdaterte statuslinjer",
    toCheck: (n) => `${n} lenkende ${n === 1 ? "side" : "sider"} å sjekke`,
    inReview: (n) => `${n} ${n === 1 ? "rettelse" : "rettelser"} til gjennomgang`,
    agree: (n, day) => `${n} lenkende ${n === 1 ? "side" : "sider"} stemmer med endringen${day ? ` ${day}` : ""}`,
    agreeTitle: (day) => `Sjekket mot denne endringen${day ? ` ${day}` : ""} og ingenting annet: det sier ikke noe om resten av siden`,
  },
  en: {
    open: "Open the STALE tab",
    zero: "0 stale status lines",
    toCheck: (n) => `${n} linking page${n === 1 ? "" : "s"} to check`,
    inReview: inReviewText,
    agree: (n, day) => `${n} linking ${n === 1 ? "page agrees" : "pages agree"} with the change${day ? ` on ${day}` : ""}`,
    agreeTitle: (day) => `Checked against this page's change${day ? ` on ${day}` : ""} only: it says nothing about the rest of the page`,
  },
};

/**
 * The article head's pill, from the open page's report: "" until it loads or
 * when it failed, so the pill never shows another page's numbers. It leads
 * with the open number in words (slice R, D36): «⚠ N linking pages out of
 * date · M unchecked», «M linking pages to check against the change on
 * DD.MM», «K of M linking pages checked against the change on DD.MM», with
 * the page's own stale status lines first. Two quiet forms, no ✓ and no ⚠
 * (F15: a ✓ pill was read as proof of the whole page), in the wiki's language:
 * the zero form «0 stale status lines» (nothing changed, nothing stale; the
 * linking-pages count moves into its `title`), and the settled form «M
 * linking pages agree with the change on DD.MM», whose `title` says it was
 * checked against that change only. Every other form is English (F5 on #964).
 */
export function stalePillHtml(r: StaleReportView | null | undefined, lang: QuestionLanguage = "en"): string {
  if (!r || r.error) return "";
  // The rail row's own counts, so the two never disagree (F11).
  const c = staleCounts(r);
  const unknown = c.verdicts === "unavailable";
  const none = !staleCountsShown(c);
  const review = Number(c.inReview) || 0;
  const settled = none && (c.settled ?? 0) > 0;
  // `none` already implies known verdicts; the check stays so the rule reads as D8 states it.
  const zero = none && !unknown && !settled;
  const w = ((zero || settled) && PILL_WORDS[lang]) || PILL_WORDS.en;
  // One tone with the tab badge and the rail: unchecked pages alone are work, not a warning.
  const open = staleTone(c) === "open";
  const day = c.changedAtMs !== undefined ? staleDayMonth(c.changedAtMs) : "";
  const title = zero ? `${w.zero} · ${w.toCheck(c.toCheck)} · ${w.open}` : settled ? `${w.agreeTitle(day)} · ${w.open}` : w.open;
  const text = zero ? w.zero : settled ? w.agree(c.settled ?? 0, day) : staleCountsText(c);
  return (
    `<button type="button" class="wiki-stale-pill${none ? " none" : ""}${settled ? " settled" : ""}${open ? " unchecked-only" : ""}" data-stale-pill="${staleCountsToken(c)}" data-stale-open="${staleOpenToken(c)}"${unknown ? ` data-stale-verdicts="unavailable"` : ""} title="${esc(title)}">` +
    esc(text) +
    (review ? ` <span class="wiki-stale-pill-review" data-stale-pill-review="${review}">⧗ ${esc(w.inReview(review))}</span>` : "") +
    `</button>`
  );
}

/** Every row with its counts read as numbers once, in the summary's order. A
 *  row from a server without `unchecked` counts its whole To check as
 *  unchecked, and a To check its counts do not cover counts as unchecked, the
 *  floor `staleCounts` applies: fail toward showing. */
const countedRows = (s: StaleSummaryView) =>
  (s.pages ?? []).map((r) => {
    const outOfDate = Number(r.outOfDate) || 0;
    const inReview = Number(r.inReview) || 0;
    const unknown = staleLinesUnknown(s.verdicts, r.hits);
    const toCheck = Number(r.toCheck) || 0;
    const fixed = toCheckUnknown(r.fixed, toCheck);
    const passages = r.passages === "unavailable" && toCheck > 0;
    const c: StalePageCounts = {
      staleLines: Number(r.staleLines) || 0,
      toCheck,
      unchecked: typeof r.unchecked === "number" ? Math.max(r.unchecked, toCheck - (Number(r.settled) || 0) - outOfDate) : toCheck,
      outOfDate,
      ...(r.changed && typeof r.lastChangeMs === "number" ? { changedAtMs: r.lastChangeMs } : {}),
      ...(inReview ? { inReview } : {}),
      ...(unknown ? { verdicts: "unavailable" as const } : {}),
      ...(fixed ? { fixed: "unavailable" as const } : {}),
      ...(passages ? { passages: "unavailable" as const } : {}),
    };
    return { r, c };
  });

const isStale = staleCountsShown;

/** The wiki's totals, summed from the rows the route sends (confirmed stale
 *  lines, D26; open work, D35), unknown when the wiki's hits or any row's
 *  are (`staleLinesUnknown`, F11). No date: they span many changes. */
const totalsOf = (s: StaleSummaryView): StalePageCounts => {
  const rows = countedRows(s);
  const unknown = staleLinesUnknown(s.verdicts, s.totals?.hits) || rows.some((x) => x.c.verdicts === "unavailable");
  const fixed = rows.some((x) => x.c.fixed === "unavailable");
  const passages = rows.some((x) => x.c.passages === "unavailable");
  const sum = (k: "unchecked" | "outOfDate") => rows.reduce((n, x) => n + x.c[k], 0);
  return {
    staleLines: Number(s.totals?.staleLines) || 0,
    toCheck: Number(s.totals?.toCheck) || 0,
    unchecked: sum("unchecked"),
    outOfDate: sum("outOfDate"),
    ...(unknown ? { verdicts: "unavailable" as const } : {}),
    ...(fixed ? { fixed: "unavailable" as const } : {}),
    ...(passages ? { passages: "unavailable" as const } : {}),
  };
};

/** The wiki home line: the wiki's totals and a way into the Stale tab. */
export function staleHomeLineHtml(s: StaleSummaryView | null | undefined): string {
  if (!s) return `<span class="wiki-stale-home-k">Stale check</span> <span class="wiki-stale-home-v">Loading…</span>`;
  if (s.error) return `<span class="wiki-stale-home-k">Stale check</span> <span class="wiki-stale-home-v">unavailable</span>`;
  const t = totalsOf(s);
  const pages = countedRows(s).filter((x) => isStale(x.c)).length;
  return (
    `<span class="wiki-stale-home-k">Stale check</span> ` +
    `<span class="wiki-stale-home-v" data-stale-home-totals="${staleCountsToken(t)}">${esc(staleCountsText(t))}${pages ? ` on ${plural(pages, "page")}` : ""}</span>` +
    (s.verdicts === "unavailable" ? ` <span class="wiki-stale-home-note">verdicts unavailable</span>` : "") +
    (pages ? ` <button type="button" class="wiki-stale-home-open" data-stale-home-open>Show</button>` : "")
  );
}

/** The wiki home's Stale tab: each page with something stale, its two numbers. */
export function staleHomeBodyHtml(s: StaleSummaryView | null | undefined): string {
  if (!s) return `<div class="wiki-conn-empty">Loading…</div>`;
  if (s.error) return `<div class="wiki-conn-empty">Stale check unavailable: ${esc(s.error)}</div>`;
  const rows = countedRows(s);
  let html = `<div class="wiki-stale-home-head">${esc(staleCountsText(totalsOf(s)))}</div>`;
  if (s.verdicts === "unavailable") html += `<div class="wiki-stale-note">Verdicts are unavailable right now, so no status line shows as confirmed.</div>`;
  for (const { r, c } of rows) {
    if (!isStale(c)) continue;
    html +=
      `<div class="wiki-stale-home-row" data-relpath="${esc(r.relPath)}" data-stale-home-row="${staleCountsToken(c)}">` +
      `<span class="wiki-stale-home-title">${esc(r.title || r.relPath)}</span>` +
      `<span class="wiki-stale-home-counts">${esc(staleCountsText(c))}</span>` +
      `<span class="wiki-stale-home-path">${esc(r.relPath)}</span>` +
      `</div>`;
  }
  // An unchanged page with unconfirmed hits is a row too (`changed: false`).
  const quiet = rows.filter((x) => x.r.changed && !isStale(x.c)).length;
  if (quiet > 0) html += `<div class="wiki-stale-note">+ ${plural(quiet, "changed page")} with nothing open.</div>`;
  return html;
}

/** CSS for the badge, the pill and the home line and tab, injected by `wiki-page.ts`. */
export function wikiStaleSummaryStyles(): string {
  return `
    .wiki-stale-rail { font-size: 10px; line-height: 1.5; padding: 0 5px; border-radius: 8px; white-space: nowrap; background: color-mix(in srgb, var(--status-warning) 22%, transparent); color: var(--text-primary); }
    .wiki-stale-rail.review-only { background: color-mix(in srgb, var(--status-info) 18%, transparent); }
    .wiki-stale-rail.unchecked-only { background: color-mix(in srgb, var(--text-dim) 18%, transparent); }
    .wiki-stale-rail.unavailable { background: color-mix(in srgb, var(--text-dim) 22%, transparent); }
    .wiki-stale-rail-review, .wiki-stale-pill-review { white-space: nowrap; }
    .wiki-stale-pill-slot:empty { display: none; }
    .wiki-stale-pill { font: inherit; font-size: 11.5px; padding: 1px 8px; border-radius: 10px; cursor: pointer; border: 1px solid color-mix(in srgb, var(--status-warning) 55%, transparent); background: color-mix(in srgb, var(--status-warning) 14%, transparent); color: var(--text-primary); }
    .wiki-stale-pill.unchecked-only { border-color: var(--border-secondary); background: color-mix(in srgb, var(--text-dim) 12%, transparent); }
    .wiki-stale-pill.none { border-color: var(--border-primary); background: transparent; color: var(--text-dim); }
    .wiki-stale-pill.settled { border-color: color-mix(in srgb, var(--status-success) 40%, transparent); }
    .wiki-stale-pill:hover { border-color: var(--accent); }
    .wiki-status-date { display: inline-block; font-size: 11.5px; padding: 1px 8px; border-radius: 10px; border: 1px solid var(--border-primary); color: var(--text-dim); }
    .wiki-status-date.late { border-color: color-mix(in srgb, var(--status-warning) 55%, transparent); background: color-mix(in srgb, var(--status-warning) 14%, transparent); color: var(--text-primary); }
    .wiki-stale-home { font-size: 12.5px; color: var(--text-secondary); padding: 8px 12px; margin: 0 0 12px; border-radius: 8px; border: 1px solid var(--border-primary); background: var(--bg-panel); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .wiki-stale-home-k { font-weight: 600; color: var(--text-muted); }
    .wiki-stale-home-note { font-size: 11px; color: var(--text-faint); }
    .wiki-stale-home-open { font: inherit; font-size: 11.5px; padding: 1px 8px; border-radius: 5px; border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--accent-light); cursor: pointer; }
    .wiki-stale-home-head { font-size: 13px; font-weight: 600; color: var(--text-secondary); padding: 4px 4px 10px; }
    .wiki-stale-home-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; padding: 8px 10px; margin: 4px 0; border-radius: 6px; border: 1px solid var(--border-primary); background: var(--bg-surface); cursor: pointer; }
    .wiki-stale-home-row:hover { border-color: var(--accent); }
    .wiki-stale-home-title { color: var(--text-primary); font-size: 13px; overflow-wrap: anywhere; }
    .wiki-stale-home-counts { font-size: 12px; color: var(--text-secondary); white-space: nowrap; }
    .wiki-stale-home-path { grid-column: 1 / -1; font-size: 11px; color: var(--text-faint); overflow-wrap: anywhere; }
  `;
}
