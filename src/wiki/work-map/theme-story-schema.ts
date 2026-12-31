/**
 * `.theme-stories.json` at a themes wiki's root: for each theme of the map, the
 * checked texts «Where the story turned». Written by the nightly run
 * (`theme-story-run.ts`), read by the theme page. Pure: the shape, the parser
 * and the changes a night makes.
 */
import { z } from "zod";
import { effortId } from "./schema.ts";
import { addDays } from "./theme-digest.ts";

export const THEME_STORIES_FILE = ".theme-stories.json";
export const THEME_STORIES_VERSION = 1;
/** Turns a story holds; the oldest day goes first. */
export const STORY_TURNS_MAX = 12;
/** Days a theme that left the map keeps its story. */
export const STORY_KEPT_DAYS = 28;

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
  /** The writer's reason; only on a story with no turns. */
  none: z.string().optional(),
  /** relPaths of the sources the writer has read. */
  read: z.array(z.string()),
  /** When the writer last read a source, ms. */
  at: z.number(),
  model: z.string(),
  /** The last day the theme was in the map. */
  seen: day,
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

/** What one night found for one theme. */
export interface StoryNews {
  turns: StoryTurn[];
  overtaken: { turnId: string; line: NonNullable<StoryTurn["overtaken"]> }[];
  none: string;
  read: string[];
  at: number;
  model: string;
  today: string;
}

/** `file` with the night's news of one theme. A stored turn keeps its words, and its first «overtaken» line. */
export function withStoryNews(file: ThemeStories, themeId: string, news: StoryNews): ThemeStories {
  const old = file.stories[themeId];
  const lines = new Map(news.overtaken.map((o) => [o.turnId, o.line]));
  const kept = (old?.turns ?? []).map((t) => (t.overtaken || !lines.has(t.id) ? t : { ...t, overtaken: lines.get(t.id)! }));
  const turns = [...kept, ...news.turns].sort((a, b) => a.day.localeCompare(b.day) || a.addedAt - b.addedAt).slice(-STORY_TURNS_MAX);
  const story: ThemeStory = {
    turns,
    ...(turns.length === 0 && news.none ? { none: news.none } : {}),
    read: [...new Set([...(old?.read ?? []), ...news.read])],
    at: news.at,
    model: news.model,
    seen: news.today,
  };
  return { ...file, stories: { ...file.stories, [themeId]: story } };
}

/** The night's end: a theme in the map is seen today, one gone too long loses its story, and a read source `mayReturn` says no to leaves the list. */
export function withThemesSeen(file: ThemeStories, inMap: ReadonlySet<string>, today: string, mayReturn: (relPath: string) => boolean): ThemeStories {
  const stories = Object.entries(file.stories).flatMap(([id, story]) => {
    const seen = inMap.has(id) ? today : story.seen;
    if (addDays(seen, STORY_KEPT_DAYS) < today) return [];
    return [[id, { ...story, seen, read: story.read.filter(mayReturn) }] as const];
  });
  return { ...file, stories: Object.fromEntries(stories) };
}
