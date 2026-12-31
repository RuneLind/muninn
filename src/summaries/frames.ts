/**
 * Slides in a capture summary — the SOURCE-NEUTRAL half.
 *
 * One frame every `frameBudgetFor(duration)` ticks of a video, read by the
 * model and quoted INLINE in the summary as
 * `![Slide at HH:MM:SS](/api/frames/<source>/<id>/<sec>.jpg)`. Vimeo pulls its
 * ticks out of a DASH manifest (`src/vimeo/frames.ts`); YouTube downloads the
 * whole file with yt-dlp and uses {@link extractCadenceFramesFromFile}
 * (`src/youtube/frames.ts` is its own pure half — the probe that gives it a
 * duration, the video-only format selector, the transcript rules). Everything
 * either of them does with a URL, a path, the served root or the summary text
 * is here.
 *
 * Three contracts this module lives by:
 *
 * **The id gate is an invariant of the SEAM, not of the route.** Every function
 * that turns an id into a path, a pattern or a filesystem operation refuses an
 * id that fails its `source.idRe` — a builder ({@link frameUrlPath},
 * {@link framesPromptSection}) by THROWING, since there is no honest address to
 * return for a non-address, and a reader or writer over untrusted input
 * ({@link referencedFrameSeconds}, {@link keepReferencedFrames},
 * {@link removeKeptFrames}) by refusing to match or touch anything and saying
 * so. The route's charset gates are a second line, not the first: before this
 * module `referencedFrameSeconds` interpolated the id RAW into a `RegExp` and
 * only `removeKeptFrames` gated at all. No id reaches a pattern at all now —
 * {@link frameAddressRegExp} matches the ADDRESS SHAPE and
 * {@link parseFrameAddress} hands back the id it found, which the caller
 * compares — so the gate and the match are independent by construction rather
 * than by an escape.
 *
 * **The file name IS the integer second.** `<tick>.jpg`, no padding — the route
 * serves exactly that spelling, so `047.jpg` is an address that 404s and a
 * summary quoting it is treated as quoting nothing ({@link FRAME_FILE_RE},
 * and the canonical-spelling check in {@link referencedFrameSeconds}). Every
 * path {@link extractCadenceFramesFromFile} produces satisfies that shape by
 * construction; ticks are distinct integers, so no two frames collide.
 *
 * **The dependency direction is one-way.** This module owns every
 * source-neutral symbol — the helpers above plus {@link FRAME_FILE_RE},
 * {@link CAPTURE_FRAME_HEIGHT}, {@link FRAME_FFMPEG_TIMEOUT_MS},
 * {@link framesTimeoutFor} and the ffmpeg grab — and never imports a vertical.
 * `src/vimeo/frames.ts` keeps only its manifest-shaped `extractCadenceFrames`
 * (and `VIMEO_FRAME_HEIGHT`, an alias of the height constant here), and imports
 * the rest from here. A second copy of a timeout constant next door is
 * exactly the two-literals failure `src/video/media.ts` documents for the frame
 * budget, where a raised ceiling stayed inert behind a second literal.
 *
 * Where frames live: extraction writes into the job's frames dir,
 * `<workDir>/frames` (which the model reads through a `{ read: [framesDir] }`
 * tool surface); after the summary is written, only the frames the
 * summary REFERENCES are copied to `~/.muninn/frames/<source>/<id>/<sec>.jpg`
 * ({@link keepReferencedFrames}) — that is what `GET /api/frames/...` serves
 * (`src/dashboard/routes/frames-routes.ts`) — and the work dir is deleted with
 * the rest. **The slides have exactly TWO writers**, and both matter to the
 * route's containment guarantee: {@link migrateLegacyVimeoFramesRoot}, which
 * moves an arbitrary pre-existing tree in ONCE at startup (and refuses a
 * SYMLINKED legacy root for exactly that reason), and `keepReferencedFrames`
 * from then on, which writes plain files it copied itself. Beside the slides lie
 * their text, `text.json` (`slide-text.ts`), and what each one shows,
 * `about.json` (`slide-notes.ts`). The route serves neither.
 */

