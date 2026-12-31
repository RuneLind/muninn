/**
 * The /wiki reader's shared state: the lets that two or more modules write
 * (the shell `wiki-browser.ts` and a controller). Each has this module as its
 * one owner: a getter and a setter, the `setCurrentRelPath` discipline. A let
 * one module writes stays in that module (`src/dashboard/CLAUDE.md`).
 * Importing this module runs nothing.
 */
import type { IndexWork } from "../../../wiki/work-focus.ts";

/** Set by every page navigation that lands (the shell), cleared by the first
 *  `renderList` that has a listing to draw (the rail): that render scrolls the
 *  open page's row into view. Normally set and consumed in the same render; it
 *  waits only when the boot listing failed and a later refetch heals it. */
let revealOnRender = false;

export function getRevealOnRender(): boolean {
  return revealOnRender;
}

export function setRevealOnRender(on: boolean): void {
  revealOnRender = on;
}

/** The open page's name: assigned from the page response, cleared with it. */
let currentName: string | null = null;

export function getCurrentName(): string | null {
  return currentName;
}

export function setCurrentName(name: string | null): void {
  currentName = name;
}

/** The listing's `workMap.runAt` — set on a wiki with a work map, which
 *  shows the Your work card instead of What's new (`wiki-start-cards.ts`). */
let workMapRunAt: number | null = null;

export function getWorkMapRunAt(): number | null {
  return workMapRunAt;
}

/** The earlier list's time beside it (`workMap.earlierAt`), or null without a
 *  list: the map cache keys on both, since a script writes the list alone. */
let workMapEarlierAt: number | null = null;

export function getWorkMapEarlierAt(): number | null {
  return workMapEarlierAt;
}

/** The time of a preview of the run over the rest (`workMap.previewAt`), or
 *  null without one: the third key, since a script or an edit moves it alone. */
let workMapPreviewAt: number | null = null;

export function getWorkMapPreviewAt(): number | null {
  return workMapPreviewAt;
}

/** The time of the themes' stories (`workMap.storiesAt`), or null without any:
 *  the fourth key, since the run writes them after the map, one theme at a time. */
let workMapStoriesAt: number | null = null;

export function getWorkMapStoriesAt(): number | null {
  return workMapStoriesAt;
}

/** The listing's `workMap.slim` (rail tabs slice 5): the marker is the read
 *  slice's `.efforts.json`, so the map is fetched from `GET /api/wiki/efforts`
 *  and holds no prose, activity or confidence to draw. */
let workMapSlim = false;

export function getWorkMapSlim(): boolean {
  return workMapSlim;
}

/** All the times at once: a run time never keeps another answer's others.
 *  `slim` goes with them: the listing passes its own marker's, and
 *  `adoptIfNewer` passes the current flag, since it adopts a body of the same
 *  GET the flag chose. A call that leaves it out sets a full map. */
export function setWorkMapRunAt(runAt: number | null, earlierAt: number | null = null, previewAt: number | null = null, slim = false, storiesAt: number | null = null): void {
  workMapRunAt = runAt;
  workMapEarlierAt = earlierAt;
  workMapPreviewAt = previewAt;
  workMapStoriesAt = storiesAt;
  workMapSlim = runAt !== null && slim;
}

/** The work threads off the last listing (`work`), or null. The value is the
 *  shell's (one writer); the type lives here because the rail and the ⋯ menus
 *  read it through their ports. */
export type WorkFacts = (Pick<IndexWork, "threads"> & Partial<Pick<IndexWork, "asOfMs" | "evidence">>) | null;
