/** When a summary was saved, and which documents are copies of the same video. Pure. */

const YOUTUBE_ID = /(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/;
const TWO_DAYS_MS = 2 * 86_400_000;

/** Equal for two copies of the same video: its YouTube id, however the url is written, else the url. */
export function copyKeyOf(url: string | null | undefined): string | null {
  return url ? (YOUTUBE_ID.exec(url)?.[1] ?? url) : null;
}

export interface SavedAtFacts {
  /** The document's `date`, a day. */
  date: string | null;
  /** The date is the source's own, not the day it was saved (Anthropic posts). */
  dateIsSources: boolean;
  modifiedTime: string;
  /** The first capture prompt about the same video or page. */
  firstPromptAt: number | null;
  /** When the document's candidate row says it was summarized. */
  candidateAt: number | null;
  now: number;
}

/**
 * Epoch ms. The first capture prompt when there is one. Without: the candidate's
 * time, else the time of the file when it was written on the document's own day
 * and is read within a day of it, else the start of that day.
 * A prompt two days or more past the document's day is a re-run of an older save.
 */
export function savedAtOf(f: SavedAtFacts): number {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(f.date ?? "")?.[0];
  const dayStart = day ? localTime(`${day}T00:00:00`) : null;
  if (f.firstPromptAt !== null && (f.dateIsSources || dayStart === null || f.firstPromptAt < dayStart + TWO_DAYS_MS)) return f.firstPromptAt;
  if (f.candidateAt !== null) return f.candidateAt;
  const modified = localTime(f.modifiedTime);
  if (dayStart === null) return modified ?? f.now;
  if (modified !== null && f.modifiedTime.startsWith(day!) && f.now < dayStart + TWO_DAYS_MS) return modified;
  return dayStart;
}

/** huginn writes its times without a zone, in the clock of the machine it shares with muninn. */
function localTime(text: string): number | null {
  const at = new Date(text.slice(0, 19)).getTime();
  return Number.isNaN(at) ? null : at;
}
