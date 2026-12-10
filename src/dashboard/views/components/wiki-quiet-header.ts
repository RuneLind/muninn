/// <reference lib="dom" />
/**
 * The quiet header ("A — quiet header"): the reader's top bar and article
 * head, one markup for both lenses, with the lens deciding what shows.
 *
 * - **Top bar** (D2 in mimir `plans/muninn-wiki-page-header-more`, as the
 *   header follow-up amends it). Row 1: the trail, which grows, then the
 *   dates (`wiki-bar-dates.ts`: every slot, or the one date on a narrow
 *   bar), 💬 Discuss, the lens switch and «Mer ▾», pinned right. A break, then
 *   row 2: the secondary tools (copy path, locate, Fact check, Ask Claude
 *   Code, Share, Felles, the answer export) in one container,
 *   `#wikiBcTools`, displayed in All and in Overview only while «Mer» is
 *   open, so Overview is one row at rest; then «Mer»'s row («On this page»,
 *   D4, painted by `wiki-page-marks.ts`); no node moves. On a narrow bar the
 *   date, then Discuss, go to row 2: {@link placeBarRow1} measures what fits. «Mer» is a
 *   disclosure toggled by its button or `m` ({@link toggleBarMore}): open,
 *   it displays its row in flow in the bar and, in Overview, the tools. Its
 *   state is remembered per lens ({@link storedMore}) and applied at each
 *   lens change and bar render (a new page, and an in-place reload of the
 *   same page), left as it is when the same lens is applied again. The
 *   trail's leaf shows once the title has scrolled out, in every lens, and
 *   then takes the pane back to the top ({@link watchTitleLeaf}, D7). The
 *   Explained crumb is not in the bar (PR 940); the answer export's
 *   count and message still land in `#wikiBcTools` after load. A tool is displayed while it is used, so
 *   its result shows and a surface it opened hands focus back to it; a message
 *   a tool writes while the tools are hidden is neither shown nor announced.
 *   Known gap: while the Ask Claude Code panel is open, hiding its opener
 *   («Mer» closed in Overview, or a lens change to Overview) and then closing
 *   the panel can leave focus on `<body>`: it returns focus to a hidden opener.
 * - **Status line** (`.wiki-status-line`, first row under the title): the
 *   state dot and word with the state's age in words («Shipped today»,
 *   «Blocked for 81 days») and a blocked plan's reason (D6), the viewer's
 *   lane control (`wiki-report-blocks.ts` places it), the stale pill in
 *   every form but its zero form and the status-date line while late
 *   ({@link placeHeadFlags}),
 *   and «Om siden ▾». No date: the bar is the dates' one home.
 * - **«Om siden»** (`#wikiAboutPage`): the meta row and the provenance strip.
 *   Closed in Overview, open in All and while the pane shows the graph, set at
 *   each render, lens change and graph mode change ({@link setAboutForLens});
 *   the button flips it for this view only.
 *
 * Nothing runs at import. No document or window listener, no timer, no
 * module state: the open state is the button's `aria-expanded` (and
 * localStorage, {@link MORE_KEY}), and the observers a page starts are held
 * on the bar element ({@link holdOnBar}).
 */

import { escHtml as esc } from "./escape.ts";
import {
  HEAD_WORDS,
  PAGE_MARK_WORDS,
  PLAN_STATE_WORDS,
  blockedReason,
  legendIds,
  planStateWord,
  statusAgeDays,
  statusAgeWords,
} from "../../../format/quiet-header.ts";
import type { IdLabels, Lens } from "../../../format/reader-lens.ts";
import { GRAPH_ON_CLASS } from "./wiki-graph-view.ts";
import { localStore } from "./wiki-local-store.ts";
import { EFFORT_CARD_CLASS, LINE_CLASS, syncHeadCardFold } from "./wiki-head-card.ts";
import { wireTwinMenu } from "./wiki-twin-menu.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";

type Lang = QuestionLanguage;

