/// <reference lib="dom" />
/**
 * Start-view cards for the /wiki reader: the "What's new" digest, the
 * index-coverage card, and the manual reindex trigger with its status poller.
 *
 * Lifted out of `wiki-browser.ts` unchanged (2026-08 architecture review, cut 1)
 * — same DOM ids/classes, same `/api/wiki/*` request shapes, same fetch/poll
 * timings.
 *
 * IMPORTED by `wiki-browser.ts`, never bundled on its own: the reader page loads
 * exactly one client bundle, and a second `makeBundledClientScript` entrypoint
 * would give the page two module states and two document listener sets — the
 * rule already written above the `share-dialog.ts` import.
 *
 * All three cards' module state lives HERE and stays private. The shell mounts
 * them with `mountStartCards()` (the block `renderStart` used to inline) and
 * re-enters through `loadDigest` / `loadIndexCoverage` / `startReindex` from its
 * click delegate. The two things the cards need from the shell — the on-wiki URL
 * builder and the relPath→page-name lookup over the live listing — are injected
 * once via `initStartCards`, so no `let` is shared across the file boundary.
 */

import { escHtml as esc } from "./escape.ts";
import { readActiveWikiName, withWikiParam } from "./wiki-param.ts";
import { localStore } from "./wiki-local-store.ts";
import { askThemePictures, keepPictures, picturesInTime, type PicturesQuestion } from "./wiki-theme-pictures.ts";
import {
  needKey,
  needMarksReader,
  struckNeedKeys,
  proseHtml,
  parseDone,
  writeDone,
  pollState,
  refreshRefusalText,
  WORK_MAP_DONE_KEY_PREFIX,
  STRIP_ROWS_SHOWN,
  stripKey,
  workCardHtml,
  type CardPage,
  type ChecksView,
  type StripCell,
  type GhFoldedGroup,
  type StripView,
  type RefreshView,
  type WorkMapGetBody,
} from "./wiki-work-card.ts";
import type { WorkMapChecksBody } from "../../../wiki/work-map/gh-check.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { ThemePictures } from "../../../wiki/work-map/theme-pictures.ts";
import { declarationKey, isThemeMap } from "../../../wiki/work-map/join.ts";
import { handleInboxClick, inboxCardKept, inboxForRespond, inboxHtml, inboxNotes, batchReplies, initInbox, keepInboxStrip, paintInboxPicture, loadInbox, reloadInbox, type LostAnswer } from "./wiki-work-inbox.ts";
import { pictureFocus } from "./wiki-package-picture.ts";
import type { InboxCard } from "../../routes/wiki-decision-inbox.ts";
import { joinWorkMap, type JoinedWorkMap } from "../../../wiki/work-map/join.ts";
import type { WorkMap } from "../../../wiki/work-map/schema.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import { normalizeRelPath } from "../../../wiki/rel-path.ts";
import { buildRespondQueue, defaultBatch, factDay, needsWithJoinedWaits, type RespondQueue } from "../../../wiki/work-map/respond-queue.ts";
import { respondTabHtml, type BatchView, type RespondTabInput } from "./wiki-respond-tab.ts";
import { postInboxAnswer, runDefaultBatch } from "./wiki-inbox-answer.ts";
import { askBootLine, bootLineChanged, bootLineKey, currentBootLine, placeBootLine } from "./wiki-boot-line.ts";
import { LostReplyReads, readWriteReply } from "./write-reply.ts";
import { decideSourcesRefresh, type SourcesTrigger } from "./sources-refresh.ts";
import { INITIAL_SLOT, isCardKind, nextSlot, slotLive, slotView, type SlotEvent, type SlotState } from "./wiki-start-slot.ts";
import type { SourcesBody } from "../../../wiki/sources/entries.ts";
import type { StatusListBody, StatusRow } from "../../../wiki/status-sweep/status-row.ts";
import { OPEN_PLAN_STATUSES, STATUS_REQUEST_TIMEOUT_MS, statusRowWritable, statusTabHtml, statusWriteText, type StatusRowRun, type StatusView } from "./wiki-status-tab.ts";
import { wikiDiscussRefused, wikiReadonlyFlag, wikiReadonlyWikiFlag } from "./wiki-readonly-client.ts";
import {
  parseWorkTab,
  pillHtml,
  sourceRunText,
  syncTabHtml,
  tabForKey,
  workMapRunView,
  workTabId,
  workTabsHtml,
  WORK_TAB_KEY_PREFIX,
  type SourceRunView,
  type SyncView,
  type WorkTab,
} from "./wiki-sync-tab.ts";

export interface StartCardsDeps {
  /** The shell's `withWiki`: append the active `wiki` param to a URL so every
   *  `/api/wiki/*` fetch stays on-wiki. */
  withWiki(url: string): string;
  /** Map a coverage relPath back to a wiki page name (or null when it doesn't
   *  resolve). A callback, not a copy: it reads the shell's live page listing. */
  resolvePageName(relPath: string): string | null;
  /** The listing's `workMap.runAt`, or null when the wiki has no work map —
   *  then the start view shows What's new. */
  workMapRunAt?(): number | null;
  /** The listing's work map is a themes map. */
  workMapThemes?(): boolean;
  /** The map, from the cache the rail and the effort page share (P4);
   *  `fresh` skips the cache (the ↻ poll). Absent, the card fetches itself.
   *  `body` is the parsed JSON, or null when it was not JSON. */
  fetchWorkMap?(fresh?: boolean): Promise<{ ok: boolean; status: number; body: unknown }>;
  /** Hand a map the ↻ poll fetched to the shared cache, so the rail and the
   *  effort page fold by the run the card shows. */
  adoptWorkMap?(body: WorkMapGetBody): void;
  /** The live listing the Your work card joins the map to. */
  pages?(): readonly CardPage[];
  /** The listing's `waitsCounted`: the strip's two wait cells apply here. */
  waitsCounted?(): boolean;
  /** The reader URL of a page, for a link's `href`. */
  hrefFor?(relPath: string): string;
  /** The reader URL of an effort page (P3); absent, effort names are text. */
  effortHref?(id: string): string;
  /** The GitHub check struck other Needs you items than before: the surfaces that count them draw again. */
  onStruckMoved?(): void;
}

/** Injected at boot by `initStartCards`.
 *
 *  `resolvePageName`'s default is deliberately inert rather than throwing: a
 *  card rendered before wiring degrades to "no link", never a broken reader.
 *
 *  `withWiki` gets no such default. An inert `(url) => url` drops `?wiki=`,
 *  which is not a degrade — the request silently succeeds against the DEFAULT
 *  wiki, so an un-wired card would report another wiki's coverage and its
 *  "Reindex now" would rebuild another wiki's collections. So the default
 *  re-derives the active wiki from the page itself, by the same rule the shell
 *  uses (`wiki-param.ts`), and is read per call — the global the shell reads at
 *  boot may not be there yet when a default runs. */
let deps: StartCardsDeps = {
  withWiki: (url) => withWikiParam(url, readActiveWikiName()),
  resolvePageName: () => null,
};

/** Wire the cards to the shell. Called once, from `boot()` in `wiki-browser.ts`. */
export function initStartCards(d: StartCardsDeps): void {
  deps = d;
  initInbox((focusSel, passive, leftOn = focusSel) => {
    const focus = focusSel ? { sel: focusSel } : undefined;
    if (!passive) return paintWorkCard(focus);
    // After an await: a press or a selection on the card holds it until `flushWaitingPaint`.
    const el = document.getElementById("wikiWorkCard");
    if (pointerHeld || (el && selectionTouchesCard(el))) paintWaiting = true;
    // Gone elsewhere since the press, into another card's note for one: focus stays there.
    else if (focus && el && document.activeElement === el.querySelector(leftOn!)) paintWorkCard(focus);
    else paintWorkCardIfChanged();
  });
  // `toggle` does not bubble: capture it, so a lane the reader opens or closes
  // is remembered across the card's repaints and the start view's rebuilds.
  if (!laneListening && typeof document !== "undefined" && typeof document.addEventListener === "function") {
    laneListening = true;
    // Rule 2 of `toBatchStep`: a later press of a click sequence that spans a `batchStepNo` change (a batch step,
    // or a Done or ✓ that removed its row) is swallowed. A deliberate second click at the same spot within the
    // system's double-click time is swallowed with it: the browser reports both as one sequence.
    // Registered first, so no other capture listener sees it.
    const swallow = (e: MouseEvent) => {
      if (e.detail <= 1) {
        if (e.type === "mousedown") batchSeqStep = batchStepNo;
      } else if (batchSeqStep !== batchStepNo) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    for (const type of ["mousedown", "click", "dblclick"] as const) document.addEventListener(type, swallow, true);
    document.addEventListener(
      "toggle",
      (e) => {
        const t = e.target as HTMLElement | null;
        const lane = t && typeof t.closest === "function" && t.closest("#wikiWorkCard") ? t.getAttribute("data-wm-lane") : null;
        if (lane) laneOpen.set(lane, (t as HTMLDetailsElement).open);
      },
      true,
    );
    // The reader's choice, ahead of `toggle`: a waiting paint can land between the
    // click and that event, and would rebuild the lane from the old state.
    document.addEventListener(
      "click",
      (e) => {
        const t = e.target as HTMLElement | null;
        const summary = t && typeof t.closest === "function" ? t.closest("#wikiWorkCard details[data-wm-lane] > summary") : null;
        const lane = summary?.parentElement as HTMLDetailsElement | null | undefined;
        if (!lane) return;
        laneOpen.set(lane.getAttribute("data-wm-lane") ?? "", !lane.open);
        // In Safari a press gives the heading no focus, and what had it goes out of sight.
        if (lane.open && lane.closest(".wiki-th") && lane.contains(document.activeElement)) (summary as HTMLElement).focus({ preventScroll: true });
      },
      true,
    );
    // The tab row's keys (status-loop PR 2): arrows, Home and End move along the tabs and open the one reached.
    document.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement | null;
      const tab = t && typeof t.closest === "function" ? t.closest<HTMLElement>("#wikiWorkCard [data-wm-tab]") : null;
      if (!tab || e.altKey || e.ctrlKey || e.metaKey) return;
      const next = tabForKey(parseWorkTab(tab.getAttribute("data-wm-tab")), e.key);
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      setWorkTab(next);
    });
    // The Status tab's Set status select (status-loop PR 3): a choice is the write.
    document.addEventListener("change", (e) => {
      const t = e.target as HTMLSelectElement | null;
      const rel = t && typeof t.closest === "function" && t.closest("#wikiWorkCard") ? t.getAttribute("data-st-set") : null;
      if (rel !== null && t!.value) statusWrite(rel, "set-status", t!.value);
    });
    document.addEventListener("selectionchange", flushWaitingPaint);
    // An update too: a composition can go on after the window lost focus and got it back.
    for (const type of ["compositionstart", "compositionupdate"] as const) document.addEventListener(type, (e) => { composingIn = e.target as Element; }, true);
    for (const type of ["compositionend", "focusout"] as const) document.addEventListener(type, onCompositionEnd, true);
    // A release can miss this document (over an iframe, into a context menu), so a
    // hover with no button down and `contextmenu` end the press too.
    document.addEventListener("pointerdown", () => { pointerHeld = true; }, true);
    document.addEventListener("pointerup", onPointerEnd, true);
    document.addEventListener("pointercancel", onPointerEnd, true);
    document.addEventListener("contextmenu", onPointerEnd, true);
    document.addEventListener("pointermove", (e) => { if (pointerHeld && e.buttons === 0) onPointerEnd(); }, true);
  }
}

/** Append the active `wiki` param to a URL — the shell's helper, via the deps. */
function withWiki(url: string): string {
  return deps.withWiki(url);
}
// ── "What's new" digest (start view) ──────────────────────────────────
interface WikiDigest {
  bullets: string;
  html: string;
  generatedAt: number;
  logMtimeMs: number;
  entryCount: number;
  fromDate: string;
  toDate: string;
  /** Batch mode: the syncs summarized, newest first. `count` is null when no
   *  commit could be read for the entry; `html` is the server-rendered page list. */
  syncs?: { date: string; title: string; count: number | null; html: string }[];
}
/** Cached rendered card body — reused across renderStart calls (tab switches).
 *  Retained across a failed refresh so a transient error never drops the last
 *  good digest. */
let whatsNewHtml: string | null = null;
/** Guards a single lazy first fetch and any in-flight refresh. */
let whatsNewLoading = false;
/** True only while a user-clicked refresh is in flight — lets a refresh supersede
 *  an in-flight auto-load, while still coalescing duplicate refreshes. */
let whatsNewRefreshInFlight = false;
/** Monotonic token so a superseded (older) fetch's late result is ignored. */
let whatsNewFetchId = 0;
/** Set once the first auto-load is dispatched; reset on failure so a later tab
 *  switch re-fetches instead of leaving the card permanently blank. */
let digestAttempted = false;

/** Build the card's inner HTML from a digest. `d.html` is server-rendered reader
 *  HTML (wikilinks already anchors) — safe to inject. */
function buildWhatsNewInner(d: WikiDigest): string {
  const range = d.fromDate === d.toDate ? d.toDate : d.fromDate + " – " + d.toDate;
  let gen = "";
  if (d.generatedAt) {
    try {
      gen = "generated " + new Date(d.generatedAt).toLocaleString();
    } catch {
      gen = "";
    }
  }
  return (
    '<div class="wiki-wn-head">' +
    '<span class="wiki-wn-title">What’s new</span>' +
    '<span class="wiki-wn-range">' + esc(range) + "</span>" +
    '<button class="wiki-wn-refresh" id="wikiWhatsNewRefresh" title="Regenerate digest">↻</button>' +
    "</div>" +
    '<div class="wiki-wn-bullets">' + d.html + "</div>" +
    buildChangedPages(d) +
    (gen ? '<div class="wiki-wn-gen">' + esc(gen) + "</div>" : "")
  );
}

