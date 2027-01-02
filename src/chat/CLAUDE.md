# Chat Module — Architecture & Rules

## File Overview

| File | Role |
|---|---|
| `routes.ts` | Hono sub-router mounted at `/chat` — REST endpoints for conversations, threads, messages, reports, preferences. **`GET /chat/events`** replaces the operator stream: `agent_status` + `request_progress` (role `user`: the phase alone), scoped by the same `?viewer=` guard, and NOTHING else — `/api/events` also replays 50 activity events with the full message text of every turn plus a process-wide `agent_runs` snapshot, and is denied to role `user`. The conversation- and thread-addressed routes carry `requireOwnedResource` (`src/auth/resource-guard.ts`) BEFORE their side effect, answering the route's own "not found" expression so a denial and a miss are byte-identical; `GET /chat/conversations` carries `filterToOwner`. **`GET /chat/me`** answers `{mode, userId, displayName, navIdent, provider, role}` and is what the page branches on: `mode: "session"` means the server derives the id, `mode: "local"` means it does not. ⚠️ **That `"local"` is NOT `MUNINN_AUTH=local`** — it is the OPPOSITE, the auth-off case where the page still picks a user; `MUNINN_AUTH=local` is an authenticating mode and answers `"session"`. Every claimed-id route here is guarded by `requireOwnUser` (`src/auth/guard.ts`); the exceptions and the reasons are in `src/auth/claimed-id-inventory.txt`. `POST /conversations` branches on the type: a **`web`** conversation goes through `findOrCreateBotConversation` for the DETERMINISTIC id (`sha256("<userId>:<botName>:web")[0:16]`) — the id `hydrateFromDb` rebuilds it under and every off-band broadcaster computes — so a repeat POST returns the existing one; every other type gets a random shell from `createConversation`. **`POST /questions`** (`{bot, text}`, from a wiki's first page) makes a new thread and starts the turn in one request, for the session's own person. Where nobody logs in it is whom the chat page would open as in that browser (`chatPageUser` follows `loadUsersForBot`, except that a default user who cannot be read is a 503, not the first user): `userId` in the body is that browser's choice, and with a login it is not read. Every refusal comes before the first write, 202 only when the question has its row, and otherwise 503 `not_sent` with the thread deleted again. It and the send start a turn through `startTurn`, so a failure is told the same way |
| `state.ts` | `ChatState` singleton — in-memory conversation store with pub/sub event broadcasting |
| `processor.ts` | Bridges chat state to `message-processor` — builds callbacks (say, setStatus, onTextDelta) that write to state |
| `ws.ts` | Bun WebSocket handler — subscribes to ChatState events, sends JSON to connected clients. **Owner-scoped since PR D**: the opening snapshot and every event are filtered by `ws.data.userId` (`eventVisibleTo`), the identity resolved at the handshake by `src/auth/ws-upgrade.ts` and carried in by `wsDataFor`. `mcp_status` has no `conversationId` and goes to every admin. Role `user` gets events without the developer's fields (`eventForUser`). `null` viewer = auth off = unfiltered, exactly as before. The socket is capped at the credential's `expiresAt` and closed with **4401** (the upgrade authenticates once, so without a cap a revoked session streams until the tab closes). The client's 4401 handling is MODE-CONDITIONAL since the entra PR — a reload on `entra` (the sidecar signs the reader back in), the historical static banner otherwise, since `local` has no login page. A REFUSED upgrade never reaches 4401 (the browser reports it as 1006), so the page probes `/chat/me` before retrying a socket that never opened. The expiry timer is clamped to `2**31-1` ms: over that, `setTimeout` fires immediately and every socket closes 4401 the moment it opens. |
| `chat-config.ts` | Chat user management via DB (ensureUser + ensureDefaultThread), config file migration |
| `input-scan.ts` | Refuses typed text that holds a national identity number, when `WIKI_ANSWER_SCANNER` is set. **A route that takes typed text and stores it in a chat table or sends it to a model calls `refuseTypedText` before its first side effect, log line included**: 422 `scanner_refused`, 413 `text_too_long` (over `TYPED_TEXT_MAX` for the request's fields together) or 503 `scanner_unavailable` (the scanner cannot run), `error` a Norwegian sentence to show as it is; a field that is no string is 400, with or without a scanner. The scan is synchronous: the limit is what keeps it from holding the process, and a text is given to the scanner as typed, since a changed copy can hide a number. Callers: the send, the question from a wiki's first page, thread create, conversation create and auto-respond routes here, the Jira draft turn, the research hand-off and ask, and the search of a wiki's first page (`POST /api/wiki/start-search`). With no scanner nothing is scanned, also on `nais`. The page puts the sentence in `#chatRefusal` at the composer, its line numbers made the box's own, and the texts back in the box in the order they were sent (`returnRefused`, `views/page.ts`); the first edit, a thread switch or a bot switch clears the notice. `/research` leaves an earlier question that is stopped out of the history it replays to the model |
| `pending-messages.ts` | Temporary in-memory store for research messages from Chrome extension (5min TTL, consumed once) |
| `views/components/start-question.ts` | The name of a conversation started from a wiki's first page (`startThreadName`): the time, first since the list cuts the end, and five random letters, never a word of the question, because the retention sweep leaves names. Also the example buttons of an empty chat |
| `views/page.ts` | Server-side HTML page generation for the chat UI  **Identity:** `init()` reads `/chat/me` and `/chat/bots` together, 10 s each, and draws the bot buttons only once both have ended; when one cannot be read the start stops there with `#chatStartNotice`, whose «Try again» reads both again, reloads the page only once both succeed and never runs `init()` again (`page-start-db.test.ts`). `loadSessionUser()` retries once, except after a 401 or a time-out, then FAILS CLOSED (a failed fetch must not land in the same branch as auth-off, or one flaky request makes the page pick a user and call two admin-zone routes). With auth off the page opens as the stored user if listed, else the default user if listed, else the first; a stand-in for a default that could not be read is not stored. With a session identity `loadUsersForBot` is skipped ENTIRELY — not just its `/api/users` fetch: it also issues `/chat/bot-preferences/:botName/default-user` and is what assigns `selectedUserId`/`selectedUsername` — the picker is hidden and `syncDefaultUser` writes nothing (the `bot_default_user` readers are answered by `pinnedLocalUserId()` server-side instead). `e2e/chat-session-identity.spec.ts` is the acceptance. **First visit:** the thread listing creates a signed-in user's own «main» when they have no conversation yet (somebody whose first act is a question from a wiki's first page has one, and gets no «main»), an empty chat thread shows the bot's `welcome.md` (`showWelcome`), and role `user` gets `CHAT_PRIVACY_NOTE` above the message box; `e2e/pod-first-minute.spec.ts` is the acceptance. |
| `views/components/` | `authed-fetch.ts` (the session-expiry seam: `window.authedFetch`, which EVERY fetch under `src/chat/views/` goes through — a unit test refuses a bare `fetch(` — plus the WebSocket and `EventSource` rules and the ONE breaker all three share. Three channels, three predicates: HTTP reloads on a 401 body whose `loginUrl` is the exported `LOGIN_URL_HINT`, the socket and SSE on the cached `provider === "entra"`, because neither can read a body — and a `null` provider (auth off; the page render writes in the session's provider, so a refused `/chat/me` cannot leave it null on an authenticating instance) is IGNORED there rather than banner'd. At most one reload per 60 s, from a TIMESTAMP kept in `sessionStorage` **and** in memory (a storage that throws made the breaker inert), whose successful-`/chat/me` clear releases the per-channel LATCHES but is window-guarded for the stamp so it can never shorten the breaker. A channel that has spent a verdict is latched: the SSE reconnect used to re-enter the rule every 3 s and re-arm the breaker every 60 s. ⚠️ **That latch has four releases, and the init-only one is not enough** — a latch set after init used to live for the life of the tab, so on a `local` instance one transient `/chat/events` failure killed the stream permanently under a false expiry banner: `__muninnAuthReleaseLatch(channel)` (an explicit `reconnectChatSse()` — latch only, the banner stays) and `__muninnAuthChannelRecovered(channel)` (the stream/socket actually OPENED — latch AND banner, but only once no channel is still latched, or an SSE recovery would hide a live WebSocket expiry). ⚠️ The fourth is the **`http`** one: that channel has no open event, so for a round it had NO release at all and a latched `http` pinned the shared banner up for the life of the tab AND blocked every other channel's recovery — `authedFetch` now routes a **2xx** through `__muninnAuthChannelRecovered('http')`, but only while `http` is latched and only from a request started after the latch: an older request's 2xx says nothing about the session now. A flapping stream on `entra` (open→error cycles ⇒ at most one reload per 60 s window) is ACCEPTED and written down in that module's header. The banner is a fixed page-level bar, since `#chatMessages` is wiped on every thread switch), `ws-retry.ts` (the rules for a socket that never opened. The `/chat/me` probe has THREE answers, and only the middle one is bounded: **401** ⇒ dead, the mode-conditional expiry rule; **2xx** ⇒ alive-and-still-refused, the origin-refused handshake `ws-upgrade.ts` answers 403 to, which never self-heals ⇒ back off 2/4/6 s, give up, and render an amber `WS_STALLED_NOTICE_ID` bar that deliberately does NOT claim an expiry; **anything else — a 5xx, a transport failure** ⇒ unknown, retry every 2 s FOREVER with no rung and no bar. A `status !== 401` predicate collapsed the last two and spent the whole ladder on a restart, on a laptop waking with the network down and on the 503 an authenticating instance answers while introspection is unavailable. An ordinary post-open reconnect is untouched, still 2 s and unbounded. `wsRetryScript()` emits the module's own functions into the page — the page used to hand-index the backoff array while the tested helper sat unused), `chat-styles.ts` (CSS), `inspector-panel.ts` (inspector panel — pure helpers exported as TS + tested; DOM-touching functions returned as a JS string by `inspectorPanelScript()`), `inspector-panel-browser.ts` (browser entrypoint bundling the pure helpers onto `globalThis`), `inspector-panel-client.ts` (`makeBundledClientScript` wrapper, injected into the chat page before the CHAT_SCRIPT IIFE), `web-format-browser.ts` (browser entrypoint bundled into the chat page IIFE — exposes `formatWebHtml`/`renderSlackMrkdwn`/`sanitizeHtml` on `globalThis`), `web-format-client.ts` (`Bun.build` wrapper), `slack-mrkdwn.ts` (Slack mrkdwn renderer, shared by browser bundle and tests), `connector-selector.ts` (connector dropdown), `research-card.ts` (Jira research cards), `thread-read-merge.ts` (a thread read merged with its live messages — see «A thread read and the live messages»), `streaming-ui.ts` (streaming deltas, tool status, response meta), `thread-manager.ts` (thread CRUD, modal, sidebar), `knowledge-links.ts` (URL normalization, doc panel links), `jira-entry{,-pure,-browser,-client}.ts` (the «🧾 Lag Jira-sak» control on a finalized bot message → `POST /api/jira/draft/from-thread`; pure half bundled onto `globalThis`, DOM half injected into the CHAT_SCRIPT IIFE — rules in `src/dashboard/reference/notes.md`'s `jira-routes.ts` row), `jira-card{,-pure,-browser,-client}.ts` (the draft CARD the finished task lands in — see «The Jira draft card» below), `wiki-thread-bar.ts` (a wiki thread's page bar, Explain chip and Continue — see «Wiki threads in /chat») |

## Architecture

### Two Event Channels

1. **WebSocket** (`ws.ts`): Chat messages, streaming text deltas, status updates, response metadata. Client connects once and receives a `snapshot` of all conversations, then live `ChatEvent` updates.
2. **SSE** (from dashboard): Waterfall/agent-status progress events for the strip with a running answer's steps (`views/components/progress-strip.ts`). A run's `turnId` is its question's message id, as on the WebSocket's events: an answer ends the strip of that run alone.

### Chat State (state.ts)

- `ChatState` class: conversations keyed by UUID, Map-based pub/sub to WebSocket subscribers.
- A status belongs to a turn of a thread. A turn's id is its question's message id, on every event of the turn (`turnId`), its answer included, and `threadStatus` holds thread → running turn → status. Two turns can run in one thread: the first to end takes only its own text, tools and status. A wiki turn sets no status; its read's `wikiPage.turnRunning` says it.
- A message's id is its row's id, live and on a read (`appendBotMessage`'s `messageId`, `processMessage`'s `userMessageId`). A new publisher of a stored message passes the row's id, or the page draws it twice; one in a thread that stores nothing sets `unstored`, or the page takes it for deleted when a read lacks it. A turn whose question was not stored says so when it ends (`questionUnstored`). After its end a turn publishes only `source_check`, which is about a stored answer and names it by `messageId`, and `notice`: `processor.ts` wraps the other callbacks in `untilOver`, and the wiki mirror drops text and tool lines that come after `answer`.
- `ChatEvent` union type: `message`, `status`, `conversation_created`, `text_delta`, `stream_clear`, `intent`, `tool_status`, `tool_end`, `usage_progress`, `response_meta`, `mcp_status`, `dev_run`, `dev_run_event`, `source_check`, `notice` (a line about a schedule a turn stored, which can come during the next turn; `chat-notice-ui.ts` draws it below the message it names).
- A turn's text since its last tool call (a wiki turn's: all of it since it began, no tool call empties it) is kept beside its status (`turnText`: thread → turn → text): added to by `text_delta`, gone with a `stream_clear`, the turn's answer, its empty status and its thread's delete. A turn that sends text must end in one of those. The snapshot carries it, so a page that opens or connects in the middle has it whole.
- Ephemeral events (`intent`, `tool_status`, `tool_end`, `usage_progress`, `notice`) are broadcast-only — no state mutation. A page that opens later shows neither the tool lines nor the texts from before a tool call, nor a notice; an open page keeps its notices and redraws them when the thread is opened.
- The singleton registers itself with `src/db/chat-text-holders.ts`: a thread delete drops the thread's messages (`forgetThread`), and `addMessage` then refuses any that arrive later for it (a turn still running) and sends an open tab a `transient_error` instead; give every message its `threadId`, or it is not covered. The chat-text retention sweep drops old ones (`forgetBefore`)
- `hydrateFromDb()` loads persisted conversations on startup with deterministic IDs from (userId, botName, platform).
- `MAX_CONVERSATIONS` (50) caps how many conversations keep their MESSAGE HISTORY in memory — **shells are never evicted**. The cap used to delete the LRU shell, which was a permanent 404 for its owner and a silent write loss (`addMessage` returns early on a missing shell, and nothing can reconstruct a `crypto.randomUUID()` id). `trimHydratedMessages` now empties the LRU `messages` arrays instead; a trimmed conversation still resolves, still accepts writes, and reads its history from the DB.

