/**
 * The reader's `<CaseBoard view="limit">`: a mark per case along an axis, a
 * line to drag, and the count on each side of it by status, before the board's
 * rows (which stay, as under the dots view). Server-only: `renderWikiHtml`
 * passes it to `formatWebHtml` as `caseLimitView`.
 *
 * The server draws the picture with the line at `limit=`. The script
 * (`wiki-case-picture.ts`, and an exported page's own) moves the line, changes
 * the counts and hides or shows the cases in the list; every author's word is
 * already in the page, so the script carries only numbers. Without a script
 * the picture stands still and its slider and button do not show (`cbl-js`).
 */

import { CASE_STATUSES, caseKort, caseStatusLabel, type BoardCase, type CaseLabels, type CaseLimitViewRenderer } from "./case-board.ts";
import { CASE_GLYPH } from "./case-dots-view.ts";
import { caseLimitRank, caseLimitState, caseLimitTicks, caseLimitX, readCaseLimit, stackMarks } from "./case-limit.ts";
import { escapeHtml } from "./markdown-core.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";
import { visibleText } from "./report-top.ts";

/** Cases listed before the button that shows the rest. */
export const CASE_LIMIT_LISTED = 10;

const WORDS: Record<QuestionLanguage, { by: string; under: [string, string]; over: string; listed: string; more: (n: number) => string; fewer: string; none: (n: number) => string; slider: string; rows: string }> = {
  en: {
    by: "Cases by",
    under: ["", " or less"],
    over: "Over ",
    listed: "The cases over the line, highest first",
    more: (n) => `Show all ${n}`,
    fewer: `Show the first ${CASE_LIMIT_LISTED}`,
    none: (n) => (n === 1 ? "1 case has no number" : `${n} cases have no number`),
    slider: "Move the line",
    rows: "No picture, only the rows",
  },
  no: {
    by: "Saker etter",
    under: ["", " eller mindre"],
    over: "Over ",
    listed: "Sakene over streken, høyeste først",
    more: (n) => `Vis alle ${n}`,
    fewer: `Vis de ${CASE_LIMIT_LISTED} første`,
    none: (n) => (n === 1 ? "1 sak mangler tall" : `${n} saker mangler tall`),
    slider: "Flytt streken",
    rows: "Ikke noe bilde, bare radene",
  },
};

const WIDE = 520;
const NARROW = 240;

