/// <reference lib="dom" />
/**
 * «On this page» (D4 in mimir `plans/muninn-wiki-page-header-more`): «Mer»'s
 * row, in both lenses, with a chip only for a mark the article holds. The
 * counts are the All chips row's own, so the two never disagree:
 * `readCounts` for decisions, open questions, queries and cases, and
 * `waitingForYou` (the status line's «✋ N» rule) for ✋. Run checklists and
 * top-level folds are counted here. The status chip reads the status line
 * (state and D6's age). A chip's `title` is its legend line; a click reveals
 * its target as a `#d7` link does (the decisions chip where the All pill
 * jumps, `decisionPillTarget`, the others their first item). The row's last
 * control opens the `?` sheet.
 *
 * {@link mountPageMarks} paints the row once per article or explainer render,
 * and again when the lens changes the article's class, «Se som rolle» redraws
 * the status line's lane control, or a child of `#articleWrap` comes or goes;
 * a pane replaced without a bar render (a failed load) empties it. Its observer
 * is held on the bar and stopped by the bar's next render or `hideBreadcrumb`
 * (`releaseBar`). Nothing runs at import.
 *
 * D12 (mimir `plans/muninn-wiki-effort-line-and-page-chain`) adds two chips
 * that are not marks: «✓ no open questions» where the open chip would be, when
 * the page holds question items (`readCounts`' `questionItems`), none is open
 * and no `<Question>` card still waits for an answer; and «Jira K of N done»
 * over the Jira panel's counted rows, which arrive late with the provenance
 * answer, so the article controller hands them in through a port
 * ({@link adoptPageMarkIssues}).
 */

import { escHtml as esc } from "./escape.ts";
import { PAGE_MARK_KINDS, PAGE_MARK_WORDS, planStateWord, type PageMarkKind } from "../../../format/quiet-header.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import type { IdLabels } from "../../../format/reader-lens.ts";
import { countedLanes, countPillLabel, decisionPillTarget, LANE_MINE_CLASS, readCounts, STATUS_LANE_CLASS, waitingForYou } from "./wiki-report-blocks.ts";
import { revealElement } from "./wiki-hash-target.ts";
import { PEEK_CLASS } from "./wiki-ref-dom.ts";
import { openKeySheet } from "./wiki-key-sheet.ts";
import { holdOnBar, PAGE_MARKS_CLASS, SL_AGE_CLASS, SL_FLAGS_CLASS, SL_LANE_SLOT_CLASS, SL_STATE_CLASS, STATUS_LINE_CLASS } from "./wiki-quiet-header.ts";
import { relationsCount, type IssueRow } from "../../../wiki/trackers/types.ts";
import { JIRA_TRACKER_ID } from "../../../wiki/trackers/jira-id.ts";

export interface PageMark {
  kind: PageMarkKind;
  count: number;
  /** ✋ only: every step the count holds is the reader's ({@link youForViewer}). */
  forViewer?: boolean;
  /** Where a click goes, read at click time. */
  target: () => HTMLElement;
}

/** A fold not inside another `<details>`: the section bar's rule (`sectionTargets`). */
const topFolds = (article: Element): HTMLElement[] =>
  Array.from(article.querySelectorAll<HTMLElement>("details.fold")).filter((d) => !d.parentElement?.closest("details") && !inPeek(d));

/** Whether every step ✋'s count holds is the reader's (class check, PR 941
 *  round 3). The count is the viewer's own lanes when the first counted ✋ lane
 *  is theirs (`mine`), else every counted ✋ lane with steps; such a lane is the
 *  reader's when it is the viewer's or names nobody (no `who`; the renderer
 *  writes `data-who` whenever a lane has a role or a who). */
function youForViewer(article: HTMLElement, mine: boolean): boolean {
  return (
    mine ||
    countedLanes(article)
      .filter((l) => l.dataset.kind === "you" && (Number(l.dataset.count) || 0) > 0)
      .every((l) => l.classList.contains(LANE_MINE_CLASS) || !(l.dataset.role || l.dataset.who))
  );
}

