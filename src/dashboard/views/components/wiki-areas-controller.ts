/// <reference lib="dom" />
/**
 * The areas view's DOM glue (plan `muninn-fag-wiki-areas`, P4): the one
 * `GET /api/wiki/areas` cache, the reader's window and «Without me» (kept per
 * wiki in localStorage), the rail section the rail prepends, and the
 * `?area=<id>` pane. The markup and the counts are `wiki-areas.ts`.
 *
 * Importing this module runs nothing. The shell calls {@link initAreas} at boot
 * and {@link setAreasListing} on every listing; everything it reads and calls
 * there arrives through {@link AreasDeps}, so it imports neither the shell nor
 * the rail.
 */
import {
  AREA_PARAM,
  areaPaneHtml,
  areasRailHtml,
  areaStatusPaneHtml,
  areaWords,
  canonicalAreaParam,
  parseAreaPrefs,
  type AreaPrefs,
  type AreasCtx,
  type AreasGetBody,
  type AreasRailState,
  type AreaWindow,
} from "./wiki-areas.ts";
import { effortUrl, withFocusKeys } from "./wiki-effort-page.ts";
import { focusKeySelector } from "./wiki-focus-key.ts";
import { displayTitleOf, urlWithJira, urlWithProject, type WikiFilters, type WikiListing } from "./wiki-filter.ts";
import { localStore } from "./wiki-local-store.ts";
import { closeRailPanel } from "./wiki-pane-toggle.ts";
import { enterView, viewIsLive } from "./wiki-pane-view.ts";
import { railLanguage } from "./wiki-rail-lens.ts";
import type { AreasMap } from "../../../wiki/work-map/areas-schema.ts";

export interface AreasDeps {
  WIKI(): string;
  allPages(): WikiListing[];
  readonly filters: WikiFilters;
  withWiki(url: string): string;
  pageUrlByRelPath(relPath: string): string;
  currentStartUrl(): string;
  applyPendingPages(): void;
  renderList(): void;
  /** The wiki picker's names: the registry the reader offers. */
  registeredWikis(): string[];
}

let deps!: AreasDeps;

/** The listing's word on this wiki: declared an areas wiki, or holding an
 *  areas map, and the map's run time (the cache key: a new run refetches).
 *  `otherKind`: declared areas, but the stored map is another kind. */
let listing: { wiki: string; on: boolean; runAt: number | null; otherKind: string | null } = { wiki: "", on: false, runAt: null, otherKind: null };
/** The answer for one listing key, or the GET in flight for it. */
let cache: { key: string; state: AreasRailState } | null = null;
let inFlight: string | null = null;
/** The last map a GET answered, per wiki: kept on screen (rail and pane)
 *  while a new key's GET is out and when it fails, as the effort page keeps
 *  its effort through a background re-join. */
let lastMap: { wiki: string; state: Extract<AreasRailState, { kind: "map" }> } | null = null;
/** The area the pane shows and its `enterView` token. */
let areaOpen: { id: string; view: number } | null = null;

const PREFS_KEY = (wiki: string) => `muninn.wiki.areas.${wiki}`;

function readPrefs(): AreaPrefs {
  try {
    return parseAreaPrefs(JSON.parse(localStore()?.getItem(PREFS_KEY(deps.WIKI())) ?? "null"));
  } catch {
    return parseAreaPrefs(null);
  }
}

/** Held in memory too, so a refused storage write still applies in this tab. */
let prefsHeld: { wiki: string; prefs: AreaPrefs } | null = null;
function prefs(): AreaPrefs {
  if (prefsHeld?.wiki !== deps.WIKI()) prefsHeld = { wiki: deps.WIKI(), prefs: readPrefs() };
  return prefsHeld.prefs;
}
function writePrefs(next: AreaPrefs): void {
  prefsHeld = { wiki: deps.WIKI(), prefs: next };
  try {
    localStore()?.setItem(PREFS_KEY(deps.WIKI()), JSON.stringify(next));
  } catch {
    /* kept in memory for this tab */
  }
}

/** Is this an areas wiki? The rail then draws the section. */
export function areasWikiOn(): boolean {
  return listing.on && listing.wiki === deps.WIKI();
}

/** From each listing: `areasWiki` (the reader config declares the kind) or an
 *  areas marker, and the marker's run time. */
