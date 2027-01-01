# Dashboard, capture and Serena

The dashboard is a server-rendered Hono app on port 3010 (`bun run dev`). Besides the wiki reader at `/wiki`, it has pages for monitoring the bots, for capturing videos and articles into summaries, and for managing Serena code search.

Back to the [main README](../../README.md). For agents: [`src/dashboard/CLAUDE.md`](CLAUDE.md), and for capture [`src/summaries/CLAUDE.md`](../summaries/CLAUDE.md).

## Dashboard

The web dashboard (default port 3010) provides real-time monitoring and management across 10+ pages:

```mermaid
graph TB
    subgraph "Dashboard Pages"
        DAY["/ — Today<br/>What was saved, what is new, what waits"]
        HOME["/status — Activity Feed<br/>Stats, goals, tasks, watchers"]
        TRACES["/traces — Request Traces<br/>Waterfall visualization"]
        CHAT["/chat — Web Chat<br/>Multi-bot conversations"]
        MEM["/memsearch — Memory Search<br/>Semantic + FTS hybrid"]
        MCP["/mcp-debug — MCP Debugger<br/>Test tool connections"]
        SERENA["/serena — Code Analysis<br/>Manage Serena instances"]
        YT["/youtube — YouTube<br/>Summarize & index videos"]
        RESEARCH["/research — Knowledge<br/>Browse document collections"]
        SEARCH["/search — Search<br/>Cross-collection search"]
        LOGS["/logs — Log Viewer<br/>Browse JSONL logs by date"]
        DOCS["/docs — API Docs<br/>Scalar OpenAPI UI"]
    end
```

### Dashboard Pages

| Page | Path | Description |
|---|---|---|
| Today | `/` | One day of the bot that saves: what was saved, the news, what waits. `?day=2026-12-25` is another day, `?bot=` another bot with a wiki. Only with auth off, where the summaries are served and the bot has a wiki; elsewhere an admin has the activity feed at `/` |
| Activity Feed | `/status` | Real-time SSE activity feed, stats, goals, tasks, watchers, connectors, Slack analytics |
| Wiki reader | `/wiki` | The wiki reader described in the [main README](../../README.md); `/wiki/gardener` holds the review cards and lint findings, `/wiki/issues` the Jira board |
| Map | `/wiki/map` | Every page of a wiki on a drawn map with named areas, for a wiki with a `.page-map.json`: a search that finds areas and pages, the new pages, the areas with their numbers, and a card with a link for each page. An open area has lines to the six it has most links with, and its card lists them with how many pairs of pages link, and the places in it. Back takes away one choice at a time, and the address shows the same map to who gets it. The pages one opens from it are marked «read» in that browser. The nightly run (`WIKI_PAGE_MAPS`) places the pages. `?count=off` keeps a tester's opening out of the count |
| Plans | `/plans` | Board over a wiki's `plans/` folder, by `plan_status` |
| Summaries | `/summaries` | Captured summaries from every source, with re-run, prompts and the paste forms |
| Models | `/models` | The active connector per bot, role overrides, repo sync status |
| Traces | `/traces` | Request tracing with waterfall visualization, span tree, prompt snapshots |
| Web Chat | `/chat` | Multi-bot chat interface with streaming and inspector panel |
| Memory Search | `/memsearch` | Semantic + full-text hybrid search over bot memories by scope |
| MCP Debugger | `/mcp-debug` | Connect to MCP servers, list tools, call tools with arguments |
| Serena | `/serena` | Manage Serena code analysis instances, start/stop/index, proxy status |
| YouTube | `/youtube` | Submit videos for summarization, track live progress, browse article library |
| Research | `/research` | Browse knowledge collections by category, view documents |
| Search | `/search` | Full-text search across all knowledge collections |
| Slide search | `/search/slides` | Search the text on the slides that are kept from saved videos |
| Usage | `/usage` | For the operator of a shared instance: active users per week (a count, never who), turns and failed turns per day, a link to the conversation of each thumbs-down, tool calls that failed or returned nothing |
| Logs | `/logs` | Browse daily JSONL log files with filtering |
| API Docs | `/docs` | Scalar UI rendering the auto-generated OpenAPI spec |

