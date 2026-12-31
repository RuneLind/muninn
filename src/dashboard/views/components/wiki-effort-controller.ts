/// <reference lib="dom" />
/**
 * The /wiki reader's effort page (work map P3): `?effort=<id>` fills the
 * article pane with one effort or theme, joined from the work map that
 * `wiki-work-map-cache.ts` holds. Moved out of the shell (`wiki-browser.ts`)
 * whole, in source order (mimir plan muninn-wiki-browser-split, C3).
 *
 * Importing this module runs nothing and it registers no listener: its links
 * are claimed by the shell's body click delegate. The shell's `boot()` calls
 * {@link initEffort} beside `initRail`. This module never imports the shell:
 * what it reads and calls there arrives through {@link EffortDeps}.
 */
import { EFFORT_PARAM, canonicalEffortParam, effortConnStatusHtml, effortStatusHtml, effortView, type EffortStatusKind } from "./wiki-effort-page.ts";
import { focusKeySelector } from "./wiki-focus-key.ts";
import { themeView } from "./wiki-theme-page.ts";
import { askThemeFacts, dressTheme, focusSection, keepingPlace, leaveTheme, sourcesStateOf, storyStateOf } from "./wiki-theme-live.ts";
import type { WorkMapGetBody } from "./wiki-work-card.ts";
import { isThemeMap, type AnyWorkMap } from "../../../wiki/work-map/join.ts";
import { adoptIfNewer, currentWorkMap, effortHrefFor as cacheEffortHref, workMapFetchFor, workMapTimesHeld } from "./wiki-work-map-cache.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";
import { workMapDoneSet, workMapStruckSet } from "./wiki-start-cards.ts";
import { statusPillHtml } from "./wiki-status-pills.ts";
import { closeRailPanel } from "./wiki-pane-toggle.ts";
import { renderList } from "./wiki-rail-controller.ts";
import { getWorkMapRunAt, getWorkMapSlim } from "./wiki-shell-state.ts";
import { enterView, viewIsLive } from "./wiki-pane-view.ts";

/** What the effort page reads and calls on the shell, read live. */
export interface EffortDeps {
  WIKI(): string;
  allPages(): WikiListing[];
  /** The shell's one filter object: read for the facets an effort URL carries. */
  readonly filters: WikiFilters;
  /** The listing's `workMap.kind === "themes"`: the status panes say theme. */
  workMapThemes(): boolean;
  withWiki(url: string): string;
  pageUrlByRelPath(relPath: string): string;
  currentStartUrl(): string;
  applyPendingPages(): void;
}

/** Set once, by {@link initEffort}, before anything here runs. */
let deps!: EffortDeps;

// ── Effort page (work map P3) ─────────────────────────────────────────
/** The effort last opened and its `enterView` token: shown while that token is live. */
let effortOpen: { id: string; view: number } | null = null;
/** The effort the article pane shows, or null; null too while a clicked page
 *  loads over it (`viewIsLive`), so nothing repaints or refetches it then. */
function shownEffort(): string | null {
  return effortOpen && viewIsLive(effortOpen.view) ? effortOpen.id : null;
}
/** An effort's reader URL, carrying the facets an article URL carries. */
export function effortHrefFor(id: string): string {
  return cacheEffortHref(deps.WIKI(), deps.filters, id);
}

/** A map the card's ↻ poll fetched: when it is a newer run than the listing's,
 *  it becomes the cache and the run time (`adoptIfNewer`), and the rail and an
 *  open effort page repaint from it without waiting for a listing refresh. */
export function adoptWorkMap(body: WorkMapGetBody): void {
  if (!adoptIfNewer(body)) return;
  renderList();
  const id = shownEffort();
  if (id !== null) paintEffort(id, true);
}

/** The effort a URL's `?effort=` names, or null for none. A blank value is
 *  dropped from the address bar and a case variant (`Drift`) is written as its
 *  slug, both in place (`replaceState`): neither is a navigation. A value that
 *  is already a valid effort id (`a--b`) is kept as typed. */
export function effortFromUrl(params: URLSearchParams): string | null {
  const raw = params.get(EFFORT_PARAM);
  if (raw === null) return null;
  const id = canonicalEffortParam(raw);
  if (id !== raw) {
    const u = new URL(location.href);
    if (id === null) u.searchParams.delete(EFFORT_PARAM);
    else u.searchParams.set(EFFORT_PARAM, id);
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }
  return id;
}

/** Open an effort from a link: push its URL (unless already there), render. */
export function openEffort(id: string): void {
  const target = effortHrefFor(id);
  if (location.pathname + location.search !== target) history.pushState({}, "", target);
  renderEffort(id);
}

