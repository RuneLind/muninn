/**
 * The part of a failed whisper-cli's stderr worth putting in an error message.
 *
 * The tail alone is not enough: when whisper aborts (exit 134) the last 500
 * chars are a native backtrace, and the line that names the cause sits well
 * above it. 2026-12-16 the cause was `ggml_metal_init: error: failed to
 * initialize the Metal library`, visible only in the full stderr.
 */
/** `failed` also covers ggml's asserts: `GGML_ASSERT(x) failed`. */
const CAUSE_LINE = /\berror\b|failed/i;
/** A macOS backtrace frame: `5   libwhisper.1.8.3.dylib   0x0000… symbol + 160`. */
const FRAME_LINE = /^\d+\s+\S+\s+0x[0-9a-f]+\s/i;
const KEEP_FIRST = 2;
const KEEP_LAST = 3;
const MAX_CAUSE_LINE_CHARS = 300;

export function whisperFailureDetail(stderr: string, tailChars = 500): string {
  const tail = stderr.slice(-tailChars);
  const tailLines = new Set(tail.split("\n").map((l) => l.trim()));
  // Distinct cause lines in order of first appearance, with where each last appears.
  const lastSeen = new Map<string, number>();
  stderr.split("\n").forEach((raw, i) => {
    const l = raw.trim();
    if (l && CAUSE_LINE.test(l) && !FRAME_LINE.test(l) && !tailLines.has(l)) lastSeen.set(l, i);
  });
  const distinct = [...lastSeen.keys()];
  // The contract: keep the first 2 distinct lines (an early root cause) and
  // the 3 whose last appearance is latest (the summary sits closest to the
  // abort, and a repeated line counts where it last appears).
  const byLast = [...distinct].sort((x, y) => lastSeen.get(x)! - lastSeen.get(y)!);
  const keep = new Set([...distinct.slice(0, KEEP_FIRST), ...byLast.slice(-KEEP_LAST)]);
  const cause: string[] = [];
  let skipped = false;
  for (const l of distinct) {
    if (!keep.has(l)) {
      skipped = true;
      continue;
    }
    if (skipped && cause.length) cause.push("…");
    skipped = false;
    cause.push(l.slice(0, MAX_CAUSE_LINE_CHARS));
  }
  return cause.length ? `${cause.join("\n")}\n…\n${tail}` : tail;
}
