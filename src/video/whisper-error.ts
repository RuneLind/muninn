/**
 * The part of a failed whisper-cli's stderr worth putting in an error message.
 *
 * The tail alone is not enough: when whisper aborts (exit 134) the last 500
 * chars are a native backtrace, and the line that names the cause sits well
 * above it. 2026-12-16 the cause was `ggml_metal_init: error: failed to
 * initialize the Metal library`, visible only in the full stderr.
 */
const CAUSE_LINE = /\berror\b|GGML_ASSERT|failed/i;
/** A backtrace frame: `5   libwhisper.1.8.3.dylib   0x0000… symbol + 160`. */
const FRAME_LINE = /^\d+\s+\S+\s+0x[0-9a-f]+\s/i;
const MAX_CAUSE_LINES = 5;
const MAX_CAUSE_LINE_CHARS = 300;

export function whisperFailureDetail(stderr: string, tailChars = 500): string {
  const tail = stderr.slice(-tailChars);
  const cause = [
    ...new Set(
      stderr
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && CAUSE_LINE.test(l) && !FRAME_LINE.test(l) && !tail.includes(l)),
    ),
  ]
    .slice(0, MAX_CAUSE_LINES)
    .map((l) => l.slice(0, MAX_CAUSE_LINE_CHARS));
  return cause.length ? `${cause.join("\n")}\n…\n${tail}` : tail;
}
