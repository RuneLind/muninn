Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun build <file.html|file.ts|file.css>` instead of `webpack` or `esbuild`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Use `bunx <package> <command>` instead of `npx <package> <command>`
- Bun automatically loads .env, so don't use dotenv.

## APIs

- `Bun.serve()` supports WebSockets, HTTPS, and routes. Don't use `express`.
- `bun:sqlite` for SQLite. Don't use `better-sqlite3`.
- `Bun.redis` for Redis. Don't use `ioredis`.
- Postgres goes through the `postgres` npm package (see Conventions), not `Bun.sql` or `pg`.
- `WebSocket` is built-in. Don't use `ws`.
- Prefer `Bun.file` over `node:fs`'s readFile/writeFile
- Bun.$`ls` instead of execa.

## Debugging
When debugging issues, exhaust the most likely root cause hypothesis thoroughly before moving to the next. Avoid shotgun debugging — form a clear hypothesis, test it, and only move on when it's definitively ruled out. Especially for Slack bot issues, check app configuration and permissions before assuming code bugs.

## Frontend

Muninn's web UI (chat + dashboard) is **server-rendered** via `Bun.serve()` + Hono — not React/vite. Client-side code ships as `*-browser.ts` entrypoints bundled with `Bun.build()` into IIFEs (`src/dashboard/views/components/bundle-browser-iife.ts`); never webpack/vite.

For more information, read the Bun API docs in `node_modules/bun-types/docs/**.mdx`.

---

## Muninn Project

Personal AI assistant — multi-bot Telegram platform with pluggable AI connectors (Claude CLI, Copilot SDK, OpenAI-compat, or Claude SDK), a live Hono dashboard, semantic memory, goal tracking, scheduled tasks, proactive watchers, and voice support.

### Running

```bash
bun run db:up               # Start Postgres (requires Docker)
bun run db:migrate:baseline # Mark existing migrations as applied (first time only)
bun run db:migrate          # Apply pending migrations
bun run dev                 # Dev with --watch
bun run start               # Production
bun run dev:chat            # Chat-only (no scheduler, port 3011)
bun run preview:role fag --wiki <name>=<root>  # A wiki as one answer group sees it on the pod (port 3013)
```

### Multi-Bot Architecture

One muninn process runs every bot: each gets its own Grammy Telegram bot and AI connector, and they share the DB, dashboard and scheduler.

Each bot lives in `bots/<name>/` with its own:
- `CLAUDE.md` — persona (auto-loaded by Claude CLI as project instructions)
- `config.json` — per-bot overrides (connector, model, thinking tokens, timeout, baseUrl)
- `.mcp.json` — MCP tools (Gmail, Calendar, etc.)
- `.claude/settings.json` — tool permissions

Each bot selects its AI connector via `config.json` (`"connector"`: `"claude-cli"`, `"copilot-sdk"`, `"openai-compat"`, or `"claude-sdk"`). Claude CLI is spawned with `cwd: bots/<name>/` so it auto-discovers all config and stores conversation history separately. See "Switching Haiku backend and chat connector" below for what each connector does and when to pick it; the Conventions section covers their internal mechanics.

A bot is active if its folder has a `CLAUDE.md` and at least one platform token: `TELEGRAM_BOT_TOKEN_<NAME>`, or `SLACK_BOT_TOKEN_<NAME>` plus `SLACK_APP_TOKEN_<NAME>`.

### Key Modules

| Module | Path | Purpose |
|---|---|---|
| Core | `src/core/` | Central message pipeline — `message-processor.ts` (shared by Telegram/Slack/web), metadata extraction, progress callbacks |
| AI | `src/ai/` | Connector abstraction (`connector.ts`), Claude CLI + Copilot SDK + OpenAI-compat + Claude SDK connectors, prompt builder, embeddings |
| Profile | `src/profile/` | Interest profile — weekly Haiku distillation of goals+memories (`generator.ts`), augment-only injection into watcher gate prompts (`inject.ts`). Keyed **per watcher owner** (`watcher.userId`), not `bot_default_user`; the user-less gardener drain falls back to `loadInterestProfileForBot`. Loader swallows all errors to `null` (⇒ unchanged prompt), so keying bugs degrade silently — verify via prompt snapshots |
| Scheduler | `src/scheduler/` | Unified scheduler (scheduled tasks + goal reminders + watchers), task detector, shared Haiku executor |
| Watchers | `src/watchers/` | Proactive outreach — email watcher (Haiku + Gmail MCP), quiet hours, runner; plus the weekly `youtube-discovery` shelf filler (`youtube-discovery.ts`), the `wiki-committer` daily sweeper and the `consolidation-gardener` weekly watcher (see Gardener row). Rules and traps: `src/watchers/CLAUDE.md`; detail: `src/watchers/reference/notes.md` |
| Gardener | `src/gardener/` | Wiki gardener — three drafting pipelines (weekly `wiki-gardener` clusters summaries into wiki-page proposals; weekly `consolidation-gardener` drafts synthesis pages across a wiki's own pages; per-capture `source-drafter`) feeding the human review gate at `/wiki/gardener`, plus the model-free `lint` kind (`lint-proposals.ts` — the wiki linter's check-8 series findings, one row per touched page under a shared `group_key`, applied as ONE card with one Accept). Anything writing to a wiki must join the shared per-wiki write queue (`src/wiki/queue.ts`) with the section spanning read→CAS→write→log.md and the commit tail OUTSIDE it. Full pipeline detail + the drafter tool-fence trap: `src/gardener/CLAUDE.md`; scheduling: `src/watchers/reference/notes.md` |
| Web format | `src/web/web-format.ts` | Markdown → HTML for web chat (server and browser run the same function; the browser bundle is `src/chat/views/components/web-format-client.ts`). Rules and traps: `src/web/CLAUDE.md`; detail: `src/web/reference/notes.md`. |
| Jira composer | `src/jira/` | A chat thread → a pasteable Jira task. Rules, traps and detail: `src/dashboard/reference/notes.md` (search recipe: `src/dashboard/CLAUDE.md`). |
| Repo sync | `src/sync/` | The two-machine repo-sync loop behind `SYNC_REPOS` + `POST /api/sync/run` + the `/models` **Repo sync** card. `config.ts` (pure parse: modes, same-repo dedup, the plain-over-a-wiki warning), `decide.ts` (pure: quiet period, deletion-hold, rename pairs, card state/tone/reason) and `run.ts` (the per-repo state machine + the in-memory ledger). It joins BOTH existing wiki queues in a pinned order and holds neither across network I/O — **read `src/sync/CLAUDE.md` before touching the locking, the deferral states or the staging rules**. |
| YouTube | `src/youtube/` | Transcript fetch + summarization (backs `youtube-routes.ts` + Chrome extension). Every capture runs ONE yt-dlp metadata probe (`probe.ts`, description included): frames-on inside the frames queue, frames-off OUTSIDE it with a 10 s bound, so the description's source links land in a `## Links` section. Full detail, rules and traps: `src/youtube/CLAUDE.md`. |
| Video media | `src/video/` | Shared yt-dlp, whisper and ffmpeg engine, plus the one short-video job behind TikTok and X-video. A caller URL reaches yt-dlp only through the route gate (`src/dashboard/routes/url-gate.ts`). Full detail, rules and traps: `src/video/CLAUDE.md`. |
| TikTok | `src/tiktok/` | TikTok summarization including visual content. Requires `yt-dlp` on PATH and a `SUMMARIZER_BOT` connector with `supportsExtraDirs`. Full detail, rules and traps: `src/tiktok/CLAUDE.md`. |

`src/share/`, `src/plans/`, `src/auth/`, `src/summaries/`, `src/x-article/` and `src/vimeo/` each have a `CLAUDE.md` with their rules and traps; read it before adding a file there.

#### Per-bot config.json

Every field is optional and falls back to the global `.env` value. The field table (`connector`, `haikuBackend`, `model`, `effort`, `timeoutMs`, `baseUrl`, the wiki fields, the `prompts/` files, `wikiAutoCommit`) and discovery's validation rules are in `src/bots/CLAUDE.md`. On adaptive-thinking models (Opus/Sonnet 4.6 and later, every 5.5 and 5.6 model) set `effort`; `thinkingMaxTokens` is ignored there.

### Database

PostgreSQL + pgvector via Docker (single container).

- URL: `postgresql://muninn:muninn@127.0.0.1:5435/muninn` (default password; `POSTGRES_PASSWORD` in `.env` overrides it at first init). Published on loopback only.
- Schema: `db/init.sql` (full consolidated schema, applied by Docker on first start). Provisioning anywhere Docker does not apply it — a nais pod — is `bun db/provision.ts --yes`; the five schema states it distinguishes and why the predicate is the whole table set are in `src/db/CLAUDE.md`.
- Migrations: `db/migrations/` (numbered `.sql` and `.ts` files, tracked in `schema_migrations` table)
- Key tables: `src/db/CLAUDE.md`, Key Tables. The complete set is `db/init.sql`.

### Configuration (.env)

The full variable table — default, parse rule and trap for each — is the `muninn-env` skill (`.claude/skills/muninn-env/SKILL.md`). Load it before adding, renaming or reading an env var. These rules hold everywhere:

- `DATABASE_URL` is required. Construct every Postgres client through `openPostgres` (`db/postgres-connection.ts`); a test pins it. A nais `DB_URL` carries `ssl*` query parameters that postgres.js would otherwise send in the startup packet.
- `DASHBOARD_HOST` defaults to `127.0.0.1` because the dashboard has no auth and exposes MCP tools, logs, traces and full CRUD.
- `MUNINN_PROFILE` and `MUNINN_AUTH` parse fail-closed: an unknown value throws at boot instead of serving the full surface.
- Vertex region `global` is refused at boot in every name (`VERTEX_REGION`, `CLOUD_ML_REGION`, any `VERTEX_REGION_CLAUDE_*`), whether or not Vertex is on.
- A new instance-profile variable joins `AMBIENT_INSTANCE_ENV` (`src/test/ambient-env.ts`), so no suite inherits a developer's `.env`.

### Switching Haiku backend and chat connector

Which backend a bot's chat turn and its Haiku-tier calls (the `research_knowledge` decomposer, the memory/goal/schedule extractors) run on is set per bot in `bots/<name>/config.json` via `connector` and `haikuBackend`, or process-wide via `HAIKU_BACKEND`. The goal→setting→auth tables for every combination (Copilot, Anthropic SDK, Vertex AI, local OpenAI-compatible, Claude CLI), the Vertex per-request token rules and the diagnostics that prove which backend actually ran are in `src/ai/CLAUDE.md`; the `muninn-ai-connectors` skill has the cross-cutting walkthrough. The **/models** dashboard page shows the active connector per bot — use it to confirm any flip or rollback landed.

