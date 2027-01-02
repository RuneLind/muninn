# Bots, connectors and platforms

One Muninn process runs every bot. Each bot lives in `bots/<name>/` with its own persona, AI connector, MCP tools and conversation history, and they share the database, the dashboard and the scheduler. This page covers how to configure a bot, which AI backends it can run on, and the platforms it talks on.

Back to the [main README](../README.md). For agents: [`bots/CLAUDE.md`](CLAUDE.md), [`src/bots/CLAUDE.md`](../src/bots/CLAUDE.md) (every `config.json` field and how discovery validates it) and [`src/ai/CLAUDE.md`](../src/ai/CLAUDE.md) (connector mechanics, Haiku backends, Vertex).

## Configuration

### Platform tokens (.env)

#### Per-Bot — Telegram

| Variable | Required | Description |
|---|---|---|
| `TELEGRAM_BOT_TOKEN_<NAME>` | Yes (for Telegram) | Token from @BotFather (e.g. `TELEGRAM_BOT_TOKEN_JARVIS`) |
| `TELEGRAM_ALLOWED_USER_IDS_<NAME>` | Yes (for Telegram) | Comma-separated Telegram user IDs |

#### Per-Bot — Slack

| Variable | Required | Description |
|---|---|---|
| `SLACK_BOT_TOKEN_<NAME>` | Yes (for Slack) | Slack bot token (e.g. `SLACK_BOT_TOKEN_JARVIS`) |
| `SLACK_APP_TOKEN_<NAME>` | Yes (for Slack) | Slack app-level token for Socket Mode |
| `SLACK_ALLOWED_USER_IDS_<NAME>` | No | Comma-separated Slack user IDs (empty = all allowed) |

A bot can have both Telegram and Slack tokens — it will connect to both platforms simultaneously.

### Per-Bot config.json

All fields are optional — falls back to global `.env` values:

```json
{
  "connector": "claude-cli",
  "model": "claude-sonnet-5-6",
  "effort": "medium",
  "timeoutMs": 180000,
  "baseUrl": "http://localhost:11434/v1",
  "contextWindow": 200000,
  "showWaterfall": true
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `connector` | string | `"claude-cli"` | AI backend: `"claude-cli"`, `"copilot-sdk"`, `"openai-compat"`, or `"claude-sdk"` |
| `model` | string | `CLAUDE_MODEL` env | Model name (e.g. `"claude-sonnet-5-6"`, `"qwen3:32b"`) |
| `thinkingMaxTokens` | number | CLI default | Thinking budget for models that take one (Haiku 4.5 and older); ignored on Opus/Sonnet 4.6 and later, where `effort` is the control. For openai-compat: used as `max_tokens` |
| `effort` | string | model default | `low` / `medium` / `high` / `xhigh` / `max` — thinking control for the Claude connectors |
| `timeoutMs` | number | `CLAUDE_TIMEOUT_MS` env | Response timeout in ms |
| `baseUrl` | string | — | Base URL for OpenAI-compatible API (required for `openai-compat`) |
| `contextWindow` | number | — | Context window size in tokens. Shown as usage bar in web chat |
| `showWaterfall` | boolean | `true` | Show the strip with a running answer's steps in web chat, under the messages |
| `prompts` | object | — | Custom prompts: `jiraAnalysis`, `investigateCode` |

## How bots run

### Multi-Bot Process

```mermaid
graph LR
    subgraph Clients
        TA[Telegram User A]
        TB[Slack User B]
        TC[Web Browser C]
    end

    subgraph "Single Muninn Process"
        B1["Bot 1 (Jarvis)<br/>→ Claude CLI"]
        B2["Bot 2 (Assistant)<br/>→ Copilot SDK"]
        B3["Bot 3 (Local)<br/>→ Ollama"]
        SHARED["Shared: DB, Dashboard,<br/>Scheduler, Watchers"]
    end

    TA --> B1
    TB --> B2
    TC --> B3
    B1 --- SHARED
    B2 --- SHARED
    B3 --- SHARED