export const STATUS_LINE_CLASS = "wiki-status-line";
export const SL_STATE_CLASS = "wiki-sl-state";
/** D6: the state's age and a blocked plan's reason, one element in the state span. */
export const SL_SINCE_CLASS = "wiki-sl-since";
export const SL_AGE_CLASS = "wiki-sl-age";
export const SL_REASON_CLASS = "wiki-sl-reason";
/** The slot the viewer's lane control goes in (`display: contents`). */
export const SL_LANE_SLOT_CLASS = "wiki-sl-lane";
/** The slot a flagging stale pill or status-date line moves to. */
export const SL_FLAGS_CLASS = "wiki-sl-flags";
/** The slot the page's twins go in ({@link twinsHtml}): pages in other wikis
 *  its `sister:` names. Empty on a page with none. */
export const SL_TWINS_CLASS = "wiki-sl-twins";
/** The two stale slots' home in the meta row while they are quiet. */
export const FLAG_HOME_CLASS = "wiki-flag-home";
export const ABOUT_ID = "wikiAboutPage";
export const ABOUT_CLASS = "wiki-about";
export const ABOUT_BTN_CLASS = "wiki-about-btn";
export const BAR_TOOLS_ID = "wikiBcTools";
export const MORE_BTN_ID = "wikiMoreBtn";
export const MORE_POP_ID = "wikiMorePop";
/** «Mer»'s «On this page» row (D4). */
export const PAGE_MARKS_CLASS = "wiki-page-marks";

/** The status line, without the lane control and the flags (placed later). */
export function statusLineHtml(
  m: { plan_status?: string; status_date?: string; status_note?: string },
  lang: Lang,
  now: Date = new Date(),
  twins: readonly TwinLink[] = [],
  /** An areas wiki's page line (P5, `pageAreasLineHtml`): `line` after the
   *  twins, in their row (D9); `list`, the «I arbeid» issues, after «Om siden». */
  areas: { line: string; list: string } = { line: "", list: "" },
): string {
  const word = planStateWord(m.plan_status, lang);
  // No date here: the page's dates have one home, the top bar (header
  // follow-up, «one home for updated»), so the two never name different days.
  const w = HEAD_WORDS[lang];
  // D6: the state's age and, on a blocked plan, its reason, after the word.
  // The age carries the day count for «On this page»'s status chip.
  const age = word ? statusAgeDays(m.plan_status, m.status_date, now) : null;
  const reason = word && m.plan_status?.trim().toLowerCase() === "blocked" ? blockedReason(m.status_note) : null;
  const since =
    (age !== null ? `<span class="${SL_AGE_CLASS}" data-age-days="${age}">${esc(statusAgeWords(m.plan_status, age, lang, now))}</span>` : "") +
    (reason ? `<span class="${SL_REASON_CLASS}">· ${esc(reason)}</span>` : "");
  // The note the chips row's status chip carried in its title (D10 drops that chip).
  const note = [m.status_date?.trim(), m.status_note?.trim()].filter(Boolean).join(" — ");
  return (
    `<div class="${STATUS_LINE_CLASS}">` +
    (word
      ? `<span class="${SL_STATE_CLASS}" data-plan-status="${esc(m.plan_status!)}"${note ? ` title="${esc(note)}"` : ""}><span class="wiki-sl-dot plan-${esc(m.plan_status!)}" aria-hidden="true"></span>${esc(word)}` +
        (since ? `<span class="${SL_SINCE_CLASS}">${since}</span>` : "") +
        `</span>`
      : "") +
    `<span class="${SL_LANE_SLOT_CLASS}"></span><span class="${SL_FLAGS_CLASS}"></span><span class="${SL_TWINS_CLASS}">${twinsHtml(twins, lang)}</span>${areas.line}` +
    `<button type="button" class="${ABOUT_BTN_CLASS}" aria-expanded="true" aria-controls="${ABOUT_ID}" title="${esc(w.aboutTitle)}">${esc(w.about)} <span class="wiki-about-caret" aria-hidden="true">▾</span></button>` +
    areas.list +
    `</div>`
  );
}

/** A twin as `GET /api/wiki/page` sends it (`WikiTwin`, `src/wiki/cross-wiki.ts`). */
export interface TwinLink {
  wiki: string;
  title: string;
  href: string;
}

/** The twins slot's content: the first twin as a chip, the rest behind «+N».
 *  A plain link each: the page is in another wiki, so the click is a navigation
 *  and carries none of the attributes the shell's click delegate reads. */