/** Inside a ref-link peek card: a clone, never an item of the page. */
const inPeek = (el: Element): boolean => el.closest(`.${PEEK_CLASS}`) !== null;

/** The marks `article` holds, in chip order, each with a count above 0. */
export function readPageMarks(article: HTMLElement, now: Date = new Date()): PageMark[] {
  const counts = readCounts(article);
  const you = waitingForYou(article, now);
  const checklists = Array.from(article.querySelectorAll<HTMLElement>("section.run-checklist")).filter((c) => !inPeek(c));
  const folds = topFolds(article);
  const found: Record<PageMarkKind, { count: number; first: HTMLElement | null }> = {
    you: { count: you.count, first: you.first },
    decisions: counts.decisions,
    open: counts.open,
    queries: counts.queries,
    cases: counts.cases,
    checklists: { count: checklists.length, first: checklists[0] ?? null },
    folds: { count: folds.length, first: folds[0] ?? null },
  };
  const out: PageMark[] = [];
  for (const kind of PAGE_MARK_KINDS) {
    const { count, first } = found[kind];
    if (count === 0 || !first) continue;
    out.push({ kind, count, ...(kind === "you" ? { forViewer: youForViewer(article, you.mine !== null) } : {}), target: kind === "decisions" ? () => decisionPillTarget(first) : () => first });
  }
  return out;
}

/** The page holds question items, none is open, and no `<Question>` card
 *  waits for an answer (its rendered state: the answer client's, else the
 *  server's). A card whose id is not in the log thus never sits beside a ✓. */
export function noOpenQuestions(article: HTMLElement): boolean {
  const c = readCounts(article);
  if (c.questionItems.count === 0 || c.open.count > 0) return false;
  return !Array.from(article.querySelectorAll<HTMLElement>("section.question")).some(
    (q) => !inPeek(q) && (q.getAttribute("data-answer-state") ?? q.getAttribute("data-question-state")) === "open",
  );
}

/** The Jira panel's counted rows done of all, once the provenance answer
 *  carried their status category; null when there is none to count. */
export function jiraDone(rows: readonly IssueRow[] | null | undefined): { done: number; total: number } | null {
  const counted = (rows ?? []).filter((r) => r.tracker === JIRA_TRACKER_ID && relationsCount(r.relations));
  // The inline half has no category: a count from it would read as «0 done».
  if (counted.length === 0 || counted.some((r) => r.category === undefined)) return null;
  return { done: counted.filter((r) => r.category === "done").length, total: counted.length };
}

/** The Jira rows the provenance answer brought, for the page they belong to,
 *  in the current article render only: {@link mountPageMarks} drops them. */
let issues: { relPath: string; rows: readonly IssueRow[] | null } | null = null;
/** The row last mounted, its pane and its page. */
let mounted: { row: HTMLElement; wrap: HTMLElement; relPath: string | undefined } | null = null;

/** The article controller's port: the provenance answer's issue rows for
 *  `relPath` landed (or went); repaint the row when it shows that page. */
export function adoptPageMarkIssues(relPath: string, rows: readonly IssueRow[] | null): void {
  issues = { relPath, rows };
  if (mounted && mounted.relPath === relPath && mounted.row.isConnected) paint(mounted.row, mounted.wrap);
}

/** The status chip: the status line's state and D6's age; "" without a state. */
function statusChipHtml(wrap: ParentNode, lang: QuestionLanguage): string {
  const state = wrap.querySelector<HTMLElement>(`.${STATUS_LINE_CLASS} > .${SL_STATE_CLASS}`);
  const status = state?.dataset.planStatus;
  const word = planStateWord(status, lang);
  if (!state || !status || !word) return "";
  // Not while a late status-date line is lifted onto the line, which hides the line's age too (D6).
  const late = wrap.querySelector(`.${STATUS_LINE_CLASS} > .${SL_FLAGS_CLASS} [data-status-date="late"]`);
  const age = late ? undefined : state.querySelector<HTMLElement>(`.${SL_AGE_CLASS}`)?.textContent?.trim();
  const w = PAGE_MARK_WORDS[lang];
  return (
    `<span class="wiki-pm-chip wiki-pm-status" title="${esc(w.statusTitle)}">` +
    `<span class="wiki-sl-dot plan-${esc(status)}" aria-hidden="true"></span>${esc(word)}` +
    (age ? ` <span class="wiki-pm-n">${esc(age)}</span>` : "") +
    `</span>`
  );
}

