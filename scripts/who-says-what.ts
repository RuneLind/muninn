/**
 * A trial: who says what about one question, in their own words, from saved videos.
 * One model picks the claims out of whole transcripts, code checks what code can know,
 * and two readers with two different models check each claim. One that fails anywhere
 * is dropped, never repaired. Nothing is written to muninn's wikis or to huginn.
 *
 *   bun scripts/who-says-what.ts --bot <name> --question "<question>" [--documents 60] [--max-usd 10]
 *     [--out <folder>] [--dry-run] [--model <id>] [--last-reader <id>] [--collections <folder>]
 *
 * The same command goes on after a stop, with a higher `--max-usd` when the limit stopped
 * it: the limit is for the folder, not for one run. Answers are kept under
 * `<folder>/calls/`, named by their prompt, and the texts in `<folder>/documents.json`, a list
 * that is made once. The page, the claims and the report are always made from those two. A run
 * reads the first `--documents` of the list, and those further down that already have an answer.
 * An answer that cannot be read counts as none. Prices are in `<folder>/money.jsonl`; a call with
 * no price there counts as the most it was thought to cost. A folder is refused when it has answers
 * about documents and no list that can be read, or any answer and no price that can be read.
 * While a run goes on, `report.md` only says when it began.
 * `--collections` is the folder where huginn keeps its documents, which are read there whole.
 * To stop a run without losing the calls under way, `kill` the process id it prints:
 * Ctrl-C reaches the `claude` programs too, and their answers are lost.
 * The bot must run on claude-cli or claude-sdk: the others give no price for a call.
 * Needs `DATABASE_URL`, where each call leaves its usual trace. Claude Code also saves each
 * call, the transcript with it, under `~/.claude/projects/`. No CLAUDE.md, memory, tool or MCP
 * server reaches a call. On claude-cli what a SessionStart or UserPromptSubmit hook prints does,
 * the bot's or the owner's, and so do `outputStyle` and `language` from the bot folder's settings;
 * a Stop hook that blocks makes the model answer a second time.
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { accessSync, appendFileSync, chmodSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fetchKnowledgeApi } from "../src/ai/knowledge-api-client.ts";
import { refuseInsideRepo } from "../src/benchmarks/model-bench/bench-folder.ts";
import { type BotConfig, discoverAllBots } from "../src/bots/config.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { type FencedOneShotOptions, runFencedOneShot } from "../src/core/fenced-one-shot.ts";
import { closeDb, initDb } from "../src/db/client.ts";
import { isSafeDocId } from "../src/summaries/sources.ts";
import { type ClaimRow, type Counts, furtherDown, many, type Reason, renderPage, renderReport, renderStart } from "./who-says-what-page.ts";
import {
  type HuginnDoc, type Prompt, type Source,
  checkClaim, checkReader, collectPrompt, dayOnCard, linkTo, parseClaims, parseWays, readerPrompt, readSource, sameWords, stands, waysPrompt,
} from "./who-says-what-rules.ts";

/** Where videos are saved; `x-articles` holds the videos posted on X beside articles, which have no transcript. */
const COLLECTIONS = ["youtube-summaries", "vimeo-summaries", "tiktok-summaries", "x-articles"];
const AT_ONCE = 3;
const FAILURES_IN_A_ROW = 3;
/** On Linux a call that Ctrl-C ends can fail before this process has run its own handler for it. */
const SIGNAL_ARRIVES_MS = 50;
const MAX_OUTPUT_TOKENS = 8000;

/** USD per million tokens, input and output, from Anthropic's price page 2026-12-26. */
const PRICES: Record<string, [input: number, output: number]> = { "claude-opus-5-6": [4, 20], "claude-sonnet-5-6": [2, 10] };

/** What a call may cost: twice the input price, as for a cache write, and more tokens to the text than English has. */
export function mayCost(model: string, p: Prompt, outputTokens = MAX_OUTPUT_TOKENS): number {
  const [input, output] = PRICES[model]!;
  return ((Buffer.byteLength(p.system + p.user) / 2.5 + 3000) * 2 * input + outputTokens * output) / 1e6;
}

