/** What the chat page is told about the check of an answer, live and by a thread read. */
import { getAnswerSourceMarks, type StoredMarks } from "../db/answer-source-checks.ts";
import { answerClaims } from "../web/answer-html.ts";
import { getLog } from "../logging.ts";
import type { CheckedClaim, ClaimMark } from "./check.ts";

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
    const key = JSON.stringify([place.wiki, place.relPath, place.heading, place.sentence]);
    const no = numbers.get(key) ?? numbers.size + 1;
    numbers.set(key, no);
    return { mark, no };
  });
}

export interface ShownSourceCheck {
  /** `none`: never made, cut off by a restart, not stored, or made of other claims than the answer has now. */
  state: "running" | "done" | "failed" | "left-out" | "none";
  reason?: string;
  /** One per claim, in the answer's order. */
  marks?: ShownMark[];
  /** How long ago a running check began. A length, because the page's clock can differ. */
  elapsedMs?: number;
}

/** The marks belong to the claims they were made for: with other claims, there are none. */
export function shownCheck(stored: StoredMarks | undefined, content: string): ShownSourceCheck {
  if (!stored) return { state: "none" };
  if (stored.state !== "done") return { state: stored.state === "failed" ? "failed" : "left-out", ...(stored.reason ? { reason: stored.reason } : {}) };
  const claims = answerClaims(content);
  if (claims.length !== stored.claims.length || claims.some((c, i) => c.text !== stored.claims[i]!.text)) return { state: "none" };
  return { state: "done", marks: shownMarks(stored.claims as Pick<CheckedClaim, "mark" | "place">[]) };
}

/**
 * The checks of `answers`, all owned by `userId`. `runningSince` gives when a check that
 * still runs began; it is read before the table, or a check that ends in between is in neither.
 * Null when the table could not be read: that is not the same as "no check".
 */
export async function shownChecks(
  userId: string,
  answers: readonly { id: string; content: string }[],
  runningSince: (messageId: string) => number | undefined,
): Promise<Map<string, ShownSourceCheck> | null> {
  const running = new Map(answers.map((a) => [a.id, runningSince(a.id)]));
  // A thread must open also when its marks cannot be read.
  const stored = await getAnswerSourceMarks(userId, answers.map((a) => a.id)).catch((err) => {
    log.error("Source checks not read: {error}", { userId, error: err instanceof Error ? err.message : String(err) });
    return null;
  });
  if (!stored) return null;
  return new Map(answers.map(({ id, content }) => {
    const since = running.get(id);
    if (since !== undefined && !stored.has(id)) return [id, { state: "running", elapsedMs: Math.max(0, Date.now() - since) }];
    return [id, shownCheck(stored.get(id), content)];
  }));
}
