/// <reference lib="dom" />
/**
 * The quiet header ("A — quiet header"): the reader's top bar and article
 * head, one markup for both lenses, with the lens deciding what shows.
 *
 * - **Top bar**, two rows in both lenses (D2 in mimir
 *   `plans/muninn-wiki-page-header-more`). Row 1: the trail, which grows, then
 *   the lens switch and «Mer ▾», pinned right. A break, then row 2: Overview's
 *   one date (`wiki-bar-dates.ts`), the secondary tools (dates, copy path,
 *   locate, Fact check, Ask Claude Code, Share, Felles, the answer export) in
 *   one container, `#wikiBcTools`, 💬 Discuss, and the legend row; no node
 *   moves. «Mer» is a disclosure toggled by its button or `m`
 *   ({@link toggleBarMore}): open, it displays the legend as an in-flow row of
 *   the bar and, in Overview, the tools. Closed at each lens change and bar
 *   render (a new page, and an in-place reload of the same page, as after a
 *   fact check is appended), left as it is when the same lens is applied
 *   again. A late item goes before Discuss ({@link appendToBar}). A tool is displayed while it is used, so
 *   its result shows and a surface it opened hands focus back to it; a message
 *   a tool writes while the tools are hidden is neither shown nor announced.
 *   Known gap: while the Ask Claude Code panel is open, hiding its opener
 *   («Mer» closed in Overview, or a lens change to Overview) and then closing
 *   the panel can leave focus on `<body>`: it returns focus to a hidden opener.
 * - **Status line** (`.wiki-status-line`, first row under the title): the
 *   state dot and word, the updated date, the viewer's lane control
 *   (`wiki-report-blocks.ts` places it), the stale pill and the status-date
 *   line only while they flag something ({@link placeHeadFlags}), and «Om
 *   siden ▾».
 * - **«Om siden»** (`#wikiAboutPage`): the meta row and the provenance strip.
 *   Closed in Overview, open in All and while the pane shows the graph, set at
 *   each render, lens change and graph mode change ({@link setAboutForLens});
 *   the button flips it for this view only.
 *
 * Nothing runs at import. No document or window listener, no timer, no
 * module state: the open state is the button's `aria-expanded`.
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
import { GRAPH_ON_CLASS } from "./wiki-graph-view.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";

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

/** The status line, without the lane control and the flags (placed later). */
export function statusLineHtml(
  m: { plan_status?: string; updated?: string },
  lang: Lang,
  now: Date = new Date(),
): string {
  const word = planStateWord(m.plan_status, lang);
  // `updated` only: a creation date is no update.
  const updated = updatedWords(m.updated, lang, now);
  const w = HEAD_WORDS[lang];
  return (
    `<div class="${STATUS_LINE_CLASS}">` +
    (word
      ? `<span class="${SL_STATE_CLASS}" data-plan-status="${esc(m.plan_status!)}"><span class="wiki-sl-dot plan-${esc(m.plan_status!)}" aria-hidden="true"></span>${esc(word)}</span>`
      : "") +
    (updated ? `<span class="${SL_UPDATED_CLASS}" title="${esc(m.updated!)}">${esc(updated)}</span>` : "") +
    `<span class="${SL_LANE_SLOT_CLASS}"></span><span class="${SL_FLAGS_CLASS}"></span>` +
    `<button type="button" class="${ABOUT_BTN_CLASS}" aria-expanded="true" aria-controls="${ABOUT_ID}" title="${esc(w.aboutTitle)}">${esc(w.about)} <span class="wiki-about-caret" aria-hidden="true">▾</span></button>` +
    `</div>`
  );
}

/** The opening tag of «Om siden»; the caller closes it. Open until a lens says otherwise. */
export function aboutOpenTag(): string {
  return `<div class="${ABOUT_CLASS}" id="${ABOUT_ID}">`;
}

const displayed = (el: Element) => el.isConnected && el.getClientRects().length > 0;

/** Where focus goes when what had it (`had`, read before the hide) is no
 *  longer displayed: «Om siden»'s button when it was in «Om siden» (in
 *  `root`), else «Mer» (in `bar`). A displayed element (body included) is left alone. */
