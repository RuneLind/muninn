/**
 * The find palette's markup, key predicates and CSS — pure string building, so
 * `bun test` loads it. The DOM half is `wiki-find-palette.ts`; the ranking is
 * `wiki-find.ts`.
 */

import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { articleUrl, displayTitleOf } from "./wiki-filter.ts";
import { clock, slideAddress } from "./slide-picture.ts";
import type { SlideSearchAnswer } from "./slide-search-answer.ts";
import { FIND_SLIDES_IN_ALL, FIND_TABS, SLIDE_PARAM, findPiece, slideSearchHref, inFindTab, findSays, foldText, freeText, hasFindFilters, hasSlides, highlightFind, type DrawnPage, type DrawnResult, type DrawnRow, type DrawnSlide, type FindLast, type FindLists, type FindTab, type OwnPage } from "./wiki-find.ts";
import type {
  FindEverywhereResponse,
  FindEverywhereResult,
  MarkedSnippet,
} from "../../../wiki/find-everywhere.ts";

export const FIND_ID = "wikiFind";
export const FIND_SCRIM_ID = "wikiFindScrim";
export const FIND_INPUT_ID = "wikiFindInput";
export const FIND_LIST_ID = "wikiFindList";
/** The panel about the chosen row. */
export const FIND_SIDE_ID = "wikiFindSide";
/** The Everywhere section's container, inside the list. */
export const FIND_EVERY_ID = "wikiFindEvery";
/** The slides' container, inside the list. */
export const FIND_SLIDES_ID = "wikiFindSlides";
/** Outside the reader: how old the server's lists are, and the button that reads the wikis again. */
export const FIND_LISTS_ID = "wikiFindLists";
export const FIND_READ_ID = "wikiFindRead";
/** The header's button for the box, on every page that has it. */
export const NAV_FIND_ID = "navFind";

/** Is this a Mac? Decides whether ⌘K or Ctrl-K opens the palette: on a Mac
 *  Ctrl-K is the text fields' native delete-to-end-of-line and stays theirs. */
export function isMacPlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/** ⌘K on a Mac, Ctrl-K elsewhere — never both, never with Alt or Shift. */
export function isFindToggleKey(
  e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  mac: boolean,
): boolean {
  if (e.key !== "k" && e.key !== "K") return false;
  if (e.altKey || e.shiftKey) return false;
  return mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey;
}

const GLASS = '<svg class="wiki-find-glass" viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4.5 4.5"/></svg>';

/** The dialog shell; the list and the panel are filled per render. `anywhere` is the box outside the reader: it looks in
 *  all the wikis, and its foot says how old the server's lists are. Without `tabs` it has one wiki's pages to look in,
 *  as on the read slice. */
export function findPaletteHtml(anywhere = false, tabs = true): string {
  const w = frameWords(), k = w.findKeys, key = (keys: string[], what: string) => `<span>${keys.map((x) => `<kbd>${x}</kbd>`).join("")} ${what}</span>`;
  return (
    `<div class="wiki-find" id="${FIND_ID}" role="dialog" aria-modal="true" aria-label="${w.find}" tabindex="-1">` +
    `<div class="wiki-find-head">${GLASS}<input class="wiki-find-input" id="${FIND_INPUT_ID}" type="text" role="combobox" aria-expanded="true" ` +
    `aria-controls="${FIND_LIST_ID}" aria-autocomplete="list" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" ` +
    `aria-label="${w.find}" placeholder="${esc(w.findPlaceholder)}">` +
    // Shown on a phone only, where the box fills the screen and there is no Escape.
    `<button type="button" class="wiki-find-close" data-find-close aria-label="${w.close}">✕</button></div>` +
    (tabs ? `<div class="wiki-find-tabs" role="group" aria-label="${w.findTabs}">${FIND_TABS.map((t) => `<button type="button" data-find-tab="${t}" aria-pressed="${t === "all"}">${t === "own" ? "Muninn" : w.findTab[t]}</button>`).join("")}</div>` : "") +
    `<div class="wiki-find-mid"><div class="wiki-find-list" id="${FIND_LIST_ID}" role="listbox" aria-label="${w.findResults}"></div>` +
    `<aside class="wiki-find-side" id="${FIND_SIDE_ID}"></aside></div>` +
    `<div class="wiki-find-foot"><span class="wiki-find-keys">${key(["↑", "↓"], k.choose)}${key(["Enter"], k.open)}${key(["⌘", "Enter"], k.newTab)}${tabs ? key(["Tab"], k.tabs) : ""}${key(["Esc"], k.close)}</span>` +
    (anywhere ? `<span class="wiki-find-lists" id="${FIND_LISTS_ID}" role="status"></span><button type="button" class="wiki-find-read" id="${FIND_READ_ID}" hidden>Read them again</button>` : "") +
    `</div>` +
    `</div>`
  );
}

export const FIND_ANYWHERE_UNREAD = "Muninn does not answer. ";
export const FIND_BOX_LOST = "The rest of the box did not come. Enter tries once more. Muninn's own pages:";
export const FIND_ANYWHERE_FAILED = "Muninn does not answer. Its own pages are still found.";

