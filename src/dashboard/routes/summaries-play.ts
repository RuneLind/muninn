/**
 * `GET /api/summaries/new/play?source=&docId=`: what to play of a YouTube summary's video, and
 * where each of its points is said, when the comparison is of the text that stands there now.
 *
 * Empty unless the summarizer bot has `"summaryCompare": true`, and a failed lookup answers 200
 * with `error`: the page is then as without it.
 */
import type { Hono } from "hono";
import { youTubeVideoId } from "../../anthropic/link-enrichment.ts";
import { discoverAllBots, resolveSummarizerBot } from "../../bots/config.ts";
import { getSummaryPlay } from "../../db/summary-places.ts";
import type { SummaryDocKey } from "../../db/summary-points.ts";
import { getLog } from "../../logging.ts";
import { JUDGE_SINCE } from "../../summaries/compare/judge.ts";
import { PLACED_COLLECTION, videoSecondsOf } from "../../summaries/compare/place-job.ts";
import { partsToPlay, type PlayAnswer } from "../../summaries/compare/play-parts.ts";
import { huginnReadDeps, pointsHashOf } from "../../summaries/compare/read.ts";
import { pointsOf } from "../../summaries/compare/points.ts";
import { sourceTextOfRaw } from "../../summaries/source-text.ts";
import { getSummarySource, isSafeDocId } from "../../summaries/sources.ts";

const log = getLog("dashboard", "summaries-play");

export interface SummariesPlayDeps {
  isOn: () => boolean;
  stored: typeof getSummaryPlay;
  /** The document's file as it is now, or null. */
  readFile: (key: SummaryDocKey) => Promise<string | null>;
}

export const defaultDeps = (knowledgeApiUrl: string): SummariesPlayDeps => ({
  isOn: () => resolveSummarizerBot(discoverAllBots())?.summaryCompare === true,
  stored: getSummaryPlay,
  readFile: huginnReadDeps(knowledgeApiUrl).readFile,
});

const NOTHING: PlayAnswer = { waiting: false, play: null };

async function playOf(key: SummaryDocKey, deps: SummariesPlayDeps): Promise<PlayAnswer> {
  const stored = await deps.stored(key, JUDGE_SINCE);
  if (!stored) return { ...NOTHING, waiting: true };
  if (!stored.isPlaced && stored.isDue) return { ...NOTHING, waiting: stored.byJob };
  const raw = await deps.readFile(key);
  if (raw === null) throw new Error("huginn did not serve the source file");
  // Another text than the one compared: its points are not these.
  if (pointsHashOf(pointsOf(sourceTextOfRaw(raw))) !== stored.pointsHash) return { ...NOTHING, waiting: stored.byJob };
  const videoId = youTubeVideoId(stored.url ?? "");
  if (!stored.isPlaced || !videoId || stored.points.length === 0) return NOTHING;
  const seconds = videoSecondsOf(raw) ?? Math.max(...stored.points.map((p) => p.to));
  return { waiting: false, play: { videoId, seconds, ...partsToPlay(stored.points, seconds), points: stored.points } };
}

export function registerSummariesPlayRoutes(app: Hono, knowledgeApiUrl: string, deps: SummariesPlayDeps = defaultDeps(knowledgeApiUrl)): void {
  app.get("/api/summaries/new/play", async (c) => {
    const sourceId = c.req.query("source") ?? "";
    const docId = c.req.query("docId") ?? "";
    if (!sourceId || !docId) return c.json({ error: "Missing query parameter: source and docId" }, 400);
    const source = getSummarySource(sourceId);
    if (!source) return c.json({ error: `unknown summary source "${sourceId}"` }, 400);
    if (!isSafeDocId(docId)) return c.json({ error: "docId is not a document path" }, 400);
    try {
      if (!deps.isOn() || source.collection !== PLACED_COLLECTION) return c.json(NOTHING);
      return c.json(await playOf({ collection: source.collection, docId }, deps));
    } catch (err) {
      log.warn("What to play of one summary could not be read: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ ...NOTHING, error: "What to play could not be read." } satisfies PlayAnswer);
    }
  });
}
