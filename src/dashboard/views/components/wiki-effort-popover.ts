/**
 * The ⓘ popover of an effort heading in the rail (D3 in plan
 * `muninn-wiki-rail-effort-headings`): the effort's summary, Next and «why
 * together» (a theme's takeaway and disagreement, D10), with «Open effort →»
 * at its foot. One element outside `#wikiList`, keyed by effort id, so a
 * repaint of the rail re-anchors it to that effort's ⓘ or closes it.
 *
 * It opens on a click or Enter on ⓘ only, never on hover, and closes by the
 * rail's view-options pane's rules: Escape, a pointer or focus outside it (not
 * the focus a repaint puts back), a shortcut key pressed outside it; and also
 * when its link is followed or the reader scrolls the rail list by wheel,
 * touch or keyboard. A scroll the rail makes itself (`renderList` clamping or
 * restoring `scrollTop`) fires no wheel, touch or key event, so it never
 * closes it. While it is open it is a visible `role="dialog"`, so the reader's
 * single-key shortcuts pause (`modalOpen`).
 */

import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import type { RailEffort } from "./wiki-effort-rail.ts";

export interface EffortPopoverDeps {
  /** The rail effort with this id, as the rail last drew it. */
  effortOf(id: string): RailEffort | null;
  /** The effort page's address. */
  hrefFor(id: string): string;
  /** Raw map prose (`⟦relPath⟧` markers and all) as plain text. */
  prose(raw: string): string;
  /** True while the rail puts focus back after a repaint. */
  restoringFocus(): boolean;
  /** The Activity heading's «?» text (effort-headings D7) and its dialog
   *  label, or null while no effort fold draws. */
  help(): { html: string; label: string } | null;
}

/** The «?» popover's key: no effort id can hold `@` (`EFFORT_ID_RE`). */
export const HELP_POP_ID = "@help";

const POP_ID = "wikiEffortPop";
/** Keys that scroll a focused list: a press on one inside the rail list is
 *  the reader scrolling it. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

let deps: EffortPopoverDeps | null = null;
let openId: string | null = null;

/** The effort whose popover is open, or null. The painter reads it for ⓘ's
 *  `aria-expanded`. */
export function effortPopoverOpenId(): string | null {
  return openId === HELP_POP_ID ? null : openId;
}

/** Is the Activity heading's «?» popover open? For its `aria-expanded`. */
export function helpPopoverOpen(): boolean {
  return openId === HELP_POP_ID;
}

/** The control that opens popover `id`: an effort's ⓘ, or the «?». */
const infoSelector = (id: string) =>
  id === HELP_POP_ID ? "#wikiList [data-rail-help]" : `#wikiList [data-effort-info="${CSS.escape(id)}"]`;
/** Where Tab out of popover `id` goes: the heading's «Open →»; for the «?»,
 *  the «?» again. */
const openLinkSelector = (id: string) =>
  id === HELP_POP_ID ? infoSelector(id) : `#wikiList .wiki-effort-open[data-effort-link="${CSS.escape(id)}"]`;

/** What popover `id` shows now, or null when its source is gone. */
function content(id: string): { html: string; label: string } | null {
  if (!deps) return null;
  if (id === HELP_POP_ID) return deps.help();
  const effort = deps.effortOf(id);
  return effort ? { html: effortPopoverHtml(effort, deps.hrefFor(effort.id), deps.prose), label: effortPopoverLabel(effort) } : null;
}

/** The effort popover's dialog label, a spoken name the slim guard reads. */
export const effortPopoverLabel = (effort: Pick<RailEffort, "name">): string => frameWords().summary(effort.name);

/** An effort's state word as the rail shows it, on its heading and here: an
 *  effort that left the map reads «earlier» and the day of its last work. */
