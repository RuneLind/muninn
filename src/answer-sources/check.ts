/**
 * Finds the place on a wiki page for each claim of an answer, and says how much
 * of the claim the place says. Rules: `CLAUDE.md` in this folder.
 */
import path from "node:path";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { ToolCall } from "../types.ts";
import type { Tracer } from "../tracing/tracer.ts";
import { acceptedOrigins } from "../auth/origin.ts";
import { isAuthenticatingInstance, policyAllowedOrigins, policyDashboardPort } from "../auth/policy.ts";
import { classifyFailure } from "../ai/failure.ts";
import { executeOneShot } from "../ai/one-shot.ts";
import { isReportIntentTool, isToolNamed } from "../ai/stream-parser.ts";
import { tracedOneShot } from "../core/traced-one-shot.ts";
import { CLAIMS_VERSION, bareAddress, claimsOf } from "../format/claims.ts";
import { getLog } from "../logging.ts";
import { sha256 } from "../utils/date-hash.ts";
import { isMarkdownWikiPath } from "../wiki/page-text.ts";
import { maySendWikiFile } from "../wiki/readonly.ts";
import { resolveWikiRequest } from "../wiki/registry.ts";
import { realRoot } from "../wiki/root-forms.ts";
import { getWikiRegistry } from "../wiki/registry-memo.ts";
import { getWikiIndex, readWikiPage, stripFrontmatter } from "../wiki/store.ts";
import { MAX_CHECKED_CLAIMS, SOURCE_CHECK_LIMIT_MS } from "./limits.ts";
import { wordsAndText, type TextAround } from "./nearby.ts";
import { restsOnOthers } from "./other-sources.ts";
import { cutPage, fetchedPieces, onlyGaveError, returnedText, type CutPage, type FetchedPiece, type TableCells } from "./pieces.ts";
import { PLACES_SYSTEM, WORDS_SYSTEM, placesPrompt, wordsPrompt } from "./prompts.ts";
import type { WhichPlace } from "./same-words.ts";
import { whichPlace } from "./which-place.ts";
import { wordsIn } from "./words.ts";
import { OWN_WORDS, loggedError } from "../observability/logged-error.ts";

const log = getLog("answer-sources");

export interface AnswerSourcesInput {
  config: Config;
  /** Used as it comes: connector, address, model and thinking. */
  bot: BotConfig;
  /** The tools that read the wiki, by their own names (`isToolNamed`). What the
   *  answer names from any other tool is another source. */
  wikiTools: readonly string[];
  tracer: Tracer;
  question: string;
  /** The reader's message before the question, when there is one. */
  earlier?: string | null;
  /** The markdown the bot wrote, with its sums already as plain text. */
  answer: string;
  toolCalls: readonly Pick<ToolCall, "name" | "input" | "output">[];
  /** The time both calls have together, from now; {@link SOURCE_CHECK_LIMIT_MS} when absent. */
  limitMs?: number;
  /** Told as each of the two readings begins. */
  onStep?: (step: CheckStep) => void;
  /** Test seam. */
  oneShot?: typeof executeOneShot;
}

/** 1: finds the place of each claim. 2: compares the words; left out when no claim has a place to compare with. */
export type CheckStep = 1 | 2;

/** `full`: the place says all of the claim. `half`: a part. `red`: the place
 *  says something else. `none`: no place. `opens`: the claim only opens a list. */
export type ClaimMark = "full" | "half" | "red" | "none" | "opens" | "unchecked";

export interface ClaimPlace extends WhichPlace {
  wiki: string;
  relPath: string;
  title: string;
  /** The nearest heading above, as the page has it, or "". */
  heading: string;
  /** The words as the page has them, markdown and all: a sentence, a list item
   *  or a whole table row. */
  sentence: string;
  /** Set when the place is a table row. */
  row?: TableCells;
  /** The words of the claim that neither the place, its heading and column names, nor `around` says. */
  missing: string[];
  /** What the card shows, as its reader sees it. */
  around: TextAround;
  /** The page's fingerprint when it was read, as `GET /api/wiki/page` sends it. */
  hash: string;
}

