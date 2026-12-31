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
  /** The saved document in the source's collection; null for a video only the wiki knows. */
  docId: string | null;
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
 * huginn is asked first, and the wiki only for a title that huginn was asked for
 * and does not have: reading a wiki holds the whole process. The first search
 * waits for both for two seconds in all from `since`, when it began on the clock
 * of `now`. While huginn is being asked it counts as asked for `more` too, when
 * those are known. Nobody waits for them, and at other times they are left out.
 * `known` gives what there is at once. huginn is asked for the next time, and
 * the wiki is left alone.
 */
export function createSlideVideos({ list, pages, docs, now = () => performance.now(), waitMs = WAIT_MS }: SlideVideosDeps): ((keys: Iterable<string>, since?: number, more?: Promise<Iterable<string>>) => Promise<SlideVideos>) & { known: (keys: Iterable<string>) => SlideVideos } {
  /** By collection. One that gives no video keeps what it gave before: huginn may just not have been able to read its list. */
  const lists = new Map<string, Found[]>();
  const huginn = kept(async () => {
    const { byCollection, errors } = await list();
    for (const [collection, docs] of Object.entries(byCollection)) {
      const found = Array.isArray(docs) ? docs.map(fromListing).filter((d) => d !== null) : [];
      if (found.length > 0) lists.set(collection, found);
    }
    return { videos: videosOf([...lists.values()].flat()), complete: errors.length === 0 && lists.size > 0 };
  }, now);
  const wiki = kept(async (known) => {
    const problems: unknown[] = [];
    const orNone = (err: unknown) => (problems.push(err), []);
    const [fromDocs, fromPages] = await Promise.all([docs().catch(orNone), pages().catch(orNone)]);
    if (problems.length > 0) log.warn("No titles from the wiki for the slide search: {error}", { error: loggedError(problems[0]) });
    const videos = new Map(videosOf(fromDocs.map((doc) => fromListing({ ...doc, id: doc?.docId })).filter((d) => d !== null)));
    // The first page of a video wins, and its source page is the first.
    const seen = new Set<string>();
    for (const page of [...fromPages.filter(isSource), ...fromPages.filter((page) => !isSource(page))]) {
      const video = savedVideo(page.url ?? "");
      const key = video && videoKey(video);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      videos.set(key, { author: null, category: null, url: video.url, docId: null, ...videos.get(key), title: page.title, date: day(page.created) });
    }
    // A wiki that cannot be read has no pages. What lacks something only adds: its titles may be the worse ones.
    const complete = problems.length === 0 && fromPages.length > 0;
    return { videos: complete ? videos : new Map([...videos, ...known]), complete };
  }, now);

  let until: number | null = null;
  /** The titles that huginn was asked for. A new one is not among them while the list from before it is still good. */
  const asked = new Set<string>();
  /** huginn was asked after the wiki was. */
  let huginnLast = false;
  const all = (): SlideVideos => new Map([...wiki.videos(), ...huginn.videos()]);
  const askHuginn = (wanted: readonly string[], more?: Promise<Iterable<string>>) => {
    huginn.ask();
    if (!huginn.loading()) return;
    huginnLast = true;
    for (const key of wanted) asked.add(key);
    void more?.then((others) => { for (const key of others) asked.add(key); });
  };
  const known = (keys: Iterable<string>) => (askHuginn([...keys]), all());
  return Object.assign(async (keys: Iterable<string>, since = now(), more?: Promise<Iterable<string>>): Promise<SlideVideos> => {
    const wanted = [...keys];
    if (wanted.length === 0) return new Map();
    const hasNot = () => !huginn.loading() && wanted.some((key) => asked.has(key) && !huginn.videos().has(key));
    // Before huginn is asked again: otherwise it would be at work at each rare search, and the wiki never asked.
    if (huginnLast && hasNot()) wiki.ask();
    askHuginn(wanted, more);
    // From the first search. After that nobody waits, whatever became of it.
    until ??= since + waitMs;
    await inTime(huginn.loading(), until - now());
    if (hasNot()) {
      huginnLast = false;
      wiki.ask();
      await inTime(wiki.loading(), until - now());
    }
    return all();
  }, { known });
}

type Found = [SavedVideo, SlideVideo];

const isSource = ({ type }: { type?: string }) => type === "source";
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** `YYYY-MM-DD`, or null when there is no such day. */
function day(date: unknown): string | null {
  const found = typeof date === "string" ? /^\d{4}-\d\d-\d\d/.exec(date)?.[0] : undefined;
  const time = Date.parse(`${found}T00:00:00Z`);
  return found && !Number.isNaN(time) && new Date(time).toISOString().startsWith(found) ? found : null;
}

/** Null for a document that is not about a video, or is not a document at all. */
function fromListing(doc: { [key: string]: unknown } | null): Found | null {
  if (typeof doc?.id !== "string") return null;
  const video = savedVideo(text(doc.url) ?? "");
  if (!video) return null;
  // The folder it is filed under, without the folders in that one.
  const category = categoryFromDocId(doc.id).split("/")[0] || null;
  return [video, { title: text(doc.title) ?? titleFromDocId(doc.id), author: text(doc.author), date: day(doc.date), category, url: video.url, docId: doc.id }];
}

/** The newest document of each video. */
function videosOf(documents: readonly Found[]): SlideVideos {
  const videos = new Map<string, SlideVideo>();
  for (const [video, facts] of documents) {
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

/** What `load` made of what was known, kept for a while. `ask` then fetches a newer one, one at a time. */
function kept(load: (known: SlideVideos) => Promise<{ videos: SlideVideos; complete: boolean }>, now: () => number) {
  let videos: SlideVideos = new Map();
  let goodUntil = -Infinity;
  let running: Promise<void> | null = null;
  return {
    videos: () => videos,
    /** Ends when the load that runs now has. */
    loading: () => running,
    ask() {
      if (running || now() < goodUntil) return;
      running = load(videos)
        .then((loaded) => {
          videos = loaded.videos;
          goodUntil = now() + (loaded.complete ? KEEP_MS : RETRY_MS);
        })
        .catch((err) => {
          goodUntil = now() + RETRY_MS;
          log.warn("No titles for the slide search: {error}", { error: loggedError(err) });
        })
        .finally(() => {
          running = null;
        });
    },
  };
}