/** Batch mode: one collapsed «N pages changed» list per sync that has pages. */
function buildChangedPages(d: WikiDigest): string {
  if (!d.syncs) return "";
  return d.syncs
    .filter((s) => s.count)
    .map(
      (s) =>
        '<details class="wiki-wn-changed"><summary>' +
        esc(s.count + (s.count === 1 ? " page" : " pages") + " changed · " + s.date + " " + s.title) +
        "</summary>" + s.html + "</details>",
    )
    .join("");
}

/** Paint an inline error + retry affordance, keeping the last good digest (if
 *  any) above it so a transient failure never blanks the card. The retry button
 *  carries the shared `.wiki-wn-refresh`-family class so the delegated click
 *  handler re-runs a refresh. */
function renderWhatsNewError(el: HTMLElement, message: string): void {
  el.innerHTML =
    (whatsNewHtml || "") +
    '<div class="wiki-wn-error"><span>' + esc(message) + "</span>" +
    '<button class="wiki-wn-retry" id="wikiWhatsNewRetry">Retry</button></div>';
  whatsNewLanded();
}

/** What's new's content changed: re-apply the slot, and take focus a card
 *  that left the slot handed over. */
function whatsNewLanded(): void {
  applySlot();
  if (!wnFocusPending) return;
  const a = document.activeElement as HTMLElement | null;
  if (a && a !== document.body && !a.hasAttribute(PARKED_ATTR)) return;
  if (focusFirst(whatsNewFocusCandidates())) wnFocusPending = false;
}

/** Fetch (or refresh) the digest and paint the card. Hidden entirely when the
 *  wiki genuinely has no digest (no log.md / no bot, and no error); a failure
 *  keeps the previous digest and shows a retry instead. A user refresh may
 *  supersede an in-flight auto-load; duplicate loads/refreshes are coalesced. */
export function loadDigest(refresh: boolean): void {
  const el = document.getElementById("wikiWhatsNew");
  // A listed map holds the slot: no digest, so no model call (D1).
  if (!el || !slotView(slot, false).digestAllowed) return;
  // Coalesce: if a load is in flight, only an explicit refresh (and only when a
  // refresh isn't already running) may supersede it — everything else is dropped.
  if (whatsNewLoading && !(refresh && !whatsNewRefreshInFlight)) return;
  whatsNewLoading = true;
  if (refresh) whatsNewRefreshInFlight = true;
  const myId = ++whatsNewFetchId;
  const spin = document.getElementById("wikiWhatsNewRefresh");
  if (spin) {
    spin.classList.add("spinning");
    (spin as HTMLButtonElement).disabled = true;
  }
  let url = "/api/wiki/digest";
  if (refresh) url += "?refresh=1";
  fetch(withWiki(url))
    // The per-wiki read-only refusal is a 403 carrying `{digest: null, readonly:
    // true, reason}` — deliberately NOT the shared `error` key, since `error`
    // means "generation FAILED, keep the old digest and offer a retry" and a
    // policy refusal is neither. The STATUS is checked here explicitly rather
    // than inferred from the absent `error`, so the two sides are coupled by
    // something a reader can see from either file (route: `egressRefusal`'s
    // digest responder in `wiki-routes.ts`).
    .then((r) => r.json().then((body) => ({ status: r.status, body })))
    .then(({ status, body: data }: { status: number; body: { digest: WikiDigest | null; error?: string; readonly?: boolean } }) => {
      if (myId !== whatsNewFetchId) return; // superseded by a newer fetch
      whatsNewLoading = false;
      whatsNewRefreshInFlight = false;
      const cur = document.getElementById("wikiWhatsNew");
      if (!cur) return;
      if (status === 403 && data.readonly) {
        // Read-only wiki: there is no digest to be had, ever. Hide the card and
        // do NOT clear `digestAttempted` — a retry can only 403 again.
        whatsNewHtml = null;
        cur.innerHTML = "";
        wnFocusPending = false;
        applySlot();
        return;
      }
      if (!data.digest) {
        if (data.error) {
          // Generation failed (busy connector / timeout) — keep any prior digest
          // and offer a retry; allow a later tab switch to re-fetch.
          digestAttempted = false;
          renderWhatsNewError(cur, "Couldn’t refresh what’s new — " + data.error + ".");
          return;
        }
        // Genuine "no digest" (no log.md / no bot) — hide the card entirely.
        whatsNewHtml = null;
        cur.innerHTML = "";
        wnFocusPending = false;
        applySlot();
        return;
      }
      whatsNewHtml = buildWhatsNewInner(data.digest);
      cur.innerHTML = whatsNewHtml;
      whatsNewLanded();
    })
    .catch(() => {
      if (myId !== whatsNewFetchId) return;
      whatsNewLoading = false;
      whatsNewRefreshInFlight = false;
      // Transient network error — reset so a tab switch retries, keep prior data.
      digestAttempted = false;
      const cur = document.getElementById("wikiWhatsNew");
      if (cur) renderWhatsNewError(cur, "Couldn’t load what’s new.");
    });
}

// ── Index coverage card (start view) ──────────────────────────────────
export interface IndexCoverage {
  collections: string[];
  totalMd: number | null;
  indexed: number | null;
  missing: string[] | null;
  excludedByRule: string[] | null;
  ghosts: string[] | null;
  htmlPages: number;
  generatedAt: number;
  dirtyCount?: number;
  oldestDirtyMtimeMs?: number | null;
  error?: string;
  errors?: { source: string; collection: string; error: string }[];
}
/** Cached rendered card body — reused across renderStart calls (tab switches). */
let indexCovHtml: string | null = null;
/** Set once the first auto-load is dispatched; reset on failure so a later tab
 *  switch re-fetches instead of leaving the card permanently blank. */
let indexCovAttempted = false;
/** Guards a single lazy first fetch and any in-flight refresh (mirrors the
 *  What's-new digest guard) so a manual refresh racing the lazy load can't
 *  double-fetch. */
let indexCovLoading = false;
/** Monotonic token so a superseded (older) fetch's late result is ignored. */
let indexCovFetchId = 0;


/** Card head (title + Reindex-now + recompute buttons) + the reindex-status slot.
 *  Shared by the full and the "unavailable" card bodies so both carry the manual
 *  reindex trigger; the slot is (re)populated by `applyReindexUi` after any render
 *  so an in-flight reindex's status survives a cached-HTML reuse (tab switch). */
function indexCovHeadHtml(): string {
  return (
    '<div class="wiki-ix-head"><span class="wiki-ix-title">Index</span>' +
    '<button class="wiki-ix-reindex" id="wikiIndexReindex" title="Rebuild this wiki’s search index now">Reindex now</button>' +
    '<button class="wiki-ix-refresh" id="wikiIndexRefresh" title="Recompute coverage">↻</button></div>' +
    '<div class="wiki-ix-reindex-status" id="wikiIndexReindexStatus"></div>'
  );
}

/** A quiet "unavailable" card body — used on a degraded (errors[]) response or a
 *  network failure, so a transient hiccup never breaks the reader. Still-valid
 *  informational counts (htmlPages, and excludedByRule when the builder kept it)
 *  are rendered on the line so a failed collection listing doesn't discard the
 *  page-index facts the builder deliberately preserves. */
function indexCovUnavailableHtml(cov?: IndexCoverage): string {
  const extras: string[] = [];
  if (cov && cov.htmlPages) {
    extras.push(cov.htmlPages + " explainer" + (cov.htmlPages === 1 ? "" : "s") + " (not indexed)");
  }
  if (cov && cov.excludedByRule && cov.excludedByRule.length) {
    extras.push(cov.excludedByRule.length + " meta (not indexed)");
  }
  const tail = extras.length ? " · " + extras.join(" · ") : "";
  return (
    indexCovHeadHtml() +
    '<div class="wiki-ix-unavailable">Index status unavailable.' + esc(tail) + "</div>"
  );
}

/** A collapsible list of relPaths — missing pages link into the reader (when the
 *  relPath resolves to a page name), everything else is plain code. */
function indexCovList(cssClass: string, label: string, items: string[], linkable: boolean): string {
  let html =
    '<details class="wiki-ix-details ' + cssClass + '"><summary>' + items.length +
    " " + label + "</summary><ul class=\"wiki-ix-list\">";
  items.forEach((rp) => {
    // `resolvePageName` is the "can the reader open this?" test; the link itself
    // is keyed on the relPath we already hold, which names ONE page even where
    // stems collide (`resolvePageName` matches on that same relPath, so a name
    // coming back means this relPath resolves).
    const name = linkable ? deps.resolvePageName(rp) : null;
    html += name
      ? '<li><span class="wiki-ix-link" data-page="' + esc(name) + '" data-relpath="' + esc(rp) +
        '">' + esc(rp) + "</span></li>"
      : "<li><code>" + esc(rp) + "</code></li>";
  });
  return html + "</ul></details>";
}

/** "uncommitted changes: N" badge for the Index card summary — rendered ONLY when
 *  the wiki's git subtree is dirty (N > 0). Red when the oldest dirty file has
 *  been sitting > 24h (a stale-uncommitted signal the daily sweeper should have
 *  caught); amber otherwise. Absent when clean, so a clean card stays
 *  uncluttered. */
function dirtyBadge(cov: IndexCoverage): string {
  const n = cov.dirtyCount || 0;
  if (n <= 0) return "";
  const STALE_MS = 24 * 60 * 60 * 1000;
  const oldest = cov.oldestDirtyMtimeMs;
  const stale = typeof oldest === "number" && Date.now() - oldest > STALE_MS;
  return (
    ' · <span class="wiki-ix-dirty' + (stale ? " stale" : "") + '"' +
    (stale ? ' title="oldest uncommitted change is over a day old">' : ">") +
    "uncommitted changes: " + n + "</span>"
  );
}

/** Build the card's inner HTML from a fully-populated coverage response. */
function buildIndexCovInner(cov: IndexCoverage): string {
  const missing = cov.missing || [];
  const excludedByRule = cov.excludedByRule || [];
  const ghosts = cov.ghosts || [];
  const summary =
    "<b>" + cov.indexed + "</b> of <b>" + cov.totalMd + "</b> pages indexed" +
    " · <b>" + missing.length + "</b> missing" +
    " · <b>" + ghosts.length + "</b> ghost" + (ghosts.length === 1 ? "" : "s") +
    (excludedByRule.length ? " · " + excludedByRule.length + " meta (not indexed)" : "") +
    (cov.htmlPages
      ? " · " + cov.htmlPages + " explainer" + (cov.htmlPages === 1 ? "" : "s") + " (not indexed)"
      : "") +
    dirtyBadge(cov);
  let html = indexCovHeadHtml() + '<div class="wiki-ix-summary">' + summary + "</div>";
  if (missing.length) {
    html += indexCovList("", "missing (not in search)", missing, true);
  }
  if (excludedByRule.length) {
    html += indexCovList("meta", "meta (excluded by rule)", excludedByRule, true);
  }
  if (ghosts.length) {
    html += indexCovList("ghost", "ghost (indexed, no file)", ghosts, false);
  }
  return html;
}

/** Fetch (or refresh) the coverage overview and paint the card. Hidden entirely
 *  when the wiki has no backing collections (or is unknown / dir missing) — a
 *  no-corpus wiki has no index to report. A degraded/failed fetch leaves a quiet
 *  "unavailable" line, never breaks the reader. */
export function loadIndexCoverage(refresh: boolean): void {
  const el = document.getElementById("wikiIndexCard");
  if (!el) return;
  // Coalesce: a load already in flight is not double-fetched. An explicit refresh
  // is allowed through (it supersedes the in-flight fetch via the fetch-id token).
  if (indexCovLoading && !refresh) return;
  indexCovLoading = true;
  const myId = ++indexCovFetchId;
  const spin = document.getElementById("wikiIndexRefresh");
  if (spin) (spin as HTMLButtonElement).disabled = true;
  let url = "/api/wiki/index-coverage";
  if (refresh) url += "?refresh=1";
  fetch(withWiki(url))
    .then((r) => r.json())
    .then((cov: IndexCoverage) => {
      if (myId !== indexCovFetchId) return; // superseded by a newer fetch
      indexCovLoading = false;
      const cur = document.getElementById("wikiIndexCard");
      if (!cur) {
        // The user navigated away before this resolved — reset so the next
        // start-view render retries instead of leaving the card blank forever.
        indexCovAttempted = false;
        return;
      }
      // No wiki / no collections / dir missing — hide the card (no index to show).
      if (cov.error) {
        indexCovHtml = null;
        cur.innerHTML = "";
        cur.style.display = "none";
        return;
      }
      // Degraded (a collection listing failed) — coverage fields suppressed, but
      // the still-valid informational counts (htmlPages / excludedByRule) render.
      if (cov.totalMd === null || cov.indexed === null) {
        indexCovHtml = indexCovUnavailableHtml(cov);
        cur.innerHTML = indexCovHtml;
        cur.style.display = "";
        applyReindexUi();
        return;
      }
      indexCovHtml = buildIndexCovInner(cov);
      cur.innerHTML = indexCovHtml;
      cur.style.display = "";
      applyReindexUi();
    })
    .catch(() => {
      if (myId !== indexCovFetchId) return;
      indexCovLoading = false;
      // Transient network error — reset so a tab switch retries, show unavailable.
      indexCovAttempted = false;
      const cur = document.getElementById("wikiIndexCard");
      if (cur) {
        cur.innerHTML = indexCovUnavailableHtml();
        cur.style.display = "";
        applyReindexUi();
      }
    });
}

