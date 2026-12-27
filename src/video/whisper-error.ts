/**
 * The part of a failed whisper-cli's stderr worth putting in an error message.
 *
 * The tail alone is not enough: when whisper aborts (exit 134) the last 500
 * chars are a native backtrace, and the line that names the cause sits well
 * above it. 2026-12-16 the cause was `ggml_metal_init: error: failed to
 * initialize the Metal library`, visible only in the full stderr.
 *
 * Every distinct cause line goes in front of the tail, in the order it first
 * appears. Only past MAX_CAUSE_LINES (a Metal shader compile failure, one
 * line per diagnostic, could get there) are the middle ones left out, with a
 * count; ggml's summary line comes last, so it stays in the kept last half. (A 5-line cap with a
 * rule for which lines win lost a different arrangement on each of three
 * review rounds of #996.)
 */
/** `failed` also covers ggml's asserts: `GGML_ASSERT(x) failed`. */
const CAUSE_LINE = /\berror\b|failed/i;
/** A macOS backtrace frame: `5   libwhisper.1.8.3.dylib   0x0000… symbol + 160`. */
const FRAME_LINE = /^\d+\s+\S+\s+0x[0-9a-f]+\s/i;
const MAX_CAUSE_LINES = 20;
const MAX_CAUSE_LINE_CHARS = 300;

export function whisperFailureDetail(stderr: string, tailChars = 500): string {
  const tail = stderr.slice(-tailChars);
  const tailLines = new Set(tail.split("\n").map((l) => l.trim()));
  const distinct = [
    ...new Set(
      stderr
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && CAUSE_LINE.test(l) && !FRAME_LINE.test(l) && !tailLines.has(l)),
    ),
  ].map((l) => l.slice(0, MAX_CAUSE_LINE_CHARS));
  const half = MAX_CAUSE_LINES / 2;
  const cause =
    distinct.length > MAX_CAUSE_LINES
      ? [
          ...distinct.slice(0, half),
          `[${distinct.length - MAX_CAUSE_LINES} more error lines left out]`,
          ...distinct.slice(-half),
        ]
      : distinct;
  return cause.length ? `${cause.join("\n")}\n…\n${tail}` : tail;
}
