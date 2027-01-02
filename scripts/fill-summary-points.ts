#!/usr/bin/env bun
/**
 * The first read of every saved summary into `summary_points`
 * (`src/summaries/compare/`); after it the hourly job keeps them up to date.
 *
 *   bun scripts/fill-summary-points.ts --dry-run
 *   bun scripts/fill-summary-points.ts [--limit N] [--embed-url http://…]
 *
 * One document at a time. It skips what is read already, so it can be stopped
 * and run again. After a document huginn is too slow with, it waits until huginn
 * answers again before it goes on with the next. A huginn without the route, or
 * with another model, ends it. `--dry-run` reads and counts, asks
 * for no vectors and writes nothing. `--embed-url` is a huginn to ask for vectors
 * in place of KNOWLEDGE_API_URL, which the listings and the documents come from.
 *
 * Exit 0 when every document was read, 2 on a wrong argument, 1 otherwise.
 */
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.ts";
import { closeDb, initDb } from "../src/db/client.ts";
import { listReadSummaries, type SummaryDocKey } from "../src/db/summary-points.ts";
import { KnowledgeApiError } from "../src/ai/knowledge-api-client.ts";
import { EmbedRouteMissing, WrongEmbedModel, type Embed } from "../src/summaries/compare/embed-client.ts";
import { capturePromptTimes, huginnReadDeps, isLate, keyOf, listedSummaries, readPoints, readSummary, summariesToRead } from "../src/summaries/compare/read.ts";
import { SUMMARY_SOURCES } from "../src/summaries/sources.ts";

const MEMORY_LIMIT_BYTES = 3 * 1024 ** 3;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function die(msg: string, code: number): never {
  console.error(`fill-summary-points: ${msg}`);
  process.exit(code);
}

function args() {
  try {
    const { values } = parseArgs({
      options: { "dry-run": { type: "boolean", default: false }, limit: { type: "string" }, "embed-url": { type: "string" } },
    });
    if (values.limit !== undefined && !/^[1-9]\d*$/.test(values.limit)) throw new Error("--limit takes a positive number");
    return { dryRun: values["dry-run"], limit: values.limit ? Number(values.limit) : Infinity, embedUrl: values["embed-url"] };
  } catch (err) {
    return die(message(err), 2);
  }
}

interface Limits {
  documentMs: number;
  /** For huginn to answer again after it was late. */
  waitMs: number;
  pauseMs: number;
}
const LIMITS: Limits = { documentMs: 120_000, waitMs: 600_000, pauseMs: 5_000 };

/** No answer, or an error of huginn's own: waiting can cure it. */
const canPass = (err: unknown) => err instanceof KnowledgeApiError && (err.upstreamStatus === undefined || err.upstreamStatus >= 500);

/** Null once huginn has made one vector, else why it is no use to go on. It makes those of one call at a time, so the late call is over then. */
async function waitForHuginn(embed: Embed, { waitMs, pauseMs }: Limits): Promise<string | null> {
  const limit = AbortSignal.timeout(waitMs);
  let last = "no answer";
  while (!limit.aborted) {
    try {
      await embed(["one short text"], limit);
      return null;
    } catch (err) {
      if (!canPass(err)) return message(err);
      if (!limit.aborted) last = isLate(err) ? "no answer" : message(err);
      await Bun.sleep(pauseMs);
    }
  }
  return `huginn gave no vector within ${waitMs / 1000} s, last: ${last}`;
}

/** Read one document after another. After a late answer the next one waits until huginn answers again. `untried`: those left when it stopped early. */
export async function readAll<D extends SummaryDocKey>(
  docs: readonly D[],
  read: (doc: D, signal: AbortSignal) => Promise<unknown>,
  embed: Embed,
  limits = LIMITS,
): Promise<{ done: number; failed: string[]; untried: number; topMemory: number }> {
  const start = Date.now();
  const failed: string[] = [];
  let done = 0, topMemory = 0, late = false;
  for (const doc of docs) {
    if (late) {
      console.log("waiting until huginn answers again");
      const why = await waitForHuginn(embed, limits);
      if (why !== null) {
        console.error(`stopped: ${why}`);
        break;
      }
      late = false;
    }
    const memory = process.memoryUsage().rss;
    topMemory = Math.max(topMemory, memory);
    if (memory > MEMORY_LIMIT_BYTES) {
      console.error(`stopped before ${keyOf(doc)}: ${(memory / 1e9).toFixed(1)} GB of memory in use`);
      break;
    }
    const signal = AbortSignal.timeout(limits.documentMs);
    try {
      await read(doc, signal);
      done++;
    } catch (err) {
      failed.push(keyOf(doc));
      late = isLate(err) || signal.aborted;
      console.error(`${keyOf(doc)}: ${late ? "huginn was too slow with it" : message(err)}`);
      if (err instanceof EmbedRouteMissing || err instanceof WrongEmbedModel) break;
    }
    if (done % 100 === 0 && done > 0) console.log(`${done} read, ${Math.round((Date.now() - start) / 1000)} s`);
  }
  return { done, failed, untried: docs.length - done - failed.length, topMemory };
}

async function fill({ dryRun, limit, embedUrl }: ReturnType<typeof args>): Promise<number> {
  const config = loadConfig();
  initDb(config);
  const deps = huginnReadDeps(config.knowledgeApiUrl, embedUrl);
  const listings = await deps.list(SUMMARY_SOURCES.map((s) => s.collection));
  for (const e of listings.errors) console.error(`${e.collection}: not listed (${e.error})`);
  const listed = listedSummaries(listings.byCollection);
  const todo = summariesToRead(listed, await listReadSummaries());
  console.log(`${listed.length} summaries, ${todo.length} to read`);
  const promptTimes = capturePromptTimes();
  const start = Date.now();
  let points = 0;
  const { done, failed, untried, topMemory } = await readAll(
    todo.slice(0, limit),
    async (doc, signal) => {
      if (dryRun) points += (await readPoints(doc, deps, signal)).points.length;
      else await readSummary(doc, deps, promptTimes, signal);
    },
    deps.embed,
  );
  console.log(
    `${dryRun ? `Would read ${done} summaries with ${points} points` : `Read ${done} summaries`}, ${failed.length} failed, ${untried} never tried, ` +
      `${Math.round((Date.now() - start) / 1000)} s, top memory ${Math.round(topMemory / 1e6)} MB`,
  );
  if (failed.length || untried) console.log(["Run it again." + (failed.length ? " Failed:" : ""), ...failed].join("\n  "));
  return failed.length || untried || listings.errors.length ? 1 : 0;
}

if (import.meta.main) {
  const code = await fill(args()).catch((err) => die(message(err), 1));
  await closeDb();
  process.exit(code);
}
