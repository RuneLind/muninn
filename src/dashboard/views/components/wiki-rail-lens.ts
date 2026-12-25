/**
 * The rail's lens (plan `muninn-wiki-rail-effort-headings`, D5, D11): Overview
 * gives a calm rail, All every chip. Held here as state, apart from the
 * article's, because it changes at fixed points only: resolved at the first
 * adopted listing (which carries `defaultLens`), again at each page navigation
 * where the article resolves its own (never on an in-place reload or a
 * background repaint), and set when the reader chooses Overview or All. Agent
 * and a reveal leave it as it is.
 *
 * `wiki-browser.ts` calls {@link adoptRailListing} where it adopts each
 * listing (the caller's repaint shows the result) and {@link reresolveRailLens}
 * where the page render resolves the article's lens, skipping an in-place
 * reload. `chooseReaderLens` is re-exported for its `RailDeps` entry, so the
 * shell keeps one import line for the rail's lens.
 */

import { resolveRailLens, type StoredLens } from "../../../format/reader-lens.ts";
export { chooseReaderLens } from "./wiki-lens.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";

interface RailListingLens {
  defaultLens: unknown;
  language: QuestionLanguage;
}

let listing: RailListingLens | null = null;
let lens: StoredLens | null = null;

/** A listing arrived. The first one resolves the rail's lens: true when it did. */
export function adoptRailListing(defaultLens: unknown, language: unknown, stored: unknown): boolean {
  listing = { defaultLens, language: language === "no" ? "no" : "en" };
  if (lens !== null) return false;
  lens = resolveRailLens(stored, defaultLens);
  return true;
}

/** A page navigation (not an in-place reload): resolve again from the stored
 *  choice, so another tab's choice reaches the rail here. True when it changed. */
export function reresolveRailLens(stored: unknown): boolean {
  if (!listing) return false;
  const next = resolveRailLens(stored, listing.defaultLens);
  if (next === lens) return false;
  lens = next;
  return true;
}

/** The reader chose `chosen` (`LENS_CHOSEN_EVENT`): the rail adopts Overview or
 *  All and ignores Agent. True when it changed. */
export function chooseRailLens(chosen: unknown): boolean {
  if (chosen !== "overview" && chosen !== "all") return false;
  if (chosen === lens) return false;
  lens = chosen;
  return true;
}

/** The lens the rail draws in; All until the first listing resolves it. */
export function railLens(): StoredLens {
  return lens ?? "all";
}

/** The wiki's language: from the server where the page has something to say before
 *  the listing (`__WIKI_LANGUAGE__`), else from the listing; English until one arrives. */
export function railLanguage(): QuestionLanguage {
  const served = (globalThis as { __WIKI_LANGUAGE__?: QuestionLanguage | null }).__WIKI_LANGUAGE__;
  return served ?? listing?.language ?? "en";
}

/** For tests: forget the state. */
export function resetRailLensForTest(): void {
  listing = null;
  lens = null;
}
