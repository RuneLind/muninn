# Dashboard Module

## Reading the notes

`src/dashboard/reference/notes.md` holds this folder's detail and is **not loaded automatically**. Rules and traps that apply to one function stay in its section there: ` [trap]` on an index line below sends you to that section before you edit that code.

- **Search it this way, never plain:** `rg -n -o '.{0,120}<term>.{0,120}' src/dashboard/reference/notes.md`. With the Grep tool: `output_mode: content`, `-o`, the same pattern and that path. Lines are long, dozens of them over 500 bytes: plain `rg` prints each whole line (one hit can cost tens of thousands of chars) and plain Grep returns "Omitted long matching line". Keep the window at 120 chars or less. Do not use `grep -o` here: in a Claude Code shell it returns nothing for this pattern and exits 1, which reads as no note.
- **Before editing a file:** search its basename, such as `wiki-routes.ts`, and the functions you are changing: `tools-routes.ts` never hits the leak warning that `disconnectServer` hits.
- **To look up a topic:** find its heading in the index and search a few plain words of it, never the whole heading: parens and brackets are regex metacharacters, and several headings match nothing verbatim. Most of the file sits under `Route Organization`, so most topics are bold lead-ins inside its table rows: search plain words for those too.
- **No hit:** zero hits on a basename means no note under that name, not no rule. Search the file's exported function names, then the index, then the neighbouring module's `notes.md`, or its `CLAUDE.md` where it has none; `rg -l <term> src -g '{CLAUDE,notes}.md'` (or the Grep equivalent) finds which. Many non-test `src/dashboard/routes/*.ts` files have no hit here, and most of those have their notes in another module's file, often `src/wiki`'s.
- **To read a hit's line:** `Read` it whole only under about 5,000 chars: `sed -n '<N>p' src/dashboard/reference/notes.md | wc -c` tells you. 9 lines are longer (line 25 is 68k). `Read` refuses only line 25 and dumps the rest whole, so send a longer line to a scratch file first, from the repo root and with the file's full path. A bare `notes.md` prints a valid path to an empty file and exits 0:

```bash
t=$(mktemp); sed -n '<N>p' src/dashboard/reference/notes.md | fold -s -w 2000 > "$t"; echo "$t"
```

  Then `rg -n -o '.{0,120}<term>.{0,120}' <printed path>` finds the fold line to `Read` with offset and limit; a later Bash call has lost `$t`. Search one word or path: `fold -s` breaks only at spaces, so a phrase can split.
- **History:** `git log --follow -- src/dashboard/reference/notes.md` reaches the old file's commits.

## Rules

- A component exports only the parts it has (`*Styles`, `*Html`, `*Script`); a page imports and concatenates the ones that exist.
- A file the bundled client imports lands in the browser bundle with whatever it uses, and a green build does not prove it runs. Keep it free of npm packages (`postgres` fails the build), of Node builtins other than the bundled `node:path` (`node:fs` builds, then throws when called), of `Bun.*` and `process` (build, then throw when the line runs, at load if top-level; Bun inlines `process.env.NODE_ENV`, and a guarded `globalThis.Bun?.` read does not throw) and of `getLog()` in any reachable code (about 38k chars of logtape). A file on the server side is fine if it is import-safe: `wiki-chat-target.ts` imports `deriveAskThreadTitle` from the dependency-free `src/wiki/ask-chat.ts`. Other examples: `src/wiki/core/wiki-integrate.ts`, `src/jira/wire.ts`.
- A /wiki reader module is safe to import on the server: no top-level `document`, `window` or `localStorage` read, nothing run at load. `bun run dev` loads the whole reader graph into the server for `--watch` (`views/components/wiki-client.ts`); that load is caught, so a module that throws there only logs a warning, and the restart after its fix loads it again.
- Anything that replaces the /wiki article pane's view calls `enterView` (`views/components/wiki-pane-view.ts`): it runs the shell's `leaveView` teardown once and returns the token a late result checks with `viewIsLive` before it paints. Never clear the shown page by hand. A page fetch takes `beginPageEntry(target)` at its start and enters the page view only when its response paints (`enter(relPath)`, or `fail()` for an error). A write's reload goes through `reloadIfLive`, the one rule over that record. From its start the old view's `viewIsLive` is false (a Done write, a late explainer or effort response does nothing); only the Ask answer asks `viewIsShown`, so its stream keeps painting until the page replaces it.
- A route file the `nais` profile registers logs an error as `loggedError(err)`, a text a person wrote as `loggedText(…)` and the path of a call as `loggedPath(…)`: others read that instance's log. A new file goes into `ROUTE_PATHS` (`src/test/error-text-log-scan.ts`); the test sees raw error text, not the other two.
- A view does not import the routes factory: that would be a cycle, which is why the route groups have their own module, `route-groups.ts`.
- A POST+SSE route returns every body check as a plain JSON 400 before `streamSSE` commits a 200: after that, a validation failure can only be an `app_error` no client can tell from a model failure.
- The overview routes `/api/attention`, `/api/agents/overview`, `/api/indexing/overview`, `/api/models/overview` and `/api/sync/status` answer a degraded source through `errors[]`, not a 5xx. The catch is per source, so a throw outside it is still a 5xx: `assembleModelsOverview` itself, `getSyncRepos()`.
- A new plain-JSON wiki write route wraps its whole body, as `POST /api/wiki/remember` and `POST /api/wiki/factcheck/append` do, so an unexpected failure logs and returns 500 JSON. Nothing does that for it: an unwrapped throw answers `500 text/plain`, and the only `app.onError` (`uncaught-route-error.ts`, on `nais`) changes what is logged, not the answer.
- In new code, run `isValidUuid` before a caller's id reaches a uuid-column `WHERE`, which would otherwise 500.
- A document deep link is `/search/document/<collection>/<encodeURIComponent(id)>`: the id segment is always encoded, because real ids carry `/`, spaces, `#` and non-ASCII, and naive interpolation truncates at `#`.
- Text on an `--accent`/`--accent-hover` fill is `var(--on-accent)` or `var(--on-accent-primary)`, never a literal `#fff`: Reading draws dark ink there.
- A page sized against the header writes `calc(100vh - var(--header-h))`: it is the header's real height at every width, and 0 when the header is hidden.
- An SVG takes its theme colours from CSS classes, the house style (`fill: var(--x)` in a rule). No file here writes `var()` in a `fill=` or `stroke=` attribute.

