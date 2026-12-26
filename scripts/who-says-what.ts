/**
 * A trial: who says what about one question, collected from saved videos and posts.
 * Code checks every claim, a second model reads each one that is left, and
 * a claim that fails anywhere is dropped, never repaired. Nothing is written to
 * muninn or huginn: the answers land in a folder of their own.
 *
 *   bun scripts/who-says-what.ts --bot <name> --question "<question>" [--documents 60] [--max-usd 10]
 *     [--out <folder>] [--dry-run] [--model <id>] [--reader-model <id>] [--collections <folder>]
 *
 * Needs `DATABASE_URL`: each model call leaves its usual trace there. The same
 * command goes on after a stop: every answer is kept under `<folder>/calls/`,
 * named by its prompt, so a changed rule costs nothing and a changed prompt is
 * asked again. An answer that could not be read is kept too; delete its file to
 * ask again. `--collections` is huginn's collection folder, by default the one
 * in a huginn checkout beside this one: the search answers with parts only, and
 * a quote is checked against the whole text.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fetchKnowledgeApi } from "../src/ai/knowledge-api-client.ts";
import { type BotConfig, discoverAllBots } from "../src/bots/config.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { type FencedOneShotOptions, runFencedOneShot } from "../src/core/fenced-one-shot.ts";
import { closeDb, initDb } from "../src/db/client.ts";
import { isSafeDocId, SUMMARY_SOURCES } from "../src/summaries/sources.ts";
import { type ClaimRow, type Counts, renderPage, renderReport } from "./who-says-what-page.ts";
import {
  type Claim, type Hit, type HuginnDoc, type Piece, type Prompt, type Rule, type Source,
  POST_COLLECTION, checkClaim, checkReader, choosePieces, collectPrompt, linkTo, locate, parseClaims, parseWays, readerPrompt, readSource, waysPrompt,
} from "./who-says-what-rules.ts";

const REPO = path.resolve(import.meta.dir, "..");
const COLLECTIONS = [...SUMMARY_SOURCES.map((s) => s.collection), POST_COLLECTION];
const HITS_PER_WAY = 100;
const CHARS_PER_DOCUMENT = 24_000;
const AT_ONCE = 3;
const FAILURES_IN_A_ROW = 3;

/** List prices in USD per million tokens, input and output, 2026-12. A model that is not here counts as the dearest. */
const PRICES: [prefix: string, input: number, output: number][] = [
  ["claude-opus-5-", 4, 20], ["claude-sonnet-5-", 2, 10], ["claude-haiku-5-", 0.5, 2.5], ["", 10, 50],
];
/** Tokens a call may write before the reserve is too small; the stop at `--max-usd` is as good as these are. */
const RESERVED_OUTPUT = { ways: 2000, collect: 8000, read: 3000 } as const;
/** What a call writes when nothing is odd, and claims in a document; both only for the dry run's estimate. */
const USUAL_OUTPUT = { ways: 500, collect: 1000, read: 400 } as const;
const USUAL_CLAIMS = 2;
type Kind = keyof typeof RESERVED_OUTPUT;

/** Claude Code writes the prompt to a cache, at twice the input price. Three characters to a token is on the high side for English. */
export function priceOf(model: string, chars: number, outputTokens: number): number {
  const [, input, output] = PRICES.find(([prefix]) => model.startsWith(prefix))!;
  return ((chars / 3 + 2000) * 2 * input + outputTokens * output) / 1e6;
}

export interface Answer {
  text: string;
  usd: number;
  inputTokens: number;
  outputTokens: number;
}
export type AskModel = (kind: Kind, model: string, prompt: Prompt) => Promise<Answer>;

export interface Found {
  collection: string;
  id: string;
  hits: Hit[];
}
export interface TrialDeps {
  search: (query: string) => Promise<Found[]>;
  readDoc: (collection: string, id: string) => Promise<HuginnDoc | null>;
  ask: AskModel;
  say: (line: string) => void;
}
export interface TrialOptions {
  question: string;
  documents: number;
  maxUsd: number;
  out: string;
  dryRun: boolean;
  models: { collect: string; read: string };
}

class Stop extends Error {}