### A thread read and the live messages (views/page.ts)

`drawThreadRead` is the one draw for opening a thread, a deep link that sends at once and the catch-up after a lost connection.

- **What is read.** Every snapshot that lands after a thread read was sent reads the open thread again (`catchUpThread`). One read is out at a time; a connection that comes back meanwhile owes one more. A failed catch-up tries again three times, then says so; each connection starts that count again. An owed or repeated read is of the view that owes it: `readThread` sends nothing without an open thread and a conversation, and opening a thread starts a read of its own.
- **The list.** `mergeThreadRead` makes one list of the read's rows and the messages of `conversations[id].messages` it does not hold. That array is the snapshot's, plus each live message with its arrival number (`seq`); `noteLiveMessage` keeps in it only what a later read can lack. A message without a row is placed by the server's order, never by its clock against another message the server told of: `notePlaces` numbers each message in the order the snapshots and live events give it, and the number stays when `noteLiveMessage` drops the message. Only against rows it has no number for does time decide, and only for a message that is never stored (one exception below): rows the chat state never hears of (Telegram turns, watchers, tasks, goals), and web rows the server had dropped from memory (`trimHydratedMessages`) before the page connected. A message whose own row is still to come stands below all of those, except that in a full read a running question the page had before it was sent goes by time too, since its row can be older than the read.
- **The screen.** `drawMissing` appends what is not on screen, then `arrangeThread` puts everything in the list's order, in units: what a turn shows (`data-turn`) goes with the turn's question, everything else (buttons, cards, a bubble the list lacks) with what stands above it. A new kind of node in `#chatMessages` needs no code there if one of those two is right for it. `keepPlace` holds the text at the top edge of a reader who has scrolled up, also in a node without an id. While a thread opens, the old nodes stay on screen with `data-stale` until the read lands: an answer that belongs to one of them draws nothing in the list, since an unmarked node outlives them.
- **Older than one read.** A read holds the newest `THREAD_READ_LIMIT` rows. If a catch-up fills all of them, a line says that messages may be missing there. The sidebar's count gets the drawn messages added, so past that many it is too low until the thread list is loaded again.
- **What a catch-up leaves of a running turn.** The typing dots while some running turn has no streaming text of its own on screen (`showReadStatus`), also when the catch-up fails and when a thread is opened; a live event sets them as it comes: a status brings them, a turn's first text takes them away. A running turn's bubble is drawn from the page's copy of `turnText` (`showRunningText`), which every live part of every thread is added to, so opening, a reload, a connection that comes back and a change of thread show the same. Text that was followed by a tool call in the gap leaves the screen. The read says which turns run: what a wiki turn with no answer left in the copy is not drawn. In the inspector the tools and tokens the page has seen of the open thread's running turn (`liveSnapshot`), which the stored numbers do not draw over; else the last response of this thread, or the stored numbers.
- **A forgotten conversation.** A server that restarted before a conversation had a stored message does not know it. A read or a send it answers with 404 «Conversation not found» makes the conversation again and goes once more. The answer to that request is kept only where the page has no copy, or still has the one it had when it asked, if that did not come from the open socket (`socketCopies`): what the socket gave is always the newer. A send that is refused again gives its text back with the reason; the server answers a thread that is not the user's in the same words.