export function effortStateHtml(effort: Pick<RailEffort, "state" | "earlier">, cls = ""): string {
  const [tone, text] = effort.earlier
    ? ["earlier", `${frameWords().state("earlier")}${effort.earlier.lastWorkMs > 0 ? ` · ${osloDay(effort.earlier.lastWorkMs)}` : ""}`]
    : [effort.state, frameWords().state(effort.state)];
  return `<span class="${cls}wiki-effort-state st-${esc(tone)}">${esc(text)}</span>`;
}

/** The popover's inside, plain text throughout. */
export function effortPopoverHtml(effort: RailEffort, href: string, prose: (raw: string) => string): string {
  const theme = effort.kind === "themes";
  const para = (cls: string, label: string, raw: string | undefined) => {
    const text = raw ? prose(raw) : "";
    return text ? `<p class="${cls}">${label ? `<b>${esc(label)}</b> ` : ""}${esc(text)}</p>` : "";
  };
  return (
    `<div class="wiki-effort-pop-head"><span class="wiki-effort-pop-name">${esc(effort.name)}</span>` +
    ` ${effortStateHtml(effort)}</div>` +
    (theme
      ? para("wiki-effort-pop-line", "", effort.takeaway || effort.oneLine) + para("wiki-effort-pop-more", "Disagreement", effort.disagreement)
      : para("wiki-effort-pop-line", "", effort.oneLine) + para("wiki-effort-pop-more", frameWords().next, effort.next) + para("wiki-effort-pop-more", frameWords().whyTogether, effort.why)) +
    `<a class="wiki-effort-pop-open" href="${esc(href)}" data-effort-link="${esc(effort.id)}">${frameWords().openPop(theme)}</a>`
  );
}