## Traps

- ⚠️ **Hand-written SSE framing:** `stream.writeSSE({event, data})` frames an event itself. Only a hand-written write has to end each event in a double newline (`data: JSON\n\n`); a missing one breaks the stream.
- ⚠️ **A non-200 ends an `EventSource` for good:** it goes to `readyState` 2 and never retries.
- ⚠️ **An undefined CSS token fails silently:** `.wiki-chatopt` once used `var(--bg-elevated, var(--bg-secondary))`, neither defined on `/wiki` then, so the declaration was invalid and the dialog rendered fully transparent. Today on `/wiki`, `--bg-secondary` is still never defined, and `--bg-elevated` is missing under the explicit Light and Dark themes only (`palettes.ts` sets it for the System theme and every palette). Check a token in every theme.
- ⚠️ `views/components/wiki-browser.ts` runs nothing at import: load-time code goes in `boot()`, in its source order (listener order is load-bearing, pinned in `wiki-shell-boot.test.ts`). Its controllers (`wiki-rail-controller.ts`, `wiki-stale-controller.ts`, `wiki-effort-controller.ts`, `wiki-areas-controller.ts` (takes `renderList` through its port), `wiki-menus-controller.ts`, `wiki-ask-controller.ts`, `wiki-article-controller.ts`, `wiki-series-controller.ts`) never import it: shell state and functions reach them through a port (a `*Deps`, the Ask tab's `AskTurnPort`, the article tools' `ArticlePort` or the series editor's `SeriesPort`). A `let` written by exactly one module stays in it and other modules read it through a port getter (shell-owned) or an exported getter (controller-owned); a `let` written by two or more modules lives in `wiki-shell-state.ts`; `const` objects mutated in place (`filters`, `pagesRefresh`) may cross by reference. A module writes a `let` when it assigns it, directly or through an exported setter (`setCurrentName`); a controller command that assigns its own `let` for a caller (`toggleRailFold`, `resetStaleRailPainted`, `staleFollowShownPage`) is the owner writing. A controller imports another directly when that adds no cycle (the ⋯ menus import the rail's accessors); otherwise the shell relays it through the importer's port, as `RailDeps` relays the effort, stale and ⋯ menus controllers' exports, since each of those imports `renderList` from the rail, except the work-map cache, which lives in the DOM-free `wiki-work-map-cache.ts` (its only writer) that the rail and the effort controller both import, with the rail's repaint passed in as a callback; C4's `AskTurnPort.switchConnTab` predates the article controller and stays a shell relay though a direct import would add no cycle. The section bar (`wiki-section-bar.ts`) is no controller: the shell calls its `mountSectionBar` once per article render, and it imports only `wiki-hash-target.ts`.

## Index

` [trap]` marks a section that records a failure or hazard; an unmarked section can still hold a rule, so search before you edit.

- File Overview [trap]
- Route Organization [trap]
- View System
- Component Pattern
- Shared Infrastructure [trap]
- Pages
- Real-Time Updates
- SSE Endpoints (sse-routes.ts)
- Agent Status (`src/observability/agent-status.ts`) [trap]
- Activity Log (`src/observability/activity-log.ts`)
- MCP Debug Client (`src/ai/mcp-tool-caller.ts`)
- Common Pitfalls [trap]
- The `Jira composer` entry from the root `CLAUDE.md` module table [trap]
- Corrective Retrieval (Path D, in huginn) — from the root `CLAUDE.md`
- Mermaid in the reader (`wiki-mermaid.ts`, `mermaid-theme.ts`, `scroll-stop.ts`) [trap]
- Section bar (`wiki-section-bar.ts`) [trap]
- What's new — batch mode (`digest.ts`, `digest-changed-pages.ts`, `.wiki-reader.json` `whatsNew`) [trap]
- Ask Claude Code (`wiki-discuss-handoff.ts`, `wiki-discuss-text.ts`) [trap]
- Discuss turns and the page card (`wiki-discuss-tab.ts`, `wiki-discuss-state.ts`, `wiki-discuss-tab-view.ts`) [trap]
- Selection menu (`wiki-selection-menu.ts`, `wiki-selection-menu-model.ts`) [trap]
- Quiet header (`wiki-quiet-header.ts`, `src/format/quiet-header.ts`)
- The search box on a wiki's first page (`wiki-start-box.ts`, `src/wiki/start-search.ts`) [trap]
- The side panel on a wiki's first page (`wiki-start-side.ts`, `src/wiki/open-notes.ts`) [trap]
- The frame's language (`wiki-frame-words.ts`, `wiki-reader-language.ts`) [trap]
- The page for a day (`day-bot.ts`, `views/day-page.ts`, `src/today/day.ts`) [trap]
- The header and its menu (`site-nav.ts`) [trap]
- The number strip, the marks and the page title (`summary-tiles.ts`, `status-chips.ts`, `shared-styles.ts`)
- A page on a phone (`shared-styles.ts`, `traces-list.ts`, `logs-page.ts`, `agents-page.ts`) [trap]
- What is new in a summary (`summaries-new.ts`, `sum-new-*.ts`) [trap]
