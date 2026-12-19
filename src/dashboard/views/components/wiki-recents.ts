/**
 * The /wiki page rail's recall aids, DOM-free so the whole rule is unit-testable:
 * the **Activity** and **Pinned** sections, the ★ pin state, and the **Jira-key
 * jump**. The localStorage half is `wiki-recents-store.ts`; the ranking behind
 * Activity is `wiki-activity-rank.ts` (the caller hands the result in); the paint
 * is `renderList` in `wiki-rail-controller.ts`.
 *
 * Why: the rail is a flat listing of every page. Activity lifts what changed,
 * a star keeps what the reader chose, and on the melosys wiki pages are also
 * addressed by Jira key, which the substring search matches in title order
 * rather than in "the issue first, then what talks about it" order.
 *
 * **`Recently opened` is gone** (PR 2 of the rail-tuning slate). Activity answers
 * "what happened here" from the wiki's own dates, and a star answers "keep this"
 * deliberately; an automatic list of the last six pages sat folded between them
 * saying neither. The one thing left of it is the prefix below, which the store's
 * one-time purge needs to drop the dead keys.
 *
 * **One function decides the whole rail.** `buildRail` returns the ordered list
 * of headers and rows, so section placement, de-duplication and the row count
 * are one enumerable rule rather than three branches inside a render loop. The
 * count `renderList` shows is derived from what that list actually renders
 * (`shown`), so no arrangement here can make "N / total" a claim about rows that
 * are not on screen.
 */

import { displayTitleOf, isMetaPage, localDay, type WikiFilters, type WikiListing } from "./wiki-filter.ts";
import { WORK_PEEK_MAX, WORK_PEEK_MIN, type ActivityRow } from "./wiki-activity-rank.ts";
import {
  CLOSED_FOLD_PREFIX,
  closedFoldKey,
  defaultOpenGroupKey,
  isSeriesOpenEnd,
  seriesFoldKey,
  seriesKeyOf,
  type RailGroup,
  type RailGroupKind,
} from "./wiki-groups.ts";
import { findPageByRelPath, normalizeRel } from "./wiki-nav.ts";
import type { WorkPlanRef, WorkThreadSession } from "../../../wiki/work-focus.ts";
import type { WorkGroupEvidenceToggles, WorkGroupStop } from "./wiki-work-group-prefs.ts";
import type { SaveSeriesPlan } from "./wiki-work-series.ts";
import type { PickUpRow } from "./wiki-pick-up.ts";
import {
  EFFORT_ALL_PREFIX,
  EFFORT_FOLD_PREFIX,
  effortMayStartOpen,
  EFFORT_ROWS_SHOWN,
  EFFORTS_OPEN_DEFAULT,
  attachDraw,
  EARLIER_KEY_PREFIXES,
  type EarlierChip,
  type RailPreview,
  earlierFoldKeys,
  earlierInFoldKeys,
  railLineageOrder,
  treeDraw,
  type RailTreeDraw,
  effortAllKey,
  effortFoldKey,
  effortFoldOf,
  foldedEffortIds,
  type RailEffort,
  type RailTab,
} from "./wiki-effort-rail.ts";

/** localStorage key prefixes; the wiki's canonical name (`""` for the default
 *  wiki) is appended, so two wikis in one browser never share a list. Versioned
 *  so a future change of the stored shape can start clean.
 *
 *  `RECENTS_KEY_PREFIX` outlives the feature it named: it is the ONE constant the
 *  store's `purgeRecentsKeys` matches on, so the keys a reader already carries
 *  are dropped rather than left behind forever. Nothing reads those keys — the
 *  parse, the writer and `recentsKey()` went with the section. */
export const RECENTS_KEY_PREFIX = "muninn.wiki.recents.v1:";
export const PINS_KEY_PREFIX = "muninn.wiki.pins.v1:";
/** Which groups this reader has OPENED, per wiki. Default is CLOSED, so the
 *  stored list is the exceptions — which is also why a reader who has never
 *  touched the rail carries no key at all. */
export const FOLDS_KEY_PREFIX = "muninn.wiki.folds.v1:";
/** The sort this reader PICKED, per wiki. Absent ⇒ the default (`resolveSortMode`). */
export const SORT_KEY_PREFIX = "muninn.wiki.sort.v1:";
/** The Related work order this reader PICKED, per wiki. Absent ⇒ strongest. */
export const RELATED_ORDER_KEY_PREFIX = "muninn.wiki.related-order.v1:";
/** The work thread this reader PINNED, per wiki (D7): ONE page relPath, and the
 *  pinned thread is whichever thread holds that page as a focus page — so the
 *  pin survives the thread growing or merging. Absent ⇒ no pin. */
export const THREAD_PIN_KEY_PREFIX = "muninn.wiki.threadPin.v1:";
/** The rail tab this reader CHOSE, per wiki (plan `muninn-wiki-rail-tabs`,
 *  PR 1). Absent ⇒ Efforts, the tab that opens first. */
export const RAIL_TAB_KEY_PREFIX = "muninn.wiki.railTab.v1:";
/** A work-thread card's fold key prefix. Never a bare relPath: that spelling is
 *  the page's own attachment-group key, and the card would toggle it too. */
export const THREAD_FOLD_PREFIX = "thread:";
/** A work-thread GROUP card's fold key prefix (`group:series:…`,
 *  `group:project:…`, `group:anchor:…`), a namespace apart from `thread:`, so
 *  a group and its child fold separately. */
export const GROUP_FOLD_PREFIX = "group:";
/** A Sessions-stop card's fold key prefix (`session:<provider:id>`, PR 4). */
const SESSION_FOLD_PREFIX = "session:";
/** At most this many work-thread cards render (D6), a group card counting once. */
export const THREAD_CARDS_MAX = 5;
/** A group card shows this many children; `+ N more threads` shows the rest. */
export const GROUP_CHILDREN_SHOWN = 3;

/** Pins are the reader's own choice, so the cap is only a bound on the stored
 *  string — but it is enforced on READ as well as on write, so a hand-edited or
 *  corrupted key cannot make the rail unusable. Read and write share the number
 *  so a list AT the cap survives a round trip; the entries themselves do not
 *  round-trip unchanged, since a read normalizes them. */
export const PINS_MAX = 50;
/** How many jump rows render. The header still reports the true total, so a key
 *  with 30 references says so rather than silently showing 8. */
export const JUMP_MAX = 8;
/** How many of a series' Activity-ranked pages a CLOSED series row shows under
 *  it in Activity. The rest sit behind the `+N more` row. */
export const SERIES_PEEK_MAX = 3;
/** A series moves to the foot of an effort fold when that ONE fold holds at
 *  least this percentage of the series' pages (`g.total`): plan
 *  `muninn-wiki-rail-earlier-work`, D8 as amended by D10. The line sits in the
 *  gap between 37% and 41% that no overlapping series on mimir or
 *  melosys-kode-wiki fell in on 2026-12-05 (the plan's «Why a 40% cut-off»). */
export const SERIES_HOST_MIN_PCT = 40;

export function pinsKey(wiki: string): string {
  return PINS_KEY_PREFIX + wiki;
}

/**
 * How many fold keys are stored. A bound on the stored string, nothing else —
 * the same settlement `PINS_MAX` makes, enforced on read as well as on write so
 * a hand-edited key cannot make the rail unusable.
 */
export const FOLDS_MAX = 200;

/**
 * How many work-thread fold keys (`thread:…` and `closed:thread:…`) are stored,
 * bounded APART from `FOLDS_MAX`. A thread's key changes as threads merge or age
 * out, so each change leaves an orphan; sharing the cap let those evict the
 * reader's own family, month and page folds. At most 5 cards render.
 */
export const THREAD_FOLDS_MAX = 20;

/** Group fold keys (`group:…` and `closed:group:…`), bounded apart from both
 *  the reader's folds and the thread folds, for the same orphan reason: a
 *  group's key follows its name, which moves as threads join and leave. */
export const GROUP_FOLDS_MAX = 20;

/** Effort fold keys (`effort:…`, `closed:effort:…` and the «+N more» key
 *  `effort-all:…`), bounded apart from the reader's folds: a map run can
 *  rename or drop an effort, so its keys orphan the way a thread's do. An
 *  effort stores at most two keys (its fold key, `effort-all:`), so 40 covers
 *  20 efforts; mimir's map held 16 on 2026-10-30. */
export const EFFORT_FOLDS_MAX = 40;

/** Earlier work's fold keys (`earlier:…`, `earlier-in:…` and their «+N more»
 *  keys), bounded apart from a living effort's: the Earlier tab holds more
 *  efforts than the map does. At most two keys a fold, so 120 covers 60. */
export const EARLIER_FOLDS_MAX = 120;

/** What a raw read may hold before `capFolds` sorts it out: every cap plus
 *  room for the mode keys. */
export const FOLDS_READ_MAX = FOLDS_MAX + THREAD_FOLDS_MAX + GROUP_FOLDS_MAX + EFFORT_FOLDS_MAX + EARLIER_FOLDS_MAX + 16;

export function foldsKey(wiki: string): string {
  return FOLDS_KEY_PREFIX + wiki;
}

export function sortKey(wiki: string): string {
  return SORT_KEY_PREFIX + wiki;
}

export function relatedOrderKey(wiki: string): string {
  return RELATED_ORDER_KEY_PREFIX + wiki;
}

export function threadPinKey(wiki: string): string {
  return THREAD_PIN_KEY_PREFIX + wiki;
}

export function railTabKey(wiki: string): string {
  return RAIL_TAB_KEY_PREFIX + wiki;
}

/** A work thread's fold key, normalized: `thread:<key relPath>`. */
export function threadFoldKey(threadKey: string): string {
  return normalizeFoldKey(THREAD_FOLD_PREFIX + threadKey);
}

/** A stored thread pin read back: one normalized relPath, or `null` for an
 *  absent, blank or non-string value. */
export function parseThreadPin(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = normalizeRel(raw.trim());
  return v || null;
}

/**
 * One tab's view of the thread pin (D7). `held` is what the rail renders from.
 * `known` is the value this tab last READ from storage or WROTE to it
 * successfully — `undefined` while storage has never been readable. Keeping the
 * two apart is what lets a failed write keep the pin (`held` moves, `known`
 * does not) and what tells another tab's write from this tab's own.
 */
export interface ThreadPinState {
  held: string | null;
  known: string | null | undefined;
}

/** What asks the pin to decide. `stored` is the key as read now, `undefined`
 *  when the read threw. `anchor` is `threadPinAnchor` over `held`. */
export type ThreadPinTrigger =
  | { kind: "boot"; stored: string | null | undefined }
  | { kind: "storage"; stored: string | null | undefined; booted: boolean }
  | { kind: "click"; value: string | null }
  | { kind: "render"; stored: string | null | undefined; focused: boolean; anchor: string | null };

/** The decision: the next state, the value to write (`write: false` writes
 *  nothing; the caller writes, then settles with `threadPinSettle`), and
 *  whether a `storage` event repaints the rail — only once it has rendered,
 *  and only when the held pin changed. */
export interface ThreadPinStep {
  state: ThreadPinState;
  write: false | { value: string | null };
  repaint: boolean;
}

/**
 * The thread pin's state table (D7), one row per `case` — the rows and their
 * proof are in `src/wiki/CLAUDE.md` ("Order and pin"). Two rules carry it:
 *
 *  - Only a click, or a render this tab caused while it has document focus,
 *    writes. A `storage` event never writes and the render it causes runs no
 *    step at all, so one tab's write can never cause another tab's: no write
 *    loop between any number of tabs.
 *  - A render writes only while storage still holds `known`. A value this tab
 *    did not read or write is adopted, never overwritten.
 */
export function threadPinStep(state: ThreadPinState, t: ThreadPinTrigger): ThreadPinStep {
  const none = (s: ThreadPinState): ThreadPinStep => ({ state: s, write: false, repaint: false });
  switch (t.kind) {
    case "boot":
      return none(t.stored === undefined ? { held: null, known: undefined } : { held: t.stored, known: t.stored });
    case "storage": {
      if (t.stored === undefined) return none(state);
      return { state: { held: t.stored, known: t.stored }, write: false, repaint: t.booted && t.stored !== state.held };
    }
    case "click":
      // The reader's explicit choice: written whatever storage holds.
      return { state: { held: t.value, known: state.known }, write: { value: t.value }, repaint: false };
    case "render": {
      const next = t.anchor ?? state.held;
      // Unreadable storage: no compare is possible, so nothing is written.
      if (t.stored === undefined) return none({ held: next, known: state.known });
      // Storage became readable: what it holds is now known; this tab's own
      // pin (a click whose write failed) stays and is written on a later render.
      if (state.known === undefined) return none({ held: state.held ?? t.stored, known: t.stored });
      // Another tab changed the key and this tab never heard: adopt it.
      if (t.stored !== state.known) return none({ held: t.stored, known: t.stored });
      const moved = { held: next, known: state.known };
      return t.focused && next !== t.stored ? { state: moved, write: { value: next }, repaint: false } : none(moved);
    }
  }
}

/** After the write a step asked for: storage holds `value` only when it took. */
export function threadPinSettle(state: ThreadPinState, value: string | null, ok: boolean): ThreadPinState {
  return ok ? { held: state.held, known: value } : state;
}

/** Does a `storage` event concern the pin of `wiki`? `null` is a `clear()`. */
export function storageEventTouchesThreadPin(key: string | null, wiki: string): boolean {
  return key === null || key === threadPinKey(wiki);
}

/** Related work's two orders. `strongest` is the server's; `newest` re-sorts on
 *  the worked-on axis the row's age shows. */
export type RelatedOrder = "strongest" | "newest";

/** Parse a stored order; anything else is the default. */
export function parseRelatedOrder(raw: string | null | undefined): RelatedOrder {
  return raw === "newest" ? "newest" : "strongest";
}

/**
 * The fold key space, deliberately ONE flat string namespace rather than two
 * stores: a page group is keyed by the parent's normalized relPath, a SECTION by
 * a `section:` sentinel. PR 2's family keys join it as a third spelling with no
 * change to the store, the toggle or the parse — which is why the keys go
 * through `normalizeRel` on the way in (as pins do): the sentinels are already
 * lowercase and separator-free, so one normalization serves both kinds and every
 * comparison downstream is exact by construction.
 */
export const SECTION_META_FOLD_KEY = "section:meta";

/** The Pick up strip's fold (plan `muninn-wiki-pick-up`): the one section
 *  that defaults OPEN, so its header offers the `closed:` spelling. */
export const SECTION_PICKUP_FOLD_KEY = "section:pickup";

/** The «Earlier work» shelf's fold (plan `muninn-wiki-rail-earlier-work`, D2):
 *  closed by default in Overview, open in All, and ONE stored key holds the
 *  reader's choice for both lenses once they toggle it. */
export const SECTION_EARLIER_FOLD_KEY = "section:earlier-work";

/**
 * A key in that namespace, normalized: a parent page's relPath, a `section:` or
 * `toggle:` sentinel, or a group's own `family:…` / `month:…` / `closed:…` key.
 *
 * ONE function for all of them on purpose — the page half and the group half
 * were byte-identical twins, and two spellings of one normalization is how the
 * two halves of a comparison come to disagree (the `isPinnedRelPath` story, one
 * layer down). Every comparison downstream is a plain `===` and must be exact by
 * construction.
 */
export function normalizeFoldKey(key: string): string {
  return normalizeRel((key || "").trim());
}

/** Is this group open? Everything not stored is CLOSED — the default the whole
 *  feature is built around, since a rail of open groups is the flat list again. */
export function isFoldOpen(open: readonly string[], key: string): boolean {
  const want = normalizeRel(key);
  return open.some((k) => normalizeRel(k) === want);
}

/**
 * Is this a MODE key rather than one of the fold exceptions `FOLDS_MAX` bounds?
 * Today three: `toggle:families`, `toggle:retired` and `toggle:no-efforts`
 * (the one stored as an exception to an ON default, P4).
 *
 * A mode says how the whole rail is arranged; a fold key says which single group
 * this reader opened. Capping them together meant the sentinel was evicted after
 * ~200 fold opens and the feature turned itself off with no way to tell that
 * from the reader never having enabled it.
 */
export function isModeFoldKey(key: string): boolean {
  return normalizeFoldKey(key).startsWith("toggle:");
}

/** Is this the «Earlier work» shelf's key, in either spelling? Kept with the
 *  mode keys, uncapped: it is one key per wiki, and evicting it after
 *  `FOLDS_MAX` other toggles would put each lens back on its own default (D2). */
export function isShelfFoldKey(key: string): boolean {
  const v = normalizeFoldKey(key);
  return v === SECTION_EARLIER_FOLD_KEY || v === CLOSED_FOLD_PREFIX + SECTION_EARLIER_FOLD_KEY;
}

/** Is this a work-thread card's fold key, in either spelling? */
export function isThreadFoldKey(key: string): boolean {
  const v = normalizeFoldKey(key);
  const bare = v.startsWith(CLOSED_FOLD_PREFIX) ? v.slice(CLOSED_FOLD_PREFIX.length) : v;
  // A Sessions-stop card (`session:<ref>`, PR 4) folds in the same bounded
  // class: its key is as short-lived as a thread's.
  return bare.startsWith(THREAD_FOLD_PREFIX) || bare.startsWith(SESSION_FOLD_PREFIX);
}

/** Is this a work-thread GROUP card's fold key, in either spelling? */
export function isGroupFoldKey(key: string): boolean {
  const v = normalizeFoldKey(key);
  return v.startsWith(GROUP_FOLD_PREFIX) || v.startsWith(CLOSED_FOLD_PREFIX + GROUP_FOLD_PREFIX);
}

/** Is this an effort fold's key (either spelling) or its «+N more» key? */
export function isEffortFoldKey(key: string): boolean {
  const v = normalizeFoldKey(key);
  const bare = v.startsWith(CLOSED_FOLD_PREFIX) ? v.slice(CLOSED_FOLD_PREFIX.length) : v;
  return bare.startsWith(EFFORT_FOLD_PREFIX) || bare.startsWith(EFFORT_ALL_PREFIX);
}

/** Is this a fold key of earlier work, in either spelling? */
export function isEarlierFoldKey(key: string): boolean {
  const v = normalizeFoldKey(key);
  const bare = v.startsWith(CLOSED_FOLD_PREFIX) ? v.slice(CLOSED_FOLD_PREFIX.length) : v;
  return EARLIER_KEY_PREFIXES.some((p) => bare.startsWith(p));
}

/** The stored fold list, bounded per class: mode keys and the shelf's key
 *  first and uncapped, then
 *  the reader's folds (≤ `FOLDS_MAX`), then thread folds (≤ `THREAD_FOLDS_MAX`),
 *  then group folds (≤ `GROUP_FOLDS_MAX`), then effort folds
 *  (≤ `EFFORT_FOLDS_MAX`), then earlier work's (≤ `EARLIER_FOLDS_MAX`). Order within a class is kept, so the newest entry of
 *  each stays first. With no group, effort or shelf key the list is today's. */
export function capFolds(list: readonly string[]): string[] {
  const modes = list.filter((k) => isModeFoldKey(k) || isShelfFoldKey(k));
  const threads = list.filter((k) => isThreadFoldKey(k)).slice(0, THREAD_FOLDS_MAX);
  const groups = list.filter((k) => isGroupFoldKey(k)).slice(0, GROUP_FOLDS_MAX);
  const efforts = list.filter((k) => isEffortFoldKey(k)).slice(0, EFFORT_FOLDS_MAX);
  const earlier = list.filter((k) => isEarlierFoldKey(k)).slice(0, EARLIER_FOLDS_MAX);
  const folds = list
    .filter((k) => !isModeFoldKey(k) && !isShelfFoldKey(k) && !isThreadFoldKey(k) && !isGroupFoldKey(k) && !isEffortFoldKey(k) && !isEarlierFoldKey(k))
    .slice(0, FOLDS_MAX);
  return [...modes, ...folds, ...threads, ...groups, ...efforts, ...earlier];
}

/** Flip one group and return the new list. A blank key is a no-op.
 *
 *  ⚠️ **The flip is computed from the RENDERED state, not from the presence of
 *  the spelling handed in.** A group key has two spellings (`month:X` = open,
 *  `closed:month:X` = closed) and the painter offers whichever one flips the
 *  default it is drawing under — so the key also SAYS what that default is: the
 *  `closed:` spelling is only ever offered by the row that defaults open. Both
 *  spellings can already be in the store, because a group moves in and out of
 *  that role as its neighbours arrive and leave. Toggling on presence alone was
 *  then a DEAD CLICK: the entry was removed while `groupFoldState` went on
 *  reading the other spelling, so the row did not move and the second click did
 *  the work. Both spellings are therefore dropped first, and only the exception
 *  to the default is written back — which is also why a plain page or section
 *  key behaves exactly as it always did (its default is closed, so "open" writes
 *  the key and "closed" is its absence). The one exception is the «Earlier work»
 *  shelf (`SECTION_EARLIER_FOLD_KEY`), whose default differs by lens: its click
 *  always writes the spelling it means, so the other lens reads the same choice.
 *
 *  The result goes through `capFolds`, as `readFolds` does: mode keys and the
 *  shelf's key exempt and hoisted to the front, thread folds capped apart from
 *  the reader's own. */
