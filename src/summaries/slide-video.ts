/**
 * One video's kept slides in order, each with its name, what was said around
 * it and the heading in the summary whose part shows it. Only the slides must
 * be there, on this disk. A headline needs the slides' index; without one the
 * name is what `about.json` says of the slide. The other lookups do not wait for
 * the index, but the answer does. What was said, the sections, the author, the
 * length and some of the headlines need huginn's saved document, which is found
 * with the title.
 */
import { lstat } from "node:fs/promises";
import { plainText } from "../format/claims.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";
import { savedVideo, videoKey } from "../today/saves.ts";
import { frameAddressRegExp, frameDirFor, parseFrameAddress, referencedFrameSeconds, type FrameSource, type FrameSourceName } from "./frames.ts";
import { readerDurationSec } from "./reader-article.ts";
import { commonOn, describedName, slideName, wordsOf } from "./slide-name.ts";
import { loadSlideNotes } from "./slide-notes.ts";
import { buildSlideIndex, type SlideIndex } from "./slide-search.ts";
import { slideSeconds } from "./slide-text.ts";
import type { SlideVideos } from "./slide-videos.ts";
import type { WikiIndex, WikiPageMeta } from "../wiki/store.ts";
import { mapProseLines, splitTranscript } from "./transcript-split.ts";
import { VISUAL_REFERENCE_HEADING_RE } from "./visual-detail.ts";

const log = getLog("summaries", "slide-video");

const WAIT_MS = 2_000;
const NO_INDEX = buildSlideIndex([]);
/** The transcript is saved in pieces this long, each under its start time. */
const PIECE_SEC = 120;
const PIECE_RE = /^### \[(\d{1,2}):(\d{2}):(\d{2})\]\s*$/gm;
const SAID_BEFORE = 60;
const SAID_AFTER = 420;

export interface VideoSlide {
  second: number;
  /** "" when it has no headline that reads as one, and nobody said what it shows. */
  name: string;
  said: string | null;
  section: string | null;
}

export interface SlideVideoFacts {
  /** Null when nobody knows it. */
  title: string | null;
  author: string | null;
  /** `YYYY-MM-DD`. */
  date: string | null;
  /** In seconds. */
  length: number | null;
  /** The address of its wiki page. */
  page: string | null;
  url: string | undefined;
  slides: VideoSlide[];
}

/** The slides of the video a page is about. */
export interface PageSlides {
  src: FrameSourceName;
  id: string;
  seconds: number[];
  /** The page quotes one of them itself, so it has no row of them. */
  inText?: true;
}

export interface SavedDocument {
  text?: unknown;
  metadata?: Record<string, unknown>;
}

export interface SlideVideoDeps {
  framesRoot: string;
  slideIndex: () => Promise<SlideIndex>;
  /** Must keep the limit of two seconds itself: nothing else ends its wait. */
  slideVideos: (keys: Iterable<string>) => Promise<SlideVideos>;
  document: (source: FrameSource, docId: string, timeoutMs: number) => Promise<SavedDocument>;
  pageOf: (key: string) => Promise<string | null>;
  waitMs?: number;
}

/** The seconds of a video's kept slides. A folder that is a link holds none, as for the frames route. */
export async function keptSlides(source: FrameSource, id: string, root: string): Promise<number[]> {
  const dir = frameDirFor(source, id, root);
  const folder = await lstat(dir).catch(() => null);
  return folder?.isDirectory() ? slideSeconds(dir).catch(() => []) : [];
}

/** The slides of the video whose address is the page's own, or null. */
export async function pageSlides(url: string | undefined, markdown: string, root: string): Promise<PageSlides | null> {
  const video = savedVideo(url ?? "");
  if (!video) return null;
  const seconds = await keptSlides(video.source, video.id, root);
  if (!seconds.length) return null;
  return { src: video.source.name, id: video.id, seconds, ...(referencedFrameSeconds(markdown, video.source, video.id).length > 0 && { inText: true as const }) };
}