export interface CheckedClaim {
  /** Counts from 1, as `claimsOf` does. */
  n: number;
  text: string;
  mark: ClaimMark;
  /** Always set on `full`, `half` and `red`, never on the others. */
  place?: ClaimPlace;
  /** On `full` and `half` only: whether call 2 gave nothing usable for the claim. False is stored
   *  too, so that a row from before this field is not taken for one that was read. */
  unread?: boolean;
}

interface CheckFacts {
  model: string;
  ms: number;
  claimsVersion: number;
}

type Outcome =
  | { status: "done"; claims: CheckedClaim[] }
  | { status: "left_out"; reason: LeftOutReason };

export type LeftOutReason = "other_source" | "no_wiki_text";

/** `time_up`: the limit was reached. `first_call`: call 1 failed or gave nothing
 *  usable, with time left. `internal`: a fault in our own code, and no word on the model. */
export type FailedReason = "first_call" | "time_up" | "internal";

export type AnswerSourcesResult = CheckFacts & (Outcome | { status: "failed"; reason: FailedReason });

interface SourcePage {
  wiki: string;
  relPath: string;
  title: string;
  /** The file's name without its ending, as the prompts name the page. */
  name: string;
  hash: string;
  cut: CutPage;
  pieces: FetchedPiece[];
}

/** An address in an answer, with a host or without one. It never reaches past `](`,
 *  where the text of a link ends. */