/** The model calls of one folder: kept answers first, then a paid one, while the money lasts. */
class Calls {
  readonly dir: string;
  before = 0;
  spent = 0;
  made = 0;
  reused = 0;
  failed = 0;
  inputTokens = 0;
  outputTokens = 0;
  private reserved = 0;
  private failuresInARow = 0;
  constructor(private opts: TrialOptions, private deps: TrialDeps) {
    this.dir = path.join(opts.out, "calls");
    if (!existsSync(this.dir)) return;
    for (const f of readdirSync(this.dir)) if (f.endsWith(".json")) this.before += this.read(path.join(this.dir, f))?.usd ?? 0;
  }
  private read(file: string): Answer | null {
    try {
      const a = JSON.parse(readFileSync(file, "utf8")) as Answer;
      return typeof a.usd === "number" ? a : null;
    } catch {
      return null;
    }
  }
  file(kind: Kind, model: string, p: Prompt): string {
    return path.join(this.dir, `${kind}-${createHash("sha256").update(JSON.stringify([model, p.system, p.user])).digest("hex").slice(0, 20)}.json`);
  }
  async ask(kind: Kind, model: string, p: Prompt): Promise<string> {
    const file = this.file(kind, model, p);
    const old = this.read(file);
    if (typeof old?.text === "string") {
      this.reused++;
      return old.text;
    }
    if (this.failuresInARow >= FAILURES_IN_A_ROW) throw new Stop(`${FAILURES_IN_A_ROW} calls failed one after another.`);
    const reserve = priceOf(model, p.system.length + p.user.length, RESERVED_OUTPUT[kind]);
    const used = this.before + this.spent;
    if (used + this.reserved + reserve > this.opts.maxUsd) {
      throw new Stop(`$${used.toFixed(2)} is used in this folder, and one more call could go over the limit of $${this.opts.maxUsd.toFixed(2)}.`);
    }
    this.reserved += reserve;
    try {
      const a = await this.deps.ask(kind, model, p);
      this.failuresInARow = 0;
      this.count(a);
      save(file, { kind, model, ...a, prompt: p });
      return a.text;
    } catch (err) {
      // What a failed call cost is not known, so it counts as the whole reserve, also in a later run.
      this.failed++;
      this.failuresInARow++;
      this.count({ text: "", usd: reserve, inputTokens: 0, outputTokens: 0 });
      save(file.replace(/\.json$/, `.failed-${Date.now()}.json`), { kind, model, usd: reserve, error: String(err) });
      throw err;
    } finally {
      this.reserved -= reserve;
    }
  }
  private count(a: Answer) {
    this.made++;
    this.spent += a.usd;
    this.inputTokens += a.inputTokens;
    this.outputTokens += a.outputTokens;
  }
}

function save(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const text = typeof data === "string" ? data : `${JSON.stringify(data, null, 1)}\n`;
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
}

interface Chosen {
  question: string;
  ways: string[];
  found: number;
  summaryOnly: number;
  nothingNear: number;
  documents: { source: Source; pieces: Piece[] }[];
}

