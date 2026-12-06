/**
 * Replay: each card read as of its own answer, through the same facts, prompt and
 * model as a night. The page comes from the commit before the answer, facts are
 * cut at that time through tree reads, and that answer is left out. Verdicts go to
 * `replay-<promptVersion>.jsonl`, never the nightly log.
 *
 * This module is handed cards with no labels on them: `baseline.ts` picks the
 * fields, and only the scorer reads a label.
 */

import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import type { WikiAnswerVersion } from "../../db/wiki-answers.ts";
import { sha256 } from "../../utils/date-hash.ts";
import { commitView, gatherCardFacts, GitReadFailed, isCommitId, gatherPageFacts, readPageText, type GatherContext, type PageFacts, type PageRead, type ReplayCard, type WikiView } from "./facts.ts";
import { failureOf, parseRepoRoots, type GitRun } from "./git.ts";
import { buildBatches, CHARS_PER_CALL, renderBatch, soloChars, type Batch, type BatchItem } from "./prompt.ts";
import { callBatch, MEMORY_GUARD_REASON, noVerdictReason, overRss, repoResolver, verdictFields, withTimeout, type TriageModel } from "./run.ts";
import { DECISION_TRIAGE_PROMPT_VERSION, replayKey, type CardLine, type LogLine, type RepoFact, type RunLine, type SearchFailure, type TriageUsage } from "./schema.ts";

const CARD_GATHER_TIMEOUT_MS = 90_000;
/** A card left with no verdict gets this many more tries. */
export const REPLAY_RETRIES = 2;

/** A setup fault: it must never read as a worse result. */
export class ReplayRefused extends Error {}

export interface ReplayDeps {
  /** The wiki's root per name. */
  roots: ReadonlyMap<string, string>;
  repoRoots: string | null;
  git: GitRun;
  answers: (wiki: string) => Promise<WikiAnswerVersion[]>;
  owner: string | null;
  groups: GatherContext["groups"];
  now: () => number;
  /** The RSS the memory guard reads, the process's own by default. A test passes its
   *  own: a test process holding hundreds of files stands over the 3 GiB guard. */
  rss?: () => number;
}

export interface GatheredReplay {
  items: BatchItem[];
  /** Cards whose facts could not be gathered. Reasons carry no label. */
  refused: { card: ReplayCard; reason: string }[];
  oversized: BatchItem[];
  repos: RepoFact[];
}

export { replayKey };

/** What the model is told about this card: the prompt's version, and the card and its
 *  page as a call alone renders them. A re-run keeps a verdict only for this digest. */
export function replayDigest(item: BatchItem, promptVersion: string = DECISION_TRIAGE_PROMPT_VERSION): string {
  return sha256(`${promptVersion}\0${renderBatch(item.gathered.ref.wiki, [item])}`);
}