// ── Manual reindex trigger (Index card) ───────────────────────────────
interface ReindexCollResult {
  name: string;
  state: "started" | "already-running" | "error";
  error?: string;
}
interface ReindexResponse {
  collections: ReindexCollResult[];
  error?: string;
}
interface ReindexStatusColl {
  name: string;
  status: "idle" | "running" | "succeeded" | "failed" | "unknown";
  error?: string;
}
interface ReindexStatusResponse {
  collections: ReindexStatusColl[];
  error?: string;
}

/** True while a reindex POST + its status poll cycle is in flight — drives the
 *  button's disabled state (re-applied after every card render). */
let reindexActive = false;
/** Pending status-poll timer handle (0 = none). */
let reindexPollTimer = 0;
/** Consecutive poll-fetch failures — give up quietly after 3 (gardener-strip
 *  tolerance) so a transient huginn blip doesn't wedge the poll forever. */
let reindexPollFailures = 0;
/** Persisted status markup, re-injected into the card's slot after any render so
 *  an in-flight reindex survives a cached-HTML reuse (tab switch). */
let reindexStatusHtml = "";
/** True when a poll bailed because the card left the DOM mid-run (user navigated
 *  to a page) — the next card render resumes polling so the UI never freezes on
 *  a stale "rebuilding…" for a run that has long since settled. */
let reindexAbandoned = false;
/** When the last run settled (0 = never / still running). Settled rows stay
 *  visible briefly, then a later card render clears them instead of repainting
 *  an old "rebuilt" forever. */
let reindexSettledAt = 0;
const REINDEX_POLL_MS = 3000;
const REINDEX_MAX_POLL_FAILURES = 3;
/** How long a settled run's rows stay on the card before a later render clears
 *  them. Exported so the test asserts the boundary against this value rather
 *  than a copied literal (and so it can pin `Date.now` around it). */
export const REINDEX_SETTLED_TTL_MS = 60_000;

/** Set the persisted reindex-status markup and paint it into the live slot. */
function setReindexStatus(html: string): void {
  reindexStatusHtml = html;
  const el = document.getElementById("wikiIndexReindexStatus");
  if (el) el.innerHTML = html;
}

/** Re-apply the persisted status + button-disabled state after any card (re)render
 *  so a cached-HTML reuse (tab switch) or a post-settle coverage refresh doesn't
 *  drop an in-flight reindex's status or leave the button in the wrong state. */
export function applyReindexUi(): void {
  // A run abandoned mid-poll (card left the DOM) resumes now that the card is
  // back — mark active again here, poll immediately below after painting. Only
  // the abandoned flag triggers a resume, so a tab-switch repaint during a live
  // poll cycle can never start a second concurrent poll chain.
  const resume = reindexAbandoned;
  if (resume) {
    reindexAbandoned = false;
    reindexActive = true;
    reindexPollFailures = 0;
  }
  // Settled rows outlive their usefulness after a minute — clear instead of
  // repainting an old "rebuilt" on every later tab switch.
  if (
    !reindexActive &&
    reindexStatusHtml &&
    reindexSettledAt &&
    Date.now() - reindexSettledAt > REINDEX_SETTLED_TTL_MS
  ) {
    reindexStatusHtml = "";
    reindexSettledAt = 0;
  }
  const el = document.getElementById("wikiIndexReindexStatus");
  if (el) el.innerHTML = reindexStatusHtml;
  const btn = document.getElementById("wikiIndexReindex") as HTMLButtonElement | null;
  if (btn) btn.disabled = reindexActive;
  // An immediate poll repaints reality (and settles + refreshes coverage if the
  // rebuild finished while we were away).
  if (resume) pollReindexStatus();
}

/** Stop the poll cycle and re-enable the button (leaves the last status visible
 *  briefly — cleared after `REINDEX_SETTLED_TTL_MS` by `applyReindexUi`). */
function stopReindex(): void {
  if (reindexPollTimer) {
    clearTimeout(reindexPollTimer);
    reindexPollTimer = 0;
  }
  reindexActive = false;
  reindexAbandoned = false;
  reindexSettledAt = Date.now();
  const btn = document.getElementById("wikiIndexReindex") as HTMLButtonElement | null;
  if (btn) btn.disabled = false;
}

/** Render a per-collection status list into the card's reindex slot. */
function renderReindexRows(rows: { name: string; text: string; cls: string }[]): void {
  if (!rows.length) {
    setReindexStatus("");
    return;
  }
  let html = '<div class="wiki-ix-reindex-list">';
  rows.forEach((r) => {
    html +=
      '<div class="wiki-ix-reindex-row ' + r.cls + '"><code>' + esc(r.name) + "</code>" +
      "<span>" + esc(r.text) + "</span></div>";
  });
  setReindexStatus(html + "</div>");
}

/** Row text/colour for a POST trigger result. `already-running` is honest, not an
 *  error — huginn's CAS refused because a rebuild (often the nightly job) is live. */
function reindexResultRow(r: ReindexCollResult): { name: string; text: string; cls: string } {
  if (r.state === "started") return { name: r.name, text: "rebuild started", cls: "running" };
  if (r.state === "already-running") {
    return { name: r.name, text: "a rebuild is already in progress — watching it", cls: "running" };
  }
  return { name: r.name, text: "error" + (r.error ? ": " + r.error : ""), cls: "error" };
}

/** Row text/colour for a `/update-status` poll entry. A `failed` status surfaces
 *  huginn's error text — the first visibility into a silently failing nightly job. */
function reindexStatusRow(c: ReindexStatusColl): { name: string; text: string; cls: string } {
  switch (c.status) {
    case "running":
      return { name: c.name, text: "rebuilding…", cls: "running" };
    case "succeeded":
      return { name: c.name, text: "rebuilt", cls: "ok" };
    case "idle":
      return { name: c.name, text: "idle", cls: "ok" };
    case "failed":
      return { name: c.name, text: "failed" + (c.error ? ": " + c.error : ""), cls: "error" };
    default:
      return {
        name: c.name,
        text: "status unavailable" + (c.error ? " (" + c.error + ")" : ""),
        cls: "warn",
      };
  }
}

/** Schedule the next status poll (3 s), replacing any pending one. */
function scheduleReindexPoll(): void {
  if (reindexPollTimer) clearTimeout(reindexPollTimer);
  reindexPollTimer = window.setTimeout(pollReindexStatus, REINDEX_POLL_MS);
}

/** Poll each collection's rebuild status; stop (and refresh coverage) once none
 *  is still `running`. Survives the card disappearing mid-poll (navigate away):
 *  bail quietly, unwedge the flags, let the next start-view render show reality. */
function pollReindexStatus(): void {
  reindexPollTimer = 0;
  if (!document.getElementById("wikiIndexCard")) {
    // Card left the DOM (user opened a page) — mark abandoned so the next card
    // render resumes the poll instead of freezing on a stale "rebuilding…".
    reindexActive = false;
    reindexAbandoned = true;
    return;
  }
  fetch(withWiki("/api/wiki/reindex-status"))
    .then((r) => r.json())
    .then((data: ReindexStatusResponse) => {
      if (!document.getElementById("wikiIndexCard")) {
        reindexActive = false;
        reindexAbandoned = true;
        return;
      }
      if (data.error) {
        // Wiki/collection resolution error mid-run (shouldn't happen) — stop.
        setReindexStatus('<div class="wiki-ix-reindex-msg">' + esc(data.error) + "</div>");
        stopReindex();
        return;
      }
      reindexPollFailures = 0;
      const colls = data.collections || [];
      renderReindexRows(colls.map(reindexStatusRow));
      if (colls.some((c) => c.status === "running")) {
        scheduleReindexPoll();
      } else {
        // Settled — re-fetch coverage so missing/ghosts reflect the fresh index.
        // The final per-collection statuses (incl. any `failed` error) ride along
        // via applyReindexUi when the rebuilt card paints.
        stopReindex();
        loadIndexCoverage(true);
      }
    })
    .catch(() => {
      if (!document.getElementById("wikiIndexCard")) {
        reindexActive = false;
        reindexAbandoned = true;
        return;
      }
      reindexPollFailures += 1;
      if (reindexPollFailures >= REINDEX_MAX_POLL_FAILURES) {
        setReindexStatus(
          '<div class="wiki-ix-reindex-msg">Lost track of the rebuild — recompute with ↻.</div>',
        );
        stopReindex();
      } else {
        scheduleReindexPoll();
      }
    });
}

/** Kick a manual reindex: POST the trigger, render per-collection state, then poll
 *  until every collection settles. Button is disabled for the whole cycle. */
export function startReindex(): void {
  if (reindexActive || !document.getElementById("wikiIndexCard")) return;
  reindexActive = true;
  reindexPollFailures = 0;
  const btn = document.getElementById("wikiIndexReindex") as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  setReindexStatus('<div class="wiki-ix-reindex-msg">Starting reindex…</div>');
  fetch(withWiki("/api/wiki/reindex"), { method: "POST" })
    .then((r) => r.json())
    .then((data: ReindexResponse) => {
      if (!document.getElementById("wikiIndexCard")) {
        reindexActive = false;
        return;
      }
      if (data.error) {
        setReindexStatus(
          '<div class="wiki-ix-reindex-msg">Reindex unavailable — ' + esc(data.error) + ".</div>",
        );
        stopReindex();
        return;
      }
      const colls = data.collections || [];
      renderReindexRows(colls.map(reindexResultRow));
      // Poll while any collection may still be rebuilding (started, or an
      // already-running nightly job we're now watching). All-errored ⇒ nothing to
      // watch: re-enable and leave the errors visible.
      if (colls.some((r) => r.state === "started" || r.state === "already-running")) {
        scheduleReindexPoll();
      } else {
        stopReindex();
      }
    })
    .catch(() => {
      if (!document.getElementById("wikiIndexCard")) {
        reindexActive = false;
        return;
      }
      setReindexStatus('<div class="wiki-ix-reindex-msg">Couldn’t start reindex.</div>');
      stopReindex();
    });
}

/**
 * Attach both start cards to a freshly-rendered start view.
 *
 * Reuses the cached render when we have one (tab switches re-run the shell's
 * `renderStart`), otherwise lazily fetches once — so neither card ever blocks
 * the page list from rendering. The reindex status/button state is re-applied
 * on the cached-HTML path, since a run in flight must survive a tab switch.
 * `stood`: the start view was open, and is only drawn again.
 */
export function mountStartCards(stood = false): void {
  const wc = document.getElementById("wikiWorkCard");
  // The reader comes back to a card that got no pictures: it is drawn anew, with what came since or what a new question brings.
  if (wc && !stood && themesCardStands() && !workBody!.pictures) workBody = null;
  // A wiki with a work map shows the Your work card and never asks for the
  // digest, so What's new's model call stops there (D1: no map ⇒ What's new).
  syncCard({ type: "mount", runAt: wc && deps.workMapRunAt ? deps.workMapRunAt() : null, hasBody: workBody !== null });
  const ix = document.getElementById("wikiIndexCard");
  if (ix) {
    if (indexCovHtml) {
      ix.innerHTML = indexCovHtml;
      ix.style.display = "";
      applyReindexUi();
    } else if (!indexCovAttempted) {
      indexCovAttempted = true;
      loadIndexCoverage(false);
    }
  }
}

// ── Your work card (start view, plan muninn-wiki-work-map P2) ─────────
/** Which card holds the start slot (`wiki-start-slot.ts`). Every path changes
 *  it through `transition`, and `applySlot` alone sets the two cards' visibility. */
let slot: SlotState = INITIAL_SLOT;
/** The last GET body with a map, a themes map with its pictures; reused across start-view renders. */
let workBody: LandedMap | null = null;
type LandedMap = WorkMapGetBody & { map: AnyWorkMap; pictures?: ThemePictures | null };
let workRefresh: RefreshView = { phase: "idle" };
let workPollTimer: ReturnType<typeof setTimeout> | null = null;
/** The generation of the GET in flight, if any. */
let workLoadGen: number | null = null;
/** Lanes the reader opened or closed, by lane id; for the page's life. */
const laneOpen = new Map<string, boolean>();
let laneListening = false;
/** Needs-you items whose why the reader opened, or a themes card's open items, by `needKey`; for the page's life. */
const whyOpen = new Set<string>();
/** The strip's open cell and list: held here, so a repaint keeps them. */
let stripView: StripView = { open: null, expanded: false };
/** Cards whose resize re-checks which whys are clamped. */
const whyObserved = new WeakSet<HTMLElement>();

/** A card control to re-focus after a repaint, by what survives one. */
type FocusKey = { sel: string } | { doneAt: number } | { why: string } | { link: string; nth: number } | { href: string; nth: number } | { heading: true } | { picture: (drawn: Element) => HTMLElement[]; card: string };
/** A control that could not take focus back (↻ disabled while running): focus
 *  waits on the card's heading, and the next paint tries the control again.
 *  Only while the heading has it: a reader who left it is not taken back. */
let pendingFocus: FocusKey | null = null;
/** Marks an element focus waits on for something better. */
const PARKED_ATTR = "data-wm-parked";
/** The card left the slot with focus inside it: What's new takes focus when it paints. */
let wnFocusPending = false;

/** How often ↻ polls the GET, and for how long before it stops waiting. */
const WORK_POLL_MS = 5_000;
const WORK_POLL_MAX_MS = 20 * 60_000;
/** Consecutive failed poll GETs before ↻ stops waiting. */
const WORK_POLL_MAX_FAILURES = 3;
/** The wait before the first GET's one network retry, so a dev-server restart
 *  or a wake-from-sleep blip can pass. */