export function toggleFold(open: string[], key: string): string[] {
  const raw = normalizeFoldKey(key);
  if (!raw) return open.slice();
  const defaultsOpen = raw.startsWith(CLOSED_FOLD_PREFIX);
  const base = defaultsOpen ? raw.slice(CLOSED_FOLD_PREFIX.length) : raw;
  if (!base) return open.slice();
  const closed = closedFoldKey(base);
  const stored = groupFoldState(open, base);
  const openNow = stored ? stored === "open" : defaultsOpen;
  const rest = open.filter((k) => {
    const v = normalizeFoldKey(k);
    return v !== base && v !== closed;
  });
  const wantOpen = !openNow;
  // The «Earlier work» shelf's default depends on the lens (closed in Overview,
  // open in All), so "back to the default" is a different state in the other
  // lens: its click always stores the spelling it means (D2, one key for both).
  const explicit = base === SECTION_EARLIER_FOLD_KEY;
  const next = wantOpen === defaultsOpen && !explicit ? rest : [wantOpen ? base : closed, ...rest];
  return capFolds(next);
}

/**
 * What the store SAYS about one group, in the two-spelling key space
 * (`wiki-groups.ts`'s `CLOSED_FOLD_PREFIX`): `"open"`, `"closed"`, or
 * `undefined` when the reader has never touched it and the default decides.
 *
 * **The most recent click wins**, which is what the walk order buys: `toggleFold`
 * PREPENDS, so the first of the two spellings found is the one the reader wrote
 * last. A click no longer LEAVES both in the store (it drops both spellings and
 * writes one), but a store this browser already carries can hold both, and
 * "whichever was clicked last" is the only reading of that pair a reader would
 * recognise.
 */
export function groupFoldState(
  open: readonly string[],
  key: string,
): "open" | "closed" | undefined {
  const want = normalizeFoldKey(key);
  const closed = CLOSED_FOLD_PREFIX + want;
  for (const k of open) {
    const v = normalizeFoldKey(k);
    if (v === want) return "open";
    if (v === closed) return "closed";
  }
  return undefined;
}

/**
 * What a CHILD row says on hover: why it folds, and under which page. The rail
 * has no other place to state a relation the file names do not carry — two of
 * the four rules (an embed, a `superseded_by:`) are invisible from the listing.
 */
export function pairedByWhy(pairedBy: string, parentTitle: string): string {
  const under = ` under "${parentTitle}"`;
  switch (pairedBy) {
    case "stem":
      return `Attached${under} — same name, same folder`;
    case "suffix":
      return `Attached${under} — a prototype of it`;
    case "link":
      return `Attached${under} — embedded in the page`;
    case "superseded":
      return `Superseded by "${parentTitle}"`;
    default:
      return `Attached${under}`;
  }
}

/** A row drawn inside a group's body says which group on hover: the group's
 *  own row carries the label, and a reader scrolled past the top of a long
 *  open group has nothing else to read it from. */
export function railMemberWhy(member: { label: string; kind: RailGroupKind | "effort"; theme?: true; preview?: "new" | "gets" } | undefined): string {
  if (!member) return "";
  if (member.preview) return `Preview: ${member.preview === "new" ? `in the new effort ${member.label}` : `the effort ${member.label} would get this page`}. Nothing is written yet`;
  if (member.kind === "month") return `In ${member.label}`;
  if (member.kind === "effort") return `In the ${member.label} ${member.theme ? "theme" : "effort"}`;
  return `In the ${member.label} ${member.kind === "series" ? "series" : "family"}`;
}

/**
 * The two numbers both chip labels are built from — the rows the chip stands
 * for, split by kind. A child lifted into Activity or Pinned has already been
 * taken out of the list this is given.
 */
export function foldChipKinds(children: readonly WikiListing[]): {
  attached: number;
  superseded: number;
} {
  let attached = 0;
  let superseded = 0;
  for (const c of children) {
    if (c.pairedBy === "superseded") superseded++;
    else attached++;
  }
  return { attached, superseded };
}

/**
 * What a group's chip SAYS — `3 attached`, `1 superseded`, or both joined with
 * ` · ` when a page carries attachments and a retired sibling at once.
 */
export function foldChipLabel(children: readonly WikiListing[]): string {
  const { attached, superseded } = foldChipKinds(children);
  const parts: string[] = [];
  if (attached) parts.push(attached + " attached");
  if (superseded) parts.push(superseded + " superseded");
  return parts.join(" · ");
}

/**
 * The same chip, COMPACT: the counts alone (`3 · 1`, or `4` when one kind), in
 * the same order and with the same separator as the full label above. It is what
 * the row renders when the space left beside the title cannot hold the words —
 * the words then ride the chip's `title=`/`aria-label`, which carry the full
 * label either way, so nothing is lost but the reading distance. The digits are
 * the part that must never clip: `10 attached · 1…` and `1 attached · 10…` are
 * the same string where it matters.
 */
export function foldChipCompactLabel(children: readonly WikiListing[]): string {
  const { attached, superseded } = foldChipKinds(children);
  const parts: string[] = [];
  if (attached) parts.push(String(attached));
  if (superseded) parts.push(String(superseded));
  return parts.join(" · ");
}

/**
 * The chip's WORD-size class — which container breakpoint decides when its
 * words yield to the counts (`wiki-page.ts`, the three `@container railchip`
 * rules on a page row's chip slot; budgets `RAIL_CHIP_LABEL_*` in
 * `wiki-rail-width.ts`). Judged on the LABEL both painters
 * build (a page chip's `N attached`, a family roll-up's `N shipped`), so the two
 * cannot classify the same words differently. Three classes because the full
 * label's width is a fact about the label: measured, `99 attached` is 85.5px
 * of chip, `99 superseded` 100.3px and `99 attached · 99 superseded` 170.6px,
 * and one threshold sized for the widest takes the words off every short chip
 * at the default rail. #557 budgeted the one-kind class from `1 attached`
 * alone, so a superseded-only chip painted clipped (`10 supersede…`) at the
 * 260px rail. A one-kind label is LONG when its word is `superseded` (91.7px at
 * one digit) or its count has three digits (`120 attached` 90.0, `999 attached`
 * 92.3 — past the short budget of 88, within the long one of 103).
 */
export function foldChipLabelClass(label: string): "" | "is-long" | "is-wide" {
  if (label.includes(" · ")) return "is-wide";
  const m = /^(\d+) (\S+)$/.exec(label);
  if (!m) return "";
  return m[2] === "superseded" || m[1]!.length >= 3 ? "is-long" : "";
}

/**
 * The chip's DIGIT-size class — how much room the COMPACT form is guaranteed,
 * i.e. the floor of a page row's chip slot (`.wiki-fold-chip-wrap`,
 * `RAIL_CHIP_COMPACT_*`) that wraps the slot onto its own line before the counts
 * can overflow the row. Judged on the compact label alone:
 * one count of up to three digits (`999`, 44.8px) is narrow; two counts of up
 * to two digits (`99 · 99`, 60.9px) is the default the floor was sized for;
 * anything wider (`120 · 100` at 70.2px, `999 · 999` at 74.5px, a four-digit
 * single count — `9999` is 51.5px, past the narrow budget — or a family
 * roll-up of three or four statuses) is wide. Four digits go WIDE rather than
 * widening the narrow budget: the 6px that would cover `9999` cost the 260px
 * rail three chip rows on one line (measured 6 wrapped against 3), for a
 * count no page has (measured while page rows were one line). On a family or
 * month row these floors bind only in a narrow window: a group row's mid is
 * the rail minus 46.4px, and the 45% viewport bound takes the rail under 260px
 * in a window narrower than ~578px.
 */
export function foldChipCountsClass(compact: string): "" | "counts-narrow" | "counts-wide" {
  if (!compact) return "";
  const counts = compact.split(" · ");
  if (counts.length === 1) return counts[0]!.length <= 3 ? "counts-narrow" : "counts-wide";
  if (counts.length === 2 && counts.every((c) => c.length <= 2)) return "";
  return "counts-wide";
}

/**
 * Read a stored list of relPaths back. Everything that is not a JSON array of
 * strings is `[]` — an absent key, an old format, a hand-edited string, `null`,
 * an object. Non-string and blank entries are dropped, duplicates collapse to
 * their FIRST occurrence (the list is ordered, and the first position is the one
 * that was chosen), and the result is capped.
 *
 * A relPath is stored, never a `name`: a wiki with same-stem pages resolves a
 * name to whichever page registered first, so a name-keyed recent would open the
 * wrong page — the exact failure `data-relpath` exists to prevent.
 *
 * ⚠️ **Entries are NORMALIZED here, which is the one boundary relPath identity
 * has.** Case and separators reach this list from directions the index does
 * not control (a `?relPath=` deep link, an Atlas node key, an older build's
 * key), and the comparisons downstream — this dedupe, `togglePin` — are plain
 * `===`. Leaving normalization to each of them was the bug, five times over: it
 * was fixed in the READ half and left raw in the writer, so clicking a star
 * labelled "Unpin this page" appended a SECOND entry for one page, which then
 * rendered twice under a count that said otherwise. Normalizing on the way in
 * makes every one of those comparisons exact by construction instead of correct
 * by inspection.
 */
export function parseRelPathList(raw: string | null | undefined, max: number): string[] {
  if (raw == null || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string") continue;
    const v = entry.trim();
    const rel = normalizeRel(v);
    if (!rel || out.indexOf(rel) !== -1) continue;
    out.push(rel);
    if (out.length >= max) break;
  }
  return out;
}

/** The stored form. Always an array, so `parseRelPathList` round-trips it. */
export function serializeRelPathList(list: string[]): string {
  return JSON.stringify(list);
}

/** Add `relPath` to the front of the pin list, or remove it if already there.
 *  A blank relPath is a no-op. At the cap, a new pin displaces the OLDEST —
 *  losing the pin the reader just made would read as a broken control. */
export function togglePin(list: string[], relPath: string): string[] {
  const v = normalizeRel((relPath || "").trim());
  if (!v) return list.slice();
  if (isPinnedRelPath(list, v)) return list.filter((p) => normalizeRel(p) !== v);
  return [v, ...list].slice(0, PINS_MAX);
}

// ── Jira-key jump ─────────────────────────────────────────────────────

/** A key the reader's query named. `key` is set only when the query carried a
 *  project prefix; a bare number knows the issue NUMBER and nothing else, which
 *  is why the two are matched by different predicates below. */
export interface ParsedJiraKey {
  /** `melosys-7588`, lowercased — or `null` for a bare number. */
  key: string | null;
  /** The issue number, digits only. */
  num: string;
  /** What the jump header shows: the key uppercased, or the bare number. */
  display: string;
}

/** `MELOSYS-7588` anywhere in the query. The prefix must start with a letter and
 *  be at least two characters, so a Flyway version (`V155`) is not a Jira key;
 *  the number is 3–6 digits, which covers a project from its first issue to well
 *  past this one. A preceding character, if any, must be a non-alphanumeric, so
 *  the key is a token in the query rather than the tail of an identifier. */
const PREFIXED_RE = /(?:^|[^a-zA-Z0-9])([a-zA-Z][a-zA-Z0-9]{1,9})-(\d{3,6})(?![0-9])/g;
/** A bare `7588`: EXACTLY four digits, bounded by non-alphanumerics. Four is the
 *  shape of the keys on this wiki; three would fire on ordinary numbers and five
 *  would fire on the middle of a longer one. */
const BARE_RE = /(?:^|[^a-zA-Z0-9])(\d{4})(?![0-9])/g;

/**
 * A bare four-digit run in this range is read as a YEAR, never as an issue
 * number. Measured on the real mimir corpus (485 pages): `2026-08-27` is how a
 * reader finds an archive page there — the convention is
 * `archive/<yyyy-mm-dd>-<topic>.mdx` — and as a bare key `2026` resolved to
 * **121 of 485 pages**, pushing the query's one real match below eight unrelated
 * ones under an "Other matches" header. Requiring a `<prefix>-<number>` token
 * is not enough on its own: `retro-2026`, `q1-2026` and `plan-2024` are ordinary
 * tag shapes that match it exactly. Narrowing the prefix to letters was tried
 * and dropped — it pinned nothing the year range does not already close, and a
 * real Jira project key may carry digits.
 *
 * Only the BARE form is affected. `MELOSYS-2026` still parses and still
 * resolves — a reader who means issue 2026 names the project, which is also the
 * only way anyone could tell the two apart.
 */
const YEAR_MIN = 1900;
const YEAR_MAX = 2099;

/**
 * EVERY key a query could be naming, best-shaped first: the prefixed tokens in
 * the order they appear, then the bare four-digit runs. `buildRail` walks this
 * list and takes the first that RESOLVES to a page.
 *
 * That fallback is the whole point, and its absence was a shipped defect: with
 * "the leftmost prefixed match wins, full stop", `V155-2026 MELOSYS-7588` and
 * `ISO-8601 og MELOSYS-7588` both answered about the noise token and showed the
 * reader nothing at all about the key they typed. The module's own defence — a
 * permissive parse is free because a key that resolves to nothing renders
 * nothing — is only true if the next candidate then gets its turn.
 *
 * ⚠️ Residual, deliberately not solved: two key-shaped tokens that BOTH name
 * real pages are genuinely ambiguous (`ISO-8601` is indistinguishable from a
 * Jira key by shape alone), and the leftmost wins. The ordinary results are
 * untouched either way — the jump only ever re-orders and labels.
 */
export function parseJiraKeyCandidates(query: string): ParsedJiraKey[] {
  const q = (query || "").trim();
  if (!q) return [];
  const out: ParsedJiraKey[] = [];
  const seen = new Set<string>();
  const add = (c: ParsedJiraKey): void => {
    const id = c.key ?? c.num;
    if (seen.has(id)) return;
    seen.add(id);
    out.push(c);
  };
  for (const m of q.matchAll(PREFIXED_RE)) {
    const key = (m[1] + "-" + m[2]).toLowerCase();
    add({ key, num: m[2]!, display: key.toUpperCase() });
  }
  for (const m of q.matchAll(BARE_RE)) {
    const n = Number(m[1]);
    if (n >= YEAR_MIN && n <= YEAR_MAX) continue; // a year, not an issue
    add({ key: null, num: m[1]!, display: m[1]! });
  }
  return out;
}

/**
 * The single best-shaped key a query names, or `null` — the first candidate,
 * ignoring whether it resolves. Kept as the parse's own unit, because "what does
 * this string look like" and "which of those is on this wiki" are two questions
 * and only the second needs a page listing.
 *
 * A PREFIXED candidate outranks a bare one wherever both appear, regardless of
 * order: `2026-08-27 MELOSYS-7588` names the issue, not the year.
 */
export function parseJiraKey(query: string): ParsedJiraKey | null {
  return parseJiraKeyCandidates(query)[0] ?? null;
}

/** The pages a key names: the issue's OWN page first, then everything that
 *  mentions it. `total` counts both before the `JUMP_MAX` cut. */
export interface JiraKeyJump {
  parsed: ParsedJiraKey;
  own: WikiListing[];
  refs: WikiListing[];
  /** own + refs, in that order, capped at `JUMP_MAX`. */
  rows: WikiListing[];
  /** own + refs before the cap. */
  total: number;
}

/**
 * Resolve a key against a page listing.
 *
 * **Own page** — the page whose ADDRESS is the issue: its canonical `name`, which
 * `WikiPageMeta` defines as the filename stem (`src/wiki/store.ts`). On the nav
 * wiki that is `sources/jira/<KEY>.md`; the rule is written against the address
 * rather than against that folder so a wiki filing issues elsewhere still works.
 *
 * The address, and deliberately NOT "the title opens with the key": on this wiki
 * the archive pages are titled `MELOSYS-7588 — Opprydding av avrunding`, so a
 * title-opener rule promoted every session note about the issue to an issue
 * page — measured by the enumeration in `wiki-recents.test.ts`, which keeps one.
 *
 * **Reference** — any other page whose tags, title, aliases or relPath name the
 * key. Both query forms are matched with the SAME boundary rule, and both
 * require a whole `<prefix>-<number>` token:
 *
 *  - a prefixed query matches its own key, bounded so `MELOSYS-75880` (a
 *    different issue) is not reported as referencing `MELOSYS-7588`. The bare
 *    branch had that boundary from the start and the prefixed branch was a plain
 *    `indexOf`, so the MORE specific query was the one that lied.
 *  - a bare query matches the number itself, digit-bounded — `Sak 7588 løst` is
 *    how a person writes a reference in prose. Requiring a `<prefix>-<number>`
 *    token here was tried for one round and reverted: it narrowed recall, no
 *    test pinned it, and the case it was reached for (a `2026` query resolving
 *    to 121 of 485 pages on mimir) is closed at the CANDIDATE stage by the year
 *    range above — which had to close it anyway, since `retro-2026` is an
 *    ordinary tag and satisfies the token rule exactly.
 *
 * Input order is preserved inside each group (callers pass the rail's current
 * sort), and an own page never appears again among the references.
 */
export function jiraKeyJump(pages: WikiListing[], parsed: ParsedJiraKey): JiraKeyJump {
  // A bare number matches a key token from any project; a prefixed key matches
  // itself. `isKeyToken` is the WHOLE-token test (a tag, a page name).
  // The bare form accepts the number ALONE as a whole token too, so a page at
  // `sources/jira/7588.md` is the issue's own page rather than a reference to
  // itself — `isKeyToken` and `mentions` describe the same key shape.
  const tokenRe = parsed.key ? null : new RegExp(`^([a-z][a-z0-9]{1,9}-)?${parsed.num}$`);
  const isKeyToken = (token: string): boolean => {
    const t = (token || "").toLowerCase();
    return parsed.key ? t === parsed.key : tokenRe!.test(t);
  };
  // …and this is the same token, found INSIDE prose. Digit-bounded on the right
  // so a longer issue number cannot match; written without a lookbehind, which
  // Safari only learned in 16.4.
  const inTextRe = parsed.key
    ? new RegExp(`(^|[^0-9])${parsed.key}([^0-9]|$)`)
    : new RegExp(`(^|[^0-9])${parsed.num}([^0-9]|$)`);
  const mentions = (text: string): boolean => inTextRe.test((text || "").toLowerCase());

  const own: WikiListing[] = [];
  const refs: WikiListing[] = [];
  for (const p of pages) {
    if (isKeyToken(p.name)) {
      own.push(p);
      continue;
    }
    if (
      p.tags.some(isKeyToken) ||
      mentions(displayTitleOf(p)) ||
      mentions(p.title) ||
      p.aliases.some(mentions) ||
      mentions(p.relPath)
    ) {
      refs.push(p);
    }
  }
  return { parsed, own, refs, rows: [...own, ...refs].slice(0, JUMP_MAX), total: own.length + refs.length };
}

/** The jump's one-line header. States: with and without an own page, one or many
 *  references, none at all, and a total past the cap. */
export function jumpHeaderLabel(jump: JiraKeyJump): string {
  const parts: string[] = [];
  if (jump.own.length === 1) parts.push("issue page");
  else if (jump.own.length > 1) parts.push(jump.own.length + " issue pages");
  if (jump.refs.length) {
    parts.push(jump.refs.length + " referencing page" + (jump.refs.length === 1 ? "" : "s"));
  }
  let label = jump.parsed.display + " · " + (parts.join(" + ") || "no pages");
  if (jump.total > jump.rows.length) label += " (showing " + jump.rows.length + ")";
  return label;
}

// ── The rail ──────────────────────────────────────────────────────────

export type RailSection =
  | "jump"
  | "pickup"
  | "threads"
  | "activity"
  | "pinned"
  | "series"
  | "all"
  | "meta"
  // The tabs (plan `muninn-wiki-rail-tabs`, PR 1): the Efforts tab's folds,
  // the Latest tab's rows, and «Not in an effort yet» at the Efforts tab's foot.
  | "efforts"
  | "latest"
  | "unplaced";

/** How many rows the Latest tab draws before «Show more», and how many each
 *  press adds (plan `muninn-wiki-rail-tabs`, PR 1). */
export const LATEST_ROWS_STEP = 60;

/**
 * One work-thread card as the rail draws it — decided by `openThreadCards`
 * (`wiki-rail-input.ts`), the ONE function that also hands Activity its exclude
 * set (D19), so the lift and the ranking cannot disagree about which cards are
 * open.
 */