/** The markup the effort page last wrote into the article and Connections
 *  panes, so a background re-join that changes nothing writes nothing. */
let effortShown: { article: string; conn: string } | null = null;
/** The panes show the loading state a navigation wrote, and nothing since. */
let effortLoadingShown = false;
/** Whether the GET of the navigation that wrote the loading state may still
 *  paint: when it may not, the newest GET ends the loading state. */
let effortLoadingOwner: () => boolean = () => false;

/** Write the effort page's two panes. A navigation paints and scrolls to the
 *  top. A background re-join (`background`) skips the write when the markup is
 *  unchanged (a swap drops focus and wipes a selection), and otherwise keeps
 *  the scroll as it is at paint time and focus on the same control, or on the
 *  heading of a theme's sources or story when a control there is gone, or on the
 *  page's title when that part is. `dress` puts a theme's facts into its rows,
 *  which changes their height, so the control with the focus, else the first
 *  from the pane's edge down that still stands, is put back where it was (`keepingPlace`). */
function writeEffortPanes(wrap: HTMLElement, article: string, connHtml: string, background: boolean, loading = false, dress?: () => void): void {
  const conn = document.getElementById("connBody");
  if (background && effortShown && effortShown.article === article && effortShown.conn === connHtml) return;
  const active = document.activeElement;
  const holder = background && active ? (wrap.contains(active) ? wrap : conn?.contains(active) ? conn : null) : null;
  const key = holder ? focusKeySelector(active) : null;
  // The title has the focus only when it was given it for one of the two.
  const lostFrom = holder !== wrap ? null : active?.closest(".wiki-tt") ? ".wiki-tt" : active?.closest(".wiki-tf, h1") ? ".wiki-tf" : null;
  const scroll = background ? wrap.scrollTop : 0;
  const putBack = background && dress ? keepingPlace(wrap) : null;
  wrap.innerHTML = article;
  dress?.();
  wrap.scrollTop = scroll;
  putBack?.();
  if (conn) conn.innerHTML = connHtml;
  effortShown = { article, conn: connHtml };
  effortLoadingShown = loading;
  const again = key ? holder?.querySelector<HTMLElement>(key) : null;
  if (again) again.focus({ preventScroll: true });
  else if (lostFrom) focusSection(wrap, lostFrom);
}

/** `?effort=<id>`: the effort page fills the article pane, as the issue graph
 *  does, with no page behind it. A navigation: it applies a stashed listing
 *  first (as `renderStart`/`loadPage` do), then paints. */
export function renderEffort(id: string): void {
  closeRailPanel(); // an effort link in the rail: the page it opens is under the panel
  // A listing stashed while an article was open lands now, before the map is
  // joined to `allPages`; the list is repainted from it like `renderStart` does.
  deps.applyPendingPages();
  if (!document.getElementById("articleWrap")) return;
  effortOpen = { id, view: enterView("effort") };
  leaveTheme();
  // No page is open: repaint the rail, so the highlight goes and a fold the
  // page forced open gets its caret back.
  renderList();
  paintEffort(id, false);
}

/** Join the map to the listing and paint it. The map comes from the cache when
 *  the listing's run time still matches it. A navigation paints a loading
 *  state before a fetch and the error pane when it fails; a background re-join
 *  keeps the effort on screen through both. */
