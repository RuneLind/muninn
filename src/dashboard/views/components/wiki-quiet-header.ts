/// <reference lib="dom" />
/**
 * The quiet header ("A — quiet header"): the reader's top bar and article
 * head, one markup for both lenses, with the lens deciding what shows.
 *
 * - **Top bar.** The trail, the lens switch, 💬 Discuss and «Mer ▾» always
 *   show. The secondary tools (dates, copy path, locate, Fact check, Ask Claude
 *   Code, Share, Felles, the answer export) live in one container,
 *   `#wikiBcTools`, which {@link placeBarTools} moves: inline in the bar in All,
 *   into the «Mer» popover in Overview. The nodes, their ids and handlers are
 *   the same in both places, and a late mount appends into the container, so it
 *   lands where the lens put it. The popover always holds the legend.
 * - **Status line** (`.wiki-status-line`, first row under the title): the
 *   state dot and word, the updated date, the viewer's lane control
 *   (`wiki-report-blocks.ts` places it), the stale pill and the status-date
 *   line only while they flag something ({@link placeHeadFlags}), and «Om
 *   siden ▾».
 * - **«Om siden»** (`#wikiAboutPage`): the meta row and the provenance strip.
 *   Closed in Overview, open in All, set at each render and lens change
 *   ({@link setAboutOpen}); the button flips it for this view only.
 *
 * Nothing runs at import; document listeners exist only while the popover is
 * open, or while a surface opened from it may still need focus handed back.
 */

import { escHtml as esc } from "./escape.ts";
import {
  HEAD_WORDS,
  PLAN_STATE_WORDS,
  legendIds,
  planStateWord,
  updatedWords,
} from "../../../format/quiet-header.ts";
import type { IdLabels, Lens } from "../../../format/reader-lens.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { modalOpen } from "./wiki-panes.ts";
import { COPIED_MS, flashCopyResult, type CopyFlashLabels } from "./copy-path.ts";

type Lang = QuestionLanguage;

export const STATUS_LINE_CLASS = "wiki-status-line";
export const SL_STATE_CLASS = "wiki-sl-state";
export const SL_UPDATED_CLASS = "wiki-sl-updated";
/** The slot the viewer's lane control goes in (`display: contents`). */
export const SL_LANE_SLOT_CLASS = "wiki-sl-lane";
/** The slot a flagging stale pill or status-date line moves to. */
export const SL_FLAGS_CLASS = "wiki-sl-flags";
/** The two stale slots' home in the meta row while they are quiet. */
export const FLAG_HOME_CLASS = "wiki-flag-home";
export const ABOUT_ID = "wikiAboutPage";
export const ABOUT_CLASS = "wiki-about";
export const ABOUT_BTN_CLASS = "wiki-about-btn";
export const BAR_TOOLS_ID = "wikiBcTools";
export const MORE_BTN_ID = "wikiMoreBtn";
export const MORE_POP_ID = "wikiMorePop";
const POP_TOOLS_CLASS = "wiki-bc-pop-tools";
/** Set on a tool that shows its result in itself (⧉ Copy path, the answer
 *  export): used from «Mer», it keeps the popover open while that result
 *  shows ({@link reportInPlace}) instead of closing it at once. */
export const REPORTS_IN_PLACE_ATTR = "data-reports-in-place";

/** The status line, without the lane control and the flags (placed later). */
export function statusLineHtml(
  m: { plan_status?: string; updated?: string; created?: string },
  lang: Lang,
  now: Date = new Date(),
): string {
  const word = planStateWord(m.plan_status, lang);
  const updated = updatedWords(m.updated || m.created, lang, now);
  const w = HEAD_WORDS[lang];
  return (
    `<div class="${STATUS_LINE_CLASS}">` +
    (word
      ? `<span class="${SL_STATE_CLASS}" data-plan-status="${esc(m.plan_status!)}"><span class="wiki-sl-dot plan-${esc(m.plan_status!)}" aria-hidden="true"></span>${esc(word)}</span>`
      : "") +
    (updated ? `<span class="${SL_UPDATED_CLASS}" title="${esc(m.updated || m.created || "")}">${esc(updated)}</span>` : "") +
    `<span class="${SL_LANE_SLOT_CLASS}"></span><span class="${SL_FLAGS_CLASS}"></span>` +
    `<button type="button" class="${ABOUT_BTN_CLASS}" aria-expanded="true" aria-controls="${ABOUT_ID}" title="${esc(w.aboutTitle)}">${esc(w.about)} <span class="wiki-about-caret" aria-hidden="true">▾</span></button>` +
    `</div>`
  );
}