function popEl(): HTMLElement {
  let el = document.getElementById(POP_ID);
  if (!el) {
    el = document.createElement("div");
    el.id = POP_ID;
    el.className = "wiki-effort-pop";
    el.setAttribute("role", "dialog");
    el.tabIndex = -1;
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

/** Put the popover under (or, short of room, over) the ⓘ it belongs to,
 *  across the rail's width. */
function place(pop: HTMLElement, anchor: Element): void {
  const r = anchor.getBoundingClientRect();
  const list = document.getElementById("wikiList")?.getBoundingClientRect() ?? r;
  const width = Math.max(200, Math.min(320, list.width - 16));
  const left = Math.max(4, Math.min(list.left + 8, window.innerWidth - width - 4));
  pop.style.width = `${width}px`;
  pop.style.left = `${left}px`;
  const below = window.innerHeight - r.bottom - 8;
  if (below >= Math.min(220, pop.scrollHeight + 8) || below >= r.top) {
    pop.style.top = `${r.bottom + 4}px`;
    pop.style.bottom = "";
    pop.style.maxHeight = `${Math.max(80, below)}px`;
  } else {
    pop.style.top = "";
    pop.style.bottom = `${window.innerHeight - r.top + 4}px`;
    pop.style.maxHeight = `${Math.max(80, r.top - 8)}px`;
  }
}

function setInfoExpanded(id: string, on: boolean): void {
  document.querySelector(infoSelector(id))?.setAttribute("aria-expanded", on ? "true" : "false");
}

/** Fill the popover with `c`, what it shows now. Rewritten only when the
 *  words or the link changed, so an unchanged repaint leaves focus where it
 *  is; a rewrite puts focus back on the link when it was there. */
function fill(pop: HTMLElement, c: { html: string; label: string }): void {
  const { html } = c;
  if (pop.dataset.html === html) return;
  const onLink = !!document.activeElement?.closest?.(`#${POP_ID} .wiki-effort-pop-open`);
  pop.innerHTML = html;
  pop.dataset.html = html;
  pop.setAttribute("aria-label", c.label);
  if (onLink) pop.querySelector<HTMLElement>(".wiki-effort-pop-open")?.focus({ preventScroll: true });
  else if (pop.contains(document.activeElement) || document.activeElement === document.body) pop.focus({ preventScroll: true });
}

/** Open the popover for effort `id` and move focus into it. */
export function openEffortPopover(id: string): void {
  const c = content(id);
  const anchor = document.querySelector(infoSelector(id));
  if (!c || !anchor) return;
  if (openId !== null && openId !== id) setInfoExpanded(openId, false);
  const pop = popEl();
  fill(pop, c);
  pop.dataset.effort = id;
  pop.hidden = false;
  openId = id;
  setInfoExpanded(id, true);
  place(pop, anchor);
  pop.focus({ preventScroll: true });
}

/** A rendered control (it has client rects), or null. Rendered is not
 *  always on screen: a known gap, kept for a follow-up. */
function seen(sel: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(sel);
  return el && el.getClientRects().length > 0 ? el : null;
}

/** Where focus goes when popover `id` closes and `prefer` is hidden or gone:
 *  its ⓘ, else «Pages» (the rail pane hidden at phone width), else the first
 *  control the rail list shows (the heading left the map). */
function focusTarget(id: string, prefer: "info" | "open"): HTMLElement | null {
  return (
    seen(prefer === "open" ? openLinkSelector(id) : infoSelector(id)) ??
    seen(infoSelector(id)) ??
    seen("#wikiRailToggle") ??
    [...document.querySelectorAll<HTMLElement>("#wikiList button:not([disabled]), #wikiList a[href]")].find((el) => el.getClientRects().length > 0) ??
    null
  );
}

/**
 * Close the popover, and say where focus goes (the class check over its close
 * paths, round 3):
 * - `info` or `open` — the reader's own key moved it (Escape, Shift+Tab; Tab):
 *   that effort's ⓘ or its heading's «Open →»;
 * - `inside` — the popover closed under the reader (a repaint, a resize, a
 *   scroll, a wheel or touch over the list): back to its ⓘ, unscrolled, only
 *   when focus was inside it;
 * - null — a pointer or focus outside, a shortcut key, a scroll key in the
 *   list, its link: focus is not moved. Known gaps, kept for a follow-up: a
 *   touch drag over the list closes through `pointerdown` (null) before any
 *   `touchmove`, and the link's own close, so both can leave focus on <body>.
 * A hidden or missing target falls back (`focusTarget`), so focus never drops
 * to <body>. Targets are looked up by effort id as the rail is NOW.
 */
export function closeEffortPopover(focus: "info" | "open" | "inside" | null = null): void {
  if (openId === null) return;
  const id = openId;
  const pop = document.getElementById(POP_ID);
  const inside = !!pop?.contains(document.activeElement);
  openId = null;
  if (pop) pop.hidden = true;
  setInfoExpanded(id, false);
  if (focus === null || (focus === "inside" && !inside)) return;
  focusTarget(id, focus === "open" ? "open" : "info")?.focus({ preventScroll: focus === "inside" });
}

/** A click on ⓘ: open its popover, or close it when it is the one open. */
export function toggleEffortPopover(id: string): void {
  if (openId === id) closeEffortPopover(null);
  else openEffortPopover(id);
}

/** Is ⓘ on screen inside the rail list's visible box? A repaint's reveal
 *  scrolls the list, and a resize moves it, without a wheel, touch or key. */
function anchorShown(anchor: Element): boolean {
  if (anchor.getClientRects().length === 0) return false;
  const r = anchor.getBoundingClientRect();
  const list = document.getElementById("wikiList")?.getBoundingClientRect();
  if (!list) return false;
  // Inside the list's box and inside the window: the list's box can run past
  // the window (the phone panel, a short or scrolled window).
  return r.bottom > list.top && r.top < list.bottom && r.bottom > 0 && r.top < window.innerHeight;
}

/** After a rail repaint, a window resize or a document scroll: show the effort as the rail draws
 *  it now and follow its ⓘ to where it is, or close when its heading is gone,
 *  hidden (the rail pane hidden at phone width) or scrolled out of the list's
 *  visible box. */
export function syncEffortPopover(): void {
  if (openId === null) return;
  const pop = document.getElementById(POP_ID);
  const anchor = document.querySelector(infoSelector(openId));
  const c = content(openId);
  if (!pop || !anchor || !c || !anchorShown(anchor)) {
    // Focus inside it goes back to its ⓘ (or «?»), unscrolled, or falls back
    // (`focusTarget`) when that is hidden or gone.
    closeEffortPopover("inside");
    return;
  }
  fill(pop, c);
  place(pop, anchor);
}

/** The popover's Tab stops, in order. */
function stops(pop: HTMLElement): HTMLElement[] {
  return [...pop.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
}

/** Wire the popover once: ⓘ clicks in the rail and the close rules. */
export function initEffortPopover(d: EffortPopoverDeps): void {
  const first = deps === null;
  deps = d;
  if (!first) return;
  const inPop = (n: EventTarget | null) => n instanceof Node && !!document.getElementById(POP_ID)?.contains(n);
  /** The ⓘ that opened the open popover: a press on it counts as inside. */
  const onOpener = (n: EventTarget | null) =>
    openId !== null && n instanceof Element && !!n.closest(infoSelector(openId));
  const inList = (n: EventTarget | null) => n instanceof Element && !!n.closest("#wikiList");

  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const info = t.closest("#wikiList [data-effort-info]");
    if (info) {
      e.preventDefault();
      toggleEffortPopover(info.getAttribute("data-effort-info") || "");
      return;
    }
    if (t.closest("#wikiList [data-rail-help]")) {
      e.preventDefault();
      toggleEffortPopover(HELP_POP_ID);
      return;
    }
    // Following the popover's own link: the body's effort-link handler opens
    // the page; the popover closes and leaves focus to the navigation.
    if (inPop(t) && t.closest("[data-effort-link]")) closeEffortPopover(null);
  });
  document.addEventListener("pointerdown", (e) => {
    if (openId !== null && !inPop(e.target) && !onOpener(e.target)) closeEffortPopover(null);
  });
  document.addEventListener("focusin", (e) => {
    if (openId !== null && !inPop(e.target) && !onOpener(e.target) && !deps!.restoringFocus()) closeEffortPopover(null);
  });
  // The reader scrolling the rail list. Passive: these never cancel a scroll.
  document.addEventListener("wheel", (e) => {
    if (openId !== null && inList(e.target)) closeEffortPopover("inside");
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (openId !== null && inList(e.target)) closeEffortPopover("inside");
  }, { passive: true });
  // The layout moved (a resize, a rotation, the phone breakpoint): follow ⓘ or close.
  window.addEventListener("resize", () => syncEffortPopover());
  // A document scroll (the phone panel, a short window) moves ⓘ with no
  // repaint: follow it or close, as on a resize.
  window.addEventListener("scroll", () => syncEffortPopover(), { passive: true });
  // Capture phase on `window`, as the ref peek's: Escape closes and stops.
  // The other Escape owners listen on `document` in the capture phase (the
  // glossary tip, registered before the rail; the graph card, after it), and
  // `window` capture runs before every `document` listener, so one Escape
  // closes this and nothing else whatever order they registered in.
  window.addEventListener(
    "keydown",
    (e) => {
      if (openId === null) return;
      const pop = document.getElementById(POP_ID)!;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeEffortPopover("info");
        return;
      }
      if (e.key === "Tab" && inPop(e.target)) {
        const s = stops(pop);
        const at = s.indexOf(e.target as HTMLElement);
        if (!e.shiftKey && at === s.length - 1) {
          e.preventDefault();
          closeEffortPopover("open");
        } else if (e.shiftKey && (at <= 0 || e.target === pop)) {
          e.preventDefault();
          closeEffortPopover("info");
        }
        return;
      }
      if (inPop(e.target)) return;
      if (inList(e.target) && SCROLL_KEYS.has(e.key)) {
        closeEffortPopover(null);
        return;
      }
      // A shortcut key pressed outside: close and let the shortcut run, so
      // `modalOpen()` is false by the time its own listener reads it.
      if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) closeEffortPopover(null);
    },
    true,
  );
}
