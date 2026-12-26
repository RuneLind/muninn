/**
 * Whose slides they are: the title, author, date and category of saved videos.
 * huginn's list of the saved documents has them. For a video it does not give,
 * the bot's wiki page about it, or the row that page was drafted in, has the
 * title. The slide search works without either.
 */
import { listSourcePageDocs, type WikiProposalSourceDoc } from "../db/wiki-proposals.ts";
import { categoryFromDocId, titleFromDocId } from "../gardener/source-drafter-run.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";
import { savedVideo, videoKey, type SavedVideo } from "../today/saves.ts";
import { getWikiIndex } from "../wiki/store.ts";
import { FRAME_SOURCES } from "./frames.ts";
import { listCollections, type CollectionListings } from "./list-collections.ts";
import type { VideoFacts } from "./slide-search.ts";
import { SUMMARY_SOURCES } from "./sources.ts";

const log = getLog("summaries", "slide-videos");

const KEEP_MS = 10 * 60_000;
/** After an answer that lacks something. */
const RETRY_MS = 60_000;
const WAIT_MS = 2_000;

export interface SlideVideo extends VideoFacts {
  title: string;
  /** Only when the list gives one: huginn's does not yet. */
  author: string | null;
  /** The video's own address, which for an unlisted one holds more than its id. */
  url: string;
}

/** Videos by `<source>/<id>`. */
export type SlideVideos = ReadonlyMap<string, SlideVideo>;

export interface SlideVideosDeps {
  list: () => Promise<CollectionListings>;
  /** The bot's wiki pages about something with an address. */
  pages: () => Promise<readonly { title: string; type?: string; url?: string; created?: string }[]>;
  docs: () => Promise<readonly WikiProposalSourceDoc[]>;
  now?: () => number;
  waitMs?: number;
}

export function slideVideosDeps(knowledgeApiUrl: string, bot: () => { name: string; wikiDir?: string } | undefined): SlideVideosDeps {
  const collections = SUMMARY_SOURCES.filter(({ id }) => FRAME_SOURCES.some(({ name }) => name === id)).map((s) => s.collection);
  return {
    list: () => listCollections(knowledgeApiUrl, collections, { includeDates: true }),
    pages: async () => {
      const root = bot()?.wikiDir;
      return root ? ((await getWikiIndex({ root }))?.pages ?? []) : [];
    },
    docs: async () => {
      const name = bot()?.name;
      return name ? listSourcePageDocs(name) : [];
    },
  };
}

/**
 * Returns a function that gives what is known of these videos. It never throws.
 * huginn and the wiki are asked side by side, and the first search waits for
 * them for two seconds in all from `since`, when it began on the clock of `now`.
 */
export function createSlideVideos({ list, pages, docs, now = () => performance.now(), waitMs = WAIT_MS }: SlideVideosDeps): (keys: Iterable<string>, since?: number) => Promise<SlideVideos> {
  /** The collections that have given documents. */
  const filled = new Set<string>();
  const listed = kept(async () => {
    const { byCollection, errors } = await list();
    const documents = Object.entries(byCollection).filter(([, docs]) => Array.isArray(docs) && docs.length > 0);
    for (const [collection] of documents) filled.add(collection);
    const videos = videosOf(documents.flatMap(([, docs]) => docs.map(fromListing)));
    return { videos, complete: errors.length === 0 && documents.length === filled.size };
  }, now);
  const written = kept(async () => {
    const problems: unknown[] = [];
    const orNone = (err: unknown) => (problems.push(err), []);
    const [fromDocs, fromPages] = await Promise.all([docs().catch(orNone), pages().catch(orNone)]);
    if (problems.length > 0) log.warn("No titles from the wiki for the slide search: {error}", { error: loggedError(problems[0]) });
    const videos = new Map(videosOf(fromDocs.map((doc) => fromListing({ ...doc, id: doc?.docId }))));
    // The first page of a video wins, and its source page is the first.
    const seen = new Set<string>();
    for (const page of [...fromPages.filter(isSource), ...fromPages.filter((page) => !isSource(page))]) {
      const video = savedVideo(page.url ?? "");
      const key = video && videoKey(video);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      videos.set(key, { author: null, category: null, url: video.url, ...videos.get(key), title: page.title, date: day(page.created) });
    }
    return { videos, complete: problems.length === 0 };
  }, now);

  let until: number | null = null;
  return async (keys, since = now()) => {
    const wanted = [...keys];
    if (wanted.length === 0) return new Map();
    const [huginn, wiki] = [listed(), written()];
    // From the first search. After that nobody waits, whatever became of it.
    until ??= since + waitMs;
    await inTime(huginn.loading(), until - now());
    if (wanted.every((key) => huginn.videos().has(key))) return huginn.videos();
    await inTime(wiki.loading(), until - now());
    return new Map([...wiki.videos(), ...huginn.videos()]);
  };
}

const isSource = ({ type }: { type?: string }) => type === "source";
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** `YYYY-MM-DD`, or null when there is no such day. */
function day(date: unknown): string | null {
  const found = typeof date === "string" ? /^\d{4}-\d\d-\d\d/.exec(date)?.[0] : undefined;
  const time = Date.parse(`${found}T00:00:00Z`);
  return found && !Number.isNaN(time) && new Date(time).toISOString().startsWith(found) ? found : null;
}

/** Null for a document that is not about a video, or is not a document at all. */
function fromListing(doc: { [key: string]: unknown } | null): [SavedVideo, SlideVideo] | null {
  if (typeof doc?.id !== "string") return null;
  const video = savedVideo(text(doc.url) ?? "");
  if (!video) return null;
  // The folder it is filed under, without the folders in that one.
  const category = categoryFromDocId(doc.id).split("/")[0] || null;
  return [video, { title: text(doc.title) ?? titleFromDocId(doc.id), author: text(doc.author), date: day(doc.date), category, url: video.url }];
}

/** The newest document of each video. */
function videosOf(documents: readonly ([SavedVideo, SlideVideo] | null)[]): SlideVideos {
  const videos = new Map<string, SlideVideo>();
  for (const [video, facts] of documents.filter((d) => d !== null)) {
    const known = videos.get(videoKey(video));
    if (!known || (facts.date ?? "") > (known.date ?? "")) videos.set(videoKey(video), facts);
  }
  return videos;
}

/** Waits for it, but no longer than this. */
async function inTime(done: Promise<void> | null, ms: number): Promise<void> {
  if (!done || ms <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([done, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

interface Kept {
  /** What is there now. */
  videos: () => SlideVideos;
  /** Ends when the load that runs now has. */
  loading: () => Promise<void> | null;
}

/** What `load` gave, kept for a while; then a newer one is fetched behind it, one at a time. */
function kept(load: () => Promise<{ videos: SlideVideos; complete: boolean }>, now: () => number): () => Kept {
  let videos: SlideVideos = new Map();
  let goodUntil = -Infinity;
  let running: Promise<void> | null = null;
  return () => {
    if (!running && now() >= goodUntil) {
      running = load()
        .then((loaded) => {
          // What an incomplete answer lacks may stand in the one before.
          videos = loaded.complete ? loaded.videos : new Map([...videos, ...loaded.videos]);
          goodUntil = now() + (loaded.complete ? KEEP_MS : RETRY_MS);
        })
        .catch((err) => {
          goodUntil = now() + RETRY_MS;
          log.warn("No titles for the slide search: {error}", { error: loggedError(err) });
        })
        .finally(() => {
          running = null;
        });
    }
    return { videos: () => videos, loading: () => running };
  };
}