```

A bot is active when its folder has a `CLAUDE.md` and at least one platform token (`TELEGRAM_BOT_TOKEN_<NAME>` or `SLACK_BOT_TOKEN_<NAME>`). Bots without any platform token still appear in the web chat UI.

### Bot Folder Structure

```
bots/
├── jarvis/                      ← example bot
│   ├── CLAUDE.md                ← persona + rules
│   ├── config.json              ← connector, model, timeout overrides
│   ├── .mcp.json                ← Gmail, Calendar MCPs
│   └── .claude/
│       └── settings.local.json  ← tool permissions
├── your-bot/                    ← add your own
│   └── ...
```

### Bot Isolation via `cwd`

Each bot folder is set as `cwd` when spawning Claude CLI. This means Claude CLI automatically:
- Reads `CLAUDE.md` as project instructions (persona)
- Discovers `.mcp.json` (MCP tool servers)
- Discovers `.claude/settings.local.json` (tool permissions)
- Stores conversation history in `.claude/` within the bot folder

This keeps bot sessions completely isolated from each other and from interactive dev sessions in the project root.

## AI Connectors

Each bot selects its AI backend via `connector` in `bots/<name>/config.json`. Four connectors are available:

| Connector | Value | Description |
|---|---|---|
| Claude CLI | `"claude-cli"` | Spawns `claude -p` as subprocess (default) |
| Copilot SDK | `"copilot-sdk"` | GitHub Copilot SDK with shared JSON-RPC client |
| OpenAI-compat | `"openai-compat"` | Any OpenAI-compatible API (Ollama, LM Studio, vLLM) |
| Claude SDK | `"claude-sdk"` | Anthropic's `@anthropic-ai/claude-agent-sdk` — direct API transport, no CLI subprocess |

### Claude CLI (default)

Spawns Claude Code in headless mode with `--output-format stream-json --verbose`. Each bot's folder is used as `cwd`, so Claude auto-discovers persona, MCP tools, and settings.

```json
{
  "model": "claude-opus-5-6",
  "effort": "medium",
  "timeoutMs": 300000
}
```

No `connector` field needed — defaults to `"claude-cli"`.

### Copilot SDK

Uses GitHub Copilot SDK with a shared singleton client. MCP tools from `.mcp.json` are converted to SDK format.

```json
{
  "connector": "copilot-sdk",
  "model": "claude-sonnet-5.6",
  "timeoutMs": 180000
}
```

### Claude SDK

Uses Anthropic's `@anthropic-ai/claude-agent-sdk` `query()` iterable as a direct chat transport — no `claude` CLI subprocess, no Copilot subscription. Useful for personal bots that want smoother streaming and like-for-like benchmarks vs `copilot-sdk`.

```json
{
  "connector": "claude-sdk",
  "model": "claude-sonnet-5-6",
  "effort": "medium",
  "timeoutMs": 180000
}
```

Auth comes from either `ANTHROPIC_API_KEY` (sent as `x-api-key`, use for production / shared deployments) or `CLAUDE_CODE_OAUTH_TOKEN` (sent as `Authorization: Bearer`, generate via `claude setup-token` for personal Max-subscription dev). Same env surface as the Haiku router.

MCP servers from `.mcp.json` are converted to the Agent SDK shape (`src/ai/connectors/claude-sdk-mcp.ts`). Permission prompts are bypassed (`permissionMode: 'bypassPermissions'`, same trust model as the Copilot connector's `approveAll`) and `settingSources: []` keeps the SDK from auto-loading the user's global `~/.claude/settings.json` — muninn's `prompt-builder` delivers the full system prompt.

### OpenAI-compatible (Ollama, LM Studio, vLLM)

Calls any OpenAI-compatible API endpoint. Includes a built-in agent loop with MCP tool execution — loads tools from `.mcp.json`, sends them as OpenAI `tools` parameter, and executes tool calls against MCP servers in a multi-turn loop.

Supports thinking/reasoning tokens from Qwen3 and other models (both `reasoning` field and `<think>` tag stripping).

#### Ollama example

1. Start Ollama with a model:
   ```bash
   ollama pull qwen3:32b
   ollama serve  # default port 11434
   ```

2. Create `bots/local/config.json`:
   ```json
   {
     "connector": "openai-compat",
     "model": "qwen3:32b",
     "baseUrl": "http://localhost:11434/v1",
     "thinkingMaxTokens": 8192,
     "timeoutMs": 300000
   }
   ```

3. Create `bots/local/CLAUDE.md` with the bot persona.

4. Add env vars:
   ```env
   TELEGRAM_BOT_TOKEN_LOCAL=<token>
   TELEGRAM_ALLOWED_USER_IDS_LOCAL=123456
   ```

5. Restart — the bot auto-discovers and connects via Ollama.

#### Notes

- `baseUrl` is required for `openai-compat` — the connector has no default endpoint
- MCP tools from `.mcp.json` are automatically loaded and sent as OpenAI-format tools
- Agent loop supports up to 10 tool-call turns per request
- Empty responses are retried up to 3 times (handles LM Studio cold starts)
- Set `OPENAI_API_KEY` env var if the endpoint requires authentication

### Connector Switching

Connectors can be switched per conversation thread from the web chat UI. The dropdown in the inspector panel persists the preference to the database. Thread-level connector overrides take priority:

1. Thread's stored connector (if set)
2. Bot `config.json`
3. Global `.env` defaults

## Platforms

### Telegram

Grammy-based Telegram bot with text, voice, and command support.

#### Commands

| Command | Description |
|---|---|
| `/start` | Confirms the bot is online |
| `/watchers` | List all active watchers with status, interval, last run, and filter |
| `/watch <type> [filter]` | Create a new watcher (types: `email`, `calendar`, `github`, `news`, `goal`, `x`) |
| `/unwatch <name\|id>` | Remove a watcher by name or short ID |
| `/quiet [start-end\|off]` | View, set, or disable quiet hours (e.g. `/quiet 22-08`) |
| `/topic [name]` | Show current topic, or switch to a named topic |
| `/topics` | List all topics with message counts and last activity |
| `/deltopic <name>` | Delete a topic (cannot delete `main`) |

Any other text or voice message is forwarded to the AI for a conversational response.

### Slack

Slack Bolt app running in Socket Mode. Supports four message contexts:

| Context | Trigger | Thinking Indicator |
|---|---|---|
| **Assistant sidebar** | Slack's built-in Assistant UI | Native `setStatus("Thinking...")` |
| **@mention in channels** | `@BotName` mention | Native thread status bubble |
| **Thread follow-ups** | Reply in a tracked thread (no @mention needed) | Native thread status bubble |
| **Direct messages** | DM to the bot | Temporary "_Thinking..._" message |

**Features:**
- Automatic thread tracking — once the bot replies in a channel thread, it responds to follow-ups without @mention (in-memory, 24h TTL)
- Channel context — fetches recent messages for context-aware responses
- Channel posting — Claude can post to channels via `<slack-post channel="#name">content</slack-post>` directives
- Slack formatting — markdown automatically converted to mrkdwn (bold, links, code, tables → bullet lists)
- Topic commands — `/topic`, `/topics`, `/deltopic` work in Slack DMs and Assistant threads

**Setup:** Add `SLACK_BOT_TOKEN_<NAME>` and `SLACK_APP_TOKEN_<NAME>` to `.env`. The bot auto-discovers and connects via Socket Mode.

### Web Chat

Browser-based chat interface at `/chat`. Any bot with a `CLAUDE.md` appears here, even without platform tokens.

```bash
bun run dev          # Full app — chat at http://localhost:3010/chat
bun run dev:chat     # Chat-focused — scheduler off, port 3011
```

**Three-panel layout:**
- **Left** — Thread list with creation controls, message counts, and connector info
- **Center** — Chat view with real-time streaming (text deltas, tool activity widget, intent bubbles)
- **Right** — Inspector panel (context window usage, token stats, aggregated tool calls, connector selector)

**Real-time features:**
- WebSocket for messages, streaming text, tool status, and response metadata
- SSE overlay for request progress waterfall (from dashboard)
- Streaming text rendered with `requestAnimationFrame` batching for performance

**Conversation types:** `telegram_dm`, `slack_dm`, `slack_channel`, `slack_assistant`, `web`. Where users log in, only an administrator can open another type than `web`; without logins every type can be opened.

#### Chat REST API

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/chat/bots` | List available bots |
| `POST` | `/chat/conversations` | Create a conversation (the types: see above) |
| `GET` | `/chat/conversations` | List all conversations |
| `GET` | `/chat/conversations/:id` | Get conversation with messages |
| `DELETE` | `/chat/conversations/:id` | Delete a conversation |
| `POST` | `/chat/conversations/:id/messages` | Send a message (response arrives via WebSocket) |
| `POST` | `/chat/threads` | Create a new thread within a conversation |
| `GET` | `/chat/threads` | List threads for a conversation |
| `DELETE` | `/chat/threads/:id` | Delete a thread |

