/**
 * `.theme-stories.json` at a themes wiki's root: for each theme of the map, the
 * checked texts «Where the story turned». Written by the nightly run
 * (`theme-story-run.ts`), read for the theme page (`routes/wiki-work-map.ts`). Pure: the shape, the parser
 * and the changes a night makes.
 *
 * `head`, `text`, `why` and `none` are a model's plain text on one line. They
 * hold no markup, and nothing has been escaped: whoever draws them must.
 */
import { z } from "zod";
import { effortId } from "./schema.ts";
import { addDays } from "./theme-digest.ts";
import { sameTurn } from "./theme-story-rules.ts";

export const THEME_STORIES_FILE = ".theme-stories.json";
const THEME_STORIES_VERSION = 1;
/** Turns a story holds; the oldest day goes first. */
export const STORY_TURNS_MAX = 12;
/** Days a theme that left the map keeps its story. */
const STORY_KEPT_DAYS = 28;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const storyTurn = z.object({
  /** Never changes, and no other turn of the story gets it. */
  id: z.string(),
  day,
  head: z.string(),
  text: z.string(),
  /** relPaths of the source pages it is from. */
  sources: z.array(z.string()),
  /** When it was added, ms. */
  addedAt: z.number(),
  /** What a later source showed that made it wrong or out of date. */
  overtaken: z.object({ why: z.string(), sources: z.array(z.string()), at: z.number() }).optional(),
});

const themeStory = z.object({
  /** Oldest day first. */
  turns: z.array(storyTurn),
  /** The writer's reason, which nothing has checked; only on a story with no turns. */
  none: z.string().optional(),
  /** relPaths of the sources the writer has read. */
  read: z.array(z.string()),
  /** When the writer last read a source, ms. */
  at: z.number(),
  model: z.string(),
  /** The first day the theme was missing from the map; none while it is there. */
  left: day.optional(),
});

const themeStoriesSchema = z.object({
  version: z.literal(THEME_STORIES_VERSION),
  /** By the theme's id in the map. */
  stories: z.record(effortId, themeStory),
});

export type StoryTurn = z.infer<typeof storyTurn>;
export type ThemeStory = z.infer<typeof themeStory>;
export type ThemeStories = z.infer<typeof themeStoriesSchema>;

export const emptyThemeStories = (): ThemeStories => ({ version: THEME_STORIES_VERSION, stories: {} });

/** Parse stored text; null on malformed JSON, another version or a mismatch. */
export function parseThemeStories(text: string): ThemeStories | null {
  try {
    const parsed = themeStoriesSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** What a page needs of a story. */
export type ShownStory = Pick<ThemeStory, "turns" | "none" | "at" | "model">;

export const shownStory = ({ turns, none, at, model }: ThemeStory): ShownStory => ({ turns, ...(none === undefined ? {} : { none }), at, model });

/** What one night found for one theme of the map. */
export interface StoryNews {
  turns: StoryTurn[];
  overtaken: { turnId: string; line: NonNullable<StoryTurn["overtaken"]> }[];
  none: string;
  read: string[];
  at: number;
  model: string;
}

/**
 * `file` with the night's news of one theme. A stored turn keeps its words, and
 * its first «overtaken» line; a new one that is stored already is not added
 * (another machine's story can arrive during the calls). A read source that
 * `canReturn` says no to leaves the list.
 */
export function withStoryNews(file: ThemeStories, themeId: string, news: StoryNews, canReturn: (relPath: string) => boolean): ThemeStories {
  const old = file.stories[themeId];
  const lines = new Map(news.overtaken.map((o) => [o.turnId, o.line]));
  const kept = (old?.turns ?? []).map((t) => (t.overtaken || !lines.has(t.id) ? t : { ...t, overtaken: lines.get(t.id)! }));
  const added = news.turns.filter((t) => !kept.some((k) => sameTurn(k, t)));
  const turns = [...kept, ...added].sort((a, b) => a.day.localeCompare(b.day) || a.addedAt - b.addedAt).slice(-STORY_TURNS_MAX);
  const story: ThemeStory = {
    turns,
    ...(turns.length === 0 && news.none ? { none: news.none } : {}),
    read: [...new Set([...(old?.read ?? []), ...news.read])].filter(canReturn),
    at: news.at,
    model: news.model,
  };
  return { ...file, stories: { ...file.stories, [themeId]: story } };
}

/** The stories after a map with the themes `inMap`: one that is missing gets the day it left, and goes 28 days after it. */
export function withMapThemes(file: ThemeStories, inMap: ReadonlySet<string>, today: string): ThemeStories {
  const stories = Object.entries(file.stories).flatMap(([id, { left, ...story }]): [string, ThemeStory][] => {
    if (inMap.has(id)) return [[id, story]];
    const since = left ?? today;
    return today >= addDays(since, STORY_KEPT_DAYS) ? [] : [[id, { ...story, left: since }]];
  });
  return { ...file, stories: Object.fromEntries(stories) };
}