function refocus(had: Element | null, root: ParentNode | null, bar: HTMLElement | null): void {
  if (!had || displayed(had)) return;
  const inAbout = root?.querySelector(`.${ABOUT_CLASS}`)?.contains(had);
  const to = inAbout ? root!.querySelector<HTMLElement>(`.${ABOUT_BTN_CLASS}`) : bar?.querySelector<HTMLElement>(`#${MORE_BTN_ID}`);
  to?.focus({ preventScroll: true });
}

/** Open or close «Om siden» in `root`. Closed is `hidden`: not displayed and
 *  nothing in it focusable, so focus inside it goes to its button, unless the
 *  caller places focus itself (`focus` false). */
export function setAboutOpen(root: ParentNode, open: boolean, focus = true): void {
  const about = root.querySelector<HTMLElement>(`.${ABOUT_CLASS}`);
  const btn = root.querySelector<HTMLButtonElement>(`.${ABOUT_BTN_CLASS}`);
  const had = document.activeElement;
  if (about) about.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
  if (focus) refocus(had, root, null);
}

/** «Om siden» as `lens` has it (closed in Overview, open otherwise), held open
 *  while `articleRoot` shows the graph: graph mode's toggle is in its meta row. */
export function setAboutForLens(articleRoot: ParentNode, lens: Lens | null, focus = true): void {
  const graph = articleRoot instanceof Element && articleRoot.classList.contains(GRAPH_ON_CLASS);
  setAboutOpen(articleRoot, graph || lens !== "overview", focus);
}

/** The «Om siden» button's click, once per rendered head. */
export function wireAbout(root: ParentNode): void {
  const btn = root.querySelector<HTMLButtonElement>(`.${ABOUT_BTN_CLASS}`);
  btn?.addEventListener("click", () => setAboutOpen(root, btn.getAttribute("aria-expanded") !== "true"));
}

// ── The top bar's «Mer» ───────────────────────────────────────────────────

