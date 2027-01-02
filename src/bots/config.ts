import { readdirSync, existsSync, readFileSync, statSync, type Dirent } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { getLog } from "../logging.ts";
import { changed } from "../utils/log-on-change.ts";
import { parseHivemindConfig, type HivemindBotConfig } from "../hivemind/config.ts";
import type { McpStatusConfig } from "../ai/mcp-status.ts";
import type { HaikuBackend } from "../ai/haiku-direct.ts";
import type { ToolSurface } from "../ai/tool-surface.ts";
import type { GardenerConfig } from "../gardener/types.ts";
import { getRoleOverride } from "../db/role-overrides.ts";
import { SUMMARY_SOURCES } from "../summaries/sources.ts";
import { shownLine } from "../wiki/open-notes.ts";
import type { WikiRegistryEntry } from "../wiki/registry.ts";
import { DEFAULT_VARIANT_ID } from "./prompt-defaults.ts";
import { parseStartPage, type StartPageConfig } from "./start-page.ts";

const log = getLog("bots");

export interface RestrictedToolGroup {
  description: string;
  allowedUsers: string[];
}

export type RestrictedTools = Record<string, RestrictedToolGroup>;

export interface ChannelListeningConfig {
  enabled: boolean;
  /** Cooldown between responses in a channel (default 120000 = 2 min) */
  cooldownMs?: number;
  /** Max responses per hour across all channels (default 10) */
  maxResponsesPerHour?: number;
  /** Haiku relevance threshold (default "medium") */
  relevanceThreshold?: "low" | "medium" | "high";
  /** Number of recent messages to fetch for context (default 10) */
  contextMessages?: number;
  /** Domain keywords to help Haiku assess relevance */
  topicHints?: string[];
}

export type ConnectorType = "claude-cli" | "copilot-sdk" | "openai-compat" | "claude-sdk";

/** Valid `connector` values — shared by discovery validation + the /models editor. */
export const CONNECTOR_VALUES = ["claude-cli", "copilot-sdk", "openai-compat", "claude-sdk"] as const;
/** Valid `haikuBackend` values — shared by discovery validation + the /models editor. */
export const HAIKU_BACKEND_VALUES = ["cli", "anthropic", "copilot", "vertex"] as const;

/** Effort levels the Claude connectors pass through (`--effort` / the Agent SDK's `effort`). */
export const EFFORT_VALUES = ["low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_VALUES)[number];

/** The per-bot config.json fields editable from the /models dashboard page. */
export const EDITABLE_BOT_FIELDS = ["connector", "model", "thinkingMaxTokens", "haikuBackend"] as const;
export type EditableBotField = (typeof EDITABLE_BOT_FIELDS)[number];

export function isEditableBotField(key: string): key is EditableBotField {
  return (EDITABLE_BOT_FIELDS as readonly string[]).includes(key);
}

/**
 * Validate a single editable config.json field with discovery-aligned rules
 * (enum lists shared via `CONNECTOR_VALUES`/`HAIKU_BACKEND_VALUES`; message
 * phrasing modeled on `validateEnumField`/`validateScalarField` below). The
 * editor is deliberately STRICTER than discovery for scalar fields: it rejects
 * an empty `model` and a negative/non-integer `thinkingMaxTokens`, which
 * discovery would keep silently — never write a value discovery merely
 * tolerates. Returns null when valid, otherwise the rejection message.
 * `value === null` means "clear the field" (revert to default) — always valid.
 */
export function validateBotConfigField(name: string, field: EditableBotField, value: unknown): string | null {
  if (value === null) return null;
  switch (field) {
    case "connector":
      if (typeof value !== "string" || !(CONNECTOR_VALUES as readonly string[]).includes(value)) {
        return `Bot "${name}" has unknown connector "${String(value)}" — valid values: ${CONNECTOR_VALUES.join(", ")}`;
      }
      return null;
    case "haikuBackend":
      if (typeof value !== "string" || !(HAIKU_BACKEND_VALUES as readonly string[]).includes(value)) {
        return `Bot "${name}" has unknown haikuBackend "${String(value)}" — valid values: ${HAIKU_BACKEND_VALUES.join(", ")}`;
      }
      return null;
    case "model":
      if (typeof value !== "string") {
        return `Bot "${name}" config.json field "model" should be a string but is ${typeof value} (${String(value)})`;
      }
      if (value.trim().length === 0) return `Bot "${name}" config.json field "model" must not be empty`;
      return null;
    case "thinkingMaxTokens":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return `Bot "${name}" config.json field "thinkingMaxTokens" should be a number but is ${typeof value} (${String(value)})`;
      }
      if (!Number.isInteger(value) || value < 0) {
        return `Bot "${name}" config.json field "thinkingMaxTokens" must be a non-negative integer`;
      }
      return null;
  }
}