/** Gather facts for every card, refusing the whole replay on a setup fault. */
export async function gatherReplay(cards: readonly ReplayCard[], deps: ReplayDeps): Promise<GatheredReplay> {
  if (!deps.repoRoots) throw new ReplayRefused("DECISION_TRIAGE_REPO_ROOTS is not set");
  const wikis = [...new Set(cards.map((c) => c.wiki))];
  const lost = new Map<string, string>();
  for (const wiki of wikis) {
    const root = deps.roots.get(wiki);
    if (!root) throw new ReplayRefused(`no root for ${wiki}: run from a checkout that registers it, or pass --root ${wiki}=<path>`);
    if (!(await stat(root).then((s) => s.isDirectory()).catch(() => false))) throw new ReplayRefused(`${wiki}'s root ${root} is missing`);
    if (!(await deps.git(root, ["rev-parse", "--git-dir"])).ok) throw new ReplayRefused(`${wiki}'s root ${root} is not a git repo`);
    const commits = [...new Set(cards.filter((c) => c.wiki === wiki && isCommitId(c.commit)).map((c) => c.commit))];
    const missing = new Set<string>();
    const unread = new Map<string, SearchFailure>();
    for (const commit of commits) {
      const res = await deps.git(root, ["cat-file", "-e", `${commit}^{commit}`]);
      if (res.ok) continue;
      if (/Not a valid object name/.test(res.stderr ?? "")) missing.add(commit);
      else unread.set(commit, failureOf(res));
    }
    if (commits.length > 0 && missing.size + unread.size === commits.length) {
      throw new ReplayRefused(unread.size > 0 ? `git could not read ${unread.size} of ${wiki}'s ${commits.length} commit(s) in ${root}: ${[...new Set(unread.values())].join(", ")}` : `none of ${wiki}'s ${commits.length} commit(s) are in ${root}`);
    }
    for (const commit of missing) lost.set(`${wiki}\0${commit}`, "the commit is not in this repo");
    for (const [commit, failure] of unread) lost.set(`${wiki}\0${commit}`, `the commit could not be read: ${failure}`);
  }
  const resolver = repoResolver(parseRepoRoots(deps.repoRoots), deps.git, { fetch: true });
  const answers = new Map<string, WikiAnswerVersion[]>();
  for (const wiki of wikis) answers.set(wiki, await deps.answers(wiki));

  const views = new Map<string, WikiView>();
  const pageReads = new Map<string, PageRead | null>();
  const pageFacts = new Map<string, PageFacts>();
  const out: GatheredReplay = { items: [], refused: [], oversized: [], repos: [] };
  const namesByWiki = new Map<string, Set<string>>();
  for (const card of cards) {
    const root = deps.roots.get(card.wiki)!;
    const cutMs = Date.parse(card.answeredAt);
    if (!Number.isFinite(cutMs)) {
      out.refused.push({ card, reason: "the answer time does not parse" });
      continue;
    }
    if (overRss(deps.rss)) {
      out.refused.push({ card, reason: MEMORY_GUARD_REASON });
      continue;
    }
    const lostBecause = lost.get(`${card.wiki}\0${card.commit}`);
    if (lostBecause) {
      out.refused.push({ card, reason: lostBecause });
      continue;
    }
    try {
      const viewKey = `${card.wiki}\0${card.commit}\0${card.answeredAt}`;
      let view = views.get(viewKey);
      if (!view) {
        view = commitView(root, card.commit, cutMs, deps.git);
        views.set(viewKey, view);
      }
      const pageKey = `${card.wiki}\0${card.commit}\0${card.relPath}`;
      if (!pageReads.has(pageKey)) {
        const text = await view.readPage(card.relPath);
        pageReads.set(pageKey, text === null ? null : readPageText(card.relPath, text));
      }
      const read = pageReads.get(pageKey)!;
      if (!read) {
        out.refused.push({ card, reason: "the page is not in that commit" });
        continue;
      }
      if (!read.page.questions.some((q) => q.id === card.id)) {
        out.refused.push({ card, reason: "the card is not on the page at that commit" });
        continue;
      }
      const names = namesByWiki.get(card.wiki) ?? new Set<string>();
      namesByWiki.set(card.wiki, names);
      for (const r of read.repos) names.add(r);
      const ctx: GatherContext = { git: deps.git, repo: resolver.repo, answers: answers.get(card.wiki)!, owner: deps.owner, groups: deps.groups };
      const gathered = await withTimeout(gatherCardFacts(card, read, view, ctx), CARD_GATHER_TIMEOUT_MS, "the facts");
      let page = pageFacts.get(pageKey);
      if (!page) {
        page = await gatherPageFacts(read, view);
        pageFacts.set(pageKey, page);
      }
      out.items.push({ gathered, page });
    } catch (err) {
      out.refused.push({ card, reason: err instanceof GitReadFailed ? `the page could not be read: ${err.failure}` : err instanceof Error ? err.message : String(err) });
    }
  }
  out.repos = await resolver.facts();
  const byName = new Map(out.repos.map((r) => [r.repo, r]));
  for (const [wiki, names] of namesByWiki) {
    if (names.size > 0 && ![...names].some((n) => byName.get(n)?.found)) {
      throw new ReplayRefused(`none of ${wiki}'s repos resolve under DECISION_TRIAGE_REPO_ROOTS (${[...names].join(", ")})`);
    }
  }
  const kept: BatchItem[] = [];
  for (const item of out.items) {
    if (soloChars(item.gathered.ref.wiki, item) > CHARS_PER_CALL) out.oversized.push(item);
    else kept.push(item);
  }
  out.items = kept;
  return out;
}

