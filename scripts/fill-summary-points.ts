#!/usr/bin/env bun
/**
 * The first read of every saved summary into `summary_points`
 * (`src/summaries/compare/`); after it the hourly job keeps them up to date.
 *
 *   bun scripts/fill-summary-points.ts --dry-run
 *   bun scripts/fill-summary-points.ts [--limit N] [--embed-url http://…]
 *
 * One document at a time. It skips what is read already, so it can be stopped
 * and run again. `--dry-run` reads and counts, asks for no vectors and writes
 * nothing. `--embed-url` is a huginn to ask for vectors in place of
 * KNOWLEDGE_API_URL, which the listings and the documents come from.
 *
 * Exit 0 when every document was read, 2 on a wrong argument, 1 otherwise.
 */
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.ts";
import { closeDb, initDb } from "../src/db/client.ts";
import { listReadSummaries } from "../src/db/summary-points.ts";
import { EmbedRouteMissing } from "../src/summaries/compare/embed-client.ts";
import { capturePromptTimes, huginnReadDeps, isLate, listedSummaries, readPoints, readSummary, summariesToRead } from "../src/summaries/compare/read.ts";
import { SUMMARY_SOURCES } from "../src/summaries/sources.ts";

const DOCUMENT_LIMIT_MS = 120_000;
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
  let done = 0, points = 0, failed = 0, topMemory = 0;
  for (const doc of todo.slice(0, limit)) {
    const memory = process.memoryUsage().rss;
    topMemory = Math.max(topMemory, memory);
    if (memory > MEMORY_LIMIT_BYTES) {
      console.error(`stopped: ${(memory / 1e9).toFixed(1)} GB of memory in use`);
      failed++;
      break;
    }
    try {
      if (dryRun) points += (await readPoints(doc, deps)).points.length;
      else await readSummary(doc, deps, promptTimes, AbortSignal.timeout(DOCUMENT_LIMIT_MS));
      done++;
    } catch (err) {
      failed++;
      console.error(`${doc.collection}/${doc.docId}: ${message(err)}`);
      if (err instanceof EmbedRouteMissing || isLate(err)) break;
    }
    if (done % 100 === 0 && done > 0) console.log(`${done} read, ${Math.round((Date.now() - start) / 1000)} s`);
  }
  console.log(
    `${dryRun ? `Would read ${done} summaries with ${points} points` : `Read ${done} summaries`}, ${failed} failed, ` +
      `${Math.round((Date.now() - start) / 1000)} s, top memory ${Math.round(topMemory / 1e6)} MB`,
  );
  return failed || listings.errors.length ? 1 : 0;
}

if (import.meta.main) {
  const code = await fill(args()).catch((err) => die(message(err), 1));
  await closeDb();
  process.exit(code);
}