### Conversation Threads

Each user+bot pair can have multiple named conversation threads. Only chat history is isolated per thread — memories, goals, and scheduled tasks are shared across all threads.

- First message auto-creates a `main` thread
- Threads support per-thread connector overrides (switch AI model per conversation)
- Thread names are case-insensitive, max 50 characters
- Works on all platforms (Telegram commands, Slack DMs, web UI)


## Adding a New Bot

1. Create the bot folder:
   ```bash
   mkdir -p bots/mybot/.claude
   ```

2. Write the persona in `bots/mybot/CLAUDE.md`

3. Optionally add `bots/mybot/config.json`, `bots/mybot/.mcp.json`, and `bots/mybot/.claude/settings.local.json`

4. Add platform tokens to `.env`:
   ```env
   # Telegram (optional)
   TELEGRAM_BOT_TOKEN_MYBOT=<token from @BotFather>
   TELEGRAM_ALLOWED_USER_IDS_MYBOT=123456

   # Slack (optional)
   SLACK_BOT_TOKEN_MYBOT=xoxb-...
   SLACK_APP_TOKEN_MYBOT=xapp-...
   ```

5. Restart — the bot is auto-discovered and connects to configured platforms. It also appears in web chat immediately.

> See [`docs/examples/jira-assistant/`](../docs/examples/jira-assistant/) for a complete team bot example with Serena code search and Copilot SDK connector.