export interface BotConfig {
  name: string;
  /** Absolute path to the bot folder — used as cwd for Claude CLI spawns */
  dir: string;
  persona: string;
  telegramBotToken?: string;
  telegramAllowedUserIds: string[];
  slackBotToken?: string;
  slackAppToken?: string;
  slackAllowedUserIds: string[];
  /** AI connector backend — defaults to "claude-cli" */
  connector?: ConnectorType;
  /** Override the Haiku backend for this bot's async extractors + research_knowledge
   *  decomposer. When unset, `resolveBackend()` picks via the connector default
   *  (`copilot-sdk` → `copilot`, else `cli`). The process-wide `HAIKU_BACKEND` env
   *  var still trumps this (debug knob). */
  haikuBackend?: HaikuBackend;
  /** Claude model override (e.g. "opus", "sonnet") — falls back to global CLAUDE_MODEL */
  model?: string;
  /** Thinking budget for models that take one (Haiku 4.5 and older). Claude Code
   *  ignores it on adaptive-thinking models — Opus/Sonnet 4.6 and later, including
   *  the 5.5 models — and `0` does not turn thinking off on a model that rejects
   *  disabled thinking; set `effort` there. On openai-compat it is the request's
   *  `max_tokens`. */
  thinkingMaxTokens?: number;
  /** Effort level for the Claude connectors (`claude-cli` → `--effort`,
   *  `claude-sdk` → `effort`). The thinking control on adaptive-thinking models.
   *  Unset ⇒ Claude Code's default for the model. Ignored by copilot-sdk and
   *  openai-compat. */
  effort?: EffortLevel;
  /** Claude timeout override in ms — falls back to global CLAUDE_TIMEOUT_MS */
  timeoutMs?: number;
  /** Base URL for OpenAI-compatible API (e.g. "http://localhost:1234/v1") */
  baseUrl?: string;
  /** Absolute path to the bot's knowledge wiki, browsed by the dashboard `/wiki`
   *  reader. Configured in config.json as a path relative to the bot folder
   *  (same semantics as `.mcp.json` relative paths); resolved to absolute at
   *  discovery. Unset means the bot has no browsable wiki (`/wiki?bot=<name>`
   *  shows an empty state). */
  wikiDir?: string;
  /** Huginn search collections backing this wiki's `/wiki` **Ask** tab (research-
   *  style Q&A scoped to the wiki). Configured in config.json as `wikiCollections`
   *  (a string array). Unset ⇒ the Ask tab has no corpus and returns a clean
   *  "no collection connected" error. Plumbed onto the wiki registry entry. */
  wikiCollections?: string[];
  /** Explicit per-wiki synthesis-bot pin for this bot's OWN wiki. Names the bot
   *  that answers the wiki's Ask / What's-new digest, beating both the owner
   *  fast-gate and the research-bot fallback (see `resolveWikiSynthesisBot`).
   *  Configured in config.json as `wikiSynthesisBot` (a string). Plumbed onto the
   *  wiki registry entry. Unset ⇒ owner/fallback routing. Deliberately bypasses
   *  the opus fast-gate — e.g. capra pinning its own opus bot is an informed
   *  choice. A pin naming no discovered bot is warned + ignored at resolve time. */
  wikiSynthesisBot?: string;
  /** Context window size in tokens — used to show usage percentage (e.g. 32768 for local models) */
  contextWindow?: number;
  /** Per-tool-group user restrictions — tools not listed here are available to all */
  restrictedTools?: RestrictedTools;
  /** Channel listening config — passive relevance-based responses in active channels */
  channelListening?: ChannelListeningConfig;
  /** Show the strip with a running answer's steps under the web chat's messages (default true) */
  showWaterfall?: boolean;
  /** Opt in to teaching the bot the presentational block-component vocabulary
   *  (Callout/Verdict/Pill/Figure/FileRef/ComparisonTable) in its chat system
   *  prompt. Absent/false ⇒ plain markdown only. Web chat renders the components;
   *  Telegram/Slack show the compiler-enforced plain-text fallbacks. */
  componentAnswers?: boolean;
  /** Configurable prompts for research flows */
  prompts?: BotPrompts;
  /** `welcome.md`: markdown the web chat shows in a thread with no message yet. */
  welcome?: string;
  /**
   * Extra CLI flags appended to the `claude` spawn (between the trailing
   * `--system-prompt` and the `--` separator). Used by the benchmark runner
   * to inject `--strict-mcp-config` and `--disallowedTools` for cell
   * isolation. Prod bots leave this unset.
   */
  spawnArgs?: string[];
  /** Env var names removed from the claude-cli spawn env, inherited ones
   *  included. The work map omits `MAX_THINKING_TOKENS`. Prod bots leave this unset. */
  spawnEnvOmit?: string[];
  /**
   * Tool names to exclude from the AI session. Set dynamically per-request
   * (e.g. for jira-analysis flows to block native tools and force MCP usage).
   * For copilot-sdk: passed as `excludedTools` to `createSession`.
   * For claude-cli: converted to `--disallowedTools` spawn args.
   */
  excludedTools?: string[];
  /**
   * Tool names to allow (allow-list). For claude-sdk: mapped to the SDK
   * `tools` option (the built-in base set) — under `bypassPermissions` the
   * SDK's own `allowedTools` option only suppresses prompts and cannot
   * restrict the surface. MCP tools are fenced via `excludedTools`
   * (→ `disallowedTools`). Empty/unset ⇒ full surface. Other connectors
   * ignore it today.
   */
  allowedTools?: string[];
  /**
   * Run with NO tools at all: no built-ins, no MCP servers (neither the bot's
   * `.mcp.json` nor, on claude-cli, the user-global ones the CLI discovers on
   * its own) and no custom agents. Wins over `allowedTools`. Set per-call by
   * the fence in `src/core/fenced-one-shot.ts`, never in config.json.
   */
  toolsDisabled?: boolean;
  /**
   * The one-shot's declared tool surface. Set per-call by `executeOneShot`
   * from its required `toolSurface` option, never in config.json. The
   * claude-cli and claude-sdk connectors fence `{ read }`, `{ web }` and
   * `{ readSearch }`, copilot-sdk runs `{ mcpTools }`, and each connector
   * refuses the shapes it cannot run. See `src/ai/tool-surface.ts`.
   */
  toolSurface?: ToolSurface;
  /**
   * Ends the call and what it started. Set per-call by `executeOneShot` from
   * its `signal` option, never in config.json: a run with it settles only when
   * its own Claude process is gone. openai-compat refuses it.
   */
  abortSignal?: AbortSignal;
  /** Hivemind peer-to-peer integration config — parsed from `hivemind` block in config.json */
  hivemind?: HivemindBotConfig;
  /** MCP status probing config — controls cache TTL and which servers are critical */
  mcpStatus?: McpStatusConfig;
  /** True when the bot's .mcp.json registers a `research` MCP server (the
   *  muninn-side `research_knowledge` tool). Drives the one-line system-prompt
   *  nudge in `buildPrompt`. Detected once at discovery. */
  hasResearchKnowledge?: boolean;
  /** Default collections from the bot's `knowledge` MCP server env
   *  (`KNOWLEDGE_COLLECTIONS`). Resolved once at discovery so the research MCP
   *  server doesn't re-read .mcp.json on every tool call. `undefined` means
   *  "search all collections huginn knows about". */
  defaultKnowledgeCollections?: string[];
  /** Wiki-gardener config (per-bot config.json `gardener` block). Requires
   *  `wikiDir`. See src/gardener/. */
  gardener?: GardenerConfig;
  /** Auto-commit config for programmatic wiki writes (per-bot config.json
   *  `wikiAutoCommit` block). See `src/wiki/commit.ts`. */
  wikiAutoCommit?: WikiAutoCommitConfig;
  /** Hold watcher alerts and send them as one digest per slot; absent sends each at once. */
  alertDigest?: AlertDigestConfig;
  /** Check the claims of a web answer against the wiki after it is shown; absent checks nothing. */
  answerSources?: AnswerSourcesConfig;
  /** The box on a wiki's first page that searches it or asks this bot. */
  startPage?: StartPageConfig;
  /** On the summarizer bot: keep every saved summary's points and their vectors, for comparing. Default off. */
  summaryCompare?: boolean;
}

/** config.json `answerSources`. See `src/answer-sources/`. */
export interface AnswerSourcesConfig {
  /** The tools that read the wiki, each by its own name, without its server's. */
  tools: string[];
  /** Checks with this model instead of the bot's own. */
  model?: string;
}

/** Per-bot auto-commit config for programmatic wiki writes (gardener apply,
 *  source drafter). `push` defaults to true — opt out to commit locally only.
 *  `catalogKinds` is the wiki's index-cataloging policy — which page kinds get an
 *  index.md catalog line (default `["concept"]`; jarvis adds `"source"`). Entities
 *  are never cataloged regardless of this list (see `catalogPage` in wire.ts). */
export interface WikiAutoCommitConfig {
  push?: boolean;
  catalogKinds?: string[];
}

/** `slots` are "HH:MM" in each owner's time zone, sorted and distinct, never empty after discovery. */
export interface AlertDigestConfig {
  slots: string[];
  /** Tell a story about X once, also when another post is about it; absent, only a repeated link is dropped. */
  oncePerStory?: boolean;
  /** Just before each digest, send the best saved video whose wiki page was added since the digest before, as a silent photo. */
  bestSave?: boolean;
}

export interface PromptVariant {
  /** Variant id derived from the filename (e.g. "coder" for jiraAnalysis.coder.md). */
  id: string;
  /** Human-readable label from `<!-- label: ... -->` on the first line, or title-cased id. */
  label: string;
  /** Prompt body with the label comment stripped. */
  content: string;
}

