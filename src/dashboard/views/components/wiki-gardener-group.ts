/**
 * The lint GROUP card's status chip — what it says, and what colour it is.
 *
 * Its own module because `wiki-gardener-browser.ts` reads `window` at module
 * scope, so nothing in it can be unit-tested; the `wiki-gardener-strip.ts` /
 * `-sources.ts` / `-wiring.ts` split is the same rule. Pure and DOM-free.
 */
import { uncommittedNote, type CommitFields } from "../../../wiki/core/write-answer.ts";

/**
 * `2 applied · 1 stale` — the chip's TEXT.
 *
 * A group card renders one chip over N rows that can be in different statuses,
 * which on a stopped group reads `applied` off `rows[0]` and claims the whole
 * fix landed. Counts are in the rows' own order of first appearance, so the chip
 * is stable across re-renders.
 */
export function groupStatusSummary(statuses: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const s of statuses) counts.set(s, (counts.get(s) ?? 0) + 1);
  return [...counts.entries()].map(([s, n]) => `${n} ${s}`).join(" · ");
}

/**
 * Which status TONE the chip takes, as a function of the whole set.
 *
 * The chip summarises N statuses, so a class read off one row is a claim the
 * text beside it denies: a stopped group rendered `chip-applied` over
 * `1 applied · 1 draft · 1 stale`. Precedence is by what the reviewer still has
 * to do, and the WHOLE order is a decision rather than the first three rungs
 * plus a tail — a permutation of the middle four survived the round that pinned
 * the ends, so every adjacent pair is pinned by a table test now:
 *
 *  `draft` — the card offers a verb, whatever else it holds.
 *  `approved` — an Accept is applying these pages, or a throw or a restart
 *  stranded it there; with no Accept running, Accept and Dismiss both take it
 *  (F35), so the card offers its verbs.
 *  `error` — an apply failed and the reviewer has to look.
 *  `stale` — the page moved under the draft; re-propose.
 *  `rejected` — dismissed on purpose; nothing is owed.
 *  `applied` — done, and only an all-`applied` group reads as done.
 *
 * `error` over `stale` because a failure asks a question a retry does not, and
 * `stale` over `rejected` because a dismissal is an answer already given.
 */
const CHIP_TONE_ORDER = ["draft", "approved", "error", "stale", "rejected", "applied"] as const;

export function groupChipTone(statuses: readonly string[]): string {
  const present = new Set(statuses);
  for (const status of CHIP_TONE_ORDER) if (present.has(status)) return status;
  // A status this file has never heard of keeps its own class, so a new one
  // renders as itself rather than silently borrowing `draft`'s colour.
  return statuses[0] ?? "draft";
}

/** A group row Accept or Dismiss still takes: `draft`, or `approved` (an
 *  Accept running, or one a throw or a restart stranded — the route tells
 *  which, and takes the stranded ones). */
export function isLiveGroupStatus(status: string): boolean {
  return status === "draft" || status === "approved";
}

/** The N in "Accept all N": the rows the Accept claims and applies. */
export function groupAcceptCount(statuses: readonly string[]): number {
  return statuses.filter(isLiveGroupStatus).length;
}

/**
 * The group card's drift line, or null when no draft row drifted. Accept stays
 * enabled, and the line says what it does: the preflight stops on the FIRST
 * blocked row, the route marks that one row `stale` and returns every other row
 * to `draft` (`groupApplyActions`), so each Accept clears one drifted page and
 * the clean pages are written only once none is left.
 */
export function groupDriftNote(rows: readonly { status: string; drifted?: string | null }[]): string | null {
  const drafts = rows.filter((r) => r.status === "draft");
  const n = drafts.filter((r) => r.drifted).length;
  if (n === 0) return null;
  const rest = drafts.length - n;
  if (n === 1) {
    return rest === 0
      ? "1 page changed since drafting — Accept writes nothing and marks it stale."
      : `1 page changed since drafting — Accept writes nothing: it marks that page stale and returns the other ${rest} to draft, so a second Accept writes them.`;
  }
  return (
    `${n} pages changed since drafting — each Accept writes nothing and marks only one of them stale, returning the rest to draft. ` +
    `It takes ${n} Accepts to mark all ${n} stale` +
    (rest === 0 ? "." : `, and one more to write the other ${rest}.`)
  );
}

/** Does a row of `kind` pass the gate's kind filter (D28)? `""` is every
 *  kind, `"pages"` the drafted kinds, anything else one kind. */
export function kindMatches(kind: string, filter: string): boolean {
  if (!filter) return true;
  if (filter === "pages") return kind !== "lint" && kind !== "stale-check";
  return kind === filter;
}

/** A group card's kind tag: «stale check» for the Stale check (CSS upper-cases
 *  it to STALE CHECK, D28), «lint» otherwise. */
export const groupKindTag = (kind: string) => (kind === "stale-check" ? "stale check" : "lint");

/** The group number in a `stale-check:<changed>:<n>` key, or "". */
export const groupNumber = (key: string) => /:(\d+)$/.exec(key)?.[1] ?? "";

/** What a group verb's failed answer says on the card (painted as
 *  `textContent`). A `stopped` Accept names its stop, the pages already written
 *  and, on a Stale check card, each row that wrote nothing: its edit count and
 *  the status its row now has. */
export function groupStopNote(
  data: {
    outcome?: string;
    stoppedAt?: string;
    stoppedOutcome?: string;
    applied?: string[];
    error?: string;
    notLanded?: { page: string; status: string; edits: unknown[] }[];
  } & CommitFields,
  httpStatus: number,
): string {
  const uncommitted = uncommittedNote(data);
  const tail = uncommitted ? ". " + uncommitted : "";
  if (data.outcome !== "stopped") return (data.error || "Failed (" + httpStatus + ")") + tail;
  const applied = data.applied || [];
  const notLanded = data.notLanded || [];
  return (
    "Stopped at " + data.stoppedAt + " (" + data.stoppedOutcome + ")" +
    (applied.length ? " — " + applied.length + " page(s) already written" : "") +
    (data.error ? ": " + data.error : "") +
    (notLanded.length
      ? ". Not written: " + notLanded.map((n) => n.page + " (" + n.edits.length + " edit(s), " + n.status + ")").join(", ")
      : "") +
    tail
  );
}
