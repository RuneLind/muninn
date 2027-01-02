/** What the chat page is told about the check of an answer, live and by a thread read. */
import { getAnswerSourceMarks, type StoredMarks } from "../db/answer-source-checks.ts";
import { plainText } from "../format/claims.ts";
import { answerClaims } from "../web/answer-html.ts";
import { getLog } from "../logging.ts";
import type { CheckedClaim, CheckStep, ClaimMark } from "./check.ts";
import type { TextAround } from "./nearby.ts";
import type { TableCells } from "./pieces.ts";
import type { WhichPlace } from "./same-words.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("answer-sources", "shown");

export interface ShownMark {
  mark: ClaimMark;
  /** The number of its source, on `full` and `half`. */
  no?: number;
}

/** One mark per claim. A number is a source: claims that rest on the same words share it. */
export function shownMarks(claims: readonly Pick<CheckedClaim, "mark" | "place">[]): ShownMark[] {
  const numbers = new Map<string, number>();
  return claims.map(({ mark, place }) => {
    if ((mark !== "full" && mark !== "half") || !place) return { mark };
    const key = JSON.stringify([place.wiki, place.relPath, place.heading, place.sentence, place.nth ?? 0]);
    const no = numbers.get(key) ?? numbers.size + 1;
    numbers.set(key, no);
    return { mark, no };
  });
}

/** The place a claim rests on, as its card shows it: no markdown in any text. */
export interface ShownPlace extends WhichPlace {
  wiki: string;
  relPath: string;
  title: string;
  /** "" when the place stands above the page's first heading. */
  heading: string;
  around: TextAround;
  row?: TableCells;
  missing: string[];
  /** The page's fingerprint when the answer was checked. */
  hash?: string;
}

/** What stands on a claim's card. */
export interface ShownClaim {
  text: string;
  place?: ShownPlace;
}

/** One per claim, in the order of {@link shownMarks}. */
export function shownClaims(claims: readonly Pick<CheckedClaim, "text" | "place">[]): ShownClaim[] {
  return claims.map(({ text, place }) => {
    if (!place) return { text };
    const { wiki, relPath, title, heading, around, row, missing, nth, of, hash } = place;
    const plain = (cells: readonly string[]) => cells.map((c) => plainText(c));
    return {
      text,
      place: { wiki, relPath, title, heading: plainText(heading), around, ...(row ? { row: { columns: plain(row.columns), cells: plain(row.cells) } } : {}), missing, ...(of ? { nth, of } : {}), ...(hash ? { hash } : {}) },
    };
  });
}

export interface RunningSourceCheck {
  since: number;
  step?: CheckStep;
}

export interface ShownSourceCheck {
  /** `none`: never made, cut off by a restart, not stored, or made of other claims than the answer has now. */
  state: "running" | "done" | "failed" | "left-out" | "none";
  reason?: string;
  /** One per claim, in the answer's order. */
  marks?: ShownMark[];
  /** One per claim, beside `marks`. */
  claims?: ShownClaim[];
  /** How long ago a running check began. A length, because the page's clock can differ. */
  elapsedMs?: number;
  /** The step a running check is at. */
  step?: CheckStep;
}

/** The marks belong to the claims they were made for: with other claims, there are none. */
export function shownCheck(stored: StoredMarks | undefined, content: string): ShownSourceCheck {
  if (!stored) return { state: "none" };
  if (stored.state !== "done") return { state: stored.state === "failed" ? "failed" : "left-out", ...(stored.reason ? { reason: stored.reason } : {}) };
  const claims = answerClaims(content);
  if (claims.length !== stored.claims.length || claims.some((c, i) => c.text !== stored.claims[i]!.text)) return { state: "none" };
  // Such a row is from before a first reply with nothing usable counted as a failed check.
  if (claims.length && stored.claims.every((c) => c.mark === "unchecked")) return { state: "failed", reason: "first_call" };
  const made = stored.claims as Pick<CheckedClaim, "text" | "mark" | "place">[];
  return { state: "done", marks: shownMarks(made), claims: shownClaims(made) };
}

/**
 * The checks of `answers`, all owned by `userId`. `runningCheck` gives a check that
 * still runs; it is read before the table, or a check that ends in between is in neither.
 * Null when the table could not be read: that is not the same as "no check".
 */
export async function shownChecks(
  userId: string,
  answers: readonly { id: string; content: string }[],
  runningCheck: (messageId: string) => RunningSourceCheck | undefined,
): Promise<Map<string, ShownSourceCheck> | null> {
  const running = new Map(answers.map((a) => [a.id, runningCheck(a.id)]));
  // A thread must open also when its marks cannot be read.
  const stored = await getAnswerSourceMarks(userId, answers.map((a) => a.id)).catch((err) => {
    log.error("Source checks not read: {error}", { userId, error: loggedError(err) });
    return null;
  });
  if (!stored) return null;
  return new Map(answers.map(({ id, content }) => {
    const now = running.get(id);
    if (now && !stored.has(id)) return [id, { state: "running", elapsedMs: Math.max(0, Date.now() - now.since), ...(now.step ? { step: now.step } : {}) }];
    return [id, shownCheck(stored.get(id), content)];
  }));
}