export interface RailThreadCard {
  /** The thread's key: the relPath of its earliest non-hub focus event. */
  key: string;
  /** `thread:<key>`, normalized — the card's identity in the fold namespace. */
  foldKey: string;
  /** What a click writes: the `closed:` spelling on the card that defaults open
   *  (the first), the plain key on every other. */
  toggleKey: string;
  /** The plan's title for a plan thread (P2), else the top page's display
   *  title, cut at the first ` — `. */
  name: string;
  /** The plan of another wiki the thread's sessions name: the ↗ link. */
  plan?: WorkPlanRef;
  open: boolean;
  /** The thread holding the reader's pinned page (D7). */
  pinned: boolean;
  /** What the 📌 stores: the thread's newest non-hub focus page (a thread of
   *  hubs only: its newest hub), the last to age out of the window (the `key`
   *  is the earliest, the first). */
  pinAnchor: string;
  /** Focus pages under the current facets, by work term (highest first). */
  focus: WikiListing[];
  /** Normalized relPaths of the focus pages created inside the work window. */
  created: string[];
  /** Pages the thread only touched, under the current facets — links, never
   *  rail rows, so they claim nothing. */
  touched: WikiListing[];
  /** Newest first, as the server ships them. */
  sessions: WorkThreadSession[];
  /** Open `you` steps across the focus rows (`movesYou`). */
  movesYou: number;
  /** D6's order score at the anchored `now`. */
  score: number;
  /** Set on a CHILD card drawn inside a group card: why it joined. Absent on
   *  every card of the Threads stop and on a lone thread, which render as
   *  today. A child's `touched` is empty: the group lists it once. */
  child?: RailThreadChild;
  /** PR 4: the reader's own boundary on this thread — a page split off
   *  (`own thread`) or a thread kept apart (`kept separate`). The chip. */
  boundary?: "split" | "keptApart";
  /** PR 4: the card's ⋯ (Related and Areas only): Keep separate, Allow
   *  grouping, or Return to its thread. */
  menu?: RailThreadMenu;
  /** PR 4: `▸ split into N sessions` inside the open card (D19). */
  sessionSplit?: RailSessionSplit;
  /** PR 4, the Sessions stop: the session this card is (no 📌, no ⋯). */
  session?: { ref: string };
  /** PR 4, the Sessions stop: focus pages a newer session's card owns — the
   *  non-claiming `also in:` line (D19). */
  alsoIn?: WikiListing[];
  /** The age chip's instant (plan `muninn-wiki-pick-up`, D5): the newest
   *  contribution row of the card's sessions on its focus pages
   *  (`workCardAgeMs`). Absent with no work data for it. */
  ageMs?: number;
}

/** What a thread card's ⋯ offers. */
export type RailThreadMenu =
  /** `full`: the record holds `WORK_GROUP_KEPT_APART_MAX` anchors, so the
   *  item shows disabled (the record refuses the add). */
  | { action: "keep"; anchor: string; full?: true }
  | { action: "allow"; anchors: string[] }
  | { action: "return"; id: string; page: string };

/** One session inside `▸ split into N sessions`: its focus rows in this
 *  thread (a page in the first session holding it, D19) and its `also in:`. */
export interface RailSplitSession {
  ref: string;
  title: string;
  first: number;
  last: number;
  rows: WikiListing[];
  alsoIn: WikiListing[];
}

/** The `▸ split into N sessions` control of one thread card. */
export interface RailSessionSplit {
  /** Sessions with a kept focus on this thread's pages. */
  count: number;
  available: boolean;
  /** Why not (`workReasonLabel`'s keys). */
  reason?: string;
  /** Drawn split (per tab, never stored). */
  open: boolean;
  /** The sessions, newest first; filled when open. */
  sessions: RailSplitSession[];
}

/** What a child card says about its place in the group. */
export interface RailThreadChild {
  /** The group's anchor (the thread the others joined). */
  anchor: boolean;
  /** The third meta line: `↔ 5 links · series`, or `anchor`. */
  why: string;
  /** One line per witness that joined it, for the why line's hover. */
  witnesses: string[];
  /** D9's `also <series>` chips: other series it has focus pages in, by label. */
  also: string[];
}

/**
 * A work-thread GROUP card (plan `muninn-wiki-work-thread-grouping`, PR 3):
 * threads joined at the Related or Areas stop, decided by the grouping model
 * (`wiki-work-groups.ts`) and shaped by `openWorkCards` (`wiki-rail-input.ts`).
 * Its children are ordinary thread cards with a `child` line.
 */
export interface RailGroupCard {
  group: true;
  /** The anchor thread's key. */
  key: string;
  /** `group:series:…`, `group:project:…` or `group:anchor:<anchor key>`. */
  foldKey: string;
  toggleKey: string;
  open: boolean;
  /** The kind label drawn before the name. */
  label: "series" | "project" | "related";
  /** The series label, the project, or the anchor's name. Never a facet's. */
  name: string;
  /** A child holds the reader's pinned page (D7). */
  pinned: boolean;
  /** What the group's 📌 stores: the anchor child's `pinAnchor`. */
  pinAnchor: string;
  /** False only when an active facet hid the anchor's rows and another child
   *  is visible (`WorkGroupView.anchorVisible`). */
  anchorVisible: boolean;
  /** Visible children (`N threads`). */
  threads: number;
  /** The visible children's sessions, deduplicated by `workSessionRef`. */
  sessions: WorkThreadSession[];
  movesYou: number;
  /** The children drawn: the first `GROUP_CHILDREN_SHOWN` (and the pinned
   *  child past them), or every one once `+ N more threads` was pressed. */
  children: RailThreadCard[];
  /** Visible children not drawn: the `+ N more threads` count. */
  hidden: number;
  /** Pages the children only touched, once for the group (shared context). */
  context: WikiListing[];
  /** One line per distinct witness, for the group header's hover. */
  witnesses: string[];
  score: number;
  /** PR 4: Save as series, on a group the children share no series in, on a
   *  wiki this instance may write (D8, D14). */
  series?: SaveSeriesPlan;
  /** The age chip's instant: the newest child's (D5). */
  ageMs?: number;
  /** The visible children behind `+ N more threads`, so the Pick up jump can
   *  find a page there. Never drawn, never lifted. Absent with none. */
  hiddenChildren?: RailThreadCard[];
}

/** A card in the Work threads section: a thread, or a group of threads. */
export type RailWorkCard = RailThreadCard | RailGroupCard;

export function isRailGroupCard(c: RailWorkCard): c is RailGroupCard {
  return (c as RailGroupCard).group === true;
}

/**
 * The thread cards a render draws OPEN, in order: an open thread card, and
 * the drawn children of an open group that are open themselves. THE lift rule
 * (D13 at the new level): `railInputFor` hands these cards' focus pages to
 * Activity as the exclude set and `buildRail` lifts the same ones, so closing
 * a child or its group returns the rows to Activity.
 */
export function openWorkThreadCards(cards: readonly RailWorkCard[]): RailThreadCard[] {
  const out: RailThreadCard[] = [];
  for (const c of cards) {
    if (!isRailGroupCard(c)) {
      if (c.open) out.push(c);
      continue;
    }
    if (c.open) for (const ch of c.children) if (ch.open) out.push(ch);
  }
  return out;
}

/** The Group control on the Work threads label: the stop drawn, the reader's
 *  choice, the evidence boxes and each stop's card count. */
export interface RailWorkControl {
  /** What the reader chose (D1: Related). */
  requested: WorkGroupStop;
  /** What is drawn: Threads when the chosen stop is unavailable. */
  stop: WorkGroupStop;
  evidence: WorkGroupEvidenceToggles;
  /** The boxes apply at the drawn stop (Related, Areas); elsewhere they show
   *  disabled and keep their values. */
  evidenceApplies: boolean;
  /** The four stops: available, why not, and the cards each would draw under
   *  the current facets, uncapped. */
  stops: { stop: WorkGroupStop; available: boolean; reasons: string[]; cards: number }[];
  /** PR 4: the reset area — how many splits and kept-apart threads the record
   *  holds, and every one that does not apply now (dormant, unresolved, in
   *  conflict), named for repair. `forget` is what its Forget button removes:
   *  a split's id, an anchor as stored. Absent with none. */
  reset?: { count: number; entries: { kind: "split" | "keptApart"; title: string; state: string; forget: string }[] };
}

export type RailEntry =
  | {
      kind: "header";
      section: RailSection;
      label: string;
      /** Set on a FOLDABLE header (today: `Bookkeeping`). The painter renders the
       *  count and the toggle from these; `foldKey` is what a click flips. */
      foldKey?: string;
      folded?: boolean;
      /** Set when the section is open because the reader is ON a page inside it.
       *  The painter renders a control that does not pretend to toggle. */
      forcedOpen?: boolean;
      /** How many rows the header stands for — rendered whether or not they are
       *  on screen, so a collapsed section still says how much it holds. */
      count?: number;
      /** The Work threads header only: the Group control. */
      control?: RailWorkControl;
      /** What a click on a foldable header flips, when it differs from
       *  `foldKey`: the `closed:` spelling of a section that defaults open
       *  (Pick up). */
      toggleKey?: string;
    }
  | {
      /** The Pick up strip's rows (plan `muninn-wiki-pick-up`): pointers to
       *  the card that draws each page, never page rows. They claim nothing,
       *  carry no relPath and `shown` does not count them (D11). */
      kind: "pickup";
      section: RailSection;
      rows: PickUpRow[];
    }
  | {
      kind: "row";
      /** Drawn inside an open sub-effort's fold in the Efforts tab: the
       *  painter indents it under the parent with the heading (rail tabs PR 1). */
      inSub?: true;
      /** Drawn inside an open «Earlier in this effort» (rail tabs PR 2): one
       *  step further in than the fold's own rows. */
      inEarlier?: true;
      section: RailSection;
      page: WikiListing;
      pinned: boolean;
      /** Set on Activity rows only: which signal put the page there, how old
       *  that signal is, and the sentence explaining the placement. The painter
       *  draws the NEW tag, the date cell and the row's `title=` from it. */
      activity?: RailActivity;
      /**
       * Set on a PARENT row: the children this row stands for — the ones not
       * emitted anywhere else in this render, which is exactly what the chip
       * counts. Absent on a page with no attachments, and on a parent whose
       * every child was lifted into another section.
       */
      children?: WikiListing[];
      /** Set on a parent row: true when its group is CLOSED, so `children` are
       *  not emitted. The chip says how many are hidden either way. */
      folded?: boolean;
      /** Set on a CLOSED parent row whose chip hides a child with a newer
       *  Activity signal than the parent's own (`ActivityRow.newerChildren`).
       *  The painter draws a dot on the chip and names it in the hover. */
      childNewer?: true;
      /** Set on a parent row whose group is open because the OPEN PAGE is inside
       *  it. Its chip is not a toggle — flipping the stored key changes nothing
       *  on screen — so the painter renders it inert rather than dead. */
      forcedOpen?: boolean;
      /** Set on a CHILD row: the page it folds under and why. The painter draws
       *  the hover sentence from it; the row is otherwise an ordinary row, pin
       *  and Activity glyph included. */
      child?: { parent: WikiListing; pairedBy: string };
      /** Set on a child row emitted OUTSIDE its parent's group (Activity ranked
       *  it, or the reader pinned it). It keeps the hover sentence and loses the
       *  indent: a row indented under whatever happens to be above it reads as
       *  that row's child, which is a relation the rail would be inventing. */
      lifted?: boolean;
      /** Set on a row drawn inside an open FAMILY, MONTH or SERIES group: the
       *  group's label, for the painter's indent and the row's hover. A member
       *  lifted into Activity or Pinned does not carry it — it is not in the
       *  group's body there, exactly as a lifted attachment child loses its
       *  indent. */
      /** `theme` marks an effort fold of a themes map, for the hover's noun. */
      /** `preview`: the effort is in the preview of the run over the rest, as a
       *  new one or one that gets pages, so the row is in none yet. */
      member?: { label: string; kind: RailGroupKind | "effort"; theme?: true; preview?: "new" | "gets" };
      /** Set on a focus row drawn inside an OPEN work-thread card: the card's
       *  name, for the painter's hover and the card's left rule; `session` on
       *  a row of a Sessions-stop card, whose ⋯ holds no Make own thread. */
      thread?: { name: string; session?: true };
      /** Set on a work-thread focus row whose page was created inside the
       *  work window: the painter draws the NEW tag. */
      created?: true;
      /** Set on a row drawn inside an open EFFORT fold: the page's role in
       *  the effort (`plan`, `report`, …), the row's role chip. */
      role?: string;
      /** Set on a row drawn inside an open effort fold in the All lens: where
       *  it hangs on the fold's derived-from tree (D4), for the guide lines. */
      tree?: RailTreeDraw;
      /** Set on a row drawn inside an open effort fold in the Overview lens:
       *  the painter shows its title, ✋ and only an in-flight or blocked
       *  status pill (D6). */
      calm?: true;
      /** Set on a member row of a series drawn at the foot of an effort fold
       *  (D8): the painter indents it under that series' sub-fold. */
      nested?: true;
      /** Set on a Latest tab row whose page an effort of the Efforts tab
       *  holds: the row's chip names it and opens it there (rail tabs PR 1). */
      effortChip?: RailEffort;
      /** The page is under that effort's «Earlier in this effort». */
      effortChipEarlier?: true;
      /**
       * Set on the NEWEST PLAN of a series, wherever that page renders. The
       * painter draws a dot on the series rail (or the row's left edge outside
       * a series body) — a pseudo-element, never a row element — and says why
       * on hover.
       *
       * Carried on the ROW rather than derived by the painter because the
       * decision is the group's (`RailGroup.latestRel`, computed over every
       * member in the whole listing), and a painter re-deriving it from the
       * rows on screen would move the glyph whenever a facet hid the real one.
       */
      latest?: true;
    }
  | {
      /**
       * A GHOST row: a series member that really is on screen, one section up —
       * the reader pinned it, so it renders under `Pinned` and the series shows
       * a dim, non-clickable placeholder saying so.
       *
       * It exists because the two halves of the rule pull opposite ways: Pinned
       * outranks Series (the ★ is the reader's explicit choice), while the
       * series roll-up is a census OF the series and must go on counting the page.
       * A silent hole in the fold would make the roll-up disagree with the rows —
       * the one failure this module is written around — and a second real row
       * would break the one-row-per-page invariant. So the census counts it, the
       * body names it, and `shown` does not.
       */
      kind: "ghost";
      /** Drawn inside an open sub-effort's fold in the Efforts tab: the
       *  painter indents it under the parent with the heading (rail tabs PR 1). */
      inSub?: true;
      /** Drawn inside an open «Earlier in this effort» (rail tabs PR 2): one
       *  step further in than the fold's own rows. */
      inEarlier?: true;
      section: RailSection;
      page: WikiListing;
      /** Where the page really is: under `Pinned`, or a row in an open
       *  work-thread card (D13). Activity is not one: it moves the whole
       *  series, never one member. */
      reason: "pinned" | "thread";
      /** A ghost of a series drawn at an effort fold's foot (D8): on that
       *  sub-fold's rail, like its member rows. */
      nested?: true;
    }
  | {
      /**
       * A WORK-THREAD card's header — the fold control for the card, with the
       * pin beside it. Not a page: no `relPath`, not counted by `shown`.
       */
      kind: "thread";
      section: RailSection;
      card: RailThreadCard;
      foldKey: string;
      toggleKey: string;
      folded: boolean;
      /** The FOCUS pages the card draws — an open card's focus rows as
       *  drawn (an expanded attachment under one is part of its page, not
       *  counted), a closed card's as opening it would draw them: its focus
       *  pages no open card ABOVE it holds, the first card winning a shared
       *  page. The header's «Show N pages» line reads it. */
      pages: number;
    }
  | {
      /** A GROUP card's header: its fold, with the 📌 beside it. Open, the
       *  painter opens the group body, which the `thread-group-end` entry
       *  closes; the children's `thread` entries sit between. */
      kind: "thread-group";
      section: RailSection;
      card: RailGroupCard;
      foldKey: string;
      toggleKey: string;
      folded: boolean;
    }
  | {
      /** The end of an open group's body: `+ N more threads` and the shared
       *  context line (links, not rows; a page drawn as a focus row anywhere
       *  is left out of it). */
      kind: "thread-group-end";
      section: RailSection;
      foldKey: string;
      /** The group's name, for the end's controls' accessible names. */
      name: string;
      hidden: number;
      context: WikiListing[];
    }
  | {
      /** A Sessions-stop card's (or a split session's) `also in:` line: focus
       *  pages a newer session's card owns — links, never rows (D19). */
      kind: "also-in";
      section: RailSection;
      foldKey: string;
      pages: WikiListing[];
    }
  | {
      /** An open thread card's `▸ split into N sessions` control. */
      kind: "thread-sessions";
      section: RailSection;
      card: RailThreadCard;
    }
  | {
      /** One session's line inside a thread split into its sessions; its
       *  rows follow it. */
      kind: "thread-session";
      section: RailSection;
      foldKey: string;
      session: RailSplitSession;
    }
  | {
      /** An open card's one `touched:` line — links, not rows, so `shown`
       *  does not count them and they claim nothing. */
      kind: "touched";
      section: RailSection;
      foldKey: string;
      pages: WikiListing[];
    }
  | {
      /**
       * A FAMILY or MONTH row — the one entry that is not a page. It carries no
       * `relPath` and is not counted by `shown`, because nothing about it is a
       * page the reader could open; it is a fold control with a roll-up on it.
       */
      kind: "group";
      /** Drawn inside an open sub-effort's fold in the Efforts tab: the
       *  painter indents it under the parent with the heading (rail tabs PR 1). */
      inSub?: true;
      /** Drawn inside an open «Earlier in this effort» (rail tabs PR 2): one
       *  step further in than the fold's own rows. */
      inEarlier?: true;
      section: RailSection;
      group: RailGroup;
      /** The group's IDENTITY in the fold namespace, normalized — what the row
       *  is addressed by (`data-group`), never what a click writes. */
      foldKey: string;
      /**
       * The key a click FLIPS. The group's own key for every group but the one
       * that defaults open, which offers the `closed:` spelling instead so the
       * one generic toggle handler writes a key that means CLOSED forever
       * (`CLOSED_FOLD_PREFIX`).
       */
      toggleKey: string;
      /** The members this row stands for: the ones not emitted anywhere else in
       *  this render, which is what the roll-up counts. */
      members: WikiListing[];
      /** The rule-4 children counted with them (families and series) — on screen
       *  under their own successor, or hidden with it, but members of the slate
       *  either way. */
      superseded: WikiListing[];
      /** SERIES only: the members the reader PINNED, drawn as ghost rows inside
       *  this fold and as real rows under `Pinned`. Counted by the roll-up,
       *  never by `shown`. Absent (never `[]`) when none. */
      ghosts?: WikiListing[];
      /** Why each of `ghosts` is one, index-aligned — the ghost rows' own
       *  `reason`, carried here too so a CLOSED series (which emits no ghost
       *  rows) still says it. Set only when a work-thread card lifted a page
       *  this render; absent, every ghost is a pin's (D11: the model without
       *  threads is main's). */
      ghostReasons?: ("pinned" | "thread")[];
      /**
       * SERIES only, and only when a facet is hiding part of the series: how
       * many members this row stands for against how many the series holds in
       * the whole listing. The row says `N of M shown`, so a reader under
       * `folder=plans` is told the other pages exist rather than shown a fold
       * that quietly lost them.
       */
      census?: {
        shown: number;
        total: number;
        /** A series on the shelf or at an effort fold's foot (D8), never one in
         *  Activity (D9): the effort folds holding its other pages in this
         *  render, most first, so the line names them instead of reading as a
         *  filter. Absent when no fold holds one. */
        elsewhere?: { name: string; n: number }[];
      };
      /** True when the group is CLOSED, so its members are not emitted. */
      folded: boolean;
      /** Set when the group is open because the reader is ON a page inside it.
       *  The painter renders a control that does not pretend to toggle. */
      forcedOpen?: boolean;
      /** SERIES in the «Earlier work» shelf only (plan
       *  `muninn-wiki-rail-earlier-work`): an open end paints as a heading
       *  (D4), a finished or parked series as one compact line (D5). `dateMs`
       *  is the series' date (a stamp, not an age): the sort's own key under a
       *  date sort, else the newest member's worked day; 0 when nothing dates it. */
      shelf?: { paint: "heading" | "compact"; dateMs: number };
      /** A series drawn at the FOOT of this effort fold, as «Earlier in the
       *  <label> series» (D8/D10): one fold holds at least
       *  `SERIES_HOST_MIN_PCT` of its pages, so it left the shelf. */
      inEffort?: RailEffort;
    }
  | {
      /**
       * The «Earlier work» SHELF row (plan `muninn-wiki-rail-earlier-work`,
       * D2): one fold for the whole Series block, saying how many series it
       * holds, how many are open ends and the newest age. Not a page: no
       * relPath, `shown` does not count it.
       */
      kind: "shelf";
      section: RailSection;
      foldKey: string;
      toggleKey: string;
      folded: boolean;
      forcedOpen?: boolean;
      /** The series the block draws, and how many of them are open ends. */
      series: number;
      openEnds: number;
      /** The newest series' date (`shelf.dateMs`'s rule); 0 when none dates. */
      dateMs: number;
    }
  | {
      /** A label inside the open shelf: the «Open ends» or «Finished»
       *  sub-heading with its count (`sub`), or a month label between finished
       *  series under a date sort (`month`, `YYYY-MM`, or `none` for undated
       *  series; D5). Not a page. */
      kind: "shelf-label";
      section: RailSection;
      level: "sub" | "month";
      label: string;
      count?: number;
    }
  | {
      /**
       * An EFFORT fold heading in Activity (work map P4, D14): a toggle holding
       * the chevron and the name that folds it, an ⓘ for the summary and
       * «Open →» to the effort page (D2 in plan `muninn-wiki-rail-effort-headings`,
       * amending the work map's D2), and every page of the effort in this
       * listing. Not a page: no relPath, `shown` does not count it.
       */
      kind: "effort";
      section: RailSection;
      effort: RailEffort;
      /** `effort:<id>`, normalized: what the row is addressed by. */
      foldKey: string;
      /** What a click flips: the `closed:` spelling for a fold that defaults open. */
      toggleKey: string;
      /** The pages this fold DRAWS, newest first: every page of the effort
       *  in the listing minus the pinned ones (those are `ghosts`). An open
       *  fold shows the newest `EFFORT_ROWS_SHOWN` of them and «+N more». */
      members: WikiListing[];
      /** The pages of this fold the reader PINNED: real rows under `Pinned`,
       *  ghost rows here when the fold is open (the series rule). Absent
       *  (never `[]`) when none. */
      ghosts?: WikiListing[];
      /** How many pages «Earlier in this effort» holds, set only when they are
       *  all this fold has here: no member and no ghost (rail tabs PR 2). */
      earlierOnly?: number;
      /** The newest member's age; a ghost-only fold's newest ghost; with
       *  `earlierOnly`, the newest earlier page's. */
      ageMs: number;
      folded: boolean;
      /** Open because the reader is on a page inside it (or a Jira filter). */
      forcedOpen?: boolean;
      /** Drawn in the Overview lens: line two is the summary's first sentence (D3). */
      calm?: true;
      /** A sub-effort drawn right under its parent in the Efforts tab: the
       *  painter indents its heading (rail tabs PR 1). */
      sub?: true;
    }
  | {
      /**
       * The `+N more` row under a CLOSED series in Activity, after its peek rows.
       * A second control for the same fold — a click flips `toggleKey` exactly
       * as the series row does — and, like a group row, not a page: `shown`
       * does not count it.
       *
       * Under an open EFFORT fold (`effort` set) it is the fold's own «+N more»
       * key (`effort-all:<id>`), and once pressed it stays as «Show fewer»
       * (`expanded`), so the control a keyboard pressed is still there.
       */
      kind: "more";
      /** Drawn inside an open sub-effort's fold in the Efforts tab: the
       *  painter indents it under the parent with the heading (rail tabs PR 1). */
      inSub?: true;
      /** Drawn inside an open «Earlier in this effort» (rail tabs PR 2): one
       *  step further in than the fold's own rows. */
      inEarlier?: true;
      section: RailSection;
      foldKey: string;
      toggleKey: string;
      /** The members the closed series (or the open effort fold) holds that
       *  no row shows. */
      hidden: number;
      effort?: RailEffort;
      expanded?: true;
    }
  | {
      /** «Earlier in this effort · N pages» at a living effort's foot (rail
       *  tabs PR 2, D21): the pages it once held. A fold of its own, closed
       *  until the reader opens it. Not a page. */
      kind: "earlier-in";
      inSub?: true;
      section: RailSection;
      effort: RailEffort;
      foldKey: string;
      toggleKey: string;
      members: WikiListing[];
      ghosts?: WikiListing[];
      folded: boolean;
      forcedOpen?: boolean;
    }
  | {
      /** The Earlier tab's first line when the earlier list could not be read. */
      kind: "earlier-error";
      section: RailSection;
    }
  | {
      /** The Earlier tab's chips on a placed list (rail tabs PR 3), each with
       *  what it would list here. Not a page. */
      kind: "earlier-chips";
      section: RailSection;
      on: EarlierChip;
      /** `preview` only while there is one (PR 4). */
      counts: Readonly<Record<Exclude<EarlierChip, "preview">, number>> & { readonly preview?: number };
    }
  | {
      /** The Earlier tab's line about a preview of the run over the rest (rail
       *  tabs PR 4): what it holds, or null when its file could not be read. */
      kind: "preview-line";
      section: RailSection;
      totals: RailPreview["totals"] | null;
    }
  | {
      /** An effort of the preview, under its chip: a heading over only the pages
       *  it would get, `pages` of them here. Open unless the reader closed it. */
      kind: "preview-effort";
      section: RailSection;
      effort: RailEffort;
      isNew: boolean;
      pages: number;
      folded: boolean;
      forcedOpen?: boolean;
    }
  | {
      /** The head of a tab's list (rail tabs PR 1): what the tab holds, in
       *  words (`14 efforts`), with the lens switch and «?» beside it. Not a
       *  page; `shown` does not count it. */
      kind: "tab-head";
      section: RailSection;
      tab: RailTab;
      label: string;
    }
  | {
      /** The open page is not in this tab (D15): the line names it and the
       *  tab that holds it (`tab`), or the page alone when the facets filter
       *  it out (`tab` null). A click on it goes to that tab. The Earlier tab
       *  names itself when its chip hides the page's effort. Not a page row. */
      kind: "elsewhere";
      section: RailSection;
      page: WikiListing;
      tab: RailTab | null;
    }
  | {
      /** A day label between Latest rows under a date sort (Today,
       *  Yesterday, This week, Earlier this month, then the month). */
      kind: "day";
      section: RailSection;
      label: string;
    }
  | {
      /** The Latest tab's «Show more»: `hidden` rows are not drawn, a press
       *  draws `step` more. Not a page row. */
      kind: "latest-more";
      section: RailSection;
      hidden: number;
      step: number;
    };