import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { copyFile, lstat, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { getLog } from "../logging.ts";
import { inProtectedRegion, markdownCodeRegions } from "../format/markdown-ast.ts";
import { frameBudgetFor } from "../video/media.ts";
import { escapeRegExp } from "../utils/escape-regexp.ts";
import { notifyFramesKept } from "./frames-kept.ts";

const log = getLog("summaries", "frames");

/** The capture verticals that keep frames. One path segment each. */
export type FrameSourceName = "vimeo" | "youtube";

/**
 * What the seam needs to know about a vertical: its name (the path segment and
 * the directory under the root) and the CHARSET of its video ids, which is the
 * gate every helper here applies.
 */
export interface FrameSource {
  readonly name: FrameSourceName;
  /** The whole id, anchored. Never carries `g` — these regexes are re-tested. */
  readonly idRe: RegExp;
  /**
   * A path prefix documents written BEFORE the seam quote their frames by,
   * still served by an alias route. `referencedFrameSeconds` accepts it beside
   * the current shape, so a re-run over old markdown keeps its frames.
   */
  readonly legacyUrlPrefix?: string;
}

/** Vimeo ids are digits, and a leading zero is a second key for one video (`src/vimeo/url.ts`). */
export const VIMEO_FRAME_SOURCE: FrameSource = {
  name: "vimeo",
  idRe: /^\d{1,20}$/,
  // Every Vimeo document ingested before the seam quotes this prefix.
  legacyUrlPrefix: "/api/vimeo/frames/",
};

/** A YouTube video id is 11 characters of the URL-safe base64 alphabet. */
export const YOUTUBE_FRAME_SOURCE: FrameSource = {
  name: "youtube",
  idRe: /^[A-Za-z0-9_-]{11}$/,
};

export const FRAME_SOURCES: readonly FrameSource[] = [VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE];

/** The source with this name, or undefined — the route's default-deny lookup. */
export function frameSourceByName(name: string): FrameSource | undefined {
  return FRAME_SOURCES.find((s) => s.name === name);
}

/** The most slides a summary may quote inline — past this it stops being a summary. */
export const MAX_INLINE_SLIDES = 8;

/**
 * A vertical's own rules for how many frames a summary may quote and how it is
 * told to quote them — the OPT-IN half of {@link framesPromptSection}.
 *
 * The default (no policy) is the wording every caller has always had, so Vimeo
 * — the only other caller of {@link framesPromptSection}; TikTok builds its own
 * frame prompt and never reaches here — is byte-identical without one. YouTube
 * opts in (`src/summaries/visual-detail.ts`), because its Selected/Detailed
 * choice is two different rubrics over the same frame list.
 *
 * `rules` is the paragraph that replaces the default one, spelled by the policy
 * rather than assembled here: a policy that stated its caps in prose and handed
 * over different numbers would be two sources of truth for one bound. The caps
 * ride along so the DETERMINISTIC pass that trims the model's answer reads the
 * same object the prompt was built from.
 */
export interface FramesPromptPolicy {
  /** Most frames quoted INLINE. Never above {@link MAX_INLINE_SLIDES}. */
  readonly maxInline: number;
  /** Most DISTINCT frames in the whole summary, an appendix included. */
  readonly maxTotal: number;
  /** The rules paragraph, already carrying both caps and the address shape. */
  readonly rules: string;
}

/**
 * The markdown a summary quotes a frame by, with `<sec>` left as a placeholder
 * — the ONE spelling of that line, shared by the default prompt section and by
 * every policy's rules, so a policy can never teach the model a second address
 * shape. Built from {@link frameUrlPath}, i.e. from the route's own layout.
 */
export function frameQuoteTemplate(source: FrameSource, id: string): string {
  return `![Slide at HH:MM:SS](${frameUrlPath(source, id, 0).replace(/0\.jpg$/, "<sec>.jpg")})`;
}

/**
 * The height every vertical's frames are scaled to.
 *
 * 720p: a slide's text is legible there, and 1080p is ~1.6× the bytes and
 * ~2.25× the image tokens for the same picture. {@link ffmpegFrameArgs}' filter
 * is `min(height, ih)`, so a source SHORTER than this is never upscaled.
 *
 * It lives here, with the extractor that applies it, rather than once per
 * vertical — a per-vertical copy is the two-literals shape `src/video/media.ts`
 * documents for the frame budget, where a raised ceiling stayed inert behind
 * the second literal.
 */
export const CAPTURE_FRAME_HEIGHT = 720;

/** One ffmpeg run per frame; a seek + one decoded frame is well under a second. */
export const FRAME_FFMPEG_TIMEOUT_MS = 15_000;

/** The route's charset for the file segment it serves. The name IS the integer second. */
export const FRAME_FILE_RE = /^\d{1,6}\.jpg$/;

/**
 * The longest video {@link cadenceTimes} will lay a cadence over, in seconds.
 *
 * Derived from {@link FRAME_FILE_RE}, not chosen: the file name IS the integer
 * second, that pattern accepts six digits, so this is the largest duration that
 * is itself a servable second — and every tick is strictly smaller than the
 * duration, so all of them fit by construction. Past it the ticks really do
 * leave the charset (measured: the last tick reaches seven digits at a duration
 * of 1 008 404), and a capture would spend a whole frame budget of ffmpeg runs
 * and image reads on frames no summary can quote, silently. 999 999 s is 11.6
 * days, well past any caller's own cap — Vimeo's is 3 h — so this binds only on
 * a duration that came back wrong.
 */
export const FRAME_MAX_DURATION_SEC = 999_999;

export interface CaptureFrame {
  /** Absolute path of the JPEG (inside the work dir while the job runs). */
  readonly path: string;
  /** The cadence time this frame was taken at, whole seconds — also its file name. */
  readonly tSeconds: number;
  /**
   * One clause about what this frame IS, appended to its line in
   * {@link framesPromptSection}'s list — `<category>: <reason>` where a
   * selection pass produced one.
   *
   * Optional and absent everywhere but the YouTube dense path, so every other
   * vertical's prompt is byte-identical. It exists because that pass has already
   * read the frame and decided why it is worth reading again, and handing the
   * summary call a bare list of paths threw that answer away.
   */
  readonly note?: string;
}

/** Thrown when an id that cannot be part of an address is asked to become one. */
export class FrameIdError extends Error {
  constructor(source: FrameSource, id: string) {
    super(`Not a ${source.name} video id: ${JSON.stringify(id)}`);
    this.name = "FrameIdError";
  }
}

/** Whether this id may be used as a path segment and a pattern for this source. */
export function isFrameId(source: FrameSource, id: string): boolean {
  return source.idRe.test(id);
}

/** The gate the BUILDERS apply: there is no honest address for a non-address. */
export function assertFrameId(source: FrameSource, id: string): void {
  if (!isFrameId(source, id)) throw new FrameIdError(source, id);
}

/** Where kept frames are served from. `~/.muninn/frames`, beside `agent-cwd`. */
export function framesRootDir(): string {
  return join(homedir(), ".muninn", "frames");
}

/**
 * `<root>/<source>/<id>` — the ONE spelling of the layout. Every site that
 * needs a video's directory goes through this: {@link keepReferencedFrames},
 * {@link removeKeptFrames} and the route (`frames-routes.ts`, which resolves
 * the file segment against it). Spelled inline at each, the layout was three
 * literals a rename would have to find.
 */
export function frameDirFor(source: FrameSource, id: string, root: string = framesRootDir()): string {
  assertFrameId(source, id);
  return join(root, source.name, id);
}

/**
 * The cadence: `frameBudgetFor(duration)` frames (the TikTok/X budget — ~40 s
 * spacing, ceiling 60 at 40 min, spacing growing again past that), at the
 * MIDPOINTS of equal slices rather than the slice starts, so the first frame is
 * not the title card at t=0 and the last is not the applause. Whole seconds,
 * since the second IS the frame's file name and the route's path segment.
 * Pure.
 *
 * A duration that is not a measurement — non-finite — or past
 * {@link FRAME_MAX_DURATION_SEC} THROWS rather than returning ticks: the one
 * production caller today (the Vimeo summarizer) degrades a thrown frame pass
 * to a warn plus a transcript-only capture, and a caller of
 * {@link extractCadenceFramesFromFile} must do the same, since returning ticks
 * would spend the whole budget on frames the route cannot address. A vertical
 * that takes its duration from an external probe (yt-dlp, oEmbed) has no cap
 * of its own.
 */
export function cadenceTimes(durationSec: number): number[] {
  if (!Number.isFinite(durationSec) || durationSec > FRAME_MAX_DURATION_SEC) {
    throw new Error(`Not a usable video duration for a frame cadence: ${durationSec}s`);
  }
  if (durationSec <= 0) return [];
  const n = frameBudgetFor(durationSec);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = Math.floor(((i + 0.5) * durationSec) / n);
    if (out.length === 0 || t !== out[out.length - 1]) out.push(t);
  }
  return out;
}