### Capture entry points

Every capture vertical writes a summarized, indexed document into its own huginn
collection. What differs is how a capture is *started*.

| Vertical | Entry | Collection |
|---|---|---|
| YouTube | Chrome extension ([`extensions/youtube/`](../../extensions/youtube/README.md)) | `youtube-summaries` |
| X / Twitter | Chrome extension (`extensions/x-article/`) | `x-articles` |
| TikTok | Chrome extension (`extensions/tiktok/`) | `tiktok-summaries` |
| Anthropic | The watcher's candidate inbox on `/summaries` | `anthropic-summaries` |
| Article | The "+ Paste article" form on `/summaries` (pasted text) | `article-summaries` |
| Vimeo | **The URL field on `/summaries`** — paste the link, no extension | `vimeo-summaries` |

TikTok and X video run ONE capture job (`src/video/short-video.ts`) under two
specs, so they offer the same summary kinds as the rest — `kind` on the POST,
listed by `GET /api/tiktok/options` and `GET /api/x-articles/video-options`. The
extension popups do not render that picker yet, so a kind other than `standard`
is reachable only by a hand-rolled POST for now. Both options endpoints also
answer `capture: { supported, reason? }` — the POST's own 503 pre-flight asked
ahead of time: the job needs to grant the model read access to its temporary
frame directory on every path, so a `SUMMARIZER_BOT` whose connector cannot do
that (anything but `claude-cli` / `claude-sdk`) runs no short-video capture,
`frames: false` included.

Vimeo is the one vertical with no browser extension: its capture drives a
headless Chromium of muninn's own to harvest the video's captions, so a URL is
the whole input. Pasting a Vimeo link into the article textarea works too — it is
forwarded to the same submit.

A stored summary can be **re-run** without re-fetching the source: the
`↻ Re-run ▾` menu in the `/summaries` doc panel re-summarizes the document from
the `## Transcript` appendix it already carries, in the same kind or another one,
and writes the result back over the SAME file — every frontmatter field re-sent
verbatim, with only `summary_kind` changed. Only the slides the previous summary
quoted are available to it (nothing is downloaded again), and a document that
stored no transcript says so instead of offering the run. The menu's "Show
prompt" opens the prompt the capture's summary pass was sent
(`GET /api/summaries/prompt?url=`).

