/**
 * The one owner of "which view the article pane shows" (architecture review
 * 2026-11-16, F22). Every view entry — a page, an explainer, the start view, an
 * issue graph, an effort page, an Ask answer — calls {@link enterView}, which
 * runs the shell's teardown of the view being left once and returns this view's
 * token. An async result holds its token and asks {@link viewIsLive} before it
 * paints or starts new work: a later entry of any kind, or a page fetch the
 * reader started, has made it stale.
 *
 * A leaf: the shell registers its teardown at boot ({@link setViewTeardown}),
 * so the controllers import this without importing the shell.
 */

/** What the pane is entering. `page` is entered when its response is about to
 *  paint (its fetch holds a {@link beginPageEntry} until then); its identity
 *  lands with that response, so the teardown leaves the shown page's identity
 *  alone for it. */
export type PaneViewKind = "page" | "explainer" | "start" | "graph" | "effort" | "area" | "quiz" | "ask";

let token = 0;
let pageEntrySeq = 0;
// The record the reload rule ({@link reloadIfLive}) reads, and nothing more.
/** Shown: the kind of the view `token` was returned for; null before the first entry. */
let shownKind: PaneViewKind | null = null;
/** Shown: the page or explainer relPath on screen, or the relPath a failed page
 *  load asked for; null for every other view. */
let shownRelPath: string | null = null;
/** Shown: false while the page view on screen is a failed load's error state. */
let shownOk = true;
/** Pending: the token a page fetch started from. While it equals `token`, the reader
 *  has asked to leave the shown view and only its response is still to come. */
let leaving = -1;
/** Pending: the relPath the newest page fetch asked for; null for a by-name fetch. */
let pendingTarget: string | null = null;
/** A write's reload waiting on a pending fetch of the written page (round 2, finding 2). */
let rearmed: { relPath: string; reload: () => void } | null = null;
let teardown: (kind: PaneViewKind, relPath: string | null) => void = () => {};

/** The shell's teardown, set once in `boot()`. */
export function setViewTeardown(fn: (kind: PaneViewKind, relPath: string | null) => void): void {
  teardown = fn;
}

/** Leave the shown view for a new one: the old view's results go stale, the
 *  teardown runs, and the new view's token comes back. `relPath` is the page
 *  the new view shows (an explainer, or a page answered by its fetch), null for
 *  every other kind. */
export function enterView(kind: PaneViewKind, relPath: string | null = null): number {
  const t = ++token;
  shownKind = kind;
  shownRelPath = relPath;
  shownOk = true;
  if (kind !== "page") rearmed = null;
  teardown(kind, relPath);
  return t;
}

/** The kind of the view on screen now (or being left for a pending page), null
 *  before the first entry. */
export function shownView(): PaneViewKind | null {
  return shownKind;
}

/** The token of the view on screen now: what a late result checks with
 *  {@link viewIsLive} when it was not started by `enterView` itself. */
export function viewToken(): number {
  return token;
}

/** Is the view `t` was returned for still on screen? True through a pending
 *  page fetch: only the Ask answer asks this, so its stream keeps painting
 *  until the page replaces it. */
export function viewIsShown(t: number): boolean {
  return t === token;
}

/** May the view `t` was returned for still act: paint a late result, reload,
 *  start a fetch? False once a later view is entered, and from the moment a
 *  page fetch starts, though the old view stays on screen until it paints. */
export function viewIsLive(t: number): boolean {
  return t === token && leaving !== token;
}

/** A write's follow-up reload: the one reload rule, a predicate over the record
 *  above. `t` is the view token when the write was pressed, `written` the relPath
 *  it wrote (undefined: no page to compare, the token rule alone).
 *
 *  | pending              | token | shown                      | action                           |
 *  |----------------------|-------|----------------------------|----------------------------------|
 *  | none                 | live  | any                        | reload now                       |
 *  | none                 | stale | page, ok, relPath=written  | reload now                       |
 *  | none                 | stale | page, ok, another relPath  | nothing                          |
 *  | none                 | stale | page, error (any relPath)  | nothing                          |
 *  | none                 | stale | another kind               | nothing                          |
 *  | target = written     | stale | any                        | re-arm: reload once it enters ok |
 *  | another, or by name  | stale | any                        | nothing                          |
 *
 *  A pending fetch makes the press-time token stale by definition, so pending ×
 *  live cannot occur. Row 2: the reader is back on the written page, whose render
 *  in between (a rail re-click, the walkthrough's Reload) may have fetched it
 *  before the write landed (round 1, finding 1). Row 4: a page load failed (another
 *  page, or the written one), and its error state stays (round 2, finding 1). Row 6: a re-click of
 *  the written page whose response may have been read before the write (round 2,
 *  finding 2); the next page entry spends the re-arm whatever it shows, and a
 *  view entry drops it. Rows 3, 5 and 7: a reader who opened another page
 *  or view, or whose click on one is still to answer, is not pulled back (F9). */
export function reloadIfLive(t: number, reload: () => void, written?: string): void {
  if (leaving !== token) {
    if (t === token || (written !== undefined && shownKind === "page" && shownOk && shownRelPath === written)) reload();
    return;
  }
  if (written !== undefined && pendingTarget === written) rearmed = { relPath: written, reload };
}

/** A page fetch's hold on the pane, from its start to its response. */
export interface PageEntry {
  /** May the response no longer paint: a later page fetch started, or a view was entered? */
  superseded(): boolean;
  /** The response is about to paint the page at `relPath`: enter the page view (once)
   *  and return its token. A write re-armed on this fetch reloads after the paint. */
  enter(relPath: string | null): number;
  /** The response is an error: enter the page view (once) with its error state
   *  on screen, recorded as not ok for this fetch's target. */
  fail(): number;
}

/** Start a page fetch without leaving the shown view: an Ask answer still
 *  streaming keeps painting until the page replaces it ({@link viewIsShown}),
 *  while every other result of the shown view goes stale now ({@link viewIsLive}).
 *  Every older entry not yet entered goes stale, so only the newest page fetch
 *  may paint. `target` is the relPath asked for, null for a by-name fetch. */
export function beginPageEntry(target: string | null): PageEntry {
  const base = token;
  const seq = ++pageEntrySeq;
  leaving = token;
  pendingTarget = target;
  let view = 0;
  const entered = (relPath: string | null, ok: boolean): number => {
    if (view) return view;
    view = enterView("page", relPath);
    shownOk = ok;
    const r = rearmed;
    rearmed = null;
    // After the paint: the response renders synchronously right after enter().
    if (r && ok && relPath === r.relPath) queueMicrotask(() => { if (viewIsLive(view)) r.reload(); });
    return view;
  };
  return {
    superseded: () => (view ? !viewIsShown(view) : base !== token || seq !== pageEntrySeq),
    enter: (relPath) => entered(relPath, true),
    fail: () => entered(target, false),
  };
}
