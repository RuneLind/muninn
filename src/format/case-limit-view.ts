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

import { CASE_STATUSES, caseKort, caseStatusLabel, setApart, type BoardCase, type CaseLabels, type CaseLimitViewRenderer } from "./case-board.ts";
import { CASE_GLYPH } from "./case-dots-view.ts";
import { caseLimitRank, caseLimitState, caseLimitTicks, caseLimitX, readCaseLimit, stackMarks } from "./case-limit.ts";
import { escapeHtml } from "./markdown-core.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";
import { visibleText } from "./report-top.ts";

/** Cases listed before the button that shows the rest. */
export const CASE_LIMIT_LISTED = 10;

const WORDS: Record<QuestionLanguage, { by: string; under: [string, string]; over: string; listed: string; cut: (n: number) => string; more: (n: number) => string; fewer: string; none: (n: number) => string; slider: string; past: string; rows: string }> = {
  en: {
    by: "Cases by",
    under: ["", " or less"],
    over: "Over ",
    listed: "The cases over the line, highest first",
    cut: (n) => `: ${CASE_LIMIT_LISTED} of ${n}`,
    more: (n) => `Show all ${n}`,
    fewer: `Show the first ${CASE_LIMIT_LISTED}`,
    none: (n) => (n === 1 ? "1 case has no number" : `${n} cases have no number`),
    slider: "Move the line",
    past: "over the line",
    rows: "No picture, only the rows",
  },
  no: {
    by: "Saker etter",
    under: ["", " eller mindre"],
    over: "Over ",
    listed: "Sakene over streken, høyeste først",
    cut: (n) => `: ${CASE_LIMIT_LISTED} av ${n}`,
    more: (n) => `Vis alle ${n}`,
    fewer: `Vis de ${CASE_LIMIT_LISTED} første`,
    none: (n) => (n === 1 ? "1 sak mangler tall" : `${n} saker mangler tall`),
    slider: "Flytt streken",
    past: "over streken",
    rows: "Ikke noe bilde, bare radene",
  },
};

/** A text at least as wide as each of the numbers `texts`: the most of each sign, and the most digits. */
function widest(texts: readonly string[]): string {
  const zeros = texts.map((t) => t.replace(/\d/g, "0"));
  const most = (c: string) => c.repeat(Math.max(...zeros.map((t) => t.split(c).length - 1)));
  // The digits last: a line may break after a minus that no digit follows.
  return [...new Set(zeros.join(""))].sort().map(most).join("");
}

const WIDE = 520;
const NARROW = 240;