/** Search each way of asking, and take the documents that hold a person's own words: transcripts first, then posts. */
async function choose(opts: TrialOptions, deps: TrialDeps, ways: string[], words: string[]): Promise<Chosen> {
  const found = new Map<string, Found & { score: number }>();
  for (const way of ways) {
    for (const [rank, f] of (await deps.search(way)).entries()) {
      const key = `${f.collection}/${f.id}`;
      const had = found.get(key) ?? { ...f, hits: [], score: 0 };
      had.hits.push(...f.hits);
      // The search gives places, not scores that can be compared from one search to the next.
      had.score += 1 / (20 + rank);
      found.set(key, had);
    }
  }
  const near: { source: Source; pieces: Piece[]; score: number; held: string[] }[] = [];
  const urls = new Set<string>();
  let summaryOnly = 0;
  let nothingNear = 0;
  for (const f of [...found.values()].sort((a, b) => b.score - a.score)) {
    const doc = await deps.readDoc(f.collection, f.id);
    const source = doc && readSource(f.collection, f.id, doc);
    if (!source) {
      summaryOnly++;
      continue;
    }
    if (source.url && urls.has(source.url)) continue;
    urls.add(source.url);
    const pieces = choosePieces(source, f.hits, words, CHARS_PER_DOCUMENT);
    if (pieces.length) near.push({ source, pieces, score: f.score, held: words.filter((w) => locate(source.text, w)) });
    else nothingNear++;
  }
  // Huginn gives a small collection as much room as a large one, so the place alone puts far-off documents first.
  // The search words a document holds put them right, each worth more the fewer documents hold it.
  const worth = (w: string) => Math.log((near.length + 1) / near.filter((d) => d.held.includes(w)).length);
  for (const d of near) d.score *= 0.1 + d.held.reduce((sum, w) => sum + worth(w), 0);
  near.sort((a, b) => Number(a.source.kind === "post") - Number(b.source.kind === "post") || b.score - a.score);
  return {
    question: opts.question, ways, found: found.size, summaryOnly, nothingNear,
    documents: near.slice(0, opts.documents).map(({ source, pieces }) => ({ source, pieces })),
  };
}