const WORK_GET_RETRY_MS = 1_500;

function doneStorageKey(): string {
  return WORK_MAP_DONE_KEY_PREFIX + readActiveWikiName();
}
/** The done store per key when storage fails: a dismiss then lasts the page's life. */
const doneMemory = new Map<string, string | null>();
function readDoneRaw(): string | null {
  const key = doneStorageKey();
  if (doneMemory.has(key)) return doneMemory.get(key)!;
  try {
    return localStore()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function writeDoneRaw(v: string | null): void {
  const key = doneStorageKey();
  try {
    const store = localStore();
    if (!store) throw new Error("no storage");
    if (v === null) store.removeItem(key);
    else store.setItem(key, v);
    doneMemory.delete(key);
  } catch {
    doneMemory.set(key, v);
  }
}

/** Feed the slot one event. A card leaving the slot drops its in-flight work
 *  (a new generation) and hands focus it held to What's new. */
function transition(e: SlotEvent): void {
  const prev = slot;
  const wc = document.getElementById("wikiWorkCard");
  const focusInCard = !!wc && typeof wc.contains === "function" && wc.contains(document.activeElement);
  slot = nextSlot(prev, e);
  if (slot.gen !== prev.gen) {
    workBody = null;
    workRefresh = { phase: "idle" };
    pendingFocus = null;
    if (workPollTimer) clearTimeout(workPollTimer);
    workPollTimer = null;
    resetWorkChecks();
    resetSources();
    resetStatus();
    resetRespond();
  }
  if (isCardKind(slot.kind)) wnFocusPending = false;
  applySlot();
  if (focusInCard && !slotView(slot, false).card) focusAfterCardLeft();
}

/** The one place the slot's visibility is set. What's new is filled (cache, or
 *  one first load) only where the slot allows a digest. */
function applySlot(): void {
  const wc = document.getElementById("wikiWorkCard");
  const wn = document.getElementById("wikiWhatsNew");
  if (wn && slotView(slot, false).digestAllowed && wn.innerHTML === "") {
    if (whatsNewHtml) wn.innerHTML = whatsNewHtml;
    else if (!digestAttempted) {
      digestAttempted = true;
      loadDigest(false);
    }
  }
  const v = slotView(slot, !!wn && wn.innerHTML !== "");
  if (wc) wc.style.display = v.card ? "" : "none";
  if (wn) wn.style.display = v.whatsNew ? "" : "none";
}

/** A listing event: transition, then paint or load what the new state needs.
 *  An adopt that changes nothing touches nothing. */
function syncCard(e: SlotEvent & { type: "mount" | "adopt" }): void {
  const prev = slot;
  transition(e);
  // A start view after a check that left something unread asks again: the remedy
  // may have been followed. Never on a repaint, so it cannot loop, and at most once
  // a minute, since every tab click mounts and each ask can spawn `gh`.
  if (e.type === "mount" && workChecks && checksLeftUnread(workChecks) && Date.now() - workChecks.startedAt >= WORK_CHECKS_REASK_MS) workChecks = { ...workChecks, fetchedAt: 0 };
  if (e.type === "adopt" && slot === prev) {
    // The run did not move, but a page may have declared an effort since it
    // (P6): re-join, and only when something a join reads changed, so an
    // ordinary adopt leaves the card's markup alone. A themes card has no strip.
    if (slot.kind === "card" && workBody && (currentDeclarationKey(workBody.map.runAtMs) !== paintedDeclarationKey || (!isThemeMap(workBody.map) && currentStripKey() !== paintedStripKey))) paintWorkCard(undefined, true);
    return;
  }
  if (slot.kind === "card") paintWorkCard(undefined, e.type === "adopt" && themesCardStands());
  if ((slot.kind === "card" || slot.kind === "card-loading") && (!workBody || workBody.map.runAtMs < slot.runAt!)) loadWorkMap();
  // The card shown again from the cached body (a return from an article) loads no map, so the line asks here.
  else if (e.type === "mount" && slot.kind === "card" && workBody) askBootLine(placeLandedBootLine, workCardShowing);
  refreshSources(e.type === "mount" ? "mount" : "adopt");
}

/** `declarationKey` of the listing the card last painted from (P6). */
let paintedDeclarationKey: string | null = null;
function currentDeclarationKey(runAt: number): string {
  return declarationKey(deps.pages ? deps.pages() : [], runAt);
}
/** `stripKey` of the listing the card last painted from: the strip counts the live listing. */
let paintedStripKey: string | null = null;
function currentStripKey(): string {
  return stripKey(deps.pages ? deps.pages() : [], deps.waitsCounted ? deps.waitsCounted() : false);
}

/** The adopt path's half of `mountStartCards`: the card follows the listing,
 *  and the Index card is not touched. */
export function refreshWorkCardFromListing(): void {
  if (!document.getElementById("wikiWorkCard")) return;
  syncCard({ type: "adopt", runAt: deps.workMapRunAt ? deps.workMapRunAt() : null, hasBody: workBody !== null });
}

/** The Needs-you keys marked done on the card for run `runAt` (the effort
 *  page shows the same items, so it reads the same store). */
export function workMapDoneSet(runAt: number): Set<string> {
  return parseDone(readDoneRaw(), runAt);
}

/** The keys of `map`'s Needs you items the GitHub check found done, as Overview strikes them; none before the
 *  card has an answer for that very run. It reads what the card holds and asks for nothing. */
export function workMapStruckSet(map: AnyWorkMap): Set<string> {
  return isThemeMap(map) ? new Set() : struckNeedKeys(map.needsYou, workChecksView(), map.runAtMs);
}

/** The Needs you keys no reader counts for `map`: marked done, or struck by the check. */
export function workMapSettledSet(map: AnyWorkMap): Set<string> {
  return new Set([...workMapDoneSet(map.runAtMs), ...workMapStruckSet(map)]);
}

/** {@link workMapStruckSet} as the other surfaces last heard of it; null once the answer behind it is dropped. */
let struckTold: string | null = "";
function tellStruck(): void {
  const struck = workBody ? [...workMapStruckSet(workBody.map)] : [];
  // With the run: a new map drew the surfaces with no answer yet, so the same keys are news again.
  const now = struck.length ? JSON.stringify([workBody!.map.runAtMs, ...struck]) : "";
  if (now === struckTold) return;
  struckTold = now;
  deps.onStruckMoved?.();
}

// ── Focus: one resolver, an ordered chain of visible, focusable targets ──
function focusable(t: HTMLElement | null | undefined): t is HTMLElement {
  if (!t || !t.isConnected || t.hidden || (t as HTMLButtonElement).disabled || t.getClientRects().length === 0) return false;
  // Inside a shut fold an element still has client rects; only this call says it is skipped.
  return typeof t.checkVisibility !== "function" || t.checkVisibility();
}

/** Focus `t`, giving a non-control (a heading, a why's text) `tabindex=-1` when
 *  it needs one, and taking it back when focus still did not land: a link left
 *  with it drops out of the tab order. */
function focusOn(t: HTMLElement): boolean {
  t.focus({ preventScroll: true });
  if (document.activeElement !== t && !t.hasAttribute("tabindex")) {
    t.setAttribute("tabindex", "-1");
    t.focus({ preventScroll: true });
    if (document.activeElement !== t) t.removeAttribute("tabindex");
  }
  return document.activeElement === t;
}

/** Focus the first candidate that is present, visible and focusable. */
function focusFirst(candidates: readonly (HTMLElement | null | undefined)[]): HTMLElement | null {
  for (const c of candidates) if (focusable(c) && focusOn(c)) return c;
  return null;
}

function whatsNewFocusCandidates(): (HTMLElement | null)[] {
  const wn = document.getElementById("wikiWhatsNew");
  return [wn?.querySelector<HTMLElement>(".wiki-wn-title") ?? null, wn?.querySelector<HTMLElement>("#wikiWhatsNewRetry") ?? null];
}

/** The card left the slot while it held focus: What's new's heading, else the
 *  start view's heading until What's new paints. */
function focusAfterCardLeft(): void {
  if (focusFirst(whatsNewFocusCandidates())) return;
  wnFocusPending = true;
  focusFirst([document.querySelector<HTMLElement>(".wiki-start h1")])?.setAttribute(PARKED_ATTR, "");
}

/** The targets for `key`, best first; every chain ends at the card's heading. */
function focusCandidates(el: HTMLElement, key: FocusKey): (HTMLElement | null | undefined)[] {
  const heading = el.querySelector<HTMLElement>(".wiki-wn-title");
  if ("doneAt" in key) {
    // By position, not key: two items can share a key and leave together.
    const done = Array.from(el.querySelectorAll<HTMLElement>("[data-wm-done]")).filter(focusable);
    const at = (b: HTMLElement) => Number(b.getAttribute("data-wm-done"));
    const prev = done.filter((b) => at(b) < key.doneAt);
    return [done.find((b) => at(b) >= key.doneAt), prev[prev.length - 1], el.querySelector<HTMLElement>("#wikiWorkMapRestore"), heading];
  }
  if ("why" in key) {
    const btn = Array.from(el.querySelectorAll<HTMLElement>("[data-wm-why]")).find((b) => b.getAttribute("data-wm-why") === key.why);
    return [btn, btn?.parentElement?.querySelector<HTMLElement>(".wiki-wm-why-text"), heading];
  }
  // A control in a shut board column takes no focus: the column's head does.
  // A themes card's fold is not one: there focus parks on the heading and the next paint retries.
  const orFold = (t: HTMLElement | null | undefined) => [t, t?.closest(".wiki-wm-col")?.querySelector<HTMLElement>(":scope > summary"), heading];
  if ("picture" in key) {
    const drawn = el.querySelector(`[data-wi-key="${CSS.escape(key.card)}"] .wiki-wi-detail section.qp`);
    return [...(drawn ? key.picture(drawn) : []), heading];
  }
  if ("sel" in key) return orFold(el.querySelector<HTMLElement>(key.sel));
  if ("link" in key) return orFold(cardLinks(el, key.link)[key.nth]);
  if ("href" in key) return orFold(hrefLinks(el, key.href)[key.nth]);
  return [heading];
}

/** The focused control inside the card, to re-focus after a repaint. */
function focusedCardControl(el: HTMLElement): FocusKey | null {
  const active = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  if (!active || active === el || typeof el.contains !== "function" || !el.contains(active)) return null;
  if (active.id) return { sel: "#" + active.id };
  const doneAt = active.getAttribute("data-wm-done");
  if (doneAt !== null) return { doneAt: Number(doneAt) };
  const whyKey = active.getAttribute("data-wm-why") ?? (active.classList.contains("wiki-wm-why-text") ? active.parentElement?.querySelector("[data-wm-why]")?.getAttribute("data-wm-why") : null);
  if (whyKey != null) return { why: whyKey };
  // An effort id matches EFFORT_ID_RE, so it needs no escaping in a selector.
  // A themes card names a theme in its place and in 0..N Connected rows: the
  // key picks the same copy, a Connected one by its row's pair.
  const effort = active.getAttribute("data-effort-link");
  if (effort !== null) {
    if (!active.hasAttribute("data-wm-conn-link")) return { sel: `[data-effort-link="${effort}"]:not([data-wm-conn-link])` };
    const pair = active.parentElement?.getAttribute("data-wm-conn");
    if (pair != null) return { sel: `[data-wm-conn="${pair}"] [data-effort-link="${effort}"]` };
  }
  const st = ["data-st-still", "data-st-set", "data-st-copy", "data-st-why"].find((a) => active.hasAttribute(a));
  if (st) return { sel: `[${st}="${(active.getAttribute(st) ?? "").replace(/["\\]/g, "\\$&")}"]` };
  const wiKey = active.closest("[data-wi-key]")?.getAttribute("data-wi-key");
  const wiAct = active.getAttribute("data-wi-act");
  if (wiAct !== null) {
    const choice = active.getAttribute("data-wi-choice");
    return { sel: `${wiKey != null ? `[data-wi-key="${CSS.escape(wiKey)}"] ` : ""}[data-wi-act="${wiAct}"]${choice !== null ? `[data-wi-choice="${CSS.escape(choice)}"]` : ""}` };
  }
  const picture = active.closest(".wiki-wi-detail section.qp");
  if (wiKey != null && picture) return { picture: pictureFocus(active, picture), card: wiKey };
  const wiLane = active.tagName === "SUMMARY" ? active.parentElement?.getAttribute("data-wi-lane") : null;
  if (wiLane) return { sel: `[data-wi-lane="${wiLane}"] > summary` };
  const noteKey = active.getAttribute("data-wi-note");
  if (noteKey !== null) return { sel: `[data-wi-note="${CSS.escape(noteKey)}"]` };
  const rel = active.getAttribute("data-relpath");
  const cell = active.getAttribute("data-wm-cell");
  if (cell !== null) return { sel: `[data-wm-cell="${cell}"]` };
  if (active.hasAttribute("data-wm-drill-more")) return { sel: "[data-wm-drill-more]" };
  const ghMore = active.getAttribute("data-wm-gh-more");
  if (ghMore !== null) return { sel: `[data-wm-gh-more="${ghMore}"]` };
  if (rel !== null) return { link: rel, nth: cardLinks(el, rel).indexOf(active) };
  // A link off the wiki, such as a PR in the GitHub list, has no page to key on.
  const href = active.tagName === "A" ? active.getAttribute("href") : null;
  if (href !== null) return { href, nth: hrefLinks(el, href).indexOf(active) };
  if (active.classList.contains("wiki-wn-title")) return { heading: true };
  const lane = active.tagName === "SUMMARY" ? active.parentElement?.getAttribute("data-wm-lane") : null;
  return lane ? { sel: `[data-wm-lane="${lane}"] > summary` } : null;
}

function cardLinks(el: HTMLElement, rel: string): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>("a[data-relpath]")).filter((a) => a.getAttribute("data-relpath") === rel);
}