function paintEffort(id: string, background: boolean): void {
  const wrap = document.getElementById("articleWrap");
  if (!wrap) return;
  const view = effortOpen?.view ?? 0;
  // Built at each write, so a pane painted after the GET carries the facets
  // set while it was in flight.
  // The listing's map kind is known before the map loads, so a themes wiki's
  // status panes say theme.
  const head = () => ({ wiki: deps.WIKI(), startHref: deps.currentStartUrl(), id, themes: deps.workMapThemes(), slim: getWorkMapSlim() });
  const themes = deps.workMapThemes();
  const conn = (kind: EffortStatusKind) => effortConnStatusHtml({ themes, slim: getWorkMapSlim() }, kind);
  // `slim`: the flag of the GET the body came from, never the flag when it lands.
  const paint = ({ map, earlier, stories }: WorkMapGetBody & { map: AnyWorkMap }, slim: boolean) => {
    // A themes map draws the theme page (theme map P3) on the reader's clock,
    // so the run's week reads as running only while it has not ended.
    if (isThemeMap(map)) {
      let sources: string[] = [];
      const story = new Map(Object.entries(stories ?? {})).get(id);
      const turns = story?.turns ?? [];
      const view = themeView({
        map,
        pages: deps.allPages(),
        id,
        wiki: deps.WIKI(),
        startHref: deps.currentStartUrl(),
        hrefFor: deps.pageUrlByRelPath,
        effortHref: effortHrefFor,
        done: workMapDoneSet(map.runAtMs),
        now: Date.now(),
        sources: (relPaths) => {
          sources = relPaths;
          return sourcesStateOf({ wiki: deps.WIKI(), theme: id, sources: relPaths });
        },
        ...(story ? { story, storyState: storyStateOf({ wiki: deps.WIKI(), theme: id, turns }) } : {}),
      });
      const repaint = () => {
        if (shownEffort() === id) paintEffort(id, true);
      };
      if (sources.length || turns.length) askThemeFacts(deps.withWiki(`/api/wiki/theme-facts?id=${encodeURIComponent(id)}`), `${map.runAtMs}\n${[...sources, ...turns.map((turn) => turn.id)].join("\n")}`, wrap, () => shownEffort() === id);
      writeEffortPanes(wrap, view.article, view.connections, background, false, () => dressTheme(wrap, repaint));
      return;
    }
    const view = effortView({
      map,
      earlier,
      pages: deps.allPages(),
      id,
      wiki: deps.WIKI(),
      startHref: deps.currentStartUrl(),
      hrefFor: deps.pageUrlByRelPath,
      effortHref: effortHrefFor,
      pill: statusPillHtml,
      done: workMapDoneSet(map.runAtMs),
      struck: workMapStruckSet(map),
      now: Date.now(),
      slim,
    });
    writeEffortPanes(wrap, view.article, view.connections, background);
  };
  const runAt = getWorkMapRunAt();
  if (runAt === null) {
    writeEffortPanes(wrap, effortStatusHtml(head(), "no-map"), conn("no-map"), background);
    return;
  }
  const cached = currentWorkMap();
  if (cached) {
    paint(cached.body, cached.slim);
    return;
  }
  // A GET whose listing times moved writes nothing: every move of the times
  // repaints this page (`refreshEffortFromListing`, `adoptWorkMap`), which
  // painted no-map or a cached map, or sent or joined the GET for the new times.
  // On the laptop a navigation's GET still ends its own loading state, with the
  // older map or its error. On a slim map the GET for the new times ends it,
  // its failure included, whichever way the marker turned (the catch).
  const slim = getWorkMapSlim();
  const slimNow = () => slim || getWorkMapSlim();
  const held = workMapTimesHeld();
  const current = () => viewIsLive(view) && (held() || (!background && effortLoadingShown && !slimNow()));
  if (!background) {
    writeEffortPanes(wrap, effortStatusHtml(head(), "loading"), conn("loading"), false, true);
    effortLoadingOwner = current;
  }
  workMapFetchFor(runAt, deps.withWiki)
    .then((r) => {
      const body = r.body;
      if (!current()) return;
      if (!r.ok || !body || typeof body !== "object") throw new Error(r.ok ? "malformed response" : `HTTP ${r.status}`);
      if (!body.map) {
        // The efforts route's `mapError`: the file is there, this pod cannot read it.
        const kind = slim && body.mapError ? "unreadable" : "no-map";
        writeEffortPanes(wrap, effortStatusHtml(head(), kind), conn(kind), background);
        return;
      }
      paint({ ...body, map: body.map }, slim);
    })
    .catch((err: Error) => {
      if (!current()) return;
      // A background re-join that fails keeps the effort being read; every
      // listing answer that is not stale tries again, and so does a navigation.
      // When the panes still say loading and the navigation's GET can no longer
      // paint, it shows the error with Retry, as a failed first load does.
      if (background && !(effortLoadingShown && !effortLoadingOwner())) return;
      writeEffortPanes(wrap, effortStatusHtml(head(), "error", err.message), conn("error"), false);
    });
}

/** A listing answered, also an unchanged one, or a facet changed, while the
 *  effort page is open: re-join it (a page may have been renamed, a new run
 *  landed, a map that failed is asked for again, or the hrefs carry another
 *  facet). Paint only: no navigation side effects, and nothing written when the
 *  markup is unchanged. */
export function refreshEffortFromListing(): void {
  const id = shownEffort();
  if (id !== null) paintEffort(id, true);
}
/** The effort the article pane shows, or null (the body click delegate's Retry). */
export function getEffortOpen(): string | null {
  return shownEffort();
}

// ── Boot: called by the shell's boot() ────────────────────────────────
/** Take the port. */
export function initEffort(d: EffortDeps): void {
  deps = d;
}