export function setAreasListing(declared: boolean, marker: { runAt?: unknown; kind?: unknown } | undefined): void {
  const isAreas = marker?.kind === "areas";
  const stored = marker && typeof marker.runAt === "number" && !isAreas ? (typeof marker.kind === "string" ? marker.kind : "work") : null;
  listing = {
    wiki: deps.WIKI(),
    on: declared || isAreas,
    runAt: isAreas && typeof marker!.runAt === "number" ? marker!.runAt : null,
    otherKind: declared ? stored : null,
  };
}

function cacheKey(): string {
  return `${listing.wiki}|${listing.runAt ?? "none"}`;
}

/** The section's state now; starts the GET when none is cached for this key.
 *  The last map stays drawn while the GET is out, and after it fails (marked
 *  stale); only a settled answer replaces it. */
function currentState(): AreasRailState {
  // A map of another kind is no areas map: nothing to fetch (the GET answers it as none).
  if (listing.otherKind !== null) return { kind: "other-kind", stored: listing.otherKind };
  const key = cacheKey();
  const kept = lastMap?.wiki === listing.wiki ? lastMap.state : null;
  if (cache?.key === key) {
    if (kept && (cache.state.kind === "error" || cache.state.kind === "map-error")) return { ...kept, stale: true };
    return cache.state;
  }
  if (inFlight !== key) fetchAreas(key);
  return kept ?? { kind: "loading" };
}

function fetchAreas(key: string): void {
  inFlight = key;
  const settle = (state: AreasRailState) => {
    if (inFlight !== key) return;
    inFlight = null;
    if (key !== cacheKey()) return;
    cache = { key, state };
    if (state.kind === "map") lastMap = { wiki: listing.wiki, state };
    deps.renderList();
    repaintArea();
  };
  fetch(deps.withWiki("/api/wiki/areas"))
    .then(async (r) => {
      const body = (await r.json().catch(() => null)) as AreasGetBody | null;
      if (!r.ok || !body || typeof body !== "object") throw new Error(r.ok ? "malformed response" : `HTTP ${r.status}`);
      if (body.map) settle({ kind: "map", body: body as AreasGetBody & { map: AreasMap } });
      else settle({ kind: body.mapError ? "map-error" : "no-map" });
    })
    .catch((err: Error) => settle({ kind: "error", detail: err.message }));
}

/** A link to `wiki`'s page or effort, by the picker's own spelling of the
 *  name, or null when the picker does not offer it. */
function registeredName(name: string): string | null {
  return deps.registeredWikis().find((w) => w.toLowerCase() === name.toLowerCase()) ?? null;
}

export function areaHrefFor(id: string): string {
  const w = deps.WIKI();
  const base = "/wiki?" + (w ? "wiki=" + encodeURIComponent(w) + "&" : "") + AREA_PARAM + "=" + encodeURIComponent(id);
  return urlWithJira(urlWithProject(base, deps.filters.project), deps.filters.jira);
}

function ctx(workWiki: string | null): AreasCtx {
  const pages = deps.allPages();
  const byRel = new Map(pages.map((p) => [p.relPath, p] as const));
  const byStem = new Map<string, WikiListing>();
  for (const p of pages) {
    const stem = (p.relPath.split("/").pop() ?? "").replace(/\.[^.]+$/, "").toUpperCase();
    if (!byStem.has(stem)) byStem.set(stem, p);
  }
  const work = workWiki ? registeredName(workWiki) : null;
  return {
    lang: railLanguage(),
    wiki: deps.WIKI(),
    prefs: prefs(),
    now: Date.now(),
    areaHref: areaHrefFor,
    effortHref: (id) => (work ? effortUrl(work, id) : null),
    page: (rel) => {
      const p = byRel.get(rel);
      return p ? { href: deps.pageUrlByRelPath(p.relPath), title: displayTitleOf(p) } : null;
    },
    keyPage: (key) => {
      const p = byStem.get(key.toUpperCase());
      return p ? { href: deps.pageUrlByRelPath(p.relPath), relPath: p.relPath } : null;
    },
  };
}

/** The rail's «Areas» section, or "" when this is no areas wiki or the reader
 *  turned the section off. */
export function areasRailSectionHtml(shown: boolean): string {
  if (!areasWikiOn() || !shown) return "";
  const state = currentState();
  return areasRailHtml(state, ctx(state.kind === "map" ? state.body.map.workWiki.name : null), shownArea());
}

/** View options' checkbox words on an areas wiki. */
export function areasToggleWords(): { label: string; title: string } {
  return areaWords(railLanguage()).showAreas;
}

