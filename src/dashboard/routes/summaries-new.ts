/**
 * What is new in each summary, for `/summaries`.
 *
 *  - `GET /api/summaries/new`: the counts of every finished comparison, for the two lists.
 *  - `GET /api/summaries/new/doc?source=&docId=`: one summary's points with their verdicts, when
 *    they are of the text that stands there now.
 *
 * Both are empty unless the summarizer bot has `"summaryCompare": true`, and answer a failed
 * lookup with 200 and `error`, as the fact-check badges do: the page is then as without them.
 * Registered with the `summaries` routes, so the `nais` profile drops them together.
 */
import type { Hono } from "hono";
import { discoverAllBots, resolveSummarizerBot } from "../../bots/config.ts";
import { getSummaryNew, listSummaryNewCounts } from "../../db/summary-new.ts";
import type { SummaryDocKey } from "../../db/summary-points.ts";
import { getLog } from "../../logging.ts";
import { JUDGE_SINCE } from "../../summaries/compare/judge.ts";
import { huginnReadDeps, pointsHashOf, readPoints } from "../../summaries/compare/read.ts";
import { getSummarySource, isSafeDocId, SUMMARY_SOURCES } from "../../summaries/sources.ts";
import type { NewDocAnswer, NewListAnswer } from "../views/components/sum-new-words.ts";

const log = getLog("dashboard", "summaries-new");

export interface SummariesNewDeps {
  isOn: () => boolean;
  list: typeof listSummaryNewCounts;
  doc: typeof getSummaryNew;
  /** Of the points the job would read from the document now. */
  hashNow: (key: SummaryDocKey) => Promise<string>;
}

export const defaultDeps = (knowledgeApiUrl: string): SummariesNewDeps => ({
  isOn: () => resolveSummarizerBot(discoverAllBots())?.summaryCompare === true,
  list: listSummaryNewCounts,
  doc: getSummaryNew,
  hashNow: async (key) => pointsHashOf((await readPoints(key, huginnReadDeps(knowledgeApiUrl))).points),
});

const SOURCE_OF = new Map(SUMMARY_SOURCES.map((s) => [s.collection, s]));

/** `ai/agents/Some Title.md` → `Some Title`. */
const titleOf = (docId: string) => docId.slice(docId.lastIndexOf("/") + 1).replace(/\.md$/, "");

export function registerSummariesNewRoutes(app: Hono, knowledgeApiUrl: string, deps: SummariesNewDeps = defaultDeps(knowledgeApiUrl)): void {
  const failed = (what: string, err: unknown): string => {
    const error = err instanceof Error ? err.message : String(err);
    log.warn("What is new in {what} could not be read: {error}", { what, error });
    return "What is new could not be read.";
  };

  app.get("/api/summaries/new", async (c) => {
    const empty: NewListAnswer = { summaries: [] };
    try {
      if (!deps.isOn()) return c.json(empty);
      const rows = await deps.list();
      return c.json({
        summaries: rows.flatMap(({ collection, ...row }) => {
          const source = SOURCE_OF.get(collection)?.id;
          return source ? [{ source, ...row }] : [];
        }),
      } satisfies NewListAnswer);
    } catch (err) {
      return c.json({ ...empty, error: failed("the summaries", err) });
    }
  });

  app.get("/api/summaries/new/doc", async (c) => {
    const sourceId = c.req.query("source") ?? "";
    const docId = c.req.query("docId") ?? "";
    if (!sourceId || !docId) return c.json({ error: "Missing query parameter: source and docId" }, 400);
    const source = getSummarySource(sourceId);
    if (!source) return c.json({ error: `unknown summary source "${sourceId}"` }, 400);
    if (!isSafeDocId(docId)) return c.json({ error: "docId is not a document path" }, 400);
    const empty: NewDocAnswer = { waiting: false, comparison: null };
    try {
      if (!deps.isOn()) return c.json(empty);
      const key = { collection: source.collection, docId };
      const stored = await deps.doc(key, JUDGE_SINCE);
      // Not read yet: the job reads it first, and then knows whether it compares it.
      if (!stored) return c.json({ ...empty, waiting: true });
      const isOfThisText = stored.pointsHash === (await deps.hashNow(key));
      const { comparison } = stored;
      if (!comparison || !isOfThisText) return c.json({ ...empty, waiting: stored.byJob && (stored.isDue || !isOfThisText) });
      return c.json({
        waiting: false,
        comparison: {
          ...comparison,
          points: comparison.points.map(({ older, ...point }) => {
            const from = older && SOURCE_OF.get(older.collection);
            return {
              ...point,
              older: older && {
                source: from?.id ?? null, sourceName: from?.badge ?? older.collection, docId: from ? older.docId : null,
                title: titleOf(older.docId ?? older.savedAs), text: older.text, author: older.author, day: older.day,
              },
            };
          }),
        },
      } satisfies NewDocAnswer);
    } catch (err) {
      return c.json({ ...empty, error: failed("one summary", err) });
    }
  });
}
