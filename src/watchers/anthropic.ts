import type { Watcher, WatcherAlert } from "../types.ts";
import { decodeEntities, extractTag } from "./news.ts";
import { isSkipResult } from "./x.ts";
import { spawnHaiku, DEFAULT_MODEL, type HaikuTelemetry } from "../scheduler/executor.ts";
import { DIGEST_ITEM_FORMAT, pickItems } from "./digest-items.ts";
import { parseGateScores, indexScoresByN, type GateScore } from "./gate-scores.ts";
import { getWatcherSnapshot, setWatcherSnapshot } from "../db/watchers.ts";
import {
  SOURCE_HEALTH_KEY,
  buildHealthAlerts,
  isSourceHealthMap,
  recordOutcome,
  type SourceHealthMap,
  type SourceOutcome,
} from "./source-health.ts";
import { upsertCandidate, getCandidateBySourceUrl } from "../db/summary-candidates.ts";
import { autoPromoteCandidate } from "../anthropic/summarizer.ts";
import { loadInterestProfile } from "../profile/generator.ts";
import { withInterestProfile } from "../profile/inject.ts";
import { getLog } from "../logging.ts";
import { answerText } from "../utils/answer-text.ts";

const log = getLog("watchers", "anthropic");

/**
 * Cap entries considered per feed per run. Above news.ts's 10 because a busy feed
 * (claude-code/commits) can land >10 entries in one 2h interval; the feed is
 * append-only, so anything past the cap that scrolls out of the next run's window
 * is missed permanently. 20 covers typical bursts while keeping the cold-start
 * baseline (≤feeds×cap ids) well under the runner's 600-id cap.
 */
const MAX_PER_FEED = 20;
/**
 * How far back to consider entries — a bound on the candidate SET, not the dedup
 * key. Dedup rides `last_notified_ids` (by entry id) in the runner; this only
 * limits how much of each feed's window we read so a long-idle watcher doesn't
 * resurface ancient entries.
 */
const DEFAULT_LOOKBACK_DAYS = 7;

/**
 * Verified Tier-1 Atom feeds (CONTEXT.md §11c). For the content repos
 * (cookbooks/quickstarts/courses/skills/tutorial) the *commits* feed is the real
 * signal — their `releases.atom` returns 200 but is usually empty. Release feeds
 * matter for claude-code + the four SDKs. Override per-watcher via `config.feeds`.
 *
 * Phase 1 narrowed the live watcher to releases-only to cut per-commit noise; with
 * the Phase 3 Haiku gate (`config.gate`) the full high-churn set can be restored —
 * routine commits are scored low and tracked silently instead of alerting.
 */
export const DEFAULT_ANTHROPIC_FEEDS: readonly string[] = [
  "https://github.com/anthropics/claude-code/commits/main.atom",
  "https://github.com/anthropics/claude-code/releases.atom",
  "https://github.com/anthropics/anthropic-sdk-python/releases.atom",
  "https://github.com/anthropics/anthropic-sdk-typescript/releases.atom",
  "https://github.com/anthropics/claude-agent-sdk-python/releases.atom",
  "https://github.com/anthropics/claude-agent-sdk-typescript/releases.atom",
  "https://github.com/anthropics/claude-cookbooks/commits/main.atom",
  "https://github.com/anthropics/claude-quickstarts/commits/main.atom",
  "https://github.com/anthropics/courses/commits/master.atom",
  "https://github.com/anthropics/prompt-eng-interactive-tutorial/commits/master.atom",
  "https://github.com/anthropics/skills/commits/main.atom",
  "https://github.com/modelcontextprotocol/modelcontextprotocol/commits/main.atom",
];

/** Primary Tier-2 doc index (CONTEXT.md §11c): ~1753 doc-URL lines, no clean feed. */
const DEFAULT_LLMS_TXT_URL = "https://platform.claude.com/llms.txt";
/** Tier-2 blog/research listings (SSR HTML, no feed): diff the `/section/<slug>` set. */
const DEFAULT_BLOG_SECTIONS: readonly string[] = ["news", "engineering", "research"];
/**
 * Article path prefixes a listing links to, when not just its own section. Since ~2026-10-20
 * the /engineering listing links its posts as `/research/<slug>` and `/engineering/<slug>`
 * 308-redirects there; matching only `/engineering/` parsed 0 links and skipped the source
 * 173 runs in a row. Each extra prefix must be a redirect alias that `canonicalBlogUrl`
 * maps to its real address: `parseBlogSlugs` builds every URL from the listing's own section.
 */
const BLOG_ARTICLE_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  engineering: ["engineering", "research"],
};

/** Default Haiku-gate threshold once `config.gate` is on. The model already omits
 *  routine churn; this is a defensive floor (Phase 4 calibrates against real output). */
const DEFAULT_MIN_SCORE = 0.5;
/** Capture floor for the Candidates → Summaries inbox (config.captureCandidates). A
 *  candidate scored ≥ this lands in the inbox, INDEPENDENT of the alert `minScore` — so
 *  the relevant-but-not-urgent middle (≥0.5, <0.8) that stays silent on Telegram is still
 *  queued for summarizing. Pair captureCandidates with the STANDARD gate prompt
 *  (DEFAULT_ANTHROPIC_GATE_PROMPT), which scores 0.5–1.0; the strict Highlights prompt only
 *  emits ≥0.8, so it would leave the inbox sparse. */
const DEFAULT_CANDIDATE_MIN_SCORE = 0.5;
/** Gate model-call timeout when `config.timeoutMs` is unset. Kept UNDER the runner's
 *  120s watcher-timeout floor so the inner call settles before the outer net fires;
 *  set `config.timeoutMs` (≥ ~150s) on watchers that gate large candidate batches —
 *  the runner then widens its net to config.timeoutMs + 30s. */
const DEFAULT_GATE_TIMEOUT_MS = 90_000;

/**
 * Hard cap on the body excerpt fed to the gate per candidate (Alert depth, §10).
 * A few hundred chars sharpens the score + "why" over a title-only signal without
 * blowing Haiku's context — one gate call can carry ~240 candidates, so this stays
 * modest. Excerpts ride the GATE path and the digest's item mode; the one-block digest
 * (up to DIGEST_MAX_TIER1 Tier-1 items in one prompt) stays title-only so its prompt
 * can't balloon.
 */
const MAX_EXCERPT_CHARS = 300;
/**
 * Bound on Tier-2 doc body fetches per gate run. Tier-1 excerpts are free (parsed
 * from the Atom `<content>`); Tier-2 docs need a small `.md` fetch each, so cap the
 * fan-out — beyond this, the extra docs gate title-only.
 */
const MAX_DOC_EXCERPT_FETCHES = 10;
/** Per-fetch timeout for a Tier-2 doc body slice (best-effort, short). */
const DOC_EXCERPT_TIMEOUT_MS = 6_000;

/**
 * Digest-mode (Phase 4) Tier-1 cap. The digest rows roll a whole window's candidates
 * into ONE message; this bounds the Tier-1 (feed) portion fed to the LLM. It equals the
 * structural Tier-1 max (DEFAULT feed count × MAX_PER_FEED), so it is a safety
 * rail that does not bite in normal operation — per-feed capping already balances feeds.
 * Derived, not hand-synced: adding a feed to DEFAULT_ANTHROPIC_FEEDS moves the rail
 * automatically. Tier-2 additions are NEVER capped (see runDigest): their dedup is the
 * snapshot, which persistTier2 advances to the full set unconditionally, so an
 * un-surfaced Tier-2 addition would be lost forever; a truncated Tier-1 item instead
 * re-surfaces next run via last_notified_ids (within lookbackDays).
 */
const DIGEST_MAX_TIER1 = DEFAULT_ANTHROPIC_FEEDS.length * MAX_PER_FEED;

/**
 * Quality-gate prompt: score each new candidate 0–1 for whether it's worth
 * interrupting a senior AI engineer who lives in Claude Code. Mirrors the `x`
 * watcher's quiet-mode "surface only the exceptional, else suppress" shape, but
 * per-candidate (JSON array) so each surfaced alert carries its own "why".
 */
export const DEFAULT_ANTHROPIC_GATE_PROMPT = `You are a quality gate for proactive alerts sent to a senior AI engineer who lives in Claude Code and builds agents, tools, and retrieval systems. They only want to be interrupted for genuinely notable NEW Anthropic releases, docs, blog posts, or research — not routine churn.

Weight HIGHEST: Claude Code features and releases; agents, tool use, and MCP; retrieval, RAG, and evals; new models or model updates; meaningful API or SDK changes.
Weight LOW (omit): typo/whitespace fixes, dependency bumps, CI/internal chores, doc reformatting, minor wording tweaks, routine version housekeeping, merge/rollup commits, releases that are just a version bump with a routine changelog, corrections or small follow-ups to already-published posts, and translated or duplicate doc pages.

Below is a numbered list of new candidates (GitHub commits/releases, new docs, and new blog/research posts). For EACH candidate that clears the bar, output one object:
  {"n": <the candidate number>, "score": <0.0-1.0>, "why": "<one short line on why it matters to this engineer>"}
Use ~1.0 for must-see, ~0.7 for clearly relevant, ~0.5 for borderline. OMIT candidates that are routine churn — do not output them at all.
Scores also feed a reading shelf of summarized items: score for whether reading the FULL content would teach this engineer something new — high-signal keywords (Claude, MCP, SDK) alone do not make an item notable.

Return ONLY a JSON array of these objects, no prose and no markdown fences. If nothing clears the bar, return [].`;

/**
 * Highlights gate prompt (Phase 4). A STRICTER variant of the gate prompt for the
 * real-time "Highlights" row: it must stay silent unless something is genuinely
 * exceptional, because a daily and a weekly digest follow. Same JSON-array
 * `{n,score,why}` output contract as the gate prompt, so `runGate` is unchanged.
 * Pair with `minScore: 0.8`.
 */