export interface BotPrompts {
  /** Default Jira task analysis prompt (from Chrome extension). The Jira content is appended automatically. */
  jiraAnalysis?: string;
  /** Named variants of the Jira analysis prompt — discovered from `prompts/jiraAnalysis.<id>.md`. */
  jiraAnalysisVariants?: PromptVariant[];
  /** Prompt for the "Investigate Code" follow-up button after Jira analysis. */
  investigateCode?: string;
  /** Prompt for the "Deep Analysis" follow-up button after code investigation — parallel agent verification. */
  deepAnalysis?: string;
  /** Prompt for the "Generate Test Spec" follow-up button after deep analysis. */
  specGeneration?: string;
  /** Prompt for the "Generate Spec" button after Jira analysis — produces the domain layer
   *  (Forretningsregel + Gitt/Når/Så + Akseptansekriterier) drafted early, before code, for the
   *  fagperson review gate. Distinct from `specGeneration`, which runs late and folds in code findings. */
  specDomain?: string;
  /** Per-bot override of the SHIPPED default share preset (`prompts/share.md`).
   *  The shipped non-default presets survive alongside it — the merge lives in the
   *  share service (`src/share/presets.ts`), not here. */
  share?: string;
  /** Named share presets — discovered from `prompts/share.<id>.md`. An id colliding
   *  with a shipped preset overrides it; a new id appends. */
  shareVariants?: PromptVariant[];
  /**
   * **Type-level anchor. Declared, never assigned — leave it that way.**
   *
   * `VARIANT_PROMPT_FIELDS` is `satisfies Partial<Record<keyof BotPrompts, keyof
   * BotPrompts>>`, so its KEY must itself be a `BotPrompts` field or the entry
   * raises TS2561. `jiraTemplate` is deliberately NOT in `SINGLE_PROMPT_KEYS`:
   * there is no bare `jiraTemplate.md` concept (a Jira template is always a named
   * id — bug/story/task/spike), so a stray `jiraTemplate.md` should keep hitting
   * the unknown-file warn rather than loading into a field nothing reads.
   *
   * The next reader's instinct on seeing an unassigned optional is to "fix" it by
   * adding it to `SINGLE_PROMPT_KEYS`. Don't: that silently starts accepting a
   * file the composer will never look at.
   */
  jiraTemplate?: string;
  /** Named Jira task templates — discovered from `prompts/jiraTemplate.<id>.md`.
   *  An id colliding with a shipped template overrides it; a new id appends.
   *  Merge lives in `src/jira/templates.ts`, not here. */
  jiraTemplateVariants?: PromptVariant[];
  /**
   * **Type-level anchor, like `jiraTemplate` above — declared, never assigned.**
   * A capture summary KIND is always a named id (`standard`/`deep`/`talk-notes`
   * ship in `src/summaries/presets.ts`), so there is no bare `captureSummary.md`
   * and a stray one keeps hitting the unknown-file warn.
   */
  captureSummary?: string;
  /** Named capture summary kinds — discovered from `prompts/captureSummary.<id>.md`.
   *  An id colliding with a shipped kind replaces that kind's INSTRUCTION (its
   *  run options are kept); a new id appends. Merge lives in
   *  `src/summaries/presets.ts`, not here. */
  captureSummaryVariants?: PromptVariant[];
}

const SINGLE_PROMPT_KEYS = ["jiraAnalysis", "investigateCode", "deepAnalysis", "specGeneration", "specDomain", "share"] as const satisfies readonly (keyof BotPrompts)[];

/** Prompt keys that ALSO accept `<key>.<id>.md` variant files, mapped to the
 *  `BotPrompts` field the collected variants are exposed on. The map (rather than
 *  a bare key list plus a hardcoded assignment) is what keeps adding a variant key
 *  a one-line change that the compiler checks — and `Partial<Record<keyof …>>` is
 *  what makes it check the KEYS as well as the values (a `Record<string, …>`
 *  constraint accepts a typo'd key silently; this one raises TS2561). */
const VARIANT_PROMPT_FIELDS = {
  jiraAnalysis: "jiraAnalysisVariants",
  share: "shareVariants",
  // Jira COMPOSER templates (`src/jira/`), not the jiraAnalysis reader flow.
  // Variant-only — see the `jiraTemplate` doc comment on `BotPrompts` for why the
  // key is declared there but kept out of `SINGLE_PROMPT_KEYS`.
  jiraTemplate: "jiraTemplateVariants",
  // Capture summary KINDS (`src/summaries/presets.ts`). Variant-only, same rule.
  captureSummary: "captureSummaryVariants",
} as const satisfies Partial<Record<keyof BotPrompts, keyof BotPrompts>>;

const VARIANT_PROMPT_KEYS = Object.keys(VARIANT_PROMPT_FIELDS) as (keyof typeof VARIANT_PROMPT_FIELDS)[];

/**
 * How to fix a `<key>.default.md`, per key.
 *
 * The single message this replaced said *"rename it (the bare `<key>.md` is
 * already the default)"* — true for `share`/`jiraAnalysis`, and a dead end for a
 * VARIANT-ONLY key: `jiraTemplate` is deliberately out of `SINGLE_PROMPT_KEYS`,
 * so the file the author was sent to rename to hits the unknown-file warn on the
 * very next discovery. One warning walking an author into another warning is
 * worse than no warning: it reads as a bug in the loader.
 */
export function reservedVariantIdHint(baseKey: string): string {
  return (SINGLE_PROMPT_KEYS as readonly string[]).includes(baseKey)
    ? `rename it (the bare ${baseKey}.md is already the default)`
    : `${baseKey} is a variant-only key with no bare default — give the file a real id, e.g. ${baseKey}.bug.md (${baseKey}.<id>.md)`;
}

/** Re-exported from the dependency-free `prompt-defaults.ts`, where they live so
 *  the IO-free share preset layer can have them without pulling this module's
 *  `node:fs`/db graph. Shared by the `/api/research/variants` endpoint, the
 *  `promptVariant` resolution in research-routes, and `share/presets.ts`. */
export { DEFAULT_VARIANT_ID, DEFAULT_VARIANT_LABEL } from "./prompt-defaults.ts";

const LABEL_COMMENT_RE = /^\s*<!--\s*label:\s*(.+?)\s*-->\s*\r?\n?/;

