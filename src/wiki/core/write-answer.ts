/** What a person is told about a wiki write, from the fields the routes answer
 *  with (`writeWikiPage`'s `locked`, `commitFailureFields`). DOM-free. */

export const GIT_WAITS = "The wiki's git repository waits for a person";

/** The server's sentence for a `locked` answer (nothing was written and the page
 *  has not changed), else null: `{error, locked: true}`. */
export function lockedError(body: unknown): string | null {
  const b = body as { locked?: unknown; error?: unknown } | null;
  return b?.locked === true ? String(b.error) : null;
}

export interface CommitFields {
  commitReason?: unknown;
  commitDetail?: unknown;
  uncommitted?: unknown;
}

/** The one line for a change that is written while its commit did not land; null
 *  when no edit is left uncommitted. In a conflict a commit by hand would commit
 *  the unfinished text too, so that line says what git waits for first. */
export function uncommittedNote(data: CommitFields): string | null {
  if (data.uncommitted !== true) return null;
  if (data.commitReason === "not-default-branch") {
    return "The change is saved but not committed. The wiki's git repository is not on its default branch, and muninn commits only there. Commit the change once that branch is checked out again.";
  }
  if (data.commitReason !== "git-operation") return "The change is saved, but the commit failed: commit it by hand.";
  const why = typeof data.commitDetail === "string" ? `: ${data.commitDetail}` : "";
  return `The change is saved but not committed. ${GIT_WAITS}${why}. Commit the change once that is done.`;
}

/** Why a draft was held, on its card. What git waited for is a thing of that
 *  moment, so it is told with its time and without the command that ended it. */
export function heldNote(reason: string, at: number): string {
  if (!reason.startsWith(GIT_WAITS)) return `Not added without a review: ${reason}.`;
  // Two calls: engines join a date and a time differently.
  const d = new Date(at);
  const when = `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  const what = reason.slice(GIT_WAITS.length + 2);
  const then = what.startsWith("unmerged ") ? what : what.split(" — ")[0]!.replace(" is in progress", " was in progress");
  return `Not added on its own: git waited for a person (${when}): ${then}.`;
}