export const DEFAULT_ANTHROPIC_HIGHLIGHTS_PROMPT = `You are a STRICT real-time quality gate for interrupt alerts sent to a senior AI engineer who lives in Claude Code and builds agents, tools, and retrieval systems. This is the HIGHLIGHTS channel: it must stay silent unless something is genuinely exceptional, because a full daily digest and a weekly digest follow later. Err heavily toward omitting.

Weight HIGHEST: major Claude Code features/releases; significant agents, tool-use, and MCP capabilities; notable retrieval/RAG/evals work; new models or model updates; breaking or high-impact API/SDK changes.
Weight LOW (omit): routine commits, dependency bumps, CI/internal chores, doc reformatting, minor wording tweaks, version housekeeping, translated/duplicate doc pages, and anything merely incremental.

Below is a numbered list of new candidates (GitHub commits/releases, new docs, and new blog/research posts). Output an object ONLY for a candidate that is must-see RIGHT NOW:
  {"n": <the candidate number>, "score": <0.0-1.0>, "why": "<one short line on why it can't wait>"}
Reserve ~1.0 for unmistakable headline news, ~0.85 for clearly exceptional. Do NOT output anything you would score below 0.8 — leave it for the digests. OMIT routine items entirely.

Return ONLY a JSON array of these objects, no prose and no markdown fences. If nothing is exceptional, return [].`;

/**
 * Daily-digest prompt (Phase 4). Rolls the day's gated candidates into ONE message.
 * Used by `runDigest` on the "Anthropic Daily Digest" row (with `quietMode: true`, so
 * the trailing SKIP clause can suppress an all-churn day).
 */
export const DEFAULT_ANTHROPIC_DAILY_PROMPT = `Write a concise daily digest of what Anthropic shipped today for a senior AI engineer who lives in Claude Code and builds agents, tools, and retrieval systems.

Weight HIGHEST: Claude Code features/releases; agents, tool use, and MCP; retrieval, RAG, and evals; new models or model updates; meaningful API/SDK changes. Downweight or omit routine churn: dependency bumps, CI/internal chores, doc reformatting, minor wording, version housekeeping, translated/duplicate pages.

Structure (markdown, no preamble, do NOT start with a heading):
**Top** (up to 5) — the items most worth knowing, each a bold one-liner with a markdown link and a short "why it matters".
**Also notable** (up to 8) — one-line bullets with markdown links, no commentary.

Cluster related items; don't just relist commits. Keep it scannable.
If nothing today clears the bar (only routine churn), respond with exactly: SKIP`;

/** Item mode's prompt for the daily digest row. It replaces the row's own `prompt`, which asks for prose. */
export const DEFAULT_ANTHROPIC_ITEM_PROMPT = `Choose what Anthropic shipped that gets a line in the next alert digest of a senior AI engineer who lives in Claude Code and builds agents, tools, and retrieval systems.

Weight HIGHEST: Claude Code features/releases; agents, tool use, and MCP; retrieval, RAG, and evals; new models or model updates; meaningful API/SDK changes. Omit routine churn: dependency bumps, CI/internal chores, doc reformatting, minor wording, version housekeeping, translated/duplicate pages.

Each item in the list names its source in brackets. Name the product or repository in the headline too: a version number alone says nothing.

${DIGEST_ITEM_FORMAT}`;

/**
 * Weekly-digest prompt (Phase 4). Clusters the week's gated candidates into themes +
 * top picks. Used by `runDigest` on the "Anthropic Weekly Digest" row.
 */
export const DEFAULT_ANTHROPIC_WEEKLY_PROMPT = `Write a weekly digest of what Anthropic shipped this week for a senior AI engineer who lives in Claude Code and builds agents, tools, and retrieval systems.

Weight HIGHEST: Claude Code features/releases; agents, tool use, and MCP; retrieval, RAG, and evals; new models or model updates; meaningful API/SDK changes. Omit routine churn.

Structure (markdown, no preamble, do NOT start with a heading):
**Themes of the week** (3-5 bullets) — cluster by topic, one sentence each; what moved this week.
**Top picks** (5-7) — the most valuable individual items, each a bold one-liner with a markdown link and a short "why".
**Also notable** (up to 10) — one-line bullets with markdown links.

Cluster by theme, not by repo. Keep it scannable.`;

export interface AtomEntry {
  /** Canonical id = the entry's alternate `<link href>`. */
  id: string;
  title: string;
  url: string;
  /** epoch ms from `<published>` (else `<updated>`); 0 if missing/unparseable. */
  updated: number;
  feedTitle: string;
  /**
   * Truncated plain-text body slice from the entry's `<content>`/`<summary>`, when
   * the feed carried one (GitHub commit messages / release notes live there). Shown to
   * the quality gate and in the digest's item mode, so they judge content, not just the
   * title. Absent → title-only. See {@link MAX_EXCERPT_CHARS}.
   */
  excerpt?: string;
}

interface AnthropicConfig {
  feeds?: string[];
  lookbackDays?: number;
  // --- Tier-2 snapshot-and-diff (Phase 3) ---
  /** Enable the llms.txt + blog slug-set diff. Off by default (Phase-1 watchers stay Tier-1-only). */
  tier2?: boolean;
  /** Override the llms.txt doc index URL. */
  llmsTxtUrl?: string;
  /** anthropic.com listing sections to diff (default news/engineering/research). */
  blogSections?: string[];
  // --- Haiku quality gate (Phase 3) ---
  /** Run new candidates (Tier-1 entries + Tier-2 additions) through the Haiku scorer. */
  gate?: boolean;
  /** Drop scored candidates below this 0–1 threshold (default 0.5 when the gate is on). */
  minScore?: number;
  /** Gate model (default Haiku via executor's DEFAULT_MODEL). */
  model?: string;
  /** Gate model-call timeout in ms. Set ≥ ~150000 so it clears the runner's 120s floor. */
  timeoutMs?: number;
  /** Allow the model to return the literal "SKIP" to suppress the whole batch silently. */
  quietMode?: boolean;
  /** Override the gate/digest criteria prompt. */
  prompt?: string;
  // --- Candidate capture (Claude Learning Center, Phase B) ---
  /**
   * Persist gated candidates into the `summary_candidates` inbox (Candidates → Summaries).
   * Gate path only (needs scores). Pair with the standard gate prompt so the 0.5–0.8 middle
   * is scored and the inbox isn't limited to the alerted ≥0.8 items.
   */
  captureCandidates?: boolean;
  /** Inbox capture floor — candidates scored ≥ this are queued (default 0.5), independent of `minScore`. */
  candidateMinScore?: number;
  /**
   * Per-kind overrides of the inbox capture floor, keyed by URL shape: `commit` /
   * `release` (GitHub) / `doc` (.md) / `blog`. A kind left unset uses
   * max(candidateMinScore, built-in kind default — commit 0.7, release 0.8); an
   * explicit value wins outright (so it CAN lower a kind below its default). Lets
   * keyword-rich GitHub churn (version-stub releases, spec-repo commits) earn an
   * inbox slot only at a higher score, while docs/blog capture stays generous.
   */
  candidateMinScoreByKind?: Partial<Record<CandidateKind, number>>;
  /**
   * Auto-promote floor (Claude Learning Center, Phase B.3 / D-button). A captured
   * candidate scored ≥ this is summarized IN-PROCESS immediately — no manual click —
   * landing on the `anthropic-summaries` shelf. **Opt-in**: leave unset and nothing
   * auto-promotes (only the inbox fills). Start HIGH (~0.9–0.95) so only true
   * headliners auto-spend a Claude call; the rest wait for a manual pick. Requires
   * `captureCandidates` (the candidate row must exist first).
   */
  autoPromoteScore?: number;
  // --- Digest cadence (Phase 4) ---
  /**
   * Roll the window's candidates into ONE digest message (Daily/Weekly rows) instead of
   * per-item gated alerts (Highlights). Mutually exclusive with the per-item gate path.
   */
  digest?: boolean;
  /** Time-of-day gate (Europe/Oslo) read by the runner's isScheduledTimeDue — digest rows only. */
  hour?: number;
  minute?: number;
}

/** A new item to potentially alert on — a Tier-1 feed entry or a Tier-2 doc/blog addition. */
interface Candidate {
  /** Dedup key in last_notified_ids: Tier-1 = the GitHub URL; Tier-2 = `an:<url>`. */
  id: string;
  /** Display + gate-prompt label for the source ("Recent Commits to …", "Docs (llms.txt)", "News"). */
  sourceLabel: string;
  /** The item's own label — commit/release title, doc title, or prettified blog slug. */
  label: string;
  url: string;
  /**
   * Truncated body slice shown to the gate and in the digest's item mode alongside the
   * title (Alert depth, §10). Tier-1 carries it for free from the Atom `<content>`; on the
   * gate path Tier-2 docs are enriched by a small `.md` fetch (see {@link enrichDocExcerpts}).
   * Absent → title-only.
   */
  excerpt?: string;
}

/** Snapshot key namespace, one row per Tier-2 source. */
const SNAP_LLMS = "tier2:llms";
const snapBlogKey = (section: string) => `tier2:blog:${section}`;
/**
 * Diagnostic sibling row for a Tier-2 source's shrink guard (Layer B below). NOT baseline
 * state — `src.key` already carries the `tier2:` prefix, so this is `tier2:llms:guard`,
 * never `tier2:tier2:llms:guard`.
 */
const snapGuardKey = (srcKey: string) => `${srcKey}:guard`;

// --- Tier-2 response validity + shrink guard (two layers) ---

/**
 * Layer-A byte floors. A 200 carrying a JS challenge or a truncated transfer is short;
 * a real index is not. Deliberately GENEROUS — `llms.txt` legitimately shrank 72% once
 * (1953 → 549 URLs, still ~57 KB) and will shrink again, and a wrong stateless predicate
 * wedges permanently and deterministically, which is the very anti-pattern this guard
 * exists to remove.
 */
const LLMS_MIN_BODY_BYTES = 1_024;
const BLOG_MIN_BODY_BYTES = 512;