/** "code-review" → "Code Review". Used when a variant file omits a `<!-- label: -->` line. */
function titleCaseId(id: string): string {
  return id
    .split(/[-_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function parseLabel(content: string, fallbackId: string): { label: string; content: string } {
  const match = content.match(LABEL_COMMENT_RE);
  if (!match) return { label: titleCaseId(fallbackId), content };
  // Strip the comment line either way; a blank label falls back to the id.
  const body = content.slice(match[0].length);
  const label = match[1]!.trim();
  return { label: label || titleCaseId(fallbackId), content: body };
}

function loadPromptsFromDir(botDir: string, botName: string): BotPrompts | undefined {
  const promptsDir = join(botDir, "prompts");
  let entries: Dirent[];
  try {
    entries = readdirSync(promptsDir, { withFileTypes: true });
  } catch (err) {
    // Missing prompts/ dir is the common case — silent. Anything else (bad perms,
    // a file named "prompts") is worth surfacing without aborting bot discovery.
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      log.warn("Bot \"{name}\" prompts/ dir not readable: {error}", { name: botName, error: String(err) });
    }
    return undefined;
  }

  const result: BotPrompts = {};
  const singleKeys = new Set<string>(SINGLE_PROMPT_KEYS);
  const variantKeys = new Set<string>(VARIANT_PROMPT_KEYS);
  const variantsByKey: Record<string, PromptVariant[]> = {};

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const stem = entry.name.slice(0, -3);
    const raw = readFileSync(join(promptsDir, entry.name), "utf-8");

    // A blank file is ABSENT, not an empty prompt. Kept whole, an empty `share.md`
    // replaced the shipped default with "" (`prompts.share ?? DEFAULT` keeps a
    // present-but-empty string) and the flow would have run on an instruction-free
    // prompt. Same for a variant: an empty preset is worse than no preset.
    if (raw.trim() === "") {
      log.warn("Bot \"{name}\" prompt file prompts/{file} is empty — ignoring it", {
        name: botName,
        file: entry.name,
      });
      continue;
    }

    if (singleKeys.has(stem)) {
      result[stem as keyof BotPrompts] = raw as never;
      continue;
    }

    const dotIdx = stem.indexOf(".");
    if (dotIdx > 0) {
      const baseKey = stem.slice(0, dotIdx);
      const variantId = stem.slice(dotIdx + 1);
      if (variantKeys.has(baseKey) && variantId.length > 0) {
        if (variantId === DEFAULT_VARIANT_ID) {
          log.warn("Bot \"{name}\" prompt file prompts/{file} uses the reserved \"{id}\" variant id — {hint}", {
            name: botName,
            file: entry.name,
            id: DEFAULT_VARIANT_ID,
            hint: reservedVariantIdHint(baseKey),
          });
          continue;
        }
        const { label, content } = parseLabel(raw, variantId);
        // A file carrying ONLY a `<!-- label: … -->` line is blank too.
        if (content.trim() === "") {
          log.warn("Bot \"{name}\" prompt file prompts/{file} has no body below its label — ignoring it", {
            name: botName,
            file: entry.name,
          });
          continue;
        }
        (variantsByKey[baseKey] ??= []).push({ id: variantId, label, content });
        continue;
      }
    }

    log.warn("Bot \"{name}\" has unknown prompt file prompts/{file} — expected <key>.md, or <key>.<id>.md for a variant key ({variantKeys})", {
      name: botName,
      file: entry.name,
      variantKeys: VARIANT_PROMPT_KEYS.join(", "),
    });
  }

  for (const [baseKey, variants] of Object.entries(variantsByKey)) {
    variants.sort((a, b) => a.id.localeCompare(b.id));
    result[VARIANT_PROMPT_FIELDS[baseKey as keyof typeof VARIANT_PROMPT_FIELDS]] = variants;
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Discovers all bot folders that have a CLAUDE.md — no platform tokens required.
 * Used by dashboard (MCP debug, chat page).
 */
export function discoverAllBots(): BotConfig[] {
  return discoverBotsInternal({ requireTokens: false });
}

/**
 * Picks the bot used for backend summarization jobs (YouTube / X article /
 * anthropic / TikTok). Honors the `SUMMARIZER_BOT` env var (matched by name,
 * case-insensitive); falls back to the first discovered bot when unset or
 * unmatched. The chosen bot's config decides the connector + model + timeout for
 * these jobs (routed through `executeOneShot`), so without this knob the model
 * silently depends on bot-folder directory order.
 */
export function resolveSummarizerBot(bots: BotConfig[]): BotConfig | undefined {
  const { bot, missing } = findSummarizerBot(bots);
  if (missing && bot) log.warn("SUMMARIZER_BOT=\"{wanted}\" not found among discovered bots — using {fallback}", { wanted: missing, fallback: bot.name });
  return bot;
}

/** {@link resolveSummarizerBot} without its warning, for the menu, which asks on every page. */
export function findSummarizerBot(bots: BotConfig[]): { bot?: BotConfig; missing?: string } {
  // A DB override (edited from /models) beats the env var. The snapshot is
  // primed at startup and refreshed on every write, so this stays sync + hot.
  const wanted = (getRoleOverride("SUMMARIZER_BOT") ?? process.env.SUMMARIZER_BOT)?.trim().toLowerCase();
  const match = wanted ? bots.find((b) => b.name.toLowerCase() === wanted) : undefined;
  return { bot: match ?? bots[0], missing: wanted && !match ? wanted : undefined };
}

/**
 * A bot fit to be the *default* interactive Research synthesizer: fast enough
 * for interactive Q&A. Opus is the slow, expensive first-discovered default
 * (capra), so skip it; an unset `model` falls back to the sonnet-class global
 * `CLAUDE_MODEL`, so unset counts as fast. (An explicit `?bot=` may still pin a
 * slow bot — this gate only governs the auto-pick in {@link resolveResearchBot}.)
 * Connector no longer matters: synthesis routes through `executeOneShot`, so
 * every connector (copilot-sdk / openai-compat / claude-sdk / claude-cli) works.
 */
function isFastResearchBot(bot: BotConfig): boolean {
  return !(bot.model ?? "").toLowerCase().includes("opus");
}

/**
 * Picks the bot used to synthesize Research (Claude Learning Center) answers.
 * Unlike the batch summarizer, Research is interactive — and spends a Claude
 * call per follow-up turn — so the default favors speed. Resolution order:
 *   1. `RESEARCH_BOT` env (matched by name, case-insensitive) — explicit override.
 *   2. The first discovered bot fast enough for interactive Q&A (see
 *      `isFastResearchBot`) — skips opus.
 *   3. `resolveSummarizerBot` (which itself honors `SUMMARIZER_BOT`, then
 *      first-discovered) — last resort when every bot is a slow (opus) one.
 * The `?bot=` query param on `/api/research/ask` still overrides all of this.
 */
export function resolveResearchBot(bots: BotConfig[]): BotConfig | undefined {
  if (bots.length === 0) return undefined;
  // A DB override (edited from /models) beats the env var — see the note in
  // resolveSummarizerBot for why this reads a sync in-memory snapshot.
  const wanted = (getRoleOverride("RESEARCH_BOT") ?? process.env.RESEARCH_BOT)?.trim().toLowerCase();
  if (wanted) {
    const match = bots.find((b) => b.name.toLowerCase() === wanted);
    if (match) return match;
    log.warn("RESEARCH_BOT=\"{wanted}\" not found among discovered bots — falling back to a fast bot", {
      wanted,
    });
  }
  return bots.find(isFastResearchBot) ?? resolveSummarizerBot(bots);
}

/**
 * Picks the bot that synthesizes a *wiki's* Ask answer / What's-new digest.
 * Owner-routing: the bot that owns the wiki answers its own wiki (jarvis wiki →
 * jarvis, nav wiki → melosys), so retrieval + synthesis run under the correct
 * identity instead of the single global research bot. Resolution, in order:
 *   - **Explicit pin** (`entry.synthesisBot`, from a bot's `wikiSynthesisBot`
 *     config field or a `WIKI_EXTRA` fourth segment) naming a DISCOVERED bot
 *     (case-insensitive) → `{ bot: pinned, origin: "pinned" }`. A pin
 *     deliberately BYPASSES the opus fast-gate — pinning capra's own opus bot
 *     for capra's wiki, or keeping melosys-kode-wiki on melosys, is an informed
 *     choice. A pin naming no discovered bot is warned + ignored, falling
 *     through to owner/fallback below.
 *   - A bot-owned wiki (`entry.source === "bot"`, its `name` IS the owning bot's
 *     name) whose owner is discovered AND fast enough for interactive Q&A
 *     (`isFastResearchBot`, skips opus) → `{ bot: owner, origin: "owner" }`.
 *   - Everything else — a standalone (`WIKI_EXTRA`) wiki, an unknown/undefined
 *     entry (the ask handler resolves before its unknown-wiki preflight), an
 *     owner missing from discovery, or an *opus* owner (capra) too slow for
 *     interactive answers → `resolveResearchBot` fallback (so the hot
 *     `RESEARCH_BOT` override still steers it), tagged `origin: "fallback"`.
 * Reason-carrying shape mirrors `resolveBackendWithReason`. Takes `bots` (like
 * the other role resolvers) so callers inject discovery and the registry module
 * keeps its "no bot discovery at import" property.
 */
export function resolveWikiSynthesisBot(
  entry: WikiRegistryEntry | undefined,
  bots: BotConfig[],
): { bot: BotConfig | undefined; origin: "pinned" | "owner" | "fallback" } {
  if (entry?.synthesisBot) {
    const pinned = bots.find((b) => b.name.toLowerCase() === entry.synthesisBot!.toLowerCase());
    if (pinned) return { bot: pinned, origin: "pinned" };
    log.warn(
      "Wiki \"{wiki}\" pins synthesisBot \"{pin}\" — no discovered bot by that name; ignoring pin, falling back to owner/research",
      { wiki: entry.name, pin: entry.synthesisBot },
    );
  }
  if (entry?.source === "bot") {
    const owner = bots.find((b) => b.name.toLowerCase() === entry.name.toLowerCase());
    if (owner && isFastResearchBot(owner)) return { bot: owner, origin: "owner" };
  }
  return { bot: resolveResearchBot(bots), origin: "fallback" };
}

/**
 * A key that changes whenever {@link resolveWikiSynthesisBot} over
 * `discoverAllBots()` could answer differently for the same entry: the bots
 * root, each bot folder (a CLAUDE.md or config.json added, removed or renamed
 * in) and each `config.json`, each stamped by ctime and size (ctime moves on
 * every content write, chmod and utimes, so a permission-only change or a
 * write with its old mtime restored is seen too), plus the two role knobs the
 * fallback reads (DB override, then env). Built from `readdir` and `stat`
 * only: no config.json is read or parsed, so no discovery warn fires; a bad
 * `MUNINN_BOTS_DIR` is warned by `resolveBotsDir`/`readBotsDirEntries`, once
 * per value. For a memo over that resolution (the reader's who line, read on
 * every page navigation); a caller that runs a turn still discovers afresh.
 */
export function wikiSynthesisInputsKey(): string {
  const stamp = (p: string): string => {
    try {
      // Nanoseconds: Bun's `ctimeMs` is a whole millisecond, and a write, a
      // chmod and a utimes inside one millisecond would share it.
      const s = statSync(p, { bigint: true });
      return `${s.ctimeNs}:${s.size}`;
    } catch {
      return "-";
    }
  };
  const resolved = resolveBotsDir();
  const parts: string[] = [
    `research=${getRoleOverride("RESEARCH_BOT") ?? ""}|${process.env.RESEARCH_BOT ?? ""}`,
    `summarizer=${getRoleOverride("SUMMARIZER_BOT") ?? ""}|${process.env.SUMMARIZER_BOT ?? ""}`,
  ];
  if (!existsSync(resolved)) return [...parts, `missing:${resolved}`].join("\n");
  const { root, entries } = readBotsDirEntries(resolved);
  parts.push(`${root}@${stamp(root)}`);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    parts.push(`${entry.name}@${stamp(dir)}/${stamp(join(dir, "config.json"))}`);
  }
  return parts.join("\n");
}

/**
 * Discovers bots that have both a CLAUDE.md and at least one platform token
 * (Telegram or Slack). Used for starting actual bot instances.
 */
export function discoverActiveBots(): BotConfig[] {
  return discoverBotsInternal({ requireTokens: true });
}

/** `welcome.md`'s text. Absent, blank or unreadable is no welcome, never a bot that fails to load. */
function loadWelcome(botDir: string, botName: string): string | undefined {
  const file = join(botDir, "welcome.md");
  if (!existsSync(file)) return undefined;
  try {
    return readFileSync(file, "utf-8").trim() || undefined;
  } catch (err) {
    log.warn("Bot \"{name}\" welcome.md not readable: {error}", { name: botName, error: String(err) });
    return undefined;
  }
}

function validateEnumField<T extends string>(
  settings: Record<string, unknown>,
  key: string,
  valid: readonly T[],
  botName: string,
): void {
  const value = settings[key];
  if (value && !valid.includes(value as T)) {
    log.warn(
      `Bot "{name}" has unknown ${key} "{value}" — valid values: {valid}`,
      { name: botName, value: String(value), valid: valid.join(", ") },
    );
    delete settings[key];
  }
}

/**
 * Guards a scalar config.json field against the wrong JSON type. The fields are
 * read back with blind `as number`/`as boolean`/`as string` casts, so an entry
 * like `"timeoutMs": "180000"` (string) would otherwise flow through untyped and
 * misbehave downstream (NaN math, wrong spawn args). On a type mismatch we warn
 * and drop the key so the field falls back to its default — same graceful
 * posture as {@link validateEnumField}.
 */
function validateScalarField(
  settings: Record<string, unknown>,
  key: string,
  expected: "string" | "number" | "boolean",
  botName: string,
): void {
  const value = settings[key];
  if (value !== undefined && typeof value !== expected) {
    log.warn(
      `Bot "{name}" config.json field "${key}" should be a ${expected} but is {type} ({value}) — ignoring it (using default)`,
      { name: botName, type: typeof value, value: String(value) },
    );
    delete settings[key];
  }
}

/**
 * Guards a string-array config.json field (e.g. `wikiCollections`). A non-array,
 * or an array containing a non-string element, is warned about and dropped whole
 * so the field falls back to its default (undefined) — same graceful posture as
 * {@link validateScalarField}. An empty array is valid (kept).
 */
function validateStringArrayField(
  settings: Record<string, unknown>,
  key: string,
  botName: string,
): void {
  const value = settings[key];
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    log.warn(
      `Bot "{name}" config.json field "${key}" should be an array of strings — ignoring it (using default)`,
      { name: botName, value: String(value) },
    );
    delete settings[key];
  }
}

/**
 * Validate the nested `gardener` config block (per-bot config.json). A non-object
 * value is dropped whole; individual mistyped sub-fields warn + drop (falling back
 * to the code default), matching {@link validateScalarField}'s graceful posture.
 */
function validateGardenerConfig(settings: Record<string, unknown>, botName: string): void {
  const value = settings.gardener;
  if (value === undefined) return;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    log.warn(
      `Bot "{name}" config.json field "gardener" should be an object — ignoring it (using defaults)`,
      { name: botName },
    );
    delete settings.gardener;
    return;
  }
  const g = value as Record<string, unknown>;
  validateScalarField(g, "enabled", "boolean", botName);
  validateScalarField(g, "minClusterSize", "number", botName);
  validateScalarField(g, "lookbackDays", "number", botName);
  validateScalarField(g, "maxProposalsPerRun", "number", botName);
  validateAutoApplyConfig(g, botName);
}