export const caseLimitViewHtml: CaseLimitViewRenderer = (board, labels, attrs, at) => {
  const L = WORDS[at.language];
  const read = readCaseLimit(board, attrs, at.language);
  if ("fault" in read) return { html: `<p class="cb-warning" ${READER_ONLY_ATTR}>${escapeHtml(`${L.rows}: ${read.fault[at.language]}`)}</p>`, drawn: false };
  const { config, limit, cases } = read;
  const e = escapeHtml;
  const unit = read.unit ? ` ${read.unit}` : "";
  const items = cases.map(({ c, v }) => ({ v, status: c.status }));
  const now = caseLimitState(config, items, limit);
  const withUnit = (v: number) => `${caseLimitState(config, [], v).value}${unit}`;

  const statuses = [...CASE_STATUSES, "unknown" as const].filter((s) => items.some((i) => i.status === s));
  // A status with no case on a side says 0: a part that came and went would move the picture under the pointer.
  const side = (id: "under" | "over", [before, after]: [string, string]) =>
    `<p class="cbl-side" data-cbl-side="${id}"><strong>${before}<span data-cbl-value>${now.value}</span>${e(unit)}${after}: <span data-cbl-total>${now[id].total}</span></strong>` +
    statuses
      .map((s) => {
        const n = now[id].by[s] ?? 0;
        return `<span class="cbl-part" data-cbl-by="${s}"><span class="cbl-key cb-dot-${s}" aria-hidden="true">${CASE_GLYPH[s]}</span><span data-cbl-n>${n}</span> ${e(caseStatusLabel(s, labels))}</span>`;
      })
      .join("") +
    `</p>`;

  const xs = cases.map(({ v }) => caseLimitX(config, v));
  const [wide, narrow] = [stackMarks(xs, WIDE), stackMarks(xs, NARROW)];
  const marks = cases
    .map(({ c, v }, i) => {
      const says = `${caseStatusLabel(c.status, labels)}, ${withUnit(v)}`;
      const kort = visibleText(caseKort(c));
      return (
        `<button type="button" class="cb-dot cb-dot-${c.status} cbl-mark" tabindex="${i === 0 ? "0" : "-1"}" aria-pressed="false" ` +
        `aria-label="${e(`${c.id}: ${says}`)}" title="${e(`${c.id}: ${says}`)}" data-cb-say="${e(`${c.id} — ${says}${kort ? `: ${kort}` : ""}`)}" ` +
        `style="--x:${xs[i]}%;--w:${wide.levels[i]};--n:${narrow.levels[i]};--z:${caseLimitRank(c)}"><span aria-hidden="true">${CASE_GLYPH[c.status]}</span></button>`
      );
    })
    .join("");
  const ticks = caseLimitTicks(config).map((v) => `<span style="--x:${caseLimitX(config, v)}%">${caseLimitState(config, [], v).value}</span>`).join("");
  const first = caseLimitX(config, config.lo + config.half);
  const last = caseLimitX(config, config.hi + config.half);
  const slider =
    `<input type="range" class="cbl-range" min="${config.lo}" max="${config.hi}" step="${config.step}" value="${limit}" autocomplete="off" ` +
    `aria-label="${e(`${L.slider}: ${read.axis}`)}" aria-valuetext="${e(`${now.value}${unit}. ${L.over.trim()}: ${now.over.total}`)}" style="--from:${first}%;--to:${last}%">`;

  // Highest first; the script shows and hides, so the server writes every case once.
  let listed = 0;
  const over = items.filter((i) => i.v > limit).length;
  const list = [...cases]
    .reverse()
    .map(({ c, v }) => {
      const shown = v > limit && listed++ < CASE_LIMIT_LISTED;
      const kort = visibleText(caseKort(c));
      return (
        `<li data-cbl-v="${v}" data-cbl-s="${c.status}"${shown ? "" : " hidden"}>${caseRef(c)} <span class="cbl-num">${e(withUnit(v))}</span> · ` +
        `<span aria-hidden="true">${CASE_GLYPH[c.status]} </span>${e(caseStatusLabel(c.status, labels))}${kort ? ` — ${e(kort)}` : ""}</li>`
      );
    })
    .join("");

  const html =
    `<div class="cbl" ${READER_ONLY_ATTR} role="group" aria-label="${e(`${L.by} ${read.axis}: ${at.file}${at.nth > 1 ? ` (${at.nth})` : ""}`)}" ` +
    `data-cbl="${e(JSON.stringify(config))}" data-cbl-unit="${e(unit)}" data-cbl-listed="${CASE_LIMIT_LISTED}" style="--cbl-x:${now.x}%">` +
    `<div class="cbl-sides">${side("under", L.under)}${side("over", [L.over, ""])}</div>` +
    `<div class="cbl-plot" dir="ltr"><div class="cbl-marks" style="--sw:${wide.size}px;--tw:${wide.step}px;--hw:${wide.height}px;--sn:${narrow.size}px;--tn:${narrow.step}px;--hn:${narrow.height}px">` +
    `<span class="cbl-zone"></span><span class="cbl-line"></span>${marks}<span class="cbl-grip" aria-hidden="true"><span data-cbl-value>${now.value}</span>${e(unit)}</span></div>` +
    `<div class="cbl-axis" aria-hidden="true">${ticks}</div>${slider}</div><p class="cbl-name" aria-hidden="true">${e(`${L.by} ${read.axis}`)}</p>` +
    `<p class="cb-dots-say" aria-live="polite"></p>` +
    `<div class="cbl-over"${over ? "" : " hidden"}><p class="cbl-head">${L.listed}</p><ul class="cbl-list">${list}</ul>` +
    `<button type="button" class="cbl-more" aria-expanded="false" data-cbl-more="${e(L.more(987654321))}" data-cbl-fewer="${e(L.fewer)}"${over > CASE_LIMIT_LISTED ? "" : " hidden"}>${e(L.more(over))}</button></div>` +
    `${withoutHtml(read.without, L.none(read.without.length))}</div>`;
  return { html, drawn: true };
};

/** The case's id, linked to its row on the board. */
const caseRef = (c: BoardCase) => (c.anchor ? `<a class="cbl-ref" href="#${c.anchor}">${escapeHtml(c.id)}</a>` : `<span class="cbl-ref">${escapeHtml(c.id)}</span>`);

/** The cases the picture cannot place, counted and named; a long list folds. */
function withoutHtml(cases: readonly BoardCase[], head: string): string {
  if (cases.length === 0) return "";
  const ids = cases.map(caseRef).join(", ");
  return cases.length > CASE_LIMIT_LISTED
    ? `<details class="cbl-none"><summary>${head}</summary>${ids}</details>`
    : `<p class="cbl-none">${head}: ${ids}</p>`;
}

/** The view's rules. A mark takes its look from the dots view's squares
 *  (`caseDotsCss`) and its place from the server: `--w` and `--n` are its step
 *  up in a wide and in a narrow column. */
