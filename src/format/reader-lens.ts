/**
 * The wiki reader's lenses (Overview, All, Agent) and the full names of ids.
 * Pure and browser-safe: `src/config.ts` and the reader-config parse in
 * `src/wiki/store.ts` read the values through it, the renderer prints the id
 * nouns from it, and the reader's client resolves and stores the lens with it.
 *
 * Precedence (D2): `?lens=` in the URL, then the viewer's stored choice, then
 * the instance default (`WIKI_DEFAULT_LENS`), then the wiki's `defaultLens`,
 * then All. The server folds the last two into one `defaultLens` on the page
 * payload. Agent is never stored and is never a default: it exists only where
 * the server says so, and `?lens=agent` anywhere else is All.
 */

import type { QuestionLanguage } from "./question-labels.ts";
// The lens names and the config parsers live with `src/config.ts`'s other
// parsers, a layer down (architecture review 2026-11, B2).
import {
  LENSES,
  parseDefaultLens,
  parseLens,
  parseWikiDefaultLens,
  type Lens,
  type StoredLens,
  type WikiDefaultLens,
} from "../utils/config-parsers.ts";

export { LENSES, parseDefaultLens, parseLens, parseWikiDefaultLens, type Lens, type StoredLens, type WikiDefaultLens };

/** The attribute on text the reader adds to a page (an id's noun, a fold's
 *  size line): on screen, but not in the page's source, so a selection sent
 *  to Explain or fact-check leaves it out. */
export const READER_ONLY_ATTR = "data-reader-only";
/** On the root for one `toString()` (`readerSelectionText`): takes the reader's additions out of layout. */
export const READER_ONLY_OFF_CLASS = "reader-only-off";

/** D23: the attribute on the «Oppfølging» block the page render drew above
 *  its place, and the comment's text at the place the source holds it. Discuss
 *  reads the block's text there, so a selection's context is the source's. */
export const NM_MOVED_ATTR = "data-nm-moved";
export const NM_HOME_MARK = "nm-home";

/** The «mer» toggle the reader adds to a `<DecisionLog>` item whose text
 *  holds more than its first sentence (D6), and the class on an item whose
 *  rest the reader shows. */
export const DL_MORE_CLASS = "dl-more";
export const DL_EXPANDED_CLASS = "dl-expanded";

/** localStorage key for the viewer's choice (D1), beside «line refs». */
export const LENS_KEY = "muninn.wiki.lens.v1";

/** A lens that may be stored or be a default: Overview or All. */
export function parseStoredLens(raw: unknown): StoredLens | null {
  const l = parseLens(raw);
  return l === "agent" ? null : l;
}

/** The rail's lens (plan `muninn-wiki-rail-effort-headings`, D5): as the
 *  article's, but without `?lens=`, which stays the article's alone, and
 *  never Agent — the stored choice, then the wiki's default, then All. */
export function resolveRailLens(stored: unknown, listingDefault: unknown): StoredLens {
  return parseStoredLens(stored) ?? parseStoredLens(listingDefault) ?? "all";
}

export interface LensInputs {
  /** `?lens=` from the URL, raw; consumed once by the caller. */
  url?: string | null;
  /** The lens of the view an in-place reload replaces (the same page after a
   *  fact-check append or an integrate apply): it beats the stored choice and
   *  the default, and is not stored. */
  inPlace?: Lens | null;
  /** The viewer's stored choice, raw. */
  stored?: string | null;
  /** The page payload's default: `WIKI_DEFAULT_LENS` for this wiki, else the
   *  wiki's `defaultLens`. */
  pageDefault?: string | null;
  /** The server's flag: the Agent lens is offered for this page and viewer. */
  agentAvailable: boolean;
}

/** D2's precedence, with an in-place reload's own lens after the URL. A URL
 *  `agent` where the Agent lens is unavailable is All, not the next rung: the
 *  link asked for everything, and All is everything a reader can see here. */
export function resolveLens(i: LensInputs): Lens {
  const url = parseLens(i.url);
  if (url) return url === "agent" && !i.agentAvailable ? "all" : url;
  const kept = parseLens(i.inPlace);
  if (kept && (kept !== "agent" || i.agentAvailable)) return kept;
  return parseStoredLens(i.stored) ?? parseStoredLens(i.pageDefault) ?? "all";
}

/** The stored choice. Any storage failure (private window, blocked site data)
 *  reads as nothing stored. */
export function readStoredLens(storage: Pick<Storage, "getItem"> | undefined): StoredLens | null {
  try {
    return parseStoredLens(storage?.getItem(LENS_KEY));
  } catch {
    return null;
  }
}