const clockText = (d: Date): string => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** The foot's line about the server's lists: when the oldest was read, and what is being done about it. */
export function findListsText(l: FindLists, now: number): string {
  const out: string[] = [];
  if (l.at !== null) {
    const at = new Date(l.at), today = at.toDateString() === new Date(now).toDateString();
    out.push(`Lists from ${today ? "" : `${at.getDate()}.${at.getMonth() + 1}. `}${clockText(at)}`);
  }
  if (l.loading.length) out.push(`reading ${l.loading.join(", ")} for the first time`);
  else if (l.reading) out.push("reading them again");
  if (l.missing.length) out.push(`cannot read ${l.missing.join(", ")}`);
  return out.join(" · ");
}

const TONES: Readonly<Record<string, string>> = { source: "info", plan: "warning", entity: "cyan", concept: "accent", flow: "accent", integration: "accent", subsystem: "accent", repo: "accent" };
/** A page's kind as a coloured label; the kinds that report something share one colour. */
const REPORTS: ReadonlySet<string> = new Set(["analysis", "archive", "blog", "explainer", "handover", "report", "review"]);
const kindHtml = (type: string, word: string, lang = ""): string =>
  `<span class="wiki-find-type ${TONES[type] ?? (REPORTS.has(type) ? "success" : "plain")}"${lang}>${esc(word.charAt(0).toUpperCase() + word.slice(1))}</span>`;
/** Another wiki's page has the built-in word, in English: this wiki may have words of its own for its kinds. */
const pageKindHtml = (type: string, foreign: boolean): string => (foreign ? kindHtml(type, type, ' lang="en"') : kindHtml(type, frameWords().type(type)));
const placeHtml = (word: string): string => `<span class="wiki-find-type place">${esc(word)}</span>`;

const STATE_TONES: Readonly<Record<string, string>> = { "in-flight": "warning", ready: "warning", shipped: "success", blocked: "error", proposed: "info" };
const stateHtml = (p: DrawnPage): string =>
  p.culled
    ? `<span class="wiki-find-state">${frameWords().findRetired}</span>`
    : p.status
      ? `<span class="wiki-find-state ${STATE_TONES[p.status] ?? ""}">${esc(frameWords().state(p.status).replace("-", " "))}</span>`
      : "";

function dayText(ms: number, long: boolean, now = new Date()): string {
  const d = new Date(ms), locale = frameWords().locale === "nb-NO" ? "nb-NO" : "en-GB";
  if (long) return d.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
  return d.toLocaleDateString(locale, d.getFullYear() === now.getFullYear() ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" });
}

/** One row. `at` is its place among all the rows, and `attrs` what tells its page apart. */
function rowHtml(at: number, active: boolean, cls: string, attrs: string, href: string, kind: string, title: string, why: string, meta: string): string {
  return (
    `<a class="wiki-find-row${cls}${active ? " active" : ""}" id="${findRowId(at)}" role="option" tabindex="-1" ` +
    `aria-selected="${active}" data-find-row="${at}" ${attrs}href="${esc(href)}">${kind}` +
    `<span class="wiki-find-text"><span class="wiki-find-title">${title}</span>${why ? `<span class="wiki-find-why">${why}</span>` : ""}</span>` +
    (meta ? `<span class="wiki-find-meta">${meta}</span>` : "") +
    `</a>`
  );
}

const headHtml = (text: string): string => `<div class="wiki-find-group" role="presentation">${esc(text)}</div>`;

const wordsOf = (query: string): string[] => query.trim().split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());

/** Muninn's own pages and shortcuts to places on them, numbered from `start`. */
export function findOwnHtml(pages: readonly OwnPage[], query: string, active: number, start = 0, go = false): string {
  const w = frameWords();
  return pages
    .map((p, i) => rowHtml(start + i, start + i === active, go ? " wiki-find-go-row" : " wiki-find-own-row", "", p.href, placeHtml(go ? w.findGoTo : "Muninn"), go ? esc(p.label) : highlightFind(p.label, wordsOf(query)), "", ""))
    .join("");
}

/** What was opened last from the box, numbered from 0. */
export function findLastHtml(rows: readonly FindLast[], active: number, hrefFor: (page: DrawnPage) => string, self: string): string {
  if (!rows.length) return "";
  return headHtml(frameWords().findLast) + rows.map((r, i) => ("own" in r ? findOwnHtml([r.own], "", active, i) : "slide" in r ? slideRowHtml(r.slide, [], i, i === active) : pageRowHtml(r.page, [], [], i, i === active, hrefFor(r.page), self))).join("");
}

export const findGoHtml = (pages: readonly OwnPage[], active: number, start: number, further: boolean): string =>
  pages.length ? headHtml(further ? frameWords().findFurther : frameWords().findGoTo) + findOwnHtml(pages, "", active, start, true) : "";

