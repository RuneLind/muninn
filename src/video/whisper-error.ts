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
const MAX_CAUSE_LINES = 5;
const MAX_CAUSE_LINE_CHARS = 300;

export function whisperFailureDetail(stderr: string, tailChars = 500): string {
  const tail = stderr.slice(-tailChars);
  const tailLines = new Set(tail.split("\n").map((l) => l.trim()));
  // A repeated line counts where it last appears: whisper inits the GPU
  // backend more than once, so the same error can print early and again near
  // the abort.
  const matches = new Set<string>();
  for (const raw of stderr.split("\n")) {
    const l = raw.trim();
    if (!l || !CAUSE_LINE.test(l) || FRAME_LINE.test(l) || tailLines.has(l)) continue;
    matches.delete(l);
    matches.add(l);
  }
  // Over the cap: the first line (an early root cause) and the last four (the
  // summary sits closest to the abort, after any per-line diagnostics).
  const all = [...matches];
  const kept = all.length > MAX_CAUSE_LINES ? [all[0]!, ...all.slice(-(MAX_CAUSE_LINES - 1))] : all;
  const cause = kept.map((l) => l.slice(0, MAX_CAUSE_LINE_CHARS));
  return cause.length ? `${cause.join("\n")}\n…\n${tail}` : tail;
}