/** Store a choice. Agent is never stored (D1): it applies to the current view
 *  only. Returns whether anything was written. */
export function writeStoredLens(storage: Pick<Storage, "setItem"> | undefined, lens: Lens): boolean {
  if (lens === "agent") return false;
  try {
    storage?.setItem(LENS_KEY, lens);
    return !!storage;
  } catch {
    return false;
  }
}

/** The switch's labels, in the wiki's `language`. */
export const LENS_LABELS: Record<QuestionLanguage, Record<Lens, string>> = {
  en: { overview: "Overview", all: "All", agent: "Agent" },
  no: { overview: "Oversikt", all: "Alt", agent: "Agent" },
};

/** The lens the `v` key switches to: Overview and All swap, and Agent, which
 *  hides the article, gives way to All. */
export function toggledLens(lens: Lens | null): StoredLens {
  return lens === "all" ? "overview" : "all";
}

/** A DecisionLog item's toggle in every lens (D6, D45): its text, and its
 *  `aria-label` naming the item; and the badge a closed question carries
 *  after its first sentence. */
export const MORE_WORDS: Record<QuestionLanguage, { more: string; less: string; about: (id: string) => string; closed: string }> = {
  en: { more: "more", less: "less", about: (id) => `more about ${id}`, closed: "closed" },
  no: { more: "mer", less: "mindre", about: (id) => `mer om ${id}`, closed: "lukket" },
};

/** The class on that badge. */
export const DL_QSTATE_CLASS = "dl-qstate";

/** The reader's compact DecisionLog and CaseBoard (D41, D42, D45). The renderer's
 *  marks: a decision item, its date cell and the tail the cell replaces, and a
 *  case row's compact line. */
export const DL_DECISION_CLASS = "dl-decision";
export const DL_WHEN_CLASS = "dl-when";
export const DL_TAIL_CLASS = "dl-tail";
export const CB_LINE_CLASS = "cb-line";
/** The root class of the decision chain view and the PR strip (`decision-views.ts`):
 *  a peek copy leaves them out. */
export const DC_VIEW_CLASS = "dc-view";
/** «Hva som er bestemt» (`decidedViewHtml`): Overview only, All hides it. */
export const DW_VIEW_CLASS = "dw-view";
/** On each item of a DecisionLog list, set by the reader: its authored
 *  position in the list, which the reader's newest-first order moves away from. */
export const DL_ORDER_ATTR = "data-dl-order";
/** On an id-led item's `.dl-text`, reader path only: the separator as written
 *  between the id and the text (` — `), which the chip and the text do not
 *  show. The reader puts it back to read a selection as the source spells it. */
export const DL_SEP_ATTR = "data-dl-sep";
/** The controls the reader adds, the class on a case row whose note the
 *  reader shows, and the controls' words. */
export const DL_ALL_CLASS = "dl-all";
export const CB_MORE_CLASS = "cb-more";
export const CB_OKMORE_CLASS = "cb-okmore";
/** The toggle that folds a CaseBoard's `none` group outside Overview (D47). */
export const CB_NONEMORE_CLASS = "cb-nonemore";
export const CB_EXPANDED_CLASS = "cb-expanded";
/** The class an article carries for its lens (`lens-` plus the lens). */
export const LENS_CLASS_PREFIX = "lens-";
/** Decisions every lens shows before «Vis alle». */
export const DL_COMPACT_SHOWN = 5;
/** The newest-first order of a list whose items are decisions where
 *  `isDecision` says so: the decisions' slots get the decisions reversed, and
 *  every other item keeps its slot. Returns authored indexes in display order.
 *  The reader's DecisionLog order (`orderDecisions`, `wiki-lens.ts`) and the
 *  «Hva som er bestemt» view (`decision-views.ts`) both read it. */
export function newestFirstOrder(isDecision: readonly boolean[]): number[] {
  const slots = isDecision.flatMap((d, k) => (d ? [k] : []));
  const want = isDecision.map((_, k) => k);
  slots.forEach((k, j) => (want[k] = slots[slots.length - 1 - j]!));
  return want;
}
/** Reader calm PR 2: the `<StatusRows>` toggle, and the rows shown before it. */
export const SR_ALL_CLASS = "sr-all";
export const SR_FOLDED_CLASS = "sr-folded";
export const SR_SHOWN = 3;
export const COMPACT_WORDS: Record<
  QuestionLanguage,
  {
    showAll: (n: number) => string;
    showNewest: (n: number) => string;
    okMore: (n: number) => string;
    okFewer: string;
    /** D47: the `none` group's toggle, closed and open, and its label when
     *  the board names none (`data-label` is then the bare status). Both
     *  states name the group, since the visible text is the accessible name. */
    noneMore: (n: number, label: string) => string;
    noneFewer: (label: string) => string;
    noneLabel: string;
    /** A status block's rows after the third: closed, then open. */
    rowsAll: (n: number) => string;
    rowsFirst: (n: number) => string;
  }