/** The opening tag of «Om siden»; the caller closes it. Open until a lens says otherwise. */
export function aboutOpenTag(): string {
  return `<div class="${ABOUT_CLASS}" id="${ABOUT_ID}">`;
}

/** Open or close «Om siden» in `root`. Closed is `hidden`: not displayed and
 *  nothing in it focusable. */
export function setAboutOpen(root: ParentNode, open: boolean): void {
  const about = root.querySelector<HTMLElement>(`.${ABOUT_CLASS}`);
  const btn = root.querySelector<HTMLButtonElement>(`.${ABOUT_BTN_CLASS}`);
  if (about) about.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
}

/** The «Om siden» button's click, once per rendered head. */
export function wireAbout(root: ParentNode): void {
  const btn = root.querySelector<HTMLButtonElement>(`.${ABOUT_BTN_CLASS}`);
  btn?.addEventListener("click", () => setAboutOpen(root, btn.getAttribute("aria-expanded") !== "true"));
}

// ── The top bar's «Mer» ───────────────────────────────────────────────────

function legendHtml(lang: Lang, idLabels: IdLabels | undefined): string {
  const w = HEAD_WORDS[lang];
  const states = Object.entries(PLAN_STATE_WORDS[lang])
    .map(([s, word]) => `<span class="wiki-legend-state"><span class="wiki-sl-dot plan-${esc(s)}" aria-hidden="true"></span>${esc(word)}</span>`)
    .join("");
  const ids = legendIds(idLabels, lang)
    .map((x) => `<span class="wiki-legend-pair"><span class="wiki-legend-id">${esc(x.id)}</span>${esc(x.noun)}</span>`)
    .join("");
  return (
    `<div class="wiki-legend"><div class="wiki-legend-title">${esc(w.legend)}</div>` +
    `<div class="wiki-legend-row">✋ ${esc(w.waiting)}</div>` +
    `<div class="wiki-legend-row wiki-legend-states">${states}</div>` +
    `<div class="wiki-legend-row">${ids}</div></div>`
  );
}

/** «Mer ▾» and its closed popover (the tools slot and the legend). */
export function barMoreHtml(lang: Lang, idLabels?: IdLabels): string {
  const w = HEAD_WORDS[lang];
  return (
    `<div class="wiki-bc-more">` +
    `<button type="button" class="wiki-bc-more-btn" id="${MORE_BTN_ID}" aria-expanded="false" aria-controls="${MORE_POP_ID}" title="${esc(w.moreTitle)}">${esc(w.more)} <span aria-hidden="true">▾</span></button>` +
    `<div class="wiki-bc-pop" id="${MORE_POP_ID}" hidden><div class="${POP_TOOLS_CLASS}"></div>${legendHtml(lang, idLabels)}</div>` +
    `</div>`
  );
}

let openPop: { btn: HTMLButtonElement; pop: HTMLElement; off: () => void } | null = null;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
/** An in-place tool in the open popover was used and has not reported yet. */
let inPlaceBusy = false;

const shown = (el: Element) => el.isConnected && el.getClientRects().length > 0;

/** Close `pop` after a tool in it was used, focus to «Mer» where it would be lost. */
function closeAfterUse(pop: HTMLElement): void {
  if (openPop?.pop !== pop) return;
  const a = document.activeElement;
  closeBarMore(!a || a === document.body || pop.contains(a));
}

/** A {@link REPORTS_IN_PLACE_ATTR} tool's writer calls this as its result
 *  shows: an open popover holding `el` closes `ms` from now, not before. */
export function reportInPlace(el: Element, ms: number): void {
  const o = openPop;
  if (!o || !o.pop.contains(el)) return;
  inPlaceBusy = false;
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => closeAfterUse(o.pop), ms);
}

/** `flashCopyResult` for a {@link REPORTS_IN_PLACE_ATTR} copy button: the flash
 *  is its result, so an open popover holding it stays open while it shows. */
