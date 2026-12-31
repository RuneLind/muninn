# Muninn

Muninn reads a folder of Markdown and MDX pages in git as a wiki for two kinds of reader at once:

- **People get an overview.** What is in flight, what was decided, what waits on you, and what changed since you last looked. The first screen of a page tells you this without reading the whole page.
- **Coding agents get context.** Where the work stands, which decisions are settled, which files and PRs are involved, and what the last session handed over. A new agent session picks the work up from there instead of starting cold.

Both read the same page. Nothing is copied into a second system that can drift, so the page stays the one record. Muninn renders it at `/wiki`, checks that it is still true, and writes changes back through one guarded path.

Muninn is also the platform the wiki runs on: chat bots on Telegram, Slack and the web, with memory, goals, scheduled tasks and watchers. That part is in [The rest of Muninn](#the-rest-of-muninn).

```mermaid
flowchart LR
  A["You and your agents<br/>write pages"] --> G["Wiki folder in git<br/>.md · .mdx"]
  G --> I["Muninn index"]
  I --> O["Overview lens<br/>for people"]
  I --> C["Agent lens and plan card<br/>for agents"]
  I --> K["Checks<br/>lint · stale · fact check"]
  K --> R["Review cards<br/>/wiki/gardener"]
  R --> W["One write queue<br/>commit · sync"]
  W --> G
```

## Why

Working with coding agents produces a lot of writing: plans, decisions, handoffs, run reports, postmortems. When that writing lives in loose files, two things go wrong:

1. **People lose the overview.** There are dozens of plan pages. Which ones are open? Which decision waits on me? What did last night's session change?
2. **Agents lose the context.** Every new session starts with nothing. It reads the wrong page, reopens a settled decision, or misses the handoff the last session wrote.

Muninn's answer is one page with two views. A page carries a few fixed blocks: a summary box, next steps, questions, a decision log, and folds meant for agents. The reader turns those blocks into an overview for a person and into a context card for an agent.

## One page, two readers

| On the page | What a person sees | What an agent gets |
|---|---|---|
| `<Tldr>` summary box | The answer first, at the top | A short summary to orient on |
| `<NextMoves>` lanes | «✋ 2 waiting on you» in the header, the rail and the start view | The open steps and who owns each one |
| `<Question>` cards | A card you or a colleague answer in the reader | The open questions; the answer is written back into the page |
| `<DecisionLog>` | Decided questions gathered in a closed «Settled» lane | Stable IDs (`D7`, `O2`) with anchors, and a chain from question to decision to PR |
| `<Fold for="agent">`, «Current state», «Handoff» | Hidden in the Overview lens | Shown in the All and Agent lenses |
| Frontmatter `plan_status`, `sessions:`, `prs:`, `jira:` | A status dot, a provenance line, the `/plans` board | The plan card: status, PRs, Jira keys, sessions, the latest handoff |

A small plan page:

```mdx
---
title: "Search rework"
plan_status: in-flight
status_date: 2026-12-01
genre: none
---
# Search rework

<Tldr>

- Search moves to one index; the old per-folder index goes away.
- PR 1 is merged; PR 2 waits on one decision from you.

</Tldr>

<NextMoves>
<Lane kind="you" who="You">

1. **Answer O1** below, so PR 2 can start.

</Lane>
</NextMoves>

<Question id="O1" choices="A|B">

**Keep the old index for one release?**

- **A** — Yes, behind a flag.
- **B** — No, remove it in PR 2.

</Question>

<DecisionLog>

- **D1** — One index for all folders, because two indexes drifted apart twice. 2026-11-28.
- **O1** — Keep the old index for one release? See the card.

</DecisionLog>

<Fold title="Current state" for="agent">

Branch `search-one-index`; PR 2 touches `src/search/index.ts` only. Run `bun test src/search/` before review.

</Fold>
```

There is no MDX compiler. A hand-written parser reads Markdown plus a fixed list of components, and an unknown tag shows as text, so a page never fails to render. `bun --no-env-file scripts/component-reference.ts --teach wiki` prints every component, and `bun --no-env-file scripts/wiki-check.ts <absolute path>` checks a page.

## For people: the overview

- **Lenses.** Every page has three lenses: Overview, All and Agent. Overview hides code references, history, query bodies and folds meant for agents. The HTML is the same in every lens; only what is shown changes.
- **A quiet first screen.** Under the title, one status line gives the plan's state, its date and your own open steps. The summary box and the next steps follow. The rest of the tools sit behind «More».
- **Your work.** The start view shows what waits on you across the wiki: open decisions, the oldest wait, your steps, shipped plans with follow-ups still open. In its decision inbox you answer or close a question card in place.
- **Finding a page.** The rail shows the pages you worked on last (Pick up), groups of related work, recent activity, and series of pages that belong together. `/` or ⌘K opens a find palette; ⌘K and a button in the header do so on every other page too, over all the wikis and muninn's own pages. «Find everywhere» searches every registered wiki at once. Atlas draws the wiki as a graph.
- **New since your last visit.** Decisions, questions and steps added after your last visit to a page are marked.
- **Asking about a page.** Select text for «Explain with context» in a card under the paragraph, «Where else» (other mentions), «History» (commits), or a fact check. On a wiki with an agent (a `.wiki-agent.md` at its root), Discuss answers with the wiki and its repos in reach.
- **The `/plans` board.** Plans in columns by `plan_status`, with the cost of each plan from the session ledger.
- **Colleagues answer too.** A question card can be put to a named person or a group. On a shared instance they answer in the reader, and the page's owner writes the decision back into the page.

## For agents: the context

- **The plan card.** A `plan-card` script (kept in a separate skills repo, pointed to by `PLAN_CARD_BIN`) prints a plan's context in at most 12k characters: status, repos, PRs and their merges, Jira keys, sessions, the latest handoff, related pages, the decision chain, and a table of contents with line ranges. The Agent lens shows the same card in the reader, and `GET /api/wiki/decision-chain` returns the chains as text.
- **Stable anchors.** A decision, a question card, a query, a case row or a fold with an `id` has its own anchor. A reply can link `page#d7`, and the reader opens the folds around the item and highlights it. An ID written as `Q-5 in [[page]]` links across pages.
- **Provenance.** Frontmatter `sessions:`, `prs:` and `jira:` say which agent sessions wrote a page and what they merged. One tool writes them (the `wiki-stamp` CLI in claude-usage), so two writers never overwrite each other.
- **Ask Claude Code.** On a wiki that sets `discuss.handoff`, selecting text copies one prompt for Claude Code: the page's absolute path, the passage's line range, the passage and your question. No model is called.
- **One home per fact.** A fact that changes (a PR's state, a release, a Jira status) is written once, on the page that owns it. Other pages name only its key, and lint holds this on wikis that turn it on.
- **The same idea in this repo.** Muninn's own code is documented for agents the same way: a short `CLAUDE.md` per module with its rules and traps, long detail in `reference/notes.md`, and a test (`src/test/claude-md-budget.test.ts`) that keeps each file within what Claude Code loads. See [Where to read more](#where-to-read-more).

## Keeping pages true

A wiki is only useful while it is right. Muninn checks pages, and it never writes to one without a person saying yes.

- **Lint** reports broken links, orphan pages, missing summary boxes, questions with no log entry, plans shipped without saying where their result went, and more. It only reads; the findings show on `/wiki/gardener`.
- **Stale check.** When a plan's status changes, lines on other pages that still state the old status become wrong. Muninn finds them without a model, confirms each with one small model call, and lists them on the STALE tab with a drafted fix.
- **Fact check** pulls the checkable claims out of a selection or a page, checks each against the web, and can write the results into the page or propose the edits as a diff.
- **The gardener** drafts new and updated pages from captured summaries (YouTube, articles, X) and drafts synthesis pages across a wiki's own pages. Every draft waits as a review card at `/wiki/gardener`, unless you turn on `gardener.autoApply` for a bot, which adds its new source pages without a review.
- **One write path.** Every write joins a per-wiki queue. A page write checks that the page still has the bytes the edit was made on, writes, appends to `log.md`, and commits only the files it touched. A repo-sync loop commits and pushes wiki repos so a second machine sees them. `MUNINN_WIKI_READONLY` makes a whole instance read-only, and `WIKI_READONLY_ROOTS` one wiki.

## Quick start

You need [Bun](https://bun.sh), [Docker](https://docker.com) for Postgres with pgvector, and at least one AI backend: the [Claude CLI](https://docs.anthropic.com/en/docs/claude-code), the Claude Agent SDK, GitHub Copilot, or an OpenAI-compatible endpoint such as Ollama.

```bash
bun install
bun run db:up                 # Postgres in Docker; applies db/init.sql on first start
bun run db:migrate:baseline   # record the shipped migrations as applied
cp .env.example .env
```

Register your wiki folder in `.env`:

```bash
WIKI_EXTRA=notes=/absolute/path/to/your/wiki
```

Then start Muninn and open http://localhost:3010/wiki:

```bash
bun run dev
```

A wiki is any folder of `.md`, `.mdx` and `.html` pages. Keep it in git so writes can be committed. A `.wiki-reader.json` at its root sets per-wiki behaviour: page types per folder, labels, the default lens, and which lint checks run. The bundled `jarvis` bot is enough to start. The features that call a model (Explain, Discuss, the stale-check confirm, the gardener) run through a bot's connector, which you configure as described in [`bots/README.md`](bots/README.md).

The dashboard has no login by default and binds to `127.0.0.1`. Read [`src/auth/CLAUDE.md`](src/auth/CLAUDE.md) before you let anyone else reach it.

## The rest of Muninn

The wiki sits on a multi-bot assistant platform. One process runs every bot. Each bot has its own persona, AI connector and MCP tools, and the bots share the database, the dashboard and the scheduler.

| Part | What it covers | Read |
|---|---|---|
| Bots and connectors | Telegram, Slack and web chat; Claude CLI, Claude SDK, Copilot SDK or OpenAI-compatible backends per bot; sharing bot configs between machines | [`bots/README.md`](bots/README.md) |
| The assistant | The message pipeline, prompt assembly, memory, goals, scheduled tasks, watchers, voice and tracing | [`src/core/README.md`](src/core/README.md) |
| Dashboard and capture | The dashboard pages; capturing YouTube, X, TikTok, Vimeo and articles into summaries; the API; Serena code search | [`src/dashboard/README.md`](src/dashboard/README.md) |
| Database and Docker | Schema, migrations, provisioning, backups, and running the full stack in Docker | [`db/README.md`](db/README.md) |
| Browser extensions | Jira research, and YouTube, X and TikTok capture | [Jira](extensions/jira/README.md) · [YouTube](extensions/youtube/README.md) · [X](extensions/x-article/README.md) · [TikTok](extensions/tiktok/README.md) |
| X watcher | The daily X/Twitter digest | [`src/watchers/README.md`](src/watchers/README.md) |

Three companion projects plug in: [Huginn](https://github.com/RuneLind/huginn) for knowledge search over indexed collections (used by the gardener, Ask and Similar articles), claude-usage for the session ledger behind provenance, «worked on» dates and plan costs, and Serena for code search in bots.

## Where to read more

The READMEs above are written for people. The `CLAUDE.md` files are written for agents working in this repo: each holds the rules and traps for one module, and Claude Code loads it by itself when it reads a file in that folder. They are also the most exact description of what the code does.

| Area | For agents |
|---|---|
| The whole repo: running, testing, conventions | [`CLAUDE.md`](CLAUDE.md) |
| The wiki: index, lint, stale check, write queue, commits | [`src/wiki/CLAUDE.md`](src/wiki/CLAUDE.md) |
| The gardener and lint fixes | [`src/gardener/CLAUDE.md`](src/gardener/CLAUDE.md) |
| The `/plans` board | [`src/plans/CLAUDE.md`](src/plans/CLAUDE.md) |
| Repo sync between machines | [`src/sync/CLAUDE.md`](src/sync/CLAUDE.md) |
| Sharing a page as a post | [`src/share/CLAUDE.md`](src/share/CLAUDE.md) |
| Rendering Markdown for the reader and chat | [`src/web/CLAUDE.md`](src/web/CLAUDE.md) |
| The dashboard and the reader's client code | [`src/dashboard/CLAUDE.md`](src/dashboard/CLAUDE.md) |
| Authentication | [`src/auth/CLAUDE.md`](src/auth/CLAUDE.md) |
| AI connectors | [`src/ai/CLAUDE.md`](src/ai/CLAUDE.md) |
| Bots | [`bots/CLAUDE.md`](bots/CLAUDE.md), [`src/bots/CLAUDE.md`](src/bots/CLAUDE.md) |
| Watchers | [`src/watchers/CLAUDE.md`](src/watchers/CLAUDE.md) |
| Capture | [`src/summaries/CLAUDE.md`](src/summaries/CLAUDE.md), [`src/youtube/CLAUDE.md`](src/youtube/CLAUDE.md), [`src/video/CLAUDE.md`](src/video/CLAUDE.md), [`src/vimeo/CLAUDE.md`](src/vimeo/CLAUDE.md), [`src/tiktok/CLAUDE.md`](src/tiktok/CLAUDE.md), [`src/x-article/CLAUDE.md`](src/x-article/CLAUDE.md) |
| Database | [`src/db/CLAUDE.md`](src/db/CLAUDE.md) |
| Browser tests | [`e2e/CLAUDE.md`](e2e/CLAUDE.md) |
| Environment variables | [`.claude/skills/muninn-env/SKILL.md`](.claude/skills/muninn-env/SKILL.md) |
| CI | [`.claude/skills/muninn-ci/SKILL.md`](.claude/skills/muninn-ci/SKILL.md) |

## Development

```bash
bun run db:setup:test   # once: create the muninn_test database
bun run test            # the full chain: unit, DB and handler tests
bun run test:par        # the same chain in parallel, one database per slot
bun run test:e2e        # Playwright
```

Tests sit beside the code as `*.test.ts`. A test that calls `mock.module` runs in its own `bun test` process; [`CLAUDE.md`](CLAUDE.md) explains why, along with the other guards CI runs.
