/**
 * The find palette's markup, key predicates and CSS — pure string building, so
 * `bun test` loads it. The DOM half is `wiki-find-palette.ts`; the ranking is
 * `wiki-find.ts`.
 */

import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { articleUrl, displayTitleOf } from "./wiki-filter.ts";
import { freeText, hasFindFilters, highlightFind, type DrawnPage, type DrawnResult, type DrawnRow, type FindLists, type OwnPage } from "./wiki-find.ts";
import type {
  FindEverywhereResponse,
  FindEverywhereResult,
  MarkedSnippet,
} from "../../../wiki/find-everywhere.ts";

export const FIND_ID = "wikiFind";
export const FIND_SCRIM_ID = "wikiFindScrim";
export const FIND_INPUT_ID = "wikiFindInput";
export const FIND_LIST_ID = "wikiFindList";
export const FIND_CHIPS_ID = "wikiFindChips";
/** The Everywhere section's container, inside the list. */
export const FIND_EVERY_ID = "wikiFindEvery";
/** Outside the reader: how old the server's lists are, and the button that reads the wikis again. */
export const FIND_LISTS_ID = "wikiFindLists";
export const FIND_READ_ID = "wikiFindRead";
/** The header's button for the box, on every page that has it. */
export const NAV_FIND_ID = "navFind";
/** How many series chips the palette shows above the rows. */
export const FIND_CHIPS_MAX = 6;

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

/** The dialog shell; the list and chips are filled per render. `anywhere` is the box outside the reader: it looks in
 *  all the wikis, and its foot says how old the server's lists are. */
export function findPaletteHtml(anywhere = false): string {
  return (
    `<div class="wiki-find" id="${FIND_ID}" role="dialog" aria-modal="true" aria-label="${frameWords().find}" tabindex="-1">` +
    `<div class="wiki-find-head"><input class="wiki-find-input" id="${FIND_INPUT_ID}" type="text" role="combobox" aria-expanded="true" ` +
    `aria-controls="${FIND_LIST_ID}" aria-autocomplete="list" autocomplete="off" spellcheck="false" ` +
    `placeholder="${esc(anywhere ? FIND_ANYWHERE_PLACEHOLDER : frameWords().findPlaceholder)}">` +
    // Shown on a phone only, where the box fills the screen and there is no Escape.
    `<button type="button" class="wiki-find-close" data-find-close aria-label="${frameWords().close}">✕</button></div>` +
    `<div class="wiki-find-chips" id="${FIND_CHIPS_ID}"></div>` +
    `<div class="wiki-find-list" id="${FIND_LIST_ID}" role="listbox" aria-label="${frameWords().findResults}"></div>` +
    `<div class="wiki-find-foot"><span class="wiki-find-keys">${frameWords().findKeys}</span>` +
    (anywhere ? `<span class="wiki-find-lists" id="${FIND_LISTS_ID}" role="status"></span><button type="button" class="wiki-find-read" id="${FIND_READ_ID}" hidden>Read them again</button>` : "") +
    `</div>` +
    `</div>`
  );
}

export const FIND_ANYWHERE_PLACEHOLDER = "Find a wiki page, a plan or a page in muninn";
export const FIND_ANYWHERE_EMPTY = "Type to find a page in any of the wikis, or one of muninn's own pages.";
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

/** Muninn's own pages, above the wiki pages. Their numbering starts at 0. */
export function findOwnHtml(pages: readonly OwnPage[], query: string, active: number): string {
  const words = query.trim().split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());
  return pages
    .map(
      (p, i) =>
        `<a class="wiki-find-row wiki-find-own-row${i === active ? " active" : ""}" id="${findRowId(i)}" role="option" ` +
        `aria-selected="${i === active}" data-find-row="${i}" href="${esc(p.href)}">` +
        `<span class="wiki-find-title">${highlightFind(p.label, words)}</span>` +
        `<span class="wiki-find-meta"><span class="wiki-find-type">${esc(frameWords().findOwn)}</span></span></a>`,
    )
    .join("");
}