export const caseLimitViewHtml: CaseLimitViewRenderer = (board, labels, attrs, at) => {
  const L = WORDS[at.language];
  const read = readCaseLimit(board, attrs, at.language);
  if ("fault" in read) return { html: `<p class="cb-warning" ${READER_ONLY_ATTR}>${escapeHtml(`${L.rows}: ${read.fault[at.language]}`)}</p>`, drawn: false };
  const { config, limit, cases } = read;
  const e = escapeHtml;
  // The page's own texts, each set apart from what stands beside it: `printed` for the page, `said` in words for a name
  // or a spoken text. `printedUnit` only keeps room, where the two signs would count as letters.
  const printed = (raw: string) => setApart(e(raw), at.printed(raw));
  const unit = read.unit ? ` ${printed(read.unit)}` : "";
  const said = (raw: string) => setApart(at.words(raw));
  const saidUnit = read.unit ? ` ${said(read.unit)}` : "";
  const printedUnit = read.unit ? ` ${at.printed(read.unit)}` : "";
  const saidAxis = said(read.axis);
  const saidStatus = (s: BoardCase["status"]) => said(caseStatusLabel(s, labels));
  const items = cases.map(({ c, v }) => ({ v, status: c.status }));
  const now = caseLimitState(config, items, limit);
  const withoutUnit = (v: number) => caseLimitState(config, [], v).value;

  const statuses = [...CASE_STATUSES, "unknown" as const].filter((s) => items.some((i) => i.status === s));
  const value = widest(config.stops.map(withoutUnit));
  // A status with no case on a side says 0, and each text keeps room for its longest (`data-cbl-fit`):
  // else a row of counts could break anew and move the picture under the pointer.
  const most = caseLimitState(config, items, config.hi).under.total.replace(/\d/g, "0");
  const side = (id: "under" | "over", [before, after]: [string, string]) =>
    `<p class="cbl-side" data-cbl-side="${id}"><strong data-cbl-fit="${e(`${before}${value}${printedUnit}${after}: ${most}`)}"><span>${before}<span data-cbl-value>${now.value}</span>${unit}${after}: <span data-cbl-total>${now[id].total}</span></span></strong> ` +
    statuses
      .map((s, i) => {
        // The comma parts the counts for a screen reader and in copied text, where a margin says nothing.
        const comma = i < statuses.length - 1 ? ", " : "";
        const label = caseStatusLabel(s, labels);
        const fit = widest([String(items.filter((i) => i.status === s).length)]);
        return (
          `<span class="cbl-part" data-cbl-by="${s}" data-cbl-say="${e(saidStatus(s))}" data-cbl-fit="${fit} ${e(at.printed(label))}${comma.trim()}"><span class="cbl-key cb-dot-${s}" aria-hidden="true">${CASE_GLYPH[s]}</span>` +
          `<span><span data-cbl-n>${now[id].by[s] ?? 0}</span> ${printed(label)}${comma}</span></span>`
        );
      })
      .join("") +
    `</p>`;

  const xs = cases.map(({ v }) => caseLimitX(config, v));
  const [wide, narrow] = [stackMarks(xs, WIDE), stackMarks(xs, NARROW)];
  const marks = cases
    .map(({ c, v }, i) => {
      const id = setApart(c.id);
      const says = `${saidStatus(c.status)}, ${withoutUnit(v)}${saidUnit}`;
      const kort = setApart(visibleText(caseKort(c)));
      const past = v > limit;
      return (
        `<button type="button" class="cb-dot cb-dot-${c.status} cbl-mark" tabindex="${i === 0 ? "0" : "-1"}" aria-pressed="false" ` +
        `aria-label="${e(`${id}: ${says}${past ? `, ${L.past}` : ""}`)}" title="${e(`${id}: ${says}`)}" data-cbl-v="${v}"${past ? " data-cbl-past" : ""} data-cb-say="${e(`${id} — ${says}${kort ? `: ${kort}` : ""}`)}" ` +
        `style="--x:${xs[i]}%;--w:${wide.levels[i]};--n:${narrow.levels[i]};--z:${caseLimitRank(c)}"><span aria-hidden="true">${CASE_GLYPH[c.status]}</span></button>`
      );
    })
    .join("");
  const ticks = caseLimitTicks(config).map((v) => `<span style="--x:${caseLimitX(config, v)}">${withoutUnit(v)}</span>`).join("");
  const first = caseLimitX(config, config.lo + config.half);
  const last = caseLimitX(config, config.hi + config.half);
  const ended = statuses.filter((s) => now.over.by[s]).map((s) => `${now.over.by[s]} ${saidStatus(s)}`);
  const slider =
    `<input type="range" class="cbl-range" min="${config.lo}" max="${config.hi}" step="any" value="${limit}" autocomplete="off" ` +
    `aria-label="${e(`${L.slider}: ${saidAxis}`)}" aria-valuetext="${e(`${now.value}${saidUnit}. ${L.over.trim()}: ${[now.over.total, ...ended].join(", ")}`)}" style="--from:${first}%;--to:${last}%">`;

  // Highest first; the script shows and hides, so the server writes every case once.
  let listed = 0;
  const over = items.filter((i) => i.v > limit).length;
  const list = [...cases]
    .reverse()
    .map(({ c, v }) => {
      const shown = v > limit && listed++ < CASE_LIMIT_LISTED;
      const kort = setApart(visibleText(caseKort(c)));
      return (
        `<li data-cbl-v="${v}" data-cbl-s="${c.status}"${shown ? "" : " hidden"}>${caseRef(c)} <span class="cbl-num">${withoutUnit(v)}${unit}</span> · ` +
        `<span aria-hidden="true">${CASE_GLYPH[c.status]} </span>${printed(caseStatusLabel(c.status, labels))}${kort ? ` — ${e(kort)}` : ""}</li>`
      );
    })
    .join("");

  const html =
    `<div class="cbl" ${READER_ONLY_ATTR} role="group" aria-label="${e(`${L.by} ${saidAxis}: ${at.file}${at.nth > 1 ? ` (${at.nth})` : ""}`)}" ` +
    `data-cbl="${e(JSON.stringify(config))}" data-cbl-unit="${e(saidUnit)}" data-cbl-past-word="${e(L.past)}" data-cbl-listed="${CASE_LIMIT_LISTED}" style="--cbl-x:${now.x}%">` +
    `<div class="cbl-sides">${side("under", L.under)}${side("over", [L.over, ""])}</div>` +
    `<div class="cbl-plot" dir="ltr"><div class="cbl-marks" style="--sw:${wide.size}px;--tw:${wide.step}px;--hw:${wide.height}px;--sn:${narrow.size}px;--tn:${narrow.step}px;--hn:${narrow.height}px">` +
    `<span class="cbl-zone"></span><span class="cbl-line"></span>${marks}<span class="cbl-grip" aria-hidden="true" style="--g:${value.length + printedUnit.length}"><span data-cbl-value>${now.value}</span><span class="cbl-unit">${unit}</span></span></div>` +
    `<div class="cbl-axis" aria-hidden="true">${ticks}</div>${slider}</div><p class="cbl-name" aria-hidden="true">${L.by} ${printed(read.axis)}</p>` +
    `<p class="cb-dots-say" aria-live="polite"></p>` +
    `<div class="cbl-over"${over ? "" : " hidden"}><p class="cbl-head">${L.listed}<span data-cbl-cut="${L.cut(987654321)}">${over > CASE_LIMIT_LISTED ? L.cut(over) : ""}</span></p><ul class="cbl-list">${list}</ul>` +
    `<button type="button" class="cbl-more" aria-expanded="false" data-cbl-more="${e(L.more(987654321))}" data-cbl-fewer="${e(L.fewer)}"${over > CASE_LIMIT_LISTED ? "" : " hidden"}>${e(L.more(over))}</button></div>` +
    `${withoutHtml(read.without, L.none(read.without.length))}</div>`;
  return { html, drawn: true };
};