### Adding a New Bot / Config Sync / Serena

Adding a bot: `bots/CLAUDE.md`. Syncing gitignored bot folders to their source-of-truth repos (`bots.config.json`, `bun run config:sync`): the `muninn-config-sync` skill. Serena MCP code-analysis instances (`src/serena/`, the `/serena` dashboard page): the `muninn-serena` skill.

## Testing

Always run `bun run test` after adding or changing a feature to verify nothing is broken. `test` is a chain of `bun test` processes (links), run one after another up to the first that fails. `scripts/test-chain.ts` works the links out when they run, from the test files, the `mock.module` scan, the own-process scan (`ownProcessFiles`), the pinned links and the groups in `scripts/unit-shards.json`; CI runs the same links on three shards. A new test file needs no edit anywhere: it joins the group that names its directory, else it runs as a link of its own. Renaming, moving or deleting one needs none either, unless it stands in one of three lists: a path with no test file in `EXCLUDED` (`scripts/test-chain.ts`) stops every command, in `PINNED` (the same file) it is a warning and stops only `rebalance`, and in `scripts/unit-slow-allowlist.txt` it fails a test. For each: renamed or moved, give the entry its new path; deleted, take it out. A name left behind in `scripts/unit-shards.json` is a warning: delete it by hand, or let `rebalance` do it. A file that must run alone for a reason neither scan sees goes into `PINNED`, because `rebalance` moves the other files that no group names and that open no database into shared processes. A test file that git ignores is in no link. `test:db` runs the links that open the test database, `test:handlers` the others that need a process of their own, and `test:unit` the rest (a few of its files open the database too); each link is in exactly one of the three. Never write a file list into package.json: a test fails when one of the four scripts is not its constant.