What each of them actually sends the model is on **`/summaries/prompts`**
(reached from the Prompts link in the `/summaries` header, and as «Capture
prompts» in the header's menu): one table, capture
sources down and summary kinds across, with a drawer per combination carrying the
composed system prompt, the user-prompt skeleton, the closing-takeaway check
prompt, and the path a per-bot `prompts/captureSummary.<id>.md` override would
live at. It composes those strings with the capture jobs' own prompt builders, so
it cannot drift from what a capture sends; it calls no model and writes nothing.

### Dashboard API

**Core data:**
- `GET /api/stats` — Dashboard statistics
- `GET /api/activity` — Recent activity events
- `GET /api/events` — SSE stream (activity, agent status, request progress)
- `GET /api/bots/config` — Bot connector configurations

**Per-user data:**
- `GET /api/messages/:userId` — Conversation history
- `GET /api/goals/:userId` — Active goals
- `GET /api/scheduled-tasks/:userId` — Scheduled tasks
- `GET /api/memories` — Recent memories (with bot filter)

**Traces:**
- `GET /api/traces` — Recent traces (`?bot=`, `?name=`, `?limit=`, `?offset=`)
- `GET /api/traces/:traceId` — Span tree for a single trace
- `GET /api/trace-stats` — 24h counts, avg duration, errors
- `GET /api/prompts/:traceId` — Prompt snapshot

**Connectors (CRUD):**
- `GET /api/connectors` — List named connectors
- `POST /api/connectors` — Create connector
- `PUT /api/connectors/:id` — Update connector
- `DELETE /api/connectors/:id` — Delete connector

**MCP / Serena:**
- `POST /api/mcp/connect` — Connect to MCP server
- `POST /api/mcp/call` — Call a tool
- `GET /api/serena/instances` — Serena + proxy status

**YouTube:**
- `POST /api/youtube/summarize` — Submit video (returns `job_id`)
- `GET /api/youtube/stream/:jobId` — SSE stream of summarization progress
- `GET /api/summaries/documents` — Browse summarized documents from every capture source, YouTube included

**Search / Research:**
- `GET /api/search/collections` — List knowledge collections
- `GET /api/search/search` — Cross-collection search
- `GET /api/slides/search` — Search the text on kept slides
- `GET /api/slides/video/:source/:id` — One video's slides, for the viewer
- `POST /api/research/chat` — Create research thread from Jira issue

**Full spec:** `GET /api/openapi.json` or browse at `/docs`

## Chrome Extensions

Four Chrome extensions start work in Muninn from the page you are on. Two are described below; the [X](../../extensions/x-article/README.md) and [TikTok](../../extensions/tiktok/README.md) capture extensions have their own READMEs.

### Jira Research Extension ([`extensions/jira/`](../../extensions/jira/README.md))

Extracts Jira issue data from the DOM and sends it to Muninn for AI-powered analysis.

```mermaid
sequenceDiagram
    participant J as Jira Page
    participant E as Extension Popup
    participant M as Muninn API
    participant C as Chat Page

    J->>E: Extract issue (DOM scraping)
    E->>M: POST /api/research/chat
    M->>M: Create thread, queue message
    M->>E: Return chatUrl
    E->>C: Open chat page
    C->>C: Multi-phase analysis<br/>(analysis → investigation → deep analysis)
```

**Features:**
- Extracts: key, summary, status, type, priority, assignee, description, comments
- User and connector/model selection synced with web chat preferences
- Thread collision detection ("Reuse existing thread?" dialog)
- Multi-phase research: initial analysis → code investigation → deep analysis

### YouTube Summarizer Extension ([`extensions/youtube/`](../../extensions/youtube/README.md))

Detects YouTube video navigation and sends videos to Muninn for summarization and knowledge indexing.

**Flow:** Detect video → popup with "Summarize" button → `POST /api/youtube/summarize` → opens dashboard YouTube page with live SSE progress → transcript fetch → Claude summary → knowledge base ingest

**Dashboard YouTube page shows:** live streaming summary, status badges, category tagging, similar articles from knowledge base, and a browsable article library.

## Serena Code Analysis

Serena provides code search and analysis tools (find_symbol, search_for_pattern, etc.) for large codebases. Instances run as persistent HTTP servers managed from the dashboard.

### Tool Proxy

The Serena tool proxy (`src/serena/tool-proxy.ts`) sits in front of all running Serena instances and reduces ~40 tool schemas down to 2 — a ~95% context savings:

- **`search_tools`** — Discover available tools by keyword across all connected servers
- **`call_tool`** — Execute a specific tool on a specified server

```mermaid
graph LR
    BOT[Bot / AI Connector] -->|2 tools| PROXY["Tool Proxy<br/>:9120"]
    PROXY -->|~20 tools| S1["Serena Instance 1<br/>:9121"]
    PROXY -->|~20 tools| S2["Serena Instance 2<br/>:9122"]
```

The proxy auto-starts when the first Serena instance starts and auto-stops when all instances are stopped. Tool catalogs refresh automatically.

### Configuration

Serena instances are defined in the bot's `config.json`:

```json
{
  "serena": [
    { "name": "serena-api", "displayName": "Backend API", "projectPath": "/path/to/project", "port": 9121 }
  ]
}
```

The bot's `.mcp.json` points to the proxy (not individual instances):

```json
{
  "serena-proxy": { "type": "http", "url": "http://127.0.0.1:9120/mcp" }
}
```

### Usage

1. Open the **Serena** page in the dashboard (`/serena`)
2. Click **Start** on the instances you need (or **Start All**)
3. The proxy auto-starts and builds a unified tool catalog
4. Click **Stop** when done to free resources