## Sharing bot configs across machines / contributors

Bot folders (everything except the bundled `bots/jarvis/`) are gitignored, but they're often the most valuable part of a deployment — personas, MCP wiring, tool permissions. Muninn syncs them to/from external "source-of-truth" repos via a manifest at `bots.config.json` (repo root). Each entry maps a bot name to either a local path (e.g. a personal config repo) or a git URL (typically a private team repo).

```json
{
  "schemaVersion": 1,
  "bots": {
    "jarvis":  { "inline": true },
    "capra":   { "repo": "https://github.com/capraconsulting/huginn-capra.git", "subpath": "bot" },
    "melosys": { "repo": "~/source/private/muninn-config", "subpath": "bots/melosys" }
  }
}
```

`inline: true` means the bot is checked into muninn directly (the case for `jarvis`). Git-URL repos are sparse-cloned into `~/.muninn/bot-repos/<name>/`. Manifest entries you can't reach (path missing, clone fails) are skipped with a warning, so each contributor only needs access to the repos for the bots they actually run.

```bash
bun run config:sync                # push local bots/<name>/ → each repo
bun run config:sync -- --pull      # fetch latest from git remotes first
bun run config:sync -- --commit    # commit + push in every touched repo
bun run config:restore             # reverse: pull each repo subpath → bots/<name>/
```

`.env` is **per-developer** — each contributor maintains their own with the tokens for the bots they actually run. It is not synced by this tool.

**Onboarding a new contributor for a single bot** (e.g. someone joining a Capra-only team):

```bash
git clone https://github.com/RuneLind/muninn.git
cd muninn && bun install
bun run config:restore             # pulls bots/capra/ from huginn-capra (the only repo they have access to)
cp .env.example .env               # add their own SLACK_BOT_TOKEN_CAPRA etc.
bun run db:up && bun run db:migrate
bun run dev
```

They never touch a personal config repo and never see other teams' bots.

**Path conventions inside synced `.mcp.json`:** paths resolve relative to `cwd: bots/<name>/`. To reference a sibling project (e.g. `~/source/private/huginn` when muninn lives at `~/source/private/muninn`), use `../../../huginn`. Values inside `env` blocks are read literally — for HOME-relative paths use shell expansion in a `bash -c` command instead.

## Gmail MCP Re-Authentication

The Gmail MCP server (`@gongrzhe/server-gmail-autoauth-mcp`) uses OAuth tokens that expire periodically. When you see `invalid_grant` errors, re-authenticate:

```bash
GOOGLE_OAUTH_CREDENTIALS=/path/to/gcp-oauth.keys.json \
  npx -y @gongrzhe/server-gmail-autoauth-mcp auth
```

This opens a browser for Google OAuth login. **Requires port 3000 to be free** (used for the OAuth callback).

After re-auth, restart Claude Code so the MCP server picks up the new token.