/** Shortcuts to places on muninn's own pages, for a box with nothing typed. Only where the page is served. */
export function findGoPages(own: readonly OwnPage[], at: { wiki: string; bot: string; today: string }): OwnPage[] {
  const w = frameWords(), has = (path: string) => own.some((p) => p.href.split("?")[0] === path);
  return [
    ...(own.some((p) => p.href === "/" && p.label === "Today") ? [{ href: `/?day=${at.today}`, label: w.findToday, what: w.findTodayWhat }] : []),
    ...(has("/wiki/gardener") ? [{ href: "/wiki/gardener", label: w.findDrafts, what: w.findDraftsWhat }] : []),
    ...(at.wiki && own.length ? [{ href: `/wiki?wiki=${encodeURIComponent(at.wiki)}`, label: w.findWaits(at.wiki), what: w.findWaitsWhat }] : []),
    ...(has("/chat") ? [{ href: at.bot ? `/chat?bot=${encodeURIComponent(at.bot)}` : "/chat", label: w.findChat(at.bot), what: w.findChatWhat }] : []),
  ];
}

/** The rest of the slides when there are `more`, and the search in the texts, for the free words of what is typed. */
export function findFurther(own: readonly OwnPage[], query: string, more = false): OwnPage[] {
  const words = freeText(query), w = frameWords();
  return [
    ...(words && more ? [{ href: slideSearchHref(words), label: w.findSlidesAll(words), what: w.findSlidesAllWhat }] : []),
    ...(words && own.some((p) => p.href === "/search") ? [{ href: `/search?q=${encodeURIComponent(words)}`, label: w.findTexts(words), what: w.findTextsWhat }] : []),
  ];
}

export const findRowId = (i: number): string => `wikiFindRow-${i}`;

/** The list before the reader's listing has arrived. */
export function findLoadingHtml(): string {
  return `<div class="wiki-find-empty">${frameWords().findLoading}</div>`;
}

/** The list when the boot request for the listing failed. */
export function findFailedHtml(): string {
  return `<div class="wiki-find-empty">${frameWords().findFailed}</div>`;
}

/**
 * The result list. `hrefFor` gives each row a real link (a middle click opens
 * it in a new tab). The rows are numbered from `start`; `self` is the open
 * wiki, whose name its rows do not carry.
 */
export function findListHtml(result: DrawnResult, query: string, active: number, hrefFor: (page: DrawnPage) => string, start = 0, self = ""): string {
  if (!query.trim()) return "";
  if (!result.groups.length) return `<div class="wiki-find-empty">${frameWords().noMatch("some")}</div>`;
  let html = "", i = start, full = false, parted = false;
  for (const r of result.groups.flatMap((g) => g.rows)) {
    if (r.partial && !parted) {
      parted = true;
      if (full) html += headHtml(frameWords().findPartials);
    }
    full ||= !r.partial;
    html += findRowHtml(r, result.terms, i, i === active, hrefFor(r.page), self);
    i++;
  }
  const more = findMoreText(result);
  if (more) html += `<div class="wiki-find-more">${esc(more)}</div>`;
  return html;
}

/** The footer for rows past the row cap. At `FIND_ROWS_MAX`, the palette's
 *  only limit, only full rows are ever hidden: a partial band exists only
 *  beside fewer than `PARTIAL_BAND_MAX_FULL` full rows and holds at most
 *  `PARTIAL_BAND_MAX`, which fits under it (pinned by a test). So a hidden row
 *  hit every word, and another word can drop it. */
export function findMoreText(result: Pick<DrawnResult, "groups" | "total">): string {
  const hidden = result.total - result.groups.reduce((n, g) => n + g.rows.length, 0);
  return hidden > 0 ? frameWords().findMore(hidden) : "";
}

const quoted = (words: readonly string[]): string => words.map((w) => `«${esc(w)}»`).join(", ");

function findRowHtml(r: DrawnRow, words: readonly string[], i: number, active: boolean, href: string, self: string): string {
  return pageRowHtml(r.page, r.terms, words.filter((w) => !r.terms.includes(w)), i, active, href, self, { piece: r.piece });
}

/** Where the words stand that the title does not hold: the first of its other names, its series, what it is about, its
 *  tags and its file that holds one. */
function whyHtml(p: DrawnPage, terms: readonly string[], piece?: string): string {
  const w = frameWords(), rest = terms.filter((t) => !findSays(displayTitleOf(p), t));
  if (!rest.length) return "";
  const holds = (x: string | undefined) => rest.some((t) => findSays(x, t)), mark = (x: string) => highlightFind(x, terms);
  const alias = p.aliases?.find(holds);
  if (alias) return w.findAlias(mark(alias));
  if (holds(p.series?.label)) return w.findSeries(mark(p.series!.label));
  for (const text of [p.about, p.note, piece]) if (holds(text)) return mark(findPiece(text!, rest));
  const tags = p.tags?.filter(holds).slice(0, 3) ?? [];
  if (tags.length) return w.findTagged(mark(tags.join(", ")));
  return holds(p.relPath) ? w.findFile(mark(p.relPath)) : "";
}

