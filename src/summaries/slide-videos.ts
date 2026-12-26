/**
 * Whose slides they are: the title, author, date and category of saved videos.
 * huginn's list of the saved documents has them. For a video it does not give,
 * the bot's wiki page about it, or the row that page was drafted in, has the
 * title. The slide search works without either.
 */
import { listSourcePageDocs, type WikiProposalSourceDoc } from "../db/wiki-proposals.ts";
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
  /** The saved document in the source's collection; null for a video only the wiki knows. */
  docId: string | null;
}

/** Videos by `<source>/<id>`. */
export type SlideVideos = ReadonlyMap<string, SlideVideo>;

export interface SlideVideosDeps {
  list: () => Promise<CollectionListings>;
  /** The bot's wiki pages about something with an address. */
  pages: () => Promise<readonly { title: string; url?: string; created?: string }[]>;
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

/** Returns a function that gives what is known of these videos. It never throws. */
export function createSlideVideos({ list, pages, docs, now = Date.now, waitMs = WAIT_MS }: SlideVideosDeps): (keys: Iterable<string>) => Promise<SlideVideos> {
  const listed = kept(async () => {
    const { byCollection, errors } = await list();
    return { videos: videosOf(Object.values(byCollection).flat().map(fromListing)), complete: errors.length === 0 };
  }, now, waitMs);
  const written = kept(async () => {
    const problems: unknown[] = [];
    const orNone = (err: unknown) => (problems.push(err), []);
    const [fromDocs, fromPages] = await Promise.all([docs().catch(orNone), pages().catch(orNone)]);
    if (problems.length > 0) log.warn("No titles from the wiki for the slide search: {error}", { error: loggedError(problems[0]) });
    const videos = new Map(videosOf(fromDocs.map((doc) => fromListing({ ...doc, id: doc.docId }))));
    for (const { title, url, created } of fromPages) {
      const video = savedVideo(url ?? "");
      if (!video) continue;
      const known = videos.get(videoKey(video));
      videos.set(videoKey(video), { author: null, category: null, url: video.url, docId: null, ...known, title, date: day(created) });
    }
    return { videos, complete: problems.length === 0 };
  }, now, waitMs);

  return async (keys) => {
    const wanted = [...keys];
    if (wanted.length === 0) return new Map();
    const fromHuginn = await listed();
    if (wanted.every((key) => fromHuginn.has(key))) return fromHuginn;
    return new Map([...(await written()), ...fromHuginn]);
  };
}

const day = (date: unknown): string | null => (typeof date === "string" ? (/^\d{4}-\d\d-\d\d/.exec(date)?.[0] ?? null) : null);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** A saved document's id is `<category>/…/<title>.md`. */
function fromListing(doc: { id: string; url?: string; date?: string; title?: string; [key: string]: unknown }): [SavedVideo, SlideVideo] | null {
  const video = savedVideo(doc.url ?? "");
  if (!video) return null;
  const path = doc.id.split("/");
  const title = text(doc.title) ?? path.at(-1)!.replace(/\.md$/, "");
  return [video, { title, author: text(doc.author), date: day(doc.date), category: path.length > 1 ? path[0]! : null, url: video.url, docId: doc.id }];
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

/**
 * What `load` gave, kept for a while. One load runs at a time. Nobody waits
 * longer than `waitMs` from its start, and nobody waits at all once there is an
 * answer: a newer one is fetched behind it.
 */
function kept(load: () => Promise<{ videos: SlideVideos; complete: boolean }>, now: () => number, waitMs: number): () => Promise<SlideVideos> {
  let videos: SlideVideos = new Map();
  let goodUntil = -Infinity;
  let running: { since: number; done: Promise<void> } | null = null;
  return async () => {
    if (!running && now() >= goodUntil) {
      const done = load()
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
      running = { since: now(), done };
    }
    const left = running ? waitMs - (now() - running.since) : 0;
    if (running && videos.size === 0 && left > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([running.done, new Promise((resolve) => (timer = setTimeout(resolve, left)))]);
      clearTimeout(timer);
    }
    return videos;
  };
}