function hrefLinks(el: HTMLElement, href: string): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>("a[href]:not([data-relpath])")).filter((a) => a.getAttribute("href") === href);
}

/** Re-focus `key` in the freshly painted card, by the fallback chain. A control
 *  still there but disabled leaves focus parked on the heading for the next paint. */
function resolveFocus(el: HTMLElement, key: FocusKey): void {
  const candidates = focusCandidates(el, key);
  const t = focusFirst(candidates);
  const wanted = "sel" in key ? el.querySelector<HTMLElement>(key.sel) : "picture" in key ? candidates[0] : null;
  if (t && wanted && t !== wanted && !wanted.closest(".wiki-wm-col")) {
    pendingFocus = key;
    t.setAttribute(PARKED_ATTR, "");
    t.addEventListener("blur", () => {
      // The window lost focus, not the heading: it is still the active element.
      if (document.activeElement !== t) pendingFocus = null;
    });
  }
}

/** The markup the card last got: a checks answer or an adopt that renders the same leaves the DOM alone. */
let paintedCardHtml: string | null = null;

/** A checks answer's paint: a selection or a focus inside the card outlives an answer that changes nothing,
 *  and an answer that changes something waits until the reader's selection ends. An adopt whose keys moved
 *  paints the same way. */
function paintWorkCardIfChanged(): void {
  paintWorkCard(undefined, true);
}

/** Does the reader have text selected that touches the card? `innerHTML` would wipe it. */
function selectionTouchesCard(el: HTMLElement): boolean {
  const sel = globalThis.getSelection?.();
  return !!sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.getRangeAt(0).intersectsNode(el);
}

/** A batch step's paint is due (`paintBatchProgress`), until the card paints. */
let batchPaintDue = false;

/** The selection that holds a paint: none when a batch step is due and the selection lies inside the batch box. */
function selectionHoldsPaint(el: HTMLElement): boolean {
  if (!selectionTouchesCard(el)) return false;
  if (!batchPaintDue) return true;
  const box = el.querySelector(".wiki-rs-batch");
  const r = globalThis.getSelection!()!.getRangeAt(0);
  return !(box && box.contains(r.startContainer) && box.contains(r.endContainer));
}

let paintWaiting = false;
let pointerHeld = false;
let composingIn: Element | null = null;

/** A composition (´ then e, an input method) runs in a field of the card: a paint would replace the field under it.
 *  A field that left the page fires no end here, so the card is asked if it still holds it. */
function composingInCard(el: HTMLElement): boolean {
  return !!composingIn && el.contains(composingIn);
}

/** After the event: its last text may not be in the field yet. */
function onCompositionEnd(): void {
  if (!composingIn) return;
  composingIn = null;
  if (paintWaiting) setTimeout(flushWaitingPaint, 0);
}

/** Try what waited again, once the pointer is up: a drag can pass back over its start and collapse its selection,
 *  and a paint then would end the drag. `paintWorkCard` waits on if a selection still touches the card. */
function flushWaitingPaint(): void {
  if (paintWaiting && !pointerHeld) paintWorkCardIfChanged();
  if (bootLineWaiting) placeLandedBootLine();
}

let bootLineWaiting = false;

/** A landed boot line that changed waits out a press or a selection on the card, as the card's own repaint does. */
function placeLandedBootLine(): void {
  const el = document.getElementById("wikiWorkCard");
  bootLineWaiting = false;
  // The Running muninn row reads the last line the server answered: a changed one is read again (table row 2).
  // The key leaves out a row's tooltip; the first line this page sees is checked against the answer instead.
  const lineKey = bootLineKey();
  if (lineKey && lineKey !== sourcesBootKey) {
    const first = sourcesBootKey === "";
    sourcesBootKey = lineKey;
    if (!first) refreshSources("boot-line");
    else {
      sourcesBootCheck = true;
      checkFirstBootLine();
    }
  }
  if (slot.kind !== "card" || !el || !bootLineChanged(el)) return;
  if (pointerHeld || selectionTouchesCard(el)) bootLineWaiting = true;
  else placeBootLine(el);
}

/** The card is on screen: the slot holds it and its element is in the document and laid out. */
function workCardShowing(): boolean {
  const el = document.getElementById("wikiWorkCard");
  return slot.kind === "card" && !!el && el.isConnected && el.getClientRects().length > 0;
}

/** After any click: the browser dispatches it right after this event, ahead of a timer. */
function onPointerEnd(): void {
  pointerHeld = false;
  if (paintWaiting || bootLineWaiting) setTimeout(flushWaitingPaint, 0);
}

function pageHref(rel: string): string {
  return deps.hrefFor ? deps.hrefFor(rel) : withWiki("/wiki?relPath=" + encodeURIComponent(rel));
}

function paintWorkCard(override?: FocusKey, onlyIfChanged = false): void {
  const el = document.getElementById("wikiWorkCard");
  if (!el || !workBody || slot.kind !== "card") return;
  const runAt = workBody.map.runAtMs;
  const pages = deps.pages ? deps.pages() : [];
  const now = Date.now();
  const overview = workCardHtml({
    body: workBody,
    pages,
    now,
    done: parseDone(readDoneRaw(), runAt),
    openWhy: whyOpen,
    hrefFor: pageHref,
    ...(deps.effortHref ? { effortHref: deps.effortHref } : {}),
    refresh: workRefresh,
    waitsCounted: deps.waitsCounted ? deps.waitsCounted() : false,
    strip: stripView,
    checks: workChecksView(),
    pictures: workBody.pictures,
  }) + inboxHtml(pageHref, now);
  // A themes card gets no tabs; a work map's card wraps today's markup as its Overview panel, unchanged.
  const themes = isThemeMap(workBody.map);
  const tab = themes ? "overview" : readWorkTab();
  const html = themes
    ? overview
    : workTabsHtml({
        tab,
        pill: pillHtml(sources.body?.pill ?? null, sources.failed && !sources.body),
        overview,
        sync: tab === "sync" ? syncTabHtml(sources.body, { runs: syncRuns(now) }, sources.failed, now) : "",
        status: tab === "status" ? statusTabHtml(statusList.body, statusView(), statusList.failed, pageHref) : "",
        respond: tab === "respond" ? respondHtml(pages, now) : "",
      });
  // Respond reads the Status list too: the sweep's «Facts moved» and PR states (PR 4).
  if ((tab === "status" || tab === "respond") && !statusList.body && !statusList.failed && !statusLoading) loadStatus();
  // Before the early return: this listing has been rendered, so the next adopt
  // compares against it and does not render the card again for the same keys.
  paintedDeclarationKey = declarationKey(pages, runAt);
  paintedStripKey = currentStripKey();
  // A held press waits too: a drag back over its start collapses the selection, and a paint ends the drag.
  // A composition holds every paint, also one that asks for no change first.
  if (composingInCard(el) || (onlyIfChanged && (paintedCardHtml === html || pointerHeld || selectionHoldsPaint(el)))) {
    paintWaiting = paintedCardHtml !== html;
    if (!paintWaiting) batchPaintDue = false;
    ensureWorkChecks();
    refreshSources("tick");
    return;
  }
  paintWaiting = false;
  batchPaintDue = false;
  const active = document.activeElement as HTMLElement | null;
  const parked = !!active && active.hasAttribute(PARKED_ATTR) && el.contains(active);
  const refocus = override ?? (parked ? pendingFocus : null) ?? focusedCardControl(el);
  pendingFocus = null;
  const caret = caretIn(el);
  keepInboxStrip();
  sizeThemeCard(el, themes);
  el.innerHTML = html;
  if (themes) keepPictures(el, workBody.pictures);
  paintedCardHtml = html;
  paintInboxPicture(true);
  // Outside `html`: the line's own landing places it, so it never repaints the card under a press or a selection.
  placeBootLine(el);
  bootLineWaiting = false;
  ensureWorkChecks();
  if (typeof el.querySelectorAll === "function") {
    el.querySelectorAll<HTMLDetailsElement>("details[data-wm-lane]").forEach((d) => {
      const open = laneOpen.get(d.getAttribute("data-wm-lane") ?? "");
      if (open !== undefined) d.open = open;
    });
  }
  applySlot();
  refreshSources("tick");
  // Before focus: a why control hidden here must not be the focus target.
  syncWhyControls(el);
  if (typeof ResizeObserver !== "undefined" && !whyObserved.has(el)) {
    whyObserved.add(el);
    new ResizeObserver(() => {
      syncWhyControls(el);
      sizeThemeCard(el, themesCardStands());
    }).observe(el);
  }
  if (refocus) resolveFocus(el, refocus);
  caret?.();
}

/** The themes that move most have a desktop's layout from 440px inside the card (`wiki-theme-card-styles.ts`). */
function sizeThemeCard(el: HTMLElement, themes: boolean): void {
  const inside = () => el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) - parseFloat(getComputedStyle(el).paddingRight);
  el.classList.toggle("wiki-th-wide", themes && inside() >= 440);
}

/** Where the reader is in a text field of the card, as a step that puts the field drawn after it back there.
 *  Null when no such field has focus; the step does nothing when focus went elsewhere. */
function caretIn(el: HTMLElement): (() => void) | null {
  const field = (t: Element | null) => (t && el.contains(t) && t.tagName === "TEXTAREA" ? (t as HTMLTextAreaElement) : null);
  const was = field(document.activeElement);
  if (!was) return null;
  const { selectionStart, selectionEnd, selectionDirection, scrollTop } = was;
  const key = was.getAttribute("data-wi-note");
  return () => {
    const t = field(document.activeElement);
    if (!t || t.getAttribute("data-wi-note") !== key) return;
    t.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    t.scrollTop = scrollTop;
  };
}

/** Shows a closed why's expand control only while its text is clamped; an open
 *  why always shows "less". A focused control that hides hands focus to its text. */
function syncWhyControls(el: HTMLElement): void {
  if (typeof el.querySelectorAll !== "function") return;
  el.querySelectorAll<HTMLElement>(".wiki-wm-why:not(.open)").forEach((why) => {
    const text = why.querySelector<HTMLElement>(".wiki-wm-why-text");
    const more = why.querySelector<HTMLElement>(".wiki-wm-why-more");
    if (!text || !more) return;
    const hadFocus = document.activeElement === more;
    more.hidden = text.scrollHeight <= text.clientHeight;
    if (hadFocus && more.hidden) focusFirst([text]);
  });
}

/** Paint the card's 5xx error with its Retry, keeping focus on Retry. */
function paintWorkError(el: HTMLElement): void {
  const refocus = focusedCardControl(el);
  el.innerHTML =
    '<div class="wiki-wn-head"><span class="wiki-wn-title">Your work</span></div>' +
    '<div class="wiki-wn-error"><span>Couldn’t load the work map.</span>' +
    '<button class="wiki-wn-retry" id="wikiWorkMapRetry">Retry</button></div>';
  applySlot();
  if (refocus) resolveFocus(el, refocus);
}

// ── The GitHub check (plan muninn-wiki-your-work-board, P2) ───────────
/** The last answer; it repaints through `paintWorkCard`, so `stripKey` stays out of it. */
let workChecks: {
  body: WorkMapChecksBody | null;
  fetchedAt: number;
  /** When the fetch behind this answer started. */
  startedAt: number;
  /** The map of the last fetch, whatever it answered. */
  runAt: number;
  /** The map `body` answered for: a failed fetch keeps the older pair. */
  answerRunAt: number | null;
  failed: boolean;
} | null = null;
/** The generation of the fetch in flight, if any. */
let workChecksGen: number | null = null;
let workChecksTimer: ReturnType<typeof setTimeout> | null = null;
/** Fetches made because the last answer said `refreshing`. */
let workChecksRetries = 0;

/** The check as the card's readers take it (`ChecksView`): Overview and Respond read this one. */
function workChecksView(): ChecksView {
  return {
    body: workChecks?.body ?? null,
    answerRunAt: workChecks?.answerRunAt ?? null,
    failed: !!workChecks?.failed,
    retrying: workChecksTimer !== null || workChecksGen === slot.gen,
  };
}

/** An answer older than this is fetched again when the start view renders. */
const WORK_CHECKS_TTL_MS = 60 * 60_000;
/** An answer that left something unread is asked again this long after its fetch started. */
const WORK_CHECKS_REASK_MS = 60_000;
const WORK_CHECKS_RETRY_MS = 15_000;
const WORK_CHECKS_RETRIES_MAX = 3;

function checksLeftUnread(c: { body: WorkMapChecksBody | null; failed: boolean }): boolean {
  if (c.failed || c.body?.refreshing) return true;
  const reason = c.body?.notChecked?.reason;
  return (!!reason && reason !== "disabled") || (c.body?.unchecked ?? 0) > 0;
}

function resetWorkChecks(): void {
  workChecks = null;
  if (struckTold) struckTold = null;
  workChecksGen = null;
  workChecksRetries = 0;
  if (workChecksTimer) clearTimeout(workChecksTimer);
  workChecksTimer = null;
}

/** Fetch unless an answer for this map is young enough. A new map's marks are
 *  the server's to compute, so a new `runAt` fetches at once. `retryFailed`: a
 *  reader's explicit retry (Respond's ↻) asks again after a failure, whatever its age. */