function pageRowHtml(p: DrawnPage, terms: readonly string[], missing: readonly string[], i: number, active: boolean, href: string, self: string, more: { cls?: string; why?: string; piece?: string; foreign?: boolean } = {}): string {
  const why = [
    missing.length ? `<span class="wiki-find-partial">${frameWords().findPartial(quoted(missing))}</span>` : "",
    p.replacedBy ? `<span class="wiki-find-note">${esc(frameWords().findSuperseded(p.replacedBy))}</span>` : "",
    more.why ?? whyHtml(p, terms, more.piece),
  ].filter(Boolean).join(" · ");
  const meta =
    stateHtml(p) +
    (p.wiki && p.wiki !== self ? `<span class="wiki-find-wiki">${esc(p.wiki)}</span>` : "") +
    (p.day ? `<span class="wiki-find-day">${dayText(p.day.ms, false)}</span>` : "");
  return rowHtml(i, active, more.cls ?? "", `${p.wiki ? `data-wiki="${esc(p.wiki)}" ` : ""}data-relpath="${esc(p.relPath)}" `, href, pageKindHtml(p.type, more.foreign ?? (!!self && !!p.wiki && p.wiki !== self)), highlightFind(displayTitleOf(p), terms), why, meta);
}

/** What the panel tells: about a page (`elsewhere`: of a wiki the box's filters do not look in), or one of muninn's own or a shortcut, or a slide. */
export type FindSide = { page: DrawnPage; terms: readonly string[]; found?: FindEverywhereResult; inSeries: number | null; foreign?: boolean; elsewhere?: boolean } | { own: OwnPage; go: boolean } | { slide: DrawnSlide; words: readonly string[] };

export function findSideHtml(s: FindSide | null): string {
  if (!s) return "";
  const w = frameWords();
  if ("own" in s) return `<div class="wiki-find-side-top">${placeHtml(s.go ? w.findGoTo : "Muninn")}</div><h3>${esc(s.own.label)}</h3>${s.own.what ? `<p>${esc(s.own.what.charAt(0).toUpperCase() + s.own.what.slice(1))}</p>` : ""}`;
  if ("slide" in s) {
    const { slide, words } = s;
    return (
      `<img alt="" src="${esc(slideAddress(slide))}"><div class="wiki-find-side-top">${slideLabel()}${slide.page ? `<span>${esc(slide.page.wiki)}</span>` : ""}</div>` +
      `<h3>${esc(slide.title)}</h3>${slide.says ? `<p>${highlightFind(slide.says, words)}</p>` : ""}<ul><li>${esc(w.findSlideAt(clock(slide.second)))}</li></ul>`
    );
  }
  const { page: p, terms, found } = s;
  const facts = [
    p.day ? esc(w.findDay(p.day.kind, dayText(p.day.ms, true))) : "",
    p.links ? esc(w.findLinks(p.links)) : "",
    p.series && s.elsewhere ? esc(w.findInSeries(p.series.label)) : p.series ? `<button type="button" class="wiki-find-chip" data-find-chip="${esc(p.series.token)}" title="${esc(w.findChip(s.inSeries))}">${esc(w.findInSeries(p.series.label))}</button>` : "",
    p.waits ? esc(w.findWaiting(p.waits)) : "",
    p.replacedBy ? esc(w.findSuperseded(p.replacedBy)) : "",
    // In English, as the section they come from.
    ...(found?.legs.sessions ?? []).slice(0, 2).map((x) => `<span lang="en">${esc(x.title ? `from the session «${x.title}»` : "from a session about this")}</span>`),
  ].filter(Boolean);
  return (
    `<div class="wiki-find-side-top">${pageKindHtml(p.type, !!s.foreign)}${p.wiki ? `<span>${esc(p.wiki)}</span>` : ""}${stateHtml(p)}</div>` +
    `<h3>${highlightFind(displayTitleOf(p), [])}</h3>` +
    (p.about ? `<p>${highlightFind(p.about, terms)}</p>` : "") +
    (p.aliases?.length ? `<p class="wiki-find-side-also">${w.findAlias(highlightFind(p.aliases.slice(0, 4).join(", "), terms)).replace(/^./, (c) => c.toUpperCase())}</p>` : "") +
    (facts.length ? `<ul>${facts.map((f) => `<li>${f}</li>`).join("")}</ul>` : "")
  );
}

// ── Slides (`GET /api/slides/search`) ────────────────────────────────────

/** The fetch's state, keyed on the free text as Everywhere's is. */
export type FindSlidesState = { key: string; status: "pending" | "failed" } | { key: string; status: "done"; slides: DrawnSlide[]; videos: number };

/** What the slides are asked for, or null. A filter is about pages, so only the Slides tab looks past one. */
export function slidesPlan(query: string, tab: FindTab): string | null {
  if (!hasSlides(tab) || (tab === "all" && hasFindFilters(query))) return null;
  const words = freeText(query);
  return Array.from(words).length >= FIND_EVERY_MIN_CHARS ? words : null;
}

export function drawnSlides({ hits }: SlideSearchAnswer, words: string): DrawnSlide[] {
  return hits.map(({ src, id, second, title, line, around, page }) => {
    const at = page?.wiki ? { wiki: page.wiki, relPath: page.relPath } : undefined;
    const href = at ? `${everywhereHref(at.wiki, at.relPath)}&${SLIDE_PARAM}=${second}` : slideSearchHref(words);
    return { src, id, second, title, says: around ?? line, href, ...(at && { page: at }) };
  });
}