/** What the marks mean: «Mer»'s row, and the `?` sheet's second half. */
export function legendHtml(lang: Lang, idLabels: IdLabels | undefined): string {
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

/** «Mer ▾»: in the bar after the trail and the lens switch, before the tools
 *  it reveals, so they appear after it and it does not move. */
export function barMoreHtml(lang: Lang): string {
  const w = HEAD_WORDS[lang];
  return (
    `<div class="wiki-bc-more">` +
    // Titled for no lens (All's); `setBarMore` picks one per lens.
    `<button type="button" class="wiki-bc-more-btn" id="${MORE_BTN_ID}" aria-expanded="false" aria-controls="${MORE_POP_ID}" aria-keyshortcuts="m" title="${esc(w.moreTitleLegend)} (m)" data-title-tools="${esc(w.moreTitle)} (m)" data-title-legend="${esc(w.moreTitleLegend)} (m)">${esc(w.more)} <span aria-hidden="true">▾</span><kbd class="wiki-bc-kbd" aria-hidden="true">m</kbd></button>` +
    `</div>`
  );
}

/** The closed legend row: the bar's last child, a full-width row in flow
 *  under the others. */
export function barLegendHtml(lang: Lang, idLabels?: IdLabels): string {
  return `<div class="wiki-bc-pop" id="${MORE_POP_ID}" hidden>${legendHtml(lang, idLabels)}</div>`;
}

/** Add `html` to the bar's row 1 right after the trail (a bar with no trail:
 *  before 💬 Discuss, else before the legend row, else at the end). */
export function appendToBar(bar: HTMLElement, html: string): void {
  // Row 1, right after the trail: the trail (`flex: 1 1 0`) gives the item its
  // room, so a late item never adds a line and never moves the article. On
  // row 2 it wrapped a full row under the reader's pointer (PR 940 CI).
  const trail = bar.querySelector(`:scope > .wiki-bc-trail`);
  if (trail) {
    trail.insertAdjacentHTML("afterend", html);
    return;
  }
  const at = bar.querySelector(`:scope > .wiki-bc-discuss`) ?? bar.querySelector(`:scope > #${MORE_POP_ID}`);
  if (at) at.insertAdjacentHTML("beforebegin", html);
  else bar.insertAdjacentHTML("beforeend", html);
}

/** Set «Mer» open or closed in `bar` for its lens (`data-lens`; none, as on an
 *  explainer, counts as All): the legend row, and in Overview the tools, are
 *  displayed only while open; its title and `aria-controls` name what it
 *  shows in that lens. Focus on something this hides goes to «Mer», unless
 *  the caller places focus itself (`focus` false). */
function setBarMore(bar: HTMLElement, open: boolean, lens = bar.dataset.lens, focus = true): void {
  const btn = bar.querySelector<HTMLButtonElement>(`#${MORE_BTN_ID}`);
  const pop = bar.querySelector<HTMLElement>(`#${MORE_POP_ID}`);
  const tools = bar.querySelector<HTMLElement>(`#${BAR_TOOLS_ID}`);
  if (!btn || !pop) return;
  const had = document.activeElement;
  const overview = lens === "overview" && !!tools;
  pop.hidden = !open;
  if (tools) tools.hidden = overview && !open;
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  btn.setAttribute("aria-controls", overview ? `${BAR_TOOLS_ID} ${MORE_POP_ID}` : MORE_POP_ID);
  btn.title = (overview ? btn.dataset.titleTools : btn.dataset.titleLegend) ?? btn.title;
  if (focus) refocus(had, null, bar);
}

/** Open or close «Mer» in `bar`, as its button does: what the `m` key calls.
 *  False when the bar has no «Mer» or is not displayed (the start view). */
export function toggleBarMore(bar: HTMLElement | null): boolean {
  const btn = bar?.querySelector<HTMLButtonElement>(`#${MORE_BTN_ID}`);
  if (!bar || !btn || !displayed(btn)) return false;
  setBarMore(bar, btn.getAttribute("aria-expanded") !== "true");
  return true;
}

/** Wire «Mer»'s button in a freshly drawn bar (`m` reaches it through
 *  {@link toggleBarMore}). The bar has no lens until one is applied. */
export function wireBarMore(bar: HTMLElement): void {
  delete bar.dataset.lens;
  const btn = bar.querySelector<HTMLButtonElement>(`#${MORE_BTN_ID}`);
  btn?.addEventListener("click", () => setBarMore(bar, btn.getAttribute("aria-expanded") !== "true"));
}

/** The header follows the lens: «Om siden» closed in Overview and open
 *  otherwise (open in graph mode), on every apply; «Mer» closed when the lens
 *  changes (`data-lens`, gone on a new bar), left as it is on a re-apply. */
export function applyHeaderLens(
  articleRoot: ParentNode,
  bar: HTMLElement | null,
  lens: Lens,
  had: Element | null,
): void {
  // `had`: what had focus before the lens hid anything (`applyLens` reads it).
  // Placed once, after both halves.
  setAboutForLens(articleRoot, lens, false);
  if (bar && bar.dataset.lens !== lens) {
    bar.dataset.lens = lens;
    setBarMore(bar, false, lens, false);
  }
  refocus(had, articleRoot, bar);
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
 *  flag something, and back to the meta row when quiet, the pill before the
 *  line in both. The same nodes, so their painter and its locators keep
 *  working; a slot already in place is not touched. A press held on the pill
 *  when a repaint flips whether it flags (which moves it) is lost, mouse or
 *  keyboard; a repaint that does not move it keeps the press, since
 *  {@link paintSlot} keeps the button. Focus in a moved slot is put back, or
 *  on «Om siden» when the slot went into it closed. */
export function placeHeadFlags(): void {
  const flags = document.querySelector(`.${STATUS_LINE_CLASS} > .${SL_FLAGS_CLASS}`);
  const home = document.querySelector(`.wiki-meta-row .${FLAG_HOME_CLASS}`);
  if (!flags || !home) return;
  const had = document.activeElement as HTMLElement | null;
  let refocus = false;
  for (const id of ["wikiStalePill", "wikiStatusDate"]) {
    const slot = document.getElementById(id);
    if (!slot) continue;
    const to = flagged(slot) ? flags : home;
    // The hosts hold only these two slots: the pill goes before a line there.
    const before = id === "wikiStalePill" ? to.querySelector(":scope > #wikiStatusDate") : null;
    if (slot.parentElement === to && (!before || slot.nextElementSibling === before)) continue;
    if (had && slot.contains(had)) refocus = true;
    to.insertBefore(slot, before);
  }
  if (!refocus || !had || document.activeElement === had) return;
  if (displayed(had)) had.focus({ preventScroll: true });
  else document.querySelector<HTMLElement>(`.${STATUS_LINE_CLASS} > .${ABOUT_BTN_CLASS}`)?.focus({ preventScroll: true });
}

/** Paint `html` into a stale slot, keeping its one element when the new html
 *  is one element of the same tag: a rebuilt button loses focus and a press
 *  under way (#840). */
export function paintSlot(slot: Element, html: string): void {
  if (slot.innerHTML === html) return;
  const t = document.createElement("template");
  t.innerHTML = html;
  const old = slot.firstElementChild;
  const next = t.content.firstElementChild;
  if (!old || !next || slot.childNodes.length !== 1 || t.content.childNodes.length !== 1 || old.tagName !== next.tagName) {
    slot.innerHTML = html;
    return;
  }
  for (const a of Array.from(old.attributes)) if (!next.hasAttribute(a.name)) old.removeAttribute(a.name);
  for (const a of Array.from(next.attributes)) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
  if (old.innerHTML !== next.innerHTML) old.innerHTML = next.innerHTML;
}

/** The reader's CSS for the bar, the status line, «Om siden» and the head's width. */
export function quietHeaderCss(): string {
  return `
    .wiki-bc-tools { display: contents; }
    .wiki-bc-tools[hidden] { display: none; }
    .wiki-bc-more { flex-shrink: 0; }
    .wiki-bc-more-btn {
      padding: 4px 11px; border-radius: 999px; white-space: nowrap; cursor: pointer;
      background: transparent; color: var(--text-secondary); border: 1px solid var(--border-primary);
      font-family: inherit; font-size: 12px; font-weight: 600; line-height: 1;
    }
    .wiki-bc-more-btn:hover, .wiki-bc-more-btn:focus-visible, .wiki-bc-more-btn[aria-expanded="true"] {
      background: var(--tint-neutral); color: var(--text-primary);
    }
    .wiki-bc-kbd {
      margin-left: 6px; padding: 0 4px; border-radius: 3px; border: 1px solid var(--border-secondary);
      font-family: var(--font-mono, monospace); font-size: 10px; font-weight: 500; color: var(--text-muted);
    }
    /* Row 2 starts here in both lenses: a zero-height full-width item on a
       line of its own. The bar's row-gap is 0 (wiki-page.ts); everything
       after the break carries a 7px top margin, so row 2's first line and
       each line it wraps to sit 7px under the line above. */
    .wiki-bc-break { flex: 0 0 100%; height: 0; }
    .wiki-bc-break ~ *, .wiki-bc-break ~ .wiki-bc-tools > * { margin-top: 7px; }
    /* The Explained crumb lands on row 1 after load (appendToBar). Its small
       basis keeps row 1 on one line (flex breaks lines on the basis); it grows
       back to its own width out of the trail's share, and clips only when the
       row has no room left. No vertical padding: with it the crumb is 4px
       taller than row 1's line and the bar grows when it lands. */
    .wiki-breadcrumb > .wiki-explained-crumb { flex: 1 1 10ch; min-width: 0; max-width: max-content; overflow: hidden; text-overflow: ellipsis; padding-block: 0; }
    /* Overview shows one date (wiki-bar-dates.ts), «Mer» open or closed; the
       slots are in its title. All and an explainer (no lens) show every slot. */
    .wiki-breadcrumb:not([data-lens="overview"]) > .wiki-bc-date-one { display: none; }
    .wiki-breadcrumb[data-lens="overview"] .wiki-bc-tools .wiki-bc-date { display: none; }
    .wiki-bc-date-one { flex-shrink: 0; }
    /* --text-muted: --text-dim measured 3.9:1 at 12px, under 4.5. */
    .wiki-bc-date-one:not(.wiki-bc-worked) { color: var(--text-muted); }
    /* A touched-only page's date (D15): the rail's dotted mark. */
    .wiki-bc-date-one.wiki-bc-date-touched { text-decoration: underline dotted; text-underline-offset: 2px; }
    /* The legend: a row of the bar in flow, under the rest, whatever is
       appended to the bar after it. */
    .wiki-bc-pop { order: 1; flex: 1 0 100%; min-width: 0; padding-top: 7px; border-top: 1px solid var(--border-secondary); font-size: 12px; }
    .wiki-bc-pop[hidden] { display: none; }
    .wiki-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; color: var(--text-secondary); }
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
    /* The head's width: the title, the status line and «Om siden». The article
       body has no reading width: it fills the column like its figures. */
    .wiki-article-wrap { --wiki-measure-wide: 92ch; }
    .wiki-article-head > h1 { max-width: var(--wiki-measure-wide); }
  `;
}