function ensureWorkChecks(retryFailed = false): void {
  if (!workBody || isThemeMap(workBody.map) || workChecksGen === slot.gen || workChecksTimer) return;
  if (workChecks && workChecks.runAt === workBody.map.runAtMs && !(retryFailed && workChecks.failed) && Date.now() - workChecks.fetchedAt < WORK_CHECKS_TTL_MS) return;
  workChecksRetries = 0;
  fetchWorkChecks();
}

function fetchWorkChecks(): void {
  if (!workBody) return;
  const gen = slot.gen;
  const runAt = workBody.map.runAtMs;
  const startedAt = Date.now();
  workChecksGen = gen;
  fetch(withWiki("/api/wiki/work-map/checks"))
    .then(async (res) => {
      const body = (await res.json().catch(() => null)) as WorkMapChecksBody | null;
      if (!res.ok || !body || typeof body.checked !== "number") throw new Error("HTTP " + res.status);
      return body;
    })
    .then((body) => {
      if (!slotLive(slot, gen)) return;
      workChecksGen = null;
      workChecks = { body, fetchedAt: Date.now(), startedAt, runAt, answerRunAt: runAt, failed: false };
      if (body.refreshing && workChecksRetries < WORK_CHECKS_RETRIES_MAX) {
        workChecksRetries++;
        workChecksTimer = setTimeout(() => {
          workChecksTimer = null;
          fetchWorkChecks();
        }, WORK_CHECKS_RETRY_MS);
      }
      paintWorkCardIfChanged();
      tellStruck();
    })
    .catch(() => {
      if (!slotLive(slot, gen)) return;
      workChecksGen = null;
      workChecks = { body: workChecks?.body ?? null, fetchedAt: Date.now(), startedAt, runAt, answerRunAt: workChecks?.answerRunAt ?? null, failed: true };
      paintWorkCardIfChanged();
    });
}

// ── The tab row and the Sync tab (plan muninn-wiki-status-loop, PR 2) ──
/** The tab per storage key when storage fails: a choice then lasts the page's life. */
const tabMemory = new Map<string, WorkTab>();
function tabStorageKey(): string {
  return WORK_TAB_KEY_PREFIX + readActiveWikiName();
}
function readWorkTab(): WorkTab {
  const key = tabStorageKey();
  if (tabMemory.has(key)) return tabMemory.get(key)!;
  try {
    return parseWorkTab(localStore()?.getItem(key));
  } catch {
    return "overview";
  }
}
/** The Sync rows' run views: Run now's own, and the Work map row from the card's Re-organize. */
function syncRuns(now: number): SyncView["runs"] {
  const wm = workMapRunView(workRefresh, now);
  return wm ? { ...sourceRuns, "work-map": wm } : sourceRuns;
}

/** Open `tab`, keep it for this wiki, and focus its tab. */
function setWorkTab(tab: WorkTab): void {
  const key = tabStorageKey();
  try {
    const store = localStore();
    if (!store) throw new Error("no storage");
    store.setItem(key, tab);
    tabMemory.delete(key);
  } catch {
    tabMemory.set(key, tab);
  }
  paintWorkCard({ sel: "#" + workTabId(tab) });
  if (tab === "sync") refreshSources("tab-sync");
  // Opening Status or Respond again after a failed read is a retry.
  if ((tab === "status" || tab === "respond") && statusList.failed && !statusLoading) loadStatus();
}

// ── The Respond tab (plan muninn-wiki-status-loop, PR 4) ──
/** Items whose score breakdown is open, by queue key. */
const respondOpen = new Set<string>();
let respondBatch: BatchView = { phase: "idle" };
/** What became of the answer whose reply the batch lost, as the inbox knows it at each paint. */
let batchLost: LostAnswer | null = null;
/** Counts three of the card's changes that put another control under the pointer: the batch's steps, a Respond Done
 *  and an Overview ✓ that removes its row. Not counted yet: a «+N more» that a link replaces. `batchSeqStep` is the
 *  count at the current click sequence's first press. */
let batchStepNo = 0;
let batchSeqStep = 0;

function resetRespond(): void {
  respondOpen.clear();
  respondBatch = { phase: "idle" };
  batchStepNo++;
}

/** Where focus goes when the batch reaches each step: never a control that activates. */
const BATCH_STEP_FOCUS: Record<BatchView["phase"], string> = {
  idle: '[data-rs-group="default"] > .wiki-rs-cap',
  confirm: "#wikiRsBatchConfirm",
  sending: "#wikiRsBatchBox",
  done: "#wikiRsBatchBox",
};

/** Every batch step change. The rule: (1) focus moves to the new step's own target, never a control that activates,
 *  and only when it was in the batch; (2) a later press (`detail` > 1) of a click sequence begun before the change is
 *  swallowed (`initStartCards`). A key repeat or a second key then meets no control, so it needs no rule of its own. */
function toBatchStep(next: BatchView): void {
  const active = typeof document !== "undefined" ? document.activeElement : null;
  const inBatch = !!active?.closest?.("#wikiWorkCard .wiki-rs-batch, #wikiWorkCard [data-rs-batch]");
  respondBatch = next;
  batchStepNo++;
  const focus = inBatch ? { sel: BATCH_STEP_FOCUS[next.phase] } : undefined;
  if (next.phase === "done") paintBatchProgress(focus);
  else paintWorkCard(focus);
}

/** The queue from what the card already holds: the map, the GitHub check's answer for it, the inbox, the Status list.
 *  `joined` gives each `waits` as the join rewrote it; the batch, which reads no waits, passes none. */
function respondQueue(now: number, joined?: JoinedWorkMap<CardPage>): { queue: RespondQueue; missing: Omit<RespondTabInput["missing"], "status"> } {
  const map = workBody!.map as WorkMap;
  const runAt = map.runAtMs;
  const checks = workChecks && workChecks.answerRunAt === runAt && workChecks.body ? workChecks.body.needs : null;
  const inbox = inboxForRespond();
  const queue = buildRespondQueue({
    needs: joined ? needsWithJoinedWaits(map.needsYou, joined.needsYou) : map.needsYou,
    efforts: map.efforts,
    done: parseDone(readDoneRaw(), runAt),
    checks,
    cards: inbox.body?.cards ?? null,
    hiddenCard: (c) => inboxCardKept(c as InboxCard),
    status: statusList.body?.rows ?? null,
    now,
    today: osloDay(now),
  });
  const checksFailed = !!workChecks?.failed && workChecksGen !== slot.gen;
  return {
    queue,
    missing: {
      inbox: inbox.waiting ? "reading" : inbox.failed ? { failed: inbox.failed, stale: !!inbox.body } : null,
      checks: checks === null ? (checksFailed ? "failed" : "reading") : checksFailed ? "stale" : null,
    },
  };
}

function respondHtml(pages: readonly CardPage[], now: number): string {
  const joined = joinWorkMap(workBody!.map as WorkMap, pages, now) as JoinedWorkMap<CardPage>;
  const { queue, missing } = respondQueue(now, joined);
  const byKey = new Map<string, CardPage>(pages.map((p) => [normalizeRelPath(p.relPath), p]));
  const titleOf = (rel: string) => {
    const p = byKey.get(normalizeRelPath(rel));
    return p ? p.displayTitle ?? p.title : rel.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
  };
  // Overview's own reading of the check; the day as the queue's facts write it, so a row's note and its score reason name one day.
  // Overview's card writes the viewer's day, so late on a UTC day the two tabs differ by one.
  const marks = needMarksReader((workBody!.map as WorkMap).needsYou, workChecksView(), (workBody!.map as WorkMap).runAtMs, factDay);
  return respondTabHtml(
    {
      queue,
      needTitleHtml: (i) => proseHtml(joined.needsYou[i]?.title ?? "", byKey, pageHref),
      needActionHtml: (i) => proseHtml(joined.needsYou[i]?.action ?? "", byKey, pageHref),
      needNotes: (i) => marks(i).notes,
      hrefFor: pageHref,
      pageTitle: titleOf,
      proseHtml: (s) => proseHtml(s, byKey, pageHref),
      sweptAt: statusList.body?.sweptAt ?? null,
      missing: { ...missing, status: statusList.body ? null : statusList.failed ? "failed" : "reading" },
      view: { open: respondOpen, batch: batchView() },
    },
    wikiReadonlyFlag() || wikiReadonlyWikiFlag(),
  );
}

/** The batch as it reads at this paint. The confirm step leaves out a card with an unsent note, which can be typed
 *  or cleared on Overview while the step is open; a lost reply reads as the inbox has settled it. */
function batchView(): BatchView {
  if (respondBatch.phase === "done" && batchLost) {
    const now = batchLost();
    return { phase: "done", results: respondBatch.results.map((r) => (r.kind === "unknown" ? { ...r, ...now } : r)) };
  }
  if (respondBatch.phase !== "confirm") return respondBatch;
  const hasNote = inboxNotes();
  return { phase: "confirm", cards: respondBatch.cards.filter((c) => !hasNote(c)), held: respondBatch.cards.filter(hasNote) };
}

/** A batch step's paint: a selection inside the batch box (a double click on its send button selects a word
 *  of the box painted under it) does not hold it; a press, or a selection elsewhere on the card, still does. */
function paintBatchProgress(focus?: FocusKey): void {
  batchPaintDue = true;
  paintWorkCard(focus, true);
}

/** «Take the default»: each listed card's recommended choice, one POST at a time; the result per card stays on the tab. */
async function sendDefaultBatch(): Promise<void> {
  const wiki = inboxForRespond().body?.wiki;
  const view = batchView();
  if (view.phase !== "confirm" || !view.cards.length || !wiki) return;
  const cards = view.cards;
  const gen = slot.gen;
  const replies = batchReplies();
  // The box is keyed and focusable: each progress paint re-focuses it (`focusedCardControl`).
  toBatchStep({ phase: "sending", cards, results: [] });
  // The reader confirmed the whole list: a slot change stops the painting, not the sends.
  const results = await runDefaultBatch(wiki, cards, postInboxAnswer, (so) => {
    if (!slotLive(slot, gen)) return;
    respondBatch = { phase: "sending", cards, results: [...so] };
    paintBatchProgress();
  }, inboxNotes());
  // A lost reply is the run's last send. The inbox settles it as one of its own, also when the reader has left the tab.
  const said = replies(results);
  if (!slotLive(slot, gen)) return;
  batchLost = said;
  toBatchStep({ phase: "done", results });
  if (!said) reloadInbox();
}

function handleRespondClick(target: Element): boolean {
  const el = target.closest("#wikiWorkCard [data-rs-score], #wikiWorkCard [data-rs-done], #wikiWorkCard [data-rs-batch], #wikiWorkCard #wikiRespondReload");
  if (!el || !workBody) return false;
  if (el.id === "wikiRespondReload") {
    reloadInbox();
    loadStatus();
    ensureWorkChecks(true);
    paintWorkCard({ sel: "#wikiRespondReload" });
  } else if (el.hasAttribute("data-rs-score")) {
    const key = el.getAttribute("data-rs-score")!;
    if (!respondOpen.delete(key)) respondOpen.add(key);
    paintWorkCard({ sel: `[data-rs-score="${CSS.escape(key)}"]` });
  } else if (el.hasAttribute("data-rs-done")) {
    // The same store as Overview's ✓: the item leaves both for this run. Its row goes and the next row's Done
    // moves under the pointer, so a later press of this click sequence is swallowed (`initStartCards`).
    batchStepNo++;
    writeDoneRaw(writeDone(readDoneRaw(), workBody.map.runAtMs, el.getAttribute("data-rs-done")!, true));
    paintWorkCard({ sel: "#" + workTabId("respond") });
  } else {
    const act = el.getAttribute("data-rs-batch");
    if (act === "open" && respondBatch.phase !== "sending") {
      const cards = defaultBatch(respondQueue(Date.now()).queue).map((c) => ({ relPath: c.relPath, id: c.id, recommendation: c.recommendation, question: c.question || c.title, ...(c.questionHash ? { questionHash: c.questionHash } : {}), ...(c.moved ? { moved: c.moved } : {}) }));
      toBatchStep(cards.length ? { phase: "confirm", cards } : { phase: "idle" });
    } else if (act === "send") void sendDefaultBatch();
    else if ((act === "cancel" || act === "close") && respondBatch.phase !== "sending") toBatchStep({ phase: "idle" });
  }
  return true;
}

// ── The Status tab (plan muninn-wiki-status-loop, PR 3) ──
/** The last `GET /api/wiki/status` answer for the card on the slot. */
let statusList: { body: StatusListBody | null; failed: boolean } = { body: null, failed: false };
let statusLoading = false;
let statusSeq = 0;
/** A write's or a copy's state per row (relPath). */
let statusRuns: Partial<Record<string, StatusRowRun>> = {};
/** Rows whose reasons are open. */
const statusOpen = new Set<string>();
/** A write's answer per row and the newest read number sent before it: an older read's row does not overwrite it. */
const statusPatches = new Map<string, { after: number; patch: Partial<StatusRow> }>();
/** Rows whose write got no answer in time, with the newest read number sent before: writes wait for a later read. */
const statusUnsure = new Map<string, number>();
/** Rows of those whose reply was lost: the read that settles one says what the page holds. */
const statusLost = new Set<string>();
const statusReads = new LostReplyReads();
/** Plans that had left the list when the read after their write came, by relPath: they have no row to say it on. */
const statusLeft = new Map<string, string>();
let statusReadCtl: AbortController | null = null;

