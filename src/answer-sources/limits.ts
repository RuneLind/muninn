/** Imports nothing: the chat page's browser bundle reads this file too. */

/** The time both calls of a check have together, counted from when the answer came. */
export const SOURCE_CHECK_LIMIT_MS = 120_000;

/** At most this many claims are sent. The rest of a longer answer is «not checked». */
export const MAX_CHECKED_CLAIMS = 13;