/** The wiki's `idLabels` the row carries (`barMarksHtml`); none when unreadable. */
function idLabelsOf(row: HTMLElement): IdLabels | undefined {
  try {
    return row.dataset.idLabels ? (JSON.parse(row.dataset.idLabels) as IdLabels) : undefined;
  } catch {
    return undefined;
  }
}

/** The markup last written into a row's chips, held on the element. */
type PaintedChips = HTMLElement & { wikiPainted?: string };

/** Empty the row: the page it described is gone. */
function clear(row: HTMLElement): void {
  const chips = row.querySelector<PaintedChips>(".wiki-pm-chips");
  if (!chips) return;
  chips.replaceChildren();
  chips.wikiPainted = "";
  chips.onclick = null;
}

/** Paint the row's chips from `wrap` (`#articleWrap`). */
function paint(row: HTMLElement, wrap: HTMLElement): void {
  const chips = row.querySelector<PaintedChips>(".wiki-pm-chips");
  if (!chips) return;
  const lang: QuestionLanguage = row.dataset.lang === "no" ? "no" : "en";
  const w = PAGE_MARK_WORDS[lang];
  const article = wrap.querySelector<HTMLElement>(":scope > .wiki-article");
  const marks = article ? readPageMarks(article) : [];
  const labels = idLabelsOf(row);
  // ✋ reads as the status line's own control, which says «for you» only on the viewer's lane.
  const lane = wrap.querySelector(`.${STATUS_LINE_CLASS} .${STATUS_LANE_CLASS}`)?.textContent?.trim();
  const label = (m: PageMark): string => {
    if (m.kind === "you") return lane || `✋ ${m.count}`;
    if (m.kind === "checklists" || m.kind === "folds") {
      const n = w.nouns[m.kind];
      return `${n.glyph} ${m.count} ${m.count === 1 ? n.one : n.other}`;
    }
    return countPillLabel(m.kind, m.count, lang, labels);
  };
  const chip = (m: PageMark): string => {
    const title = m.kind === "you" && !m.forViewer ? w.youLane : w.titles[m.kind];
    return `<button type="button" class="wiki-pm-chip wiki-pm-${m.kind}" data-mark="${m.kind}" title="${esc(title)}">${esc(label(m))}</button>`;
  };
  // D12: the ✓ takes the open chip's place; the Jira chip follows the marks.
  const noOpen = article && noOpenQuestions(article) ? `<span class="wiki-pm-chip wiki-pm-no-open" title="${esc(w.noOpenTitle)}">${esc(w.noOpen)}</span>` : "";
  const relPath = mounted?.row === row ? mounted.relPath : undefined;
  const jira = relPath !== undefined && issues?.relPath === relPath ? jiraDone(issues.rows) : null;
  const html =
    statusChipHtml(wrap, lang) +
    marks.filter((m) => PAGE_MARK_KINDS.indexOf(m.kind) < PAGE_MARK_KINDS.indexOf("open")).map(chip).join("") +
    noOpen +
    marks.filter((m) => PAGE_MARK_KINDS.indexOf(m.kind) >= PAGE_MARK_KINDS.indexOf("open")).map(chip).join("") +
    (jira ? `<span class="wiki-pm-chip wiki-pm-jira" data-jira-done="${jira.done}/${jira.total}" title="${esc(w.jiraTitle)}">${esc(w.jira(jira.done, jira.total))}</span>` : "");
  // Written only on a change, compared with what was written: `innerHTML`
  // serialises `&#39;` back as `'`, so an English title never matched it.
  if (chips.wikiPainted !== html) {
    chips.innerHTML = html;
    chips.wikiPainted = html;
  }
  const targets = new Map(marks.map((m) => [m.kind, m.target]));
  chips.onclick = (e) => {
    const chip = (e.target as Element).closest<HTMLElement>("[data-mark]");
    const target = chip && targets.get(chip.dataset.mark as PageMarkKind);
    if (article?.isConnected && target) revealElement(article, target());
  };
}