/** Unknown collections are dropped, and with none left the key goes: a typo must
 *  leave pages in the review queue, never add some nobody listed. */
function validateAutoApplyConfig(gardener: Record<string, unknown>, botName: string): void {
  const value = gardener.autoApply;
  if (value === undefined) return;
  const raw = (value as { collections?: unknown } | null)?.collections;
  const listed: unknown[] = Array.isArray(raw) ? raw : [];
  const known = new Set(SUMMARY_SOURCES.map((s) => s.collection));
  const collections = listed.filter((c): c is string => typeof c === "string" && known.has(c));
  if (collections.length < listed.length) {
    log.warn('Bot "{name}" config.json field "gardener.autoApply.collections" has unknown collection(s) {bad}, dropping them (valid: {valid})', {
      name: botName,
      bad: listed.filter((c) => !collections.includes(c as string)).map((c) => JSON.stringify(c)).join(", "),
      valid: [...known].join(", "),
    });
  }
  if (collections.length === 0) {
    log.warn('Bot "{name}" config.json field "gardener.autoApply" lists no collection, so every draft waits for a review', { name: botName });
    delete gardener.autoApply;
    return;
  }
  gardener.autoApply = { collections };
}

/** The page kinds a wiki may list in `wikiAutoCommit.catalogKinds`. `entity` is
 *  accepted for symmetry but has no effect — entities are hard-skipped from the
 *  index regardless (see `catalogPage` in gardener/wire.ts). */