/** `HH:MM:SS` for the frame list — the same spelling the transcript's window headings use. */
export function formatHms(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

/** The URL path the summary quotes a frame by, and the route serves it at. */
export function frameUrlPath(source: FrameSource, id: string, tSeconds: number): string {
  assertFrameId(source, id);
  return `/api/frames/${source.name}/${id}/${Math.floor(tSeconds)}.jpg`;
}

/**
 * The `t=HH:MM:SS <path>` list handed to the model, plus the one rule the TikTok
 * prompt does not need: a slide is quoted as an image IN PLACE, by the exact
 * path shape the route serves, only where it adds something, at most
 * {@link MAX_INLINE_SLIDES} times.
 *
 * **No frames ⇒ `""`, BEFORE the id is looked at.** A frames-off capture builds
 * no address, so there is nothing for the gate to refuse — and the gate is
 * narrower than the verticals' own id rules (`src/vimeo/url.ts` accepts any
 * `/^[1-9]\d*$/`, this seam caps at 20 digits), so asserting first turned a
 * capture that would have succeeded into a throw at prompt assembly.
 *
 * The spacing it states is DERIVED from the frames it was handed — the median
 * gap — because the cadence is not a constant: `frameBudgetFor` gives 30 frames
 * over a 10-minute talk (20 s apart) and 60 over a 3-hour one (180 s apart), so
 * a fixed "~40 s" was wrong at both ends.
 *
 * **`policy` is opt-in and changes only the rules paragraph.** Called without
 * one — Vimeo, and every existing caller — the section is byte-identical to the
 * one that shipped before policies existed; a test pins that. A policy may not
 * raise the inline cap: {@link MAX_INLINE_SLIDES} is the seam's bound, and a
 * vertical asking for more is a THROW rather than a summary that is a slide
 * deck.
 *
 * **`opts.cadence: false` drops the spacing clause**, for a caller whose frame
 * list is not a cadence. Every CAPTURE hands over frames laid down by one — so
 * the median gap really is "one every ~N s" — but the capture RE-RUN lists
 * whatever the previous summary happened to QUOTE, where two surviving frames
 * 30 s and 900 s apart would tell the model the talk is sampled every ~870 s.
 * A fabricated number the model then reasons from. Omitted, not zeroed: the
 * honest answer is that this list has no cadence. Called without `opts` (or
 * with `cadence` unset) the section is byte-identical, which a test pins.
 */
export function framesPromptSection(
  source: FrameSource,
  id: string,
  frames: readonly CaptureFrame[],
  policy?: FramesPromptPolicy,
  opts?: { cadence?: boolean },
): string {
  if (frames.length === 0) return "";
  assertFrameId(source, id);
  if (policy && policy.maxInline > MAX_INLINE_SLIDES) {
    throw new Error(
      `A frames prompt policy may quote at most ${MAX_INLINE_SLIDES} frames inline, not ${policy.maxInline}`,
    );
  }
  const list = frames
    .map((f) => `t=${formatHms(f.tSeconds)} ${f.path}${f.note ? ` — ${f.note}` : ""}`)
    .join("\n");
  const spacing = opts?.cadence === false ? null : medianGapSec(frames);
  const cadence = spacing === null ? "" : `, one every ~${spacing} s of the talk`;
  const rules =
    policy?.rules ??
    `When a frame shows a slide that ADDS something the transcript did not say — a diagram, code, a table, ` +
      `a number, a definition on screen — quote it as an image IN PLACE in the summary, right where the point ` +
      `it illustrates is made, using EXACTLY this markdown and nothing else in the alt text:\n` +
      `${frameQuoteTemplate(source, id)}\n` +
      `where <sec> is the integer in that frame's file name (t=00:23:10 is the file 1390.jpg) and HH:MM:SS is ` +
      `its time. At most ${MAX_INLINE_SLIDES} slides in the whole summary; a speaker-only frame, a title card ` +
      `or a slide the transcript already states in full is not quoted. Never invent a path.`;
  return (
    `\n\nSlide frames${cadence} (read EVERY image below with the Read tool FIRST, ` +
    `batching many Read calls into one turn — never one frame per message):\n${list}\n\n${rules}`
  );
}

/**
 * The typical gap between consecutive frames, whole seconds — what the prompt
 * reports as the cadence. `null` for fewer than two frames, which have no gap:
 * one frame is a still, not a cadence, and stating one would be an invention.
 * The MEDIAN rather than the mean, because the ticks are floored midpoints and
 * a single rounding artefact must not move the number the model is told.
 */
function medianGapSec(frames: readonly CaptureFrame[]): number | null {
  if (frames.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < frames.length; i++) gaps.push(frames[i]!.tSeconds - frames[i - 1]!.tSeconds);
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const median = gaps.length % 2 === 0 ? (gaps[mid - 1]! + gaps[mid]!) / 2 : gaps[mid]!;
  return Math.max(1, Math.round(median));
}

/** Re-exported: its callers import it from here. */
export { escapeRegExp };

/**
 * The ONE pattern for "the summary POINTS AT a frames address", and the only
 * one any consumer may use.
 *
 * A markdown image or link whose target starts with `/api/frames/` — ANY
 * source, not just this one — or with this source's `legacyUrlPrefix`. Three
 * capture groups, so a caller can rewrite the target without re-parsing the
 * line: 1 is everything up to and including the opening `(`, 2 is the target
 * path VERBATIM, 3 is the optional markdown title and the closing `)`.
 *
 * It is wide on purpose, in the three directions the narrow `(…)`-only pattern
 * it replaces was blind in — every one of which was a real disagreement between
 * what the enforcement pass counted and what the copy served:
 *
 *  - **any file name**, not `<digits>.jpg`, so `047.jpg` and `slide.png` are
 *    FOUND and then refused by {@link parseFrameAddress} rather than being
 *    invisible. A quote nothing can serve has to be removable.
 *  - **any source**, so a YouTube summary quoting a Vimeo frame is found (and
 *    refused): that is a broken image in this document either way.
 *  - **the link form and an alt carrying `]`** — `[text](/api/frames/…)` and
 *    `![a]b](…)` are both quotes the copy would keep, so both must be quotes
 *    the caps apply to.
 *
 * The alt/label run excludes `[` so a match cannot start at an earlier,
 * unrelated `[label](target)` on the same line and swallow the prose between
 * them. Fresh `g` regex per call: these are reused with `exec`.
 */
export function frameAddressRegExp(source: FrameSource): RegExp {
  const prefixes = ["/api/frames/", ...(source.legacyUrlPrefix ? [source.legacyUrlPrefix] : [])];
  return new RegExp(
    `(!?\\[[^\\[\\n]*?\\]\\()((?:${prefixes.map(escapeRegExp).join("|")})[^)\\s]*)((?:[ \\t]+"[^"\\n]*")?\\))`,
    "g",
  );
}

/**
 * The video and whole second a frames path addresses for THIS source, or null
 * when it addresses nothing this capture could ever serve.
 *
 * The ONE canonical-address check, shared by everything that reads a quote —
 * {@link referencedFrameSeconds}, the enforcement pass and the export's
 * rewrite — so no two of them can disagree about what a servable reference is.
 * Null covers all four ways a quote is a broken promise: another source's
 * frames, a path that is not `<id>/<file>`, a file name outside
 * {@link FRAME_FILE_RE}, and a NON-CANONICAL spelling — the file is `47.jpg`
 * and the route serves exactly that, so `047.jpg` 404s and counting it would
 * report a frame the reader never gets.
 *
 * The ID is returned rather than checked: a caller that wants only its own
 * video compares it, and the export's discovery pass wants whichever id is
 * there. Neither is a charset gate — {@link isFrameId} is, and both callers
 * apply it.
 */
export function parseFrameAddress(path: string, source: FrameSource): { id: string; sec: number } | null {
  const current = `/api/frames/${source.name}/`;
  let tail: string | null = null;
  if (path.startsWith(current)) tail = path.slice(current.length);
  else if (source.legacyUrlPrefix && path.startsWith(source.legacyUrlPrefix)) {
    tail = path.slice(source.legacyUrlPrefix.length);
  }
  if (tail === null) return null;
  const parts = tail.split("/");
  if (parts.length !== 2) return null;
  const [id, file] = parts as [string, string];
  if (id === "" || !FRAME_FILE_RE.test(file)) return null;
  const digits = file.slice(0, -".jpg".length);
  if (String(Number(digits)) !== digits) return null;
  return { id, sec: Number(digits) };
}

/**
 * The whole seconds of every frame the summary quotes by this video's path —
 * what {@link keepReferencedFrames} copies out of the work dir. Pure;
 * duplicates collapsed; a path of another video is not this video's frame.
 *
 * BOTH spellings count: the current `/api/frames/<source>/<id>/` and, where the
 * source declares one, the `legacyUrlPrefix` documents written before the seam
 * quote. A re-run over old markdown that accepted only the new shape would keep
 * no frames at all.
 *
 * The id is gated AND escaped before it enters the pattern: gated because an id
 * outside the charset addresses nothing this route serves, escaped because a
 * pattern is not a place to find out.
 */
export function referencedFrameSeconds(summary: string, source: FrameSource, id: string): number[] {
  if (!isFrameId(source, id)) {
    log.warn("Not a {source} video id, so nothing is a reference to its frames: {id}", { source: source.name, id });
    return [];
  }
  const re = frameAddressRegExp(source);
  // A quote inside a fenced block or a backtick span is source text a reader
  // copies, not a picture the page shows — so it is not a frame to keep, and the
  // enforcement pass that decides what may be served skips it for the same
  // reason. The two answering differently is a JPEG served with nothing left
  // holding it.
  const code = markdownCodeRegions(summary);
  const out = new Set<number>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(summary)) !== null) {
    if (inProtectedRegion(m.index, code)) continue;
    const ref = parseFrameAddress(m[2]!, source);
    if (ref === null) {
      log.warn("The {source} summary of {id} quotes {path}, which is not a served address — not a reference", {
        source: source.name,
        id,
        path: m[2],
      });
      continue;
    }
    if (ref.id !== id) continue;
    out.add(ref.sec);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Copy the frames the summary references into the served root; everything
 * else stays in the work dir and dies with it. Returns the seconds kept — what
 * the caller then holds the TEXT to, dropping every reference not in the
 * answer. An id outside the source's charset keeps nothing and creates no
 * directory.
 *
 * **One frame's failure costs that frame and nothing else.** Each copy is its
 * own attempt: a reference to a frame that was never extracted (the model
 * invented a path) and a copy that throws (the work dir already swept, an
 * EACCES, a full disk) are both logged and SKIPPED, and the seconds either side
 * of it are still kept. Throwing on the first miss instead — which is what a
 * bare loop does — cost the whole capture its slides through the caller's
 * catch, and left every already-copied JPEG under the served root with no
 * reference left to serve it: an orphan the delete listener never hears about,
 * because it is keyed on a document that quotes nothing.
 *
 * `referenced` is the caller's own answer to "which seconds does this text
 * quote", for a caller that has already computed it — the YouTube vertical's
 * enforcement pass. Given one, the summary is not parsed again here, so the
 * pass that decided what may be served and the copy that serves it cannot
 * disagree. Without one the summary is parsed, which is every other caller.
 *
 * With at least one frame kept, {@link notifyFramesKept} tells who listens.
 */
export async function keepReferencedFrames(
  summary: string,
  source: FrameSource,
  id: string,
  frames: readonly CaptureFrame[],
  root: string = framesRootDir(),
  referenced?: readonly number[],
): Promise<number[]> {
  if (!isFrameId(source, id)) {
    log.warn("Not a {source} video id — no frames kept for {id}", { source: source.name, id });
    return [];
  }
  const wanted = referenced ?? referencedFrameSeconds(summary, source, id);
  if (wanted.length === 0) return [];
  const dir = frameDirFor(source, id, root);
  const bysecond = new Map(frames.map((f) => [f.tSeconds, f] as const));
  await mkdir(dir, { recursive: true });
  const kept: number[] = [];
  for (const sec of wanted) {
    const frame = bysecond.get(sec);
    if (!frame) {
      log.warn("The {source} summary of {id} quotes frame {sec}.jpg, which was never extracted — skipped", {
        source: source.name,
        id,
        sec,
      });
      continue;
    }
    try {
      await copyKeptFrame(frame.path, join(dir, `${sec}.jpg`));
    } catch (err) {
      log.warn("Could not keep frame {sec}.jpg of {source} {id} ({error}) — its reference is dropped instead", {
        source: source.name,
        id,
        sec,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    kept.push(sec);
  }
  if (kept.length > 0) notifyFramesKept({ source, id, root });
  return kept;
}

/**
 * What {@link keepReferencedFrames} does with ONE frame: copy it to the served
 * root, or — when it is already exactly there — leave it alone.
 *
 * **A frame already AT its destination is kept, not copied.** Every CAPTURE
 * hands frames over in a dying work dir, so source and destination always
 * differ there; the capture RE-RUN lists the frames the first capture already
 * kept, i.e. the root IS where they live and `src` IS `dest`. `copyFile(p, p)`
 * is measured harmless on macOS/Bun (resolves, file intact) and is unproven on
 * Linux — POSIX leaves a self-copy undefined and the plausible failure is a
 * truncate-then-write that destroys the only copy of the frame.
 *
 * **"The same path" is decided by `realpathSync` when both ends exist**, and by
 * a lexical {@link resolve} otherwise. `resolve` alone is a purely textual
 * answer: it normalizes `..` and `.` and nothing else, so a served root reached
 * through a symlink — the shape `wikiWriteQueueKey` exists for, and the shape
 * `/tmp` → `/private/tmp` gives every macOS temp dir — spells the same file two
 * ways and the guard misses. The fallback is not a degradation: `realpathSync`
 * throws for a path that does not exist, and a `dest` that does not exist yet
 * is the ordinary capture case, where the two are different files anyway.
 *
 * **A missing `src` is a copy failure, never "already in place"**: the
 * lexical fallback judges a missing file equal to itself, which kept the
 * reference of a frame a Delete had removed.
 *
 * Its own exported function, with the copy injectable, because the guard is
 * INVISIBLE from the filesystem on the platform this is developed on: without a
 * seam, a test of the same-path case passes whether the guard is there or not.
 */
export async function copyKeptFrame(
  src: string,
  dest: string,
  copy: (from: string, to: string) => Promise<void> = copyFile,
): Promise<void> {
  if (samePath(src, dest)) {
    // "Already in place" holds only for a frame that EXISTS. A missing one was
    // removed after the re-run listed it (a delete's frame cleanup still running
    // after its claim was released, or a frame removal); its reference must be
    // dropped, so it fails like any other copy.
    await stat(src);
    return;
  }
  await copy(src, dest);
}

/** `realpathSync` on both ends when both exist, else a lexical `resolve`. */
function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/**
 * Remove every kept frame of ONE video — the `/summaries` Delete's counterpart
 * to {@link keepReferencedFrames}. The id is charset-gated, so the video's own
 * path is always `<root>/<source>/<id>` and never anything a document's url
 * could steer. An id that fails the gate removes nothing, WARNS (the module docblock
 * promises a reader or writer says so, and a delete that silently removed
 * nothing is the one outcome nothing else in the process would report) and
 * returns false. A missing directory is not an error (a transcript-only capture
 * kept none) and is not warned about. Returns whether this call removed the
 * video's directory: of two deletes at once, one does.
 */
export async function removeKeptFrames(
  source: FrameSource,
  id: string,
  root: string = framesRootDir(),
): Promise<boolean> {
  if (!isFrameId(source, id)) {
    log.warn("Not a {source} video id — no frames removed for {id}", { source: source.name, id });
    return false;
  }
  const removed = await removeVideoFolder(frameDirFor(source, id, root));
  if (removed) log.info("Removed the kept frames of {source} video {id}", { source: source.name, id });
  return removed;
}

async function removeVideoFolder(dir: string): Promise<boolean> {
  const present = await stat(dir).then((s) => s.isDirectory(), () => false);
  if (!present) return false;
  // Moved aside first: a reader of the slides' text that writes into the folder
  // while it is emptied would leave it behind with only `text.json` in it.
  const gone = `${dir}.${randomUUID()}.removed`;
  try {
    await rename(dir, gone);
  } catch (err) {
    // Another delete of the same video was first.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  await rm(gone, { recursive: true, force: true });
  return true;
}

/** What {@link removeVideoFolder} names a folder it moves aside: `<id>.<uuid>.removed`. */
const MOVED_ASIDE_RE = /^([^.]+)\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.removed$/;

/**
 * Remove the folders that deletes moved aside and did not empty: muninn was
 * stopped halfway, or the removal failed. `src/index.ts` calls this once, before
 * the server takes requests, because such a folder may later be one that a
 * delete is emptying. Not on `nais`, as {@link framesRootMigrationRuns}. Never throws.
 */
export async function removeLeftFrameFolders(profile: string, root: string = framesRootDir()): Promise<void> {
  if (!framesRootMigrationRuns(profile)) return;
  for (const source of FRAME_SOURCES) await removeLeftFolders(source, root);
}

async function removeLeftFolders(source: FrameSource, root: string): Promise<void> {
  const dir = join(root, source.name);
  const warn = (name: string, err: unknown) =>
    log.warn("Could not remove what earlier deletes left in the {source} frames dir ({name}): {error}", {
      source: source.name,
      name,
      error: err instanceof Error ? err.message : String(err),
    });
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    // No folder: no capture of this source ever kept a frame.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") warn(".", err);
    return;
  }
  for (const name of names) {
    const id = MOVED_ASIDE_RE.exec(name)?.[1];
    if (id === undefined || !isFrameId(source, id)) continue;
    await rm(join(dir, name), { recursive: true, force: true }).catch((err) => warn(name, err));
  }
}

/**
 * Whether THIS SOURCE's half of the frames root holds anything at all. An
 * ABSENT directory is "no" (no capture of this source ever kept a frame); any
 * other read failure is "yes" with a warn, so a transient EMFILE/EACCES falls
 * through to the listing + removal rather than silently orphaning the frames of
 * a deleted document.
 *
 * Scoped to `<root>/<source>/` rather than the root: with two verticals sharing
 * it, a YouTube capture's kept frames would otherwise re-open the listing read
 * on every Vimeo delete.
 */
export async function framesRootHasEntries(
  source: FrameSource,
  root: string = framesRootDir(),
): Promise<boolean> {
  const dir = join(root, source.name);
  try {
    return (await readdir(dir)).length > 0;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    log.warn("Could not read the {source} frames dir {dir} ({code}) — assuming it has kept frames", {
      source: source.name,
      dir,
      code: (err as NodeJS.ErrnoException).code ?? "unknown",
    });
    return true;
  }
}

export interface RemoveFramesForDocumentDeps {
  /** Where kept frames live; default {@link framesRootDir}. */
  framesRoot?: string;
  /**
   * The video id behind a document id, when the fast path does not know it —
   * a huginn listing read in production. `null` when nothing resolves.
   */
  resolveVideoId: (documentId: string) => Promise<string | null>;
}

/**
 * Remove the kept frames of a DELETED document, for one source.
 *
 * Called from INSIDE a vertical's own single delete listener, never as a second
 * listener of its own: the Vimeo listener reads its recently-ingested map for
 * the video id and DELETES that entry first, so a second listener fanning out
 * in Set order would run the dedup one first, find nothing, and send every
 * delete down the fallback — orphaning the frames of any document huginn's
 * listing had already reindexed away.
 *
 * The fast path is therefore load-bearing: with a `knownId` nothing is looked
 * up at all. Without one, the frames dir is checked first (frames are off by
 * default, so most deletes have nothing to remove and must not cost a listing
 * read), then `resolveVideoId`. Best-effort throughout: a listing that is down
 * leaves the frames in place with a warn, and the document is gone either way.
 */
export async function removeKeptFramesForDocument(
  source: FrameSource,
  documentId: string,
  knownId: string | null,
  deps: RemoveFramesForDocumentDeps,
): Promise<void> {
  try {
    let id = knownId;
    if (id === null && !(await framesRootHasEntries(source, deps.framesRoot ?? framesRootDir()))) return;
    if (id === null) id = await deps.resolveVideoId(documentId);
    if (id === null) {
      log.info("{source} document {documentId} was deleted but no video id resolves for it — no frames to remove", {
        source: source.name,
        documentId,
      });
      return;
    }
    await removeKeptFrames(source, id, deps.framesRoot ?? framesRootDir());
  } catch (err) {
    log.warn("Removing the kept frames for deleted {source} document {documentId} failed: {error}", {
      source: source.name,
      documentId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 30 s + 3 s per frame — the whole-pass budget both extractors share.
 *
 * Generous for both shapes rather than derived from either — the earlier
 * "a segment fetch (~0.3 s) + one ffmpeg run" reading described only the Vimeo
 * path, and the FILE path does no fetching at all. Measured over 30 frames of a
 * 19-minute 720p video: 46 ms/frame cold and 44 ms warm through this module's
 * own extractor, and 63 ms/frame on a real 1280x720 capture. The Vimeo path
 * adds a ~370 KB segment fetch per NEW segment on top of the same ffmpeg run.
 * 3 s each therefore leaves both roughly fifty times their measured cost, which
 * is the point of a budget meant to fire only on a hang.
 */
export function framesTimeoutFor(frameCount: number): number {
  return 30_000 + 3_000 * Math.max(0, frameCount);
}

/** One frame out of `file` at `offsetSec`, scaled to at most `height`, as JPEG. */
export type GrabFrame = (file: string, offsetSec: number, outPath: string, height: number, timeoutMs?: number) => Promise<void>;

export interface ExtractFramesFromFileOptions {
  /** The tallest the frame may be; a shorter source is never upscaled. */
  height: number;
  /** Test seam for the frame grab; production spawns ffmpeg. */
  grabFrame?: GrabFrame;
  /** Whole-pass budget; default {@link framesTimeoutFor}. */
  timeoutMs?: number;
}

/**
 * One frame per cadence tick out of a LOCAL video file — the shape a vertical
 * that downloads the whole video uses, against Vimeo's per-segment shape.
 *
 * The seek is ABSOLUTE (the file starts at t=0), and fast: `-ss` before `-i` on
 * a local file seeks by index rather than decoding forward. A failure on ONE
 * frame fails the pass — a summary that quotes slide 23 but never saw slide 24
 * is a partial record presented as complete, and the caller degrades the WHOLE
 * capture to transcript-only with a warn, the TikTok precedent.
 *
 * Every produced path is `<outDir>/<integer>.jpg`, which is what
 * {@link FRAME_FILE_RE} accepts and {@link keepReferencedFrames} resolves; the
 * ticks are distinct integers by construction, so no two frames collide.
 */
export async function extractCadenceFramesFromFile(
  file: string,
  durationSec: number,
  outDir: string,
  opts: ExtractFramesFromFileOptions,
): Promise<CaptureFrame[]> {
  const times = cadenceTimes(durationSec);
  if (times.length === 0) return [];
  const grab = opts.grabFrame ?? ffmpegGrabFrame;
  const timeoutMs = opts.timeoutMs ?? framesTimeoutFor(times.length);
  const deadline = Date.now() + timeoutMs;
  await mkdir(outDir, { recursive: true });
  const frames: CaptureFrame[] = [];
  for (const t of times) {
    if (Date.now() >= deadline) {
      throw new Error(`Frame extraction timed out after ${timeoutMs}ms (${frames.length}/${times.length} frames)`);
    }
    const out = join(outDir, `${t}.jpg`);
    await grab(file, t, out, opts.height);
    frames.push({ path: out, tSeconds: t });
  }
  log.info("Extracted {n} cadence frames from {file}", { n: frames.length, file });
  return frames;
}

/**
 * The ffmpeg argv for one frame grab. Pure and exported so the argv itself is
 * asserted rather than an ffmpeg run.
 *
 * `min(<height>\,ih)` — the comma ESCAPED, because a bare one separates filters
 * in a filtergraph — is what stops a shorter source being upscaled: a 360p
 * rendition scaled to 720 is the same picture with twice the bytes and twice
 * the image tokens. `-ss` before `-i` is the fast seek.
 *
 * Two things it refuses to build, both because ffmpeg would accept them:
 * a height that is not a positive integer becomes `min(NaN\,ih)`, which is not
 * a parse error but a filter that quietly yields nothing, one frame at a time;
 * and a RELATIVE input path is resolved, so a file named `-crf.mp4` reaches
 * ffmpeg as the input rather than as an option. Neither is reachable from
 * today's two callers (both pass a constant height and a path they joined
 * themselves) — this is the argv builder, and the argv is where it is checkable.
 */
export function ffmpegFrameArgs(file: string, offsetSec: number, outPath: string, height: number): string[] {
  if (!Number.isInteger(height) || height <= 0) {
    throw new Error(`Frame height must be a positive integer, got ${height}`);
  }
  return [
    "ffmpeg",
    "-v",
    "error",
    "-y",
    "-ss",
    offsetSec.toFixed(2),
    "-i",
    resolve(file),
    "-frames:v",
    "1",
    "-vf",
    `scale=-2:min(${height}\\,ih),format=yuvj420p`,
    "-q:v",
    "3",
    outPath,
  ];
}

/**
 * Wait for a spawned process, killing it and REJECTING if it runs past `ms` —
 * `runProc`'s shape in `src/video/media.ts`, over the minimum a fake process
 * needs so the timeout is drivable by a unit test.
 *
 * It rejects rather than letting the kill surface as an exit code, which is the
 * whole point: a killed ffmpeg exits 143, and the caller reported that as
 * `ffmpeg frame grab failed (exit 143)` — a crash, when what happened was a
 * hang. Naming the budget is also what makes the log say which budget to raise.
 */
export async function raceKill<T>(
  proc: { readonly exited: Promise<T>; kill: () => void },
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
  });
  try {
    return await Promise.race([proc.exited, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Spawn an ffmpeg argv, drain its stderr concurrently, and reject on a TIMEOUT
 * rather than letting the kill surface as an exit code.
 *
 * The one spelling of that loop for every capture vertical — it was written out
 * three times (here, and twice in the dense scan), each copy carrying the same
 * two non-obvious rules: the drain STARTS before the exit is awaited, because
 * awaiting `exited` behind a full stderr pipe deadlocks (the `runProc` fix) and
 * an ffmpeg writing hundreds of files can produce a lot of it; and the drain can
 * never reject the call on its own, since a killed process's partial stderr is
 * not the failure being reported.
 */
export async function runFfmpegQuiet(argv: string[], timeoutMs: number, label: string): Promise<void> {
  const proc = Bun.spawn(argv, { stdout: "ignore", stderr: "pipe", stdin: "ignore" });
  const stderrText = new Response(proc.stderr).text().catch(() => "");
  const exitCode = await raceKill(proc, timeoutMs, label);
  if (exitCode !== 0) {
    throw new Error(`${label} failed (exit ${exitCode}): ${(await stderrText).slice(-300)}`);
  }
}

/** One frame at `offsetSec` into `file`, scaled to at most `height`, as JPEG. A `timeoutMs` can only make its time shorter. */
export const ffmpegGrabFrame: GrabFrame = async (file, offsetSec, outPath, height, timeoutMs = Infinity) => {
  await runFfmpegQuiet(
    ffmpegFrameArgs(file, offsetSec, outPath, height),
    Math.min(timeoutMs, FRAME_FFMPEG_TIMEOUT_MS),
    "ffmpeg frame grab",
  );
  if (!(await Bun.file(outPath).exists())) {
    throw new Error(`ffmpeg wrote no frame at ${offsetSec.toFixed(2)}s of ${file}`);
  }
};

/** Where the Vimeo vertical kept frames before the seam. */
export const LEGACY_VIMEO_FRAMES_DIRNAME = "vimeo-frames";

export type FramesRootMigration =
  /** Move the old root in: it is there and its new place is not. */
  | "move"
  /** Nothing to do: no old root. */
  | "nothing"
  /** Both exist, or this profile does not migrate — leave both alone, loudly. */
  | "refuse";

/**
 * Whether this serving profile migrates at all. Its own function because
 * {@link migrateLegacyVimeoFramesRoot} asks it BEFORE it stats anything, so
 * that "nothing under `$HOME` is touched on a pod" is literally true rather
 * than true of the writes only; {@link decideFramesRootMigration} asks the same
 * question as its first branch, and a test pins the two answers to each other.
 */
export function framesRootMigrationRuns(profile: string): boolean {
  return profile !== "nais";
}

/**
 * Whether the one-time `~/.muninn/vimeo-frames` → `~/.muninn/frames/vimeo`
 * rename should run. Pure, so the states are pinned without a filesystem.
 *
 * Refusing when BOTH exist is the point: merging two roots is a decision this
 * has no basis for, and the alias serves the new one — so a warn naming both
 * beats a silent pick. On `nais` the capture verticals are not registered at
 * all, so there is nothing to migrate and nothing to write under `$HOME`.
 *
 * `legacyIsSymlink` is a fact of its own, and it is neither `oldExists` nor
 * "nothing to do": the probe is `lstat`, so a symlink is never a directory to
 * it — and `rename(2)` moves the LINK, which would leave a symlink AT the
 * served path pointing outside the root. The route's realpath containment then
 * 404s every kept frame while the log says "Moved".
 */
export function decideFramesRootMigration(input: {
  oldExists: boolean;
  newExists: boolean;
  legacyIsSymlink: boolean;
  profile: string;
}): FramesRootMigration {
  if (!framesRootMigrationRuns(input.profile)) return "refuse";
  if (input.legacyIsSymlink) return "refuse";
  if (!input.oldExists) return "nothing";
  if (input.newExists) return "refuse";
  return "move";
}

/**
 * Run that rename ONCE, at startup — never at module load and never at route
 * registration.
 *
 * Where it is called from matters, but not for the reason first stated here:
 * unit tests never load `src/index.ts` at all, while an e2e-spawned server DOES
 * run it, under the developer's real `$HOME`. What makes that safe is that the
 * move is idempotent and a no-op once done — the first run after this ships
 * moves the old root, and every run after that finds nothing to move. (The
 * route factory's `framesRoot` is a separate matter: it keeps a test's READS
 * and a delete's REMOVALS off the real root, and production has no override.)
 *
 * A no-op unless the OLD root exists and its new place does not, so a machine
 * that never ran the Vimeo vertical touches nothing. Log-and-continue on any
 * error: kept frames are a cache of pictures, and no capture may be blocked by
 * a failed move. Stated: rolling back to pre-seam code strands the frames under
 * the new name.
 */
export async function migrateLegacyVimeoFramesRoot(
  profile: string,
  opts: { legacyRoot?: string; framesRoot?: string } = {},
): Promise<FramesRootMigration> {
  const legacyRoot = opts.legacyRoot ?? join(homedir(), ".muninn", LEGACY_VIMEO_FRAMES_DIRNAME);
  const framesRoot = opts.framesRoot ?? framesRootDir();
  const target = join(framesRoot, VIMEO_FRAME_SOURCE.name);
  // The profile is asked FIRST, before either probe: on a pod nothing under
  // `$HOME` is touched at all, not even a stat. `decideFramesRootMigration`
  // answers "refuse" for such a profile whatever the probes would have said,
  // and a test pins that parity.
  if (!framesRootMigrationRuns(profile)) return "refuse";
  const [legacy, targetProbe] = await Promise.all([probeRoot(legacyRoot), probeRoot(target)]);
  // Anything already at the target — a directory, a link, a plain file —
  // means "taken": `rename` must never land on top of something this has no
  // basis to merge, and a plain file would fail it with ENOTDIR and the
  // generic warn instead of the remedy the refuse branch names.
  const newExists = targetProbe.exists;
  const decision = decideFramesRootMigration({
    oldExists: legacy.isDir,
    newExists,
    legacyIsSymlink: legacy.isSymlink,
    profile,
  });
  if (decision === "move") {
    try {
      await mkdir(framesRoot, { recursive: true });
      await rename(legacyRoot, target);
      log.info("Moved the kept Vimeo frames from {legacyRoot} to {target}", { legacyRoot, target });
    } catch (err) {
      log.warn("Could not move the kept Vimeo frames from {legacyRoot} to {target}: {error}", {
        legacyRoot,
        target,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } else if (decision === "refuse" && legacy.isSymlink) {
    log.warn(
      "{legacyRoot} is a symlink — leaving it alone; renaming it would move the LINK to {target} and every kept " +
        "frame would then 404, so copy its contents there by hand and remove the link",
      { legacyRoot, target },
    );
  } else if (decision === "refuse" && legacy.isDir && targetProbe.servesDir) {
    log.warn(
      "Both {legacyRoot} and {target} exist — leaving both alone; the alias serves {target}, so move or remove " +
        "{legacyRoot} by hand if it still holds frames a summary quotes",
      { legacyRoot, target },
    );
  } else if (decision === "refuse" && legacy.isDir && newExists) {
    // The target exists but does not resolve to a directory — a plain file,
    // a dangling symlink, or a symlink to a non-directory — so the route
    // serves NOTHING there (a symlink that resolves to a directory is served,
    // the route resolves both sides, and takes the "both exist" branch above).
    // The "both exist" remedy — which tells the operator the target is served
    // and the legacy root is disposable — would have them delete the only
    // real frames. The legacy root is the one to keep; the target is the one
    // to clear.
    log.warn(
      "{target} exists but is not a directory ({kind}) — leaving {legacyRoot} alone, it still holds the kept " +
        "frames and nothing is served until {target} is removed by hand and the next start moves them",
      { legacyRoot, target, kind: targetProbe.isSymlink ? "symlink" : "file" },
    );
  }
  return decision;
}

/**
 * What is at this path. `isDir`/`isSymlink` come from `lstat` — WITHOUT
 * following a link, because `rename` moves the link rather than the tree —
 * and `servesDir` is what the ROUTE would see: a directory, or a symlink that
 * `stat`s to one (the route's containment `realpath`s both sides, so such a
 * link serves normally). A dangling symlink, a symlink to a non-directory and
 * a plain file exist without serving.
 */
async function probeRoot(
  dir: string,
): Promise<{ isDir: boolean; isSymlink: boolean; exists: boolean; servesDir: boolean }> {
  // Any `lstat` failure reads as absent — ENOENT is the expected one, and an
  // EACCES on an unreadable `~/.muninn/frames` then decides "move", whose
  // `rename` fails under the generic "Could not move" warn. Accepted: an
  // unreadable home is not a state this can repair or name better.
  try {
    const st = await lstat(dir);
    const isDir = st.isDirectory();
    const isSymlink = st.isSymbolicLink();
    let servesDir = isDir;
    if (isSymlink) {
      try {
        servesDir = (await stat(dir)).isDirectory();
      } catch {
        servesDir = false;
      }
    }
    return { isDir, isSymlink, exists: true, servesDir };
  } catch {
    return { isDir: false, isSymlink: false, exists: false, servesDir: false };
  }
}