> = {
  en: {
    showAll: (n) => `Show all ${n} decisions`,
    showNewest: (n) => `Show only the ${n} newest`,
    okMore: (n) => `+ ${n} more`,
    okFewer: "show fewer",
    noneMore: (n, label) => `+ ${n} ${label}`,
    noneFewer: (label) => `hide ${label}`,
    noneLabel: "not a candidate",
    rowsAll: (n) => `Show all ${n} rows`,
    rowsFirst: (n) => `Show only the first ${n}`,
  },
  no: {
    showAll: (n) => `Vis alle ${n} beslutninger`,
    showNewest: (n) => `Vis bare de ${n} nyeste`,
    okMore: (n) => `+ ${n} til`,
    okFewer: "vis færre",
    noneMore: (n, label) => `+ ${n} ${label}`,
    noneFewer: (label) => `skjul ${label}`,
    noneLabel: "ikke kandidat",
    rowsAll: (n) => `Vis alle ${n} radene`,
    rowsFirst: (n) => `Vis bare de ${n} første`,
  },
};

// ── WIKI_DEFAULT_LENS (D24) ──────────────────────────────────────────────────
// `parseDefaultLens` and `parseWikiDefaultLens`: `src/utils/config-parsers.ts`.

/** One page's default: the instance's for this wiki, else the wiki file's. */
export function pageDefaultLens(
  wiki: string | undefined,
  instance: WikiDefaultLens | undefined,
  fileDefault: StoredLens | null | undefined,
): StoredLens | null {
  const fromEnv = wiki ? instance?.byWiki.get(wiki.toLowerCase()) : undefined;
  return fromEnv ?? fileDefault ?? null;
}

// ── Id labels (D12) ──────────────────────────────────────────────────────────

/** A noun for an id prefix, singular and plural: `{one: "Beslutning", other: "beslutninger"}`. */
export interface IdLabel {
  one: string;
  other: string;
}
/** Prefix letters → noun. `{}` ⇒ ids show bare, as before. */
export type IdLabels = Record<string, IdLabel>;

const ID_PREFIX_RE = /^([A-Za-z]{1,4})-?\d/;
const LABEL_KEY_RE = /^[A-Za-z]{1,4}$/;
const LABEL_MAX = 40;

/** The letters before the digits: `Q-14` → `Q`, `S1` → `S`. Null when the id
 *  does not start with one to four letters and a digit. */
export function idPrefix(id: string): string | null {
  return ID_PREFIX_RE.exec(id)?.[1] ?? null;
}

/** The noun for one id, or null when the wiki names none. */
export function idNoun(labels: IdLabels | undefined, id: string, count = 1): string | null {
  const prefix = idPrefix(id);
  const label = prefix && labels ? labels[prefix] : undefined;
  if (!label) return null;
  return count === 1 ? label.one : label.other;
}

/** `.wiki-reader.json` `idLabels`: each key one to four letters, each value
 *  `{one, other}` non-empty strings of at most 40 chars. A bad entry is dropped
 *  with a reason; the rest stand. */
export function parseIdLabels(raw: unknown): { labels: IdLabels; warnings: string[] } {
  const labels: IdLabels = {};
  const warnings: string[] = [];
  if (raw === undefined) return { labels, warnings };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { labels, warnings: ["is not an object of {one, other} labels — ignoring it"] };
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!LABEL_KEY_RE.test(key)) {
      warnings.push(`key "${key}" is not one to four letters — dropped`);
      continue;
    }
    if (key !== key.toUpperCase()) {
      warnings.push(`key "${key}" has a lower-case letter: id prefixes match by case, so it labels only ids spelled "${key}1"`);
    }
    const v = value as Record<string, unknown> | null;
    const ok = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0 && s.trim().length <= LABEL_MAX;
    if (!v || typeof v !== "object" || !ok(v.one) || !ok(v.other)) {
      warnings.push(`"${key}" needs one and other, each a non-empty string of at most ${LABEL_MAX} chars — dropped`);
      continue;
    }
    labels[key] = { one: v.one.trim(), other: v.other.trim() };
  }
  return { labels, warnings };
}