/**
 * Layer-B bounds. A sustained, content-stable, removal-dominated shrink self-heals; a
 * flapping or additions-dominated one never does.
 *
 * Run counts alone are cadence-blind — 3 runs is ~6h on the 2h Highlights row but three
 * WEEKS on the 7d weekly row — so the wall-clock ceiling is what unwedges the slow rows,
 * and the conjunction is what keeps the fast row from healing inside a plausible upstream
 * incident.
 */
const GUARD_MIN_SKIPS = 3;
const GUARD_MIN_WAIT_MS = 24 * 3_600_000;
const GUARD_MAX_WAIT_MS = 72 * 3_600_000;
/**
 * Consecutive shrunken samples must be near-identical by CONTENT, not by size. Equality
 * alone never fires (the live wedge observed 541 → 545 → 548 → 549), and a ±10% size band
 * is not a stability test at all: a cached truncated body and a JS-challenge page are both
 * deterministic while they last, so they return the same size by construction. That is why
 * the guard record stores the previous URL SET, not a hash — a hash supports only equality.
 */
const GUARD_STABILITY_JACCARD = 0.95;
/**
 * Removal-dominance. A strict `fresh ⊆ prior` rule is falsified by live data — any live
 * source accumulates additions during the 24h wait (13 URLs on the 07-21 wedge, 69 on the
 * weekly row), so a subset rule would never fire and the wedge would recur unchanged. A
 * garbage page inventing a different URL space is additions-dominated and still rejected.
 */
const GUARD_REMOVAL_DOMINANCE = 10;
/**
 * The same guard governs `tier2:blog:{news,engineering,research}`, whose sets are 11–25
 * URLs; ratio reasoning at n=11 is noise, so blog sources keep today's behavior exactly.
 * Gated on the MAX of the two sizes, not on `prior` alone — a baseline that legitimately
 * falls under 100 must not have its self-heal disabled forever.
 */
const GUARD_MIN_SET_SIZE = 100;

/**
 * Bound on the Tier-2 additions one source's diff may push into a single gate call.
 * `runGate` puts every candidate into ONE uncapped Haiku prompt, and a gate failure
 * returns without persisting — so an oversized batch re-forms every run, a second silent
 * wedge. The remainder is carried by being withheld from the persisted snapshot, so it
 * re-diffs next run. GATE PATH ONLY: the digest's "Tier-2 additions are NEVER capped"
 * invariant is load-bearing (its dedup is the snapshot, so an un-surfaced addition would
 * be lost forever) and is untouched.
 */
const TIER2_CANDIDATE_BURST_CAP = 40;

/** Diagnostic state for one Tier-2 source's shrink guard. Never a baseline. */
interface Tier2GuardRecord {
  /** Consecutive shrink skips whose samples stayed content-stable. */
  consecutiveSkips: number;
  /** Epoch ms of the first skip in the current stable streak. */
  firstSkipAt: number;
  /** The previous shrunken sample, in full — needed for the Jaccard comparison. */
  lastSample: string[];
}

function isGuardRecord(v: unknown): v is Tier2GuardRecord {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.consecutiveSkips === "number" &&
    typeof r.firstSkipAt === "number" &&
    Array.isArray(r.lastSample)
  );
}

