/**
 * Which X posts of a digest tell one story, and which stories the owner has had. No database:
 * the caller reads the earlier lines. Two posts are one story when they have the same link, or
 * when their headlines are alike, by the vectors of a small local model, and neither names a
 * version of something that the other names only in others.
 */
import { generateEmbedding } from "../ai/embeddings.ts";
import { byScore, linkKey, type DigestAlert, type DigestStory } from "./alert-digest.ts";

/** Two headlines this alike tell one story. */
const SAME_STORY = 0.72;
/** What every pair of a story must reach, so that a chain of half-alike posts does not become one. */
const NEAR_STORY = 0.68;
/** Above any likeness of two vectors, so posts with one link are always joined first. */
const SAME_LINK = 2;
/** A name and the versions right after it: «Opus 5.6», «GPT-6.3», «Qwen3.5», «Code v2.1.81», «Opus 5.5 and 5.6».
 *  The lookbehind only saves time: without it a long word is tried from each of its letters. */
const NAMED_VERSIONS = /(?<!\p{L})(\p{L}+)([-\s\u2010\u2011]?)(v?\d+(?:\.\d+)*(?:(?:\/|, | and | or | & )v?\d+(?:\.\d+)+)*)/giu;
/** For all the vectors of one digest: half of what a shutdown waits (`SHUTDOWN_TICK_WAIT_MS`), so the digest under way is still sent and its rows closed. */
export const COMPARE_LIMIT_MS = 5_000;

/** A text's vector of length 1, or null when the model has none. */
export type Embed = (text: string) => Promise<number[] | null>;

/** A line of an earlier digest. Without a headline only its link is compared. */
export interface EarlierLine {
  headline: string | null;
  url: string | null;
}

/** Only an X row with a headline has a story to compare. */
export const hasStory = (r: DigestAlert): r is DigestAlert & { headline: string } => r.watcherType === "x" && !!r.headline?.trim();

/** The versions in the headlines, by name. A name before a space has a capital («in 3 months» names
 *  nothing), or its number is written like a version: «skills v1.3», «version 2.1.358». */
function versionsOf(lines: readonly EarlierLine[]): Map<string, Set<string>> {
  const versions = new Map<string, Set<string>>();
  for (const [, name, gap, numbers] of lines.flatMap(({ headline }) => [...(headline ?? "").matchAll(NAMED_VERSIONS)])) {
    if (/\s/.test(gap!) && !/\p{Lu}/u.test(name!) && !/^v|\.\d+\./i.test(numbers!)) continue;
    const key = name!.toLowerCase();
    versions.set(key, new Set([...(versions.get(key) ?? []), ...numbers!.match(/\d+(?:\.\d+)*/g)!]));
  }
  return versions;
}

/** Whether `post` names a version of something that `lines` name only in others. The vectors hardly see
 *  it: 585 real headlines score 0.955 to 0.997 against themselves with only the version number changed. */
function namesNewVersion(post: EarlierLine, lines: readonly EarlierLine[]): boolean {
  const had = versionsOf(lines);
  return [...versionsOf([post])].some(([name, versions]) => had.has(name) && !versions.isSubsetOf(had.get(name)!));
}

export interface FoundStories {
  stories: DigestStory[];
  /** Set when the headlines were not compared, so that the links alone decided. The caller logs it. */
  notCompared?: { error: unknown };
}

/** The stories among `rows`. Never throws because of `embed`: without every vector, links alone decide. */
export async function findStories(rows: readonly DigestAlert[], earlier: readonly EarlierLine[], embed: Embed = generateEmbedding): Promise<FoundStories> {
  const posts = rows.filter(hasStory);
  if (posts.length === 0) return { stories: [] };
  let vectors = new Map<string, number[]>();
  let notCompared: FoundStories["notCompared"];
  try {
    if (posts.length + earlier.length > 1) vectors = await vectorsOf([...posts, ...earlier], embed);
  } catch (error) {
    notCompared = { error };
  }
  const sameLink = (a: EarlierLine, b: EarlierLine) => !!a.url && !!b.url && linkKey(a.url) === linkKey(b.url);
  const apart = (a: EarlierLine, b: EarlierLine) => !sameLink(a, b) && (namesNewVersion(a, [b]) || namesNewVersion(b, [a]));
  const alike = (a: EarlierLine, b: EarlierLine): number => {
    if (sameLink(a, b)) return SAME_LINK;
    const [v, w] = [vectors.get(a.headline ?? ""), vectors.get(b.headline ?? "")];
    return v && w ? v.reduce((sum, x, i) => sum + x * w[i]!, 0) : 0;
  };

  const pairs = posts
    .flatMap((a, i) => posts.slice(i + 1).map((b) => ({ a, b, likeness: alike(a, b) })))
    .filter((p) => p.likeness >= SAME_STORY)
    .sort((p, q) => q.likeness - p.likeness);
  const storyOf = new Map(posts.map((p) => [p, [p]]));
  for (const { a, b } of pairs) {
    const [A, B] = [storyOf.get(a)!, storyOf.get(b)!];
    if (A === B || !A.every((x) => B.every((y) => alike(x, y) >= NEAR_STORY && !apart(x, y)))) continue;
    A.push(...B);
    for (const y of B) storyOf.set(y, A);
  }
  const stories = [...new Set(storyOf.values())].map((story) => {
    const lines = earlier.filter((line) => story.some((p) => alike(p, line) >= SAME_STORY));
    const news = new Set(story.filter((p) => lines.length === 0 || (!lines.some((line) => sameLink(p, line)) && namesNewVersion(p, lines))));
    return { posts: story.toSorted((a, b) => Number(news.has(b)) - Number(news.has(a)) || byScore(a, b)), told: news.size === 0 };
  });
  return { stories, notCompared };
}

/** Each headline's vector; throws when one is missing, fails or the limit passes. */
async function vectorsOf(lines: readonly EarlierLine[], embed: Embed): Promise<Map<string, number[]>> {
  const vectors = new Map<string, number[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const all = async () => {
    for (const headline of new Set(lines.map((l) => l.headline).filter((h) => h?.trim()) as string[])) {
      if (over) return;
      const vector = await embed(headline);
      if (!vector) throw new Error("the model gave no vector");
      vectors.set(headline, vector);
    }
  };
  try {
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer from the model in ${COMPARE_LIMIT_MS / 1000} s`)), COMPARE_LIMIT_MS);
    });
    await Promise.race([all(), limit]);
    return vectors;
  } finally {
    over = true;
    clearTimeout(timer);
  }
}