`bun run test:par` (`scripts/test-par.ts`) runs every link of the `test` chain in parallel, each slot on its own `muninn_par_<slot>_test` database; its flags, logs, stale-database listing and signal handling are in the `muninn-ci` skill. A run collides with any other run on the same server: a second `test:par` on the slot databases, and a plain `bun run test` too, on the fixed-name scratch databases `db/provision.test.ts` (`muninn_provision_test`) and `src/db/` (`muninn_dburl_test`, `muninn_unprovisioned_test`) create.

`bun run test:count` reports how many tests the repo has, grouped unit / integration / e2e, and where the `test*` chains have drifted apart. Its grouping rules and flags (`--run`, `--files`, `--json`): the `muninn-ci` skill.

DB tests require the local Postgres container (`bun run db:up`) and a test database (`bun run db:setup:test`). `MUNINN_TEST_DATABASE_URL` points every suite (and `db:setup:test`) at another database, so two runs can work in parallel; it must name a database ending in `_test` or the suite refuses to start (`src/test/test-db-url.ts`). An isolated e2e run sets BOTH `MUNINN_TEST_DATABASE_URL` and `DATABASE_URL` to that same `_test` database: `bun run db:seed:e2e` and the shared Playwright server on 3011 read `DATABASE_URL`, so the seeded rows land where that server looks. **`db/provision.test.ts` needs more than that** — it connects to the `muninn` database as an admin and runs `CREATE DATABASE`/`DROP DATABASE`/`CREATE ROLE` against its own scratch database and a purpose-made non-superuser role (the privilege wall a managed instance puts in front of `CREATE EXTENSION` is not provable as superuser). `db:up` and CI both satisfy that; a hand-built container without a `muninn` database, or a role without `CREATEDB`/`CREATEROLE`, fails there rather than at the documented setup step. Test files are co-located with source files (`*.test.ts`). Shared test infrastructure lives in `src/test/`.