export async function runTrial(opts: TrialOptions, deps: TrialDeps): Promise<Counts | null> {
  const started = performance.now();
  const { say } = deps;
  const runFile = path.join(opts.out, "run.json");
  if (existsSync(runFile)) {
    const had = JSON.parse(readFileSync(runFile, "utf8")) as { question: string };
    if (had.question !== opts.question) throw new Error(`${opts.out} holds another question. Name another folder with --out.`);
  }
  const calls = new Calls(opts, deps);

  if (opts.dryRun) {
    const chosen = await choose(opts, deps, [opts.question], (opts.question.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 4 || /\p{Lu}/u.test(w.slice(1))));
    sayChosen(chosen, say, true);
    const collect = chosen.documents.map((d) => collectPrompt(opts.question, d.source, d.pieces)).reduce((sum, p) => sum + priceOf(opts.models.collect, p.system.length + p.user.length, USUAL_OUTPUT.collect), 0);
    const read = chosen.documents.length * USUAL_CLAIMS * priceOf(opts.models.read, 9000, USUAL_OUTPUT.read);
    say(`About $${(collect + read).toFixed(2)}: $${collect.toFixed(2)} to collect with ${opts.models.collect}, and $${read.toFixed(2)} to read with ${opts.models.read} if ${USUAL_CLAIMS} claims in each document get that far.`);
    say("No model was asked, so this used the question as it stands. A real run asks in more ways first, and finds other documents too.");
    return null;
  }

  mkdirSync(opts.out, { recursive: true });
  chmodSync(opts.out, 0o700);
  save(runFile, { question: opts.question });
  let stoppedBy: string | null = null;
  const stop = (err: unknown) => {
    if (err instanceof Stop) stoppedBy ??= err.message;
    else say(`A call failed: ${err instanceof Error ? err.message : String(err)}`);
  };

  let chosen: Chosen = { question: opts.question, ways: [], found: 0, summaryOnly: 0, nothingNear: 0, documents: [] };
  try {
    const asked = parseWays(await calls.ask("ways", opts.models.collect, waysPrompt(opts.question)));
    if (!asked) say("The other ways of putting the question could not be read, so only the question itself is used.");
    // Kept, so that a run that goes on reads the same documents: huginn's shelves grow in between.
    const file = path.join(opts.out, `documents-${opts.documents}.json`);
    const kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Chosen) : null;
    chosen = kept ?? (await choose(opts, deps, [opts.question, ...(asked?.ways ?? [])], asked?.words ?? []));
    if (!kept) save(file, chosen);
    sayChosen(chosen, say, false);
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    stop(err);
  }

  const rows: (Omit<ClaimRow, "id"> & { doc: number })[] = [];
  const n = { read: 0, unreadable: 0, withoutClaims: 0, broken: 0 };
  const handle = async (doc: number) => {
    const { source, pieces } = chosen.documents[doc]!;
    const answer = parseClaims(await calls.ask("collect", opts.models.collect, collectPrompt(opts.question, source, pieces)));
    n.read++;
    if (!answer) return void n.unreadable++;
    n.broken += answer.broken;
    if (!answer.claims.length) n.withoutClaims++;
    const taken: Claim[] = [];
    for (const claim of answer.claims) {
      const dropped = checkClaim(source, claim);
      if (taken.some((t) => locate(t.quote, claim.quote) || locate(claim.quote, t.quote))) dropped.push("said-twice");
      const link = linkTo(source, claim);
      const row: (typeof rows)[number] = {
        doc, status: dropped.length ? "dropped" : "not read yet", dropped, claim,
        date: claim.said
          ? { when: claim.said.words, knownFrom: `the text's own words; ${source.date.knownFrom} is ${source.date.when || "unknown"}` }
          : { when: source.date.when, knownFrom: source.date.knownFrom + (claim.toldBy ? "; the text does not say when it was said" : "") },
        source: { collection: source.collection, id: source.id, title: source.title, author: source.author, url: link.href, second: link.second },
      };
      rows.push(row);
      if (dropped.length) continue;
      taken.push(claim);
      try {
        row.dropped = checkReader(source, claim, await calls.ask("read", opts.models.read, readerPrompt(source, claim)));
        row.status = row.dropped.length ? "dropped" : "kept";
      } catch (err) {
        stop(err);
      }
    }
  };
  let next = 0;
  const worker = async () => {
    while (next < chosen.documents.length && !stoppedBy) {
      const doc = next++;
      await handle(doc).catch(stop);
      say(`${n.read} of ${chosen.documents.length} documents read, ${rows.length} claims, $${(calls.before + calls.spent).toFixed(2)} used`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));

  const claims: ClaimRow[] = rows.sort((a, b) => a.doc - b.doc).map(({ doc: _doc, ...row }, i) => ({ id: `C${i + 1}`, ...row }));
  const byRule: Partial<Record<Rule, number>> = {};
  for (const rule of claims.flatMap((c) => c.dropped)) byRule[rule] = (byRule[rule] ?? 0) + 1;
  const having = (status: ClaimRow["status"]) => claims.filter((c) => c.status === status).length;
  const notRead = chosen.documents.length - n.read;
  if (!stoppedBy && notRead + having("not read yet") > 0) stoppedBy = "some calls failed.";
  const counts: Counts = {
    question: opts.question, finished: !stoppedBy, stoppedBy,
    documents: { found: chosen.found, summaryOnly: chosen.summaryOnly, nothingNear: chosen.nothingNear, notRead, read: n.read, unreadable: n.unreadable, withoutClaims: n.withoutClaims },
    claims: { collected: claims.length, broken: n.broken, kept: having("kept"), dropped: having("dropped"), notReadYet: having("not read yet"), byRule },
    models: opts.models,
    calls: { made: calls.made, kept: calls.reused, failed: calls.failed, inputTokens: calls.inputTokens, outputTokens: calls.outputTokens, usd: calls.spent, usdBefore: calls.before },
    seconds: (performance.now() - started) / 1000,
  };
  save(path.join(opts.out, "claims.json"), { ...counts, ways: chosen.ways, claims });
  save(path.join(opts.out, "page.html"), renderPage(opts.question, claims));
  save(path.join(opts.out, "report.md"), renderReport(counts));
  return counts;
}

function sayChosen(c: Chosen, say: TrialDeps["say"], list: boolean): void {
  for (const way of c.ways) say(`Asked: ${way}`);
  const chars = (d: Chosen["documents"][number]) => d.pieces.reduce((sum, p) => sum + p.text.length, 0);
  if (list) for (const d of c.documents) say(`${String(chars(d)).padStart(6)} characters  ${d.source.kind}  ${d.source.title}`);
  const posts = c.documents.filter((d) => d.source.kind === "post").length;
  say(`${c.documents.length} documents to read (${c.documents.length - posts} transcripts, ${posts} posts), ${c.documents.reduce((sum, d) => sum + chars(d), 0)} characters. Of ${c.found} found, ${c.summaryOnly} are left out because only a summary is saved, and ${c.nothingNear} because nothing in the text is near the question.`);
}