export function caseLimitCss(scope: string): string {
  const s = scope;
  return `
    ${s} .cbl { margin-block: 0.5rem 0.9rem; container: cbl / inline-size; font-size: 0.9rem; }
    ${s} .cbl [hidden] { display: none; }
    ${s} .cbl-sides { display: grid; grid-template-columns: 1fr 1fr; gap: 0.2rem 1.2rem; font-variant-numeric: tabular-nums; }
    ${s} .cbl-side { margin: 0; line-height: 1.6; }
    ${s} .cbl-side strong { display: block; color: var(--text-primary); }
    ${s} .cbl-part { margin-inline-end: 0.8rem; white-space: nowrap; }
    ${s} .cbl-key {
      display: inline-flex; align-items: center; justify-content: center; inline-size: 1.1rem; block-size: 1.1rem;
      margin-inline-end: 0.3rem; border: 1px solid currentColor; border-radius: 4px; font-size: 0.72rem; line-height: 1;
    }
    ${s} .cbl-plot { margin: 0.5rem 1.4rem 0; }
    ${s} .cbl-marks {
      --s: var(--sw); --t: var(--tw); position: relative; box-sizing: content-box; block-size: var(--hw); padding-block-start: 2rem;
      border-block-end: 1px solid var(--text-muted); cursor: ew-resize; touch-action: pan-y; user-select: none; -webkit-user-select: none;
    }
    ${s} .cbl-zone { position: absolute; inset: 1.5rem -0.7rem 0 var(--cbl-x); background: var(--tint-purple); }
    ${s} .cbl-line { position: absolute; inset-block: 1rem 0; left: var(--cbl-x); inline-size: 2px; margin-inline-start: -1px; background: var(--accent); }
    ${s} .cbl-grip {
      position: absolute; inset-block-start: 0; left: var(--cbl-x); transform: translateX(calc(-1 * var(--cbl-x))); z-index: 8; touch-action: none; white-space: nowrap;
      padding: 0 0.6rem; border-radius: 999px; background: var(--accent-hover); color: var(--on-accent); font-size: 0.8rem; font-weight: 600; line-height: 1.5rem;
    }
    ${s} .cb-dot.cbl-mark {
      --l: var(--w); position: absolute; left: var(--x); inset-block-end: calc(var(--l) * var(--t) + 2px); z-index: var(--z);
      inline-size: var(--s); block-size: var(--s); margin-inline-start: calc(var(--s) / -2); font-size: calc(var(--s) * 0.7); font-weight: 700; border-radius: 3px;
    }
    ${s} .cb-dot.cbl-mark:is(:focus-visible, :hover, [aria-pressed="true"]) { z-index: 7; }
    ${s} .cbl-axis { position: relative; block-size: 1.3rem; font-size: 0.75rem; color: var(--text-soft); font-variant-numeric: tabular-nums; }
    ${s} .cbl-axis span { position: absolute; left: var(--x); transform: translateX(-50%); white-space: nowrap; }
    /* The thumb is 16px, and its middle stands under the line. */
    ${s} .cbl-range {
      display: none; box-sizing: border-box; inline-size: calc(var(--to) - var(--from) + 16px); margin: 0 0 0 calc(var(--from) - 8px); padding: 0;
      block-size: 1.5rem; accent-color: var(--accent); cursor: ew-resize;
    }
    ${s} .cbl-range:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; border-radius: 4px; }
    ${s} .cbl-name { margin: 0; text-align: center; font-size: 0.75rem; color: var(--text-soft); }
    ${s} .cbl .cb-dots-say { margin: 0.25rem 0 0; min-block-size: 1.4em; color: var(--text-primary); overflow-wrap: anywhere; }
    ${s} .cbl-head { margin: 0.3rem 0 0; color: var(--text-soft); font-size: 0.8rem; }
    ${s} .cbl-list { margin: 0.2rem 0 0; padding: 0; list-style: none; }
    ${s} .cbl-list li { margin: 0; padding: 0.15rem 0; overflow-wrap: anywhere; }
    ${s} .cbl-num { font-variant-numeric: tabular-nums; }
    ${s} .cbl-more { display: none; margin-block-start: 0.3rem; padding: 0.15rem 0.7rem; font: inherit; font-size: 0.8rem; color: var(--text-primary); background: var(--bg-panel); border: 1px solid var(--text-muted); border-radius: 6px; cursor: pointer; }
    ${s} .cbl-more:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    ${s} .cbl-none { margin: 0.5rem 0 0; overflow-wrap: anywhere; }
    @media screen {
      .cbl-js ${s} .cbl-range, .cbl-js ${s} .cbl-more:not([hidden]) { display: block; }
    }
    @container cbl (max-width: 565px) {
      ${s} .cbl-sides { grid-template-columns: minmax(0, 1fr); }
      ${s} .cbl-marks { --s: var(--sn); --t: var(--tn); block-size: var(--hn); }
      ${s} .cb-dot.cbl-mark { --l: var(--n); }
    }
    @media print {
      ${s} .cbl { break-inside: avoid; }
      ${s} .cbl :is(.cbl-zone, .cbl-line, .cbl-grip, .cb-dot, .cbl-key) { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      ${s} .cbl .cb-dots-say { display: none; }
    }
    @media (forced-colors: active) {
      ${s} .cbl-line { background: Highlight; forced-color-adjust: none; }
      ${s} .cbl-grip { border: 1px solid ButtonText; }
      ${s} .cbl-zone { border-inline-start: 1px solid GrayText; }
    }
  `;
}