function resetStatus(): void {
  statusList = { body: null, failed: false };
  statusLoading = false;
  statusSeq++;
  statusRuns = {};
  statusOpen.clear();
  statusPatches.clear();
  statusUnsure.clear();
  statusLost.clear();
  statusLeft.clear();
  statusReadCtl?.abort();
  statusReadCtl = null;
}

/** What the tab is drawn from, and what the write guard reads: one rule for both. */
function statusView(): StatusView {
  return { runs: statusRuns, open: statusOpen, readonly: wikiReadonlyFlag() || wikiReadonlyWikiFlag(), askOff: wikiDiscussRefused(), reading: statusLoading, left: statusLeft, unsure: new Set(statusUnsure.keys()) };
}

/** A request the Status tab bounds at {@link STATUS_REQUEST_TIMEOUT_MS}; `done()` clears the bound once the body is read. */
function boundedStatusFetch(url: string, init: RequestInit = {}): { res: Promise<Response>; ctl: AbortController; timedOut: () => boolean; done: () => void } {
  const ctl = new AbortController();
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    ctl.abort();
  }, STATUS_REQUEST_TIMEOUT_MS);
  return { res: fetch(url, { ...init, signal: ctl.signal }), ctl, timedOut: () => fired, done: () => clearTimeout(timer) };
}

/** A good read `seq`: a write answered after it was sent keeps its row; one sent after settles the row. */
function settleStatusRead(body: StatusListBody, seq: number): StatusListBody {
  for (const r of body.rows) statusLeft.delete(r.relPath);
  for (const [rel, after] of statusUnsure) {
    if (seq <= after) continue;
    statusUnsure.delete(rel);
    const lost = statusLost.delete(rel);
    const row = body.rows.find((r) => r.relPath === rel);
    if (!row) statusLeft.set(rel, statusList.body?.rows.find((r) => r.relPath === rel)?.title ?? rel);
    else if (lost) statusRuns = { ...statusRuns, [rel]: { phase: "message", text: `Read again: the page says ${row.planStatus ?? "no status"}${row.statusDate ? `, status date ${row.statusDate}` : ""}.`, tone: "info" } };
  }
  if (!statusPatches.size) return body;
  const rows = body.rows.map((r) => {
    const p = statusPatches.get(r.relPath);
    return p && seq <= p.after ? { ...r, ...p.patch } : r;
  });
  for (const [rel, p] of statusPatches) if (seq > p.after) statusPatches.delete(rel);
  return { ...body, rows };
}

/** Read the list again; the newest read wins. */
function loadStatus(): void {
  const gen = slot.gen;
  const seq = ++statusSeq;
  statusLoading = true;
  // Writes wait for the read: they would send the hashes it is about to replace. A retry
  // after a failure shows the read too; the first read is painted by the paint that called it.
  if (statusList.body || statusList.failed) paintWorkCardIfChanged();
  statusReadCtl?.abort(); // a newer read replaces the one in flight
  const req = boundedStatusFetch(withWiki("/api/wiki/status"));
  statusReadCtl = req.ctl;
  req.res
    .then(async (res) => {
      const body = (await res.json().catch(() => null)) as StatusListBody | null;
      if (!res.ok || !body || !Array.isArray(body.rows)) throw new Error("HTTP " + res.status);
      return body;
    })
    .then((body) => {
      if (!slotLive(slot, gen) || seq !== statusSeq) return;
      statusLoading = false;
      statusList = { body: settleStatusRead(body, seq), failed: false };
      paintWorkCardIfChanged();
    })
    // An unanswered read past the bound fails like any failed read: the rows stay, writes off, ↻ retries.
    .catch(() => {
      if (!slotLive(slot, gen) || seq !== statusSeq) return;
      statusLoading = false;
      statusList = { ...statusList, failed: true };
      if (statusLost.size) statusReads.again(() => slotLive(slot, gen) && seq === statusSeq && loadStatus());
      if (statusReads.over)
        for (const rel of statusLost) statusRuns = { ...statusRuns, [rel]: { phase: "message", text: "The reply was lost and the pages could not be read: whether this one was saved is not known. ↻ reads them again.", tone: "warn" } };
      paintWorkCardIfChanged();
    })
    .finally(req.done);
}

/** Still right or Set status on one row, with the whole-file hash the row was drawn with. */
function statusWrite(rel: string, action: "still-right" | "set-status", status?: string): void {
  const row = statusList.body?.rows.find((r) => r.relPath === rel);
  // The markup's rule: a paint a selection holds back can leave a control live that this refuses.
  if (!row || !statusRowWritable(row, statusView(), statusList.failed)) return;
  const gen = slot.gen;
  statusRuns = { ...statusRuns, [rel]: { phase: "posting" } };
  paintWorkCard();
  const req = boundedStatusFetch(withWiki("/api/wiki/plan-status"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ relPath: rel, action, ...(status ? { status } : {}), baseHash: row.fileHash }),
  });
  req.res
    .then(async (r) => {
      const data: unknown = await r.json().catch(() => null);
      if (!slotLive(slot, gen)) return;
      if (readWriteReply(r.status, data).kind === "unknown") return statusReplyLost(rel);
      const body = data as Record<string, unknown>;
      const said = statusWriteText(r.status, body);
      const closed = r.ok && typeof body.planStatus === "string" && !OPEN_PLAN_STATUSES.has(body.planStatus);
      statusRuns = { ...statusRuns, [rel]: { phase: "message", ...(closed ? { ...said, text: `${said.text} The plan is ${body.planStatus} now and leaves this list at the next read (↻).` } : said) } };
      if (r.ok && statusList.body) {
        // The row's own answer: its new status, date and hash, kept over any read sent before it.
        const cur = statusList.body.rows.find((x) => x.relPath === rel);
        const patch: Partial<StatusRow> = {
          planStatus: (body.planStatus as string) ?? cur?.planStatus ?? null,
          statusDate: (body.statusDate as string) ?? cur?.statusDate ?? null,
          fileHash: (body.hash as string) ?? cur?.fileHash ?? null,
        };
        statusPatches.set(rel, { after: statusSeq, patch });
        const rows = statusList.body.rows.map((x) => (x.relPath === rel ? { ...x, ...patch } : x));
        statusList = { ...statusList, body: { ...statusList.body, rows } };
      }
      paintWorkCard();
      if (r.ok && !closed) loadStatus();
    })
    .catch(() => {
      if (!slotLive(slot, gen)) return;
      if (!req.timedOut()) return statusReplyLost(rel);
      // Past the bound the server may still write (the abort does not stop it), so a ↻ can read the old state;
      // the row's hash may be old either way, so it waits for a fresh read and the next write's 409 check guards it.
      statusUnsure.set(rel, statusSeq);
      const text = `No answer within ${STATUS_REQUEST_TIMEOUT_MS / 1000} s: whether the page was saved is unknown, and the server may still be writing it. ↻ shows the page as it is when you press it.`;
      statusRuns = { ...statusRuns, [rel]: { phase: "message", text, tone: "warn" } };
      paintWorkCard();
    })
    .finally(req.done);
}

/** A write whose reply was not muninn's own (`write-reply.ts`): the page may be saved, so the row waits for a read
 *  sent after it, which is sent here. */
function statusReplyLost(rel: string): void {
  statusUnsure.set(rel, statusSeq);
  statusLost.add(rel);
  statusReads.start();
  statusRuns = { ...statusRuns, [rel]: { phase: "message", text: "The reply was lost: the page may or may not have been saved. Reading the pages again…", tone: "warn" } };
  paintWorkCard();
  loadStatus();
}

/** Copy Jira comment: the row's fixed text to the clipboard. */
function copyJiraComment(rel: string): void {
  const text = statusList.body?.rows.find((r) => r.relPath === rel)?.jiraComment;
  if (!text) return;
  const said = (ok: boolean): StatusRowRun => ({ phase: "message", text: ok ? "Copied the Jira comment." : "Couldn’t copy: the browser refused the clipboard.", tone: ok ? "info" : "warn" });
  const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!clip) {
    statusRuns = { ...statusRuns, [rel]: said(false) };
    return paintWorkCard();
  }
  clip.writeText(text).then(
    () => { statusRuns = { ...statusRuns, [rel]: said(true) }; paintWorkCard(); },
    () => { statusRuns = { ...statusRuns, [rel]: said(false) }; paintWorkCard(); },
  );
}

/** The last `GET /api/wiki/sources` answer for the card on the slot; `fetchedAt` is when the last read settled. */
let sources: { body: SourcesBody | null; failed: boolean; fetchedAt: number } = { body: null, failed: false, fetchedAt: 0 };
/** Every read gets the next number; only the newest one's answer is used. */
let sourcesSeq = 0;
/** The number of the read in flight, if any. */
let sourcesInFlight: number | null = null;
/** Failed reads in a row since the last good one. */
let sourcesFailures = 0;
/** Run now's state per source id; `after` is the read number when the POST answered. */
let sourceRuns: Partial<Record<string, SourceRunView & { after?: number; clearWhenIdle?: boolean }>> = {};
let sourcesTimer: ReturnType<typeof setTimeout> | null = null;
/** The boot line the sources were last read again for; "" before the first this page saw. */
let sourcesBootKey = "";
/** The first boot line waits on the read in flight: its answer tells whether the line needs a read of its own. */
let sourcesBootCheck = false;
/** The read in flight's abort and when it was sent (table row 3's bound). */
let sourcesCtl: AbortController | null = null;
let sourcesSentAt = 0;
let sourcesVisibilityListening = false;
/** Table row 7 for the card: a pill left open for a day ages. */
const SOURCES_IDLE_MS = 5 * 60_000;

function resetSources(): void {
  sources = { body: null, failed: false, fetchedAt: 0 };
  sourcesInFlight = null;
  sourcesFailures = 0;
  sourceRuns = {};
  if (sourcesTimer) clearTimeout(sourcesTimer);
  sourcesTimer = null;
}

/** The card shows a work map's tabs: in the slot, in the document, laid out, and the browser tab visible. */
function sourcesOnScreen(): boolean {
  if (slot.kind !== "card" || !workBody || isThemeMap(workBody.map)) return false;
  if (typeof document === "undefined" || document.visibilityState === "hidden") return false;
  const el = document.getElementById("wikiWorkCard") as (HTMLElement & { checkVisibility?: () => boolean }) | null;
  if (!el || !el.isConnected) return false;
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : el.getClientRects().length > 0;
}

function sourcesRunning(): boolean {
  if (sources.body?.entries.some((e) => e.running)) return true;
  return Object.values(sourceRuns).some((r) => r?.phase === "posting" || (r?.phase === "message" && !!r.busy));
}

/** Feed the refresh table (`sources-refresh.ts`) one event and do what it answers. */
function refreshSources(trigger: SourcesTrigger): void {
  if (!sourcesVisibilityListening && typeof document !== "undefined" && typeof document.addEventListener === "function") {
    sourcesVisibilityListening = true;
    document.addEventListener("visibilitychange", () => refreshSources(document.visibilityState === "visible" ? "visible" : "tick"));
  }
  if (sourcesTimer) clearTimeout(sourcesTimer);
  sourcesTimer = null;
  const d = decideSourcesRefresh({
    now: Date.now(),
    onScreen: sourcesOnScreen(),
    inFlight: sourcesInFlight !== null,
    hasBody: !!sources.body,
    settledAt: sources.fetchedAt,
    failures: sourcesFailures,
    running: sourcesRunning(),
    idleMs: SOURCES_IDLE_MS,
    sentAt: sourcesSentAt,
    trigger,
  });
  if (d.act === "fetch") {
    fetchSources();
    refreshSources("tick"); // row 3: the bound's timer for the read just sent
  } else if (d.act === "abort") {
    sourcesCtl?.abort();
    sourcesReadFailed();
  } else if (d.act === "poll" || d.act === "wait-answer") {
    const gen = slot.gen;
    sourcesTimer = setTimeout(() => {
      sourcesTimer = null;
      if (slotLive(slot, gen)) refreshSources("tick");
    }, d.inMs);
  }
}

/** A good answer to read `seq` settles each Run now answered before it was sent: the button is the
 *  server's again, and a start's message goes once its row no longer runs. */
function settleSourceRuns(body: SourcesBody, seq: number): void {
  let next: typeof sourceRuns | null = null;
  for (const [id, run] of Object.entries(sourceRuns)) {
    if (!run || run.phase !== "message" || run.after === undefined || seq <= run.after) continue;
    next ??= { ...sourceRuns };
    const running = !!body.entries.find((e) => e.id === id)?.running;
    if (run.clearWhenIdle && !running) delete next[id];
    else if (run.busy) next[id] = { ...run, busy: false };
  }
  if (next) sourceRuns = next;
}

/** The first boot line this page saw: read again (row 2) unless the answer in hand shows it; a read in flight decides on landing. */
function checkFirstBootLine(): void {
  if (!sourcesBootCheck || sourcesInFlight !== null) return;
  sourcesBootCheck = false;
  const text = currentBootLine()?.text;
  // `muninnEntry` (src/wiki/sources/entries.ts) ends the row's note with "; " and the line's text.
  const note = sources.body?.entries.find((e) => e.id === "muninn")?.note ?? "";
  if (text !== undefined && !note.endsWith("; " + text)) refreshSources("boot-line");
}

/** A read failed or was aborted past its bound: count it, then plan again (rows 5/6). */
function sourcesReadFailed(): void {
  sourcesCtl = null;
  sourcesInFlight = null;
  sourcesFailures++;
  sources = { ...sources, failed: true, fetchedAt: Date.now() };
  // The button waits on a read that failed: it is the server's again on the next good one.
  paintWorkCardIfChanged();
  refreshSources("tick");
}