export function flashCopyInPlace(btn: HTMLButtonElement, ok: boolean, idle: CopyFlashLabels): void {
  flashCopyResult(btn, ok, idle);
  reportInPlace(btn, COPIED_MS);
}

/** Close the open popover; `focus` puts focus back on «Mer» only where it
 *  would otherwise be lost (on `<body>` or inside the hidden popover). */
export function closeBarMore(focus: boolean): void {
  const o = openPop;
  if (!o) return;
  openPop = null;
  inPlaceBusy = false;
  clearTimeout(holdTimer);
  o.off();
  o.pop.hidden = true;
  o.pop.style.removeProperty("transform");
  o.btn.setAttribute("aria-expanded", "false");
  const a = document.activeElement;
  if (focus && o.btn.isConnected && (!a || a === document.body || o.pop.contains(a))) o.btn.focus({ preventScroll: true });
}

function openBarMore(btn: HTMLButtonElement, pop: HTMLElement): void {
  closeBarMore(false);
  pop.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  // Kept inside the viewport where «Mer» has wrapped to the bar's left.
  const r = pop.getBoundingClientRect();
  if (r.left < 8) pop.style.transform = `translateX(${Math.ceil(8 - r.left)}px)`;
  const ours = (t: EventTarget | null) => t instanceof Node && (pop.contains(t) || btn.contains(t));
  // Escape is the popover's only with focus in it, on «Mer» or on body;
  // any other control keeps its own Escape.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    const a = document.activeElement;
    if (a && a !== document.body && !ours(a)) return;
    e.stopPropagation();
    closeBarMore(true);
  };
  const onClick = (e: MouseEvent) => {
    if (!ours(e.target)) closeBarMore(true);
  };
  // Focus that leaves (a click on a control, Tab, a script's focus) closes it.
  // While an in-place tool works, only focus that stays out: copyText's
  // staging textarea holds focus within one task.
  const onFocus = (e: FocusEvent) => {
    if (ours(e.target)) return;
    if (!inPlaceBusy) return closeBarMore(false);
    setTimeout(() => {
      const a = document.activeElement;
      if (openPop?.pop === pop && a && a !== document.body && !ours(a)) closeBarMore(false);
    }, 0);
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("focusin", onFocus, true);
  openPop = {
    btn,
    pop,
    off: () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("focusin", onFocus, true);
    },
  };
}

/** Wire «Mer» in a freshly drawn bar: the toggle, and what a tool used in the
 *  popover does to it. Capture phase, so it runs before the tool's own
 *  handlers; the close waits a tick, until after them. */
export function wireBarMore(bar: HTMLElement): void {
  closeBarMore(false);
  const btn = bar.querySelector<HTMLButtonElement>(`#${MORE_BTN_ID}`);
  const pop = bar.querySelector<HTMLElement>(`#${MORE_POP_ID}`);
  if (!btn || !pop) return;
  btn.addEventListener("click", () => (pop.hidden ? openBarMore(btn, pop) : closeBarMore(true)));
  pop.addEventListener("click", (e) => {
    const t = e.target;
    const tool = t instanceof Element ? t.closest(`.${POP_TOOLS_CLASS} :is(button, a[href])`) : null;
    if (!tool) return;
    if (tool.closest(`[${REPORTS_IN_PLACE_ATTR}]`)) {
      inPlaceBusy = true;
      return;
    }
    armFocusReturn(tool, btn);
    setTimeout(() => closeAfterUse(pop), 0);
  }, true);
}

// ── Focus after a surface a popover tool opened ───────────────────────────
// Share, Ask Claude Code and Felles hand focus back to their opener when they
// close; in Overview that opener sits in the closed popover and cannot take
// it, so focus would drop to <body>. While armed, the overlay (a child of
// <body> other than the page's) that focus entered is watched: once it is gone
// and focus is on <body> with no modal open and the opener still not shown,
// «Mer» takes focus. Focus on any other page control disarms it.

let returning: { off: () => void } | null = null;

const topOf = (n: Node): Node => {
  let x = n;
  while (x.parentNode && x.parentNode !== document.body) x = x.parentNode;
  return x;
};