/** What an Activity row carries onto the rail. */
export type RailActivity = Pick<ActivityRow, "kind" | "why" | "ageMs" | "worked" | "via">;

function railActivityOf(row: ActivityRow): RailActivity {
  return {
    kind: row.kind,
    why: row.why,
    ageMs: row.ageMs,
    ...(row.worked ? { worked: true as const } : {}),
    ...(row.via ? { via: row.via } : {}),
  };
}

export interface RailInput {
  /** The rail's lens (plan `muninn-wiki-rail-effort-headings`, D5): Overview
   *  draws an effort fold's newest 3 rows flat with few chips (D6); absent or
   *  All, the newest 8 on the derived-from tree. */
  lens?: "overview" | "all";
  /** Whether the rail shows ✋ (`movesPersonal`): a series with one is an open
   *  end of the «Earlier work» shelf (plan `muninn-wiki-rail-earlier-work`, D4). */
  movesPersonal?: boolean;
  /** Each series' date under a date sort (`seriesOrderDates`), by normalized
   *  fold key: the shelf's month labels and ages (D5). Absent under Title and
   *  Most linked: no month labels, ages from the newest member. */
  seriesDates?: ReadonlyMap<string, number>;
  /** The pages the current facets AND query select, already sorted — today's
   *  rail, unchanged. */
  filtered: WikiListing[];
  /** The pages the current facets select IGNORING the free-text query, same
   *  sort. Only the key jump reads it: the query IS the key, so filtering by it
   *  first would hide every page that references the issue without naming it in
   *  a field the substring search covers. */
  facetOnly: WikiListing[];
  filters: WikiFilters;
  /** Stored relPaths, most recently pinned first. */
  pins: string[];
  /**
   * The Activity ranking over the FILTERED pages, already truncated to the
   * wiki's row count (`rankActivity`). Ranked by the caller rather than here so
   * this module stays free of the scoring rule and of the clock it needs — and
   * because ranking the filtered set is what makes a facet NARROW the section
   * exactly as it narrows Pinned.
   */
  activity?: ActivityRow[];
  /**
   * A page's work term (`pageWorkTerm`), handed in only while the wiki's worked
   * gate is open — the series peek's input (D12). Absent ⇒ today's peek, the
   * members Activity ranked.
   */
  workTerm?: (p: WikiListing) => number;
  /** Recency sort modes only: `sortPages` has sunk the bookkeeping pages
   *  (index/log/CLAUDE) to the tail, so the remainder's trailing meta rows get
   *  a `Bookkeeping` header. Without it the date column jumps back to today at
   *  the bottom of a descending list and reads as a broken sort. */
  metaTail?: boolean;
  /**
   * The fold keys this reader has OPENED (`wiki-recents-store.ts`). Everything
   * else is closed — including every group on a browser that has never stored
   * anything, which is the default the feature is built around.
   */
  openFolds?: readonly string[];
  /**
   * The FAMILY and MONTH groups for this render (`wiki-groups.ts`), or nothing
   * when the reader has the `group families` toggle off. Computed by the caller
   * for the reason `activity` is: this module arranges the rail and owns no
   * grouping rule of its own, and a grouping is testable without one.
   *
   * A group is ignored under a query — a search flattens everything — and a
   * member Activity ranked or the reader pinned leaves its group for that
   * render, the same lift the attachment layer makes.
   */
  groups?: readonly RailGroup[];
  /**
   * The SERIES groups for this render (`groupSeries`), which the caller computes
   * whether or not `group families` is on: a series is an authored key, not a
   * name heuristic, so it is not behind that toggle.
   *
   * They are handed in SEPARATELY from `groups` because the two differ in every
   * way the rail cares about: a series claims its members BEFORE the family and
   * month rules are even computed (the caller does that subtraction — see
   * `withoutSeriesMembers`), Activity never lifts a member out of it (a ranked
   * member moves the WHOLE series into Activity instead), and otherwise it
   * renders as its own block above the remainder rather than at its first
   * member's position.
   *
   * A query flattens them like everything else.
   */
  seriesGroups?: readonly RailGroup[];
  /** On a placed list: the series as they were before the placing rule, read
   *  for the newest-plan dots and for nothing else. */
  dotSeries?: readonly RailGroup[];
  /**
   * The WORK-THREAD cards (`openThreadCards`, or `openWorkCards` at a grouping
   * stop), in render order, or nothing with no sessions memo (D11). An OPEN
   * card's focus pages are lifted out of Activity, Pinned and the groups
   * (D13); a closed card lifts nothing. In a group, only an open child of an
   * open group lifts (`openWorkThreadCards`).
   */
  threads?: readonly RailWorkCard[];
  /** The Group control for the Work threads label; absent ⇒ today's label. */
  workControl?: RailWorkControl;
  /**
   * Work map P4/D14: page key (normalized relPath) → its effort, handed in
   * by `railInputFor` only while `group by effort` is on and at least one
   * effort folds (`effortFolds` non-empty). An effort with a page in Activity
   * becomes one fold there, at its newest Activity page's slot, listing every
   * page of the effort in this listing; a page with no effort (or whose effort
   * has no Activity page) stays an ordinary row. Work threads hide only while
   * a fold forms (or the map GET is pending), which `railInputFor` decides.
   * Absent ⇒ plain Activity.
   */
  efforts?: ReadonlyMap<string, RailEffort>;
  /**
   * The ids of the efforts that fold (`foldedEffortIds` over `activity`),
   * computed once by `railInputFor`. Absent on a hand-built input ⇒ derived
   * here by the same function.
   */
  effortFolds?: ReadonlySet<string>;
  /**
   * D14: a page's age as Activity would date it (`activityAgeMs`), for the
   * effort-fold pages Activity did not rank: their order inside the fold and
   * the fold's age. Absent ⇒ such a page sorts last.
   */
  pageAgeMs?: (p: WikiListing) => number;
  /** The Pick up strip's rows (`pickUpRows`), newest first; absent or empty ⇒
   *  no strip. */
  pickUp?: readonly PickUpRow[];
  /**
   * The page the reader currently has OPEN, if any. The group HOLDING it is
   * expanded whatever the store says — a reader is never on a page the rail
   * hides, and a collapsed group carrying the `.active` row reads as the rail
   * losing the page. It is not persisted: leaving the page re-collapses it.
   *
   * "Holding it" is judged after the lift. A page Activity ranked or the reader
   * pinned is drawn one section up, so its family is not hiding it and renders
   * on the reader's own stored state instead.
   */
  openRelPath?: string;
  /**
   * Draw every fold OPEN, whatever the store says — a Jira filter sets it. The
   * facet promises "chip count = rows = `#wikiCount`", and a matching page
   * inside a closed series, family, month, attachment group or Bookkeeping is
   * neither a row nor counted. Each fold reports `forcedOpen`, so its control
   * says it cannot close rather than toggling a key nothing on screen reflects.
   */
  expandAll?: boolean;
  /**
   * The tab to draw (plan `muninn-wiki-rail-tabs`, PR 1, D13), handed in by
   * `railInputFor` only in effort mode: a work or themes map, «group by
   * effort» on, the index loaded. Absent ⇒ today's one list. A query or a
   * Jira filter draws today's list whatever this says (D14).
   */
  tab?: RailTab;
  /** The Efforts tab's efforts in their order (`orderRailEfforts`): every
   *  effort with a page in this listing, a sub-effort right after its parent. */
  effortList?: readonly RailEffort[];
  /** The earlier list in a tab (rail tabs PR 2): page key → the earlier effort
   *  holding it, page key → the living effort whose «Earlier in this effort»
   *  holds it, and the Earlier tab's efforts in their order. */
  earlier?: { efforts: ReadonlyMap<string, RailEffort>; within: ReadonlyMap<string, RailEffort>; list: readonly RailEffort[] };
  earlierError?: true;
  /** A placed list (rail tabs PR 3): no shelf and no series at an effort's
   *  foot in any tab, and the Earlier tab's chips. `list` is the efforts the
   *  chip `on` keeps, in order; `noEffort` the work pages no effort and no entry
   *  holds, newest first, with the date their day labels read. Absent ⇒ the
   *  shelf, whatever else the tab has. */
  earlierChips?: {
    on: EarlierChip;
    openEnds: ReadonlySet<string>;
    list: readonly RailEffort[];
    noEffort: readonly WikiListing[];
    noEffortDateMs: (p: WikiListing) => number;
  };
  /** A preview of the run over the rest (rail tabs PR 4), with the headings the
   *  reader closed. Drawn only beside `earlierChips`, so on a placed list. */
  preview?: RailPreview & { folded: ReadonlySet<string> };
  previewError?: true;
  /** The pages written after the map's run that no effort holds: «Not in an
   *  effort yet» at the Efforts tab's foot. */
  unplaced?: readonly WikiListing[];
  /** How many Latest rows to draw; absent ⇒ `LATEST_ROWS_STEP`. */
  latestLimit?: number;
  /** A page's date under the sort, for the Latest tab's day labels; absent
   *  (a sort that is not by date) ⇒ no labels. */
  latestDateMs?: (p: WikiListing) => number;
  /** The anchored instant the day labels count from. */
  now?: number;
  /** The open page as the listing knows it, so the D15 line can name a page
   *  the facets filter out. */
  openPage?: WikiListing;
}

export interface RailModel {
  entries: RailEntry[];
  /** DISTINCT pages among the rows — what the "N / total" count reports. A page
   *  rendered in both a section and the listing below counts once. In a tab
   *  (rail tabs PR 1) it is the distinct pages of the tab's list, drawn or
   *  behind a closed heading or «Show more». */
  shown: number;
  /** Set when tabs draw: the tab drawn and each tab's own count (Efforts: its
   *  headings, Earlier: its efforts and series; Latest has none), and whether the first
   *  tab is a themes map's. */
  tabs?: { tab: RailTab; efforts: number; earlier: number; themes: boolean };
}

/**
 * Is this page pinned? THE pin comparison — exported because there were two, and
 * they disagreed: `buildRail` resolved pins through `findPageByRelPath`
 * (case- and separator-insensitive, for the reason that function's own doc
 * gives) while the rail's DOM painter used a raw `indexOf`. Measured live, a
 * pins key holding `CONCEPTS/FILLER-56.MD` rendered the page under `Pinned`
 * while its ★ read "Pin this page"; clicking it appended a SECOND entry for the
 * same page, which then rendered twice under a `#wikiCount` that said otherwise
 * — the "every page appears exactly ONCE" invariant, broken by the two halves
 * answering differently.
 *
 * ⚠️ **This closes the READ halves only, and saying otherwise was wrong.** Round
 * 5 claimed "exactly one pin comparison" while `togglePin` and
 * `parseRelPathList` each still carried their own raw one — so the duplicate
 * survived, with a worse label: the star now READ "Unpin this page" and still
 * appended a second entry. What actually closes it is normalizing at the
 * STORAGE BOUNDARY (`parseRelPathList` on the way in, the writer on the way
 * out), which makes every comparison downstream exact by construction. This
 * function is the comparison for the two sides that hold a page rather than a
 * stored string: `buildRail` and the DOM painter.
 */
export function isPinnedRelPath(pins: readonly string[], relPath: string): boolean {
  const want = normalizeRel(relPath);
  return pins.some((p) => normalizeRel(p) === want);
}

/**
 * Are the recall sections allowed on screen? Only with the search box empty.
 *
 * A facet (domain/folder/type/tag/status/follow-ups) NARROWS them rather than
 * hiding them: `buildRail` resolves Pinned from the FILTERED pages, so under
 * `type=plan` the section is exactly the plans the reader pinned, and a pin from
 * another type does not resolve. The first cut hid the sections on any facet, on
 * the theory that a row from another domain contradicts the filter — but that
 * row was never on screen, and what the reader actually lost was their pins the
 * moment they picked a type. A query is different: a search is "find this", and
 * the Jira-key jump owns that head of the rail.
 */
export function railSectionsVisible(filters: WikiFilters): boolean {
  return !filters.q.trim();
}

/** Resolve stored relPaths against a listing, in the STORED order, dropping what
 *  no longer resolves and what `seen` already accounts for.
 *
 *  `seen` is the caller's running set of pages already rendered, keyed on the
 *  normalized relPath — which is what makes a page Activity already lifted (under
 *  either spelling) render once, up there rather than twice.
 *
 *  Through `findPageByRelPath`, which normalizes case and separators on BOTH
 *  sides — the reader's one relPath lookup, and not an optimisation: a stored
 *  relPath comes back from a `?relPath=` deep link and an Atlas node key
 *  lowercases before it becomes a graph id, so a raw `===` drops a pin that is
 *  in fact still there, with no way to tell it from a deleted page.
 *
 *  Deliberately does not report the misses: an entry is unresolvable both when
 *  its page was deleted and when the listing has not arrived yet, and pruning
 *  storage on the second would erase the reader's pins on every slow load. */
function resolve(relPaths: string[], pages: WikiListing[], seen: Set<string>): WikiListing[] {
  const out: WikiListing[] = [];
  for (const rel of relPaths) {
    const p = findPageByRelPath(pages, rel);
    // Deduped by the PAGE, not by the stored string. Storage is normalized at
    // its own boundary, but this is `buildRail`'s invariant — "every page
    // appears exactly ONCE" — and it must not depend on an upstream that a key
    // written by an older build can violate.
    if (!p || seen.has(normalizeRel(p.relPath))) continue;
    seen.add(normalizeRel(p.relPath));
    out.push(p);
  }
  return out;
}

const DAY_MS = 24 * 3600 * 1000;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The Latest tab's day label for a page dated `ms` (rail tabs PR 1): Today,
 *  Yesterday, This week (the last 7 days), Earlier this month (an older day of
 *  the same calendar month), then the month and year; `Undated` for no date.
 *  Local days. */