const VALID_CATALOG_KINDS = new Set(["concept", "source", "entity"]);

/**
 * Validate the nested `wikiAutoCommit` config block (per-bot config.json). A
 * non-object value is dropped whole; a mistyped `push` sub-field warns + drops
 * (falling back to the code default of push-on); a mistyped `catalogKinds`
 * (non-array / non-string element) drops the whole field, and any UNKNOWN element
 * value (e.g. a "concpt" typo) is warned about and removed while the valid ones
 * are kept. An empty `catalogKinds` array is preserved as an explicit
 * "catalog nothing".
 */
function validateWikiAutoCommitConfig(settings: Record<string, unknown>, botName: string): void {
  const value = settings.wikiAutoCommit;
  if (value === undefined) return;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    log.warn(
      `Bot "{name}" config.json field "wikiAutoCommit" should be an object — ignoring it (using defaults)`,
      { name: botName },
    );
    delete settings.wikiAutoCommit;
    return;
  }
  const block = value as Record<string, unknown>;
  validateScalarField(block, "push", "boolean", botName);
  validateStringArrayField(block, "catalogKinds", botName);
  // Shape is now a string array (or absent). Drop unknown element values, keeping
  // the rest — an empty result stays as-is (explicit "catalog nothing").
  if (Array.isArray(block.catalogKinds)) {
    const kinds = block.catalogKinds as string[];
    const unknown = kinds.filter((k) => !VALID_CATALOG_KINDS.has(k));
    if (unknown.length > 0) {
      log.warn(
        `Bot "{name}" config.json field "wikiAutoCommit.catalogKinds" has unknown value(s) {unknown} — dropping them (valid: concept, source, entity)`,
        { name: botName, unknown: unknown.join(", ") },
      );
      block.catalogKinds = kinds.filter((k) => VALID_CATALOG_KINDS.has(k));
    }
  }
}

/** Validate the `alertDigest` block: bad times are dropped, and with none left the key
 *  goes, so a typo sends alerts at once instead of holding them for no slot. */
function validateAlertDigestConfig(settings: Record<string, unknown>, botName: string): void {
  const value = settings.alertDigest;
  if (value === undefined) return;
  const raw = (value as { slots?: unknown } | null)?.slots;
  const listed: unknown[] = Array.isArray(raw) ? raw : [];
  const slots = listed.filter((s): s is string => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s));
  if (slots.length < listed.length) {
    log.warn('Bot "{name}" config.json field "alertDigest.slots" has invalid time(s) {bad}, dropping them (write "HH:MM")', {
      name: botName,
      bad: listed.filter((s) => !slots.includes(s as string)).map((s) => JSON.stringify(s)).join(", "),
    });
  }
  if (slots.length === 0) {
    log.warn('Bot "{name}" config.json field "alertDigest" has no valid slot: digests are off and alerts go out at once', { name: botName });
    delete settings.alertDigest;
    return;
  }
  const isOn = (key: "oncePerStory" | "bestSave"): boolean => {
    const on = (value as Record<string, unknown>)[key];
    if (on !== undefined && typeof on !== "boolean") {
      log.warn('Bot "{name}" config.json field "alertDigest.{key}" must be true or false, not {bad}: it is off', { name: botName, key, bad: JSON.stringify(on) });
    }
    return on === true;
  };
  settings.alertDigest = {
    slots: [...new Set(slots)].sort(),
    ...(isOn("oncePerStory") && { oncePerStory: true }),
    ...(isOn("bestSave") && { bestSave: true }),
  };
}

/** Validate the `answerSources` block. Refused whole on any fault: half a setting
 *  would check with the wrong model, or call the wiki «another source». */
function validateAnswerSourcesConfig(settings: Record<string, unknown>, botName: string): void {
  const value = settings.answerSources;
  if (value === undefined) return;
  const refuse = (why: string) => {
    log.warn('Bot "{name}" config.json field "answerSources" is refused and no answer is checked: {why}', { name: botName, why });
    delete settings.answerSources;
  };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return refuse('it must be an object, like { "tools": ["search_wiki"] }');
  }
  const { tools, model, ...rest } = value as Record<string, unknown>;
  const filled = (s: unknown): s is string => typeof s === "string" && s.trim() !== "";
  if (!Array.isArray(tools) || tools.length === 0 || !tools.every(filled)) {
    return refuse('"answerSources.tools" must name at least one tool that reads the wiki');
  }
  // Two names written as one. MCP only recommends its signs, so any other can be in a real name.
  const several = tools.filter((t) => /[,\s]/.test(t.trim()));
  if (several.length > 0) {
    return refuse(`"answerSources.tools" has a comma or a space inside ${several.map((t) => JSON.stringify(t)).join(", ")}: give each tool a name of its own in the list, like ["search_wiki", "read_page"]`);
  }
  if (model !== undefined && !filled(model)) return refuse('"answerSources.model" must be the name of a model');
  const unknown = Object.keys(rest);
  if (unknown.length > 0) return refuse(`"answerSources" has unknown field(s) ${unknown.join(", ")}`);
  if (settings.connector !== "openai-compat") {
    return refuse('the bot\'s "connector" must be "openai-compat": only its calls are known to hold nothing but the check\'s own prompts');
  }
  settings.answerSources = { tools: [...new Set(tools.map((t) => t.trim()))], ...(filled(model) ? { model: model.trim() } : {}) };
}

/** Validate the `startPage` block: a wrong field drops the whole block, so the wiki looks as without one. */
function validateStartPageConfig(settings: Record<string, unknown>, botName: string): void {
  if (settings.startPage === undefined) return;
  const { startPage, problems, unknown } = parseStartPage(settings.startPage, shownLine);
  if (unknown.length > 0) log.warn('Bot "{name}" config.json "startPage" has unknown keys: {keys} (possible typo?)', { name: botName, keys: unknown.join(", ") });
  if (problems.length > 0) log.warn('Bot "{name}" config.json: {problems}. The block is not used', { name: botName, problems: problems.join("; ") });
  settings.startPage = startPage;
}

/**
 * The directory bot discovery walks — the checkout's `bots/` unless
 * `MUNINN_BOTS_DIR` names another one.
 *
 * The override exists for TESTS that need a bot the process under test can
 * discover. Without it the only way to give a spawned muninn a bot was to write
 * one into the repo's own `bots/`, which is process-external state: a hard-killed
 * run leaves it behind, and the next `bun run dev` discovers it — `bots[0]` is
 * whatever `readdirSync` hands back first (it is NOT alphabetical), so
 * `resolveSummarizerBot`/`resolveResearchBot` can land on a throwaway pointing at
 * a dead port. Under parallel e2e workers, other specs' servers see it too.
 *
 * Read on every call rather than memoised at module load: a spawned server reads
 * it once at boot, and a test that sets it per case must not be answered from a
 * snapshot the first case took. It is in `AMBIENT_INSTANCE_ENV`, so no suite
 * inherits a developer's value.
 *
 * ⚠️ A RELATIVE value, or an absolute one that is NOT A DIRECTORY (absent, a
 * file, a dangling symlink), is refused (warned about, once per value) and
 * falls back to the checkout's own `bots/` — the `MUNINN_AGENT_CWD` precedent.
 * Honouring any of them is worse than a warning: a relative value resolves
 * against whatever cwd the process happens to have (a launchd service and a
 * shell have different ones), an absent directory makes `discoverBotsInternal`
 * warn once and return `[]` (every bot offline, no Telegram poller, nothing for
 * `resolveSummarizerBot` to resolve), and a FILE made `readdirSync` throw
 * ENOTDIR out of discovery — a boot crash (measured with `/etc/hosts`). A typo
 * in `.env` must not do any of that. A directory the process may not READ
 * passes this guard (`stat` needs only search permission on the parent) and is
 * caught one level down, around the `readdirSync` in discovery
 * (`readBotsDirEntries`), with the same fallback.
 */
