/**
 * Reads saved summaries from huginn and keeps their points, with a vector each,
 * in the database. The background job (`job.ts`) and `scripts/fill-summary-points.ts`
 * both read through here.
 */
import {
  candidateSummarizedAt,
  capturePrompts,
  deleteSummaries,
  getReadSummary,
  listReadSummaries,
  recordedSavedAt,
  storeSummaryPoints,
  touchSummary,
  type ReadSummary,
  type SummaryDocKey,
} from "../../db/summary-points.ts";
import { KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import { getLog } from "../../logging.ts";
import { sha256 } from "../../utils/date-hash.ts";
import { listCollections, type CollectionListings } from "../list-collections.ts";
import { readSummarySourceFile, sourceTextOfRaw } from "../source-text.ts";
import { encodeDocIdPath, isSafeDocId, SUMMARY_SOURCES } from "../sources.ts";
import { decodeFrontmatterScalar, parseCaptureFrontmatter } from "../transcript-split.ts";
import { EMBED_MODEL, EmbedRouteMissing, huginnEmbedder, type Embed } from "./embed-client.ts";
import { pointsOf, type SummaryPoint } from "./points.ts";
import { copyKeyOf, dayOf, savedAtOf } from "./saved-at.ts";

const log = getLog("summaries", "compare");

/** A collection that lost more documents than BOTH of these is not believed. */
const LOST_MAX = 20;
const LOST_MAX_SHARE = 0.02;
/** Its `date` is the post's own, not the day it was saved. */
const POST_DATED = "anthropic-summaries";

export interface ListedSummary extends SummaryDocKey {
  url: string | null;
  date: string | null;
  modifiedTime: string;
}

export interface ReadDeps {
  /** Rejects once `signal` is aborted. */
  list(collections: string[], signal?: AbortSignal): Promise<CollectionListings>;
  /** The source file, or null when huginn cannot serve it. */
  readFile(key: SummaryDocKey, signal?: AbortSignal): Promise<string | null>;
  embed: Embed;
  now(): number;
}

export function huginnReadDeps(knowledgeApiUrl: string, embedUrl = knowledgeApiUrl): ReadDeps {
  return {
    list: (collections, signal) => listCollections(knowledgeApiUrl, collections, { includeDates: true, signal }),
    readFile: ({ collection, docId }, signal) => readSummarySourceFile(knowledgeApiUrl, collection, encodeDocIdPath(docId), undefined, signal),
    embed: huginnEmbedder(embedUrl),
    now: Date.now,
  };
}

export const keyOf = ({ collection, docId }: SummaryDocKey) => `${collection}/${docId}`;

/** Without NUL, which Postgres refuses. */
function textOrNull(value: unknown): string | null {
  const text = typeof value === "string" ? value.replaceAll("\0", "") : "";
  return text.trim() === "" ? null : text;
}

export function listedSummaries(byCollection: CollectionListings["byCollection"]): ListedSummary[] {
  return Object.entries(byCollection).flatMap(([collection, docs]) =>
    docs
      .filter((d) => typeof d?.id === "string" && isSafeDocId(d.id))
      .map((d) => ({
        collection,
        docId: d.id,
        url: textOrNull(d.url),
        date: textOrNull(d.date),
        modifiedTime: textOrNull(d.modifiedTime) ?? "",
      })),
  );
}

/** What is not read yet, was written since, or has another model's vectors: the newest first. */
export function summariesToRead(listed: readonly ListedSummary[], read: readonly ReadSummary[]): ListedSummary[] {
  const known = new Map(read.map((r) => [keyOf(r), r]));
  return listed
    .filter((d) => {
      const row = known.get(keyOf(d));
      return !row || row.modifiedTime !== d.modifiedTime || row.model !== EMBED_MODEL;
    })
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

export async function readPoints(
  doc: SummaryDocKey,
  deps: Pick<ReadDeps, "readFile">,
  signal?: AbortSignal,
): Promise<{ points: SummaryPoint[]; author: string | null }> {
  const raw = await deps.readFile(doc, signal);
  if (raw === null) throw new Error("huginn did not serve the source file");
  const author = parseCaptureFrontmatter(raw).byKey.author;
  return { points: pointsOf(sourceTextOfRaw(raw)), author: author === undefined ? null : textOrNull(String(decodeFrontmatterScalar(author))) };
}

/** What a row's `points_hash` holds: equal for the same points under the same headings. */
export const pointsHashOf = (points: readonly SummaryPoint[]): string => sha256(JSON.stringify(points.map((p) => [p.heading, p.text])));

/** The capture prompts by copy key, the earliest first, read from the database once, when first asked for. */
export function capturePromptTimes(): () => Promise<Map<string, number[]>> {
  let times: Promise<Map<string, number[]>> | null = null;
  const load = async () => {
    const byKey = new Map<string, number[]>();
    for (const { url, at } of await capturePrompts()) {
      const key = copyKeyOf(url)!;
      const times = byKey.get(key);
      if (times) times.push(at);
      else byKey.set(key, [at]);
    }
    return byKey;
  };
  return () => (times ??= load());
}

/** Read one document. `same`: its points had not changed, so the stored ones stay. Writes nothing once `signal` is aborted. */
export async function readSummary(
  doc: ListedSummary,
  deps: Omit<ReadDeps, "list">,
  promptTimes: () => Promise<Map<string, number[]>>,
  signal?: AbortSignal,
): Promise<"stored" | "same"> {
  const { points, author } = await readPoints(doc, deps, signal);
  const page = { ...doc, author, copyKey: copyKeyOf(doc.url), day: dayOf(doc.date) };
  const pointsHash = pointsHashOf(points);
  const before = await getReadSummary(doc);
  const same = before?.pointsHash === pointsHash && before.model === EMBED_MODEL;
  const vectors = same || points.length === 0 ? [] : await deps.embed(points.map((p) => p.text), signal);
  // Another url under a known id is another page. Otherwise the time is worked out once, and then only looked up.
  const savedAt = before && before.url === doc.url
    ? before.savedAt
    : (await recordedSavedAt(page)) ?? savedAtOf({
        date: doc.date,
        dateIsSources: doc.collection === POST_DATED,
        modifiedTime: doc.modifiedTime,
        promptsAt: (page.copyKey && (await promptTimes()).get(page.copyKey)) || [],
        candidateAt: doc.collection === POST_DATED ? await candidateSummarizedAt(doc.docId) : null,
        now: deps.now(),
      });
  signal?.throwIfAborted();
  const facts = { ...page, savedAt };
  if (same) {
    await touchSummary(facts);
    return "same";
  }
  await storeSummaryPoints({
    ...facts,
    model: EMBED_MODEL,
    pointsHash,
    points: points.map((p, i) => ({ heading: p.heading, text: p.text, embedding: vectors[i]! })),
  });
  return "stored";
}

export const isLate = (err: unknown) => err instanceof KnowledgeApiError && err.code === "late";

/** What a reader remembers from one run to the next. */
export interface ReadMemory {
  /** How often in a row a document could not be read; the others go first. */
  failures: Map<string, number>;
  /** What the log has been told already, until it is over. */
  told: Set<string>;
  /** By collection, the ids known to be there and not yet tried. No entry: nothing is known since the start. Each state is in CLAUDE.md. */
  unread: Map<string, Set<string>>;
  /** The collections whose last listing was not believed, and why. */
  doubted: Map<string, Doubt>;
}

type Doubt = "its listing failed" | "its listing is empty" | "too many at once to be believed";

export const newReadMemory = (): ReadMemory => ({ failures: new Map(), told: new Set(), unread: new Map(), doubted: new Map() });

function tellOnce(memory: ReadMemory, what: string, tell: () => void): void {
  if (memory.told.has(what)) return;
  memory.told.add(what);
  tell();
}

/** Why no summary may be judged now, or null. `kind` is for telling each once a day. */
export function waitOf({ unread, doubted }: ReadMemory): { kind: string; says: string } | null {
  if (unread.size === 0) {
    const answered = [...doubted.values()].includes("its listing is empty");
    return { kind: "unlisted", says: answered ? "huginn lists no summaries" : "huginn has listed none of the collections since the start" };
  }
  const waiting = [...unread.keys()].filter((c) => unread.get(c)!.size > 0);
  if (waiting.length === 0) return null;
  const count = waiting.reduce((n, c) => n + unread.get(c)!.size, 0);
  const says = `${count} are still to be read first, in ${waiting.join(", ")}`;
  const again = waiting.filter((c) => doubted.has(c)).join(", ");
  return again ? { kind: "doubted", says: `${says}. This ends when huginn lists all of ${again} again, or muninn is restarted` } : { kind: "unread", says };
}

/** The read documents huginn no longer lists, of the collections whose listing can be believed. Notes those where it cannot. */
function goneSummaries(listings: CollectionListings, read: readonly ReadSummary[], memory: ReadMemory): ReadSummary[] {
  const failed = new Set(listings.errors.map((e) => e.collection));
  return Object.entries(listings.byCollection).flatMap(([collection, docs]) => {
    const listed = new Set(docs.map((d) => d?.id));
    const known = read.filter((r) => r.collection === collection);
    const gone = known.filter((r) => !listed.has(r.docId));
    const expected = new Set([...known.map((r) => r.docId), ...(memory.unread.get(collection) ?? [])]);
    const missing = [...expected].filter((id) => !listed.has(id)).length;
    const doubt: Doubt | null = failed.has(collection)
      ? "its listing failed"
      : docs.length === 0
        ? "its listing is empty"
        : missing > LOST_MAX && missing > expected.size * LOST_MAX_SHARE
          ? "too many at once to be believed"
          : null;
    if (doubt === null) memory.doubted.delete(collection);
    else memory.doubted.set(collection, doubt);
    if (doubt === null || gone.length === 0) {
      for (const what of memory.told) if (what.startsWith(`gone:${collection}:`)) memory.told.delete(what);
      return gone;
    }
    tellOnce(memory, `gone:${collection}:${doubt}`, () =>
      log.warn("Summary points: nothing is removed from {collection}, where {missing} of {expected} are not listed: {doubt}", {
        collection,
        missing,
        expected: expected.size,
        doubt,
      }),
    );
    return [];
  });
}

export interface ReadRun {
  /** The documents whose points are now those of their file. */
  read: string[];
  stored: number;
  failed: number;
  removed: number;
  /** huginn gives no vectors now: no route, or a call past its time limit, which may still run there. */
  noVectors: boolean;
}

/** One run over all six collections, or over the documents in `only` and with nothing removed. A stop rejects until the listing and the known rows are in; after that it ends the run with what was done. */
export async function readSummaries(
  deps: ReadDeps,
  memory: ReadMemory,
  opts: { limit: number; only?: readonly SummaryDocKey[]; signal?: AbortSignal },
): Promise<ReadRun> {
  const run: ReadRun = { read: [], stored: 0, failed: 0, removed: 0, noVectors: false };
  const only = opts.only && new Set(opts.only.map(keyOf));
  const listings = await deps.list(
    SUMMARY_SOURCES.map((s) => s.collection).filter((c) => !opts.only || opts.only.some((d) => d.collection === c)),
    opts.signal,
  );
  const known = await listReadSummaries();
  opts.signal?.throwIfAborted();
  run.removed = only ? 0 : await deleteSummaries(goneSummaries(listings, known, memory));
  const times = (d: SummaryDocKey) => memory.failures.get(keyOf(d)) ?? 0;
  const todo = summariesToRead(listedSummaries(listings.byCollection), known)
    .filter((d) => !only || only.has(keyOf(d)))
    .sort((a, b) => times(a) - times(b));
  if (!only) {
    for (const collection of Object.keys(listings.byCollection)) {
      const doubt = memory.doubted.get(collection);
      if (doubt === "its listing failed" || doubt === "its listing is empty") continue;
      const named = todo.filter((d) => d.collection === collection && !memory.failures.has(keyOf(d))).map((d) => d.docId);
      memory.unread.set(collection, new Set([...(doubt ? memory.unread.get(collection) ?? [] : []), ...named]));
    }
  }
  const tried = (d: SummaryDocKey) => memory.unread.get(d.collection)?.delete(d.docId);
  const promptTimes = capturePromptTimes();
  const unread: string[] = [];
  let firstError = "";
  for (const doc of todo.slice(0, opts.limit)) {
    if (opts.signal?.aborted) break;
    const key = keyOf(doc);
    try {
      if ((await readSummary(doc, deps, promptTimes, opts.signal)) === "stored") run.stored++;
      run.read.push(key);
      memory.failures.delete(key);
      tried(doc);
    } catch (err) {
      if (opts.signal?.aborted) break;
      if (err instanceof EmbedRouteMissing) {
        run.noVectors = true;
        tellOnce(memory, "route", () => log.info("Summary points wait: this huginn has no /api/embed"));
        break;
      }
      run.failed++;
      memory.failures.set(key, times(doc) + 1);
      tried(doc);
      // Another call now would only queue behind the one that still runs.
      if (isLate(err)) {
        run.noVectors = true;
        log.warn("Summary points: huginn was too slow with the vectors of {document}, so this run ended there", { document: key });
        break;
      }
      unread.push(key);
      firstError ||= err instanceof Error ? err.message : String(err);
    }
  }
  if (run.stored > 0) memory.told.delete("route");
  if (run.stored || run.removed) {
    log.info("Summary points: {stored} stored, {removed} removed, {left} left for later", {
      stored: run.stored,
      removed: run.removed,
      left: todo.length - run.read.length,
    });
  }
  if (unread.length) {
    log.warn("Summary points: {failed} documents could not be read ({documents}), first: {error}", {
      failed: unread.length,
      documents: unread.slice(0, 3).join(", ") + (unread.length > 3 ? ", …" : ""),
      error: firstError,
    });
  }
  return run;
}