export function latestDayLabel(ms: number, now: number): string {
  if (!(ms > 0) || !Number.isFinite(ms)) return "Undated";
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (ms >= start.getTime()) return "Today";
  if (ms >= start.getTime() - DAY_MS) return "Yesterday";
  if (now - ms < 7 * DAY_MS) return "This week";
  const d = new Date(ms);
  if (d.getFullYear() === start.getFullYear() && d.getMonth() === start.getMonth()) return "Earlier this month";
  return `${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * The whole rail, in render order.
 *
 * **The invariant: every page appears exactly ONCE.** Sections MOVE a row up,
 * they never copy it. The first cut left the listing complete and let a lifted
 * page render twice, which was wrong in five measured ways at once:
 * `.wiki-list-item[data-relpath=…]` stopped naming one element (a strict-mode
 * violation for four existing e2e specs), the open page got TWO `.active`
 * highlights, `#wikiCount` disagreed with the rows on screen, `e2e/wiki-refresh`
 * went red counting rows, and the rail grew a row on every article view. The
 * "it is a shortcut to a row dozens of positions down" argument does not survive
 * any of that: the reader gets the row at the top, with a header saying why.
 *
 * The states, enumerated:
 *
 *  - **A query, no key** — the rows exactly as today, with no headers at all.
 *  - **No query, nothing stored** — `Activity` alone (the wiki's own news needs
 *    nothing stored), and on an undated wiki not even that. A fresh browser must
 *    not grow furniture it has nothing to put in.
 *  - **No query, something pinned** — `Activity`, `Pinned`, then `Other pages`:
 *    the listing MINUS what the two sections lifted out of it. **Claim order is
 *    the precedence**, and Activity claims FIRST: a page that is both new and
 *    pinned renders under Activity, because the reader's question at the top of
 *    the rail is "what happened", and a row repeated under Pinned would break the
 *    one-row-per-page invariant above. A page Activity lifted keeps its ★ and its
 *    pin, so a week later it is back under `Pinned`. When the sections lift every
 *    page, there is no remainder and no third header. A facet NARROWS both (they
 *    resolve from the filtered list) rather than hiding them.
 *  - **`metaTail`** (recency sorts, no query) — the remainder's sunk
 *    bookkeeping pages render last under a `Bookkeeping` header, so their
 *    fresh dates at the bottom of a descending list are explained rather than
 *    read as a bug. Only when there IS a list above them — lifted rows count,
 *    so a meta-only remainder under Pinned still gets the header; a rail that
 *    is meta pages ALONE, or any query, renders plain rows.
 *  - **A key that resolves** — the jump block first, then `Other matches` with
 *    the ordinary results minus the jump's rows.
 *  - **A key that resolves to nothing** — the next candidate gets its turn
 *    (`parseJiraKeyCandidates`); when none resolves, no jump block, no header,
 *    ordinary results. That fallback is what makes the permissive parse free.
 *
 * Sections and the jump are mutually exclusive by construction: the jump needs a
 * query and the sections need an empty one.
 *
 * **GROUPS (attachments) obey the same invariant, which is what makes them
 * safe.** A page the store paired (`parent`/`children`) renders under its parent
 * — or, in a closed group, not at all — and never twice:
 *
 *  - **Activity ranks FAMILIES.** `rankActivity` rolls a ranked child up into
 *    its parent's row (`via`), so a parent Activity lifts takes its group with
 *    it — closed unless the reader opened that key — and a group is never split
 *    across two sections. A raw child row handed in anyway (a caller that did
 *    not roll up) is still emitted as itself, lifted, and leaves the chip.
 *  - **A closed group emits no child rows**, so `shown` — and with it
 *    `#wikiCount` — goes DOWN, and the chip says by how much. A count that
 *    disagreed with the rows on screen is the failure this whole module is
 *    written around.
 *  - **A query flattens everything.** No groups, no chips, no hidden rows.
 *  - **The open page's group is forced open**, whatever the store holds.
 *  - **A child whose PARENT the facets filtered away is an ordinary row.**
 *    Folding it under a page that is not on screen would delete it from the rail.
 *
 * **FAMILIES and MONTHS (`groups`) are the same invariant one layer up**, and
 * the caller computes them (`wiki-groups.ts`) exactly as it ranks Activity:
 *
 *  - a group row is NOT a page: it carries no relPath, `shown` does not count
 *    it, and a closed group emits none of its members — so `#wikiCount` goes
 *    down and the roll-up says what is behind it;
 *  - **a member Activity ranked or the reader pinned leaves the group** for
 *    that render, and the roll-up drops it: it is on screen, one section up;
 *  - a member that is itself a PARENT keeps its own attachment group inside the
 *    family body, one indent further in;
 *  - the group takes the position of its first remaining member, so the reader's
 *    own sort places it;
 *  - **the open page's group is forced open** — including when the reader is on
 *    an attachment child of a member — but only while that page is still one of
 *    the members this group DRAWS: lifted into Activity or Pinned it is already
 *    on screen, and forcing the group open would hide the reader's own stored
 *    state behind a disabled fold control for nothing;
 *  - **one group may default to OPEN**: the newest month among the groups that
 *    render (`defaultOpenGroupKey`), chosen after the lift for the same reason,
 *    and expressed with the `closed:` key spelling so neither key's meaning can
 *    move when the default does;
 *  - and a query flattens groups exactly as it flattens attachments.
 *
 * **SERIES (`seriesGroups`) are placed by Activity, never split by it.** A
 * member Activity ranked (or a member's attachment child) puts the WHOLE series
 * at that Activity slot; closed, it shows up to `SERIES_PEEK_MAX` ranked
 * members and a `+N more` row. A series nothing ranked renders in the `Series`
 * block above the remainder. A pinned member Activity did not rank itself
 * (unranked, or ranked only through its child) renders under `Pinned` and as a
 * ghost in the open series.
 */
export function buildRail(input: RailInput): RailModel {
  const { filtered, facetOnly, filters, pins, metaTail, activity } = input;
  const entries: RailEntry[] = [];
  const isPinned = (p: WikiListing): boolean => isPinnedRelPath(pins, p.relPath);

  /** Every page already rendered above, so the remainder can drop it. */
  const claimed = new Set<string>();
  const claim = (p: WikiListing): void => void claimed.add(normalizeRel(p.relPath));

  // ── Groups ────────────────────────────────────────────────────────────
  // A query FLATTENS everything (the Jira jump's rule, extended): a search is
  // "find this", and a hit hidden inside a closed group is a result the reader
  // asked for and cannot see. Groups are for browsing.
  const grouped = railSectionsVisible(filters);
  // The tabs (plan `muninn-wiki-rail-tabs`, PR 1): only in effort mode, and
  // never under a query or a Jira filter, which draw today's list (D14).
  const tab: RailTab | null = grouped && !input.expandAll && input.tab ? input.tab : null;
  const byRel = new Map<string, WikiListing>();
  for (const p of filtered) byRel.set(normalizeRel(p.relPath), p);
  /** parent key → the children of that parent PRESENT in this filtered set. */
  const childrenOf = new Map<string, WikiListing[]>();
  /** child key → its parent page. A child whose parent the facets filtered away
   *  is NOT in here: it renders as an ordinary row rather than vanishing with a
   *  group that is not on screen. */
  const parentOf = new Map<string, WikiListing>();
  if (grouped) {
    /** Every page here that names a parent PRESENT here — the test for "is this
     *  page itself a child", which is how a group two levels deep is refused. */
    const isChild = new Set<string>();
    for (const p of filtered) {
      if (!p.parent) continue;
      const parent = byRel.get(normalizeRel(p.parent));
      if (!parent || parent === p) continue;
      isChild.add(normalizeRel(p.relPath));
    }
    for (const p of filtered) {
      if (!p.parent) continue;
      const parent = byRel.get(normalizeRel(p.parent));
      if (!parent || parent === p) continue;
      // ⚠️ A parent that is ITSELF a child pairs nothing here. One level deep is
      // the STORE's invariant, not a guarantee about the payload this function is
      // handed — and a two-level chain (or a cycle: `a.parent=b`, `b.parent=a`)
      // put every page of it inside a group whose own row was inside another
      // group, so neither was emitted and both vanished from the rail with no
      // count to show for them. Dropping the pairing leaves ordinary rows, which
      // is the one degrade that cannot lose a page.
      if (isChild.has(normalizeRel(parent.relPath))) continue;
      const key = normalizeRel(parent.relPath);
      const arr = childrenOf.get(key);
      if (arr) arr.push(p);
      else childrenOf.set(key, [p]);
      parentOf.set(normalizeRel(p.relPath), parent);
    }
  }
  // ── Families and months ───────────────────────────────────────────────
  // The second grouping layer, and it obeys the same invariant: a group MOVES
  // its members into its own block, it never copies them, and a member the
  // Activity ranking or the reader's pin took is not in the block at all.
  /** page key → the series/family/month group it belongs to in this render. */
  const groupOf = new Map<string, RailGroup>();
  /** group key → its members PRESENT in this filtered set, in the sort's order. */
  const groupMembers = new Map<string, WikiListing[]>();
  const listedSeries = grouped ? (input.seriesGroups ?? []) : [];
  // On a placed list every series is in an effort: the tabs group by none.
  const chips = tab ? input.earlierChips : undefined;
  const seriesList = chips ? [] : listedSeries;
  const registerGroups = (gs: readonly RailGroup[]): void => {
    for (const g of gs) {
      const key = normalizeFoldKey(g.key);
      const present: WikiListing[] = [];
      for (const m of g.members) {
        const mk = normalizeRel(m.relPath);
        // ⚠️ A page that is an attachment CHILD here is not a group member,
        // whatever the grouping said: it renders under its parent, and claiming
        // it for a family as well would put one page in two blocks.
        if (!byRel.has(mk) || parentOf.has(mk) || groupOf.has(mk) || effortOf.has(mk) || earlierOf.has(mk) || withinOf.has(mk)) continue;
        groupOf.set(mk, g);
        present.push(m);
      }
      if (present.length) groupMembers.set(key, present);
    }
  };
  // ── Effort folds (work map P4, D14) ──────────────────────────────────
  // An effort with a page Activity ranked gets one fold, and that fold claims
  // EVERY page of the effort in this listing, ahead of series and families
  // (the caller subtracts the same pages before it groups). An attachment
  // child the map lists is the fold's own row, lifted from under its parent
  // (below); an effort with no Activity page claims nothing.
  // X1: the mode is on only while a fold forms — no fold, no hidden threads.
  // In a tab every effort of the Efforts tab's list folds, ranked or not.
  const folded =
    tab && input.efforts?.size
      ? new Set((input.effortList ?? []).map((e) => e.id))
      : grouped && input.efforts?.size
        ? (input.effortFolds ?? foldedEffortIds((activity ?? []).filter((r) => byRel.has(normalizeRel(r.page.relPath))), input.efforts))
        : null;
  const effortMode = !!folded?.size;
  /** page key → the effort fold that lists it. */
  const effortOf = new Map<string, RailEffort>();
  if (effortMode) {
    for (const p of filtered) {
      const e = effortFoldOf(p, input.efforts!, folded!);
      if (e) effortOf.set(normalizeRel(p.relPath), e);
    }
  }
  /** In a tab with an earlier list: page key → the earlier effort that holds it. */
  const earlierOf = new Map<string, RailEffort>();
  /** …and page key → the living effort whose «Earlier in this effort» holds it. */
  const withinOf = new Map<string, RailEffort>();
  if (tab && input.earlier) {
    for (const p of filtered) {
      const k = normalizeRel(p.relPath);
      if (p.culled || effortOf.has(k)) continue;
      const e = input.earlier.efforts.get(k);
      const w = input.earlier.within.get(k);
      if (e) earlierOf.set(k, e);
      else if (w) withinOf.set(k, w);
    }
  }
  if (grouped) {
    // ⚠️ SERIES FIRST, and that order is the precedence rule. A page carrying a
    // `series:` key is in that series and nowhere else — the caller has already
    // taken those pages out of the set the family and month rules were computed
    // over, so a family that lost a member below `FAMILY_MIN` never formed at
    // all; this skip is what holds the line for a family the caller DID hand in
    // (a stale groups array, a caller that forgot the subtraction) rather than
    // the mechanism.
    registerGroups(seriesList);
    registerGroups(input.groups ?? []);
  }
  /** Is this page claimed by a SERIES in this render? The remainder skips it:
   *  the series block above has already accounted for it, open or closed. */
  const inSeries = (p: WikiListing): boolean =>
    groupOf.get(normalizeRel(p.relPath))?.kind === "series";
  /** The newest plan of each series, keyed on relPath — the rows that earn the
   *  latest dot, wherever they render (a pinned one keeps it under `Pinned`). */
  const latestRels = new Set<string>();
  for (const g of input.dotSeries ?? listedSeries) if (g.latestRel) latestRels.add(normalizeRel(g.latestRel));

  const open = input.openFolds ?? [];
  // The open page forces ITS group open — the group it is in when it is a child,
  // its own when it is a parent, and `Bookkeeping` when it is a meta page.
  const forced = new Set<string>();
  if (grouped && input.openRelPath) {
    const openKey = normalizeRel(input.openRelPath);
    const openPage = byRel.get(openKey);
    // The open CHILD's parent is forced below, after the lifts.
    if (childrenOf.has(openKey)) forced.add(openKey);
    if (openPage && isMetaPage(openPage)) forced.add(SECTION_META_FOLD_KEY);
    // NB the FAMILY or MONTH holding the open page is NOT forced here: whether
    // it should be depends on the lift, which has not happened yet. See
    // `forcedGroupKey` below.
  }
  if (input.expandAll) {
    for (const k of childrenOf.keys()) forced.add(k);
    forced.add(SECTION_META_FOLD_KEY);
  }
  const isOpen = (key: string): boolean => forced.has(key) || isFoldOpen(open, key);

  /**
   * The children LIFTED out of their groups by this render — the ones Activity
   * ranked or the reader pinned, which are emitted as rows of their own wherever
   * that section puts them.
   *
   * ⚠️ Filled BEFORE the first row is emitted, and that is the whole point. The
   * chip stands for "the rows this group is hiding", so it has to be counted
   * against the FINAL placement of every child — and `claimed` only knows about
   * the rows drawn SO FAR. Activity emits in rank order, so a parent ranked above
   * its own child was drawn while that child was still unclaimed: the chip said
   * `2 attached` and the render then drew one of the two, one row further down.
   */
  const lifted = new Set<string>();

  /**
   * EVERY page the recall sections took for this render — Activity's rows and
   * the resolved pins, members and children alike. `lifted` above is the subset
   * the attachment chips need (children only); this is the set the family/month
   * census and the forced-open rule are computed from.
   *
   * ⚠️ Not `claimed`: a census is a fact about the SLATE, so it may only be a
   * function of the lift — "what has been painted so far" is a fact about the
   * sort. That is the rule this set STATES; it is not what closed the
   * sort-dependent roll-up. The measured bug (one slate reading `3 shipped`
   * with its successor above the family and `3 shipped · 1 superseded` below)
   * was a child belonging to the wrong family, and it is closed by SUCCESSOR
   * membership in `groupFamilies` — a rule-4 child belongs to the slate its
   * successor belongs to, so a stray retired page never reaches this census at
   * all. With that in place `claimed` and `sectionLifted` cannot disagree HERE
   * (a page in `claimed` but not `sectionLifted` was painted by an earlier
   * group or the remainder, and neither can hold this family's member or the
   * successor of its rule-4 child), so the choice is one of intent, not of
   * behaviour.
   */
  const sectionLifted = new Set<string>();

  /** The Latest tab's chip: the effort of the Efforts tab holding this page. */
  const chipEffort = (key: string): RailEffort | undefined => {
    const e = effortOf.get(key);
    if (e) return activityEfforts.has(e.id) ? e : undefined;
    return earlierOf.get(key) ?? withinOf.get(key);
  };
  /** Emit one row, claiming the page. A PARENT row takes its unclaimed, unlifted
   *  children with it — under it when the group is open, into the chip's count
   *  when it is closed — so a group is never split across two sections. */
  const emitRow = (
    page: WikiListing,
    section: RailSection,
    extra: {
      activity?: RailActivity;
      /** The ranking's `newerChildren` — read only to set `childNewer`. */
      newerChildren?: readonly string[];
      /** True only on the recursive call below, i.e. the row really is drawn
       *  inside its parent's group. A row emitted anywhere else is `lifted`. */
      underParent?: boolean;
      /** Set only by the family/month block below, i.e. the row really is drawn
       *  inside that group's body. A member lifted into Activity or Pinned is
       *  emitted without it, and so without the indent. */
      inGroup?: RailGroup;
      /** Set only by an open effort fold (P4): the row is drawn in its body. */
      inEffort?: RailEffort;
      /** Beside `inEffort`: the effort is the preview's, not one that stands. */
      preview?: "new" | "gets";
      /** The page's role in that effort (D14): the row's role chip. */
      role?: string;
      /** Set only by an open effort fold in the All lens: where the row hangs
       *  on the fold's tree. Its attachment children are drawn under it. */
      tree?: { draw: RailTreeDraw; kids: boolean };
      /** Set only by an open effort fold in the Overview lens (D6). */
      calm?: boolean;
      /** Set only by a series drawn at the foot of an effort fold (D8). */
      nested?: boolean;
      /** Set only by the work-thread block: the open card's name. */
      thread?: string;
      /** The open card is a Sessions-stop card (no Make own thread on its rows). */
      session?: boolean;
      created?: boolean;
      /** Set only by the Latest tab: the row names its effort in a chip. */
      chip?: boolean;
    } = {},
  ): void => {
    const key = normalizeRel(page.relPath);
    const parent = parentOf.get(key);
    const mine = (childrenOf.get(key) ?? []).filter(
      (c) => !claimed.has(normalizeRel(c.relPath)) && !lifted.has(normalizeRel(c.relPath)),
    );
    const folded = mine.length > 0 ? !isOpen(key) : undefined;
    const childNewer =
      folded === true &&
      !!extra.newerChildren?.length &&
      mine.some((c) => extra.newerChildren!.includes(normalizeRel(c.relPath)));
    claim(page);
    entries.push({
      kind: "row",
      section,
      page,
      pinned: isPinned(page),
      ...(extra.activity ? { activity: extra.activity } : {}),
      // `forcedOpen` rides the row so the painter can render a chip that does not
      // pretend to toggle: this group is open because the reader is ON a page
      // inside it, and a click can only write a stored key with no visible effect.
      ...(mine.length ? { children: mine, folded, ...(forced.has(key) ? { forcedOpen: true } : {}) } : {}),
      ...(childNewer ? { childNewer: true as const } : {}),
      ...(parent
        ? {
            child: { parent, pairedBy: page.pairedBy ?? "" },
            ...(extra.underParent ? {} : { lifted: true }),
          }
        : {}),
      ...(extra.inGroup
        ? { member: { label: extra.inGroup.label, kind: extra.inGroup.kind } }
        : extra.inEffort
          ? { member: { label: extra.inEffort.name, kind: "effort" as const, ...(extra.inEffort.kind === "themes" ? { theme: true as const } : {}), ...(extra.preview ? { preview: extra.preview } : {}) } }
          : {}),
      ...(latestRels.has(key) ? { latest: true as const } : {}),
      ...(extra.thread !== undefined ? { thread: { name: extra.thread, ...(extra.session ? { session: true as const } : {}) } } : {}),
      ...(extra.created ? { created: true as const } : {}),
      ...(extra.role ? { role: extra.role } : {}),
      ...(extra.tree ? { tree: extra.tree.draw } : {}),
      ...(extra.calm ? { calm: true as const } : {}),
      ...(extra.nested ? { nested: true as const } : {}),
      ...(extra.chip && chipEffort(key) ? { effortChip: chipEffort(key)!, ...(withinOf.has(key) ? { effortChipEarlier: true as const } : {}) } : {}),
    });
    if (mine.length && !folded) {
      // A child of a group MEMBER stays inside its own parent's group and
      // inherits the membership, so the painter can indent it one level further
      // rather than drawing it at the family's own depth — where it would read
      // as a sibling of the page it belongs to.
      // In an effort fold's tree the child keeps the lines that continue past
      // its row (D4), so a later sibling's guide line is not broken by it.
      const tree = extra.tree ? { draw: attachDraw(extra.tree.draw, extra.tree.kids), kids: false } : undefined;
      for (const c of mine) emitRow(c, section, { underParent: true, inGroup: extra.inGroup, inEffort: extra.inEffort, ...(extra.preview ? { preview: extra.preview } : {}), ...(tree ? { tree } : {}), ...(extra.calm ? { calm: true } : {}), ...(extra.nested ? { nested: true } : {}), ...(extra.chip ? { chip: true } : {}) });
    }
  };

  // The first candidate key that names a page on this wiki wins; a candidate
  // resolving to nothing costs nothing and yields to the next.
  let jump: JiraKeyJump | null = null;
  for (const candidate of parseJiraKeyCandidates(filters.q)) {
    const resolved = jiraKeyJump(facetOnly, candidate);
    if (resolved.total > 0) {
      jump = resolved;
      break;
    }
  }

  if (jump) {
    entries.push({ kind: "header", section: "jump", label: jumpHeaderLabel(jump) });
    for (const p of jump.rows) {
      entries.push({ kind: "row", section: "jump", page: p, pinned: isPinned(p) });
      claim(p);
    }
  }

  // ── Activity and Pinned: what they take ───────────────────────────────
  // ⚠️ Activity claims BEFORE the pin list, so a page it lifts is skipped by
  // Pinned and the remainder alike. Moving this block below it silently changes
  // which section a new pinned page renders under, and nothing but this
  // ordering decides it.
  //
  // Collected here and EMITTED further down, after the groups' open state is
  // known: a series Activity ranked renders at its Activity slot, and whether
  // that row is open depends on the lift both sections make.
  /** One Activity slot: a page, or a series one of its pages earned. */
  type ActivityItem = { row: ActivityRow } | { seriesKey: string } | { effortId: string; rel: string };
  const activityItems: ActivityItem[] = [];
  const activityRows: ActivityRow[] = [];
  /**
   * The series Activity ranked, by fold key: the series and the members that put
   * it there, in rank order. A member's attachment child ranks FOR its parent —
   * the child renders under that parent, never as a loose Activity row.
   */
  const activitySeries = new Map<string, { group: RailGroup; ranked: WikiListing[] }>();
  /**
   * P4: the effort folds Activity holds, by effort id, each with its Activity
   * rows in rank order — the rows that place the fold (its slot). Its pages,
   * age and default-open test read `effortDraws` (D14); these rows give its
   * age only when no page has a finite one.
   */
  const activityEfforts = new Map<string, { effort: RailEffort; rows: ActivityRow[] }>();
  /** Every page an effort fold holds, open or closed: the remainder skips them. */
  const effortHeld = new Set<string>([...effortOf.keys(), ...earlierOf.keys(), ...withinOf.keys()]);
  /** page key → the Activity row that ranked it, for the date cell of a series
   *  member drawn in Activity. */
  const activityOf = new Map<string, ActivityRow>();
  /** Series members Activity ranked THEMSELVES — not only through a child. Only
   *  these outrank a pin: a ★ on a page whose diagram changed stays a ★. */
  const selfRanked = new Set<string>();
  /** The series member a page ranks FOR: itself, or the member it is attached
   *  to. Null for a page no series holds. */
  const seriesHolderOf = (p: WikiListing): { group: RailGroup; holder: WikiListing } | null => {
    const key = normalizeRel(p.relPath);
    const own = groupOf.get(key);
    if (own?.kind === "series") return { group: own, holder: p };
    const parent = parentOf.get(key);
    const viaParent = parent ? groupOf.get(normalizeRel(parent.relPath)) : undefined;
    if (parent && viaParent?.kind === "series") return { group: viaParent, holder: parent };
    return null;
  };
  let pinned: WikiListing[] = [];
  // ── Work threads: what an OPEN card takes (D13) ───────────────────────
  // ⚠️ Claimed FIRST, above Activity: the section renders above it, and a page
  // in an open card leaves Activity, Pinned and its groups the way a pin takes
  // a page out of a group. The caller ranked Activity with these same pages
  // excluded (`openThreadCards` decides both), so this skip is the one-row
  // invariant's backstop rather than the mechanism. A page two cards list
  // renders in the first — the server already gives a hub to one thread (D16).
  // A closed card lifts nothing.
  // D14: with effort folds on, Work threads are not drawn and lift nothing;
  // unchecking `group by effort` brings them back.
  const cards = grouped && !effortMode && !tab ? (input.threads ?? []) : [];
  /** page key → the open card it renders in. Empty in the effort mode. */
  const threadLifted = new Map<string, RailThreadCard>();
  for (const c of openWorkThreadCards(cards)) {
    for (const p of c.focus) {
      const k = normalizeRel(p.relPath);
      if (!byRel.has(k) || threadLifted.has(k) || claimed.has(k)) continue;
      threadLifted.set(k, c);
    }
  }
  if (grouped) {
    // Deduped by PAGE, like `resolve` and for the same reason: the
    // one-row-per-page invariant must not depend on the caller's input being
    // duplicate-free.
    const seen = new Set<string>();
    // A tab draws no Activity: its effort folds are placed by the list below.
    for (const row of tab ? [] : (activity ?? [])) {
      const rel = normalizeRel(row.page.relPath);
      if (claimed.has(rel) || seen.has(rel) || threadLifted.has(rel)) continue;
      seen.add(rel);
      // P4: a page in an effort folds under that effort's row — ahead of the
      // series test, since the fold claims the page first (D14). Every row
      // leaves a slot candidate here; the fold keeps only the slot of its
      // newest DRAWN row (pruned once the pins are resolved, below). The page
      // is already in `effortHeld` (seeded from `effortOf`).
      const effort = effortOf.get(rel);
      if (effort) {
        let bucket = activityEfforts.get(effort.id);
        if (!bucket) {
          bucket = { effort, rows: [] };
          activityEfforts.set(effort.id, bucket);
        }
        activityItems.push({ effortId: effort.id, rel });
        bucket.rows.push(row);
        activityRows.push(row);
        continue;
      }
      // ⚠️ A SERIES MEMBER MOVES THE WHOLE SERIES, and this is the one place it
      // is decided — the deliberate difference from a family, where "Activity
      // ranks PAGES, not groups" lifts a member out. A series is the work the
      // reader returns to: lifting its newest page alone renders the series
      // without the member the whole row is about, and leaving it in a block
      // below Activity hid the reader's newest work under week-old rows
      // (measured on melosys-kode-wiki: a 15h member below an 8d Activity top).
      // So the series takes the slot of its best-ranked member. Pinned is the
      // other way round (the ★ is explicit), and that lift leaves a ghost row.
      const held = seriesHolderOf(row.page);
      if (held) {
        const foldKey = normalizeFoldKey(held.group.key);
        let entry = activitySeries.get(foldKey);
        if (!entry) {
          entry = { group: held.group, ranked: [] };
          activitySeries.set(foldKey, entry);
          activityItems.push({ seriesKey: foldKey });
        }
        const holderKey = normalizeRel(held.holder.relPath);
        if (!entry.ranked.some((m) => normalizeRel(m.relPath) === holderKey)) entry.ranked.push(held.holder);
        // The holder's date cell is the best signal that ranked it — its own, or
        // its child's when only the child ranked. First seen is best: rank order.
        if (!activityOf.has(holderKey)) activityOf.set(holderKey, row);
        // A row the roll-up earned through a child (`via`) is self-ranked only
        // when the page's own score cleared the floor too (`ownRanked`).
        if (held.holder === row.page && (!row.via || row.ownRanked)) selfRanked.add(holderKey);
        continue;
      }
      activityRows.push(row);
      activityItems.push({ row });
    }
    // Activity wins the overlap because the SEEN set is shared: a page it already
    // took is skipped here, whatever spelling the pin list holds it under. There
    // used to be a `!isPinned` filter on this line as well, and having two
    // mechanisms for one outcome meant NEITHER was pinned — a review survey found
    // that unsharing the set and dropping the filter each survived the whole
    // suite, while doing both together failed.
    //
    // A series member Activity ranked ITSELF counts as taken too: it renders in
    // its series' Activity row, so a pin on it must not draw it a second time.
    // One ranked only through its attachment child does not — its pin resolves,
    // and the series row names it as a ghost like any pinned member.
    //
    // Resolved BEFORE the Activity rows are emitted (against a COPY of `claimed`,
    // since nothing is drawn yet) for the two-pass reason above: both sections'
    // placements have to be known before the first chip is counted.
    const pinSeen = new Set(claimed);
    for (const key of threadLifted.keys()) pinSeen.add(key);
    // An effort fold's row does NOT count as taken: a closed fold draws no
    // rows, so a pin on its page resolves to `Pinned` and the fold names it as
    // a ghost — the series rule, so a ★ row never sits inside a closed fold.
    for (const row of activityRows) {
      const key = normalizeRel(row.page.relPath);
      if (!effortHeld.has(key)) pinSeen.add(key);
    }
    for (const key of selfRanked) pinSeen.add(key);
    pinned = resolve(pins, filtered, pinSeen);
    for (const p of [...threadLifted.keys(), ...activityRows.map((r) => r.page.relPath), ...pinned.map((x) => x.relPath)]) {
      const key = normalizeRel(p);
      sectionLifted.add(key);
      if (parentOf.has(key)) lifted.add(key);
    }
    // D14: an attachment child an effort fold lists is drawn in the fold, as
    // its own row with its role, so its parent's group does not take it.
    for (const key of effortHeld) if (parentOf.has(key)) lifted.add(key);
  }
  // The Efforts tab: every effort of the list with a page here is a fold, in
  // the list's order; its rows Activity ranked keep their marks (`rowOf`).
  if (tab && effortMode) {
    const rowsOf = new Map<string, ActivityRow[]>();
    for (const row of activity ?? []) {
      const e = effortOf.get(normalizeRel(row.page.relPath));
      if (e) rowsOf.set(e.id, [...(rowsOf.get(e.id) ?? []), row]);
    }
    const held = new Set([...effortOf.values(), ...withinOf.values()].map((e) => e.id));
    for (const e of input.effortList ?? []) {
      if (held.has(e.id) && !activityEfforts.has(e.id)) activityEfforts.set(e.id, { effort: e, rows: rowsOf.get(e.id) ?? [] });
    }
  }
  // The open child's parent is forced only while the child renders under it:
  // a child an open card or a pin lifted is on screen in that section, so the
  // parent's chip stays the reader's toggle (arch review 2026-10, finding 72).
  if (grouped && input.openRelPath) {
    const openKey = normalizeRel(input.openRelPath);
    const openParent = parentOf.get(openKey);
    if (openParent && !lifted.has(openKey)) forced.add(normalizeRel(openParent.relPath));
  }
  // P4/D14: what each effort fold DRAWS, settled before any fold is emitted,
  // so the default-open choice, the age, the cut and the painted rows read one
  // list: every page of the effort in this listing (`effortOf`), newest first
  // by the age Activity gives it (its own row's, else `pageAgeMs`; a tie keeps
  // the listing's order), minus the pages a pin lifted (those are its ghosts).
  // No `claimed` test: Work threads are off in this mode and series and
  // families skip `effortOf`, and nothing emitted in Activity can claim a
  // fold's page (an attachment child Activity ranked is `lifted`, so its
  // parent's row does not take it).
  const pinnedKeys = new Set(pinned.map((p) => normalizeRel(p.relPath)));
  type EffortDraw = { drawn: WikiListing[]; ghosts: WikiListing[]; rowOf: Map<string, ActivityRow>; ageOf: Map<string, number> };
  const effortDraws = new Map<string, EffortDraw>();
  /** `pins`: a pinned page is a ghost here, its row being under `Pinned`. */
  const drawOf = (rows: readonly ActivityRow[], id: string, of: ReadonlyMap<string, RailEffort>, pins = true): EffortDraw => {
    const rowOf = new Map(rows.map((r) => [normalizeRel(r.page.relPath), r] as const));
    const ageOf = new Map<string, number>();
    const pages: WikiListing[] = [];
    for (const p of filtered) {
      const k = normalizeRel(p.relPath);
      if (of.get(k)?.id !== id) continue;
      pages.push(p);
      ageOf.set(k, rowOf.get(k)?.ageMs ?? input.pageAgeMs?.(p) ?? Infinity);
    }
    const sorted = pages
      .map((p, i) => ({ p, i, age: ageOf.get(normalizeRel(p.relPath))! }))
      .sort((a, b) => a.age - b.age || a.i - b.i)
      .map((x) => x.p);
    const isPinnedPage = (p: WikiListing) => pins && pinnedKeys.has(normalizeRel(p.relPath));
    return { drawn: sorted.filter((p) => !isPinnedPage(p)), ghosts: sorted.filter(isPinnedPage), rowOf, ageOf };
  };
  for (const [id, b] of activityEfforts) effortDraws.set(id, drawOf(b.rows, id, effortOf));
  // The same, for an earlier effort and for a living effort's earlier pages.
  const earlierRows = (of: ReadonlyMap<string, unknown>) => (activity ?? []).filter((r) => of.has(normalizeRel(r.page.relPath)));
  const drawsOf = (of: ReadonlyMap<string, RailEffort>) => {
    const rows = earlierRows(of);
    return new Map([...new Set([...of.values()].map((e) => e.id))].map((id) => [id, drawOf(rows, id, of)] as const));
  };
  const earlierDraws = drawsOf(earlierOf);
  const withinDraws = drawsOf(withinOf);
  /** The Earlier tab's efforts, each with a page here. */
  const earlierFolds = (input.earlier?.list ?? []).filter((e) => earlierDraws.has(e.id));
  // The fold's slot: its newest DRAWN Activity row (smallest age; a tie keeps
  // rank order), else its newest Activity row (every one of them pinned).
  const effortSlot = new Map<string, string>();
  for (const [id, b] of activityEfforts) {
    // A tab's fold Activity did not rank has no slot (and needs none).
    if (!b.rows.length) continue;
    const drawnRows = b.rows.filter((r) => !pinnedKeys.has(normalizeRel(r.page.relPath)));
    const newest = (drawnRows.length ? drawnRows : b.rows).reduce((best, r) => (r.ageMs < best.ageMs ? r : best));
    effortSlot.set(id, normalizeRel(newest.page.relPath));
  }
  for (let i = activityItems.length - 1; i >= 0; i--) {
    const item = activityItems[i]!;
    if ("effortId" in item && effortSlot.get(item.effortId) !== item.rel) activityItems.splice(i, 1);
  }
  // Effort folds lead Activity, in their slot order; series, families and
  // loose rows follow in rank order. Interleaved by slot, a series with one
  // fresh page split the efforts (Rune, 2026-10-30).
  if (effortMode) {
    const isEffort = (x: ActivityItem) => "effortId" in x;
    activityItems.splice(0, activityItems.length, ...activityItems.filter(isEffort), ...activityItems.filter((x) => !isEffort(x)));
  }
  /** The fold's age: its newest drawn page; a ghost-only fold falls back to
   *  its pinned pages' age, so the cell never reads Infinity. */
  const effortAge = (id: string): number => {
    const own = effortDraws.get(id)!;
    // An effort whose own pages are all gone is as old as its earlier ones.
    const past = own.drawn.length || own.ghosts.length ? undefined : withinDraws.get(id);
    const d = past ?? own;
    // The heading counts the pinned earlier pages too, so its age reads them.
    const pages = past ? [...past.drawn, ...past.ghosts] : own.drawn.length ? own.drawn : own.ghosts;
    const ages = pages.map((p) => d.ageOf.get(normalizeRel(p.relPath))!).filter(Number.isFinite);
    return ages.length ? Math.min(...ages) : Math.min(...activityEfforts.get(id)!.rows.map((r) => r.ageMs));
  };
  // The folds that start open (D14): the EFFORTS_OPEN_DEFAULT most recently
  // active among the efforts whose state moves (active, blocked, proposed; on
  // a themes map new and rising — `EFFORT_OPEN_STATES`) and that draw at least one row (a tie keeps rank order). A ghost-only fold
  // renders, but closed by default — its pages are under Pinned.
  const effortDefaultOpen = new Set(
    [...activityEfforts.entries()]
      .map(([id, b], i) => ({ id, i, effort: b.effort }))
      .filter((x) => effortMayStartOpen(x.effort) && effortDraws.get(x.id)!.drawn.length > 0)
      .map((x) => ({ ...x, age: effortAge(x.id) }))
      .sort((a, b) => a.age - b.age || a.i - b.i)
      .slice(0, EFFORTS_OPEN_DEFAULT)
      .map((x) => x.id),
  );
  // The fold the open page forces open: the fold that LISTS it as a drawn row
  // (inside «+N more» too — the fold then shows it); else the fold that lists
  // its parent's row, only while the page renders under that parent (not
  // `lifted` — the finding-72 rule above); else none. A pinned page is a
  // ghost, never a drawn row, so it forces nothing. The table in
  // `wiki-effort-rail.test.ts` enumerates the cases.
  let forcedEffortId: string | null = null;
  /** The drawn row the forced fold must show, wherever the cut falls. */
  let effortRevealKey: string | null = null;
  /** The same for an earlier effort, and for a living effort's sub-fold
   *  (which forces its effort open too). */
  let forcedEarlier: { id: string; reveal: string } | null = null;
  let forcedWithin: { id: string; reveal: string } | null = null;
  if (input.openRelPath && (activityEfforts.size || earlierFolds.length)) {
    const openKey = normalizeRel(input.openRelPath);
    const parent = parentOf.get(openKey);
    const holding = (draws: ReadonlyMap<string, EffortDraw>): { id: string; reveal: string } | null => {
      const by = (key: string) => [...draws].find(([, d]) => d.drawn.some((p) => normalizeRel(p.relPath) === key))?.[0];
      const own = by(openKey);
      if (own !== undefined) return { id: own, reveal: openKey };
      const parentKey = parent && !lifted.has(openKey) ? normalizeRel(parent.relPath) : undefined;
      const viaParent = parentKey === undefined ? undefined : by(parentKey);
      return viaParent === undefined ? null : { id: viaParent, reveal: parentKey! };
    };
    const own = holding(effortDraws);
    if (!own) forcedWithin = holding(withinDraws);
    if (!own && !forcedWithin) forcedEarlier = holding(earlierDraws);
    forcedEffortId = own?.id ?? forcedWithin?.id ?? null;
    effortRevealKey = own?.reveal ?? null;
  }
  let effortEmitted = false;
  /** The section an effort fold draws in: Activity, or the Efforts tab. */
  const effortSec: RailSection = tab ? "efforts" : "activity";
  // D5/D6: Overview is the calm rail — the newest 3 rows, flat, newest first.
  const calm = input.lens === "overview";
  /** An open fold's rows: the newest ones in lineage order (D4), then «+N more».
   *  `preview`: every row as a tree, in either lens. */
  const emitFoldRows = (draw: EffortDraw, effort: RailEffort, sec: RailSection, all: string, reveal: string | null, preview?: "new" | "gets"): void => {
    const { drawn, rowOf } = draw;
    const whole = !!preview;
    const allKey = normalizeFoldKey(all);
    // A Jira filter shows every row (its count promise); so does a pressed «+N more».
    const every = whole || !!input.expandAll || isFoldOpen(open, allKey);
    const cap = EFFORT_ROWS_SHOWN[calm ? "overview" : "all"];
    // D4: choose the rows (the newest `cap` plus the forced row), then order
    // the chosen set by lineage over itself only (All; Overview stays flat).
    const shown = every ? drawn : drawn.filter((p, i) => i < cap || normalizeRel(p.relPath) === reveal);
    const hidden = drawn.length - shown.length;
    const moreShows = hidden > 0 || (every && !whole && !input.expandAll && drawn.length > cap);
    const ordered = calm && !whole
      ? shown.map((row) => ({ row, spot: null }))
      : railLineageOrder(shown, (x) => normalizeRel(x.relPath), effort, moreShows);
    for (const { row: p, spot } of ordered) {
      const key = normalizeRel(p.relPath);
      const r = rowOf.get(key);
      emitRow(p, sec, {
        ...(r ? { activity: railActivityOf(r), newerChildren: r.newerChildren } : {}),
        inEffort: effort,
        ...(preview ? { preview } : {}),
        role: effort.roles.get(key),
        ...(spot ? { tree: { draw: treeDraw(spot), kids: spot.kids } } : { calm: true }),
      });
    }
    if (moreShows) {
      entries.push({
        kind: "more",
        section: sec,
        foldKey: allKey,
        toggleKey: allKey,
        hidden,
        effort,
        ...(every ? { expanded: true as const } : {}),
      });
    }
  };
  const emitGhosts = (ghosts: readonly WikiListing[], sec: RailSection): void => {
    for (const p of ghosts) entries.push({ kind: "ghost", section: sec, page: p, reason: "pinned" });
  };
  /** Emit one effort fold: its heading, then (open) its rows and «+N more», its
   *  earlier work, and its ghosts. The summary is in the heading's ⓘ popover
   *  (D3), not an entry. */
  const emitEffort = (b: { effort: RailEffort; rows: ActivityRow[] }, sub = false): void => {
    const draw = effortDraws.get(b.effort.id)!;
    const { drawn, ghosts } = draw;
    const within = withinDraws.get(b.effort.id);
    const foldKey = normalizeFoldKey(effortFoldKey(b.effort.id));
    const defaultsOpen = effortDefaultOpen.has(b.effort.id);
    const forcedHere = !!input.expandAll || forcedEffortId === b.effort.id;
    const stored = groupFoldState(open, foldKey);
    const expanded = forcedHere || (stored ? stored === "open" : defaultsOpen);
    effortEmitted = true;
    entries.push({
      kind: "effort",
      section: effortSec,
      effort: b.effort,
      foldKey,
      toggleKey: defaultsOpen ? closedFoldKey(foldKey) : foldKey,
      members: drawn,
      ...(ghosts.length ? { ghosts } : {}),
      ...(within && !drawn.length && !ghosts.length ? { earlierOnly: within.drawn.length + within.ghosts.length } : {}),
      ageMs: effortAge(b.effort.id),
      folded: !expanded,
      ...(forcedHere ? { forcedOpen: true } : {}),
      ...(calm ? { calm: true as const } : {}),
      ...(sub ? { sub: true as const } : {}),
    });
    if (!expanded) return;
    // A sub-effort's open body is indented with its heading: every entry it
    // draws from here on is marked.
    const bodyFrom = entries.length;
    emitFoldRows(draw, b.effort, effortSec, effortAllKey(b.effort.id), forcedEffortId === b.effort.id ? effortRevealKey : null);
    // D8/D10: a series this fold holds the most of, and at least
    // `SERIES_HOST_MIN_PCT` of, after the rows and «+N more», before the
    // ghosts. `effortSeries` is filled below, before the first fold is emitted.
    for (const g of effortSeries.get(b.effort.id) ?? []) emitSeries(g, effortSec, { inEffort: b.effort });
    if (within) emitEarlierIn(b.effort, within);
    emitGhosts(ghosts, effortSec);
    if (sub) for (const e of entries.slice(bodyFrom)) (e as { inSub?: true }).inSub = true;
  };
  /** «Earlier in this effort · N pages», and open, those pages as a fold draws
   *  its own: the tree in All, the newest flat in Overview (D21). */
  const emitEarlierIn = (effort: RailEffort, draw: EffortDraw): void => {
    const keys = earlierInFoldKeys(effort.id);
    const foldKey = normalizeFoldKey(keys.fold);
    const reveal = forcedWithin?.id === effort.id ? forcedWithin.reveal : null;
    const expanded = reveal !== null || groupFoldState(open, foldKey) === "open";
    entries.push({
      kind: "earlier-in",
      section: effortSec,
      effort,
      foldKey,
      toggleKey: foldKey,
      members: draw.drawn,
      ...(draw.ghosts.length ? { ghosts: draw.ghosts } : {}),
      folded: !expanded,
      ...(reveal !== null ? { forcedOpen: true } : {}),
    });
    if (!expanded) return;
    const bodyFrom = entries.length;
    // The sub-fold's roles and tree are the entry's, not the living effort's.
    const own = input.earlier!.within.get(normalizeRel([...draw.drawn, ...draw.ghosts][0]!.relPath))!;
    emitFoldRows(draw, own, effortSec, keys.all, reveal);
    emitGhosts(draw.ghosts, effortSec);
    for (const e of entries.slice(bodyFrom)) (e as { inEarlier?: true }).inEarlier = true;
  };
  /** An earlier effort in the Earlier tab: an effort's heading, closed until
   *  the reader opens it, dated by its last work. */
  const emitEarlierEffort = (effort: RailEffort, sub: boolean): void => {
    const draw = earlierDraws.get(effort.id)!;
    const keys = earlierFoldKeys(effort.id);
    const foldKey = normalizeFoldKey(keys.fold);
    const reveal = forcedEarlier?.id === effort.id ? forcedEarlier.reveal : null;
    const expanded = reveal !== null || groupFoldState(open, foldKey) === "open";
    entries.push({
      kind: "effort",
      section: "series",
      effort,
      foldKey,
      toggleKey: foldKey,
      members: draw.drawn,
      ...(draw.ghosts.length ? { ghosts: draw.ghosts } : {}),
      ageMs: Math.max(0, (input.now ?? 0) - (effort.earlier?.lastWorkMs ?? 0)),
      folded: !expanded,
      ...(reveal !== null ? { forcedOpen: true } : {}),
      ...(calm ? { calm: true as const } : {}),
      ...(sub ? { sub: true as const } : {}),
    });
    if (!expanded) return;
    const bodyFrom = entries.length;
    emitFoldRows(draw, effort, "series", keys.all, reveal);
    emitGhosts(draw.ghosts, "series");
    if (sub) for (const e of entries.slice(bodyFrom)) (e as { inSub?: true }).inSub = true;
  };
  /** The ranked members a CLOSED series row in Activity shows under it — never
   *  one a pin lifted to `Pinned`, which is on screen there already. */
  const peekOf = (foldKey: string): WikiListing[] => {
    const entry = activitySeries.get(foldKey);
    if (!entry) return [];
    // D12: with the work term on (an open worked gate), the members a session
    // WORKED on lead the peek — every unlifted member of the filtered listing
    // whose term clears `WORK_PEEK_MIN`, by that term, up to `WORK_PEEK_MAX`.
    // A member Activity never ranked can be one of them. With none, today's
    // peek: the ranked members, in rank order.
    const workTerm = input.workTerm;
    if (workTerm) {
      const byWork = unlifted(entry.group)
        .filter((m) => !m.culled)
        .map((m) => ({ m, t: workTerm(m) }))
        .filter((x) => x.t >= WORK_PEEK_MIN)
        .sort((a, b) => b.t - a.t || normalizeRel(a.m.relPath).localeCompare(normalizeRel(b.m.relPath)))
        .slice(0, WORK_PEEK_MAX)
        .map((x) => x.m);
      if (byWork.length) return byWork;
    }
    return entry.ranked.filter((m) => !sectionLifted.has(normalizeRel(m.relPath))).slice(0, SERIES_PEEK_MAX);
  };

  // ── The groups' open state, decided AFTER the lift ────────────────────
  // ⚠️ Computed HERE, above every emit, because the series rows emit in Activity
  // AND in their own block, and both need the same open-state rule the family
  // and month rows use. It depends only on `sectionLifted` (filled by Activity
  // and Pinned above) and on `groupMembers`, never on the remainder.
  /** The members of one group that the recall sections did not take. */
  const unlifted = (g: RailGroup): WikiListing[] =>
    (groupMembers.get(normalizeFoldKey(g.key)) ?? []).filter(
      (m) => !sectionLifted.has(normalizeRel(m.relPath)),
    );
  /** The FAMILY and MONTH groups this render really DRAWS — the ones with a
   *  member left. The default-open rule below is a function of this set rather
   *  than of the grouping, because a group nothing draws cannot carry a default.
   *
   *  Series are deliberately out: only a month can default open, and a series
   *  draws on a different test anyway (it renders on a ghost row alone). */
  const renderedGroups = (input.groups ?? []).filter((g) => unlifted(g).length > 0);
  const defaultOpenKey = defaultOpenGroupKey(renderedGroups);
  /**
   * The group forced open by the reader being ON a page inside it — and only
   * while that page (or, for an attachment child, its successor) is still one of
   * the members this group is going to DRAW. With the page lifted into Activity
   * or Pinned it is already on screen one section up, so forcing the group open
   * hid the reader's own stored state behind a disabled fold control for nothing.
   *
   * ⚠️ NEITHER of them may be lifted, and the open page's OWN lift is the half
   * that is easy to miss: when the open page is an attachment CHILD, the holder
   * is its successor, which is an ordinary unlifted member — so pinning the
   * child the reader is looking at put it in Pinned AND forced its successor's
   * family open behind a dead control.
   *
   * A series in Activity is not forced open for a member its closed row PEEKS
   * either: that member is on screen with the series closed.
   */
  let forcedGroupKey: string | null = null;
  if (grouped && input.openRelPath) {
    const openKey = normalizeRel(input.openRelPath);
    const openParent = parentOf.get(openKey);
    const holderKey = groupOf.has(openKey)
      ? openKey
      : openParent && groupOf.has(normalizeRel(openParent.relPath))
        ? normalizeRel(openParent.relPath)
        : null;
    if (holderKey && !sectionLifted.has(openKey) && !sectionLifted.has(holderKey)) {
      const foldKey = normalizeFoldKey(groupOf.get(holderKey)!.key);
      const peeked = peekOf(foldKey).some((m) => normalizeRel(m.relPath) === holderKey);
      if (!peeked) forcedGroupKey = foldKey;
    }
  }
  /** A GROUP's open state: forced, else whichever spelling the reader wrote
   *  last, else this render's default (the newest month that draws). A series
   *  reads exactly the same rule — it just never carries the default. */
  const isGroupExpanded = (key: string): boolean => {
    if (input.expandAll || forcedGroupKey === key) return true;
    const stored = groupFoldState(open, key);
    if (stored) return stored === "open";
    return key === defaultOpenKey;
  };

  // ── A series inside its effort (plan `muninn-wiki-rail-earlier-work`, D8/D10)
  // An effort fold claims its pages before series do, so a series it overlaps
  // drew only the rest, «N of M shown» (F2). Counted here, over the pages each
  // fold drawn this render holds (`effortOf`, ghosts included), with the
  // membership rule `g.total` counts by (a page, or a retired child): the host
  // is the fold holding the most (a tie goes to the fold drawn first), and the
  // series moves to its foot only when that ONE fold holds at least
  // `SERIES_HOST_MIN_PCT` of `g.total` (D10: not the sum over folds, which
  // filed a series under a sibling sub-effort holding a fifth of it). A series
  // Activity ranked stays there (D9), and one with nothing to draw stays out.
  /** effort id → the series drawn at that fold's foot, in the handed-in order. */
  const effortSeries = new Map<string, RailGroup[]>();
  /** series fold key → the effort id whose fold draws it. */
  const seriesHost = new Map<string, string>();
  /** series fold key → the folds holding its pages, most first (the census). */
  const seriesElsewhere = new Map<string, { name: string; n: number }[]>();
  if ((effortMode || earlierOf.size) && seriesList.length) {
    const drawOrder = tab ? [...activityEfforts.keys()] : activityItems.flatMap((x) => ("effortId" in x ? [x.effortId] : []));
    const countBySeries = (pages: Iterable<[string, RailEffort]>) => {
      const held = new Map<string, Map<string, number>>();
      for (const [key, e] of pages) {
        const p = byRel.get(key)!;
        const sk = seriesKeyOf(p);
        if (!sk || (p.parent && p.pairedBy !== "superseded")) continue;
        const fk = normalizeFoldKey(seriesFoldKey(sk));
        const counts = held.get(fk) ?? new Map<string, number>();
        counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
        held.set(fk, counts);
      }
      return held;
    };
    const held = countBySeries([...effortOf].filter(([, e]) => effortDraws.has(e.id)));
    // The pages entries hold: named in the census line, and never a host (D21:
    // the 40% rule counts a living effort's own pages only).
    const heldEarlier = countBySeries([...earlierOf, ...withinOf]);
    const nameOf = new Map([...earlierOf.values(), ...withinOf.values()].map((e) => [e.id, e.name]));
    for (const [id, b] of activityEfforts) nameOf.set(id, b.effort.name);
    for (const g of seriesList) {
      const fk = normalizeFoldKey(g.key);
      const counts = held.get(fk);
      const also = heldEarlier.get(fk);
      if (also) {
        const all = new Map(counts ?? []);
        for (const [id, n] of also) all.set(id, (all.get(id) ?? 0) + n);
        seriesElsewhere.set(fk, [...all].map(([id, n]) => ({ name: nameOf.get(id)!, n })).sort((a, b) => b.n - a.n));
      }
      if (!counts) continue;
      // `sort` is stable, so folds holding as many keep the order they draw in.
      const folds = drawOrder
        .filter((id) => counts.has(id))
        .map((id) => ({ id, n: counts.get(id)! }))
        .sort((a, b) => b.n - a.n);
      if (!also) seriesElsewhere.set(fk, folds.map((f) => ({ name: activityEfforts.get(f.id)!.effort.name, n: f.n })));
      const host = folds[0];
      if (!host || activitySeries.has(fk)) continue;
      if (host.n * 100 < (g.total ?? 0) * SERIES_HOST_MIN_PCT) continue;
      const draws = unlifted(g).length > 0 || (groupMembers.get(fk) ?? []).some((m) => sectionLifted.has(normalizeRel(m.relPath)));
      if (!draws) continue;
      seriesHost.set(fk, host.id);
      effortSeries.set(host.id, [...(effortSeries.get(host.id) ?? []), g]);
    }
    // The open page in a moved series forces its host fold open, as the shelf
    // was forced for it (`forcedGroupKey` opens the series itself).
    const forcedHost = forcedGroupKey !== null ? seriesHost.get(forcedGroupKey) : undefined;
    if (forcedHost && forcedEffortId === null) forcedEffortId = forcedHost;
  }

  /**
   * Emit one SERIES: its row, then its body. Returns false when nothing of it is
   * on screen. Shared by the series Activity ranked (drawn at its Activity slot)
   * and the rest (drawn in their own block below).
   *
   * An OPEN series draws every member, newest first, then its ghosts. A CLOSED
   * series in Activity draws its peek (`peekOf`: the members a session worked
   * on, by work term, else the ones Activity ranked, up to `SERIES_PEEK_MAX`
   * in rank order) and a `+N more` row for the rest — the
   * newest work is on screen without opening anything, and the row above says
   * which piece of work it belongs to.
   */
  const emitSeries = (
    g: RailGroup,
    section: RailSection,
    opts: {
      shelf?: { paint: "heading" | "compact"; dateMs: number };
      /** The effort fold this series is drawn at the foot of (D8). */
      inEffort?: RailEffort;
    } = {},
  ): boolean => {
    const { shelf, inEffort } = opts;
    const foldKey = normalizeFoldKey(g.key);
    const present = groupMembers.get(foldKey) ?? [];
    // In ACTIVITY a culled member is no row, no `+N more` count and no roll-up
    // member: Activity is recent LIVE work, and the series only sits there
    // because a live member ranked. The Series block keeps it (the census is a
    // census of the work), and so does the `N of M shown` line below.
    // A series at an effort fold's foot is the Series block's series moved
    // (D8), so it keeps its culled members as the shelf did.
    const shownHere = (m: WikiListing) => section !== "activity" || !!inEffort || !m.culled;
    const allMembers = unlifted(g);
    const members = allMembers.filter(shownHere);
    // The members the reader PINNED: on screen under `Pinned`, and named here as
    // ghost rows so the fold does not silently lose them.
    const allGhosts = present.filter((m) => sectionLifted.has(normalizeRel(m.relPath)));
    const ghosts = allGhosts.filter(shownHere);
    const ghostReasons = ghosts.map((p): "pinned" | "thread" => (threadLifted.has(normalizeRel(p.relPath)) ? "thread" : "pinned"));
    // ⚠️ EVERY rule-4 child in the filtered set counts — unlike a FAMILY's
    // census below, where the lift really does take a page out of the slate for
    // that render. A series' census says which of its members this render holds,
    // not which ones are painted (a CLOSED fold paints none of them and still
    // says `4 of 4`), and the three placements a retired child can take are all
    // inside it: under its successor in the body, under that successor where
    // Activity or a pin lifted the successor one section up, and as its own row
    // where the reader pinned the child. Dropping the lifted-PARENT case made a
    // series with one pinned member holding one retired child read
    // `1 of 2 shown` with nothing hidden, and cost the roll-up its
    // `1 superseded`.
    const superseded = g.supersededChildren.filter(shownHere);
    // A series with neither a member nor a ghost present is not on screen at
    // all — a facet took every page of it — and a header standing for nothing
    // is furniture.
    if (!members.length && !ghosts.length) return false;
    const shown = allMembers.length + allGhosts.length + g.supersededChildren.length;
    const expanded = isGroupExpanded(foldKey);
    entries.push({
      kind: "group",
      section,
      group: g,
      foldKey,
      // A series never defaults open, so it never offers the `closed:` spelling:
      // its own key is what a click writes, and its absence means closed forever.
      toggleKey: foldKey,
      members,
      superseded,
      ...(ghosts.length ? { ghosts } : {}),
      ...(ghosts.length && threadLifted.size ? { ghostReasons } : {}),
      // Only when the facets are really hiding part of the series: `3 of 3` is a
      // number that reports nothing and reads as a warning. `total` is optional
      // on `RailGroup` because a family and a month carry none; `?? shown` is
      // that absence read as "nothing is hidden", not a guard — a series always
      // sets it.
      // On the shelf, and at a fold's foot, the line names the folds that hold
      // the rest (D8); a series in Activity keeps «N of M shown» (D9).
      ...(shown < (g.total ?? shown)
        ? { census: { shown, total: g.total!, ...((shelf || inEffort) && seriesElsewhere.get(foldKey)?.length ? { elsewhere: seriesElsewhere.get(foldKey)! } : {}) } }
        : {}),
      folded: !expanded,
      ...(input.expandAll || forcedGroupKey === foldKey ? { forcedOpen: true } : {}),
      ...(shelf ? { shelf } : {}),
      ...(inEffort ? { inEffort } : {}),
    });
    const memberRow = (m: WikiListing): void => {
      const act = activityOf.get(normalizeRel(m.relPath));
      emitRow(m, section, {
        inGroup: g,
        // In Overview the fold's own rows are calm (D6), and so are these.
        ...(inEffort ? { nested: true, ...(input.lens === "overview" ? { calm: true } : {}) } : {}),
        ...(act ? { activity: railActivityOf(act), newerChildren: act.newerChildren } : {}),
      });
    };
    if (expanded) {
      for (const m of members) memberRow(m);
      // Ghosts last: they are a footnote about pages that are already on screen,
      // not content, and interleaving them into the date order would cost the
      // member rows their own.
      ghosts.forEach((p, i) => entries.push({ kind: "ghost", section, page: p, reason: ghostReasons[i]!, ...(inEffort ? { nested: true as const } : {}) }));
      return true;
    }
    const peek = peekOf(foldKey);
    if (!peek.length) return true;
    for (const m of peek) memberRow(m);
    const hidden = members.length - peek.length;
    if (hidden > 0) entries.push({ kind: "more", section, foldKey, toggleKey: foldKey, hidden });
    return true;
  };

  // ── «Earlier work» (plan `muninn-wiki-rail-earlier-work`, D2–D5) ──────
  // The block is ONE shelf: a row saying how many series it holds, closed by
  // default in Overview and open in All. Open, the open ends come first as
  // headings, then the finished and parked series one line each, under month
  // labels in a date sort. Each part keeps the handed-in order. A series is in
  // the shelf when it draws (a member or a ghost present); a closed shelf
  // claims no page, and the remainder skips series members either way.
  const shelfSeries = seriesList.filter((g) => {
    const foldKey = normalizeFoldKey(g.key);
    if (activitySeries.has(foldKey) || seriesHost.has(foldKey)) return false;
    return unlifted(g).length > 0 || (groupMembers.get(foldKey) ?? []).some((m) => sectionLifted.has(normalizeRel(m.relPath)));
  });
  /** Emit the shelf: its header (none in a tab, whose head names it) and
   *  its row, then, open, its series. */
  const emitShelf = (withHeader: boolean): void => {
    const personal = !!input.movesPersonal;
    const dateOf = (g: RailGroup): number => input.seriesDates?.get(normalizeFoldKey(g.key)) ?? g.state?.newestMs ?? 0;
    const ends = shelfSeries.filter((g) => !!g.state && isSeriesOpenEnd(g.state, personal));
    const finished = shelfSeries.filter((g) => !ends.includes(g));
    const foldKey = SECTION_EARLIER_FOLD_KEY;
    const defaultsOpen = input.lens !== "overview";
    // Forced open by a Jira filter, or by the open page being in a series the
    // shelf holds (that series is forced open too, `forcedGroupKey`).
    const forcedHere = !!input.expandAll || (forcedGroupKey !== null && shelfSeries.some((g) => normalizeFoldKey(g.key) === forcedGroupKey));
    const stored = groupFoldState(open, foldKey);
    const expanded = forcedHere || (stored ? stored === "open" : defaultsOpen);
    if (withHeader) entries.push({ kind: "header", section: "series", label: "Earlier work" });
    entries.push({
      kind: "shelf",
      section: "series",
      foldKey,
      toggleKey: defaultsOpen ? closedFoldKey(foldKey) : foldKey,
      folded: !expanded,
      ...(forcedHere ? { forcedOpen: true } : {}),
      series: shelfSeries.length,
      openEnds: ends.length,
      dateMs: Math.max(0, ...shelfSeries.map(dateOf)),
    });
    if (expanded) {
      if (ends.length) {
        entries.push({ kind: "shelf-label", section: "series", level: "sub", label: "Open ends", count: ends.length });
        for (const g of ends) emitSeries(g, "series", { shelf: { paint: "heading", dateMs: dateOf(g) } });
      }
      if (finished.length) {
        entries.push({ kind: "shelf-label", section: "series", level: "sub", label: "Finished", count: finished.length });
        let month = "";
        for (const g of finished) {
          const ms = dateOf(g);
          if (input.seriesDates) {
            // An undated series sorts last and gets its own label, never the
            // month of the series above it.
            const m = ms > 0 ? localDay(new Date(ms)).slice(0, 7) : "none";
            if (m !== month) entries.push({ kind: "shelf-label", section: "series", level: "month", label: m });
            month = m;
          }
          emitSeries(g, "series", { shelf: { paint: "compact", dateMs: ms } });
        }
      }
    }
  };

  /** Rows of Latest, from `rest` in its order: the first `latestLimit` with
   *  their day labels, then «Show more». Latest's, and the pages in no effort. */
  function emitDated(rest: readonly WikiListing[], dateOf: ((p: WikiListing) => number) | undefined, chip: boolean): void {
    if (input.openRelPath) {
      const openParent = parentOf.get(normalizeRel(input.openRelPath));
      if (openParent) forced.add(normalizeRel(openParent.relPath));
    }
    const limit = Math.max(1, input.latestLimit ?? LATEST_ROWS_STEP);
    const drawn = rest.slice(0, limit);
    // The open page beyond the cut is drawn too, at the cut: a reader is
    // never on a page the tab says it holds and does not show.
    if (input.openRelPath) {
      const openKey = normalizeRel(input.openRelPath);
      const holderKey = parentOf.has(openKey) ? normalizeRel(parentOf.get(openKey)!.relPath) : openKey;
      const at = rest.findIndex((p) => normalizeRel(p.relPath) === holderKey);
      if (at >= limit) drawn.push(rest[at]!);
    }
    let label = "";
    for (const p of drawn) {
      if (dateOf) {
        const l = latestDayLabel(dateOf(p), input.now ?? Date.now());
        if (l !== label) entries.push({ kind: "day", section: "latest", label: l });
        label = l;
      }
      emitRow(p, "latest", chip ? { chip: true } : {});
    }
    const hidden = rest.length - drawn.length;
    if (hidden > 0) entries.push({ kind: "latest-more", section: "latest", hidden, step: Math.min(LATEST_ROWS_STEP, hidden) });
  }

  // ── The tabs (plan `muninn-wiki-rail-tabs`, PR 1) ─────────────────────
  // Effort mode draws one of three lists. Each holds a page once; `shown` is
  // the distinct pages of the drawn tab's list, drawn or behind a closed
  // heading, a closed attachment group or «Show more».
  function emitTab(t: RailTab): RailModel {
    // The map's kind, not the folds drawn: a facet that hides every theme
    // still leaves a themes map's first tab «Themes».
    const themes = [...(input.efforts?.values() ?? [])].some((e) => e.kind === "themes");
    /** A page and its attachment children drawn under it. */
    const add = (set: Set<string>, p: WikiListing): void => {
      const k = normalizeRel(p.relPath);
      set.add(k);
      for (const c of childrenOf.get(k) ?? []) if (!lifted.has(normalizeRel(c.relPath))) set.add(normalizeRel(c.relPath));
    };
    // «Not in an effort yet»: pages written after the run that no effort, pin
    // or series at a fold's foot holds; an attachment child stays under its parent.
    const hostedSeries = new Set(seriesHost.keys());
    const unplaced = (input.unplaced ?? []).filter((p) => {
      const k = normalizeRel(p.relPath);
      if (!byRel.has(k) || effortHeld.has(k) || pinnedKeys.has(k) || parentOf.has(k)) return false;
      const g = groupOf.get(k);
      return !(g?.kind === "series" && hostedSeries.has(normalizeFoldKey(g.key)));
    });
    const effortsSet = new Set<string>();
    for (const p of pinned) add(effortsSet, p);
    for (const d of [...effortDraws.values(), ...withinDraws.values()]) for (const p of [...d.drawn, ...d.ghosts]) add(effortsSet, p);
    for (const gs of effortSeries.values()) for (const g of gs) for (const m of groupMembers.get(normalizeFoldKey(g.key)) ?? []) add(effortsSet, m);
    for (const p of unplaced) add(effortsSet, p);
    const chip: EarlierChip = t === "earlier" ? (chips?.on ?? "all") : "all";
    // A page in no effort keeps its pinned attachments here: no `Pinned` draws them.
    if (chip === "none" || chip === "preview") for (const k of [...lifted]) if (!effortHeld.has(k)) lifted.delete(k);
    const addFolds = (set: Set<string>, efforts: readonly RailEffort[]): void => {
      for (const e of efforts) for (const p of [...earlierDraws.get(e.id)!.drawn, ...earlierDraws.get(e.id)!.ghosts]) add(set, p);
    };
    const earlierSet = new Set<string>();
    addFolds(earlierSet, earlierFolds);
    for (const g of shelfSeries) for (const m of groupMembers.get(normalizeFoldKey(g.key)) ?? []) add(earlierSet, m);
    const latestSet = new Set(byRel.keys());
    const sets: Record<RailTab, Set<string>> = { efforts: effortsSet, latest: latestSet, earlier: earlierSet };
    /** The efforts the chip keeps, and the pages this tab lists under it. */
    const chipFolds = chip === "all" ? earlierFolds : chip === "none" || chip === "preview" ? [] : chips!.list.filter((e) => earlierDraws.has(e.id));
    const noEffort = chips?.noEffort ?? [];
    /** The preview's efforts with a page here; a pin makes no ghost of one, as
     *  under «Not in an effort», where these pages are too. */
    const previewed =
      t === "earlier" && chips && input.preview
        ? input.preview.efforts.flatMap((e) => {
            const draw = drawOf(earlierRows(e.effort.roles), e.effort.id, new Map([...e.effort.roles.keys()].map((k) => [k, e.effort])), false);
            return draw.drawn.length ? [{ ...e, draw }] : [];
          })
        : null;
    let listed = sets[t];
    if (chip !== "all") {
      listed = new Set();
      addFolds(listed, chipFolds);
      if (chip === "none") for (const p of noEffort) add(listed, p);
      if (chip === "preview") for (const e of previewed ?? []) for (const p of e.draw.drawn) add(listed, p);
    }
    const sec: RailSection = t === "efforts" ? "efforts" : t === "latest" ? "latest" : "series";
    const n = t === "efforts" ? activityEfforts.size : t === "latest" ? latestSet.size : shelfSeries.length;
    const noun =
      t === "efforts" ? (themes ? (n === 1 ? "theme" : "themes") : n === 1 ? "effort" : "efforts") : t === "latest" ? (n === 1 ? "page" : "pages") : "series";
    const past = earlierFolds.length;
    const label =
      chip === "none"
        ? `${noEffort.length} ${noEffort.length === 1 ? "page" : "pages"} in no effort`
        : chip === "preview"
        ? `${previewed?.length ?? 0} in the preview`
        : chip !== "all"
        ? `${chipFolds.length} ${chip === "finished" ? "finished" : chipFolds.length === 1 ? "open end" : "open ends"}`
        : t === "earlier" && (past || chips)
        ? [`${past} earlier ${past === 1 ? "effort" : "efforts"}`, ...(n ? [`${n} ${noun}`] : [])].join(" · ")
        : `${n} ${noun}`;
    entries.push({ kind: "tab-head", section: sec, tab: t, label });
    if (t === "earlier" && chips) {
      if (input.previewError || input.preview) entries.push({ kind: "preview-line", section: sec, totals: input.preview?.totals ?? null });
      const open = earlierFolds.filter((e) => chips.openEnds.has(e.id)).length;
      entries.push({ kind: "earlier-chips", section: sec, on: chip, counts: { all: past, open, finished: past - open, none: noEffort.length, ...(previewed ? { preview: previewed.length } : {}) } });
    }
    // D15: the tab never switches by itself. The open page outside this tab
    // gets one line naming it and the tab that holds it (the most specific:
    // Efforts, then Earlier, then Latest), or the page alone.
    if (input.openRelPath) {
      const openKey = normalizeRel(input.openRelPath);
      const page = byRel.get(openKey) ?? input.openPage;
      if (page && !listed.has(openKey)) {
        // Under a chip the tab can hold the page itself: the line clears the chip.
        const hidden = chip !== "all" && earlierSet.has(openKey);
        const holder = hidden ? t : ((["efforts", "earlier", "latest"] as const).find((x) => x !== t && sets[x].has(openKey)) ?? null);
        entries.push({ kind: "elsewhere", section: sec, page, tab: holder });
      }
    }
    if (t === "efforts") {
      if (pinned.length) {
        entries.push({ kind: "header", section: "pinned", label: "Pinned" });
        for (const p of pinned) emitRow(p, "pinned");
      }
      const drawnIds = new Set(activityEfforts.keys());
      for (const b of activityEfforts.values()) emitEffort(b, !!b.effort.parent && drawnIds.has(b.effort.parent));
      if (unplaced.length) {
        entries.push({ kind: "header", section: "unplaced", label: "Not in an effort yet", count: unplaced.length });
        for (const p of unplaced) if (!claimed.has(normalizeRel(p.relPath))) emitRow(p, "unplaced");
      }
    } else if (t === "earlier") {
      if (input.earlierError) entries.push({ kind: "earlier-error", section: "series" });
      const drawnIds = new Set(chipFolds.map((e) => e.id));
      for (const e of chipFolds) emitEarlierEffort(e, !!e.parent && drawnIds.has(e.parent));
      if (shelfSeries.length) emitShelf(false);
      if (chip === "none") emitDated(noEffort, chips!.noEffortDateMs, false);
      if (chip === "preview") for (const e of previewed ?? []) emitPreviewed(e, sec);
    } else {
      // Latest: every page the facets let through, in the sort's order, an
      // attachment child under its parent. Pins and efforts lift nothing here.
      lifted.clear();
      const top = filtered.filter((p) => !parentOf.has(normalizeRel(p.relPath)));
      const split = !!metaTail && top.some((p) => !isMetaPage(p));
      const rest = split ? top.filter((p) => !isMetaPage(p)) : top;
      const meta = split ? top.filter((p) => isMetaPage(p)) : [];
      emitDated(rest, input.latestDateMs, true);
      if (meta.length) {
        const metaFolded = !isOpen(SECTION_META_FOLD_KEY);
        entries.push({
          kind: "header",
          section: "meta",
          label: "Bookkeeping",
          foldKey: SECTION_META_FOLD_KEY,
          folded: metaFolded,
          ...(forced.has(SECTION_META_FOLD_KEY) ? { forcedOpen: true } : {}),
          count: meta.length,
        });
        if (!metaFolded) for (const p of meta) emitRow(p, "meta", { chip: true });
      }
    }
    return { entries, shown: listed.size, tabs: { tab: t, efforts: activityEfforts.size, earlier: earlierFolds.length + shelfSeries.length, themes } };
  }

  /** One effort of the preview: its heading, and open, every page it would get
   *  as a tree. The open page keeps its own heading open. */
  function emitPreviewed({ effort, isNew, draw }: { effort: RailEffort; isNew: boolean; draw: EffortDraw }, section: RailSection): void {
    const openKey = input.openRelPath ? normalizeRel(input.openRelPath) : "";
    const forcedHere = draw.drawn.some((p) => {
      const k = normalizeRel(p.relPath);
      return k === openKey || (childrenOf.get(k) ?? []).some((c) => normalizeRel(c.relPath) === openKey);
    });
    const folded = !forcedHere && input.preview!.folded.has(effort.id);
    entries.push({ kind: "preview-effort", section, effort, isNew, pages: draw.drawn.length, folded, ...(forcedHere ? { forcedOpen: true } : {}) });
    if (!folded) emitFoldRows(draw, effort, section, "", null, isNew ? "new" : "gets");
  }

  if (tab) return emitTab(tab);

  // ── Pick up (plan `muninn-wiki-pick-up`) ─────────────────────────────
  // Above Work threads. Pointers, not rows: nothing is claimed, so the card
  // below still draws each page and the rail keeps one row per page.
  const pickUp = grouped ? (input.pickUp ?? []) : [];
  if (pickUp.length) {
    const stored = groupFoldState(open, SECTION_PICKUP_FOLD_KEY);
    const folded = stored ? stored === "closed" : false;
    entries.push({
      kind: "header",
      section: "pickup",
      label: "Pick up",
      foldKey: SECTION_PICKUP_FOLD_KEY,
      toggleKey: closedFoldKey(SECTION_PICKUP_FOLD_KEY),
      folded,
      count: pickUp.length,
    });
    if (!folded) entries.push({ kind: "pickup", section: "pickup", rows: [...pickUp] });
  }

  if (grouped && cards.length) {
    entries.push({
      kind: "header",
      section: "threads",
      label: "Work threads",
      ...(input.workControl ? { control: input.workControl } : {}),
    });
    const created = (c: RailThreadCard) => new Set(c.created.map(normalizeRel));
    /** Pages the open cards drawn so far hold. */
    const heldAbove = new Set<string>();
    /** One thread card: a top-level card, or a child inside an open group. */
    const emitCard = (c: RailThreadCard): void => {
      const header = { kind: "thread" as const, section: "threads" as const, card: c, foldKey: c.foldKey, toggleKey: c.toggleKey, folded: !c.open, pages: 0 };
      entries.push(header);
      if (!c.open) {
        header.pages = new Set(c.focus.map((p) => normalizeRel(p.relPath)).filter((k) => byRel.has(k) && !heldAbove.has(k))).size;
        return;
      }
      for (const [k, owner] of threadLifted) if (owner === c) heldAbove.add(k);
      const fresh = created(c);
      const drawn = new Set<string>();
      const row = (p: WikiListing) => {
        const k = normalizeRel(p.relPath);
        if (drawn.has(k) || threadLifted.get(k) !== c || claimed.has(k)) return;
        drawn.add(k);
        emitRow(p, "threads", { thread: c.name, created: fresh.has(k), session: !!c.session });
        header.pages++;
      };
      // `▸ split into N sessions` (D19): the same rows, under each session
      // that owns them (the newest session holding a page), each with its
      // `also in:` links; a row no session holds closes the list.
      if (c.sessionSplit?.open) {
        for (const s of c.sessionSplit.sessions) {
          entries.push({ kind: "thread-session", section: "threads", foldKey: c.foldKey, session: s });
          for (const p of s.rows) row(p);
          if (s.alsoIn.length) entries.push({ kind: "also-in", section: "threads", foldKey: c.foldKey, pages: s.alsoIn });
        }
      }
      for (const p of c.focus) row(p);
      if (c.alsoIn?.length) entries.push({ kind: "also-in", section: "threads", foldKey: c.foldKey, pages: c.alsoIn });
      if (c.sessionSplit) entries.push({ kind: "thread-sessions", section: "threads", card: c });
      if (c.touched.length) entries.push({ kind: "touched", section: "threads", foldKey: c.foldKey, pages: c.touched });
    };
    for (const top of cards) {
      if (!isRailGroupCard(top)) {
        emitCard(top);
        continue;
      }
      entries.push({ kind: "thread-group", section: "threads", card: top, foldKey: top.foldKey, toggleKey: top.toggleKey, folded: !top.open });
      // A closed group draws no child and lifts nothing.
      if (!top.open) continue;
      for (const ch of top.children) emitCard(ch);
      entries.push({
        kind: "thread-group-end",
        section: "threads",
        foldKey: top.foldKey,
        name: top.name,
        hidden: top.hidden,
        // A page drawn as a focus row (in this group or another) is left out.
        context: top.context.filter((p) => !threadLifted.has(normalizeRel(p.relPath))),
      });
    }
  }
  if (grouped) {
    if (activityItems.length) {
      entries.push({ kind: "header", section: "activity", label: "Activity" });
      for (const item of activityItems) {
        if ("seriesKey" in item) {
          emitSeries(activitySeries.get(item.seriesKey)!.group, "activity");
          continue;
        }
        if ("effortId" in item) {
          emitEffort(activityEfforts.get(item.effortId)!);
          continue;
        }
        const row = item.row;
        // ⚠️ Re-tested against `claimed` HERE, not only at collection time: a
        // PARENT emitted earlier in this same section takes its open group's
        // children with it. Every child Activity ranked is `lifted`, so this is a
        // belt-and-braces re-test of the one-row invariant rather than the
        // mechanism — the mechanism is the lift.
        if (claimed.has(normalizeRel(row.page.relPath))) continue;
        emitRow(row.page, "activity", { activity: railActivityOf(row), newerChildren: row.newerChildren });
      }
    }
    if (pinned.length) {
      entries.push({ kind: "header", section: "pinned", label: "Pinned" });
      for (const p of pinned) {
        // A pinned CHILD is lifted here exactly as Activity lifts one — the ★ is
        // the reader's own choice, and a row they asked to keep at hand must not
        // sit inside a closed group. No `claimed` re-test: `resolve` above both
        // skipped what an earlier section took AND claimed what it returned, so
        // testing it here would skip every pinned row (measured — it did).
        emitRow(p, "pinned");
      }
    }
  }

  // ── Series ────────────────────────────────────────────────────────────
  // Their own block, above the remainder: a series is the piece of work the
  // reader came back to, and interleaving it with the listing by date would put
  // it wherever its newest page happens to sort on whichever sort is selected.
  // A series Activity ranked is already drawn at its Activity slot, so this
  // block holds the series nothing recent touched — older context.
  // Within the block the groups keep the order they were HANDED IN — which the
  // caller sets with `orderSeriesGroups`, not `groupSeries` (whose own output is
  // first appearance in the caller's sorted list). The rail owns no ordering
  // rule of its own; see that function for what each sort mode means here.
  let seriesEmitted = activitySeries.size > 0;
  if (shelfSeries.length) {
    seriesEmitted = true;
    emitShelf(true);
  }

  const remainder = filtered.filter((p) => {
    const key = normalizeRel(p.relPath);
    // A series member is accounted for by the block above whether that fold is
    // open or closed, so it never falls through to the listing — the rule the
    // family loop gets for free by emitting its groups from inside this list.
    // Same for an effort fold's pages, which a CLOSED fold holds without
    // drawing (P4).
    return !claimed.has(key) && !parentOf.has(key) && !inSeries(p) && !effortHeld.has(key);
  });
  // The Bookkeeping split is a recency-list affordance and nothing else: under
  // a query the rows are exactly as today (a result list grows no furniture),
  // and a header explains a TAIL — it needs rows ABOVE it, lifted (Activity /
  // Pinned), in a series block, or in the remainder. With nothing above, the
  // meta pages are the whole list and render plain. `remainder.some(non-meta)`
  // alone was wrong here: with every non-meta row lifted, the meta-only
  // remainder fell through to the `Other pages` header instead — labelled, and
  // wrongly. `seriesEmitted` joins `claimed` because a CLOSED series draws a row
  // and claims no page, so the count alone would report an empty rail above.
  const above = claimed.size > 0 || seriesEmitted || effortEmitted || cards.length > 0;
  const split = !!metaTail && grouped && (above || remainder.some((p) => !isMetaPage(p)));
  const rest = split ? remainder.filter((p) => !isMetaPage(p)) : remainder;
  const meta = split ? remainder.filter((p) => isMetaPage(p)) : [];
  if (above && rest.length) {
    entries.push({ kind: "header", section: "all", label: jump ? "Other matches" : "Other pages" });
  }


  // No `claimed` re-test: `remainder` is computed from `claimed` a few lines up
  // and nothing between them emits, and a page in it has no parent here, so no
  // earlier group could have taken it.
  //
  // A FAMILY or MONTH takes the position of its first remaining member, so the
  // sort the reader chose is what places it: under a date sort that is the
  // newest member (which is the family's age), under Title A–Z the member whose
  // title sorts first, and under Most linked the most-linked one. A group is
  // emitted once, at that position; its other members are skipped when the loop
  // reaches them.
  const groupsEmitted = new Set<string>();
  for (const p of rest) {
    const g = groupOf.get(normalizeRel(p.relPath));
    if (!g) {
      emitRow(p, "all");
      continue;
    }
    const foldKey = normalizeFoldKey(g.key);
    if (groupsEmitted.has(foldKey)) continue;
    groupsEmitted.add(foldKey);
    // The members this row stands for: the ones no recall section lifted. `p` is
    // one of them (it is in `rest`, so nothing took it), so this is never empty.
    const members = unlifted(g);
    // The rule-4 children counted with them — a CENSUS of the slate, so a child
    // rendered under its own successor inside this body still counts and only
    // the LIFT removes one. A child is out when the reader is looking at it (or
    // at its successor) one section up, and in every other case in. `groupFamilies`
    // has already decided WHICH children are this slate's (by successor, never by
    // the child's own name — the half that closed the sort-dependent roll-up);
    // reading `sectionLifted` rather than `claimed` states the census rule, and
    // at this point the two cannot disagree.
    const superseded = g.supersededChildren.filter(
      (c) =>
        !sectionLifted.has(normalizeRel(c.relPath)) &&
        !sectionLifted.has(normalizeRel(c.parent ?? "")),
    );
    const expanded = isGroupExpanded(foldKey);
    entries.push({
      kind: "group",
      section: "all",
      group: g,
      foldKey,
      // The `closed:` spelling is offered ONLY by the group that defaults open,
      // and only then — so that key is written for nothing else and can never be
      // read back as a statement about a group whose default has moved.
      toggleKey: foldKey === defaultOpenKey ? closedFoldKey(foldKey) : foldKey,
      members,
      superseded,
      folded: !expanded,
      ...(input.expandAll || forcedGroupKey === foldKey ? { forcedOpen: true } : {}),
    });
    if (expanded) for (const m of members) emitRow(m, "all", { inGroup: g });
  }
  if (meta.length) {
    // Bookkeeping starts COLLAPSED — it is the one section whose whole point is
    // that nobody is looking for it. The header stays and carries its count, so
    // the rows are one click away and the list below the fold is not a mystery.
    const metaFolded = !isOpen(SECTION_META_FOLD_KEY);
    entries.push({
      kind: "header",
      section: "meta",
      label: "Bookkeeping",
      foldKey: SECTION_META_FOLD_KEY,
      folded: metaFolded,
      // Forced open by the reader being ON a bookkeeping page — the same dead
      // toggle a forced-open GROUP has, and the painter answers it the same way.
      ...(forced.has(SECTION_META_FOLD_KEY) ? { forcedOpen: true } : {}),
      // Every row the fold reveals, counted from the same list the loop below
      // emits — a meta page is never a PARENT (`pairAttachments`), so there is no
      // group inside this section whose own children could go uncounted.
      count: meta.length,
    });
    if (!metaFolded) {
      for (const p of meta) {
        if (claimed.has(normalizeRel(p.relPath))) continue;
        emitRow(p, "meta");
      }
    }
  }

  const distinct = new Set<string>();
  for (const e of entries) if (e.kind === "row") distinct.add(normalizeRel(e.page.relPath));
  return { entries, shown: distinct.size };
}
