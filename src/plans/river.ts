/**
 * What `GET /api/plans/river` answers: every plan with its days of work, its
 * state and its stream. Pure, from the board's payload and what the route read
 * beside it.
 *
 * It starts from the BOARD's payload so that the two pages cannot disagree about
 * a plan. The ledger's rows come in beside it and not through the cards: a card
 * has no pull requests while money is off, and a field for them would make
 * `GET /api/plans/board` bigger for a client that has no use for it.
 */

import { isMergedPr, type BoardPayload } from "./board.ts";
import { daysStill, standsStill, waitsOnYou, type BoardCard, type Standstill } from "./board-client-pure.ts";
import type { LedgerPlan, LedgerPr } from "./ledger.ts";
import type { PageDays, PlanDaysResult } from "./river-days.ts";
import { dayNumber, type RiverPayload, type RiverPlan, type RiverState } from "./river-types.ts";
import { placePlans, type StreamFile } from "./streams.ts";
import { todayOslo } from "../utils/date-hash.ts";

/** What a merged pull request adds to a day, in lines of the plan's page. */
export const MERGE_WEIGHT = 25;
/** Where a status note is cut. */
export const NOTE_MAX = 240;

export interface BuildRiverInput {
  board: BoardPayload;
  /** The rows the board was built from. */
  ledger: readonly LedgerPlan[];
  history: PlanDaysResult;
  streams: StreamFile;
}

/** `muninn#1167`, or null for a row with no number. The address is asked first: the
 *  ledger's `repo` is often a folder on some machine. */
function prName(pr: LedgerPr): string | null {
  const url = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(typeof pr.url === "string" ? pr.url : "");
  if (url) return `${url[1]}#${url[2]}`;
  if (typeof pr.prNumber !== "number" || typeof pr.repo !== "string") return null;
  const folder = pr.repo.replace(/[^A-Za-z0-9._-]+$/, "").split(/[/\\]/).pop()!.replace(/\.git$/i, "");
  return folder ? `${folder}#${pr.prNumber}` : null;
}

/** Oldest first, each once. The ledger can have one twice: the newest day wins, so
 *  that the last of them is the day the board counts from. */
function mergedPrs(row: LedgerPlan | undefined, today: number): Array<[number, string]> {
  const days = new Map<string, number>();
  for (const pr of row?.prs ?? []) {
    if (!isMergedPr(pr)) continue;
    const at = Date.parse(typeof pr.mergedAt === "string" ? pr.mergedAt.trim() : "");
    const day = Number.isNaN(at) ? null : dayNumber(todayOslo(at));
    const name = prName(pr);
    if (day === null || day > today || name === null) continue;
    days.set(name, Math.max(day, days.get(name) ?? day));
  }
  return [...days].map(([name, day]): [number, string] => [day, name])
    .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1], "en", { numeric: true }));
}

function stateOf(card: BoardCard, standstill: Standstill): RiverState {
  switch (card.planStatus) {
    case "in-flight": {
      const still = standsStill(card, standstill);
      return still === null ? "unknown" : still ? "still" : "moving";
    }
    case "blocked":
    case "shipped":
      return card.planStatus;
    case "superseded":
    case "abandoned":
      return "dropped";
    default:
      return "waiting";
  }
}

/** Cut at a word, with a mark that something is gone. */
export function shortNote(note: string | null): string | null {
  if (!note || note.length <= NOTE_MAX) return note || null;
  const cut = note.slice(0, NOTE_MAX + 1); // one more, to see that a word ends there
  const space = cut.lastIndexOf(" ");
  // No space near the end is one long word, such as an address.
  return `${cut.slice(0, space > NOTE_MAX / 2 ? space : NOTE_MAX).replace(/[\s,;:.–—-]+$/, "")}…`;
}

function buildPlan(card: BoardCard, stream: string, row: LedgerPlan | undefined, page: PageDays | undefined, standstill: Standstill, today: number): RiverPlan {
  const merged = mergedPrs(row, today);
  const weights = new Map<number, number>();
  for (const [day, lines] of page?.lines ?? []) if (day <= today) weights.set(day, lines);
  for (const [day] of merged) weights.set(day, (weights.get(day) ?? 0) + MERGE_WEIGHT);
  const work = [...weights].sort((a, b) => a[0] - b[0]);
  const born = page?.first ?? merged[0]?.[0] ?? dayNumber(card.statusDate) ?? today;
  // A step left in a plan that was dropped waits for nobody, as on the board.
  const waits = waitsOnYou(card), stillDays = daysStill(card, standstill);
  return {
    slug: card.slug,
    title: card.title,
    url: card.wikiUrl,
    state: stateOf(card, standstill),
    stream,
    born: Math.min(born, work[0]?.[0] ?? today, today),
    work,
    merged,
    stillDays,
    stillFrom: stillDays === null ? null : card.lastMerged ? "merged" : "status",
    tags: card.tags,
    note: shortNote(card.statusNote),
    steps: waits ? card.movesYou : 0,
    firstStep: (waits && card.movesYouSteps[0]) || null,
    // The ledger says 0 for a plan it has no session for.
    costUSD: card.ledger?.costUSD || null,
  };
}

export function buildRiverPayload({ board, ledger, history, streams }: BuildRiverInput): RiverPayload {
  const { cards, standstill } = board;
  const today = dayNumber(standstill.today)!;
  const rows = new Map<string, LedgerPlan>();
  for (const row of ledger) if (!rows.has(row.slug)) rows.set(row.slug, row); // the first wins, as in `joinPlans`
  const placed = placePlans(cards, streams.rules);
  return {
    generatedAt: board.generatedAt,
    today,
    plans: cards.map((card) =>
      buildPlan(card, placed.streamOf.get(card.slug)!, rows.get(card.slug), history.days.get(card.slug), standstill, today)),
    streams: placed.streams,
    standstill: { known: standstill.known, reason: standstill.reason },
    history: { known: history.known, reason: history.reason },
    // The board's own warnings are about single files and are for the board. With
    // no card at all they say why the picture is empty.
    warnings: [...(cards.length === 0 ? board.warnings : []), ...streams.warnings],
  };
}