// ── The pane ──────────────────────────────────────────────────────────
function shownArea(): string | null {
  return areaOpen && viewIsLive(areaOpen.view) ? areaOpen.id : null;
}

export function getAreaOpen(): string | null {
  return shownArea();
}

/** The area a URL's `?area=` names, or null. A blank value is dropped from
 *  the address bar in place. */
export function areaFromUrl(params: URLSearchParams): string | null {
  const raw = params.get(AREA_PARAM);
  if (raw === null) return null;
  const id = canonicalAreaParam(raw);
  if (id !== raw) {
    const u = new URL(location.href);
    if (id === null) u.searchParams.delete(AREA_PARAM);
    else u.searchParams.set(AREA_PARAM, id);
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }
  return id;
}

/** Open an area from a click: push its URL (unless already there), render. */
export function openArea(id: string): void {
  const target = areaHrefFor(id);
  if (location.pathname + location.search !== target) history.pushState({}, "", target);
  renderArea(id);
}

/** `?area=<id>` fills the article pane, as `?effort=` does. */
export function renderArea(id: string): void {
  closeRailPanel();
  deps.applyPendingPages();
  if (!document.getElementById("articleWrap")) return;
  areaOpen = { id, view: enterView("area") };
  deps.renderList();
  paintArea(false);
}

let paneShown: string | null = null;

function paintArea(background: boolean): void {
  const wrap = document.getElementById("articleWrap");
  const id = shownArea();
  if (!wrap || id === null) return;
  // A wiki that is no areas wiki (or the read slice) has no areas to show: not «no map yet».
  const state: AreasRailState = areasWikiOn() ? currentState() : { kind: "not-areas" };
  const html = withFocusKeys(
    state.kind === "map"
      ? areaPaneHtml(state.body, ctx(state.body.map.workWiki.name), id, deps.currentStartUrl())
      : areaStatusPaneHtml(state, ctx(null), id, deps.currentStartUrl()),
    "a",
  );
  if (background && paneShown === html && wrap.querySelector("#wikiAreaPage")) return;
  // Keep the open epics open across a repaint (a window change).
  const open = background ? Array.from(wrap.querySelectorAll<HTMLDetailsElement>("details[data-area-epic][open]"), (d) => d.dataset.areaEpic) : [];
  const scroll = background ? wrap.scrollTop : 0;
  // And focus on the same control (a window chip, «Without me»), as `writeEffortPanes` does.
  const focused = background && wrap.contains(document.activeElement) ? focusKeySelector(document.activeElement) : null;
  wrap.innerHTML = html;
  paneShown = html;
  for (const key of open) wrap.querySelector<HTMLDetailsElement>(`details[data-area-epic="${CSS.escape(key ?? "")}"]`)?.setAttribute("open", "");
  wrap.scrollTop = scroll;
  if (focused) wrap.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
  const conn = document.getElementById("connBody");
  if (conn && !background) conn.innerHTML = "";
}

/** Repaint an open area pane (a listing, a fetch, a control): paint only. */
export function repaintArea(): void {
  if (shownArea() !== null) paintArea(true);
}

/** The areas' own clicks: a card, a window chip, «Without me», Retry. True
 *  when the click was one of them. A modifier or middle click on a card keeps
 *  the anchor's own href. */
export function handleAreasClick(target: HTMLElement, e: MouseEvent): boolean {
  if (!target.closest) return false;
  const link = target.closest<HTMLElement>("[data-area-link]");
  if (link) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return true;
    e.preventDefault();
    openArea(link.getAttribute("data-area-link") || "");
    return true;
  }
  const win = target.closest<HTMLElement>("[data-area-window]");
  if (win) {
    writePrefs({ ...prefs(), days: Number(win.getAttribute("data-area-window")) as AreaWindow });
    deps.renderList();
    repaintArea();
    return true;
  }
  if (target.closest("[data-area-without-me]")) {
    writePrefs({ ...prefs(), withoutMe: !prefs().withoutMe });
    deps.renderList();
    repaintArea();
    return true;
  }
  if (target.closest("[data-areas-retry]")) {
    cache = null;
    inFlight = null;
    deps.renderList();
    repaintArea();
    return true;
  }
  return false;
}

export function initAreas(d: AreasDeps): void {
  deps = d;
}

/** For tests: forget the state. */
export function resetAreasForTest(): void {
  listing = { wiki: "", on: false, runAt: null, otherKind: null };
  lastMap = null;
  cache = null;
  inFlight = null;
  areaOpen = null;
  prefsHeld = null;
  paneShown = null;
}