const ADDRESS_RE = /(?:https?:\/\/|(?<![\p{L}\p{N}.~:%/-]_{0,2})\/)(?:(?!\]\()[^\s()<>"`]|\([^\s()<>"`]*\))+/giu;
/** Stands for the host of an address that has none. */
const HERE = "http://here.invalid";

/** Whether an address is a link's own (`[x](…)`, `[x](<…>)`, `<…>`), so that it is taken
 *  whole. Any other is written in the text, and so is one in a link that was cut off. */
function isLinkAddress(answer: string, start: number, end: number): boolean {
  const before = answer.slice(Math.max(0, start - 3), start);
  if (before.endsWith("](")) return /^(?:\)|\s+["'])/.test(answer.slice(end, end + 9));
  // `<address|text>` ends at the bar.
  return before.endsWith("<") && answer[end] === ">" && (before === "](<" || !answer.slice(start, end).includes("|"));
}

/** The wiki page that an address leads to. An instance with a login must know its
 *  own addresses (`MUNINN_ALLOWED_ORIGINS`), and no other host counts there.
 *  Without a login it may not know the address its bot was told to write, so any
 *  host with the path `/wiki` counts: a link to a wiki of the same name on
 *  another server is then read as ours. The text must still have been fetched. */
function linkedPage(address: string): { wiki: string | undefined; relPath: string } | undefined {
  if (!URL.canParse(address, HERE)) return undefined;
  const { origin, pathname, searchParams } = new URL(address, HERE);
  const relPath = searchParams.get("relPath");
  if (!relPath || !/^\/wiki\/?$/.test(pathname)) return undefined;
  if (origin !== HERE && isAuthenticatingInstance() && !acceptedOrigins(policyAllowedOrigins(), policyDashboardPort()).includes(origin)) return undefined;
  return { wiki: searchParams.get("wiki") ?? undefined, relPath };
}

/** The links to wiki pages in an answer, in its order, with where each address stands. */
const wikiLinks = (answer: string) =>
  [...answer.matchAll(ADDRESS_RE)].flatMap(({ 0: found, index }) => {
    const address = isLinkAddress(answer, index, index + found.length) ? found : bareAddress(found);
    const page = linkedPage(address.replace(/&amp;/g, "&"));
    return page ? [{ ...page, start: index, end: index + address.length }] : [];
  });

/** The answer without the addresses of its links to the wiki. */
function withoutWikiAddresses(answer: string): string {
  let rest = "";
  let from = 0;
  for (const { start, end } of wikiLinks(answer)) {
    rest += `${answer.slice(from, start)} `;
    from = end;
  }
  return rest + answer.slice(from);
}

async function sourcePages(answer: string, returned: readonly string[]): Promise<SourcePage[]> {
  const pages: SourcePage[] = [];
  const seen = new Set<string>();
  const registry = getWikiRegistry();
  const roots = registry.map((w) => w.root);
  for (const link of wikiLinks(answer)) {
    const { entry } = resolveWikiRequest(registry, link.wiki, undefined, process.env.WIKI_DIR);
    if (!entry) continue;
    const index = await getWikiIndex({ root: entry.root });
    const meta = index?.resolveRelPath(link.relPath);
    if (!index || !meta || !isMarkdownWikiPath(meta.relPath)) continue;
    // One file is one page, also when two wikis or two names reach it.
    const file = realRoot(path.join(entry.root, meta.relPath));
    if (!file || seen.has(file) || !maySendWikiFile(file, roots)) continue;
    seen.add(file);
    const raw = await readWikiPage(index, meta);
    if (raw === null) continue;
    const cut = cutPage(stripFrontmatter(raw));
    const name = meta.relPath.split("/").pop()!.replace(/\.mdx?$/i, "");
    pages.push({ wiki: entry.name, relPath: meta.relPath, title: meta.title, name, hash: sha256(raw), cut, pieces: fetchedPieces(cut, returned) });
  }
  return pages;
}

/** The offset right after the bracket that closes the one at `open`, or -1. A
 *  text that never closes ends the search, or each quote in it would start one. */
function closeOf(text: string, open: number): number {
  const token = /"(?:[^"\\]|\\[^])*"?|[[\]{}]/g;
  token.lastIndex = open;
  let depth = 0;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    if (m[0] === "[" || m[0] === "{") depth++;
    else if ((m[0] === "]" || m[0] === "}") && --depth === 0) return token.lastIndex;
  }
  return -1;
}

/**
 * The last list of entries in a reply, whatever text stands around it, or null
 * when that one is broken or cut off. A brace or a loose bracket outside a list
 * means that a part of the reply is gone, and then there is none either: the
 * list we would find could be an inner one. An empty list counts only when it is
 * the whole reply.
 */
export function listIn(reply: string): Record<string, unknown>[] | null {
  if (/^\s*(?:```\w*\s*)?\[\s*\]\s*(?:```\s*)?$/.test(reply)) return [];
  let last: Record<string, unknown>[] | null = null;
  const bracket = /[[\]{}]/g;
  for (let m = bracket.exec(reply); m; m = bracket.exec(reply)) {
    const end = m[0] === "[" ? closeOf(reply, m.index) : -1;
    if (end < 0) return null;
    bracket.lastIndex = end;
    const text = reply.slice(m.index, end);
    // «[1-1]» and «[note]» are no lists.
    if (!text.includes("{")) continue;
    last = null;
    try {
      const list = (JSON.parse(text) as unknown[]).filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x));
      if (list.some((x) => "c" in x || "n" in x)) last = list;
    } catch {
      // Broken. One after it may be whole.
    }
  }
  return last;
}

/** A model call failed. Its message names the kind only: an error's own text can
 *  quote the prompt, and this one reaches the trace and our log line. The
 *  connector's own warning is another matter: see «No text in logs» in `CLAUDE.md`. */
class CheckCallError extends Error {
  override name = "CheckCallError";
  get [OWN_WORDS](): true {
    return true;
  }
}

/** A connector stops at whole milliseconds, so a little before the deadline, and
 *  can then report the refusal it was waiting out. That is still the time. */
const timeIsUp = (deadline: number) => deadline - performance.now() < 5;

function failsAfter(ms: number): { over: Promise<never>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CheckCallError("source check: timeout")), ms);
  });
  return { over, clear: () => clearTimeout(timer) };
}

/** One call that must answer with a list, asked once more when it holds none or `read` finds nothing usable in it. */
async function askForList<T>(
  input: AnswerSourcesInput,
  deadline: number,
  label: string,
  systemPrompt: string,
  prompt: string,
  read: (list: Record<string, unknown>[]) => T | null,
): Promise<{ answer: T; model: string }> {
  const oneShot: typeof executeOneShot = async (...args) => {
    // The connector stops its request at `timeoutMs`; this ends the wait for one that does not.
    const { over, clear } = failsAfter(args[3].timeoutMs!);
    try {
      return await Promise.race([(input.oneShot ?? executeOneShot)(...args), over]);
    } catch (err) {
      throw err instanceof CheckCallError ? err : new CheckCallError(`source check: ${classifyFailure(err)}`);
    } finally {
      clear();
    }
  };
  for (let attempt = 1; ; attempt++) {
    if (timeIsUp(deadline)) throw new CheckCallError("source check: timeout");
    const timeoutMs = Math.floor(deadline - performance.now());
    const reply = await tracedOneShot(input.tracer, label, prompt, input.config, input.bot, {
      systemPrompt,
      timeoutMs,
      toolSurface: "none",
      captureToolOutputs: false,
      oneShot,
    });
    const list = listIn(reply.result);
    const answer = list && read(list);
    if (answer) return { answer, model: reply.model };
    if (attempt === 2) throw new CheckCallError(`source check: ${list ? "nothing usable" : "no list"} in the reply`);
  }
}

/** The page and the piece that «2-17» names, or undefined. */
function pieceAt(pages: readonly SourcePage[], at: unknown): { page: SourcePage; piece: FetchedPiece } | undefined {
  const m = typeof at === "string" ? /^\s*\[?(\d+)-(\d+)\]?\s*$/.exec(at) : null;
  const page = m ? pages[+m[1]! - 1] : undefined;
  const piece = m ? page?.pieces[+m[2]! - 1] : undefined;
  return page && piece ? { page, piece } : undefined;
}

const PLACED_MARKS: Record<string, ClaimMark> = { same: "full", part: "half", other: "red" };

/** Whether an entry's number is `n`. `Number(true)` is 1, and so is `Number([1])`. */
const isNumber = (id: unknown, n: number) => (typeof id === "number" || typeof id === "string") && Number(id) === n;

/** The words call 2 named for claim `n`, those of a second entry too, or null
 *  when it gave none that we can use, or one that we cannot. */
function namedWords(list: readonly Record<string, unknown>[] | null, n: number, claim: string): string[] | null {
  const lists = (list ?? []).filter((x) => isNumber(x.n, n)).map((x) => x.not);
  const usable = (not: unknown): not is (string | number)[] => Array.isArray(not) && not.every((w) => typeof w === "string" || typeof w === "number");
  if (!lists.length || !lists.every(usable)) return null;
  return wordsIn(claim, lists.flat().map(String));
}

/** Claude (`ToolSearch`) and Copilot call a tool of their own to load a server's
 *  tool before the tool itself; it gives back names only. */
export const isNoSource = (tool: string) => isReportIntentTool(tool) || tool === "ToolSearch" || tool === "tool_search_tool";

async function check(input: AnswerSourcesInput, deadline: number, setModel: (model: string) => void): Promise<Outcome> {
  const calls = input.toolCalls.filter((c) => !onlyGaveError(c) && !isNoSource(c.name));
  const readsWiki = (c: (typeof calls)[number]) => input.wikiTools.some((own) => isToolNamed(c.name, own));
  const wiki = calls.filter(readsWiki);
  const others = calls.filter((c) => !readsWiki(c));
  if (others.length && restsOnOthers(withoutWikiAddresses(input.answer), others, wiki)) return { status: "left_out", reason: "other_source" };

  const pages = await sourcePages(input.answer, wiki.map((c) => returnedText(c.output ?? "")));
  if (!pages.some((p) => p.pieces.length)) return { status: "left_out", reason: others.length ? "other_source" : "no_wiki_text" };

  const claims = claimsOf(input.answer);
  const sent = claims.slice(0, MAX_CHECKED_CLAIMS).map((c) => c.text);
  if (!sent.length) return { status: "done", claims: [] };

  input.onStep?.(1);
  const read = (entry: Record<string, unknown>): { mark: ClaimMark; at?: ReturnType<typeof pieceAt> } => {
    const fit = typeof entry.fit === "string" ? entry.fit : "";
    if (fit === "none" || fit === "opens") return { mark: fit };
    const at = Object.hasOwn(PLACED_MARKS, fit) ? pieceAt(pages, entry.at) : undefined;
    return at ? { mark: PLACED_MARKS[fit]!, at } : { mark: "unchecked" };
  };
  const readAll = (list: readonly Record<string, unknown>[]) => claims.map(({ n, text }, i) => {
    const [one, ...more] = i < sent.length ? list.filter((x) => isNumber(x.c, n)).map(read) : [];
    // Two entries that say different things: nobody knows which one is meant.
    const agree = one && more.every((other) => other.mark === one.mark && other.at?.piece === one.at?.piece);
    return { n, text, ...(agree ? one : { mark: "unchecked" as const, at: undefined }) };
  });
  // A reply that leaves every claim unchecked has checked nothing.
  const { answer: found, model } = await askForList(input, deadline, "claude:source-places", PLACES_SYSTEM, placesPrompt(input, sent, pages), (list) => {
    const all = readAll(list);
    return all.some((f) => f.mark !== "unchecked") ? all : null;
  });
  setModel(model);

  const placed = found.flatMap((f) => (f.at && f.mark !== "red" ? [{ n: f.n, claim: f.text, page: f.at.page.name, piece: f.at.piece }] : []));
  if (placed.length) input.onStep?.(2);
  // Without this answer no mark is full, and the check still stands.
  const second = placed.length
    ? await askForList(input, deadline, "claude:source-words", WORDS_SYSTEM, wordsPrompt(input, placed), (list) => list).then((r) => r.answer, () => null)
    : null;

  return {
    status: "done",
    claims: found.map(({ n, text, mark, at }): CheckedClaim => {
      if (!at) return { n, text, mark };
      const { page, piece } = at;
      const named = mark === "red" ? [] : namedWords(second, placed.findIndex((p) => p.n === n) + 1, text);
      const { missing, around } = wordsAndText(page.cut, piece.piece, named ?? []);
      return {
        n,
        text,
        mark: mark === "full" && (named === null || missing.length) ? "half" : mark,
        place: {
          wiki: page.wiki,
          relPath: page.relPath,
          title: page.title,
          heading: piece.piece.heading,
          sentence: piece.piece.text,
          ...(piece.piece.row ? { row: piece.piece.row } : {}),
          ...whichPlace(page.cut, piece.piece, page.title),
          missing,
          around,
          hash: page.hash,
        },
        ...(mark === "red" ? {} : { unread: named === null }),
      };
    }),
  };
}

/** Checks one answer against the wiki text its turn fetched. Never throws. */
export async function checkAnswerSources(input: AnswerSourcesInput): Promise<AnswerSourcesResult> {
  const startedAt = performance.now();
  const deadline = startedAt + (input.limitMs ?? SOURCE_CHECK_LIMIT_MS);
  let model = input.bot.model ?? input.config.claudeModel;
  const facts = (): CheckFacts => ({ model, ms: Math.round(performance.now() - startedAt), claimsVersion: CLAIMS_VERSION });
  try {
    const result = await check(input, deadline, (m) => void (model = m || model));
    return { ...result, ...facts() };
  } catch (err) {
    const reason: FailedReason = !(err instanceof CheckCallError) ? "internal" : timeIsUp(deadline) ? "time_up" : "first_call";
    log.warn("Source check failed: {reason} ({error})", {
      botName: input.bot.name,
      reason,
      error: loggedError(err, err instanceof CheckCallError ? err.message : err instanceof Error ? err.name : "unknown"),
    });
    return { status: "failed", reason, ...facts() };
  }
}