/** Those on screen. */
export const shownSlides = (s: FindSlidesState | null, tab: FindTab): DrawnSlide[] => (hasSlides(tab) && s?.status === "done" ? s.slides.slice(0, tab === "slides" ? undefined : FIND_SLIDES_IN_ALL) : []);

/** The words to mark on a slide, as `highlightFind` compares them: without the signs around a word, but `c++` is not every `c`. */
export const slideWords = (query: string): string[] =>
  freeText(query).split(" ").map((w) => (w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").match(/../) ?? { input: /[\p{L}\p{N}]/u.test(w) ? w : "" }).input!).filter(Boolean).map(foldText);

const slideLabel = (): string => `<span class="wiki-find-type slide">${esc(frameWords().findSlide)}</span>`;

function slideRowHtml(s: DrawnSlide, words: readonly string[], i: number, active: boolean): string {
  const says = s.says ? highlightFind(findPiece(s.says, words), words) : "";
  return rowHtml(i, active, " wiki-find-slide-row", "", s.href, `${slideLabel()}<img alt="" loading="lazy" src="${esc(slideAddress(s))}">`, esc(s.title), [clock(s.second), says].filter(Boolean).join(" · "), "");
}

/** The slides, numbered from `start`. All says nothing when there are none. */
export function findSlidesHtml(state: FindSlidesState | null, tab: FindTab, query: string, start: number, active: number): string {
  const w = frameWords(), note = (text: string) => `<div class="wiki-find-empty">${esc(text)}</div>`;
  if (!hasSlides(tab)) return "";
  if (!state) return tab === "slides" ? note(w.findSlidesEmpty) : "";
  if (state.status !== "done") {
    const text = state.status === "pending" ? w.findSlidesReading : w.findSlidesFailed;
    return tab === "slides" ? note(text) : headHtml(text);
  }
  if (!state.slides.length) return tab === "slides" ? note(w.findSlidesNone) : "";
  const words = slideWords(query);
  return headHtml(w.findSlides(state.videos)) + shownSlides(state, tab).map((s, i) => slideRowHtml(s, words, start + i, start + i === active)).join("");
}

// ── Everywhere (`GET /api/wiki/find-everywhere`) ─────────────────────────

/** The Everywhere fetch's state, keyed on the free text it was asked for
 *  (`freeText`): an edit that keeps the free text keeps the state. */
export type FindEverywhereState =
  | { key: string; status: "pending" }
  | { key: string; status: "failed" }
  | { key: string; status: "done"; data: FindEverywhereResponse };

/** Free text shorter than this (code points) asks only the local listing. */
export const FIND_EVERY_MIN_CHARS = 3;

/** What the Everywhere section does for a query. */
export type FindEverywherePlan =
  | { kind: "off" }
  | { kind: "filtered" }
  | { kind: "fetch"; key: string };

/**
 * The plan for a query: `off` when the route is not served or the free text
 * is too short, `filtered` when a filter token narrows this wiki (filters mean
 * "this wiki"; the section says so in one line), else `fetch` keyed on the
 * free text — the key a refetch is decided on.
 */
export function everywherePlan(query: string, served: boolean): FindEverywherePlan {
  if (!served) return { kind: "off" };
  if (hasFindFilters(query)) return { kind: "filtered" };
  const key = freeText(query);
  return Array.from(key).length >= FIND_EVERY_MIN_CHARS ? { kind: "fetch", key } : { kind: "off" };
}

/** What the section paints: the plan, joined with the fetch state for its key. */
export type FindEverywhereView =
  | { kind: "filtered" }
  | { kind: "pending" }
  | { kind: "failed" }
  | { kind: "done"; data: FindEverywhereResponse };

export function everywhereView(
  plan: FindEverywherePlan,
  state: FindEverywhereState | null,
): FindEverywhereView | null {
  if (plan.kind === "off") return null;
  if (plan.kind === "filtered") return { kind: "filtered" };
  // Nothing asked yet (an IME composition still open): no section at all.
  if (!state) return null;
  // A pending state is a fetch scheduled for its key. A settled state for
  // another key means no fetch is scheduled yet (an IME composition still
  // open): the last answer stays on screen.
  if (state.status === "pending") return { kind: "pending" };
  return state.status === "failed" ? { kind: "failed" } : { kind: "done", data: state.data };
}

export const FIND_EVERY_FILTERED_NOTE = "Everywhere is off while a filter narrows this wiki.";
export const FIND_ANYWHERE_FILTERED_NOTE = "Everywhere is off while a filter narrows the list.";

/** The reader URL of a page in any wiki. */
export function everywhereHref(wiki: string, relPath: string): string {
  return articleUrl(wiki, "relPath", relPath, "");
}

/** What a page is known by where several wikis meet: two of them can have the same path. */
export const findPageKey = (wiki: string, relPath: string): string => `${wiki}\u0000${relPath}`;

/** A page found everywhere, with what the lists know of it. */
export type FoundPage = FindEverywhereResult & { page?: DrawnPage };
export const pageFound = (r: FoundPage): DrawnPage => r.page ?? { title: r.title, type: r.type, relPath: r.relPath, wiki: r.wiki };

/** The Everywhere rows: fused rows of the tab not already shown by name (`shown` holds {@link findPageKey}s). */
export function everywhereRows(data: FindEverywhereResponse, shown: ReadonlySet<string>, tab: FindTab = "all"): FoundPage[] {
  return data.results.filter((r) => inFindTab(r.type, tab) && !shown.has(findPageKey(r.wiki, r.relPath)));
}

/** Fused rows by {@link findPageKey}: the reasons a row found by name gets. */
export function localReasons(data: FindEverywhereResponse): Map<string, FindEverywhereResult> {
  return new Map(data.results.map((r) => [findPageKey(r.wiki, r.relPath), r]));
}

/** Escape a marked snippet and wrap its spans in `<mark>`. */
export function markedSnippetHtml(s: MarkedSnippet): string {
  let out = "";
  let at = 0;
  for (const [a, b] of [...s.marks].sort((x, y) => x[0] - y[0])) {
    if (a < at || b <= a) continue;
    out += esc(s.text.slice(at, a)) + `<mark>${esc(s.text.slice(a, b))}</mark>`;
    at = b;
  }
  return out + esc(s.text.slice(at));
}

/**
 * Everything that makes the answer partial, as one quiet line: each leg that
 * failed (with its label — `timeout`, `unreachable`, `HTTP 503`…) or is not
 * configured, each wiki whose index was skipped, and a query cut by the cap.
 */
export function findDegradeNote(data: FindEverywhereResponse): string {
  const out: string[] = [];
  const names = { text: "text search", huginn: "huginn", sessions: "session search" } as const;
  for (const leg of ["text", "huginn", "sessions"] as const) {
    const st = data.sources[leg];
    if (st.status === "error") out.push(`${names[leg]}: ${st.error ?? "failed"}`);
    else if (st.status === "unconfigured") out.push(`${names[leg]}: ${st.error ?? "not configured"}`);
    else if (st.status === "skipped" && st.error !== "query too short") out.push(`${names[leg]}: ${st.error ?? "skipped"}`);
  }
  for (const s of data.sources.indexes?.skipped ?? []) out.push(`${s.wiki || "default"} index: ${s.error}`);
  for (const s of data.sources.indexes?.stale ?? []) out.push(`${s.wiki || "default"} index: stale`);
  if (data.sources.query?.truncated) out.push("query shortened");
  return out.length ? `Partial results — ${out.join(" · ")}.` : "";
}

/**
 * The Everywhere section. Rows continue the local rows' numbering from
 * `start`, so one `active` index walks both sections.
 */
export function findEverywhereHtml(
  view: FindEverywhereView | null,
  rows: readonly FoundPage[],
  start: number,
  active: number,
  self = "",
  filteredNote = FIND_EVERY_FILTERED_NOTE,
): string {
  if (!view) return "";
  // The section's own words are in English. Its rows are in the wiki's language, as all rows.
  const head = `<div class="wiki-find-group wiki-find-every-head" role="presentation" lang="en">Everywhere</div>`;
  const noteLine = (text: string, attr = "") => `<div class="wiki-find-every-note" lang="en"${attr}>${esc(text)}</div>`;
  if (view.kind === "filtered") return head + noteLine(filteredNote, " data-find-filtered");
  if (view.kind === "pending") return head + noteLine("Searching everywhere…");
  if (view.kind === "failed") return head + noteLine("Couldn't search everywhere.");
  const note = findDegradeNote(view.data);
  const noteHtml = note ? noteLine(note, " data-find-degrade") : "";
  // Under rows found by name an empty section says nothing.
  if (!rows.length && start > 0) return note ? head + noteHtml : "";
  if (!rows.length) return head + noteHtml + noteLine("Nothing more in other wikis or sessions.");
  let html = head;
  rows.forEach((r, j) => {
    const i = start + j;
    const on = i === active;
    const snippet = r.legs.sessions?.[0]?.snippet.text
      ? markedSnippetHtml(r.legs.sessions[0].snippet)
      : r.legs.huginn?.snippet
        ? esc(r.legs.huginn.snippet)
        : "";
    html += pageRowHtml(pageFound(r), [], [], i, on, everywhereHref(r.wiki, r.relPath), self, { cls: " wiki-find-every-row", foreign: true, why: snippet ? `<span class="wiki-find-snippet">${snippet}</span>` : "" });
  });
  return html + noteHtml;
}

/** The ground, the box and its field. Every page outside the reader has these in its header's small piece
 *  (`find-box.ts`), so the empty box is whole before the rest has come. Semantic tokens only, so both themes follow
 *  the palette. Closed is REMOVED from the DOM — never opacity/visibility, which keep client rects and would leave
 *  `modalOpen` true. */
export function findFrameStyles(): string {
  return `
    .wiki-find-scrim {
      position: fixed; inset: 0; z-index: 70; background: color-mix(in srgb, #000 38%, transparent);
      display: flex; justify-content: center; align-items: flex-start; padding: min(11vh, 96px) 20px 20px;
    }
    .wiki-find {
      width: min(940px, 100%); height: min(600px, 78vh); display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto;
      background: var(--bg-panel); color: var(--text-secondary); font-size: 14px; line-height: 1.4; text-align: left;
      border: 1px solid var(--border-secondary); border-radius: 14px;
      box-shadow: 0 24px 70px rgba(0, 0, 0, 0.45); outline: none; overflow: hidden;
    }
    .wiki-find:not(:has(.wiki-find-tabs)) { grid-template-rows: auto minmax(0, 1fr) auto; }
    .wiki-find * { box-sizing: border-box; }
    .wiki-find-head { display: flex; align-items: center; gap: 12px; padding: 0 18px; color: var(--text-muted); border-bottom: 1px solid var(--border-primary); }
    .wiki-find-glass { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
    .wiki-find-input {
      flex: 1; min-width: 0; height: 56px; margin: 0; padding: 0; border: none; border-radius: 0; box-shadow: none;
      background: none; color: var(--text-primary); font: inherit; font-size: 19px; line-height: 1.2; outline: none;
    }
    .wiki-find-input::placeholder { color: var(--text-muted); opacity: 1; }
    .wiki-find-close { display: none; }
    .wiki-find-tabs { display: flex; gap: 4px; padding: 8px 14px; border-bottom: 1px solid var(--border-primary); overflow-x: auto; scrollbar-width: none; }
    .wiki-find-tabs button {
      flex: none; padding: 7px 11px; border: none; border-radius: 999px; background: none; color: var(--text-muted);
      font: inherit; font-weight: 500; font-size: 13px; line-height: 1; white-space: nowrap; cursor: pointer;
    }
    .wiki-find-tabs button:hover { color: var(--text-primary); background: var(--bg-hover); }
    .wiki-find-tabs button[aria-pressed="true"] { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--text-primary); font-weight: 600; }
    .wiki-find-mid { display: grid; grid-template-columns: minmax(0, 1fr) 312px; min-height: 0; }
    .wiki-find-list { overflow-y: auto; overscroll-behavior: contain; min-height: 0; padding: 6px 8px 14px; }
    .wiki-find-side { overflow-y: auto; overscroll-behavior: contain; min-height: 0; padding: 16px; border-left: 1px solid var(--border-primary); background: var(--bg-page); }
    .wiki-find-empty, .wiki-find-more { padding: 12px 10px; font-size: 13px; color: var(--text-muted); }
    .wiki-find-foot {
      display: flex; align-items: center; gap: 4px 12px; padding: 7px 18px; min-height: 38px; font-size: 12px; color: var(--text-muted);
      border-top: 1px solid var(--border-primary); white-space: nowrap;
    }
    .wiki-find-keys { display: flex; gap: 18px; min-width: 0; overflow: hidden; }
    .wiki-find-keys kbd {
      display: inline-block; margin-right: 3px; padding: 3px 5px; border: 1px solid var(--border-secondary); border-radius: 4px; box-shadow: none;
      background: var(--bg-surface); color: var(--text-secondary); font: inherit; font-weight: 500; font-size: 11px; line-height: 1;
    }
    @media (max-width: 860.98px) and (min-width: 701px) { .wiki-find-mid { grid-template-columns: minmax(0, 1fr) 240px; } }
    /* On a phone the box fills the screen. An iPhone zooms in on a field with letters under 16 px. */
    @media (max-width: 700.98px) {
      .wiki-find-scrim { padding: 0; }
      .wiki-find { width: 100%; height: 100dvh; border: none; border-radius: 0; }
      .wiki-find-head { padding: 0 0 0 14px; }
      .wiki-find-input { height: 52px; font-size: 18px; }
      .wiki-find-close { display: block; flex: none; width: 48px; min-height: 48px; border: none; background: none; color: var(--text-secondary); font-size: 16px; }
      .wiki-find-tabs { padding: 4px 10px; }
      .wiki-find-tabs button { min-height: 44px; font-size: 14px; }
      .wiki-find-mid { grid-template-columns: minmax(0, 1fr); }
      .wiki-find-side, .wiki-find-keys { display: none; }
      .wiki-find-foot:not(:has(.wiki-find-lists)) { display: none; }
    }
`;
}

/** The rows, the panel and the foot's button. */
export function findRowStyles(): string {
  return `
    /* The rows still belong to the letters before. */
    .wiki-find-names.waiting { opacity: 0.55; }
    .wiki-find-group { padding: 13px 10px 5px; font-size: 12px; font-weight: 600; color: var(--text-muted); }
    .wiki-find-list > .wiki-find-group:first-child { padding-top: 6px; }
    .wiki-find-row {
      display: grid; grid-template-columns: 84px minmax(0, 1fr) auto; align-items: center; gap: 0 10px; min-height: 38px; padding: 6px 10px;
      border-radius: 8px; color: inherit; text-decoration: none; cursor: pointer; scroll-margin: 8px 0;
    }
    .wiki-find-row.active { background: color-mix(in srgb, var(--accent) 15%, transparent); }
    .wiki-find-row:focus-visible, .wiki-find :is(button):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .wiki-find-type {
      justify-self: start; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      padding: 5px 7px; border-radius: 5px; font-size: 11px; font-weight: 600; line-height: 1; background: var(--tint-neutral); color: var(--text-secondary);
    }
    .wiki-find-type.info { background: var(--tint-info); color: var(--ink-info); }
    .wiki-find-type.cyan { background: var(--tint-cyan); color: var(--ink-cyan); }
    .wiki-find-type.warning { background: var(--tint-warning); color: var(--ink-warning); }
    .wiki-find-type.success { background: var(--tint-success); color: var(--ink-success); }
    .wiki-find-type.accent { background: color-mix(in srgb, var(--accent) 17%, transparent); color: var(--ink-accent); }
    .wiki-find-type.slide { background: var(--text-primary); color: var(--bg-panel); }
    .wiki-find-slide-row { grid-template-columns: 84px 72px minmax(0, 1fr); }
    .wiki-find-slide-row img { display: block; width: 72px; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 4px; background: var(--bg-inset); }
    .wiki-find-type.place { background: none; box-shadow: inset 0 0 0 1px var(--border-secondary); }
    .wiki-find-text { min-width: 0; }
    .wiki-find-title, .wiki-find-why { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-find-title { font-weight: 500; color: var(--text-primary); }
    .wiki-find-why { margin-top: 1px; font-size: 12px; color: var(--text-muted); }
    .wiki-find mark {
      background: none; color: inherit; font-weight: 700;
      text-decoration: underline; text-decoration-color: var(--accent); text-decoration-thickness: 2px; text-underline-offset: 3px;
    }
    .wiki-find-wiki { max-width: 18ch; overflow: hidden; text-overflow: ellipsis; }
    .wiki-find-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--text-muted); white-space: nowrap; }
    .wiki-find-day { min-width: 46px; text-align: right; }
    .wiki-find-state.warning { color: var(--ink-warning); }
    .wiki-find-state.success { color: var(--ink-success); }
    .wiki-find-state.error { color: var(--ink-error); }
    .wiki-find-state.info { color: var(--ink-info); }
    .wiki-find-every-note { padding: 4px 10px 8px; font-size: 12px; color: var(--text-muted); }
    .wiki-find-side-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 9px; font-size: 12px; color: var(--text-muted); }
    .wiki-find-side img {
      display: block; width: 100%; margin-bottom: 14px; aspect-ratio: 16 / 9; object-fit: cover; object-position: top;
      border: 1px solid var(--border-secondary); border-radius: 8px; background: var(--bg-inset);
    }
    .wiki-find-side h3 {
      margin: 11px 0 8px; padding: 0; border: none; font: 700 18px/1.25 ui-serif, "New York", Georgia, "Times New Roman", serif;
      color: var(--text-primary); text-wrap: balance; overflow-wrap: anywhere;
    }
    .wiki-find-side p { margin: 0 0 12px; font-size: 14px; line-height: 1.5; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-find-side .wiki-find-side-also { font-size: 13px; color: var(--text-muted); }
    .wiki-find-side ul { list-style: none; margin: 0; padding: 10px 0 0; border-top: 1px solid var(--border-primary); font-size: 12px; line-height: 1.7; color: var(--text-muted); }
    .wiki-find-side li { margin: 0; overflow-wrap: anywhere; }
    .wiki-find-chip { padding: 0; border: none; background: none; color: inherit; font: inherit; text-align: left; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
    .wiki-find-chip:hover { color: var(--text-primary); }
    .wiki-find-lists { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .wiki-find-read {
      flex: none; font: inherit; padding: 2px 6px; border: none; border-radius: 6px; background: none;
      color: var(--text-secondary); text-decoration: underline; cursor: pointer;
    }
    .wiki-find-read:hover { background: var(--bg-hover); }
    @media (max-width: 860.98px) and (min-width: 701px) { .wiki-find-state, .wiki-find-wiki { display: none; } .wiki-find-side .wiki-find-state { display: inline; } }
    @media (max-width: 700.98px) {
      .wiki-find-row {
        grid-template: "kind meta" auto "text text" auto / minmax(0, 1fr) auto; gap: 3px 10px; min-height: 52px; padding: 9px 8px;
        border-radius: 0; border-bottom: 1px solid var(--border-subtle);
      }
      .wiki-find-slide-row { grid-template: "shot kind" auto "shot text" auto / 96px minmax(0, 1fr); align-items: start; }
      .wiki-find-slide-row img { grid-area: shot; width: 96px; }
      .wiki-find-slide-row .wiki-find-why { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: normal; }
      .wiki-find-row > .wiki-find-type { grid-area: kind; }
      .wiki-find-meta { grid-area: meta; }
      .wiki-find-text { grid-area: text; }
      .wiki-find-title { white-space: normal; font-size: 15px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
      .wiki-find-lists { margin-left: 0; margin-right: auto; }
      .wiki-find-read { min-height: 44px; }
    }
    @media (forced-colors: active) { .wiki-find-row.active { outline: 2px solid Highlight; } }
  `;
}

export function findPaletteStyles(): string {
  return findFrameStyles() + findRowStyles();
}
