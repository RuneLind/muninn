/**
 * The env every muninn an e2e run spawns is built from.
 *
 * Two independent classes of ambient value have to be neutralised before a
 * spawned server is comparable across machines, and both had to be learned the
 * hard way:
 *
 *   1. PLATFORM TOKENS — `blankBotTokens()`, whose reasoning lives in its own
 *      module: an e2e server that inherits a live `TELEGRAM_BOT_TOKEN_*` opens a
 *      second long-poller and Telegram terminates the production bot.
 *
 *   2. INSTANCE-PROFILE FLAGS — `MUNINN_WIKI_READONLY`, `SYNC_REPOS`, the
 *      `MUNINN_AUTH` family and the two `CLAUDE_USAGE_*` endpoints. These say
 *      WHICH INSTANCE this is, so inheriting them makes the suite host-dependent: on the Mac mini,
 *      whose `.env` carries `MUNINN_WIKI_READONLY=1`, spawned servers came up
 *      read-only and a large part of the suite went red while the laptop stayed
 *      green. `bun test` has been hermetic against exactly this since
 *      `src/test/preload.ts`; nothing did the equivalent for Playwright, and
 *      `playwright.config.ts`'s `webServer.env` blanked only the tokens.
 *
 * Beside the blanks, `e2eEnv()` sets `RESEARCH_MCP_PORT=0`, so each spawned
 * muninn takes a free port for its research MCP server instead of 9190, which a
 * parallel spec or the developer's own muninn already holds.
 *
 * THE TRAP, for both classes: a spawned muninn re-reads the dotenv files itself
 * (Bun auto-load, cwd = repo root), so `delete env.MUNINN_WIKI_READONLY` in the
 * parent achieves NOTHING — the absent name is precisely what makes the child
 * fall back to the `.env` line. An empty-string env var DOES beat a dotenv line
 * in Bun (verified), so every blank here must be a real assignment.
 *
 * Use `e2eEnv()` at EVERY spawn site, including `playwright.config.ts`'s shared
 * server. A spec that spreads only `blankBotTokens()` is the shape of the bug.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AMBIENT_INSTANCE_ENV, AMBIENT_INSTANCE_ENV_PREFIXES } from "../src/test/ambient-env.ts";
import { blankBotTokens, envNamesMatchingPrefixes } from "./blank-bot-tokens.ts";

/**
 * Every instance-profile flag mapped to `""`. Unlike `blankBotTokens()` this
 * needs no scan of the dotenv files: the names are a fixed, known list, and
 * assigning `""` to one the host never set is inert — an unset flag and an empty
 * one resolve identically in every reader (`optionalEnvFlag`, the comma-split
 * parsers, and `resolveAuthConfig`'s `off` default). Blanking makes a flag inert,
 * not hermetic: a blank flag still falls back to its default, which can be host
 * state. `e2eEnv()` overrides two of those below.
 */
export function blankInstanceProfile(): Record<string, string> {
  const blanked: Record<string, string> = {};
  for (const name of AMBIENT_INSTANCE_ENV) blanked[name] = "";
  // The open-ended families DO need the scan `blankBotTokens` does, for both of
  // its reasons: no fixed list can enumerate a prefix, and `playwright.config.ts`
  // runs under node, where a name living only in `.env` is not in `process.env`.
  // Without this a single `VERTEX_REGION_CLAUDE_4_5_SONNET=global` line makes
  // every spawned muninn REFUSE TO BOOT — the config guard firing correctly, on
  // a host where the suite has nothing to do with Vertex.
  for (const name of envNamesMatchingPrefixes(AMBIENT_INSTANCE_ENV_PREFIXES)) blanked[name] = "";
  return blanked;
}

/**
 * PATH with a `claude` in front that only fails. When a chat turn finishes, the
 * memory, goal and schedule readings start that program, so on a machine that has
 * the real one every such turn cost three real model calls. A CI runner has none.
 * A spec that wants its own stand-in puts its folder in front of this.
 */
function pathWithoutClaude(): string {
  const dir = path.join(tmpdir(), "muninn-e2e-no-claude");
  const file = path.join(dir, "claude");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  }
  return [dir, process.env.PATH ?? ""].join(path.delimiter);
}

/**
 * The full blank set for a spawned e2e muninn. Spread it AFTER `...process.env`
 * and BEFORE the spec's own overrides, so a spec that deliberately wants one of
 * these flags (`plans-write.spec.ts` boots a read-only instance on purpose) can
 * still set it back.
 */
export function e2eEnv(): Record<string, string> {
  // `RESEARCH_MCP_PORT: "0"`: each spawned muninn takes a free port for its
  // research MCP server instead of 9190, which a parallel spec or the
  // developer's own muninn already holds (D43, the #670 follow-up).
  // `WORK_MAP_GH_CHECK: "off"`: blank means on, and no spec server may spawn
  // `gh` on the machine's login; the specs stub the checks GET.
  // `DECISION_TRIAGE_DIR`: blank means `~/.muninn/decision-triage`, the developer's
  // real log; a dir nothing writes reads as no log. A spec seeding one sets its own.
  // `WIKI_FIND_LOG_DIR`: blank means `~/.muninn/wiki-find`, where a spec's palette
  // queries would land among the developer's own.
  return {
    ...blankBotTokens(),
    ...blankInstanceProfile(),
    PATH: pathWithoutClaude(),
    RESEARCH_MCP_PORT: "0",
    WORK_MAP_GH_CHECK: "off",
    DECISION_TRIAGE_DIR: path.join(tmpdir(), "muninn-e2e-no-triage-log"),
    WIKI_FIND_LOG_DIR: path.join(tmpdir(), "muninn-e2e-find-log"),
  };
}

/**
 * For a spec server that needs `SCHEDULER_ENABLED=true` (the decision triage's pass
 * is on only then): the scheduler's other passes kept off the shared test database.
 * No stale-confirm wikis (no model call). Nothing turns the hourly retention cleanup
 * off but the scheduler switch, so its configurable windows are set past any row's
 * age: the seed trace `db:seed:e2e` writes once keeps its first date and must survive
 * it. The stale-verdict delete keeps a fixed 90 days that no env changes.
 */
export function schedulerOnEnv(): Record<string, string> {
  const keep = "36500";
  return {
    SCHEDULER_ENABLED: "true",
    WIKI_STALE_CONFIRM_WIKIS: "",
    TRACING_RETENTION_DAYS: keep,
    PROMPT_SNAPSHOTS_RETENTION_DAYS: keep,
    PROMPT_SNAPSHOTS_CAPTURE_RETENTION_DAYS: keep,
  };
}