**`mock.module` needs its own process, not just its own file.** It invalidates the target module for the whole `bun test` process, so another test file in the same link can fail on export resolution, and whether it does depends on file order: a local pass proves nothing. Spreading the real module into the mock does not prevent it. The chain gives such a test a link of its own by reading its source; say so in its header. A test that installs DOM globals (`src/dashboard/views/wiki-boot/`, happy-dom's `GlobalWindow`) gets the same. `src/test/mock-isolation.test.ts` checks this and its header has the incidents.

**Import direction.** Non-test files under `src/` and `db/` import only from their own layer or a lower one: platform < render < wiki-core < features < routes/views. A new directory gets an entry in `LAYER_MAP` (`src/test/layers.ts`). `scripts/layer-allowlist.txt` only shrinks; a growth, or a swap of one upward import for another, is stated in the PR body. Commands: the header of `scripts/layer-ratchet.ts`.

**Process groups.** A child process that may be killed gets its own process group, or its grandchildren survive the kill and hold its pipes open: `runProc(…, { processGroup: true })` for a child that runs to completion, `detached: true` plus your own kill of `-proc.pid` for a long-lived one. `src/test/spawn-group.test.ts` enforces it; a site that is correct as it stands goes into `scripts/spawn-group-allowlist.txt` (`<path> <count>`) with the reason in the PR.

**Raw wiki writes.** A new raw filesystem write in wiki-side code fails `src/test/wiki-write-guard.test.ts` until that file's count in `scripts/wiki-write-allowlist.txt` is raised, with the reason in the PR: the per-wiki write queue it runs in, or the non-wiki target it writes. What counts as a write: the header of `src/test/wiki-write-scan.ts`. A listed site is reviewed, not proven to be queued.

### Browser checks

Anything verified in a browser goes through Playwright: an `e2e/` spec by default, `playwright-cli` for exploration. The rules for spawned servers (`e2eEnv()`), ports (`e2e/ports.ts`), throwaway bots (`MUNINN_BOTS_DIR`) and seeding (`db:seed:e2e`) are in `e2e/CLAUDE.md`.

Two traps regardless of how the page is driven:
- **Only a `--watch` server rebuilds the `/wiki` client bundle after an edit.** Under `--watch` only, `wiki-client.ts` loads the reader shell on the server, so `bun run dev` restarts on an edit to any file the shell imports. It does not restart on the bundle entry `wiki-shell-client.ts` or on the separately bundled `wiki-mermaid-browser.ts` and `share-dialog-browser.ts`; for every other client bundle (gardener, board, chat) it restarts only on a file the server imports too. A server without `--watch` (`bun run start`, the pod, the e2e spec server) never loads the reader and serves its first good build until it restarts. A failed build is not kept: the next request builds again. That load is caught, so a reader file that throws at import is logged and never stops the server.
- Driving `bun run dev` (port **3010**) by hand runs against the developer's real `.env` — live bots, live wikis. Read-only checks only; anything that writes belongs on the 3011 spec server.

### CI

`.github/workflows/ci.yml` runs typecheck, audit, three unit shards and six e2e shards each with a fan-in, and docker-build on every push to `main` and every PR. Load the `muninn-ci` skill before diagnosing a red job or editing the workflow, the shard plan or `e2e/ci-expected-skips.txt`. Two rules hold always: a runner has no `.env`, and e2e runs with `workers: 1` and `retries: 0` — never add retries, which turn a contention bug into a silent pass. A red `audit` is a dependency finding to fix or to suppress by GHSA id, never a flake to re-run.

## Conventions

- DB access: `postgres` npm package (not Supabase client, not Bun.sql)
- Memory/goal/schedule extraction: fire-and-forget async Claude Haiku calls
- Memory scope: `personal` (per-user) or `shared` (visible to all users of a bot) — Haiku auto-classifies during extraction. **On an authenticating instance (`MUNINN_AUTH` ≠ `off`) the READ side narrows to the reader's own rows at both search call sites** (`sharedMemoryReadsAllowed`, `src/auth/policy.ts`): `shared` rows go verbatim into the prompt's `<context>` block under `Shared team knowledge:` with the scope assigned by a fire-and-forget classifier, which is a feature on one instance and one colleague's content entering another's model context on a shared one
- AI output: standard markdown — per-platform formatters convert at send time (`telegram-format.ts`, `answer-html.ts` for the web chat, `slack-format.ts`)
- Conversation threads: per-user+bot named threads for chat isolation; memories/goals/tasks shared across threads. Commands: `/topic`, `/topics`, `/deltopic`. Pre-migration messages (NULL thread_id) visible only in `main` thread.
- Prompt assembly: the system prompt holds what stays stable across turns (persona from CLAUDE.md, identity, tool restrictions, standing rules) so it caches; the user turn holds the thread-scoped conversation history, then a `<context>` block with this turn's memories (personal + shared), goals, scheduled tasks, alerts and Slack channel messages, then the message. Proactive rows (`messages.source` prefixes `watcher:`/`task:`/`goal:`, the complete set — see exported `PROACTIVE_SOURCE_PREFIXES` in `src/db/messages.ts`) are excluded from history via `getRecentMessages`'s opt-in `excludeProactive` flag and reach the prompt only through the bounded alerts block ("Recent proactive messages sent to user", ~300 chars/alert, 2,000 for a `watcher:digest` row). The dashboard messages endpoint deliberately passes no flag. Real conversation rows have `source = NULL`, except a wiki page's Discuss thread (`threads.kind = 'wiki'`), whose rows carry `source 'wiki'` (`WIKI_THREAD_SOURCE`): not proactive, so its own thread's history keeps them, and `getRecentMessages`'s branches not scoped by thread leave them out. Those threads run on the Discuss engine (`src/wiki/discuss-engine.ts`) only; `processMessage` throws on one (D7).
- AI connectors: `resolveConnector(botConfig)` returns the appropriate executor (`claude-cli`, `copilot-sdk`, `openai-compat`, or `claude-sdk`). All callers use this instead of importing executors directly. Connectors conform to the `AiConnector` type signature. Per-connector mechanics: `src/ai/CLAUDE.md`.
- MCP tool tracking: tool calls extracted from stream events (stream-json for CLI, session events for SDK), per-tool timing, displayed as child spans in traces waterfall
- Scheduled tasks: cron-style (hour/minute/days) or interval-style (every N ms), timezone-aware
- Background loops: a new or reworked interval loop uses `createLoop` (`src/utils/loop.ts`): single-flight, a final `stop()` that aborts the run and waits for it, last-run state, unref'd timers. A restart is a new handle passed the old one as `after`. The two retention loops use it; the other seven are still hand-rolled
- Watchers: interval-based background monitors (email, calendar, etc.) with dedup via `lastNotifiedIds`
- Watcher email checking: Haiku spawned in muninn's agent home on the `gmail-read` tool surface — the bot's Gmail server only, the three Gmail reads allowed, `dontAsk`, the known write tools disallowed; every other `spawnHaiku` is tool-less — see the `MUNINN_AGENT_CWD` row
- Quiet hours: per-user, timezone-aware, overnight ranges supported (e.g. 22-08)
- All timestamps stored as `TIMESTAMPTZ` in DB, exposed as epoch ms in TypeScript
- Where documentation goes, checked by `src/test/claude-md-budget.test.ts`. Claude Code loads a nested `CLAUDE.md` the first time a session reads a file under its folder, up to a per-file limit of 40k–200k chars by context window and model; what it loads is a cost on every later turn, and past the limit only the start is delivered, so rules there go unseen.
  - A folder with `reference/notes.md`: a note about one function goes into `notes.md`, under a heading listed in `## Index`; a folder-wide rule goes into `CLAUDE.md`. Text trimmed from this root file goes into `notes.md`, never into the module `CLAUDE.md`.
  - A folder in `pending` (`src/test/claude-md-budgets.json`): keep adding to its `CLAUDE.md` and raise its entry if the guard asks. Never create its `reference/notes.md` by hand: its later `git mv` then stops with `fatal: destination exists`.
  - Any other module: add to `CLAUDE.md` while it fits. Past its ceiling, move detail into a new `src/<module>/reference/notes.md`, add an `## Index` of its headings to `CLAUDE.md`, and delete the folder's entry in that json if it has one.

## Logging

Uses [LogTape](https://github.com/dahlia/logtape) for structured logging. **Never use `console.log/warn/error` in `src/` files** — use the logger instead.

`getLog("subsystem", "subpath")` from `../logging.ts` returns a logger on the category `["muninn", subsystem, subpath]`. Pass structured properties as the second argument — they become searchable fields in the JSONL sink, and `botName` is special: the console formatter prepends it as `[jarvis]`.

**Tests:** Unconfigured loggers are silent no-ops — tests never call `setupLogging()`, so all logs are discarded. No mocking needed.

## Database & Migrations
After creating database migrations, always remind the user to run them against the target database. When modifying data models, check if existing data needs to be backfilled or updated — don't assume only new records matter.

## Code Quality
When fixing TypeScript errors, fix **all** of them — never leave partial fixes.