/** Bind «On this page» in `bar` to the article just rendered into `wrap`;
 *  `relPath` is the page's, which the Jira chip's rows are matched by. */
export function mountPageMarks(bar: HTMLElement | null, wrap: HTMLElement, relPath?: string): void {
  const row = bar?.querySelector<HTMLElement>(`.${PAGE_MARKS_CLASS}`);
  if (!bar || !row) return;
  mounted = { row, wrap, relPath };
  // A new render: rows held from the last one (another wiki's page of the same
  // relPath, or this page before its keys went) are not this page's.
  issues = null;
  const help = row.querySelector<HTMLButtonElement>(".wiki-pm-help");
  if (help) help.onclick = () => openKeySheet(bar);
  paint(row, wrap);
  const article = wrap.querySelector(":scope > .wiki-article");
  const head = wrap.querySelector(":scope > .wiki-article-head");
  const lane = wrap.querySelector(`.${STATUS_LINE_CLASS} > .${SL_LANE_SLOT_CLASS}`);
  const flags = wrap.querySelector(`.${STATUS_LINE_CLASS} > .${SL_FLAGS_CLASS}`);
  if (typeof MutationObserver === "undefined" || (!article && !head)) return;
  const watch = new MutationObserver(() => {
    // The pane replaced without a bar render (a failed load): this page is gone.
    if (!wrap.contains(article ?? head)) {
      clear(row);
      watch.disconnect();
    } else if (row.isConnected) paint(row, wrap);
  });
  watch.observe(wrap, { childList: true });
  if (article) watch.observe(article, { attributes: true, attributeFilter: ["class"] });
  // A card the answer client renders as answered lets the ✓ show (D12).
  article?.querySelectorAll("section.question").forEach((q) => watch.observe(q, { attributes: true, attributeFilter: ["data-answer-state"] }));
  if (lane) watch.observe(lane, { childList: true });
  // A late status-date line lifted here hides the status chip's age; it moves out when it goes quiet.
  if (flags) watch.observe(flags, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-status-date"] });
  holdOnBar(bar, "marks", () => watch.disconnect());
}

/** The row's CSS: the bar's «Mer» row (`.wiki-bc-pop`) holds it. */
export function pageMarksCss(): string {
  return `
    .${PAGE_MARKS_CLASS} { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; color: var(--text-secondary); }
    .wiki-pm-head { font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--text-muted); margin-right: 2px; }
    .wiki-pm-chips { display: contents; }
    .wiki-pm-chip {
      display: inline-flex; align-items: center; gap: 5px; padding: 2px 10px; border-radius: 999px;
      border: 1px solid var(--border-secondary); background: transparent; color: var(--text-primary);
      font: inherit; font-size: 12px; line-height: 1.5; white-space: nowrap;
    }
    button.wiki-pm-chip { cursor: pointer; }
    /* Nothing on this page: no head over an empty row, the ? link alone. */
    .${PAGE_MARKS_CLASS}:not(:has(.wiki-pm-chip)) > .wiki-pm-head { display: none; }
    button.wiki-pm-chip:hover, button.wiki-pm-chip:focus-visible { background: var(--tint-neutral); border-color: var(--accent); }
    .wiki-pm-n { color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .wiki-pm-help {
      margin-left: auto; padding: 2px 6px; border: 0; border-radius: 6px; background: transparent; cursor: pointer;
      color: var(--text-muted); font: inherit; font-size: 12px; white-space: nowrap;
    }
    .wiki-pm-help:hover, .wiki-pm-help:focus-visible { color: var(--text-primary); background: var(--tint-neutral); }
  `;
}