/** The checkout's own `bots/` — what every refusal above and below falls back to. */
const BOTS_DIR_FALLBACK = resolve(import.meta.dir, "../../bots");

export function resolveBotsDir(): string {
  const fallback = BOTS_DIR_FALLBACK;
  const override = (process.env.MUNINN_BOTS_DIR ?? "").trim();
  if (!override) return fallback;
  if (!isAbsolute(override)) {
    warnBotsDirOnce(
      `relative:${override}`,
      "MUNINN_BOTS_DIR={value} is relative — ignoring it and using {fallback}",
      { value: override, fallback },
    );
    return fallback;
  }
  const abs = resolve(override);
  // Directory-ness, not existence: `existsSync` let a FILE through and
  // `readdirSync` then threw ENOTDIR out of discovery — a boot crash from a
  // typo, the exact failure this guard exists to prevent (measured with
  // `MUNINN_BOTS_DIR=/etc/hosts`).
  let isDir = false;
  try {
    isDir = statSync(abs).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    warnBotsDirOnce(
      `missing:${abs}`,
      "MUNINN_BOTS_DIR={value} does not exist or is not a directory — ignoring it and using {fallback}",
      { value: abs, fallback },
    );
    return fallback;
  }
  return abs;
}

/**
 * `resolveBotsDir` is called per discovery, and a bad value is a PERMANENT
 * condition (a `.env` line), so an unthrottled warn repeats at discovery rate.
 * Same shape as `agent-cwd.ts`'s: warn once per distinct value, with a cap so a
 * caller that varies the value cannot grow the set without bound, and a CLEAR
 * rather than a stop so a full set does not go silent on a new value.
 */
const warnedBotsDirs = new Set<string>();
const WARNED_BOTS_DIRS_MAX = 64;

function warnBotsDirOnce(key: string, message: string, props: Record<string, unknown>): void {
  if (warnedBotsDirs.has(key)) return;
  if (warnedBotsDirs.size >= WARNED_BOTS_DIRS_MAX) warnedBotsDirs.clear();
  warnedBotsDirs.add(key);
  log.warn(message, props);
}

/**
 * The error codes on which an unreadable bots root is REFUSED and the checkout's
 * own `bots/` used instead — the same class `resolveBotsDir` refuses by
 * inspection: a permission or a type problem, which is a `.env` line and a
 * permanent condition. Anything else (EMFILE, EIO, ENOMEM) is a transient fault
 * on a root that is fine, and is rethrown as it always was: `discoverAllBots()`
 * runs mid-session too, and a one-call swap to a DIFFERENT roster — a different
 * `bots[0]`, so a different `resolveSummarizerBot` — behind a warn that is
 * throttled per path would be a silent change of bot rather than a visible
 * failure of one call.
 */
const BOTS_DIR_REFUSAL_CODES = new Set(["EACCES", "EPERM", "ENOTDIR", "ENOENT", "ELOOP"]);

/**
 * The bots root this process reads, and its entries — ONE reader for both
 * consumers of the root (bot discovery below and `serenaManager.init()`).
 *
 * `resolveBotsDir` checks directory-ness with `stat`, which needs only search
 * permission on the PARENT, so a directory the process may not READ passes it
 * and the `readdirSync` here threw EACCES out of discovery — a boot crash from
 * a `.env` line (measured with a `chmod 000` root). An override that cannot be
 * read falls back to the checkout's own `bots/`, warned once per value; the
 * fallback itself failing is a roster of zero, warned the same way — the exact
 * shape an absent `bots/` already has. `root` is the directory the entries
 * actually came from: joining the fallback's entry names onto the unreadable
 * override found no CLAUDE.md under any of them and discovered nothing
 * (measured, the first cut of this guard).
 */
export function readBotsRoot(): { root: string; entries: Dirent[] } {
  return readBotsDirEntries(resolveBotsDir());
}