function fetchSources(): void {
  const gen = slot.gen;
  const seq = ++sourcesSeq;
  sourcesInFlight = seq;
  sourcesCtl?.abort(); // a forced read (row 2) replaces the one in flight
  const ctl = new AbortController();
  sourcesCtl = ctl;
  sourcesSentAt = Date.now();
  fetch(withWiki("/api/wiki/sources"), { signal: ctl.signal })
    .then(async (res) => {
      const body = (await res.json().catch(() => null)) as SourcesBody | null;
      if (!res.ok || !body || !Array.isArray(body.entries)) throw new Error("HTTP " + res.status);
      return body;
    })
    .then((body) => {
      if (!slotLive(slot, gen) || seq !== sourcesSeq || ctl.signal.aborted) return;
      sourcesCtl = null;
      sourcesInFlight = null;
      sourcesFailures = 0;
      sources = { body, failed: false, fetchedAt: Date.now() };
      settleSourceRuns(body, seq);
      checkFirstBootLine();
      paintWorkCardIfChanged();
      refreshSources("tick");
    })
    .catch(() => {
      // An abort was counted where it was decided (row 3), or replaced by a newer read.
      if (!slotLive(slot, gen) || seq !== sourcesSeq || ctl.signal.aborted) return;
      sourcesReadFailed();
    });
}

/** Run now on the Status sweep row. */
function runStatusSweep(): void {
  const cur = sourceRuns["status-sweep"];
  if (cur?.phase === "posting" || (cur?.phase === "message" && cur.busy)) return;
  const gen = slot.gen;
  sourceRuns = { ...sourceRuns, "status-sweep": { phase: "posting" } };
  paintWorkCard({ sel: "#wikiSourcesRun-status-sweep" });
  fetch(withWiki("/api/wiki/status-sweep/run"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    .then(async (r) => {
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!slotLive(slot, gen)) return;
      sourceRuns = { ...sourceRuns, "status-sweep": { phase: "message", ...sourceRunText(r.status, body), busy: true, after: sourcesSeq, clearWhenIdle: r.status === 202 } };
      paintWorkCard();
      refreshSources("run-answered");
    })
    .catch(() => {
      if (!slotLive(slot, gen)) return;
      sourceRuns = { ...sourceRuns, "status-sweep": { phase: "message", text: "Run now failed: the server did not answer.", tone: "warn" } };
      paintWorkCard();
    });
}

/** A GET this instance answered without a map body: an HTTP error, or a 2xx
 *  whose body is not a JSON object (a proxy's login page). */
class WorkMapHttpError extends Error {
  constructor(readonly status: number) {
    super("HTTP " + status);
  }
}

async function fetchWorkMapBody(fresh = false): Promise<WorkMapGetBody> {
  const r = deps.fetchWorkMap
    ? await deps.fetchWorkMap(fresh)
    : await fetch(withWiki("/api/wiki/work-map")).then(async (res) => ({ ok: res.ok, status: res.status, body: (await res.json().catch(() => null)) as unknown }));
  if (!r.ok) throw new WorkMapHttpError(r.status);
  const body = r.body;
  if (!body || typeof body !== "object") throw new WorkMapHttpError(r.status);
  return body as WorkMapGetBody;
}

/** One GET, retried once after `WORK_GET_RETRY_MS` when the request itself
 *  failed (not when the instance answered). */
async function fetchWorkMapBodyRetry(): Promise<WorkMapGetBody> {
  try {
    return await fetchWorkMapBody();
  } catch (err) {
    if (err instanceof WorkMapHttpError) throw err;
    await new Promise((r) => setTimeout(r, WORK_GET_RETRY_MS));
    return fetchWorkMapBody();
  }
}

const askPictures = (runAt: number): PicturesQuestion => askThemePictures(withWiki("/api/wiki/theme-facts"), runAt);

/** A themes map lands with its pictures, or without them when they take too long. For the run the card stands with, it keeps what it has. */
async function withPictures(body: WorkMapGetBody, asked?: PicturesQuestion): Promise<WorkMapGetBody & Pick<LandedMap, "pictures">> {
  if (!body.map || !isThemeMap(body.map)) return body;
  const run = body.map.runAtMs;
  const standing = () => (workBody?.map.runAtMs === run ? workBody : null);
  const pictures = standing() ? null : await picturesInTime(asked?.run === run ? asked : askPictures(run));
  return { ...body, pictures: (standing() ?? { pictures }).pictures };
}

/** The card has a themes map. A newer one that lands then waits for a press or a selection on it to end. */
function themesCardStands(): boolean {
  return !!workBody && isThemeMap(workBody.map);
}

function loadWorkMap(): void {
  const gen = slot.gen;
  if (workLoadGen === gen) return;
  workLoadGen = gen;
  const asked = deps.workMapThemes?.() && slot.runAt !== null ? askPictures(slot.runAt) : undefined;
  const settle = (): boolean => {
    if (workLoadGen === gen) workLoadGen = null;
    return slotLive(slot, gen);
  };
  fetchWorkMapBodyRetry()
    .then((body) => withPictures(body, asked))
    .then((body) => {
      if (!settle()) return;
      if (!body.map) return transition({ type: "get-refused", gen });
      transition({ type: "get-map", gen });
      if (slot.kind !== "card") return;
      const prevRunAt = workBody?.map.runAtMs ?? null;
      const waits = themesCardStands();
      workBody = body as LandedMap;
      paintWorkCard(undefined, waits);
      if (prevRunAt !== null && prevRunAt !== workBody.map.runAtMs) refreshSources("adopt");
      askBootLine(placeLandedBootLine, workCardShowing);
      // A wiki outside the decision triage's scope answers 404: the card shows no Decisions section.
      if (!isThemeMap(workBody.map)) loadInbox(withWiki("/api/wiki/decision-inbox"));
    })
    .catch((err) => {
      if (!settle()) return;
      // The instance will not serve this map (4xx, or a 2xx that is not JSON),
      // or the network failed twice: What's new takes the slot. A 5xx keeps
      // the card's Retry.
      if (!(err instanceof WorkMapHttpError) || err.status < 500) return transition({ type: "get-refused", gen });
      transition({ type: "get-5xx", gen });
      const el = document.getElementById("wikiWorkCard");
      if (el && slot.kind === "card-error") paintWorkError(el);
    });
}

function startWorkMapRefresh(): void {
  if (!workBody || workRefresh.phase === "running") return;
  const prevRunAt = workBody.map.runAtMs;
  const gen = slot.gen;
  workRefresh = { phase: "running", startedAt: Date.now() };
  paintWorkCard();
  // Never `force`: the route's 10-minute cooldown answers a second click.
  fetch(withWiki("/api/wiki/work-map/refresh"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  })
    .then(async (r) => {
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!slotLive(slot, gen)) return;
      if (r.status !== 202) {
        workRefresh = { phase: "message", text: refreshRefusalText(r.status, body, Date.now()), tone: "warn" };
        paintWorkCard();
        return;
      }
      const startedAt = typeof body.startedAt === "number" ? body.startedAt : Date.now();
      workRefresh = { phase: "running", startedAt };
      paintWorkCard();
      refreshSources("run-answered");
      pollWorkMap(prevRunAt, startedAt, Date.now());
    })
    .catch(() => {
      if (!slotLive(slot, gen)) return;
      workRefresh = { phase: "message", text: "Re-organize failed: the server did not answer.", tone: "warn" };
      paintWorkCard();
    });
}

function pollWorkMap(prevRunAt: number, startedAt: number, since: number, failures = 0): void {
  if (workPollTimer) clearTimeout(workPollTimer);
  const gen = slot.gen;
  workPollTimer = setTimeout(() => {
    workPollTimer = null;
    fetchWorkMapBody(true)
      .then((body) => withPictures(body))
      .then((body) => {
        if (!slotLive(slot, gen)) return;
        const waits = themesCardStands();
        const st = pollState(body, prevRunAt, startedAt);
        if (body.map) workBody = body as LandedMap;
        deps.adoptWorkMap?.(body);
        if (st.state === "updated") {
          workRefresh = { phase: "idle" };
        } else if (st.state === "settled") {
          const a = st.attempt;
          workRefresh =
            a.outcome === "ok"
              ? { phase: "message", text: "Re-organized — nothing changed.", tone: "info" }
              : { phase: "message", text: `Re-organize ${a.outcome}${a.error ? ": " + a.error : ""}.`, tone: "warn" };
        } else if (Date.now() - since > WORK_POLL_MAX_MS) {
          workRefresh = { phase: "message", text: "Still organizing — reload later to see the new map.", tone: "info" };
        } else {
          paintWorkCard(undefined, waits);
          return pollWorkMap(prevRunAt, startedAt, since);
        }
        paintWorkCard(undefined, waits);
        refreshSources("adopt");
      })
      .catch(() => {
        if (!slotLive(slot, gen)) return;
        if (failures + 1 >= WORK_POLL_MAX_FAILURES || Date.now() - since > WORK_POLL_MAX_MS) {
          workRefresh = { phase: "message", text: "Couldn’t check on the re-organize — reload to see the new map.", tone: "warn" };
          paintWorkCard();
          return;
        }
        pollWorkMap(prevRunAt, startedAt, since, failures + 1);
      });
  }, WORK_POLL_MS);
}

/** The Your work card's clicks, from the shell's click delegate. True when
 *  the click was the card's. */
export function handleWorkCardClick(target: Element): boolean {
  if (handleInboxClick(target, pageHref)) return true;
  if (handleRespondClick(target)) return true;
  const tabBtn = target.closest("#wikiWorkCard [data-wm-tab], #wikiWorkCard [data-wm-tab-go]");
  if (tabBtn) {
    setWorkTab(parseWorkTab(tabBtn.getAttribute("data-wm-tab") ?? tabBtn.getAttribute("data-wm-tab-go")));
    return true;
  }
  const st = target.closest("#wikiWorkCard [data-st-still], #wikiWorkCard [data-st-copy], #wikiWorkCard [data-st-why], #wikiWorkCard #wikiStatusReload");
  if (st) {
    if (st.id === "wikiStatusReload") {
      // A write in flight keeps its «Saving…» and its buttons off: its answer still lands in the row.
      statusRuns = Object.fromEntries(Object.entries(statusRuns).filter(([, r]) => r?.phase === "posting"));
      loadStatus();
    } else if (st.hasAttribute("data-st-still")) statusWrite(st.getAttribute("data-st-still")!, "still-right");
    else if (st.hasAttribute("data-st-copy")) copyJiraComment(st.getAttribute("data-st-copy")!);
    else {
      const rel = st.getAttribute("data-st-why")!;
      if (!statusOpen.delete(rel)) statusOpen.add(rel);
      paintWorkCard();
    }
    return true;
  }
  if (target.closest("#wikiSourcesReload")) {
    refreshSources("reload");
    return true;
  }
  const srcRun = target.closest("[data-src-run]");
  if (srcRun) {
    const action = srcRun.getAttribute("data-src-run");
    if (action === "status-sweep") runStatusSweep();
    else if (action === "work-map") startWorkMapRefresh();
    return true;
  }
  if (target.closest("#wikiWorkMapRefresh")) {
    startWorkMapRefresh();
    return true;
  }
  if (target.closest("#wikiWorkMapRetry")) {
    loadWorkMap();
    return true;
  }
  const done = target.closest("[data-wm-done]");
  if (done && workBody) {
    const at = Number(done.getAttribute("data-wm-done"));
    // By its key: a newer map can be here while the card waits to be drawn.
    const needs: readonly { kind: string; title: string }[] = workBody.map.needsYou;
    const item = needs.find((n) => needKey(n) === done.getAttribute("data-wm-key"));
    if (item) {
      // The next item's ✓ is painted where this one was: a later press of this click sequence is swallowed, as for Respond's Done.
      batchStepNo++;
      writeDoneRaw(writeDone(readDoneRaw(), workBody.map.runAtMs, needKey(item), true));
      paintWorkCard({ doneAt: at });
    }
    return true;
  }
  const cell = target.closest("[data-wm-cell]");
  if (cell) {
    const name = cell.getAttribute("data-wm-cell") as StripCell;
    stripView = { open: stripView.open === name ? null : name, expanded: false };
    paintWorkCard({ sel: `[data-wm-cell="${name}"]` });
    return true;
  }
  if (target.closest("[data-wm-drill-more]")) {
    const shown = STRIP_ROWS_SHOWN;
    stripView = { ...stripView, expanded: true };
    // The button goes with the expansion; focus lands on the first row it hid.
    paintWorkCard({ sel: `.wiki-wm-drill-row:nth-child(${shown + 1}) a` });
    return true;
  }
  const ghMore = target.closest("[data-wm-gh-more]");
  if (ghMore) {
    const group = ghMore.getAttribute("data-wm-gh-more") as GhFoldedGroup;
    const was = stripView.ghGroups?.[group];
    stripView = { ...stripView, ghGroups: { ...stripView.ghGroups, [group]: was ? "all" : "window" } };
    // As with +N more: the first row the line or the button hid takes focus.
    paintWorkCard({ sel: `[data-wm-gh-group="${group}"] .wiki-wm-drill-row:nth-child(${was ? STRIP_ROWS_SHOWN + 1 : 1}) a` });
    return true;
  }
  const why = target.closest("[data-wm-why]");
  if (why) {
    const key = why.getAttribute("data-wm-why") ?? "";
    if (whyOpen.has(key)) whyOpen.delete(key);
    else whyOpen.add(key);
    paintWorkCard({ why: key });
    return true;
  }
  if (target.closest("#wikiWorkMapRestore")) {
    writeDoneRaw(null);
    paintWorkCard();
    return true;
  }
  return false;
}