/** The real calls over these items, wiki by wiki. */
export function replayBatches(items: readonly BatchItem[]): { wiki: string; batch: Batch }[] {
  const wikis = [...new Set(items.map((i) => i.gathered.ref.wiki))];
  return wikis.flatMap((wiki) => buildBatches(wiki, items.filter((i) => i.gathered.ref.wiki === wiki)).batches.map((batch) => ({ wiki, batch })));
}

/** Read from the rendered message: whether each card carries its own cut and the page
 *  its facts were gathered with, and whether the call mixes moments. The cut and the
 *  page commit's date come from the message; the commit id is not rendered, so that
 *  one comes from the item in the card's position. */
export function messageMoments(batch: Batch): { pageSlots: number; cardsOnAnotherMoment: number; twoMoments: boolean } {
  const { pages, cards } = JSON.parse(batch.prompt.slice(batch.prompt.indexOf("\n\n") + 2)) as { pages: ({ page: string } & PageFacts)[]; cards: { page: string; asOf: string }[] };
  const slots = new Map(pages.map(({ page, ...facts }) => [page, facts]));
  const moments = new Set<string>();
  let cardsOnAnotherMoment = 0;
  batch.items.forEach((item, i) => {
    const card = cards[i]!;
    const slot = slots.get(card.page);
    moments.add(`${item.gathered.ref.commit}\0${card.asOf}\0${slot?.asOf}`);
    if (Date.parse(card.asOf) !== Date.parse(item.gathered.ref.answeredAt ?? "") || JSON.stringify(slot) !== JSON.stringify(item.page)) cardsOnAnotherMoment++;
  });
  return { pageSlots: pages.length, cardsOnAnotherMoment, twoMoments: moments.size > 1 };
}

/** Does this card's message say a read failed? */
function holdsFailedRead({ gathered, page }: BatchItem): boolean {
  return page.searchFailed !== undefined || gathered.card.addedCommit === "lookup failed" || gathered.card.repos.some((r) => r.searchFailed || r.code?.some((c) => c.searchFailed));
}

/** What `--dry-run` reports: counts only. */
export interface ReplayCounts {
  gathered: number;
  refused: number;
  oversized: number;
  reasons: Record<string, number>;
  medianChars: number;
  maxChars: number;
  codeFactCards: number;
  /** The calls a real run makes, what they carry, and what they must never hold. */
  batches: number;
  pageSlots: number;
  totalChars: number;
  cardsOnAnotherMoment: number;
  batchesWithTwoMoments: number;
  /** Cards whose message marks a read git could not do. */
  searchFailures: number;
  repos: { found: string[]; notFound: { repo: string; reason?: string }[]; fetchFailed: string[] };
}

export function replayCounts(g: GatheredReplay, batchesOf: (items: readonly BatchItem[]) => { batch: Batch }[] = replayBatches): ReplayCounts {
  const all = [...g.items, ...g.oversized];
  const sizes = all.map((i) => soloChars(i.gathered.ref.wiki, i)).sort((a, b) => a - b);
  const reasons: Record<string, number> = {};
  for (const r of g.refused) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
  const batches = batchesOf(g.items).map(({ batch }) => ({ chars: batch.prompt.length, ...messageMoments(batch) }));
  return {
    gathered: all.length,
    refused: g.refused.length,
    oversized: g.oversized.length,
    reasons,
    medianChars: sizes[Math.floor(sizes.length / 2)] ?? 0,
    maxChars: sizes[sizes.length - 1] ?? 0,
    codeFactCards: all.filter((i) => i.gathered.codeFacts).length,
    batches: batches.length,
    pageSlots: batches.reduce((n, b) => n + b.pageSlots, 0),
    totalChars: batches.reduce((n, b) => n + b.chars, 0),
    cardsOnAnotherMoment: batches.reduce((n, b) => n + b.cardsOnAnotherMoment, 0),
    batchesWithTwoMoments: batches.filter((b) => b.twoMoments).length,
    searchFailures: all.filter(holdsFailedRead).length,
    repos: {
      found: g.repos.filter((r) => r.found).map((r) => r.repo),
      notFound: g.repos.filter((r) => !r.found).map((r) => ({ repo: r.repo, ...(r.reason ? { reason: r.reason } : {}) })),
      fetchFailed: g.repos.filter((r) => typeof r.fetch === "object").map((r) => r.repo),
    },
  };
}

