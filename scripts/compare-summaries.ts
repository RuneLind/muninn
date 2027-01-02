#!/usr/bin/env bun
/**
 * Asks the models which points of chosen summaries the reader had before
 * (`src/summaries/compare/`), as the background job does, and stores the verdicts
 * in the database of DATABASE_URL. The summaries are in `summary_points` already.
 *
 *   bun scripts/compare-summaries.ts --since 2026-12-18 --dry-run
 *   bun scripts/compare-summaries.ts --since 2026-12-18 [--until DAY] [--collection NAME]
 *     [--only ID]… [--limit N] [--again] [--backend cli|anthropic|copilot|vertex] [--at-once N] [--out FILE]
 *
 * The days are the days the summaries were saved, both ends with them. Newest first;
 * a summary with a finished comparison is left out unless `--again` is there.
 * `--dry-run` says which ones and about what it costs on the CLI backend, and asks no model. `--out`
 * writes every verdict with its texts to a JSON file. The job's daily limit does not
 * count what is judged here.
 *
 * Exit 0 when all of them were judged, 2 on a wrong argument, 1 otherwise.
 */
import { parseArgs } from "node:util";
import type { HaikuBackend } from "../src/ai/haiku-direct.ts";
import { discoverAllBots, resolveSummarizerBot } from "../src/bots/config.ts";
import { loadConfig } from "../src/config.ts";
import { closeDb, initDb } from "../src/db/client.ts";
import { summariesSavedBetween, summaryToJudge } from "../src/db/summary-verdicts.ts";
import { judgeSummary, pointsToJudge, routerAsk, type Comparison } from "../src/summaries/compare/judge.ts";
import { isAsked, sumTold, type LookReport } from "../src/summaries/compare/looks.ts";
import { todayOslo } from "../src/utils/date-hash.ts";

const BACKENDS: readonly HaikuBackend[] = ["cli", "anthropic", "copilot", "vertex"];
/** All three looks, for each point the first one is asked about: $0.99 for 266 points on the CLI
 *  backend, which sends about 11,000 tokens of its own with each call. */
const USD_PER_ASKED_POINT = 0.0037;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function die(msg: string, code: number): never {
  console.error(`compare-summaries: ${msg}`);
  process.exit(code);
}

function args() {
  try {
    const { values: v } = parseArgs({
      options: {
        since: { type: "string" },
        until: { type: "string" },
        collection: { type: "string" },
        only: { type: "string", multiple: true },
        limit: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        again: { type: "boolean", default: false },
        backend: { type: "string" },
        "at-once": { type: "string", default: "1" },
        out: { type: "string" },
      },
    });
    const day = (name: string, text: string | undefined) => {
      if (text !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text)))) throw new Error(`--${name} takes a day as YYYY-MM-DD`);
      return text;
    };
    const number = (name: string, text: string | undefined) => {
      if (text !== undefined && !/^[1-9]\d*$/.test(text)) throw new Error(`--${name} takes a positive number`);
      return text === undefined ? undefined : Number(text);
    };
    if (v.backend !== undefined && !BACKENDS.includes(v.backend as HaikuBackend)) throw new Error(`--backend is one of ${BACKENDS.join(", ")}`);
    const since = day("since", v.since);
    if (since === undefined) throw new Error("--since is needed");
    return {
      since,
      until: day("until", v.until),
      collection: v.collection,
      only: v.only && new Set(v.only),
      limit: number("limit", v.limit),
      dryRun: v["dry-run"],
      again: v.again,
      backend: v.backend as HaikuBackend | undefined,
      atOnce: number("at-once", v["at-once"])!,
      out: v.out,
    };
  } catch (err) {
    return die(message(err), 2);
  }
}

type Args = ReturnType<typeof args>;
type Chosen = Awaited<ReturnType<typeof summariesSavedBetween>>;