export function twinsHtml(all: readonly TwinLink[], lang: Lang): string {
  // The server builds each href as a reader URL; anything else is not drawn.
  const twins = all.filter((t) => t.href.startsWith("/wiki?"));
  const first = twins[0];
  if (!first) return "";
  const w = HEAD_WORDS[lang];
  const link = (t: TwinLink, cls: string, lead: string) =>
    `<a class="${cls}" href="${esc(t.href)}" data-xwiki="${esc(t.wiki)}" title="${esc(`${w.twin} ${t.wiki}: ${t.title}`)}">` +
    `${lead}<span class="wiki-sl-twin-wiki">${esc(t.wiki)}:</span><span class="wiki-sl-twin-title">${esc(t.title)}</span></a>`;
  const rest = twins.slice(1);
  return (
    link(first, "wiki-sl-twin", `<span aria-hidden="true">⇄</span>`) +
    (rest.length
      ? `<details class="wiki-sl-twin-more"><summary title="${esc(w.twinMore)}">+${rest.length}</summary>` +
        `<div class="wiki-sl-twin-menu">${rest.map((t) => link(t, "wiki-sl-twin-item", "")).join("")}</div></details>`
      : "")
  );
}

/** The opening tag of «Om siden»; the caller closes it. Open until a lens says otherwise. */
export function aboutOpenTag(): string {
  return `<div class="${ABOUT_CLASS}" id="${ABOUT_ID}">`;
}

const displayed = (el: Element) => el.isConnected && el.getClientRects().length > 0;

/** Where focus goes when what had it (`had`, read before the hide) is no
 *  longer displayed: the effort card's ARBEIDET line when it was anywhere in
 *  the card (the folded body, or a control a lens hides, such as «rediger
 *  serie» in Overview), «Om siden»'s button when it was in «Om siden» (in
 *  `root`), else «Mer» (in `bar`). A displayed element (body included) is left
 *  alone. The line itself is always displayed: no lens or fold hides it or
 *  its card, and `had` is read in the same task as the hide. */