export interface ReplayRunDeps {
  call: TriageModel;
  model: string;
  effort?: Parameters<typeof callBatch>[2]["effort"];
  /** The replay log so far, so a re-run keeps verdicts it has. */
  existing: readonly CardLine[];
  append: (lines: readonly LogLine[]) => Promise<void>;
  now: () => number;
  repoRoots: string | null;
}

/** Call the model over gathered cards, with `REPLAY_RETRIES` more tries for any
 *  card left with no verdict. A line in the log counts only for the message it
 *  answered ({@link replayDigest}). Returns the card lines by {@link replayKey}, and
 *  how many came from the log and how many of the rest had an older verdict. */
export async function runReplay(gathered: GatheredReplay, deps: ReplayRunDeps): Promise<{ lines: Map<string, CardLine>; usage: TriageUsage; run: RunLine; kept: number; rejudged: number }> {
  const runId = randomUUID();
  const at = deps.now();
  const usage: TriageUsage = { calls: 0 };
  const lines = new Map<string, CardLine>();
  const keyOf = (item: BatchItem) => replayKey(item.gathered.ref);
  const digests = new Map([...gathered.items, ...gathered.oversized].map((item) => [keyOf(item), replayDigest(item)]));
  const staleKey = (c: { relPath: string; id: string; answeredAt?: string | null }) => `${c.relPath}\0${c.id}\0${c.answeredAt ?? ""}`;
  const hadVerdict = new Set<string>();
  for (const c of deps.existing) {
    if (c.verdict === "NO_VERDICT") continue;
    hadVerdict.add(staleKey(c));
    if (c.messageDigest !== undefined && c.messageDigest === digests.get(replayKey(c))) lines.set(replayKey(c), c);
  }
  const kept = lines.size;
  const rejudged = gathered.items.filter((i) => !lines.has(keyOf(i)) && hadVerdict.has(staleKey(i.gathered.ref))).length;
  const lineOf = (item: BatchItem, rest: Pick<CardLine, "verdict"> & Partial<CardLine>): CardLine => ({
    type: "card",
    runId,
    at,
    wiki: item.gathered.ref.wiki,
    promptVersion: DECISION_TRIAGE_PROMPT_VERSION,
    relPath: item.gathered.ref.relPath,
    id: item.gathered.ref.id,
    questionHash: item.gathered.questionHash,
    recommendation: item.gathered.recommendation,
    answeredAt: item.gathered.ref.answeredAt!,
    messageDigest: digests.get(keyOf(item))!,
    codeFacts: item.gathered.codeFacts,
    ...rest,
  });
  for (let round = 0; round <= REPLAY_RETRIES; round++) {
    const left = gathered.items.filter((i) => !lines.has(keyOf(i)));
    if (left.length === 0) break;
    for (const { wiki, batch } of replayBatches(left)) {
      const result = await callBatch(wiki, batch, deps, usage);
      const landed: CardLine[] = [];
      batch.items.forEach((item, i) => {
        const v = result.verdicts[i];
        if (v) {
          const line = lineOf(item, verdictFields(v));
          lines.set(keyOf(item), line);
          landed.push(line);
        } else if (round === REPLAY_RETRIES) {
          landed.push(lineOf(item, { verdict: "NO_VERDICT", reason: noVerdictReason(result, i) }));
        }
      });
      await deps.append(landed);
    }
  }
  const oversized = gathered.oversized.map((item) => lineOf(item, { verdict: "NO_VERDICT", reason: "over the call's size limit" }));
  await deps.append(oversized);
  const run: RunLine = {
    type: "run",
    runId,
    at,
    wiki: [...new Set(gathered.items.map((i) => i.gathered.ref.wiki))].join(","),
    model: deps.model,
    promptVersion: DECISION_TRIAGE_PROMPT_VERSION,
    usage,
    repoRoots: deps.repoRoots,
    repos: gathered.repos,
    cards: gathered.items.length + gathered.oversized.length + gathered.refused.length,
    floor: null,
    outcome: "ok",
  };
  await deps.append([run]);
  return { lines, usage, run, kept, rejudged };
}