function armFocusReturn(tool: Element, btn: HTMLButtonElement): void {
  returning?.off();
  const page = topOf(btn);
  const active = document.activeElement;
  let overlay: Node | null = active && active !== document.body && topOf(active) !== page ? topOf(active) : null;
  const onIn = (e: FocusEvent) => {
    if (!(e.target instanceof Node)) return;
    const top = topOf(e.target);
    if (top !== page) overlay = top;
    else if (e.target !== btn) disarm();
  };
  const onOut = (e: FocusEvent) => {
    const watched = overlay;
    if (e.relatedTarget || !watched) return;
    setTimeout(() => {
      if (returning !== me || (watched instanceof Element && shown(watched))) return;
      disarm();
      const a = document.activeElement;
      if ((a && a !== document.body) || modalOpen(document) || shown(tool)) return;
      const more = document.getElementById(MORE_BTN_ID);
      if (more && shown(more)) more.focus({ preventScroll: true });
    }, 0);
  };
  const disarm = () => {
    if (returning !== me) return;
    returning = null;
    document.removeEventListener("focusin", onIn, true);
    document.removeEventListener("focusout", onOut, true);
  };
  const me = { off: disarm };
  returning = me;
  document.addEventListener("focusin", onIn, true);
  document.addEventListener("focusout", onOut, true);
}

/** Where the secondary tools show for `lens`: the popover in Overview,
 *  inline before 💬 Discuss (else «Mer») otherwise. */
export function placeBarTools(bar: HTMLElement | null, lens: Lens): void {
  const tools = bar?.querySelector<HTMLElement>(`#${BAR_TOOLS_ID}`);
  if (!bar || !tools) return;
  if (lens === "overview") {
    const slot = bar.querySelector(`.${POP_TOOLS_CLASS}`);
    if (slot && tools.parentElement !== slot) slot.append(tools);
    return;
  }
  const anchor = bar.querySelector(":scope > .wiki-bc-discuss") ?? bar.querySelector(":scope > .wiki-bc-more");
  if (anchor && tools.nextElementSibling !== anchor) anchor.before(tools);
}

/** The header follows the lens: «Om siden» closed and the tools in «Mer» in
 *  Overview, open and inline otherwise. */
export function applyHeaderLens(articleRoot: ParentNode, bar: HTMLElement | null, lens: Lens): void {
  // An open popover closes before the tools move. Focus it held (or lost to
  // <body>) goes to the moved tool where that is shown, else to «Mer».
  const o = openPop;
  const a = document.activeElement;
  const held = !!o && (!a || a === document.body || o.pop.contains(a));
  closeBarMore(false);
  setAboutOpen(articleRoot, lens !== "overview");
  placeBarTools(bar, lens);
  if (!o || !held || !o.btn.isConnected) return;
  (a instanceof HTMLElement && a !== document.body && shown(a) ? a : o.btn).focus({ preventScroll: true });
}

// ── Flags in the status line ──────────────────────────────────────────────

/** Whether a stale slot's current content flags something: the pill when it
 *  counts stale lines or has lines in review, the status-date line when late. */
function flagged(slot: Element): boolean {
  if (slot.id === "wikiStatusDate") return slot.querySelector('[data-status-date="late"]') !== null;
  const pill = slot.querySelector(".wiki-stale-pill");
  return !!pill && (!pill.classList.contains("none") || pill.querySelector(".wiki-stale-pill-review") !== null);
}

/** Move the stale pill and the status-date line to the status line while they
 *  flag something, and back to the meta row when quiet. The same nodes, so
 *  their painter and its locators keep working. */
export function placeHeadFlags(): void {
  const flags = document.querySelector(`.${STATUS_LINE_CLASS} > .${SL_FLAGS_CLASS}`);
  const home = document.querySelector(`.wiki-meta-row .${FLAG_HOME_CLASS}`);
  if (!flags || !home) return;
  for (const id of ["wikiStalePill", "wikiStatusDate"]) {
    const slot = document.getElementById(id);
    if (!slot) continue;
    const to = flagged(slot) ? flags : home;
    if (slot.parentElement !== to) to.append(slot);
  }
  // Slot order: the pill before the line, in both homes.
  for (const host of [flags, home]) {
    const pill = host.querySelector(":scope > #wikiStalePill");
    const line = host.querySelector(":scope > #wikiStatusDate");
    if (pill && line && pill.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_PRECEDING) line.before(pill);
  }
}