/** The chip row: one button per series among the returned rows (row cap
 *  included, dropped partial rows not), at most `FIND_CHIPS_MAX`, count beside it. */
export function findChipsHtml(result: Pick<DrawnResult, "chips">): string {
  return result.chips
    .slice(0, FIND_CHIPS_MAX)
    .map(
      (c) =>
        `<button type="button" class="wiki-find-chip" data-find-chip="${esc(c.token)}" ` +
        `title="${esc(frameWords().findChip(c.token))}">${esc(c.label)} <span class="wiki-find-chip-n">${c.count}</span></button>`,
    )
    .join("");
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
 * The result list. `hrefFor` gives each row a real link (middle-click and
 * Shift-Enter open it in a new tab); `titleOf` gives the title of the page that
 * replaced a superseded one. The rows are numbered from `start`.
 */
export function findListHtml(
  result: DrawnResult,
  query: string,
  active: number,
  hrefFor: (page: DrawnPage) => string,
  titleOf: (page: DrawnPage) => string | undefined,
  start = 0,
): string {
  if (!query.trim()) return `<div class="wiki-find-empty">${frameWords().findEmpty}</div>`;
  if (!result.groups.length) return `<div class="wiki-find-empty">${frameWords().noMatch("some")}</div>`;
  let html = "";
  let i = start;
  for (const g of result.groups) {
    if (g.seriesKey) html += `<div class="wiki-find-group" role="presentation">${esc(g.seriesLabel)}</div>`;
    for (const r of g.rows) {
      html += findRowHtml(r, result.terms.length, i, i === active, hrefFor(r.page), titleOf);
      i++;
    }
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

function findRowHtml(
  r: DrawnRow,
  words: number,
  i: number,
  active: boolean,
  href: string,
  titleOf: (page: DrawnPage) => string | undefined,
): string {
  const p = r.page;
  const terms = r.terms;
  const notes: string[] = [];
  if (p.pairedBy === "superseded" && p.parent) {
    notes.push(esc(frameWords().findSuperseded(titleOf(p) ?? p.parent)));
  }
  if (p.culled) notes.push(frameWords().findRetired);
  return (
    `<a class="wiki-find-row${active ? " active" : ""}" id="${findRowId(i)}" role="option" ` +
    `aria-selected="${active}" data-find-row="${i}" ${p.wiki ? `data-wiki="${esc(p.wiki)}" ` : ""}data-relpath="${esc(p.relPath)}" href="${esc(href)}">` +
    `<span class="wiki-find-title">${highlightFind(displayTitleOf(p), terms)}</span>` +
    `<span class="wiki-find-meta">` +
    (r.partial
      ? `<span class="wiki-find-partial" title="${esc(frameWords().findPartialTitle(r.terms.join(", "), r.matched, words))}">${frameWords().findPartial(r.matched, words)}</span>`
      : "") +
    (p.wiki ? `<span class="wiki-find-wiki">${esc(p.wiki)}</span>` : "") +
    `<span class="wiki-find-type">${esc(frameWords().type(p.type))}</span>` +
    `<span class="wiki-find-path">${highlightFind(p.relPath, terms)}</span>` +
    (notes.length ? `<span class="wiki-find-note">${notes.join(" · ")}</span>` : "") +
    `</span></a>`
  );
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

/** The Everywhere rows: fused rows not already shown by name (`shown` holds {@link findPageKey}s). */
export function everywhereRows(data: FindEverywhereResponse, shown: ReadonlySet<string>): FindEverywhereResult[] {
  return data.results.filter((r) => !shown.has(findPageKey(r.wiki, r.relPath)));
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

/** Why a fused row is here: one chip per leg that found it. */
export function findReasonChipsHtml(r: FindEverywhereResult): string {
  const chips: string[] = [];
  if (r.head) chips.push(`<span class="wiki-find-reason head" title="First in at least one source">leg #1</span>`);
  if (r.legs.text) chips.push(`<span class="wiki-find-reason" title="Title, tags or notes match">text #${r.legs.text.rank}</span>`);
  if (r.legs.huginn) {
    chips.push(`<span class="wiki-find-reason" title="${esc(r.legs.huginn.snippet || "Huginn search")}">huginn #${r.legs.huginn.rank}</span>`);
  }
  for (const s of r.legs.sessions ?? []) {
    const tip = s.title ? `Session: ${s.title}` : `Session ${s.id}`;
    chips.push(`<span class="wiki-find-reason session" title="${esc(tip)}">session ${esc(s.id.slice(0, 8))} #${s.rank}</span>`);
  }
  return chips.length ? `<span lang="en" class="wiki-find-reasons">${chips.join("")}</span>` : "";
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
  rows: readonly FindEverywhereResult[],
  start: number,
  active: number,
  filteredNote = FIND_EVERY_FILTERED_NOTE,
): string {
  if (!view) return "";
  const head = `<div class="wiki-find-group wiki-find-every-head" role="presentation">Everywhere</div>`;
  if (view.kind === "filtered") return head + `<div class="wiki-find-every-note" data-find-filtered>${esc(filteredNote)}</div>`;
  if (view.kind === "pending") return head + `<div class="wiki-find-every-note">Searching everywhere…</div>`;
  if (view.kind === "failed") return head + `<div class="wiki-find-every-note">Couldn't search everywhere.</div>`;
  const note = findDegradeNote(view.data);
  const noteHtml = note ? `<div class="wiki-find-every-note" data-find-degrade>${esc(note)}</div>` : "";
  if (!rows.length) return head + noteHtml + `<div class="wiki-find-every-note">Nothing more in other wikis or sessions.</div>`;
  let html = head;
  rows.forEach((r, j) => {
    const i = start + j;
    const on = i === active;
    const snippet = r.legs.sessions?.[0]?.snippet.text
      ? markedSnippetHtml(r.legs.sessions[0].snippet)
      : r.legs.huginn?.snippet
        ? esc(r.legs.huginn.snippet)
        : "";
    html +=
      `<a class="wiki-find-row wiki-find-every-row${on ? " active" : ""}" id="${findRowId(i)}" role="option" ` +
      `aria-selected="${on}" data-find-row="${i}" data-find-every="${j}" data-relpath="${esc(r.relPath)}" ` +
      `href="${esc(everywhereHref(r.wiki, r.relPath))}">` +
      `<span class="wiki-find-title">${esc(r.title)}</span>` +
      `<span class="wiki-find-meta"><span class="wiki-find-wiki">${esc(r.wiki)}</span>` +
      `<span class="wiki-find-type">${esc(r.type)}</span>` + // English, as the section: also for this wiki's own pages in it
      `<span class="wiki-find-path">${esc(r.relPath)}</span>${findReasonChipsHtml(r)}</span>` +
      (snippet ? `<span class="wiki-find-snippet">${snippet}</span>` : "") +
      `</a>`;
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
      position: fixed; inset: 0; z-index: 70; background: rgba(0, 0, 0, 0.45);
      display: flex; justify-content: center; align-items: flex-start; padding: 10vh 16px 16px;
    }
    .wiki-find {
      width: min(640px, 100%); max-height: 75vh; display: flex; flex-direction: column;
      background: var(--bg-panel); color: var(--text-secondary);
      border: 1px solid var(--border-secondary); border-radius: 10px;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35); outline: none; overflow: hidden;
    }
    .wiki-find-head { display: flex; flex: none; background: var(--bg-surface); border-bottom: 1px solid var(--border-secondary); }
    .wiki-find-input {
      flex: 1; min-width: 0; font: inherit; font-size: 15px; padding: 12px 14px; border: none; border-radius: 0;
      background: none; color: var(--text-primary); outline: none;
    }
    .wiki-find-input::placeholder { color: var(--text-muted); }
    .wiki-find-close { display: none; }
    .wiki-find-empty, .wiki-find-more { padding: 10px 14px; font-size: 12.5px; color: var(--text-muted); }
    /* On a phone the box fills the screen. An iPhone zooms in on a field with letters under 16 px. */
    @media (max-width: 600.98px) {
      .wiki-find-scrim { padding: 0; }
      .wiki-find { width: 100%; height: 100dvh; max-height: none; border: none; border-radius: 0; }
      .wiki-find-input { font-size: 16px; }
      .wiki-find-close { display: block; flex: none; width: 48px; min-height: 48px; border: none; background: none; color: var(--text-secondary); font-size: 16px; }
    }
`;
}

/** The rows, the chips and the foot. */
export function findRowStyles(): string {
  return `
    .wiki-find-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 12px 0; }
    .wiki-find-chips:empty { display: none; }
    .wiki-find-chip {
      font: inherit; font-size: 11.5px; padding: 2px 8px; border-radius: 999px; cursor: pointer;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-secondary);
    }
    .wiki-find-chip:hover, .wiki-find-chip:focus-visible { border-color: var(--accent); outline: none; }
    .wiki-find-chip-n { color: var(--text-muted); }
    .wiki-find-list { flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain; padding: 6px 0; min-height: 0; }
    /* The rows still belong to the letters before. */
    .wiki-find-names.waiting { opacity: 0.55; }
    .wiki-find-group {
      font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em;
      color: var(--text-muted); padding: 8px 14px 2px;
    }
    .wiki-find-row {
      display: flex; flex-direction: column; gap: 1px; padding: 6px 14px;
      color: var(--text-secondary); text-decoration: none; border-left: 2px solid transparent;
    }
    .wiki-find-row:hover { background: var(--bg-hover); }
    .wiki-find-row.active, .wiki-find-row:focus-visible {
      background: var(--bg-hover); border-left-color: var(--accent); outline: none;
    }
    .wiki-find-title { font-size: 13.5px; color: var(--text-primary); }
    .wiki-find-meta { display: flex; gap: 8px; font-size: 11px; color: var(--text-muted); min-width: 0; }
    .wiki-find-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .wiki-find-type { flex-shrink: 0; }
    .wiki-find-partial {
      flex-shrink: 0; padding: 0 6px; border-radius: 999px; font-size: 10.5px;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-muted);
    }
    .wiki-find-note { flex-shrink: 0; color: var(--text-soft); }
    .wiki-find mark { background: none; color: var(--accent-light); font-weight: 600; }
    .wiki-find-every-head { border-top: 1px solid var(--border-secondary); margin-top: 4px; padding-top: 10px; }
    .wiki-find-every-note { padding: 4px 14px 8px; font-size: 12px; color: var(--text-muted); }
    .wiki-find-reasons { display: inline-flex; flex-wrap: wrap; gap: 4px; flex-shrink: 0; }
    .wiki-find-reason {
      padding: 0 6px; border-radius: 999px; font-size: 10.5px; white-space: nowrap;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-muted);
    }
    .wiki-find-reason.head { border-color: var(--accent); color: var(--text-secondary); }
    .wiki-find-wiki { flex-shrink: 0; color: var(--text-secondary); font-weight: 600; }
    .wiki-find-snippet {
      font-size: 11.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; min-width: 0;
    }
    .wiki-find-foot {
      display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 2px 10px;
      padding: 6px 14px; font-size: 11px; color: var(--text-muted);
      border-top: 1px solid var(--border-secondary);
    }
    .wiki-find-lists { margin-left: auto; }
    .wiki-find-read {
      font: inherit; padding: 2px 6px; border: none; border-radius: 6px; background: none;
      color: var(--text-secondary); text-decoration: underline; cursor: pointer;
    }
    .wiki-find-read:hover, .wiki-find-read:focus-visible { background: var(--bg-hover); outline: none; }
    @media (max-width: 600.98px) {
      .wiki-find-row { min-height: 44px; justify-content: center; }
      .wiki-find-chip, .wiki-find-read { min-height: 44px; }
      /* On one line one pushes sideways: the keyboard leaves half the screen for the rows. */
      .wiki-find-chips { flex: none; flex-wrap: nowrap; overflow-x: auto; }
      .wiki-find-chip { flex: none; }
      .wiki-find-keys { display: none; }
      .wiki-find-lists { margin-left: 0; margin-right: auto; }
    }
  `;
}

export function findPaletteStyles(): string {
  return findFrameStyles() + findRowStyles();
}