/** Null when no slides are kept of it. The caller has checked the id. */
export async function loadSlideVideo(source: FrameSource, id: string, deps: SlideVideoDeps): Promise<SlideVideoFacts | null> {
  const seconds = await keptSlides(source, id, deps.framesRoot);
  if (seconds.length === 0) return null;
  const key = `${source.name}/${id}`;
  const since = performance.now();
  const left = () => since + (deps.waitMs ?? WAIT_MS) - performance.now();
  const inTime = <T, E>(part: string, ask: () => Promise<T>, otherwise: E, ms = left()) => within(ms, part, ask, otherwise);
  // It has its own limit. The same one here would lose a title that comes at the last moment.
  const saved = inTime("the title", () => deps.slideVideos([key]), null, Infinity).then(async (videos) => {
    const facts = videos?.get(key);
    const docId = facts?.docId;
    const doc = docId ? await inTime("the saved document", () => deps.document(source, docId, Math.max(1, left())), null) : null;
    return { facts, doc };
  });
  const [{ facts, doc }, page, index, notes] = await Promise.all([
    saved,
    inTime("the wiki page", () => deps.pageOf(key), null),
    inTime("the names", deps.slideIndex, NO_INDEX),
    loadSlideNotes(source, id, deps.framesRoot),
  ]);

  const text = typeof doc?.text === "string" ? doc.text : "";
  const { body, transcript } = splitTranscript(text);
  const sections = sectionsOf(body, source, id);
  const length = readerDurationSec(doc?.metadata?.duration_sec);
  const said = saidAround(transcript ?? "", length);
  const { words, labels } = commonOn(index);
  const own = wordsOf(`${facts?.title ?? ""} ${text}`);
  const lines = new Map(index.videos.find((v) => v.source === source.name && v.id === id)?.slides.map((slide) => [slide.second, slide.lines]));
  const author = doc?.metadata?.author;
  return {
    title: facts?.title ?? null,
    author: facts?.author ?? (typeof author === "string" && author.trim() ? author.trim() : null),
    date: facts?.date ?? null,
    length: length > 0 ? length : null,
    page,
    url: facts?.url,
    slides: seconds.map((second) => ({
      second,
      name: slideName(lines.get(second) ?? [], (word) => words.has(word) || own.has(word), labels) || describedName(notes.get(second)?.about ?? ""),
      said: said(second),
      section: sections.get(second) ?? null,
    })),
  };
}

/** What `ask` gives, or `otherwise` when it fails or is not there in time. */
async function within<T, E>(ms: number, part: string, ask: () => Promise<T>, otherwise: E): Promise<T | E> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    if (ms < Infinity) timer = setTimeout(() => reject(new Error("no answer in time")), Math.max(0, ms));
  });
  try {
    return await Promise.race([ask(), late]);
  } catch (err) {
    log.warn("A video's slides come without {part}: {error}", { part, error: loggedError(err) });
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns what was said around a second. A piece has no times inside it, so the
 * place is worked out from the clock, as if the speaker keeps one speed. The
 * last piece ends with the video, when `length` is a time after its start.
 */
export function saidAround(transcript: string, length = NaN): (second: number) => string | null {
  const heads = [...transcript.matchAll(PIECE_RE)];
  let all = "";
  const pieces = heads.map((head, i) => {
    const text = transcript.slice(head.index + head[0].length, heads[i + 1]?.index).replace(/>>/g, " ").replace(/\s+/g, " ").trim();
    const start = all.length;
    all += `${text} `;
    return { from: Number(head[1]) * 3600 + Number(head[2]) * 60 + Number(head[3]), start, size: text.length };
  });
  all = all.trimEnd();
  return (second) => {
    const k = pieces.findLastIndex((piece) => piece.from <= second);
    if (k < 0 || !all) return null;
    const { from, start, size } = pieces[k]!;
    const end = pieces[k + 1]?.from ?? (length > from ? length : Infinity);
    const lasts = Math.min(PIECE_SEC, end - from);
    const place = start + size * Math.min(1, (second - from) / lasts);
    const begin = all.lastIndexOf(" ", place - SAID_BEFORE) + 1;
    const space = all.indexOf(" ", place + SAID_AFTER);
    const stop = space < 0 ? all.length : space;
    return `${begin > 0 ? "… " : ""}${all.slice(begin, stop).trim()}${stop < all.length ? " …" : ""}`;
  };
}

/** For each second the summary shows, the nearest heading above it. The appendix of pictures is not a part of the summary. */
export function sectionsOf(summary: string, source: FrameSource, id: string): ReadonlyMap<number, string> {
  const sections = new Map<number, string>();
  const address = frameAddressRegExp(source);
  let section = "";
  let inAppendix = false;
  mapProseLines(summary, (line) => {
    const heading = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    if (VISUAL_REFERENCE_HEADING_RE.test(line)) inAppendix = true;
    else if (heading?.[1] === "##") inAppendix = false;
    if (heading) section = plainText(heading[2]!).replace(/^\[[\d:]+\]\s*/, "");
    for (const [, , path] of line.matchAll(address)) {
      const shown = parseFrameAddress(path!, source);
      if (shown?.id === id && section && !inAppendix && !sections.has(shown.sec)) sections.set(shown.sec, section);
    }
    return line;
  });
  return sections;
}

const pagesOf = new WeakMap<WikiIndex, Map<string, WikiPageMeta>>();

/** The first page of the wiki about the video with this key (`<source>/<id>`). */
export function pageAbout(index: WikiIndex, key: string): WikiPageMeta | undefined {
  let pages = pagesOf.get(index);
  if (!pages) {
    pagesOf.set(index, (pages = new Map()));
    for (const page of index.pages) {
      const video = savedVideo(page.url ?? ""), of = video && videoKey(video);
      if (of && !pages.has(of)) pages.set(of, page);
    }
  }
  return pages.get(key);
}