/** |a ∩ b| / |a ∪ b|. Two empty sets are treated as identical. */
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const v of a) if (b.has(v)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Decide whether a shrunken-but-suspicious fetch should be accepted as a legitimate
 * upstream change. Pure + exported so the bounds are unit-testable without a DB.
 *
 * ALL of these must hold: the wait bound is satisfied, the sample is content-stable
 * against the previous shrunken sample, the change is removal-dominated, and the source
 * is big enough for ratio reasoning to mean anything.
 *
 * `record` is the UPDATED record for THIS skip (counter already advanced, `lastSample`
 * still the PREVIOUS sample), so the predicate is re-evaluated from scratch each run
 * rather than consumed — a run that accepts but then fails its gate simply retries.
 */
export function shouldAcceptShrink(args: {
  prior: string[];
  fresh: string[];
  /** Skip counter + streak start for THIS skip (already advanced). */
  record: Pick<Tier2GuardRecord, "consecutiveSkips" | "firstSkipAt">;
  /**
   * The PREVIOUS shrunken sample — deliberately a separate argument, not `record.lastSample`.
   * The caller has already overwritten `lastSample` with the current sample for persistence,
   * so reading it off the record would compare `fresh` against itself and make the stability
   * clause always-true dead code. Empty on the very first skip (which cannot satisfy the wait
   * bound anyway).
   */
  previousSample: string[];
  now: number;
}): { accept: boolean; reason: string } {
  const { prior, fresh, record, previousSample, now } = args;

  if (Math.max(prior.length, fresh.length) < GUARD_MIN_SET_SIZE) {
    return { accept: false, reason: `set too small (max ${Math.max(prior.length, fresh.length)} < ${GUARD_MIN_SET_SIZE})` };
  }

  const elapsed = now - record.firstSkipAt;
  const waitSatisfied =
    (record.consecutiveSkips >= GUARD_MIN_SKIPS && elapsed >= GUARD_MIN_WAIT_MS) || elapsed >= GUARD_MAX_WAIT_MS;
  if (!waitSatisfied) {
    return {
      accept: false,
      reason: `wait not satisfied (${record.consecutiveSkips} skip(s), ${Math.round(elapsed / 3_600_000)}h)`,
    };
  }

  // Content stability against the PREVIOUS shrunken sample. A first skip has nothing to
  // compare against, but it also can't satisfy the wait bound above, so this is reached
  // only with a real predecessor.
  const stability = jaccard(new Set(previousSample), new Set(fresh));
  if (stability < GUARD_STABILITY_JACCARD) {
    return { accept: false, reason: `content unstable (jaccard ${stability.toFixed(3)})` };
  }

  const priorSet = new Set(prior);
  const freshSet = new Set(fresh);
  const added = fresh.filter((u) => !priorSet.has(u)).length;
  const removed = prior.filter((u) => !freshSet.has(u)).length;
  // NB — there is deliberately NO absolute cap on `added` here. The plan drafted one
  // (`|fresh \ prior| ≤ burstCap`), but it re-creates the very wedge this guard removes:
  // while a source is skipped its `prior` is frozen while upstream keeps publishing, so
  // `added` only ever GROWS. Once it crossed the cap the predicate could never accept
  // again — no time bound, no skip count, no recovery but hand-editing the snapshot. The
  // live rows accrue ~2 new URLs/day and the weekly row already showed 69 in one window,
  // so a two-week outage would have re-wedged the source permanently. Additions-dominated
  // garbage is already rejected by the 10x dominance test below, and an accepted shrink
  // with many additions is bounded by the burst cap at the CALL SITE, which carries the
  // remainder into the next run instead of refusing the whole fetch.
  if (removed < GUARD_REMOVAL_DOMINANCE * added) {
    return {
      accept: false,
      reason: `not removal-dominated (${removed} removed vs ${added} added, need ${GUARD_REMOVAL_DOMINANCE}x)`,
    };
  }

  return {
    accept: true,
    reason: `sustained removal-only shrink (${removed} removed, ${added} added, ${record.consecutiveSkips} skips)`,
  };
}

/**
 * Tier-1 + Tier-2 alert watcher. Tier-1 polls the verified Anthropic GitHub Atom
 * feeds; Tier-2 (opt-in via `config.tier2`) diffs the feed-less surfaces
 * (`llms.txt` doc set + `anthropic.com/{news,engineering,research}` slug sets)
 * against a stored snapshot. New candidates are optionally scored by a Haiku
 * quality gate (`config.gate`); only those clearing `minScore` alert (each with a
 * one-line "why"), the rest are tracked silently. Dedup rides `last_notified_ids`
 * (the runner skips content-hash dedup for type='anthropic'). `perItem`: a digest row gives
 * one alert per picked item instead of one block, see `itemMode`.
 */
export async function checkAnthropic(watcher: Watcher, telemetry?: HaikuTelemetry, perItem = false): Promise<WatcherAlert[]> {
  const config = (watcher.config ?? {}) as AnthropicConfig;

  const tier1Entries = await fetchTier1Entries(config);
  // The burst cap is GATE-PATH ONLY. The digest path's "Tier-2 additions are NEVER
  // capped" invariant is load-bearing (its dedup is the snapshot, so an un-surfaced
  // addition is lost forever) and is pinned by a test; the plain no-gate path emits one
  // alert per candidate and has no single oversized prompt to protect.
  const tier2 = config.tier2
    ? await fetchTier2(config, watcher.id, config.gate && !config.digest ? TIER2_CANDIDATE_BURST_CAP : null)
    : { candidates: [] as Candidate[], fresh: [] as Tier2Fresh[], health: {} as SourceHealthMap };

  // Per-source health surface + escalation. Persisted UNCONDITIONALLY and before any
  // early return below — a source that is skipped every run must still leave a durable,
  // visible trace, which is exactly what was missing for the six days of the llms.txt
  // wedge. `buildHealthAlerts` mutates the map's escalation bookkeeping, so it runs
  // BEFORE the write. Best-effort throughout: health is observability, and it must never
  // be able to break the alert path it observes.
  const healthAlerts: WatcherAlert[] = [];
  if (config.tier2) {
    try {
      healthAlerts.push(...buildHealthAlerts(watcher.name, tier2.health, Date.now()));
      await setWatcherSnapshot(watcher.id, SOURCE_HEALTH_KEY, tier2.health);
    } catch (err) {
      log.error("Watcher \"{name}\": failed to persist source health: {error}", {
        name: watcher.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Persist the freshly-fetched Tier-2 sets that survived their fetch. Only called
  // once we're sure we won't retry (cold-start, no-candidates, or after a clean
  // gate pass) — a gate failure leaves snapshots untouched so the same additions
  // re-surface next run. Per-source: a failed fetch isn't in `fresh`, so its
  // snapshot isn't advanced and that source retries.
  const persistTier2 = async () => {
    for (const f of tier2.fresh) {
      try {
        await setWatcherSnapshot(watcher.id, f.key, f.urls);
        // Atomic with the advance: any source whose baseline moved forward is healthy, so
        // its skip streak is over. A null value deletes the row (see setWatcherSnapshot).
        if (f.clearGuard) await setWatcherSnapshot(watcher.id, snapGuardKey(f.key), null);
      } catch (err) {
        log.error("Failed to persist Tier-2 snapshot {key}: {error}", {
          key: f.key,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  // Tier-1 cold start: a fresh watcher (empty last_notified_ids) hasn't seen its
  // Tier-1 entries — record them as a single silent baseline (ids persist without
  // notifying) so run 1 doesn't burst. Tier-2 is INDEPENDENT (its dedup is the
  // per-source snapshot, not last_notified_ids), so Tier-2 additions still flow
  // through the gate below even on a cold-start run.
  const coldTier1 = watcher.lastNotifiedIds.length === 0;
  const known = new Set(watcher.lastNotifiedIds);

  // Seeded with the health escalations so they ride EVERY return path below — including
  // the early "no new candidates" return and both failure returns, which is precisely
  // when a dead source most needs to be heard.
  const baselineAlerts: WatcherAlert[] = [...healthAlerts];
  if (coldTier1 && tier1Entries.length > 0) {
    log.info("Watcher \"{name}\": cold-start baseline of {n} Tier-1 entries (silent)", {
      name: watcher.name,
      n: tier1Entries.length,
    });
    baselineAlerts.push({
      id: `anthropic:baseline:${watcher.id}`,
      source: "anthropic",
      summary: `Baseline recorded (${tier1Entries.length} entries) — future updates will alert.`,
      urgency: "low",
      silent: true,
      trackingIds: tier1Entries.map((e) => e.id),
    });
  }

  // Steady state: only genuinely-new items become candidates. Filtering against
  // last_notified_ids here (not just in the runner) keeps the gate batch small —
  // it sees the delta since last run, not the whole window. Tier-1 entries are
  // skipped on cold start (baselined above, not gated); Tier-2 additions are not.
  // Keep the two tiers separate so digest mode can cap Tier-1 without ever truncating
  // Tier-2 (whose dedup is the snapshot, not last_notified_ids — see runDigest).
  const tier1Cands: Candidate[] = coldTier1
    ? []
    : tier1Entries.filter((e) => !known.has(e.id)).map(toFeedCandidate);
  // One candidate per id: the engineering and research listings share `/research/` URLs,
  // so a post new on both would otherwise be gated and alerted twice in one run.
  const tier2Ids = new Set<string>();
  const tier2Cands: Candidate[] = tier2.candidates.filter((c) => {
    if (known.has(c.id) || tier2Ids.has(c.id)) return false;
    tier2Ids.add(c.id);
    return true;
  });
  const candidates: Candidate[] = [...tier1Cands, ...tier2Cands];

  if (candidates.length === 0) {
    await persistTier2();
    if (!coldTier1) log.info("Watcher \"{name}\": no new candidates this run", { name: watcher.name });
    return baselineAlerts;
  }

  // Load the bot user's interest profile ONCE per run (not per candidate). Null
  // when the bot has no default user / no profile / on any error, in which case
  // the gate & digest prompts are byte-identical to today (anti-filter-bubble:
  // the profile only ever augments the hardcoded baseline criteria).
  const interestProfile = await loadInterestProfile(watcher.userId, watcher.botName);

  // Digest mode (Phase 4): roll this window's candidates into ONE digest message
  // (Daily/Weekly rows) instead of per-item gated alerts. Reached only with ≥1
  // candidate, so cold-start digest rows already returned the silent baseline above.
  // Mirror the gate path's error discipline: runDigest throws on a model error OR
  // empty output, so persistTier2 runs ONLY after a clean digest/SKIP — a failed run
  // leaves the Tier-2 snapshots unadvanced and the whole window re-surfaces next run.
  if (config.digest) {
    try {
      const digestAlerts = await runDigest(tier1Cands, tier2Cands, config, watcher, interestProfile, telemetry, perItem);
      await persistTier2();
      return [...baselineAlerts, ...digestAlerts];
    } catch (err) {
      log.error("Watcher \"{name}\": digest failed, suppressing {count} item(s) this run: {error}", {
        name: watcher.name,
        count: tier1Cands.length + tier2Cands.length,
        error: err instanceof Error ? err.message : String(err),
      });
      return baselineAlerts;
    }
  }

  // No gate → Phase-1 behavior: one alert per new candidate.
  if (!config.gate) {
    await persistTier2();
    return [...baselineAlerts, ...candidates.map(toPlainAlert)];
  }

  // Alert depth (§10): enrich the gate's view with a body slice so it scores off
  // content, not just titles. Tier-1 excerpts are already on the candidates (free,
  // from the Atom parse); this only fetches the Tier-2 doc `.md` bodies. Best-effort
  // — a miss leaves a candidate title-only. Gate path only: the Daily/Weekly rows
  // never fetch a body, so a doc is title-only there, also in item mode.
  await enrichDocExcerpts(candidates);

  // Gate the candidates. On failure DON'T advance snapshots, so the additions
  // re-surface and retry next run (mirrors the x watcher's no-fallback); still
  // return the Tier-1 baseline so a cold-start run makes forward progress.
  let scored: GateScore[] | "SKIP_ALL";
  try {
    scored = await runGate(candidates, config, watcher, interestProfile, telemetry);
  } catch (err) {
    log.error("Watcher \"{name}\": gate failed, suppressing {count} candidate(s) this run: {error}", {
      name: watcher.name,
      count: candidates.length,
      error: err instanceof Error ? err.message : String(err),
    });
    return baselineAlerts;
  }

  await persistTier2();

  // quietMode SKIP → suppress all, but track ids so they aren't re-evaluated.
  if (scored === "SKIP_ALL") {
    log.info("Watcher \"{name}\": gate returned SKIP, silencing {count} candidate(s)", {
      name: watcher.name,
      count: candidates.length,
    });
    return [...baselineAlerts, silentAlert(candidates.map((c) => c.id))];
  }

  const minScore = config.minScore ?? DEFAULT_MIN_SCORE;
  // Index ALL model-returned scores by candidate number (not just the surfaced ones),
  // so the per-candidate calibration log below can also show below-threshold scores.
  const byN = indexScoresByN(scored, candidates.length);

  const visible: WatcherAlert[] = [];
  const silentIds: string[] = [];
  candidates.forEach((c, i) => {
    const score = byN.get(i + 1);
    const surfaced = score != null && score.score >= minScore;
    // Per-candidate calibration log (Phase 4). Greppable prefix `gate-score`: mine the
    // log history (e.g. after a week of real output) to set the final minScore — the
    // distribution of surfaced vs below-min vs omitted scores. `omitted` = the model
    // dropped the candidate as routine churn (no score returned).
    log.info(
      "Watcher \"{name}\": gate-score n={n} score={score} min={min} surfaced={surfaced} src=\"{src}\" label=\"{label}\" url={url}",
      {
        name: watcher.name,
        n: i + 1,
        score: score ? score.score.toFixed(2) : "omitted",
        min: minScore,
        surfaced,
        src: c.sourceLabel,
        label: c.label,
        url: c.url,
      },
    );
    if (surfaced && score) visible.push(toGatedAlert(c, score));
    else silentIds.push(c.id);
  });

  log.info("Watcher \"{name}\": gate surfaced {visible}/{total} candidate(s)", {
    name: watcher.name,
    visible: visible.length,
    total: candidates.length,
  });

  // Capture the scored candidates into the inbox (Candidates → Summaries). Best-effort
  // and independent of the alert threshold: every candidate the gate scored ≥
  // candidateMinScore is queued, so the silent middle band lands in the inbox too.
  // Then hybrid curation: auto-summarize the clear headliners (≥ autoPromoteScore)
  // in-process, leaving the middle band for a manual pick on /summaries.
  if (config.captureCandidates) {
    await captureGatedCandidates(candidates, byN, config, watcher);
    await maybeAutoPromote(candidates, byN, config, watcher);
  }

  const alerts: WatcherAlert[] = [...baselineAlerts, ...visible];
  if (silentIds.length > 0) alerts.push(silentAlert(silentIds));
  return alerts;
}

// --- Tier-1: GitHub Atom feeds ---

async function fetchTier1Entries(config: AnthropicConfig): Promise<AtomEntry[]> {
  const feeds = config.feeds?.length ? config.feeds : [...DEFAULT_ANTHROPIC_FEEDS];
  const lookbackMs = (config.lookbackDays ?? DEFAULT_LOOKBACK_DAYS) * 86_400_000;
  const cutoff = Date.now() - lookbackMs;

  // Fetch + parse each feed in isolation: one feed's failure must not drop the rest.
  const entries: AtomEntry[] = [];
  for (const feedUrl of feeds) {
    try {
      const res = await fetch(feedUrl, {
        headers: {
          "User-Agent": "muninn-anthropic-watcher",
          Accept: "application/atom+xml, application/xml;q=0.9, */*;q=0.8",
        },
      });
      if (!res.ok) {
        log.warn("HTTP {status} for {feed}", { status: res.status, feed: feedUrl });
        continue;
      }
      const xml = await res.text();
      const parsed = parseAtomEntries(xml)
        .filter((e) => e.updated === 0 || e.updated >= cutoff)
        .slice(0, MAX_PER_FEED);
      entries.push(...parsed);
    } catch (err) {
      log.error("Fetch/parse failed for {feed}: {error}", {
        feed: feedUrl,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return entries;
}

function toFeedCandidate(e: AtomEntry): Candidate {
  return {
    id: e.id,
    sourceLabel: e.feedTitle,
    label: e.title.split("\n")[0]!.trim().slice(0, 200),
    url: e.url,
    ...(e.excerpt ? { excerpt: e.excerpt } : {}),
  };
}

// --- Tier-2: snapshot-and-diff of the feed-less surfaces ---

/** One source's advanced baseline, plus whether its guard record should be cleared. */
interface Tier2Fresh {
  key: string;
  urls: string[];
  /**
   * Set when a guard record exists for this source. Pushed through `fresh` — rather than
   * cleared inline in `fetchTier2` — so the reset and the baseline advance land ATOMICALLY
   * in `persistTier2`. Clearing inline would let a gate timeout on the accepting run reset
   * the wait, and the source could then never heal under a persistently failing gate.
   */
  clearGuard?: boolean;
}

interface Tier2Source {
  key: string;
  sourceLabel: string;
  /** Fetch the current set as url → display label. Throws on a fetch/parse error. */
  fetch: () => Promise<Map<string, string>>;
}

function buildTier2Sources(config: AnthropicConfig): Tier2Source[] {
  const sources: Tier2Source[] = [];
  const llmsUrl = config.llmsTxtUrl ?? DEFAULT_LLMS_TXT_URL;
  sources.push({
    key: SNAP_LLMS,
    sourceLabel: "Docs (llms.txt)",
    fetch: () => fetchLlmsTxtDocs(llmsUrl),
  });
  const sections = config.blogSections?.length ? config.blogSections : [...DEFAULT_BLOG_SECTIONS];
  for (const section of sections) {
    sources.push({
      key: snapBlogKey(section),
      sourceLabel: blogLabel(section),
      fetch: () => fetchBlogSlugs(section),
    });
  }
  return sources;
}

/**
 * Diff each Tier-2 source's freshly-fetched URL set against its stored snapshot.
 * URLs not in the snapshot are candidates. A source with no snapshot yet is a
 * cold start: record the baseline silently (no candidates). Per-source isolation:
 * a fetch that throws is skipped (snapshot left untouched → retry next run).
 */
async function fetchTier2(
  config: AnthropicConfig,
  watcherId: string,
  /** Per-source addition cap, or null on the digest/plain paths (never capped there). */
  burstCap: number | null,
): Promise<{ candidates: Candidate[]; fresh: Tier2Fresh[]; health: SourceHealthMap }> {
  const candidates: Candidate[] = [];
  const fresh: Tier2Fresh[] = [];

  // Per-source outcome for THIS run. Recorded for every source including the skipped
  // ones — which is the whole point: a skipped source never reaches persistTier2, so
  // before this it left no durable trace anywhere a human or an alert could see.
  const priorHealthSnap = await getWatcherSnapshot(watcherId, SOURCE_HEALTH_KEY);
  const priorHealth: SourceHealthMap = isSourceHealthMap(priorHealthSnap) ? priorHealthSnap : {};
  // Built from the sources CONFIGURED THIS RUN, not spread from the prior map: a section
  // dropped from `config.blogSections` would otherwise linger forever, keep being
  // evaluated for escalation (one spurious alert for a source that no longer exists), and
  // keep its chip on the dashboard with a frozen timestamp.
  const health: SourceHealthMap = {};
  const runAt = Date.now();
  const mark = (key: string, outcome: SourceOutcome, detail?: string) => {
    health[key] = recordOutcome(priorHealth[key], outcome, runAt, detail);
  };
  /** Carry a source's prior record forward unjudged (this run couldn't assess it). */
  const carryHealth = (key: string) => {
    const p = priorHealth[key];
    if (p) health[key] = p;
  };

  for (const src of buildTier2Sources(config)) {
    // Distinguishes "the source failed" from "our DB failed while handling the source".
    let fetched = false;
    try {
      // The fetch is the only part of this block whose failure says anything about the
      // SOURCE. Everything after it is DB work, and a Postgres blip there would otherwise
      // be caught below and recorded as "this source is broken" — on all four sources at
      // once, escalating four alerts that each claim "the watcher itself is running fine",
      // which would be the exact opposite of the truth.
      const freshMap = await src.fetch();
      const freshUrls = [...freshMap.keys()];

      // `prior`: the stored baseline as an array, or null when there's no row yet
      // (or a corrupt non-array — re-baseline rather than treat it as empty).
      const snap = await getWatcherSnapshot(watcherId, src.key);
      // Canonicalized so a baseline stored before the /engineering → /research move
      // diffs against the new URLs instead of reading every post as new.
      const prior = Array.isArray(snap) ? (snap as string[]).map(canonicalBlogUrl) : null;

      // The guard record is read on EVERY run, not just shrunken ones: a stale
      // `consecutiveSkips: 2` surviving an arbitrary number of healthy runs would let
      // the next shrink self-heal after a single skip, defeating both bounds.
      //
      // KNOWN RESIDUAL (accepted): only a run that reaches `persistTier2` clears it, and
      // gate/digest failures return before that. So under a PERSISTENTLY failing gate a
      // stale streak can survive healthy runs and let a later shrink heal in ~2 skips
      // instead of a fresh 24h/3-skip window. The alternative — clearing inline here — is
      // worse: it lets a gate timeout on the accepting run reset the accrued wait, so a
      // source could never heal at all while the gate is broken. Bounded either way by
      // the stability test, which still has to hold across those runs.
      const guardSnap = await getWatcherSnapshot(watcherId, snapGuardKey(src.key));
      const guard = isGuardRecord(guardSnap) ? guardSnap : null;
      // Past this point the fetch has succeeded, so a later throw is infra, not the source.
      fetched = true;

      // Layer B — the ratio guard, now bounded. A 200 with an empty/garbage body parses
      // to 0 (or far fewer) URLs; baselining to that would flood the gate with the whole
      // set as "new" on the next healthy fetch. But a SUSTAINED, content-stable,
      // removal-dominated shrink is a legitimate upstream change and must self-heal —
      // before this, 53 consecutive skips carried exactly as much information as one and
      // the source stayed silently dead for six days.
      const suspicious =
        freshUrls.length === 0 || (prior != null && prior.length > 0 && freshUrls.length < prior.length / 2);
      if (suspicious) {
        // An empty parse is never a legitimate shrink — it can't be content-stable
        // against anything meaningful, and Layer A already rejects the responses that
        // produce it. Keep today's unconditional skip, and don't let it accrue state.
        if (freshUrls.length === 0 || prior == null) {
          log.warn("Tier-2 {key}: suspicious fetch ({n} urls vs baseline {b}) — skipping, snapshot left as-is", {
            key: src.key,
            n: freshUrls.length,
            b: prior?.length ?? 0,
          });
          mark(src.key, "skipped", `empty or unusable fetch (${freshUrls.length} urls vs baseline ${prior?.length ?? 0})`);
          continue;
        }

        // Advance the counter FIRST, then re-evaluate the accept predicate from scratch.
        // Content stability is measured against the PREVIOUS shrunken sample; a flapping
        // source resets the streak and can therefore never age into acceptance.
        const now = Date.now();
        const stable =
          guard != null && jaccard(new Set(guard.lastSample), new Set(freshUrls)) >= GUARD_STABILITY_JACCARD;
        const updated: Tier2GuardRecord = {
          consecutiveSkips: stable ? guard!.consecutiveSkips + 1 : 1,
          firstSkipAt: stable ? guard!.firstSkipAt : now,
          lastSample: freshUrls,
        };

        const verdict = shouldAcceptShrink({
          prior,
          fresh: freshUrls,
          record: updated,
          previousSample: guard?.lastSample ?? [],
          now,
        });

        if (!verdict.accept) {
          log.warn(
            "Tier-2 {key}: suspicious fetch ({n} urls vs baseline {b}) — skipping (skip {skips}, {reason})",
            { key: src.key, n: freshUrls.length, b: prior.length, skips: updated.consecutiveSkips, reason: verdict.reason },
          );
          // Written eagerly here, NOT via persistTier2 — that runs only after a clean
          // gate/digest pass, which a skipped source never reaches. Best-effort: failing
          // to record the counter must not take the whole run down.
          try {
            await setWatcherSnapshot(watcherId, snapGuardKey(src.key), updated);
          } catch (err) {
            log.error("Tier-2 {key}: failed to persist guard record: {error}", {
              key: src.key,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          mark(src.key, "skipped", `shrink guard: ${verdict.reason}`);
          continue;
        }

        log.warn("Tier-2 {key}: accepting shrunken fetch ({n} urls vs baseline {b}) — {reason}", {
          key: src.key,
          n: freshUrls.length,
          b: prior.length,
          reason: verdict.reason,
        });
        // Fall through to the normal diff/persist path. The persist rule below
        // (`fresh \ carried`) is what keeps this from re-wedging: persisting
        // `prior ∪ emitted` on a shrink would keep every removed URL, make the baseline
        // LARGER, and re-trip the ratio guard next run against a baseline that can only
        // grow — a permanent wedge reached through the fix.
      }

      let carried: string[] = [];
      if (prior == null) {
        // Cold start for this source: baseline silently, no candidates.
        log.info("Tier-2 {key}: cold-start baseline of {n} url(s) (silent)", { key: src.key, n: freshUrls.length });
      } else {
        const seen = new Set(prior);
        const additions: Candidate[] = [];
        for (const [url, label] of freshMap) {
          if (!seen.has(url)) {
            additions.push({ id: `an:${url}`, sourceLabel: src.sourceLabel, label, url });
          }
        }
        // Burst cap (gate path only). The remainder is carried by being WITHHELD from the
        // persisted snapshot, so it re-diffs next run instead of re-forming an oversized
        // single Haiku prompt every run.
        if (burstCap != null && additions.length > burstCap) {
          carried = additions.slice(burstCap).map((c) => c.url);
          log.warn("Tier-2 {key}: {n} additions exceed the gate cap ({cap}) — carrying {carried} to the next run", {
            key: src.key,
            n: additions.length,
            cap: burstCap,
            carried: carried.length,
          });
          additions.length = burstCap;
        }
        candidates.push(...additions);
      }

      // THE persist rule: `fresh \ carried`. Never `prior ∪ emitted` (see the shrink
      // note above), and never the intersection (a Phase-1-only device — it would leave
      // the just-emitted URLs outside the baseline so they re-diff next run).
      const carriedSet = new Set(carried);
      fresh.push({
        key: src.key,
        urls: carried.length > 0 ? freshUrls.filter((u) => !carriedSet.has(u)) : freshUrls,
        // Only ask for a clear when there is something to clear — otherwise every healthy
        // run would write a delete for a key that never existed.
        ...(guard != null ? { clearGuard: true } : {}),
      });
      mark(src.key, "ok");
    } catch (err) {
      log.error("Tier-2 fetch/parse failed for {key}: {error}", {
        key: src.key,
        error: err instanceof Error ? err.message : String(err),
      });
      // No `fresh` entry → snapshot not advanced → this source retries next run. A Layer-A
      // rejection lands here too, which is why it never advances the shrink counter.
      const detail = err instanceof Error ? err.message : String(err);
      if (fetched) carryHealth(src.key); // infra (DB) failure — judges nothing about the source
      else mark(src.key, "error", detail);
    }
  }
  return { candidates, fresh, health };
}

/**
 * Layer A — stateless response validity, the PRIMARY defence. The two threat models the
 * shrink guard names (a JS challenge, a truncated transfer) are directly detectable on
 * the response itself, without any comparison against history; inferring "is this broken?"
 * from a size ratio is what let a legitimate 72% shrink disable the source for six days.
 *
 * A rejection here throws, so `fetchTier2`'s existing per-source catch treats it as a
 * FETCH ERROR: the source is skipped, its snapshot is untouched, and — load-bearing — the
 * Layer-B skip counter is NOT advanced, because a broken response is not evidence of a
 * sustained upstream change.
 */
function assertValidTextResponse(
  res: Response,
  body: string,
  url: string,
  opts: { minBytes: number; rejectHtml?: boolean; checkTruncation?: boolean },
): void {
  const ctype = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!ctype.startsWith("text/")) {
    throw new Error(`non-text content-type "${ctype || "(none)"}" for ${url}`);
  }
  if (opts.rejectHtml && ctype.startsWith("text/html")) {
    throw new Error(`unexpected HTML content-type for ${url} (challenge or error page?)`);
  }
  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes < opts.minBytes) {
    throw new Error(`body too small (${bytes} < ${opts.minBytes} bytes) for ${url}`);
  }
  // MARKDOWN SOURCES ONLY. The predicate is a markdown heuristic and must never run over
  // the blog listings: those are ~150–420 KB Next.js RSC payloads whose trailing script
  // chunk is full of `[`/`]` inside JSON strings (measured today: the last `[` sits ~30
  // bytes before the last `]` on all three sections). One unbalanced bracket in that tail
  // would flip the section into a permanent stateless wedge with no counter and no
  // self-heal — precisely the failure class Layer A exists to prevent. It also buys
  // nothing there: `parseBlogSlugs` reads `href="…"` and never consumes markdown links.
  if (opts.checkTruncation && isTruncatedMarkup(body)) {
    throw new Error(`body ends mid-link (truncated transfer?) for ${url}`);
  }
}

/**
 * Truncation predicate: an UNTERMINATED `[…](…` fragment at the end of the body.
 *
 * ⚠️ Deliberately NOT "the last line must parse as a markdown list item". The real
 * `llms.txt` ends in PROSE — `For more comprehensive documentation, see
 * [llms-full.txt](https://platform.claude.com/llms-full.txt)` — so a tail-shape check
 * would reject every healthy fetch forever, wedging the source permanently and
 * deterministically. Only an unclosed link is evidence the stream was cut.
 */
export function isTruncatedMarkup(body: string): boolean {
  const lastLinkOpen = body.lastIndexOf("](");
  if (lastLinkOpen !== -1 && body.lastIndexOf(")") < lastLinkOpen) return true;
  const lastBracketOpen = body.lastIndexOf("[");
  return lastBracketOpen !== -1 && body.lastIndexOf("]") < lastBracketOpen;
}

async function fetchLlmsTxtDocs(url: string): Promise<Map<string, string>> {
  const res = await fetch(url, {
    headers: { "User-Agent": "muninn-anthropic-watcher", Accept: "text/plain, text/markdown, */*" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = await res.text();
  assertValidTextResponse(res, body, url, {
    minBytes: LLMS_MIN_BODY_BYTES,
    rejectHtml: true,
    checkTruncation: true,
  });
  const docs = parseLlmsTxtDocs(body);
  if (docs.size === 0) throw new Error(`body parsed to zero doc links for ${url}`);
  return docs;
}

async function fetchBlogSlugs(section: string): Promise<Map<string, string>> {
  const url = `https://www.anthropic.com/${section}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "muninn-anthropic-watcher", Accept: "text/html, */*" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = await res.text();
  // No zero-link throw here: `fetchTier2`'s pre-existing `freshUrls.length === 0` branch
  // already skips an empty blog listing, and `anthropic.test.ts` pins that it is skipped
  // rather than baselined. The byte floor + content-type are the new part.
  assertValidTextResponse(res, body, url, { minBytes: BLOG_MIN_BODY_BYTES });
  return parseBlogSlugs(body, section);
}

/**
 * Extract the doc-URL set from `llms.txt`. Each line is a markdown link
 * `- [Title](https://platform.claude.com/docs/en/….md)`; we keep links whose URL
 * is under `/docs/` and ends in `.md` (excludes the one `llms-full.txt` link and
 * any non-doc links). Returns url → title for alert labels.
 */
export function parseLlmsTxtDocs(text: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const url = m[2]!;
    if (!url.includes("/docs/") || !url.endsWith(".md")) continue;
    if (!map.has(url)) {
      const label = decodeEntities(m[1]!.trim());
      map.set(url, label || url);
    }
  }
  return map;
}

/**
 * Extract the `/section/<slug>` set from a server-rendered anthropic.com listing.
 * Hrefs are `href="/news/<slug>"` (relative) or the absolute form; we skip
 * sub-paths and empty slugs. Returns canonical url → prettified slug label.
 */
export function parseBlogSlugs(html: string, section: string): Map<string, string> {
  const map = new Map<string, string>();
  // Escape each prefix in case it ever carries regex metacharacters from config.
  const prefixes = (BLOG_ARTICLE_PREFIXES[section] ?? [section]).map((p) =>
    p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const re = new RegExp(
    `href="(?:https?://www\\.anthropic\\.com)?/(?:${prefixes.join("|")})/([^"#?]+)"`,
    "gi",
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const slug = m[1]!.replace(/\/+$/, "");
    if (!slug || slug.includes("/")) continue; // skip sub-paths / the bare section page
    const url = canonicalBlogUrl(`https://www.anthropic.com/${section}/${slug}`);
    if (!map.has(url)) map.set(url, prettifySlug(slug));
  }
  return map;
}

/** `/engineering/<slug>` → `/research/<slug>`, where anthropic.com now redirects it. Other URLs unchanged. */
export function canonicalBlogUrl(url: string): string {
  return url.replace(/^https:\/\/www\.anthropic\.com\/engineering\//, "https://www.anthropic.com/research/");
}

function blogLabel(section: string): string {
  return section.charAt(0).toUpperCase() + section.slice(1);
}

function prettifySlug(slug: string): string {
  return slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Best-effort: enrich Tier-2 doc candidates with a body slice for the gate (Alert
 * depth, §10). The llms.txt candidate URLs are clean-markdown `.md` docs (per L7,
 * "`.md` doc URLs are clean markdown and fetchable directly"), so fetch the first
 * slice straight from the URL — no Huginn id-resolution, and no indexing-lag miss
 * for a brand-new doc that `anthropic-knowledge` hasn't crawled yet. Bounded to
 * {@link MAX_DOC_EXCERPT_FETCHES} with a short per-fetch timeout; any miss/error or
 * over-cap doc gates title-only. Blog candidates (HTML listings, no cheap clean
 * body) stay title-only by design. Mutates the candidates in place.
 */
async function enrichDocExcerpts(candidates: Candidate[]): Promise<void> {
  const docs = candidates.filter((c) => !c.excerpt && c.url.endsWith(".md"));
  if (docs.length === 0) return;
  const targets = docs.slice(0, MAX_DOC_EXCERPT_FETCHES);
  if (docs.length > targets.length) {
    log.warn("Doc-excerpt enrichment capped at {cap} (of {n}); the rest gate title-only", {
      cap: MAX_DOC_EXCERPT_FETCHES,
      n: docs.length,
    });
  }
  await Promise.all(
    targets.map(async (c) => {
      const controller = new AbortController();
      // Arm the timer through the body read too — clearing it before res.text()
      // would leave a slow-streaming body un-bounded and stall the awaited gate run.
      const timeout = setTimeout(() => controller.abort(), DOC_EXCERPT_TIMEOUT_MS);
      try {
        const res = await fetch(c.url, {
          headers: { "User-Agent": "muninn-anthropic-watcher", Accept: "text/markdown, text/plain, */*" },
          signal: controller.signal,
        });
        if (!res.ok) return;
        const excerpt = markdownExcerpt(await res.text());
        if (excerpt) c.excerpt = excerpt;
      } catch {
        // Best-effort: a fetch/parse/timeout error leaves the candidate title-only.
      } finally {
        clearTimeout(timeout);
      }
    }),
  );
}

/**
 * First usable plain-text slice from a clean-markdown doc: drop a leading YAML
 * frontmatter block, soften markdown punctuation, collapse whitespace, and
 * hard-truncate to {@link MAX_EXCERPT_CHARS}.
 */
function markdownExcerpt(md: string): string | undefined {
  const stripped = md
    .replace(/^﻿?\s*---\n[\s\S]*?\n---\s*/, "") // leading frontmatter, if any
    .replace(/[#*_`>]+/g, " "); // soften md markers (headings, emphasis, quotes)
  return cleanExcerpt(stripped);
}

// --- Haiku quality gate ---

/**
 * Numbered candidate list shared by the gate and digest prompts (keeps the two in
 * sync). With `withExcerpt` each candidate's truncated body slice is appended on its
 * own line — the GATE and the digest's item mode pass this so they judge content, not just
 * titles; the one-block digest omits it (default) because it rolls up to DIGEST_MAX_TIER1 items and would balloon.
 * Candidates with no excerpt render title-only either way.
 */
export function formatCandidateList(cands: Candidate[], opts?: { withExcerpt?: boolean }): string {
  return cands
    .map((c, i) => {
      const head = `${i + 1}. [${c.sourceLabel}] ${c.label}\n   ${c.url}`;
      return opts?.withExcerpt && c.excerpt ? `${head}\n   ${c.excerpt}` : head;
    })
    .join("\n");
}

/** One Anthropic model call with the shared watcher attribution. Throws on a model error. */
async function callAnthropicModel(
  prompt: string,
  model: string,
  timeoutMs: number,
  watcher: Watcher,
  telemetry?: HaikuTelemetry,
): Promise<string> {
  const { result } = await spawnHaiku(prompt, {
    source: "watcher-anthropic",
    entrypoint: `${watcher.botName ?? "jarvis"}-watcher`,
    botName: watcher.botName,
    model,
    timeoutMs,
    ...telemetry,
  });
  return result;
}

/**
 * Score the candidate batch with one Haiku call. Returns the parsed
 * `{n, score, why}` array (model omits routine churn), or "SKIP_ALL" when
 * quietMode is on and the model replied with the literal "SKIP". Throws on a
 * model error or unparseable output so the caller can retry next run.
 */
async function runGate(
  candidates: Candidate[],
  config: AnthropicConfig,
  watcher: Watcher,
  interestProfile: string | null,
  telemetry?: HaikuTelemetry,
): Promise<GateScore[] | "SKIP_ALL"> {
  const criteria = withInterestProfile(config.prompt || DEFAULT_ANTHROPIC_GATE_PROMPT, interestProfile);
  const prompt = `${criteria}\n\nCandidates:\n\n${formatCandidateList(candidates, { withExcerpt: true })}`;

  const model = config.model || DEFAULT_MODEL;
  const timeoutMs = config.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
  log.info("Watcher \"{name}\": scoring {count} candidate(s) with {model} (timeout {t}s)", {
    name: watcher.name,
    count: candidates.length,
    model,
    t: Math.round(timeoutMs / 1000),
  });

  const result = await callAnthropicModel(prompt, model, timeoutMs, watcher, telemetry);

  if (config.quietMode && isSkipResult(result)) return "SKIP_ALL";

  return parseGateScores(result, candidates.length);
}

// --- Candidate capture (Claude Learning Center, Phase B) ---

/**
 * Shelf-capture classification of a candidate by URL shape (Candidates → Summaries).
 * Drives the per-kind capture floors: GitHub churn (commits, version-stub releases)
 * must clear a higher gate score to earn an inbox slot than a new doc or blog post,
 * whose full content is always summarizable.
 */
export type CandidateKind = "commit" | "release" | "doc" | "blog";

export function candidateKind(url: string): CandidateKind {
  if (/github\.com\/[^/]+\/[^/]+\/commit\//.test(url)) return "commit";
  if (/github\.com\/[^/]+\/[^/]+\/releases\/tag\//.test(url)) return "release";
  if (url.endsWith(".md")) return "doc";
  return "blog";
}

/** Commit titles that are pure repo plumbing — never shelf-worthy regardless of score.
 *  Covers git's default singular AND plural/tag forms ("Merge branches 'a' and 'b'",
 *  "Merge tag 'v1.2'"). */
const MERGE_COMMIT_RE = /^Merge (pull request|branch(es)?|remote-tracking branch(es)?|tag)\b/i;

/**
 * Deterministic pre-filter for inbox CAPTURE only (alerts are untouched): a
 * merge/rollup commit's content is a diff of other commits, so a summary of it is
 * noise no matter how well the gate scored its keywords. Kind-scoped — a doc or blog
 * post whose title happens to start with "Merge" is not filtered.
 */
export function isShelfWorthy(c: Pick<Candidate, "label" | "url">): boolean {
  return !(candidateKind(c.url) === "commit" && MERGE_COMMIT_RE.test(c.label));
}

/**
 * Built-in per-kind capture floors layered on `candidateMinScore` (raise-only via
 * max — a raised base is never undercut). Calibrated against the 2026-07 inbox:
 * spec-repo churn (doc tweaks, blog corrections) scored 0.55–0.68 while every
 * hand-summarized commit scored 0.7+ → commit floor 0.7; SDK version-stub releases
 * clustered at 0.75–0.8 → release floor 0.8, which also equals the seeded Highlights
 * alert `minScore`, so a release that interrupts on Telegram is always summarizable
 * from the inbox (alerted ⇒ captured). Docs/blog stay at the base floor. Merge
 * commits are handled by {@link isShelfWorthy}, not these floors.
 */
const DEFAULT_KIND_FLOORS: Partial<Record<CandidateKind, number>> = {
  commit: 0.7,
  release: 0.8,
};

/** Effective inbox capture floor for one candidate kind (see candidateMinScoreByKind). */
export function captureFloor(kind: CandidateKind, config: AnthropicConfig): number {
  const explicit = config.candidateMinScoreByKind?.[kind];
  if (explicit != null) return explicit;
  const base = config.candidateMinScore ?? DEFAULT_CANDIDATE_MIN_SCORE;
  const kindDefault = DEFAULT_KIND_FLOORS[kind];
  return kindDefault != null ? Math.max(base, kindDefault) : base;
}

/**
 * Persist gated candidates into the `summary_candidates` inbox (Candidates → Summaries).
 * Captures every candidate the gate scored at or above its kind's capture floor (see
 * {@link captureFloor}), INDEPENDENT of the alert `minScore` — so the relevant middle
 * band (≥0.5, <0.8) that stays silent on Telegram still lands in the inbox for manual
 * summarizing. Merge/rollup commits are filtered deterministically first (see
 * {@link isShelfWorthy}) — capture-only, they can still alert. Best-effort: a DB error
 * is logged, never breaks the alert path. Dedup rides the table's UNIQUE(source,url)
 * + the upstream `last_notified_ids` filter, so each item is captured once (re-runs
 * upsert and keep the max score).
 */
async function captureGatedCandidates(
  candidates: Candidate[],
  byN: Map<number, GateScore>,
  config: AnthropicConfig,
  watcher: Watcher,
): Promise<void> {
  let captured = 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    if (!isShelfWorthy(c)) {
      // info, not debug: the adjacent gate-score line may say surfaced=true for the
      // same item, so a silent capture skip would look like a bug when mining logs.
      log.info("Watcher \"{name}\": capture skipped merge commit — {label}", {
        name: watcher.name,
        label: c.label,
      });
      continue;
    }
    const kind = candidateKind(c.url);
    const score = byN.get(i + 1);
    if (!score || score.score < captureFloor(kind, config)) continue;
    try {
      await upsertCandidate({
        source: "anthropic",
        url: c.url,
        title: c.label,
        candidateSrc: c.sourceLabel,
        score: score.score,
        why: score.why,
        kind,
        watcherId: watcher.id,
        botName: watcher.botName ?? null,
      });
      captured++;
    } catch (err) {
      log.error("Watcher \"{name}\": failed to capture candidate {url}: {error}", {
        name: watcher.name,
        url: c.url,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (captured > 0) {
    log.info("Watcher \"{name}\": captured {n} candidate(s) to the inbox", {
      name: watcher.name,
      n: captured,
    });
  }
}

/**
 * Auto-promote the clear headliners (Claude Learning Center, Phase B.3 / D-button).
 * For every gated candidate scored ≥ `config.autoPromoteScore`, summarize it
 * IN-PROCESS immediately — no manual click — so true must-see items land on the
 * `anthropic-summaries` shelf on their own; everything below waits in the inbox.
 *
 * Opt-in: with `autoPromoteScore` unset this is a no-op (the inbox just fills).
 * Deduped: only rows still in status `new` are kicked, so an item already
 * summarizing/summarized/dismissed from a prior run is never re-summarized (and a
 * captured candidate whose upsert was a no-op against a non-`new` row is skipped).
 * The summarize itself is fire-and-forget inside {@link autoPromoteCandidate}, so a
 * slow Claude call never blocks the watcher run. Best-effort: a per-candidate error
 * is logged and never breaks the alert path.
 */
async function maybeAutoPromote(
  candidates: Candidate[],
  byN: Map<number, GateScore>,
  config: AnthropicConfig,
  watcher: Watcher,
): Promise<void> {
  const threshold = config.autoPromoteScore;
  if (threshold == null) return;

  let promoted = 0;
  for (let i = 0; i < candidates.length; i++) {
    const score = byN.get(i + 1);
    if (!score || score.score < threshold) continue;
    const c = candidates[i]!;
    try {
      // Resolve the persisted row to read its status — the dedup gate. The row can
      // be missing when capture filtered the candidate (merge commit, or scored
      // below its kind's capture floor); such a candidate must never auto-promote.
      const row = await getCandidateBySourceUrl("anthropic", c.url);
      if (!row || row.status !== "new") continue;

      const jobId = await autoPromoteCandidate({
        id: row.id,
        title: row.title,
        url: row.url,
        sourceDocId: row.sourceDocId,
        kind: row.kind,
      });
      if (jobId) {
        promoted++;
        log.info(
          "Watcher \"{name}\": auto-promoted candidate (score {score}) → job {jobId} — {url}",
          { name: watcher.name, score: score.score.toFixed(2), jobId, url: c.url },
        );
      }
    } catch (err) {
      log.error("Watcher \"{name}\": auto-promote failed for {url}: {error}", {
        name: watcher.name,
        url: c.url,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (promoted > 0) {
    log.info("Watcher \"{name}\": auto-promoted {n} headliner(s) (score ≥ {threshold})", {
      name: watcher.name,
      n: promoted,
      threshold,
    });
  }
}

// --- Digest mode (Phase 4) ---

/**
 * Roll a window's candidates into ONE digest message (the Daily/Weekly rows), or with
 * `perItem` into one alert per picked item and one silent alert with the ids of the rest. Caps the
 * Tier-1 (feed) portion at DIGEST_MAX_TIER1 but NEVER truncates Tier-2 additions: their
 * dedup is the per-source snapshot, which `persistTier2` advances to the full fresh set
 * unconditionally, so an un-surfaced Tier-2 addition would be lost forever — whereas a
 * truncated Tier-1 item re-surfaces next run via last_notified_ids (within lookbackDays).
 * `trackingIds` are the digested set's ids only (all Tier-2 + the capped Tier-1), so the
 * dropped Tier-1 tail isn't marked seen.
 *
 * THROWS on a model error or empty output (the caller then skips persistTier2, so the
 * whole window re-surfaces and retries the next *scheduled* run — the digest rows' widened
 * lookbackDays keeps a failed run's oldest Tier-1 inside the fetch cutoff until then).
 * Without `perItem`: a single alert on success, or a silent alert on a quiet-mode SKIP. The caller
 * advances the Tier-2 snapshots only after a clean return (forward progress).
 */
async function runDigest(
  tier1Cands: Candidate[],
  tier2Cands: Candidate[],
  config: AnthropicConfig,
  watcher: Watcher,
  interestProfile: string | null,
  telemetry?: HaikuTelemetry,
  perItem = false,
): Promise<WatcherAlert[]> {
  const cappedTier1 = tier1Cands.slice(0, DIGEST_MAX_TIER1);
  const dropped = tier1Cands.length - cappedTier1.length;
  if (dropped > 0) {
    log.warn("Watcher \"{name}\": digest capped Tier-1 at {cap} (dropped {dropped}; they re-surface next run)", {
      name: watcher.name,
      cap: DIGEST_MAX_TIER1,
      dropped,
    });
  }
  // Tier-2 first so new docs/posts are never crowded out by the (capped) Tier-1 commits.
  const digestList: Candidate[] = [...tier2Cands, ...cappedTier1];
  const ids = digestList.map((c) => c.id);

  const criteria = withInterestProfile(perItem ? DEFAULT_ANTHROPIC_ITEM_PROMPT : config.prompt || DEFAULT_ANTHROPIC_DAILY_PROMPT, interestProfile);
  // A headline has to say what is new, and a release title is only a version. Not for the block: see formatCandidateList.
  const prompt = `${criteria}\n\nItems:\n\n${formatCandidateList(digestList, { withExcerpt: perItem })}`;

  const model = config.model || DEFAULT_MODEL;
  const timeoutMs = config.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
  log.info("Watcher \"{name}\": digesting {total} item(s) ({t2} tier-2 + {t1} tier-1) with {model} (timeout {t}s)", {
    name: watcher.name,
    total: digestList.length,
    t2: tier2Cands.length,
    t1: cappedTier1.length,
    model,
    t: Math.round(timeoutMs / 1000),
  });

  // Let a model error propagate — the caller catches it and skips persistTier2 (retry).
  const result = await callAnthropicModel(prompt, model, timeoutMs, watcher, telemetry);

  if (perItem) {
    const picks = pickItems(isSkipResult(result) ? "[]" : result, digestList, watcher.name);
    if (picks) {
      log.info("Watcher \"{name}\": picked {picked} of {count} item(s)", { name: watcher.name, picked: picks.length, count: digestList.length });
      const picked = new Set(picks.map((p) => p.post.id));
      const rest = ids.filter((id) => !picked.has(id));
      return [...picks.map((p) => toItemAlert(p.post, p.headline)), ...(rest.length > 0 ? [silentAlert(rest)] : [])];
    }
  }

  // quietMode: an all-churn day suppresses the digest (the Daily prompt invites "SKIP").
  // ids are still tracked (silent) so the same items aren't re-considered next run.
  if (config.quietMode && isSkipResult(result)) {
    log.info("Watcher \"{name}\": digest returned SKIP, silencing {count} item(s)", {
      name: watcher.name,
      count: digestList.length,
    });
    return [silentAlert(ids)];
  }

  // A blank model result (exit 0 but no visible text) would otherwise send a
  // header-only Telegram message AND advance the Tier-2 snapshots past these additions
  // (losing them forever). Treat it as a failure so the caller skips persist and retries
  // — mirrors runGate, which throws when extractJson finds no array.
  if (!answerText(result)) throw new Error("digest model returned empty output");

  return [{
    id: `anthropic:digest:${Date.now()}`,
    source: "anthropic",
    summary: result,
    urgency: "low",
    trackingIds: ids,
  }];
}

// --- Alert builders ---

/** A release title is often only a version, so its line in a digest names the source too. GitHub
 *  titles the feed "Release notes from <repo>". */
function headlineOf(c: Candidate): string {
  if (candidateKind(c.url) !== "release") return c.label;
  const source = c.sourceLabel.replace(/^Release notes from /i, "");
  const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  return words(c.label).includes(words(source)) ? c.label : `${source} ${c.label}`;
}

/** A release's headline that leaves out a word of its source gets the source in front, as in {@link headlineOf}. */
function toItemAlert(c: Candidate, picked: string | null): WatcherAlert {
  const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const source = words(c.sourceLabel.replace(/^Release notes from /i, "")).filter((w) => w !== "anthropic");
  const named = source.every((w) => words(picked ?? "").includes(w));
  const headline = picked && named ? picked : headlineOf(picked ? { ...c, label: picked } : c);
  return {
    ...toPlainAlert(c),
    headline,
    summary: `**${headline}**\n${c.sourceLabel} — ${c.label}\n${c.excerpt ? `${c.excerpt}\n` : ""}${c.url}`,
  };
}

function toPlainAlert(c: Candidate): WatcherAlert {
  return {
    id: c.id,
    source: "anthropic",
    sender: c.sourceLabel,
    subject: c.label,
    headline: headlineOf(c),
    url: c.url,
    summary: `**${c.sourceLabel}** — ${c.label}\n${c.url}`,
    urgency: "low",
  };
}

function toGatedAlert(c: Candidate, score: GateScore): WatcherAlert {
  const why = score.why.trim();
  const summary = why
    ? `**${c.sourceLabel}** — ${c.label}\n_${why}_\n${c.url}`
    : `**${c.sourceLabel}** — ${c.label}\n${c.url}`;
  return {
    id: c.id,
    source: "anthropic",
    sender: c.sourceLabel,
    subject: c.label,
    headline: headlineOf(c),
    url: c.url,
    score: score.score,
    summary,
    urgency: score.score >= 0.85 ? "high" : score.score >= 0.6 ? "medium" : "low",
  };
}

/**
 * One silent alert carrying the gated-out (or quiet-suppressed) candidate ids as
 * trackingIds — the runner persists them into last_notified_ids without notifying,
 * so they aren't re-evaluated next run. Unique id (never deduped) so its trackingIds
 * always persist, mirroring the x watcher's silent alert.
 */
function silentAlert(trackingIds: string[]): WatcherAlert {
  return {
    id: `anthropic:silent:${Date.now()}`,
    source: "anthropic",
    summary: "",
    urgency: "low",
    trackingIds,
    silent: true,
  };
}

// --- Atom parser (Phase 1) ---

/**
 * Minimal Atom parser. Muninn's `parseRssItems` is RSS-2.0-only (`<item>`/`<pubDate>`/
 * `<link>`-text) and returns zero items on Atom, whose entries use `<entry>`/
 * `<published>`|`<updated>` and carry the URL in a `<link href="...">` *attribute*
 * (`extractTag` reads element text only, so it can't get the href). We reuse
 * `extractTag` (which decodes + trims) for the text fields and add href extraction.
 */
export function parseAtomEntries(xml: string): AtomEntry[] {
  const feedTitle = extractFeedTitle(xml) ?? "Anthropic";
  const entries: AtomEntry[] = [];
  const entryRegex = /<entry[\s>]([\s\S]*?)<\/entry>/g;
  let match: RegExpExecArray | null;
  while ((match = entryRegex.exec(xml)) !== null) {
    const block = match[1]!;
    const title = extractTag(block, "title"); // extractTag already decodes + trims
    const url = extractAlternateHref(block);
    if (!title || !url) continue;
    const ts = extractTag(block, "published") ?? extractTag(block, "updated");
    const updatedMs = ts ? new Date(ts).getTime() : 0;
    const excerpt = extractEntryExcerpt(block);
    entries.push({
      id: url,
      url,
      title,
      updated: Number.isNaN(updatedMs) ? 0 : updatedMs,
      feedTitle,
      ...(excerpt ? { excerpt } : {}),
    });
  }
  return entries;
}

/** The feed-level `<title>` is the first one, before any `<entry>`. */
function extractFeedTitle(xml: string): string | null {
  const head = xml.split(/<entry[\s>]/)[0]!;
  return extractTag(head, "title");
}

/**
 * Atom links are `<link rel="alternate" type="text/html" href="..."/>`, but GitHub
 * varies the attribute order between feeds (releases put `rel` first, commits put
 * `type` first). So collect every `<link>` tag, prefer the `rel="alternate"` one
 * (the human page), and pull `href` independently of attribute order.
 */
function extractAlternateHref(block: string): string | null {
  const links = [...block.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  if (links.length === 0) return null;
  const alternate = links.find((l) => /rel=["']alternate["']/i.test(l)) ?? links[0]!;
  const href = alternate.match(/href=["']([^"']+)["']/i);
  return href ? decodeEntities(href[1]!) : null;
}

// --- Body excerpt (Alert depth, §10) ---

/**
 * Pull a short plain-text body slice from an Atom entry's `<content>`/`<summary>`
 * for the quality gate. GitHub feeds carry the commit message / release notes there
 * as escaped HTML, so `extractTag` decodes it once to real markup; strip the tags,
 * collapse whitespace, and hard-truncate. Returns undefined when there's no usable
 * body so the gate falls back to title-only. `<content>` wins over `<summary>`.
 */
function extractEntryExcerpt(block: string): string | undefined {
  const raw = extractTag(block, "content") ?? extractTag(block, "summary");
  return raw ? cleanExcerpt(raw.replace(/<[^>]+>/g, " ")) : undefined;
}

/** Collapse whitespace + hard-truncate a body slice to {@link MAX_EXCERPT_CHARS}. */
function cleanExcerpt(text: string): string | undefined {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  return clean.length <= MAX_EXCERPT_CHARS ? clean : `${clean.slice(0, MAX_EXCERPT_CHARS).trimEnd()}…`;
}