function readBotsDirEntries(botsDir: string): { root: string; entries: Dirent[] } {
  try {
    return { root: botsDir, entries: readdirSync(botsDir, { withFileTypes: true }) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "unknown";
    if (!BOTS_DIR_REFUSAL_CODES.has(code)) throw err;
    if (botsDir !== BOTS_DIR_FALLBACK) {
      warnBotsDirOnce(
        `unreadable:${botsDir}`,
        "MUNINN_BOTS_DIR={value} cannot be read ({code}) — ignoring it and using {fallback}",
        { value: botsDir, code, fallback: BOTS_DIR_FALLBACK },
      );
      return readBotsDirEntries(BOTS_DIR_FALLBACK);
    }
    warnBotsDirOnce(
      `unreadable:${botsDir}`,
      "bots/ directory at {path} cannot be read ({code}) — no bots discovered",
      { path: botsDir, code },
    );
    return { root: botsDir, entries: [] };
  }
}

function discoverBotsInternal(opts: { requireTokens: boolean }): BotConfig[] {
  const resolved = resolveBotsDir();
  if (!existsSync(resolved)) {
    log.warn("bots/ directory not found at {path}", { path: resolved });
    return [];
  }

  // The root the entries actually came from, which on the fallback path is
  // NOT `resolved` — see `readBotsRoot`.
  const { root: botsDir, entries } = readBotsDirEntries(resolved);
  const bots: BotConfig[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const name = entry.name;
    const dir = join(botsDir, name);
    const claudeMdPath = join(dir, "CLAUDE.md");

    if (!existsSync(claudeMdPath)) continue;

    const envName = name.toUpperCase();
    const telegramToken = process.env[`TELEGRAM_BOT_TOKEN_${envName}`];
    const slackBotToken = process.env[`SLACK_BOT_TOKEN_${envName}`];
    const slackAppToken = process.env[`SLACK_APP_TOKEN_${envName}`];

    // Bot needs at least one platform token
    const hasTelegram = !!telegramToken;
    const hasSlack = !!slackBotToken && !!slackAppToken;

    if (opts.requireTokens && !hasTelegram && !hasSlack) {
      log.info("Skipping bot \"{name}\" — no platform tokens found (need TELEGRAM_BOT_TOKEN_{env} or SLACK_BOT_TOKEN_{env} + SLACK_APP_TOKEN_{env})", { botName: name, name, env: envName });
      continue;
    }

    const telegramAllowedIdsEnv = process.env[`TELEGRAM_ALLOWED_USER_IDS_${envName}`] ?? "";
    const telegramAllowedUserIds = telegramAllowedIdsEnv
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0);

    if (hasTelegram && telegramAllowedUserIds.length === 0) {
      log.warn("Bot \"{name}\" has a Telegram token but no TELEGRAM_ALLOWED_USER_IDS_{env} — all messages will be rejected", { name, env: envName });
    }

    const slackAllowedIdsEnv = process.env[`SLACK_ALLOWED_USER_IDS_${envName}`] ?? "";
    const slackAllowedUserIds = slackAllowedIdsEnv
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0);

    const persona = readFileSync(claudeMdPath, "utf-8");

    // Read optional per-bot config.json
    const configJsonPath = join(dir, "config.json");
    let botSettings: Record<string, unknown> = {};
    const hasConfigJson = existsSync(configJsonPath);
    if (hasConfigJson) {
      try {
        botSettings = JSON.parse(readFileSync(configJsonPath, "utf-8"));
        // Warn about unknown keys to catch typos
        const knownKeys = new Set(["connector", "haikuBackend", "model", "thinkingMaxTokens", "effort", "timeoutMs", "restrictedTools", "channelListening", "serena", "baseUrl", "showWaterfall", "componentAnswers", "contextWindow", "hivemind", "mcpStatus", "wikiDir", "wikiCollections", "wikiSynthesisBot", "gardener", "wikiAutoCommit", "alertDigest", "answerSources", "startPage", "summaryCompare"]);
        const unknownKeys = Object.keys(botSettings).filter((k) => !knownKeys.has(k));
        if (unknownKeys.length > 0) {
          const hint = unknownKeys.includes("prompts")
            ? " (note: `prompts` moved to bots/<name>/prompts/<key>.md — see CLAUDE.md)"
            : "";
          log.warn("Bot \"{name}\" config.json has unknown keys: {keys} — possible typo?" + hint, { name, keys: unknownKeys.join(", ") });
        }
        validateEnumField(botSettings, "connector", CONNECTOR_VALUES, name);
        validateEnumField(botSettings, "haikuBackend", HAIKU_BACKEND_VALUES, name);
        validateEnumField(botSettings, "effort", EFFORT_VALUES, name);
        validateScalarField(botSettings, "model", "string", name);
        validateScalarField(botSettings, "baseUrl", "string", name);
        validateScalarField(botSettings, "wikiDir", "string", name);
        validateStringArrayField(botSettings, "wikiCollections", name);
        validateScalarField(botSettings, "wikiSynthesisBot", "string", name);
        validateScalarField(botSettings, "thinkingMaxTokens", "number", name);
        validateScalarField(botSettings, "timeoutMs", "number", name);
        validateScalarField(botSettings, "contextWindow", "number", name);
        validateScalarField(botSettings, "showWaterfall", "boolean", name);
        validateScalarField(botSettings, "componentAnswers", "boolean", name);
        validateScalarField(botSettings, "summaryCompare", "boolean", name);
        validateGardenerConfig(botSettings, name);
        validateWikiAutoCommitConfig(botSettings, name);
        validateAlertDigestConfig(botSettings, name);
        validateAnswerSourcesConfig(botSettings, name);
        validateStartPageConfig(botSettings, name);
      } catch (e) {
        log.warn("Failed to parse {path}: {error}", { path: configJsonPath, error: String(e) });
      }
    }

    const mcpJsonPath = join(dir, ".mcp.json");
    const hasMcp = existsSync(mcpJsonPath);
    const hasSettings = existsSync(join(dir, ".claude", "settings.json")) || existsSync(join(dir, ".claude", "settings.local.json"));

    let hasResearchKnowledge = false;
    let defaultKnowledgeCollections: string[] | undefined;
    if (hasMcp) {
      try {
        const mcp = JSON.parse(readFileSync(mcpJsonPath, "utf-8")) as {
          mcpServers?: Record<string, { env?: Record<string, string> } | undefined>;
        };
        hasResearchKnowledge = !!mcp.mcpServers?.["research"];
        for (const server of Object.values(mcp.mcpServers ?? {})) {
          const value = server?.env?.KNOWLEDGE_COLLECTIONS;
          if (value) {
            defaultKnowledgeCollections = value
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s.length > 0);
            break;
          }
        }
      } catch (err) {
        log.warn("Failed to parse .mcp.json for bot \"{name}\": {error}", {
          botName: name,
          name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const platforms: string[] = [];
    if (hasTelegram) platforms.push("telegram");
    if (hasSlack) platforms.push("slack");

    bots.push({
      name,
      dir,
      persona,
      telegramBotToken: telegramToken,
      telegramAllowedUserIds,
      slackBotToken,
      slackAppToken,
      slackAllowedUserIds,
      connector: botSettings.connector as ConnectorType | undefined,
      haikuBackend: botSettings.haikuBackend as HaikuBackend | undefined,
      model: botSettings.model as string | undefined,
      thinkingMaxTokens: botSettings.thinkingMaxTokens as number | undefined,
      effort: botSettings.effort as EffortLevel | undefined,
      timeoutMs: botSettings.timeoutMs as number | undefined,
      baseUrl: botSettings.baseUrl as string | undefined,
      wikiDir:
        typeof botSettings.wikiDir === "string"
          ? resolve(dir, botSettings.wikiDir)
          : undefined,
      wikiCollections: botSettings.wikiCollections as string[] | undefined,
      wikiSynthesisBot: botSettings.wikiSynthesisBot as string | undefined,
      restrictedTools: botSettings.restrictedTools as RestrictedTools | undefined,
      channelListening: botSettings.channelListening as ChannelListeningConfig | undefined,
      showWaterfall: botSettings.showWaterfall as boolean | undefined,
      componentAnswers: botSettings.componentAnswers as boolean | undefined,
      prompts: loadPromptsFromDir(dir, name),
      welcome: loadWelcome(dir, name),
      contextWindow: botSettings.contextWindow as number | undefined,
      hivemind: parseHivemindConfig(botSettings.hivemind) ?? undefined,
      mcpStatus: botSettings.mcpStatus as McpStatusConfig | undefined,
      hasResearchKnowledge,
      defaultKnowledgeCollections,
      gardener: botSettings.gardener as GardenerConfig | undefined,
      wikiAutoCommit: botSettings.wikiAutoCommit as WikiAutoCommitConfig | undefined,
      alertDigest: botSettings.alertDigest as AlertDigestConfig | undefined,
      answerSources: botSettings.answerSources as AnswerSourcesConfig | undefined,
      startPage: botSettings.startPage as StartPageConfig | undefined,
      summaryCompare: botSettings.summaryCompare as boolean | undefined,
    });

    const configParts: string[] = [];
    if (botSettings.connector) configParts.push(`connector: ${botSettings.connector}`);
    if (botSettings.haikuBackend) configParts.push(`haikuBackend: ${botSettings.haikuBackend}`);
    if (botSettings.model) configParts.push(`model: ${botSettings.model}`);
    if (botSettings.thinkingMaxTokens !== undefined) configParts.push(`thinking: ${botSettings.thinkingMaxTokens}`);
    if (botSettings.effort) configParts.push(`effort: ${botSettings.effort}`);
    if (botSettings.timeoutMs !== undefined) configParts.push(`timeout: ${botSettings.timeoutMs}ms`);
    if (botSettings.baseUrl) configParts.push(`baseUrl: ${botSettings.baseUrl}`);
    const channelListening = botSettings.channelListening as ChannelListeningConfig | undefined;

    const found = `telegram users: ${telegramAllowedUserIds.length}, slack users: ${slackAllowedUserIds.length}, ` +
      `MCP: ${hasMcp ? "yes" : "no"}, ` +
      `settings: ${hasSettings ? "yes" : "no"}, ` +
      `config.json: ${hasConfigJson ? `yes (${configParts.join(", ") || "empty"})` : "no"}, ` +
      `channelListening: ${channelListening?.enabled ? "yes" : "no"}, ` +
      `dir: ${dir}`;
    // Bots are read again on many requests: one line per bot, and another when what it says changes.
    if (changed(`bot:${dir}`, `${platforms.join("+")} ${found}`)) {
      log.info(`Discovered bot "{name}" (platforms: {platforms}, ${found})`, {
        botName: name, name, platforms: platforms.join("+"),
      });
    }
  }

  return bots;
}