/** The case's id, linked to its row on the board. */
const caseRef = (c: BoardCase) => {
  const id = escapeHtml(setApart(c.id));
  return c.anchor ? `<a class="cbl-ref" href="#${c.anchor}">${id}</a>` : `<span class="cbl-ref">${id}</span>`;
};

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
    ${s} .cbl { margin-block: 0.5rem 0.9rem; container: cbl / inline-size; font-size: 0.9rem; overflow-wrap: anywhere; --ring: var(--accent); }
    ${s} .cbl [hidden] { display: none; }
    ${s} .cbl-sides { display: grid; grid-template-columns: 1fr 1fr; gap: 0.2rem 1.2rem; font-variant-numeric: tabular-nums; }
    ${s} .cbl-side { display: flex; flex-wrap: wrap; align-content: start; column-gap: 0.8rem; margin: 0; line-height: 1.6; }
    ${s} .cbl-side strong { display: grid; grid-template-columns: minmax(0, 1fr); flex: 0 0 100%; color: var(--text-primary); }
    ${s} .cbl-part { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: baseline; min-inline-size: 0; }
    /* The longest text, unseen, in the same cell as the text it keeps room for. */
    ${s} [data-cbl-fit]::before { content: attr(data-cbl-fit); visibility: hidden; }
    ${s} [data-cbl-fit]::before, ${s} [data-cbl-fit] > :last-child { grid-area: 1 / -2; }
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
      position: absolute; inset-block-start: 0; left: var(--cbl-x); transform: translateX(calc(-1 * var(--cbl-x))); z-index: 8; touch-action: none; display: flex; white-space: pre;
      padding: 0 0.6rem; border-radius: 999px; background: var(--accent-hover); color: var(--on-accent); font-size: 0.8rem; font-weight: 600; line-height: 1.5rem;
    }
    /* A unit that would make the handle (--g characters) wider than 60 % of the board is left out: the heading has it. */
    ${s} .cbl-unit { overflow: hidden; max-inline-size: calc((60cqi - 1.2rem - var(--g) * 1ch) * 999); }
    ${s} .cb-dot.cbl-mark {
      --l: var(--w); position: absolute; left: var(--x); inset-block-end: calc(var(--l) * var(--t) + 2px); z-index: var(--z);
      inline-size: var(--s); block-size: var(--s); margin-inline-start: calc(var(--s) / -2); font-size: calc(var(--s) * 0.7); font-weight: 700; border-radius: 3px;
    }
    ${s} .cb-dot.cbl-mark:is(:focus-visible, :hover, [aria-pressed="true"]) { z-index: 7; }
    /* Over the line: a ring in the line's colour. In a pile pushed together (--t under --s) it keeps to the sides,
       or it would cover the band that shows of the mark below. */
    ${s} .cb-dot.cbl-mark[data-cbl-past] {
      --r: clamp(0px, calc(var(--t) - var(--s)), 2px);
      box-shadow: 0 0 0 var(--r) var(--ring), 2px 0 0 0 var(--ring), -2px 0 0 0 var(--ring);
    }
    ${s} .cb-dot.cbl-mark[data-cbl-past]:focus-visible { outline-offset: 4px; }
    ${s} .cb-dot.cbl-mark[data-cbl-past][aria-pressed="true"] { box-shadow: 0 0 0 2px var(--ring), 0 0 0 4px var(--text-primary); }
    ${s} .cb-dot.cbl-mark[data-cbl-past][aria-pressed="true"]:focus-visible { outline-offset: 6px; }
    ${s} .cbl-axis { position: relative; block-size: 1.3rem; font-size: 0.75rem; color: var(--text-soft); font-variant-numeric: tabular-nums; }
    /* Over its place, and moved in where it would pass the board's edge: the axis is 100cqi less the plot's two margins. */
    ${s} .cbl-axis span {
      --at: calc((100cqi - 2.8rem) * var(--x) / 100); position: absolute; left: var(--at); white-space: nowrap;
      transform: translateX(max(-1.4rem - var(--at), min(-50%, 100cqi - 1.4rem - var(--at) - 100%)));
    }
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
      /* The script's room under a board (\`inPlace\`) is for the window. */
      ${s} .caseboard:has(> .cbl) { margin-block-end: 1.4rem !important; }
      ${s} .cbl { break-inside: avoid; }
      ${s} .cbl :is(.cbl-zone, .cbl-line, .cbl-grip, .cb-dot, .cbl-key) { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      ${s} .cbl .cb-dots-say { display: none; }
    }
    @media (forced-colors: active) {
      ${s} .cbl { --ring: Highlight; }
      ${s} .cbl-line { background: Highlight; forced-color-adjust: none; }
      ${s} .cb-dot.cbl-mark[data-cbl-past] { forced-color-adjust: none; }
      ${s} .cb-dot.cbl-mark[data-cbl-past][aria-pressed="true"] { border-color: Canvas; box-shadow: 0 0 0 2px var(--ring); }
      ${s} .cbl-grip { border: 1px solid ButtonText; }
      ${s} .cbl-zone { border-inline-start: 1px solid GrayText; }
    }
  `;
}