/** `usd` is null when the connector gives no price. */
export type AskModel = (kind: string, model: string, prompt: Prompt) => Promise<{ text: string; usd: number | null }>;
export interface TrialDeps {
  search: (query: string) => Promise<{ collection: string; id: string }[]>;
  readDoc: (collection: string, id: string) => Promise<HuginnDoc | null>;
  ask: AskModel;
  say: (line: string) => void;
}
export interface TrialOptions {
  question: string;
  documents: number;
  maxUsd: number;
  out: string;
  models: Counts["models"];
}

class Stop extends Error {}
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** On one line, with at most 300 characters. */
const short = (err: unknown) => message(err).replace(/\s+/g, " ").trim().replace(/^(.{299}).{2,}$/u, "$1…");

function save(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, typeof data === "string" ? data : `${JSON.stringify(data, null, 1)}\n`);
  renameSync(`${file}.part`, file);
}
/** Null when the file is not there or cannot be read. */
function load<T>(file: string, read: (text: string) => T = JSON.parse): T | null {
  try {
    return read(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The model calls of one folder: a kept answer when there is one, else a paid one while the money lasts. */
export class Calls {
  private money: string;
  private prices = new Map<string, { max: number; usd?: number }>();
  private startedWith: number;
  /** The names of the answers that were there at the start. */
  readonly answers: string[];
  byHand = false;
  /** The calls of this run that failed, and what the last one said. */
  readonly failed = { all: 0, last: "" };
  private inARow = 0;
  private underWay = 0;
  /** Called when a call is done. */
  private waiting: (() => void)[] = [];

  constructor(private dir: string, private maxUsd: number, private askModel: AskModel) {
    this.money = path.join(dir, "money.jsonl");
    const answers = path.join(dir, "calls");
    try {
      mkdirSync(answers, { recursive: true });
      accessSync(answers, constants.W_OK | constants.X_OK);
      const inside = readdirSync(answers);
      for (const f of inside) if (!statSync(path.join(answers, f)).isFile()) throw new Error(`${path.join(answers, f)} is no file`);
      this.answers = inside.filter((f) => f.endsWith(".json"));
    } catch (err) {
      throw new Error(`${answers} cannot take an answer: ${message(err)}. Put that right, or name another folder with --out.`);
    }
    for (const line of load(this.money, (text) => text.split("\n")) ?? []) {
      try {
        const { id, ...rest } = JSON.parse(line) as { id: string; max: number; usd?: number };
        this.prices.set(id, { ...this.prices.get(id), ...rest });
      } catch { /* Empty, or cut off with the run that wrote it. Its call never started, or has no price and counts as the most. */ }
    }
    if (this.answers.length && !(this.used() > 0)) throw new Error(`${this.money} does not say what the answers beside it cost. Name another folder with --out.`);
    this.startedWith = this.used();
  }
  private used = () => [...this.prices.values()].reduce((sum, p) => sum + (p.usd ?? p.max), 0);
  /** No new call starts, and answers that are kept can still be read. */
  get stopped(): boolean {
    return this.byHand || this.inARow >= FAILURES_IN_A_ROW;
  }
  fits = (max: number, limit = this.maxUsd) => this.used() + max <= limit;
  counts(): Omit<Counts["money"], "limitReached"> {
    const all = [...this.prices.values()];
    return {
      calls: all.length, withoutPrice: all.filter((p) => p.usd === undefined).length, overThought: all.filter((p) => (p.usd ?? 0) > p.max).length,
      usd: this.used(), usdThisRun: this.used() - this.startedWith, maxUsd: this.maxUsd,
    };
  }
  private file(kind: string, model: string, p: Prompt): string {
    return path.join(this.dir, "calls", `${kind}-${createHash("sha256").update(JSON.stringify([model, p.system, p.user])).digest("hex").slice(0, 20)}.json`);
  }
  kept(kind: string, model: string, p: Prompt): string | null {
    const text = load<{ text: unknown }>(this.file(kind, model, p))?.text;
    return typeof text === "string" ? text : null;
  }
  async ask(kind: string, model: string, p: Prompt, keep: (text: string) => boolean = () => true): Promise<string> {
    const old = this.kept(kind, model, p);
    if (old !== null) return old;
    const max = mayCost(model, p);
    // Most of what is held for a call under way comes back when it is done.
    while (!this.fits(max) && this.underWay) await new Promise<void>((done) => this.waiting.push(done));
    if (this.stopped || !this.fits(max)) throw new Stop(this.stopped ? "The run was stopped." : "The money is short.");
    const id = crypto.randomUUID();
    const note = (line: { max: number; usd?: number }, more: object = {}) => {
      // The line break comes first, so that half a line before it spoils nothing.
      appendFileSync(this.money, `\n${JSON.stringify({ id, ...line, ...more })}`);
      this.prices.set(id, line);
    };
    this.underWay++;
    try {
      note({ max }, { kind, model, at: new Date().toISOString() });
      const { text, usd } = await this.askModel(kind, model, p);
      if (usd !== null) note({ max, usd });
      if (keep(text)) save(this.file(kind, model, p), { kind, model, text, usd, prompt: p });
      // An answer that comes after the end does not open the run again.
      if (!this.stopped) this.inARow = 0;
      return text;
    } catch (err) {
      this.failed.all++;
      this.failed.last = short(err);
      this.inARow++;
      await Bun.sleep(SIGNAL_ARRIVES_MS);
      throw err;
    } finally {
      this.underWay--;
      for (const done of this.waiting.splice(0)) done();
    }
  }
}

const PAID = "answers already paid for are used again.";

/** Why calls are left to make. `left` is what each of them could cost. */
function whyCallsAreLeft(calls: Calls, left: number[]): Reason[] {
  const { failed } = calls;
  const { usd, maxUsd } = calls.counts();
  const tooDear = left.filter((max) => !calls.fits(max));
  const command = `The same command${tooDear.length ? " with a higher `--max-usd`" : ""}`;
  const why: Reason[] = [];
  if (calls.byHand) why.push({ why: "It was stopped by hand.", helps: `${command} goes on where it stopped: ${PAID}` });
  if (failed.all) why.push({ why: `${many(failed.all, "call")} failed.${failed.last && ` The last one said: "${failed.last}".`}`, helps: `${command} asks ${failed.all === 1 ? "it" : "them"} again: ${PAID}` });
  if (tooDear.length) {
    const cheapest = Math.min(...tooDear);
    const cents = Math.floor((usd + cheapest) * 100);
    // Asked of `fits`, because 0.1 + 0.2 is more than 0.3 here.
    const limit = (calls.fits(cheapest, cents / 100) ? cents : cents + 1) / 100;
    why.push({ why: `The money is short: $${usd.toFixed(2)} of $${maxUsd.toFixed(2)} is used, and the cheapest call that does not fit needs a limit of $${limit.toFixed(2)}.`, helps: `A higher \`--max-usd\` is needed: ${PAID}` });
  }
  return why;
}

interface Found {
  ways: string[];
  /** Best first. All of them, so that a later run with more documents goes on in the same list. */
  near: Source[];
  leftOut: Pick<Counts["documents"], "found" | "noTranscript" | "missing" | "sameAddress" | "nothingNear">;
}

/** Search each way of asking, and rank by the places in the searches and by how rare the search words are that a document holds. */
export async function findDocuments(deps: Pick<TrialDeps, "search" | "readDoc">, ways: string[], words: string[]): Promise<Found> {
  const scores = new Map<string, { collection: string; id: string; score: number }>();
  for (const way of ways) {
    for (const [rank, { collection, id }] of (await deps.search(way)).entries()) {
      const had = scores.get(`${collection}/${id}`) ?? { collection, id, score: 0 };
      had.score += 1 / (20 + rank);
      scores.set(`${collection}/${id}`, had);
    }
  }
  const leftOut = { found: scores.size, noTranscript: 0, missing: 0, sameAddress: 0, nothingNear: 0 };
  const near: { source: Source; score: number; held: string[] }[] = [];
  const urls = new Set<string>();
  for (const f of [...scores.values()].sort((a, b) => b.score - a.score)) {
    const doc = await deps.readDoc(f.collection, f.id);
    const source = doc && readSource(f.collection, f.id, doc);
    // «Kite 4» finds «Kite 4.5» too: the trial chose its documents that way.
    const held = source ? words.filter((w) => stands(source.text, w, true)) : [];
    if (!doc) leftOut.missing++;
    else if (!source) leftOut.noTranscript++;
    else if (source.url && urls.has(source.url)) leftOut.sameAddress++;
    else if (!held.length) leftOut.nothingNear++;
    else near.push({ source, score: f.score, held });
    if (source) urls.add(source.url);
  }
  // Huginn gives a small collection as much room as a large one, so the place alone puts far-off documents first.
  const worth = (w: string) => Math.log((near.length + 1) / near.filter((d) => d.held.includes(w)).length);
  for (const d of near) d.score *= 0.1 + d.held.reduce((sum, w) => sum + worth(w), 0);
  return { ways, near: near.sort((a, b) => b.score - a.score).map((d) => d.source), leftOut };
}

/** One document from its transcript to checked claims. `ask` gives null for an answer that is not there yet. */
export async function readDocument(o: TrialOptions, s: Source, ask: (kind: string, model: string, p: Prompt) => Promise<string | null>) {
  const answer = await ask("collect", o.models.collect, collectPrompt(o.question, s));
  const parsed = answer === null ? null : parseClaims(answer);
  const rows: ClaimRow[] = [];
  for (const claim of parsed?.claims ?? []) {
    const id = `c${createHash("sha256").update(JSON.stringify([s.collection, s.id, claim.quote])).digest("hex").slice(0, 12)}`;
    const { href, second } = linkTo(s, claim.quote);
    const row: ClaimRow = {
      id, status: "waiting", dropped: checkClaim(s, claim), claim, day: dayOnCard(s), readers: [],
      source: { collection: s.collection, id: s.id, title: s.title, author: s.author, url: href, second },
    };
    const taken = rows.filter((r) => r.status !== "dropped");
    if (taken.some((r) => sameWords(r.claim.quote, claim.quote))) row.dropped.push("same-quote");
    if (taken.filter((r) => sameWords(r.claim.speaker, claim.speaker)).length >= 3) row.dropped.push("over-three");
    rows.push(row);
    for (const model of [o.models.collect, o.models.last]) {
      if (row.dropped.length) break;
      const read = await ask("read", model, readerPrompt(s, claim));
      if (read === null) break;
      row.readers.push(read);
      row.dropped = checkReader(s, claim, read);
    }
    row.status = row.dropped.length ? "dropped" : row.readers.length === 2 ? "kept" : "waiting";
  }
  return { rows, broken: parsed?.broken ?? 0, state: answer === null ? "notRead" as const : !parsed ? "unreadable" as const : rows.length ? "withClaims" as const : "withoutClaims" as const };
}

/** Refuses a folder that is not for this question, and changes nothing in it. */
function checkFolder(o: TrialOptions): void {
  const run = path.join(o.out, "question.json");
  if (!existsSync(run)) {
    // A run that is just beginning, or was cut off there, has only these; `.DS_Store` is Finder's.
    const others = existsSync(o.out) ? readdirSync(o.out).filter((f) => !["lock.db", "lock.db-journal", "question.json.part", ".DS_Store"].includes(f)) : [];
    if (others.length) throw new Error(`${o.out} holds other files and no run. Name another folder with --out.`);
    return;
  }
  const question = load<{ question: unknown }>(run)?.question;
  if (typeof question !== "string") throw new Error(`${run} cannot be read, so which question the folder is for is not known. Name another folder with --out.`);
  if (question !== o.question) throw new Error(`${o.out} holds another question. Name another folder with --out.`);
}

/** The folder's list of documents, or null when it is still to be made: that happens once, before the first document is read. */
function openList(file: string, answers: string[]): Found | null {
  const found = load<Found>(file);
  const read = existsSync(file) || answers.some((f) => f.startsWith("collect-"));
  if (read && !(Array.isArray(found?.near) && found.near.length)) throw new Error(`${file} is not there or cannot be read, and a folder's list is made only once. Name another folder with --out.`);
  return found;
}

/** The system lets go of it when the process ends, however it ends. */
function lockFolder(dir: string): Database {
  const file = path.join(dir, "lock.db");
  let lock: Database | null = null;
  try {
    lock = new Database(file);
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (err) {
    lock?.close();
    throw new Error((err as { code?: string }).code === "SQLITE_BUSY" ? `Another run is going on in ${dir}.` : `${file}: ${message(err)}`);
  }
}

export async function runTrial(o: TrialOptions, deps: TrialDeps, signal?: AbortSignal): Promise<Counts> {
  const started = performance.now();
  for (const m of Object.values(o.models)) if (!PRICES[m]) throw new Error(`The price of ${m} is not known here, so what a run costs could not be held.`);
  if (o.models.collect === o.models.last) throw new Error("The two readers must be two different models.");
  checkFolder(o);
  mkdirSync(o.out, { recursive: true });
  const lock = lockFolder(o.out);
  try {
    const run = path.join(o.out, "question.json");
    if (!existsSync(run)) save(run, { question: o.question });
    const calls = new Calls(o.out, o.maxUsd, deps.ask);
    const list = path.join(o.out, "documents.json");
    let found = openList(list, calls.answers);
    chmodSync(o.out, 0o700);
    signal?.addEventListener("abort", () => (calls.byHand = true));
    /** The first `--documents`, and those further down that have an answer: a smaller number loses no claim, and no document is bought for it. */
    const toRead = (near: Source[]) => near.filter((s, i) => i < o.documents || calls.kept("collect", o.models.collect, collectPrompt(o.question, s)) !== null);
    let documents = toRead(found?.near ?? []);

    const write = async (ended: Reason | null): Promise<Counts> => {
      // One after the other: `places` remembers one long text.
      const done: Awaited<ReturnType<typeof readDocument>>[] = [];
      /** What each call could cost that is still to be made. */
      const left = found ? [] : [mayCost(o.models.collect, waysPrompt(o.question))];
      const kept = async (...[kind, model, p]: Parameters<AskModel>) => {
        const text = calls.kept(kind, model, p);
        if (text === null) left.push(mayCost(model, p));
        return text;
      };
      for (const s of documents) done.push(await readDocument(o, s, kept));
      const rows = done.flatMap((d) => d.rows);
      const states = (state: (typeof done)[number]["state"]) => done.filter((d) => d.state === state).length;
      const having = (status: ClaimRow["status"]) => rows.filter((r) => r.status === status).length;
      const byRule: Counts["claims"]["byRule"] = {};
      for (const rule of rows.flatMap((r) => r.dropped)) byRule[rule] = (byRule[rule] ?? 0) + 1;
      const counts: Counts = {
        question: o.question, stoppedBy: ended ? [ended] : left.length ? whyCallsAreLeft(calls, left) : null, models: o.models,
        documents: {
          ...(found?.leftOut ?? { found: 0, noTranscript: 0, missing: 0, sameAddress: 0, nothingNear: 0 }), overLimit: (found?.near.length ?? 0) - documents.length,
          withClaims: states("withClaims"), withoutClaims: states("withoutClaims"), unreadable: states("unreadable"), notRead: states("notRead"),
        },
        claims: { collected: rows.length, kept: having("kept"), dropped: having("dropped"), waiting: having("waiting"), broken: done.reduce((n, d) => n + d.broken, 0), byRule },
        furtherDown: Math.max(0, documents.length - o.documents),
        characters: documents.reduce((n, s, i) => n + (done[i]!.state === "notRead" ? 0 : s.text.length), 0),
        money: { ...calls.counts(), limitReached: !ended && left.some((max) => !calls.fits(max)) }, seconds: (performance.now() - started) / 1000,
      };
      save(path.join(o.out, "claims.json"), { ...counts, ways: found?.ways ?? [], rows });
      save(path.join(o.out, "page.html"), renderPage(counts, rows));
      save(path.join(o.out, "report.md"), renderReport(counts));
      return counts;
    };

    // What stands there while it goes on, and if this process is killed.
    save(path.join(o.out, "report.md"), renderStart(o.question, new Date(), existsSync(path.join(o.out, "page.html"))));
    const say = (err: unknown) => deps.say(`A call failed: ${message(err)}`);
    // A call that is not made is an answer that is not there yet: a cheaper one may still fit.
    const ask = (...a: Parameters<Calls["ask"]>) => calls.ask(...a).catch((err) => { if (err instanceof Stop) return null; throw err; });
    let ended: Reason | null = null;
    try {
      if (!found) {
        // An answer that cannot be read is not kept, or the next run would read it again.
        const answer = (await ask("ways", o.models.collect, waysPrompt(o.question), (t) => parseWays(t) !== null).catch(say)) ?? null;
        const asked = answer === null ? null : parseWays(answer);
        if (asked) {
          const now = await findDocuments(deps, [o.question, ...asked.ways], asked.words);
          found = now;
          documents = toRead(now.near);
          if (now.near.length) save(list, now);
          else {
            const some = now.leftOut.found > 0;
            ended = {
              why: some ? "No document that the search found can be used." : "The search found no document.",
              helps: `Put the question in other words in a folder of its own (\`--out\`), ${some ? "save videos about it, or check `--collections`. The counts below say why documents were left out." : "or save videos about it."}`,
            };
          }
        } else if (answer !== null) {
          ended = { why: "The answer with other ways of putting the question could not be read, so no documents were chosen.", helps: "Run the same command again: it asks the model once more. Or put the question in other words, in a folder of its own (`--out`)." };
        }
      }
      if (documents.length > o.documents) deps.say(furtherDown(documents.length - o.documents));
      if (found && !ended) deps.say(`${documents.length} documents to read, ${documents.reduce((n, s) => n + s.text.length, 0)} characters, of ${found.leftOut.found} found.`);
      let next = 0;
      const worker = async () => {
        while (next < documents.length && !calls.stopped) {
          const s = documents[next++]!;
          await readDocument(o, s, ask).catch(say);
          deps.say(`${next} of ${documents.length} documents begun, $${calls.counts().usd.toFixed(2)} used or held`);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
    } catch (err) {
      const said = short(err);
      ended = { why: `The run ended on an error${said && `: "${said}"`}.`, helps: `The same command tries again: ${PAID} If it ends the same way, that has to be put right first.` };
    }
    return await write(ended);
  } finally {
    lock.close();
  }
}

/** Muninn's fenced one-shot: no tools, a trace, the bot's own connector. */
export function askThroughBot(config: Config, bot: BotConfig, seams: Pick<FencedOneShotOptions, "oneShot" | "tracer"> = {}): AskModel {
  return async (kind, model, prompt) => {
    const r = await runFencedOneShot({
      traceName: `who-says-what:${kind}`, platform: "script", kind: "research", phase: "calling_claude", runName: `Who says what: ${kind}`, sourcePage: "/traces",
      source: "who-says-what", prompt: prompt.user, systemPrompt: prompt.system, config, botConfig: { ...bot, model }, timeoutMs: 600_000, ...seams,
    });
    return { text: r.result, usd: r.costUsd || null };
  };
}

/** The connectors that pass on a price. With the others every call would count as the most it could cost. */
const GIVE_A_PRICE = ["claude-cli", "claude-sdk"];

async function searchHuginn(baseUrl: string, query: string): Promise<{ collection: string; id: string }[]> {
  const q = new URLSearchParams({ q: query, limit: "100", rerank: "false" });
  for (const c of COLLECTIONS) q.append("collection", c);
  const res = (await fetchKnowledgeApi(baseUrl, `/api/search?${q}`, { timeoutMs: 60_000 })) as { results?: { collection: string; id: string }[] };
  return (res.results ?? []).map(({ collection, id }) => ({ collection, id }));
}

const folderName = (question: string) => question.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join("-").slice(0, 80) ?? "question";

async function main(): Promise<number> {
  const { values: v } = parseArgs({
    options: {
      bot: { type: "string" }, question: { type: "string" }, documents: { type: "string", default: "60" }, "max-usd": { type: "string", default: "10" },
      out: { type: "string" }, "dry-run": { type: "boolean", default: false }, model: { type: "string", default: "claude-sonnet-5-6" },
      "last-reader": { type: "string", default: "claude-opus-5-6" }, collections: { type: "string", default: path.resolve(import.meta.dir, "../../huginn/data/collections") },
    },
  });
  const question = v.question?.trim();
  const documents = Number(v.documents);
  const maxUsd = Number(v["max-usd"]);
  if (!v.bot || !question || !Number.isInteger(documents) || documents < 1 || !(maxUsd > 0)) {
    console.error('usage: bun scripts/who-says-what.ts --bot <name> --question "<question>" [--documents 60] [--max-usd 10] [--out <folder>] [--dry-run]');
    return 2;
  }
  const o: TrialOptions = {
    question, documents, maxUsd, models: { collect: v.model, last: v["last-reader"] },
    out: path.resolve(v.out ?? path.join(homedir(), ".muninn", "trials", "who-says-what", folderName(question))),
  };
  await refuseInsideRepo(o.out);
  if (!existsSync(v.collections)) throw new Error(`No collections at ${v.collections}. Name huginn's folder with --collections.`);
  const bot = discoverAllBots().find((b) => b.name === v.bot);
  if (!bot) throw new Error(`There is no bot named ${v.bot} here.`);
  const connector = bot.connector ?? "claude-cli";
  if (!v["dry-run"] && !GIVE_A_PRICE.includes(connector)) throw new Error(`The bot ${bot.name} runs on ${connector}, which gives no price for a call, so what a run costs could not be held. Name a bot that runs on ${GIVE_A_PRICE.join(" or ")}.`);
  // A call is asked once, so a cache write is money for nothing; the cap is what `mayCost` holds money for.
  process.env.DISABLE_PROMPT_CACHING = "1";
  process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(MAX_OUTPUT_TOKENS);
  // Else the bot's persona, muninn's CLAUDE.md, the owner's own and their memory come into every call.
  process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
  const config = loadConfig();
  const deps: TrialDeps = {
    search: (q) => searchHuginn(config.knowledgeApiUrl, q),
    readDoc: async (collection, id) => (isSafeDocId(id) ? load<HuginnDoc>(path.join(v.collections, collection, "documents", `${id}.json`)) : null),
    ask: askThroughBot(config, bot),
    say: (line) => console.log(line),
  };
  if (v["dry-run"]) {
    if (existsSync(path.join(o.out, "documents.json"))) console.log(`${o.out} holds a list of documents already. What follows is for a new folder.`);
    const words = question.match(/[\p{L}\p{N}]+/gu) ?? [];
    const long = words.filter((w) => w.length > 4 || /\p{Lu}/u.test(w.slice(1)));
    const { near, leftOut } = await findDocuments(deps, [question], long.length ? long : words);
    const chosen = near.slice(0, documents);
    for (const s of chosen) console.log(`${String(s.text.length).padStart(7)} characters  ${s.title}`);
    const usd = chosen.reduce((sum, s) => sum + mayCost(o.models.collect, collectPrompt(question, s), 1000), 0);
    console.log(`${JSON.stringify(leftOut)}, ${chosen.length} to read. To collect: at most about $${usd.toFixed(2)}, and the readers come on top.`);
    console.log("No model was asked, so this used the question as it stands. A real run asks in more ways, and finds other documents too.");
    return 0;
  }
  initDb(config);
  const byHand = new AbortController();
  const stopping = {
    SIGINT: "Stopping. Ctrl-C ends the calls under way too: their answers are lost, and each counts as the most it could cost.",
    SIGTERM: "Stopping when the calls under way are done.",
  };
  for (const [sign, words] of Object.entries(stopping)) process.once(sign, () => (console.log(words), byHand.abort()));
  console.log(`To stop it without losing the calls under way: kill ${process.pid}`);
  try {
    const counts = await runTrial(o, deps, byHand.signal);
    console.log(`\n${renderReport(counts)}\nWritten to ${o.out}`);
    return counts.stoppedBy ? 1 : 0;
  } finally {
    await closeDb({ timeoutSeconds: 5 });
  }
}

if (import.meta.main) {
  try {
    process.exit(await main());
  } catch (err) {
    console.error(message(err));
    process.exit(1);
  }
}