/** The reader's CSS for the bar, the status line, «Om siden» and the measures. */
export function quietHeaderCss(): string {
  return `
    .wiki-bc-tools { display: contents; }
    .wiki-bc-more { position: relative; flex-shrink: 0; }
    .wiki-bc-more-btn {
      padding: 4px 11px; border-radius: 999px; white-space: nowrap; cursor: pointer;
      background: transparent; color: var(--text-secondary); border: 1px solid var(--border-primary);
      font-family: inherit; font-size: 12px; font-weight: 600; line-height: 1;
    }
    .wiki-bc-more-btn:hover, .wiki-bc-more-btn:focus-visible, .wiki-bc-more-btn[aria-expanded="true"] {
      background: var(--tint-neutral); color: var(--text-primary);
    }
    .wiki-bc-pop {
      position: absolute; top: calc(100% + 6px); right: 0; z-index: 40;
      display: flex; flex-direction: column; gap: 10px;
      width: max-content; min-width: 220px; max-width: min(420px, calc(100vw - 32px));
      padding: 10px 12px; border-radius: 8px;
      background: var(--bg-panel); border: 1px solid var(--border-secondary); color: var(--text-primary);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3); font-size: 12px; white-space: normal;
    }
    .wiki-bc-pop[hidden] { display: none; }
    .wiki-bc-pop .wiki-bc-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .wiki-bc-pop-tools:empty { display: none; }
    .wiki-legend { display: flex; flex-direction: column; gap: 5px; color: var(--text-secondary); }
    .wiki-bc-pop-tools:not(:empty) + .wiki-legend { border-top: 1px solid var(--border-secondary); padding-top: 8px; }
    .wiki-legend-title { font-weight: 600; color: var(--text-primary); }
    .wiki-legend-row { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; }
    .wiki-legend-state, .wiki-legend-pair { display: inline-flex; align-items: center; gap: 5px; }
    .wiki-legend-id {
      font-family: var(--font-mono, monospace); font-size: 11px; padding: 0 5px; border-radius: 4px;
      background: var(--tint-neutral); color: var(--text-primary);
    }
    .wiki-sl-dot {
      display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0;
      background: var(--text-dim);
    }
    .wiki-sl-dot.plan-shipped { background: var(--status-success); }
    .wiki-sl-dot.plan-in-flight { background: var(--accent); }
    .wiki-sl-dot.plan-blocked { background: var(--status-warning); }
    .${STATUS_LINE_CLASS} {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px;
      font-size: 12.5px; color: var(--text-secondary); max-width: var(--wiki-measure-wide);
    }
    .${SL_STATE_CLASS} { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: var(--text-primary); }
    .${SL_UPDATED_CLASS} { color: var(--text-muted); }
    .${SL_LANE_SLOT_CLASS}, .${SL_FLAGS_CLASS}, .${FLAG_HOME_CLASS} { display: contents; }
    .${ABOUT_BTN_CLASS} {
      margin-left: auto; padding: 3px 10px; border-radius: 999px; cursor: pointer; white-space: nowrap;
      background: transparent; color: var(--text-secondary); border: 1px solid var(--border-secondary);
      font: inherit; font-size: 12px;
    }
    .${ABOUT_BTN_CLASS}:hover, .${ABOUT_BTN_CLASS}:focus-visible { background: var(--tint-neutral); color: var(--text-primary); }
    .${ABOUT_BTN_CLASS}[aria-expanded="true"] .wiki-about-caret { display: inline-block; transform: rotate(180deg); }
    .${ABOUT_CLASS} { margin-top: 10px; max-width: var(--wiki-measure-wide); }
    .${ABOUT_CLASS}[hidden] { display: none; }
    /* Reading width, both lenses: one property per measure. */
    .wiki-article-wrap { --wiki-measure-text: 78ch; --wiki-measure-wide: 92ch; }
    .wiki-article-head > h1 { max-width: var(--wiki-measure-wide); }
    .wiki-article :is(p, li, blockquote):not(:is(table, .caseboard, .query, figure, [role="figure"], pre) *) { max-width: var(--wiki-measure-text); }
    .wiki-article :is(.tldr, .status-rows, .next-moves.nm-compact) { max-width: var(--wiki-measure-wide); }
  `;
}
