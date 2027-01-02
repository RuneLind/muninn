/** When a summary was saved, and which documents are copies of the same video. Pure. */
import { youTubeVideoId } from "../../anthropic/link-enrichment.ts";

const DAY_MS = 86_400_000;

/** Equal for two copies of the same video: its YouTube id, however the url is written, else the url. */
export function copyKeyOf(url: string | null | undefined): string | null {
  return url ? (youTubeVideoId(url) ?? url) : null;
}

/** The day a `date` names, yyyy-mm-dd. */
export const dayOf = (date: string | null): string | null => /^\d{4}-\d{2}-\d{2}/.exec(date ?? "")?.[0] ?? null;

export interface SavedAtFacts {
  /** The document's `date`, a UTC day. */
  date: string | null;
  /** The date is the source's own, not the day it was saved (Anthropic posts). */
  dateIsSources: boolean;
  modifiedTime: string;
  /** Every capture prompt about the same video or page, the earliest first. */
  promptsAt: readonly number[];
  /** When the document's candidate row says it was summarized. */
  candidateAt: number | null;
  now: number;
}

/**
 * Epoch ms. The candidate's time when there is one, else the first capture prompt
 * that can be this save's: at most a day before or after the document's day, or,
 * where the day is the post's own, not before it. Without: the file's time when it
 * was written on that day and is read within a day of it, else the start of the
 * day on this machine's clock.
 */
export function savedAtOf(f: SavedAtFacts): number {
  if (f.candidateAt !== null) return f.candidateAt;
  const day = dayOf(f.date);
  const dayStart = day ? epochMs(`${day}T00:00:00Z`) : null;
  const canBeThisSave = (at: number) =>
    dayStart === null || (f.dateIsSources ? at >= dayStart : at >= dayStart - DAY_MS && at < dayStart + 2 * DAY_MS);
  const prompt = f.promptsAt.find(canBeThisSave);
  if (prompt !== undefined) return prompt;
  // huginn writes its times without a zone, in the clock of the machine it shares with muninn.
  const modified = epochMs(f.modifiedTime.slice(0, 19));
  if (dayStart === null) return modified ?? f.now;
  const thatDay = modified !== null && modified >= dayStart && modified < dayStart + DAY_MS;
  return thatDay && f.now < dayStart + 2 * DAY_MS ? modified : epochMs(`${day}T00:00:00`)!;
}

function epochMs(text: string): number | null {
  const at = new Date(text).getTime();
  return Number.isNaN(at) ? null : at;
}