async function dryRun(chosen: Chosen): Promise<number> {
  let all = 0;
  let asked = 0;
  for (const key of chosen) {
    const summary = (await summaryToJudge(key))!;
    const n = (await pointsToJudge(summary)).filter(isAsked).length;
    all += summary.points.length;
    asked += n;
    console.log(`${todayOslo(summary.savedAt)}  ${n} of ${summary.points.length} points  ${key.collection}/${key.docId}`);
  }
  console.log(`Would judge ${chosen.length} summaries: ${asked} of ${all} points, about $${(asked * USD_PER_ASKED_POINT).toFixed(2)}`);
  return 0;
}

function countsOf(names: string[]): string {
  const n = new Map<string, number>();
  for (const name of names) n.set(name, (n.get(name) ?? 0) + 1);
  return [...n].map(([name, times]) => `${name} ${times}`).join(", ") || "none";
}

function lookLine(look: number, reports: LookReport[]): string {
  const sum = (f: (l: LookReport) => number) => reports.reduce((n, l) => n + f(l), 0);
  const usd = sumTold(reports.map((l) => l.costUsd));
  const price = usd === undefined ? "price not known" : `$${usd.toFixed(3)}`;
  const tokens = (told: (l: LookReport) => number | undefined) => sumTold(reports.map(told)) ?? "an unknown number of";
  return [
    `Look ${look}: ${sum((l) => l.points)} points in ${sum((l) => l.calls)} calls, ${price}`,
    `${tokens((l) => l.inputTokens)} tokens in, ${tokens((l) => l.outputTokens)} out, largest answer ${Math.max(...reports.map((l) => l.largestAnswer))}`,
    `slowest call ${(Math.max(...reports.map((l) => l.slowestMs)) / 1000).toFixed(1)} s`,
    `stops: ${countsOf(reports.flatMap((l) => l.stops))}`,
    `models: ${countsOf(reports.flatMap((l) => l.models))}`,
    `backends: ${countsOf(reports.flatMap((l) => l.backends))}`,
    `wrong answers: ${countsOf(reports.flatMap((l) => l.wrong))}`,
  ].join("; ");
}

async function judge(chosen: Chosen, a: Args): Promise<number> {
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort(new Error("stopped")));
  const bot = resolveSummarizerBot(discoverAllBots());
  const deps = { ask: routerAsk(bot, { backend: a.backend }), now: Date.now, botName: bot?.name };
  const start = Date.now();
  const done: Comparison[] = [];
  const queue = [...chosen];
  const worker = async () => {
    for (let key = queue.shift(); key && !stop.signal.aborted; key = queue.shift()) {
      const r = await judgeSummary(key, deps, stop.signal);
      if (!r) continue;
      done.push(r);
      // Written after each one: a run that is stopped keeps what it paid for.
      if (a.out) await Bun.write(a.out, JSON.stringify(done, null, 1));
      const c = r.counts;
      const what = c ? `${c.counted} points: ${c.had} had, ${c.part} in part` : (r.error?.text ?? "its points changed under way");
      console.log(`${done.length} of ${chosen.length}  ${r.outcome}  ${what}  ${key.collection}/${key.docId}`);
    }
  };
  const ended = await Promise.allSettled(Array.from({ length: Math.min(a.atOnce, queue.length) }, worker));
  for (const e of ended) if (e.status === "rejected") console.error(`stopped: ${message(e.reason)}`);

  for (const look of [1, 2, 3]) {
    const reports = done.flatMap((r) => r.looks.filter((l) => l.look === look));
    if (reports.length > 0) console.log(lookLine(look, reports));
  }
  const judged = done.filter((r) => r.outcome === "done").length;
  console.log(`${judged} of ${chosen.length} summaries judged in ${Math.round((Date.now() - start) / 1000)} s`);
  return judged === chosen.length ? 0 : 1;
}

async function main(a: Args): Promise<number> {
  initDb(loadConfig());
  const chosen = (await summariesSavedBetween({ since: a.since, until: a.until, collection: a.collection, judgedToo: a.again }))
    .filter((key) => !a.only || a.only.has(key.docId))
    .slice(0, a.limit);
  return a.dryRun ? dryRun(chosen) : judge(chosen, a);
}

if (import.meta.main) {
  const code = await main(args()).catch((err) => die(message(err), 1));
  // The traces and usage rows of the last summary are written behind its calls.
  await Bun.sleep(500);
  await closeDb();
  process.exit(code);
}