/** Muninn's fenced one-shot: no tools, a trace, the bot's own connector. */
export function askThroughBot(config: Config, bot: BotConfig, seams: Pick<FencedOneShotOptions, "oneShot" | "tracer"> = {}): AskModel {
  return async (kind, model, prompt) => {
    const r = await runFencedOneShot({
      traceName: `who-says-what:${kind}`, platform: "script", kind: "research", phase: "calling_claude",
      runName: `Who says what: ${kind}`, sourcePage: "/traces", source: "who-says-what",
      prompt: prompt.user, systemPrompt: prompt.system, config, botConfig: { ...bot, model }, timeoutMs: 300_000, ...seams,
    });
    const usd = r.costUsd || priceOf(model, r.inputTokens * 3, r.outputTokens);
    return { text: r.result, usd, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  };
}

async function searchHuginn(baseUrl: string, query: string): Promise<Found[]> {
  // The second scoring (`rerank`) takes long over many collections, and the place in the list is all this needs.
  const q = new URLSearchParams({ q: query, limit: String(HITS_PER_WAY), max_chunks_per_doc: "20", rerank: "false" });
  for (const c of COLLECTIONS) q.append("collection", c);
  const res = (await fetchKnowledgeApi(baseUrl, `/api/search?${q}`, { timeoutMs: 60_000 })) as { results?: { collection: string; id: string; matchedChunks?: { heading?: string | null; content?: string }[] }[] };
  return (res.results ?? []).map((r) => ({ collection: r.collection, id: r.id, hits: (r.matchedChunks ?? []).map((c) => ({ heading: c.heading ?? "", content: c.content ?? "" })) }));
}

async function main(): Promise<number> {
  const { values: v } = parseArgs({
    options: {
      bot: { type: "string" }, question: { type: "string" }, documents: { type: "string", default: "60" }, "max-usd": { type: "string", default: "10" },
      out: { type: "string" }, "dry-run": { type: "boolean", default: false }, model: { type: "string", default: "claude-sonnet-5-6" },
      "reader-model": { type: "string", default: "claude-opus-5-6" }, collections: { type: "string", default: path.resolve(REPO, "../huginn/data/collections") },
    },
  });
  const documents = Number(v.documents);
  const maxUsd = Number(v["max-usd"]);
  if (!v.bot || !v.question?.trim() || !Number.isInteger(documents) || documents < 1 || !(maxUsd > 0)) {
    console.error('usage: bun scripts/who-says-what.ts --bot <name> --question "<question>" [--documents 60] [--max-usd 10] [--out <folder>] [--dry-run]');
    return 2;
  }
  const out = path.resolve(v.out ?? path.join(homedir(), ".muninn", "trials", "who-says-what", new Date().toLocaleDateString("sv-SE")));
  if (!path.relative(REPO, out).startsWith("..")) throw new Error("--out must be outside this checkout: the answers hold quotes from saved material.");
  if (!existsSync(v.collections)) throw new Error(`No collections at ${v.collections}. Name huginn's folder with --collections.`);
  const bot = discoverAllBots().find((b) => b.name === v.bot);
  if (!bot) throw new Error(`There is no bot named ${v.bot} here.`);
  const config = loadConfig();
  if (!v["dry-run"]) initDb(config);
  try {
    const counts = await runTrial(
      { question: v.question.trim(), documents, maxUsd, out, dryRun: v["dry-run"], models: { collect: v.model, read: v["reader-model"] } },
      {
        search: (q) => searchHuginn(config.knowledgeApiUrl, q),
        readDoc: async (collection, id) => {
          const file = Bun.file(path.join(v.collections, collection, "documents", `${id}.json`));
          return isSafeDocId(id) && (await file.exists()) ? ((await file.json()) as HuginnDoc) : null;
        },
        ask: askThroughBot(config, bot),
        say: (line) => console.log(line),
      },
    );
    if (!counts) return 0;
    console.log(`\n${renderReport(counts)}\nWritten to ${out}`);
    return counts.finished ? 0 : 1;
  } finally {
    if (!v["dry-run"]) await closeDb({ timeoutSeconds: 5 });
  }
}

if (import.meta.main) {
  try {
    process.exit(await main());
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
