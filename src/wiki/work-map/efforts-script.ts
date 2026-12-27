/**
 * The pod's effort file after a script's `--apply` (plan `muninn-wiki-rail-tabs`,
 * slice 5, D35): the history, series and rest scripts each call this once
 * their own write has landed, and print the line it returns. The write is
 * `writeEffortsFile`; a failure there is one line and changes no exit code.
 */

import { EFFORTS_FILE, type EffortsListingPage } from "./efforts-file.ts";
import { realWarmInputDeps, WORK_MAP_INPUT_TIMEOUT_MS } from "./inputs.ts";
import { writeEffortsFile, type EffortsWriteOutcome } from "./write.ts";

/** The line a script prints for the outcome. */
export function effortsLine(out: EffortsWriteOutcome, worked: boolean): string {
  const days = worked ? "" : " claude-usage gave no worked times, so each entry keeps the day the file had, and a new one gets its git day.";
  switch (out.outcome) {
    case "written":
      return `${EFFORTS_FILE} is written.${days}`;
    case "noop":
      return `${EFFORTS_FILE} is unchanged.`;
    case "removed":
      return `${EFFORTS_FILE} is removed: the wiki has no work map with a placed earlier list.`;
    default:
      return `${EFFORTS_FILE} was not written (${out.outcome}: ${out.reason}); the next write puts it right.`;
  }
}

/** Write the effort file of `root` from the listing a script already holds,
 *  or from a fresh index (with claude-usage's worked times when it answers). */
export async function writeEffortsForScript(root: string, held?: { pages: readonly EffortsListingPage[]; worked: boolean }): Promise<string> {
  let listing = held;
  if (!listing) {
    const inputs = realWarmInputDeps();
    const worked = inputs.urlConfigured && (await inputs.ledger(root, WORK_MAP_INPUT_TIMEOUT_MS)).ok;
    const index = await inputs.rebuildIndex(root);
    if (!index) return `${EFFORTS_FILE} was not written: the wiki index of ${root} could not be built.`;
    listing = { pages: index.pages, worked };
  }
  return effortsLine(await writeEffortsFile({ wikiDir: root, pages: listing.pages, worked: listing.worked }), listing.worked);
}
