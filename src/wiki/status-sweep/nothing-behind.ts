/**
 * When a Status row says «nothing behind»: the one rule the tab's chip
 * (`wiki-status-tab.ts`) and the Discuss facts text (`status-facts.ts`) share.
 * Imports types only, so the client bundle takes it without server code.
 */

import type { StatusRow } from "./status-row.ts";

/** Swept, every PR and release lookup answered, no verdict decided or undecided, and neither the page nor its note changed since the sweep. */
export function nothingBehind(r: Pick<StatusRow, "swept" | "notChecked" | "releaseUnknown" | "verdicts" | "unknown" | "pageChanged" | "noteChanged">): boolean {
  return r.swept && !r.notChecked.length && !r.releaseUnknown.length && !r.verdicts.length && !r.unknown.length && !r.pageChanged && !r.noteChanged;
}
