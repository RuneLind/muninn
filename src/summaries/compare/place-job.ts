/**
 * Finds the places of one summary's points at a time (`places.ts`) and keeps them, once its
 * comparison is finished. A failure here is its own: the comparison stands.
 */
import {
  nextSummaryToPlace,
  storePlaceFailure,
  storePlaces,
  summaryToPlace,
  type SummaryToPlace,
} from "../../db/summary-places.ts";
import type { SummaryDocKey } from "../../db/summary-points.ts";
import { countComparisonTries, noteComparisonTry } from "../../db/summary-verdicts.ts";
import { youTubeVideoId } from "../../anthropic/link-enrichment.ts";
import { getLog } from "../../logging.ts";
import { stripFrontmatter } from "../../wiki/store.ts";
import { getSummarySource } from "../sources.ts";
import { decodeFrontmatterScalar, parseCaptureFrontmatter, splitTranscript } from "../transcript-split.ts";
import { EMBED_MODEL } from "./embed-client.ts";
import { COMPARISONS_A_DAY, failureOf, JUDGE_SINCE, MAX_ATTEMPTS, nextTryAt, openRun, type ComparisonError, type JudgeDeps } from "./judge.ts";
import type { LookReport } from "./looks.ts";
import { nearestPieces, piecesOf, placePoints, type PointToPlace } from "./places.ts";
import type { ReadDeps } from "./read.ts";

const log = getLog("summaries", "compare");

const DAY_MS = 86_400_000;
/** The longest text huginn's `/api/embed` takes. Words without spaces between them make one long piece. */
const MAX_EMBED_CHARS = 2_000;

export const PLACED_COLLECTION = getSummarySource("youtube")!.collection;

export type PlaceDeps = JudgeDeps & Pick<ReadDeps, "readFile" | "embed">;

export interface Placing extends SummaryDocKey {
  /** `none`: there is no transcript with times. `changed`: the summary is another one now, so the answer was thrown away. */
  outcome: "done" | "none" | "failed" | "changed";
  /** How many of its points got a place, of how many. */
  placed: number;
  points: number;
  error?: ComparisonError;
  report: LookReport | null;
}

/** The video's length as its document says it. */
export function videoSecondsOf(rawFile: string): number | null {
  const said = parseCaptureFrontmatter(rawFile).byKey.duration_sec;
  const seconds = said === undefined ? NaN : Number(decodeFrontmatterScalar(said));
  return Number.isInteger(seconds) && seconds > 0 ? seconds : null;
}

/** Each point with its nearest pieces, or null when the document has no transcript with times. */
async function pointsToPlace(summary: SummaryToPlace, deps: PlaceDeps, signal?: AbortSignal): Promise<PointToPlace[] | null> {
  if (!youTubeVideoId(summary.url ?? "")) return null;
  const raw = await deps.readFile(summary, signal);
  signal?.throwIfAborted();
  if (raw === null) throw new Error("huginn did not serve the source file");
  const pieces = piecesOf(splitTranscript(stripFrontmatter(raw)).transcript ?? "", videoSecondsOf(raw));
  if (pieces.length === 0) return null;
  if (summary.points.length === 0) return [];
  const vectors = await deps.embed(pieces.map((p) => p.text.slice(0, MAX_EMBED_CHARS).toWellFormed()), signal);
  return summary.points.map(({ embedding, ...p }) => ({ ...p, near: nearestPieces(embedding, pieces, vectors) }));
}

/** Find the places of one summary and store them. Throws only when stopped, or when the database does. */
export async function placeSummary(key: SummaryDocKey, deps: PlaceDeps, signal?: AbortSignal): Promise<Placing | null> {
  signal?.throwIfAborted();
  const at = deps.now();
  const summary = await summaryToPlace(key);
  if (!summary) return null;
  const base: Placing = { ...key, outcome: "done", placed: 0, points: summary.points.length, report: null };
  // Opened with the first question: a look that finds no transcript is no run.
  const open = () => openRun(summary, deps.botName, { trace: "summary-places", name: "Summary places" });
  let run: ReturnType<typeof openRun> | undefined;
  const reports: LookReport[] = [];
  let modelError: unknown;
  try {
    const points = await pointsToPlace(summary, deps, signal);
    if (!points) return { ...base, outcome: (await storePlaces(summary, null, at)) ? "none" : "changed" };
    const opened = (run = open());
    const { places, report } = await placePoints(
      points,
      (question) => deps.ask(question, opened.tracer).catch((err: unknown) => {
        opened.callFailed();
        throw (modelError = err);
      }),
      { signal, observer: { started: opened.lookStarted, ended: (r, failed) => { reports.push(r); opened.lookEnded(r, failed); } } },
    );
    const outcome = (await storePlaces(summary, places, at)) ? "done" : "changed";
    opened.close(outcome, reports, undefined, { placed: places.length });
    return { ...base, outcome, placed: places.length, report };
  } catch (err) {
    if (signal?.aborted) {
      run?.close("stopped", reports);
      throw err;
    }
    const error = failureOf(err, err === modelError);
    (run ?? open()).close("failed", reports, error);
    const attempts = await storePlaceFailure(summary, error, (n) => nextTryAt(n, deps.now()));
    const which = attempts === 0 ? "its places stand" : attempts === MAX_ATTEMPTS ? "given up after {attempts} tries" : "try {attempts} of {max}";
    log.warn(`The places of a summary's points in its video could not be found ({code}, ${which}): {error}${error.cause ? " ({cause})" : ""}`, {
      code: error.code, attempts: attempts ?? 0, max: MAX_ATTEMPTS, error: error.text, cause: error.cause, collection: key.collection, docId: key.docId,
    });
    return { ...base, outcome: attempts === null ? "changed" : "failed", error, report: reports[0] ?? null };
  }
}

/**
 * One turn of the job: at most one summary. It shares the day's tries with the comparisons, which
 * go first in each minute. A try is counted when the model is asked, so a video without a transcript
 * costs none. Why no model can be asked at all is the judge's to say.
 */
export function createSummaryPlacer(deps: PlaceDeps & { refusal(): string | null }): (signal?: AbortSignal) => Promise<Placing | null> {
  let toldLimit = -Infinity;
  return async (signal) => {
    if (deps.refusal()) return null;
    const now = deps.now();
    const key = await nextSummaryToPlace({ collection: PLACED_COLLECTION, since: JUDGE_SINCE, model: EMBED_MODEL, now });
    if (!key || signal?.aborted) return null;
    if ((await countComparisonTries(now - DAY_MS, now)) >= COMPARISONS_A_DAY) {
      if (now - toldLimit >= DAY_MS) {
        toldLimit = now;
        log.warn("The day's {limit} tries are used: the places of points in their videos wait", { limit: COMPARISONS_A_DAY });
      }
      return null;
    }
    let isCounted = false;
    const ask: PlaceDeps["ask"] = async (question, tracer) => {
      if (!isCounted) await noteComparisonTry(now, now - DAY_MS);
      isCounted = true;
      return deps.ask(question, tracer);
    };
    try {
      return await placeSummary(key, { ...deps, ask }, signal);
    } catch (err) {
      if (signal?.aborted) return null; // stopped, not failed
      throw err;
    }
  };
}