function refocus(had: Element | null, root: ParentNode | null, bar: HTMLElement | null): void {
  if (!had || displayed(had)) return;
  const line = had.closest(`.${EFFORT_CARD_CLASS}`)?.querySelector<HTMLElement>(`:scope > .${LINE_CLASS}`);
  const inAbout = root?.querySelector(`.${ABOUT_CLASS}`)?.contains(had);
  const to =
    line ? line
    : inAbout ? root!.querySelector<HTMLElement>(`.${ABOUT_BTN_CLASS}`)
    : bar?.querySelector<HTMLElement>(`#${MORE_BTN_ID}`);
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

/** The «Om siden» button's click, the twins' «+N» list and P5's «I arbeid», once per rendered head. */
export function wireAbout(root: ParentNode): void {
  const btn = root.querySelector<HTMLButtonElement>(`.${ABOUT_BTN_CLASS}`);
  btn?.addEventListener("click", () => setAboutOpen(root, btn.getAttribute("aria-expanded") !== "true"));
  // P5's «I arbeid»: a disclosure button over the list it names.
  const work = root.querySelector<HTMLButtonElement>(`.${STATUS_LINE_CLASS} button[data-page-work]`);
  work?.addEventListener("click", () => {
    const list = root.querySelector<HTMLElement>(`#${work.getAttribute("aria-controls")}`);
    const open = work.getAttribute("aria-expanded") !== "true";
    work.setAttribute("aria-expanded", open ? "true" : "false");
    if (list) list.hidden = !open;
  });
  wireTwinMenu(root, `.${STATUS_LINE_CLASS} > .${SL_TWINS_CLASS} > .wiki-sl-twin-more`);
  // The effort card was built before this head's lens was known (D3).
  syncHeadCardFold(root);
}

// ── The top bar's «Mer» ───────────────────────────────────────────────────

/** What the marks mean: the `?` sheet's second half. Its last row holds the
 *  legend line of each «On this page» chip, each its chip's `title` (D4). */
export function legendHtml(lang: Lang, idLabels: IdLabels | undefined): string {
  const w = HEAD_WORDS[lang];
  const states = Object.entries(PLAN_STATE_WORDS[lang])
    .map(([s, word]) => `<span class="wiki-legend-state"><span class="wiki-sl-dot plan-${esc(s)}" aria-hidden="true"></span>${esc(word)}</span>`)
    .join("");
  const pm = PAGE_MARK_WORDS[lang];
  const ids = legendIds(idLabels, lang)
    .map((x) => `<span class="wiki-legend-pair"><span class="wiki-legend-id">${esc(x.id)}</span>${esc(x.noun)}</span>`)
    .join("");
  return (
    `<div class="wiki-legend"><div class="wiki-legend-title">${esc(w.legend)}</div>` +
    `<div class="wiki-legend-row">✋ ${esc(w.waiting)}</div>` +
    `<div class="wiki-legend-row wiki-legend-states">${states}</div>` +
    `<div class="wiki-legend-row">${ids}</div>` +
    // One line each: as spans in a wrapping row they ran together (fix round 2).
    `<ul class="wiki-legend-marks">` +
    [pm.statusTitle, ...Object.values(pm.titles), pm.youLane].map((t) => `<li>${esc(t)}</li>`).join("") +
    `</ul></div>`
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

/** «Mer»'s row, closed: the bar's last child, a full-width row in flow under
 *  the others. It holds «On this page» (D4), whose chips
 *  `wiki-page-marks.ts` paints, and the link to the `?` sheet, which keeps
 *  the full legend. The wiki's `idLabels` ride on the row for the counted chips' nouns. */
export function barMarksHtml(lang: Lang, idLabels?: IdLabels): string {
  const w = PAGE_MARK_WORDS[lang];
  return (
    `<div class="wiki-bc-pop" id="${MORE_POP_ID}" hidden>` +
    `<div class="${PAGE_MARKS_CLASS}" data-lang="${lang}"${idLabels ? ` data-id-labels="${esc(JSON.stringify(idLabels))}"` : ""}>` +
    `<span class="wiki-pm-head">${esc(w.head)}</span><span class="wiki-pm-chips"></span>` +
    `<button type="button" class="wiki-pm-help" aria-keyshortcuts="?" title="${esc(w.help)} (?)">${esc(w.help)} <kbd class="wiki-bc-kbd" aria-hidden="true">?</kbd></button>` +
    `</div></div>`
  );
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

/** localStorage key for «Mer»'s open state, one value per lens (header
 *  follow-up): opening it in All never opens it on Overview's first screen. */
export const MORE_KEY = "muninn.wiki.bar-more.v1";

/** «Mer»'s stored state for `lens` (none, as on an explainer, counts as All):
 *  closed unless the reader left it open there. */
export function storedMore(lens: string | undefined): boolean {
  try {
    const all = JSON.parse(localStore()?.getItem(MORE_KEY) ?? "{}") as Record<string, unknown>;
    return all[lens ?? "all"] === true;
  } catch {
    return false;
  }
}

/** Remember «Mer» `open` for `lens`; a store that cannot be written is skipped. */
function storeMore(lens: string | undefined, open: boolean): void {
  const store = localStore();
  if (!store) return;
  try {
    let all: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(store.getItem(MORE_KEY) ?? "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) all = parsed as Record<string, unknown>;
    } catch { /* a bad value is replaced */ }
    all[lens ?? "all"] = open;
    store.setItem(MORE_KEY, JSON.stringify(all));
  } catch { /* private mode, quota */ }
}

/** The reader opens or closes «Mer» (its button, `m`): set, and remembered
 *  for the bar's lens. A bar with no lens (an explainer) never has the memory
 *  applied ({@link applyHeaderLens} is not called for it), so it does not
 *  write it either: it would change what the next All page shows. */
function chooseBarMore(bar: HTMLElement, open: boolean): void {
  setBarMore(bar, open);
  if (bar.dataset.lens) storeMore(bar.dataset.lens, open);
}

/** Open or close «Mer» in `bar`, as its button does: what the `m` key calls.
 *  False when the bar has no «Mer» or is not displayed (the start view). */
export function toggleBarMore(bar: HTMLElement | null): boolean {
  const btn = bar?.querySelector<HTMLButtonElement>(`#${MORE_BTN_ID}`);
  if (!bar || !btn || !displayed(btn)) return false;
  chooseBarMore(bar, btn.getAttribute("aria-expanded") !== "true");
  return true;
}

// ── What a bar holds while its page is open ───────────────────────────────

/** Observers a bar's page started (D4's marks row, D7's title watch), kept on
 *  the element itself, so this module holds no state. `#wikiBreadcrumb` is
 *  never replaced, so they are stopped by its next render ({@link wireBarMore})
 *  and by `hideBreadcrumb` ({@link releaseBar}). */
type HeldBar = HTMLElement & { wikiBarHeld?: Map<string, () => void> };

/** Hold `stop` on `bar` under `key`, stopping what was held there before. */
export function holdOnBar(bar: HTMLElement, key: string, stop: () => void): void {
  const held = ((bar as HeldBar).wikiBarHeld ??= new Map());
  held.get(key)?.();
  held.set(key, stop);
}

/** Stop everything `bar` holds. */
export function releaseBar(bar: HTMLElement | null): void {
  const held = (bar as HeldBar | null)?.wikiBarHeld;
  held?.forEach((stop) => stop());
  held?.clear();
}

/** On the bar while the page's title (its H1) has scrolled up out of the pane. */
export const TITLE_OUT_ATTR = "data-title-out";

/** D7 (mimir `plans/muninn-wiki-page-header-more`), in every lens since the
 *  header follow-up: the trail ends at the folder, and the page title joins
 *  it as its leaf once the H1 has scrolled up out of `wrap` (`#articleWrap`,
 *  the scroll container; the bar sits above it); a click, Enter or Space on
 *  the leaf then scrolls `wrap` back to the top. Watches in every lens and writes {@link TITLE_OUT_ATTR};
 *  the CSS keys on it with `data-lens`, so a lens change needs nothing here.
 *  Call after the article head paints. An entry whose H1 left the document (a
 *  failed load replaces the pane without a bar render) is ignored. */
export function watchTitleLeaf(bar: HTMLElement | null, wrap: HTMLElement): void {
  if (!bar) return;
  const h1 = wrap.querySelector(":scope > .wiki-article-head > h1");
  if (!h1 || typeof IntersectionObserver === "undefined") return;
  const io = new IntersectionObserver(
    (entries) => {
      const e = entries[entries.length - 1];
      if (!e?.target.isConnected) return;
      const out = !e.isIntersecting && e.boundingClientRect.bottom <= (e.rootBounds?.top ?? 0);
      bar.toggleAttribute(TITLE_OUT_ATTR, out);
    },
    { root: wrap },
  );
  // The leaf is the page itself, so a click on it goes back to the top
  // (header follow-up). It shows only once the title is out (the CSS), so
  // it is a control only then.
  const leaf = bar.querySelector<HTMLElement>(".wiki-bc-cur");
  const toTop = () => wrap.scrollTo({ top: 0, behavior: "smooth" });
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    toTop();
  };
  // Held first: an earlier watch's stop clears the same leaf (PR 947 fix round 1 batch 2).
  holdOnBar(bar, "title", () => {
    io.disconnect();
    bar.removeAttribute(TITLE_OUT_ATTR);
    if (!leaf) return;
    leaf.removeEventListener("click", toTop);
    leaf.removeEventListener("keydown", onKey);
    leaf.removeAttribute("role");
    leaf.removeAttribute("tabindex");
    leaf.removeAttribute("title");
  });
  io.observe(h1);
  if (leaf) {
    // The wiki's language rides on «Mer»'s row (`barMarksHtml`).
    const lang = bar.querySelector<HTMLElement>(`.${PAGE_MARKS_CLASS}`)?.dataset.lang === "no" ? "no" : "en";
    leaf.setAttribute("role", "button");
    leaf.tabIndex = 0;
    leaf.title = HEAD_WORDS[lang].toTop;
    leaf.addEventListener("click", toTop);
    leaf.addEventListener("keydown", onKey);
  }
}

/** The trail's width row 1 keeps before the dates or Discuss take any of it;
 *  e2e/wiki-copy-path.spec.ts holds it above 120px from 760 to 1920px. */
const TRAIL_FLOOR_PX = 140;

/** What row 1 holds besides the trail, the switch and «Mer» (header follow-up):
 *  the dates and 💬 Discuss, kept on row 1 only while the trail keeps
 *  {@link TRAIL_FLOOR_PX}. Measured, since a date's width depends on its
 *  language and slots (from «i dag» to «opprettet 15.09 · jobbet med for 6
 *  dager siden · oppdatert for 3 dager siden», 434px; PR 947 fix round 1).
 *  `data-dates` is `all` (every slot), `one` (D8's one date) or `below` (the
 *  one date on row 2); `data-discuss` is `below` when Discuss goes to row 2
 *  too. The dates leave row 1 before Discuss does. Does nothing while the bar
 *  is not displayed. */
export function placeBarRow1(bar: HTMLElement): void {
  if (!bar.isConnected || bar.getClientRects().length === 0) return;
  const full = bar.querySelector<HTMLElement>(":scope > .wiki-bc-date");
  const one = bar.querySelector<HTMLElement>(":scope > .wiki-bc-date-one");
  const discuss = bar.querySelector<HTMLElement>(":scope > .wiki-bc-discuss");
  const width = (e: HTMLElement | null) => (e ? e.getBoundingClientRect().width : 0);
  // Both date forms laid out out of flow, to read their own widths.
  bar.dataset.dates = "measure";
  const fullW = width(full);
  const oneW = width(one);
  const discussW = width(discuss);
  const cs = getComputedStyle(bar);
  const gap = parseFloat(cs.columnGap) || 0;
  const content = bar.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  // Row 1's pinned items: everything before the break but the trail, the dates and Discuss.
  let pinned = 0;
  for (const c of Array.from(bar.children)) {
    if (c.classList.contains("wiki-bc-break")) break;
    if (c === full || c === one || c === discuss || c.classList.contains("wiki-bc-trail")) continue;
    const w = width(c as HTMLElement);
    if (w > 0) pinned += w + gap;
  }
  let room = content - TRAIL_FLOOR_PX - pinned;
  const discussUp = !discuss || room >= discussW + gap;
  if (discuss && discussUp) room -= discussW + gap;
  if (discussUp) delete bar.dataset.discuss;
  else bar.dataset.discuss = "below";
  if (!full && !one) delete bar.dataset.dates;
  else if (discussUp && full && fullW > 0 && room >= fullW + gap) bar.dataset.dates = "all";
  else if (discussUp && one && room >= oneW + gap) bar.dataset.dates = "one";
  else bar.dataset.dates = "below";
}

/** Keep {@link placeBarRow1} right as the bar's width changes (the window,
 *  the rail, the right pane), held on the bar like the other observers. It
 *  watches the bar's parent, the article pane, whose size the bar's height
 *  does not change: on the bar itself, placing row 1 resized what was
 *  observed and the browser raised "ResizeObserver loop completed with
 *  undelivered notifications" as a window error (PR 947 fix round 2). */
function watchBarRow1(bar: HTMLElement): void {
  if (typeof ResizeObserver === "undefined") return;
  const ro = new ResizeObserver(() => placeBarRow1(bar));
  ro.observe(bar.parentElement ?? bar);
  holdOnBar(bar, "row1", () => {
    ro.disconnect();
    delete bar.dataset.dates;
    delete bar.dataset.discuss;
  });
}

/** Wire «Mer»'s button in a freshly drawn bar (`m` reaches it through
 *  {@link toggleBarMore}). The bar has no lens until one is applied, and holds
 *  nothing from the page before. */
export function wireBarMore(bar: HTMLElement): void {
  releaseBar(bar);
  bar.removeAttribute(TITLE_OUT_ATTR);
  delete bar.dataset.lens;
  watchBarRow1(bar);
  const btn = bar.querySelector<HTMLButtonElement>(`#${MORE_BTN_ID}`);
  btn?.addEventListener("click", () => chooseBarMore(bar, btn.getAttribute("aria-expanded") !== "true"));
}

/** The header follows the lens: «Om siden» closed in Overview and open
 *  otherwise (open in graph mode), on every apply; «Mer» as the reader last
 *  left it in that lens ({@link storedMore}) when the lens changes
 *  (`data-lens`, gone on a new bar), left as it is on a re-apply; the effort
 *  card's ARBEIDET line says whether the card is open in that lens (D3). */
export function applyHeaderLens(
  articleRoot: ParentNode,
  bar: HTMLElement | null,
  lens: Lens,
  had: Element | null,
): void {
  // `had`: what had focus before the lens hid anything (`applyLens` reads it).
  // Placed once, after both halves.
  setAboutForLens(articleRoot, lens, false);
  syncHeadCardFold(articleRoot, lens);
  if (bar && bar.dataset.lens !== lens) {
    bar.dataset.lens = lens;
    setBarMore(bar, storedMore(lens), lens, false);
  }
  // The switch is mounted by now; it is one of row 1's pinned items.
  if (bar) placeBarRow1(bar);
  refocus(had, articleRoot, bar);
}

// ── Flags in the status line ──────────────────────────────────────────────

/** Whether a stale slot's current content belongs in the status line: the
 *  pill in every form of a changed page's check — warning, unchecked only
 *  (neutral) and settled (quiet), so it stays in one place while the reader
 *  works through it — or with fixes in review; only its zero form stays in the
 *  meta row. The tone, not the place, says whether it warns. The status-date
 *  line when late. */
function flagged(slot: Element): boolean {
  if (slot.id === "wikiStatusDate") return slot.querySelector('[data-status-date="late"]') !== null;
  const pill = slot.querySelector(".wiki-stale-pill");
  return !!pill && (!pill.classList.contains("none") || pill.classList.contains("settled") || pill.querySelector(".wiki-stale-pill-review") !== null);
}

/** Move the stale pill and the status-date line to the status line while they
 *  belong there ({@link flagged}), and back to the meta row otherwise, the pill before the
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
    /* Row 1 holds the trail, the dates, 💬 Discuss, the switch and «Mer» in
       every lens (header follow-up). placeBarRow1 measures what fits while
       the trail keeps 140px and writes data-dates / data-discuss: every slot,
       D8's one date (every slot in its title), or the one date and then
       Discuss on the row under it, ahead of the tools (\`order\` 1 on them
       and the tools, so their own order holds; «Mer»'s row stays last).
       Before it first runs every slot shows; applyHeaderLens runs it on an
       article page even with no ResizeObserver, so only an explainer then
       keeps every slot. */
    .wiki-bc-date, .wiki-bc-date-one { flex-shrink: 0; white-space: nowrap; }
    .wiki-bc-date-one { display: none; }
    .wiki-breadcrumb[data-dates="one"] > .wiki-bc-date,
    .wiki-breadcrumb[data-dates="below"] > .wiki-bc-date { display: none; }
    .wiki-breadcrumb[data-dates="one"] > .wiki-bc-date-one,
    .wiki-breadcrumb[data-dates="below"] > .wiki-bc-date-one { display: inline; }
    .wiki-breadcrumb[data-dates="below"] > .wiki-bc-date-one,
    .wiki-breadcrumb[data-discuss="below"] > .wiki-bc-discuss { order: 1; margin-top: 7px; }
    .wiki-breadcrumb[data-dates="below"] .wiki-bc-tools > *,
    .wiki-breadcrumb[data-discuss="below"] .wiki-bc-tools > * { order: 1; }
    /* placeBarRow1 reads both forms' own widths out of flow, then sets the state. */
    .wiki-breadcrumb[data-dates="measure"] > .wiki-bc-date,
    .wiki-breadcrumb[data-dates="measure"] > .wiki-bc-date-one { display: inline; position: absolute; visibility: hidden; }
    /* D7, in every lens since the header follow-up: the trail ends at the
       folder until the title has scrolled out of the pane (data-title-out,
       watchTitleLeaf), and the leaf is then the way back to the top. An
       explainer (no lens, so no rule hides it, and no watchTitleLeaf) keeps its
       leaf as plain text. */
    .wiki-breadcrumb[data-lens]:not([${TITLE_OUT_ATTR}]) .wiki-bc-cur,
    .wiki-breadcrumb[data-lens]:not([${TITLE_OUT_ATTR}]) .wiki-bc-sep:has(+ .wiki-bc-cur) { display: none; }
    .wiki-breadcrumb[${TITLE_OUT_ATTR}] .wiki-bc-cur[role="button"] { cursor: pointer; }
    .wiki-breadcrumb[${TITLE_OUT_ATTR}] .wiki-bc-cur[role="button"]:hover { text-decoration: underline dotted; text-underline-offset: 2px; }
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
    .wiki-legend-marks { flex: 1 0 100%; margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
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
    /* D6: the age and reason read as the state's own words, in muted ink, and
       wrap as text after the word: the state's items sit at its first line's
       top, the dot centred on that line (a long reason at 390 px centred the
       word between its lines, PR 941 fix round 1 batch 4). */
    .${SL_STATE_CLASS}:has(> .${SL_SINCE_CLASS}) { align-items: flex-start; }
    .${SL_STATE_CLASS}:has(> .${SL_SINCE_CLASS}) > .wiki-sl-dot { margin-top: calc(0.5lh - 4px); }
    .${SL_SINCE_CLASS} { display: inline; font-weight: 400; color: var(--text-muted); }
    .${SL_SINCE_CLASS} > * + * { margin-left: 6px; }
    /* A lifted late-status-date line already says the date is old: no age beside it. */
    .${STATUS_LINE_CLASS}:has(> .${SL_FLAGS_CLASS} [data-status-date="late"]) .${SL_AGE_CLASS} { display: none; }
    /* …and the reason, then first, takes no margin: the state's gap is its space. */
    .${STATUS_LINE_CLASS}:has(> .${SL_FLAGS_CLASS} [data-status-date="late"]) .${SL_REASON_CLASS} { margin-left: 0; }
    .${SL_LANE_SLOT_CLASS}, .${SL_FLAGS_CLASS}, .${FLAG_HOME_CLASS} { display: contents; }
    /* The twins: one chip and «+N», a unit that wraps as one. The title is
       cut at 32ch; the full text is the link's title. */
    .${SL_TWINS_CLASS} { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; position: relative; }
    .${SL_TWINS_CLASS}:empty { display: none; }
    .wiki-sl-twin {
      display: inline-flex; align-items: baseline; gap: 5px; min-width: 0; overflow: hidden; white-space: nowrap;
      padding: 2px 9px; border-radius: 999px; text-decoration: none;
      color: var(--accent-light); border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    }
    .wiki-sl-twin:hover, .wiki-sl-twin:focus-visible { color: var(--accent); border-color: var(--accent); }
    .wiki-sl-twin-wiki { color: var(--text-muted); white-space: nowrap; flex-shrink: 0; }
    .wiki-sl-twin-title { max-width: 32ch; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .wiki-sl-twin-more { flex-shrink: 0; }
    .wiki-sl-twin-more > summary {
      list-style: none; cursor: pointer; padding: 2px 7px; border-radius: 999px;
      color: var(--text-secondary); border: 1px solid var(--border-secondary);
    }
    .wiki-sl-twin-more > summary::-webkit-details-marker { display: none; }
    .wiki-sl-twin-more > summary:hover, .wiki-sl-twin-more[open] > summary { background: var(--tint-neutral); color: var(--text-primary); }
    .wiki-sl-twin-menu {
      position: absolute; z-index: 20; top: calc(100% + 4px); left: 0;
      /* max-content, so the max-width caps it: an auto width shrinks to the slot. */
      width: max-content; min-width: 240px; max-width: min(520px, calc(100vw - 16px));
      padding: 6px; border-radius: 8px; background: var(--bg-panel); border: 1px solid var(--border-primary);
      box-shadow: 0 6px 20px rgb(0 0 0 / 0.18); display: flex; flex-direction: column; gap: 2px;
    }
    .wiki-sl-twin-item { display: flex; align-items: baseline; gap: 5px; padding: 5px 8px; border-radius: 5px; text-decoration: none; color: var(--accent-light); }
    .wiki-sl-twin-item:hover, .wiki-sl-twin-item:focus-visible { background: var(--tint-neutral); color: var(--accent); }
    .wiki-sl-twin-item .wiki-sl-twin-title { max-width: none; white-space: normal; }
    .${ABOUT_BTN_CLASS} {
      padding: 3px 10px; border-radius: 999px; cursor: pointer; white-space: nowrap;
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