### Message Processing (processor.ts)

- `processChatMessage()` is the bridge between chat and the core AI pipeline.
- Creates `say`, `setStatus`, `onTextDelta`, `onIntent`, `onToolStatus` callbacks that write to ChatState.
- Connector resolution priority: thread connector > inline override > bot config.json. One that cannot run on the instance is refused (`connector-refusal.ts`): a route that starts a chat turn calls `refuseTurn` before it stores anything.
- All web chat messages are stored with platform `"web"` regardless of original conversation type.
- For Slack conversations, gathers last 15 messages as channel context and provides `postToChannel` callback.

## Web Format

Fenced code blocks are syntax-highlighted server-side (`src/format/highlight.ts`) and reach a bubble as `<span class="tok-*">`. ⚠️ `sanitizeHtml` strips `class` off a `<span>` by default, so those names are in `COMPONENT_CLASS_ALLOW` (`views/components/component-class-allow.ts` — its own dependency-free module, so a unit test can read the set without importing the bundle ENTRYPOINT that publishes six browser globals) — spread in from `HIGHLIGHT_TOKEN_CLASSES` rather than retyped, because the failure is invisible here and absent in `/wiki`. See «Syntax highlighting in fenced code blocks» in `src/web/reference/notes.md`.

A bot's answer becomes HTML in ONE function, `formatAnswerHtml()` (`src/web/answer-html.ts`: `formatWebHtml` with the model's formula code as plain text and no line break beside a heading). The live answer (`formatForPlatform`; `wiki-mirror.ts` on a wiki page's thread), the thread read (`routes.ts`), the first load (`state.ts`) and the streaming bubble (`streaming-ui.ts`) all call it, and `answer-text-parity-db.test.ts` holds them to the same HTML. The streaming bubble passes `{ writing: true }`: a formula in code that is not closed yet stays as written there. Peer messages, the welcome text and the cards (Jira, research) are not the bot's answer: they call `formatWebHtml()` and show a formula as written. Peer messages and the welcome text pass `{ tightHeadings: true }`, so a heading has no line break beside it; the cards pass nothing. The browser imports the SAME functions via `views/components/web-format-browser.ts`, which is bundled by `Bun.build()` (see `web-format-client.ts`) and injected into the page's inline `<script>` as an IIFE that attaches `formatWebHtml`, `formatAnswerHtml`, `renderSlackMrkdwn`, and `sanitizeHtml` to `globalThis`.

### The numbers behind an answer's claims

For a bot with `answerSources` (`src/bots/CLAUDE.md`) an answer in a `web` conversation is checked against the wiki after it is shown, and its claims get numbers. A new `processMessage` call for a web conversation hands over `chatState.sourceCheckHook(…)`, or its answer is never checked. How the marks come to the page and what each line under an answer means: `reference/notes.md`.

### The source panel

A press on a number shows the page's own sentence, and from there the page itself in a frame beside the answer: `/wiki?…&panel=1`, in which a page is only read (`views/components/source-panel-*.ts`, `source-place.ts`, and `wiki-panel-mode.ts` in the dashboard). Everything from a page or a model is set as text: no `innerHTML` in these files. A new thing that a card says goes into the keys that `renew()` compares. Who sees what, what Escape and Tab do, and when a sentence is marked: `reference/notes.md`.

## ConversationType

Five types: `telegram_dm`, `slack_dm`, `slack_channel`, `slack_assistant`, `web`. Mapped to DB platforms by `conversationTypeToPlatform()`. Where users log in, only role `admin` may open another type than `web`; without logins all may.

## Testing

| File | Type | What it tests |
|---|---|---|
| `state.test.ts` | Unit | ChatState pub/sub, conversation CRUD, LRU message trimming (shells survive the cap) |
| `ws.test.ts` | Unit | The socket's owner filter — acceptance 8's channel half. A `bun test` rather than an e2e spec ON PURPOSE: `MUNINN_AUTH=local` pins ONE identity per process, so a live server cannot be made to produce a second user's turn and the assertion would be vacuous there. Also `wsDataFor` (the upgrade → socket wiring) and the expiry cap |
| `page-catch-up-db.test.ts`, `page-catch-up-places-db.test.ts`, `page-catch-up-fails-db.test.ts`, `page-running-answer-db.test.ts`, `page-live-db.test.ts`, `page-order-db.test.ts`, `page-turns-db.test.ts`, `page-forgotten-db.test.ts`, `page-lost-send-db.test.ts`, `page-after-gap-db.test.ts`, `page-start-db.test.ts`, `page-notice-db.test.ts`, `page-last-response-db.test.ts` | Integration | The served page in happy-dom (`src/test/chat-page.ts`) against the real chat state, socket handler, routes, turn pipeline and test database: lost connections (the answer; what is left alone and where a missed message goes; reads that fail); a running answer, whole; messages that cross a read; what belongs to a message and where it stands; what belongs to one turn of two; a conversation the server forgot; the inspector, the dots and the sidebar's count after a gap; a page that cannot start, and the user it opens as; the line about a stored schedule; late answers about the last response, and its link to a trace. `e2e/chat-catch-up.spec.ts` cuts a real browser's connection |
| `page-question-turn-db.test.ts`, `page-start-question-db.test.ts` | Integration | A question from a wiki's first page: its turn from the first request to the answer, and what `POST /chat/questions` refuses |
| `turn-over-cli-db.test.ts` | Integration | A turn's events name it, and a `claude` that ignores the stop adds none after its end |
| `chat-config.test.ts` | Unit | User loading, config file migration |
| `pending-messages.test.ts` | Unit | Set/consume/expire pending messages |
| `source-checks-db.test.ts` | Integration | The check of an answer from the turn to the marks on the page, with a real tool server and a stand-in model (`src/test/checked-chat.ts`), and what goes into it |
| `source-check-page-db.test.ts` | Integration | As above: what the open page draws after reloads, lost connections, late reads and a restart |
| `source-check-left-out-db.test.ts` | Integration | As above: an answer that is not checked, and the texts for it |
| `source-check-turns-db.test.ts` | Integration | As above: turns that no person asked for, and a bot without the setting |
| `source-check-queue-db.test.ts` | Integration | As above: a full queue, deleted answers, a database that fails, a shutdown |
| `source-check-end-db.test.ts`, `source-check-end-elsewhere-db.test.ts` | Integration | How the line of a running check ends when nobody told the page (`src/test/unheard-check.ts`) |
| `views/components/source-place.test.ts`, `source-panel-model.test.ts` | Unit | The search for a sentence in the reader's HTML; which cards an answer gets. `e2e/chat-source-panel.spec.ts` presses every number in a browser |
| `answer-text-parity-db.test.ts` | Integration | Twenty invented answers through the places that make an answer's HTML, on a wiki page's thread too |
| `integration.test.ts` | Integration | Full round-trip with real Claude (slow, requires API key) |

## The Jira draft card

A Jira draft started with 🧾 runs as a real TURN in the thread, so its text
streams into the chat like any other reply. What the chat shows is the model's
RAW output, though, and the finalized task — fence stripped, `[n]` markers
repaired, `## Referanser` appended (`src/jira/finalize.ts`) — used to exist only
behind a hand-off to `/jira`. It is now delivered as a **card appended under the
bubble the draft came from** (`jira-card{,-pure,-browser,-client}.ts`, the
`jira-entry` quad pattern; CSS in `chat-styles.ts`). `/jira` stays reachable by
URL as the archive, and the 🧾 button no longer opens anything.

**The stored turn (`messages.content`) is NEVER rewritten**, and that is the design, not a shortcut.
Patching the stored turn would mean the row stored in one encoding and displayed
in another, `## Referanser` polluting the model's own context on the next turn,
`seedThreadCitations`' cited-first signal reading the server's appended link list
as evidence the conversation used those sources, and a first write path that
mutates a stored turn. The card costs one extra read and none of that.

**The binding is one poller keyed on the DRAFT, never on "this tab clicked".** A
from-thread turn runs 60–600 s and broadcasts to every open tab, so reload,
second tab and switch-away-and-back are ordinary. On thread load, on thread
switch and on every `response_meta` for the active thread the client asks
`GET /api/jira/drafts?thread=<id>` (three fields per row: `{messageId, draftId,
status}`) and adopts what it finds. The clicking tab additionally SEEDS the loop
with the id its 200 returned — `from-thread` answers before the turn starts, and
the assistant message id does not exist until `response_meta` much later.

Three rules underneath it, each of which cost a defect:

1. **Every listed row is read ONCE via `GET /api/jira/draft/:id` on adopt.** The
   listing carries the binding and nothing else; `markdown`, `keyVerdicts`,
   `markdownFlags` and `savedAt` live on the view. Only the POLL LOOP is gated,
   on `generating`, or a null `messageId` on a row that is not `failed` (a failed
   run stamps no message and never will, so polling it was 13 minutes of reads
   answering the same thing) — gating the READ on in-flight-ness is what left a
   FINISHED draft with nothing to render after a reload. The skip on a later
   listing is keyed on `attached && status && messageId all unchanged`, not on
   the status alone: a row can go `ready` while its bubble is still arriving over
   the WebSocket, so a status-only skip stranded it forever. A re-run mints its OWN
   row (this draft's `message_id` is stamped once and never moves), so the
   remaining message-id comparison — and the stray-card removal by draft id at
   attach time — are cheap defence rather than a live case. A settled
   record whose bubble is simply offscreen is re-RENDERED rather than re-read,
   since every `response_meta` re-asks the listing.
2. **`attachJiraCard(messageId, draftId, view)` is its own idempotent function.**
   It cannot live inside `attachFeedbackControls`, which early-returns the moment
   a feedback row exists (`streaming-ui.ts`) — and the card arrives minutes after
   the row does. It resolves its host through `data-message-id`, which
   `attachFeedbackControls` stamps: the only messageId → DOM lookup in the page.
3. **`response_meta` resolves its bubble by id, never by position.** The server
   echoes the id of the last bubble the turn rendered
   (`ChatState.appendBotMessage`) as `clientMessageId`; `appendMessage` stamps it as `data-client-id`. Picking "the
   last `.msg-bot`" is wrong whenever two turns are in flight in one thread —
   `sendMessage` has no in-flight guard and a reloaded tab cannot know a turn is
   running, so an ordinary message sent during a draft turn produced two metas
   that both resolved to whichever reply happened to be last, landing the draft's
   binding on an unrelated message. Replayed history stamps the DB ROW id into
   `data-client-id`, so a meta for such a turn is resolved by id too (a second
   lookup) — the positional fallback survives only for a meta whose bubble this
   tab never rendered, and it is refused outright when the last bubble already
   carries a DIFFERENT `data-message-id`. `attachFeedbackControls` likewise never
   overwrites one: the stamp used to run ahead of its own idempotency return.

The card renders the markdown with `sanitizeHtml(formatWebHtml(md), true)` — the
same pair every bot bubble and the `/jira` preview use, already in the page
bundle, so there is no second markdown pipeline and no server round-trip. The
second argument is not optional: the one-argument form selects the TELEGRAM tag
list and silently flattens every heading, list and table. **Kopier markdown
copies the RAW markdown**, byte for byte, because that is what the Jira editor
converts on paste. **Lagre** POSTs `{}` to `POST /api/jira/draft/:id/save`, which
stamps `saved_at` on a READY row (migration 072; an unfinished or failed row is a
409 — the gate rides the UPDATE, and the route re-reads to tell that apart from
an unknown id's 404) — that column is the only reason «Lagret»
survives a reload, and the card adopts the row the 200 returns rather than
drawing the state optimistically.

A **failed** card renders the row's reader-facing `error`, no Kopier, no Lagre,
and says the retry is another 🧾 click. Drafts no bubble can carry — no message
was ever recorded, or the message is outside the replayed history window — get
ONE thread-level notice linking `/jira?draft=<id>` rather than silence.

**Both card endpoints carry NO CORS headers**, unlike the CORS-open
`GET /api/jira/draft/:id` beside them: migration 070 accepts that a page could
read a draft id it GUESSES, and a thread-keyed listing hands over every id at
once. The save additionally **requires `application/json` (415 otherwise)** — a
body-less or `text/plain` POST is a CORS *simple* request that executes whatever
the response headers say, the same rule `from-thread` lives by.

## Wiki threads in /chat (Discuss v2)

A wiki page's Discuss thread (`threads.kind = 'wiki'`) shows in /chat under its own «Wiki» heading (`thread-manager.ts`); `GET /chat/threads/:userId/:botName` leaves out a closed one (it lives on in /chat's «Earlier discussions» on the page's next thread); a deep link naming one the list leaves out is looked up by id (`GET /chat/threads/:id`, `lookUpLinkedThread`) and joins the client's `threads` unlisted, so /chat still knows its kind, and a closed one opens read-only (box disabled, header «(closed)», `sendMessage` returns), its answers' edit marker drawn as the earlier-discussion note, since no Apply is left for it (`wikiAnswerForThread`, at render; the stored rows are untouched). Every text in `STORED_EDIT_MARKERS` (`src/wiki/discuss-bounds.ts`) is matched: the current marker and the one that named the reader's Discuss tab before Discuss v3 P6, which stored messages keep; on an open thread an old marker is rewritten to the current one. A send on one runs on the Discuss engine (`wiki-mirror.ts`), so the connector selector is hidden on it and `stampConnectorOnThread` never stamps it (`isWikiThread`, `thread-manager.ts`'s `threadKindScript`), and the «Lag Jira-sak» control is not offered. The engine stores such a send with `sent_from = 'chat'` (migration 095; on a trace thread too: it counts where the reader typed). The inspector shows the thread's page in place of Memories, Goals, Tasks and «Skip extractions», none of which reach a wiki turn (`renderWikiThreadContext`, `inspector-panel.ts`). A refused send (409 busy or closed, 403, 400) gives the typed text back and shows the refusal in the thread's one `#chatTransientError` slot, which the `transient_error` event also fills (published by /chat's own refusals, by a failed turn, and by a reader-route refusal (`POST /api/wiki/discuss`) the engine marks `ownThread`: busy or closed, raised after the thread was checked as the requester's own on its bot and page, `publishWikiRefusal`). No other reader-route refusal is mirrored: one raised before that check carries text the request controls (a page path, a user id), and the requester need not own the thread it names. The mirror never creates a conversation. Nothing of it is stored.

**What the reader's Discuss tab had (Discuss v3 P4, `views/components/wiki-thread-bar.ts`; the tab was removed in P6).** For a `kind = 'wiki'` thread, `GET /chat/conversations/:id/messages?thread=` adds `wikiPage` (`{wiki, relPath, traceKey, title}`, the title from the wiki index) and a `turn` (`{id, question, passage}`, the ledger row joined on `user_message_id`, `src/db/wiki-discuss-chat.ts`) on each user message a turn stored; a chat thread's read keeps its old shape exactly. Both are given only when the thread is the conversation's own user's on its bot (`wikiThreadRead`): the messages are already read for that user, and a wiki thread named on someone else's conversation must not name its page. `#chatWikiBar` shows the page, its wiki and «↩ Back to the page»; «Start over» posts to the reader's close route (`POST /api/wiki/discuss/thread/close`) and the thread stays open here read-only, its box and bar saying the page's next question starts a new discussion: /chat cannot open that thread (D14). That note (`wikiClosedNote`) is D14's only once a read has named the wiki writable (`wikiPage.readOnly` false); a read-only wiki gets its own note, and before any read, or after a failed one, a neutral one. It is refused while the thread's own turn runs: the close route answers 409 `busy` by the engine's busy rule (`engine.turnRunning`, `lastDiscussTurnRunning`), and the bar refuses first from the thread's own live state (the read's `wikiPage.turnRunning`, then its live user message and answer; a read stamped before a live message on the thread seeds no `turnRunning`, and the re-read after a live answer seeds it again), never the conversation's `threadStatus`, which a wiki turn never sets. The read also carries `wikiPage.closedAt`: a thread closed in another tab or the reader is drawn read-only on its next read, and a send refused 409 `closed` (the response, or the `transient_error` event's `reason`) turns the view read-only with the D14 note in place of the reader's wording. The reader learns of a /chat Start over on its next send from an open card (409 `closed`): it reads the thread again, closes the card and says the discussion was started over. «Earlier discussions» lists the page's closed threads from the thread read's list-only form (`GET /api/wiki/discuss/thread?closed=1&userId=<the thread's user>`; it stays out of the sidebar list), each opening here through `lookUpLinkedThread`. A user message whose turn's question is `EXPLAIN_QUESTION` (`src/wiki/discuss-bounds.ts`) is drawn as «✨ Explain · «passage»», linking to the reader with `&turn=<id>`, from the joined fields only: the stored text (passage clamped to 200 characters, a blank line, the question) is never parsed. «⌘ Continue in Claude Code» sits under the newest answer the read ties to a turn and names that turn (the turn of the user message before it): a newer turn with no answer yet, running or failed with none stored, is never named. Live messages carry no turn, so a live answer on the active wiki thread re-reads the messages (`refreshWikiTurns`) to move Continue and turn a live Explain bubble into its chip. Neither control has a read-only-wiki list here: the continue route refuses a read-only wiki (403) and the refusal is shown, and closing a thread writes no wiki.

## Common Pitfalls

1. **Snapshot-before-subscribe**: `ws.ts` sends snapshot BEFORE subscribing to avoid missed events during the gap. Both halves are owner-filtered — filtering the live fan-out while shipping an unfiltered snapshot would close nothing, since the snapshot is the larger disclosure of the two.
2. **Status clearing**: Status is cleared in `processor.ts` finally block (not in the say callback) to avoid flickering during multi-chunk responses.
3. **Thread connector resolution**: Thread's connector overrides bot config — always check the full resolution chain when debugging unexpected model usage.
4. **Pending messages**: One-time consumption with 5min TTL — if the chat page doesn't poll in time, the message is lost.

## Index

The headings of `reference/notes.md`. `[trap]` marks a section that records a failure or hazard; an unmarked section can still hold a rule, so search before you edit.

- The page's words, and what role user gets
- An ordinary message that got no 202
- The chat's header, the dots and the link to a trace
- The numbers behind an answer's claims [trap]
- The source panel [trap]
