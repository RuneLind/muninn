/**
 * Every TCP port the e2e suite binds, in one place.
 *
 * Playwright runs SPEC FILES in parallel across workers, and most specs in this
 * directory boot their own muninn on a hardcoded port. Two files picked 3042 —
 * `plans-write` for its read-only instance and `wiki-start-cards` for its only
 * one — so under parallelism whichever bound first won and the loser's server
 * died on `EADDRINUSE`. The symptom was NOT a bind error: the surviving server
 * answers on that port with a DIFFERENT wiki registered, so the loser's specs
 * either read an empty page list (`.wiki-list-item` count 0, expected 2) or hit
 * `ERR_CONNECTION_REFUSED` once the winner's `afterAll` killed it. Which spec
 * lost depended on worker scheduling, so it read as a flake and passed in
 * isolation both ways.
 *
 * A spec must import its port from here rather than writing a literal —
 * `ports.test.ts` fails on a duplicate value AND on a bare port literal left in
 * a spec, which is what makes the collision impossible to reintroduce silently.
 */

/** Not ours to bind, and not available to a spec:
 *  - 3010 is `bun run dev`, the developer's real instance;
 *  - 3011 is the shared server in `playwright.config.ts` (`reuseExistingServer`);
 *  - 3013 is `bun run preview:role`'s default (`scripts/preview-role.ts`);
 *  - 9180/9190 are the hivemind + research MCP servers a spawned muninn tries to
 *    open and warns about when they are taken. */
export const RESERVED_PORTS = [3010, 3011, 3013, 9180, 9190] as const;

/**
 * One entry per port a spec binds. Names are `<spec-file>`, plus a suffix when a
 * spec boots more than one process.
 */
export const E2E_PORTS = {
  "wiki-integrate": 3021,
  "wiki-factcheck-reader": 3022,
  "wiki-status-facet": 3023,
  "wiki-refresh": 3024,
  "wiki-chat-dialog": 3025,
  "wiki-claim-retry": 3026,
  "wiki-share": 3027,
  "summaries-share": 3028,
  "summaries-share/huginn": 3029,
  "summaries-delete": 3046,
  "summaries-delete/huginn": 3047,
  "wiki-start-cards": 3030,
  "ws-scope": 3031,
  // Two instances, one spec: MUNINN_LOCAL_ROLE is a per-PROCESS setting, so the
  // admin and `user` halves of the zone acceptance cannot share a server.
  "auth-zones/admin": 3032,
  "auth-zones/user": 3033,
  // MUNINN_AUTH=entra, plus the stub Texas introspection endpoint it points at
  // (an in-process Bun.serve in the spec, not a muninn).
  "entra-identity": 3034,
  "entra-identity/texas": 3035,
  "wiki-code-highlight": 3036,
  // JIRA_BOT is pinned to the tracked bot so the Jira draft card renders at all —
  // a per-PROCESS setting, so this spec cannot share the config's 3011 server.
  "chat-card-fences": 3037,
  // A failed chat turn after a reload, against a scripted model service.
  "chat-turn-failure": 3449,
  // Two wikis, ONE process: the second is registered read-only, so the same
  // server proves the copy-path button stays live where its egress neighbours
  // are dimmed.
  "wiki-copy-path": 3038,
  "wiki-rail-width": 3039,
  "wiki-pane-toggles": 3048,
  // Two wikis, ONE process: the pins key is per wiki, and a spec with one root
  // cannot tell a per-wiki key from a global one.
  "wiki-rail-pins": 3040,
  // Two wikis, ONE process: a git-backed one whose commits are BACKDATED (the
  // Activity ranking reads git creation/touch dates) and a plain one carrying a
  // `.wiki-reader.json` `activity` override, which is only provable against a
  // wiki whose row count differs from the default.
  "wiki-rail-activity": 3057,
  // Two wikis, ONE process: "remember the last wiki" is only provable when a
  // bare /wiki can land on a wiki OTHER than the one the server defaults to.
  "wiki-home": 3044,
  // Two wikis, ONE process: the Project facet is a per-wiki PRESENCE gate over a
  // `.wiki-reader.json` declaration, so proving it needs a declaring wiki and a
  // non-declaring one reachable from the same reader build.
  "wiki-project-facet": 3045,
  // `<Embed src>`: a markdown page carrying a same-stem `.html` the index drops.
  "wiki-embed": 3051,
  // The /summaries URL field, end to end. ONE fake `node:http` server plays
  // BOTH halves the capture talks to — Vimeo's oEmbed endpoint
  // (`VIMEO_OEMBED_BASE`) and huginn (`KNOWLEDGE_API_URL`) — plus the
  // OpenAI-compatible endpoint the spec's own summarizer bot is pointed at, so
  // the summarize step spends no model call. Different paths, one port.
  "summaries-vimeo": 3049,
  "summaries-vimeo/fake": 3050,
  // The chat page's own sanitizer + formatter, driven in-page: a `<Fold>` must
  // survive `sanitizeHtml` with its `open` attribute and its classes.
  "chat-fold": 3052,
  // A temp wiki carrying folds, in the reader.
  "wiki-fold": 3053,
  // The rail's ATTACHMENT groups: a page with two prototypes, a same-stem `.html`
  // twin and a superseded sibling, so the chip, the fold, the count and the
  // flatten-under-a-query rule are all driven against one wiki.
  "wiki-rail-attachments": 3060,
  // The rail's FAMILY and MONTH groups: one temp wiki holding a ten-page stem
  // family (one of them superseded, so the roll-up has both words), a two-page
  // prefix that must NOT fold, and a dated archive spanning two months — the
  // toggle, the roll-up, the forced-open family and the month default all drive
  // against the one fixture.
  "wiki-rail-families": 3061,
  // The rail's SERIES fold: one temp wiki holding a four-member series spread
  // over `plans/`, `blogs/` and a stem family, one of whose members the series
  // claims — so the fold, the roll-up, the `N of M shown` census, the ghost row
  // a pinned member leaves and the family that dissolves around it all drive
  // against the one fixture.
  "wiki-rail-series": 3062,
  // The Connections panel's RELATED WORK block: one temp wiki holding all three
  // sources (a citer, a cited page, a PR-sharing page) plus the two pages that
  // must NOT appear — a hub linked from 26 fillers and a digest naming 16 PR
  // refs — so the block, the why lines, the order and both cuts drive against
  // one fixture.
  "wiki-related-work": 3063,
  // `/summaries/prompts`, against a throwaway `claude-cli` bot under
  // MUNINN_BOTS_DIR (the connector decides which kinds are offered, and only a
  // Claude one is offered `deep`). The server is restarted mid-file, because a
  // per-bot `captureSummary.<id>.md` is read at bot DISCOVERY.
  "summaries-prompts": 3054,
  "agents-recent-durable": 3107,
  "traces-failed": 3455,
  "agents-ledger": 3456,
  // Not bound by anything — the opposite, the `plans-write/dead-ledger` idiom.
  // The spec points KNOWLEDGE_API_URL here so a page that reached for huginn
  // would fail loudly instead of quietly answering off the developer's own
  // instance on 8321. Registered so a future spec cannot bind it and turn that
  // guarantee into a live call.
  "summaries-prompts/dead-huginn": 8798,
  // The doc panel's ↻ Re-run menu, end to end. ONE fake `node:http` server plays
  // BOTH halves again: huginn (KNOWLEDGE_API_URL — including `?raw=1`, which is
  // the whole point: the re-run reads the SOURCE FILE, not the cleaned JSON) and
  // the OpenAI-compatible endpoint the spec's throwaway summarizer bot is
  // pointed at, so the re-summarize spends no model call.
  "summaries-rerun": 3055,
  "summaries-rerun/fake": 3056,
  // The article paste form keeps a pasted page's hrefs into the stored Links
  // section. ONE fake plays huginn's article ingest and the OpenAI-compatible
  // endpoint the throwaway summarizer bot is pointed at (the re-run shape).
  "summaries-paste-links": 3168,
  "summaries-paste-links/fake": 3169,
  // 🔎 Find links: the real options, candidates, search and save routes on a
  // muninn booted through `e2e/find-links-boot.ts` (model calls and page
  // fetches canned in-process), against a fake huginn.
  "summaries-find-links": 3170,
  "summaries-find-links/huginn": 3171,
  // ▶ Find on YouTube: the real discover route on a muninn booted through
  // `e2e/youtube-discover-boot.ts` (model calls and yt-dlp search canned
  // in-process), against a fake huginn that also records the Summarize POST.
  "summaries-youtube-discover": 3246,
  "summaries-youtube-discover/huginn": 3247,
  // Reading themes: the palette picker, the no-flash init and mermaid under a
  // palette, on a muninn with a temp `WIKI_EXTRA` wiki.
  "theme-palettes": 3172,
  // The reader's STALE tab (stale check PR 2a): a temp git wiki, a throwaway
  // bot whose Haiku router is pointed at a fake Anthropic Messages API, and a
  // second, read-only instance on which the tab must be hidden (D25).
  "wiki-stale-tab": 3173,
  "wiki-stale-tab/readonly": 3174,
  "wiki-stale-tab/fake": 3175,
  // The Stale check's counts everywhere (PR 2b): the rail badge, the article
  // pill, the marks and the home on a temp git wiki, and a read-only instance
  // on which none of them shows (D25).
  "wiki-stale-counts": 3176,
  "wiki-stale-counts/readonly": 3177,
  // The Stale check's fix paths (PR 3): Apply, Send to Gardener, the Stale
  // check card's Accept and Dismiss, the ⧗ states, on a temp git wiki; a
  // read-only instance on which Apply and Send are absent (D25), and a dead
  // knowledge API so the post-write reindex is best effort.
  "wiki-stale-fix": 3178,
  "wiki-stale-fix/readonly": 3179,
  "wiki-stale-fix/dead-huginn": 3180,
  // The reader's provenance strip and the chain it opens, end to end. ONE fake
  // `node:http` server plays claude-usage's `GET /api/sessions-by-id` and
  // `GET /api/merges` — pricing one of the fixture's two sessions and OMITTING
  // the other, which is the only way to drive the `missing` bare row and the
  // "over M of N" cost line against a real browser, and refusing the merges call
  // for one page's session so the footer degrade has a real page open behind it.
  // The muninn also gets a `CLAUDE_USAGE_PUBLIC_URL` the ↗ links are built from;
  // nothing binds that host, and nothing needs to.
  "wiki-provenance": 3058,
  "wiki-provenance/ledger": 3059,
  // Lint check 8 end to end: the findings, the proposal rows, the group card and
  // the file bytes an Accept writes. No fake services — the wiki is a temp dir
  // and the rows go into the test database.
  "wiki-lint-proposals": 3064,
  // Registered so nothing binds it: the lint spec points KNOWLEDGE_API_URL here
  // BECAUSE nothing answers. A post-apply reindex must be best-effort, and a
  // future spec binding this number would quietly turn that into a live call.
  "wiki-lint-proposals/dead-huginn": 8797,
  // The SERIES EDITOR, acceptance 11: a writable muninn over a temp wiki plus a
  // second one in `MUNINN_WIKI_READONLY=1` over its own copy, so "the menu is
  // absent and the POST 403s" is asserted against a real read-only instance
  // rather than a flag flipped in the page.
  "wiki-series-editor": 3065,
  "wiki-series-editor/readonly": 3066,
  // The WORKED-on axis end to end: the sort mode, the row's date chip, the
  // Series section's order and all three ledger degrades. ONE muninn over six
  // temp wikis, and ONE fake `node:http` claude-usage answering a different
  // `/api/files?summary=1` per wiki root — which is how three distinct degrades
  // (500, over-cap body, the un-upgraded raw row form) are driven in one boot.
  "wiki-worked-recency": 3067,
  "wiki-worked-recency/ledger": 3068,
  // The worked-on SUBSTITUTION inside the rail's Activity ranking and the
  // per-wiki `workedGate` in front of it: ONE muninn over four temp wikis whose
  // pages are identical and whose ledger coverage is not, and ONE fake
  // claude-usage answering per root.
  "wiki-activity-worked": 3069,
  "wiki-activity-worked/ledger": 3070,
  // Work threads (plan `muninn-wiki-work-threads`, PR 5): ONE muninn over a
  // wiki whose fake ledger answers the sessions form and one whose ledger 404s
  // it (D11), and ONE fake claude-usage.
  "wiki-rail-threads": 3151,
  "wiki-rail-threads/ledger": 3152,
  // Grouped work threads (plan `muninn-wiki-work-thread-grouping`, PR 3): ONE
  // muninn over a wiki whose fake ledger's sessions form groups, a read-only
  // copy, and a wiki whose ledger 404s the form; ONE fake claude-usage.
  "wiki-rail-thread-groups": 3153,
  "wiki-rail-thread-groups/ledger": 3154,
  // Work-thread boundaries (plan `muninn-wiki-work-thread-grouping`, PR 4):
  // ONE muninn over writable and read-only synthetic wikis, ONE fake claude-usage.
  "wiki-rail-thread-boundaries": 3155,
  "wiki-rail-thread-boundaries/ledger": 3156,
  // The Pick up strip and the age chip (plan `muninn-wiki-pick-up`, PR 3):
  // ONE muninn over a synthetic wiki whose fake ledger's sessions form draws a
  // group past three children and a thread past the five-card cap; ONE fake
  // claude-usage.
  "wiki-rail-pick-up": 3166,
  "wiki-rail-pick-up/ledger": 3167,
  // The decision chain view and PR strip: ONE muninn over a synthetic plan wiki.
  "wiki-decision-views": 3157,
  // StatusRows view="tiles": ONE muninn over a synthetic plan wiki.
  // <Chart> views: ONE muninn over a synthetic plan wiki.
  "wiki-chart": 3159,
  // <RuleTree> view: ONE muninn over a synthetic plan wiki.
  "wiki-rule-tree": 3160,
  // Glossary marks, CaseBoard dots and timeline lanes: ONE muninn over a synthetic plan wiki.
  "wiki-polish": 3161,
  "wiki-case-limit": 3482,
  // <Diagram> views: ONE muninn over a synthetic wiki with two archify-shaped files.
  "wiki-diagram": 3162,
  // <Steps> controls: ONE muninn over a synthetic wiki with two archify-shaped lifecycles.
  "wiki-steps": 3163,
  // <SystemMap> view: ONE muninn over a synthetic wiki with repos pages and one hub page.
  "wiki-system-map": 3164,
  // «Walk me through»: ONE muninn over two synthetic wikis, one of them read-only.
  "wiki-walkthrough": 3165,
  // The Your work card (plan `muninn-wiki-work-map`, P2), split in three files
  // by topic: each boots ONE muninn over the synthetic wikis
  // `wiki-work-card-fixture.ts` seeds.
  "wiki-work-card-slot": 3190,
  "wiki-work-card-board": 3197,
  "wiki-work-card-strip": 3198,
  // The effort page (work map P3): ONE muninn over a seeded-map wiki and a
  // no-map wiki.
  "wiki-effort-page": 3191,
  // Tracker links: two temp wikis in ONE process — one declaring a `trackers`
  // block (pills, the widened Jira facet) and one that does not, which must
  // render today's stamped-only facet and no pills.
  "wiki-tracker-links": 3071,
  // Connections + Link: one muninn over a tracker wiki, a no-tracker wiki and a
  // read-only one, plus ONE stub playing both huginn's issue listing and
  // claude-usage's `/api/jira`.
  "wiki-tracker-connections": 3072,
  "wiki-tracker-connections/stub": 3073,
  // Graph mode: one muninn over a tracker wiki and a no-tracker wiki, plus ONE
  // stub playing huginn's issue listing and claude-usage's sessions and merges
  // routes, counting every ledger call.
  "wiki-tracker-graph": 3074,
  "wiki-tracker-graph/stub": 3075,
  // The issue board: a tracker wiki and a no-tracker wiki, plus ONE stub
  // playing huginn's issue listing and claude-usage's `/api/jira/keys`,
  // switchable to a 404 mid-spec.
  "wiki-tracker-board": 3076,
  "wiki-tracker-board/stub": 3077,
  // The GCS bucket mirror: one muninn polling an in-process fake GCS JSON API
  // into a read-only wiki root under the OS temp dir.
  "wiki-bucket-mirror": 3092,
  "wiki-bucket-mirror/gcs": 3093,
  // Report blocks: Fold summary=, Callout resolved=, Historic and line-ref
  // chips over one temp wiki.
  "wiki-report-blocks": 3094,
  // NextMoves: the lane grid, the header pills and the lane ages over a temp
  // wiki registered as `mimir`, so the same process serves the /plans board's
  // Waiting on you toggle and the /wiki ✋ chip.
  "wiki-next-moves": 3095,
  // Not bound: the spec's dead claude-usage, so the board renders no money.
  "wiki-next-moves/dead-ledger": 8794,
  // Query cards: a CSV beside the page, header sorting, and the containment
  // refusals (`../` and a symlink out of the temp wiki root).
  "wiki-query": 3096,
  // CaseBoard, DeltaTable and the Query explorer over a temp wiki.
  "wiki-caseboard": 3097,
  // <Tldr>, <Timeline>, <DecisionLog> and <RunChecklist> over a temp wiki.
  "wiki-genre-blocks": 3098,
  // In-page references (bare ids, quoted titles, fragment links), the peek
  // card and Back, over a temp wiki.
  "wiki-ref-links": 3099,
  // The gardener strip's error note: one muninn over a throwaway bot with a
  // seeded wiki-gardener watcher; the verb POSTs reach it unmodified or with
  // their content type stripped.
  "gardener-backlog-error": 3078,
  // Not bound: the spec points `KNOWLEDGE_API_URL` here so no backlog GET
  // reaches a live huginn.
  "gardener-backlog-error/dead-huginn": 8796,
  // `MUNINN_AUTH=off`'s origin guard, driven by the real YouTube extension
  // loaded unpacked, plus a stub on a second port serving the cross-site page.
  "extension-origin": 3079,
  "extension-origin/page": 3080,
  // Retired (culled) pages in the reader: one muninn over two temp wikis, one
  // on the English defaults and one carrying Norwegian `cullLabels`.
  "wiki-retired": 3081,
  // The same spec's in-process huginn stub: one similarity graph, so the
  // Atlas's semantic cluster rail has a retired member to hide.
  "wiki-retired/huginn": 3082,
  // The rail following the open page, and the ⌖ Show in list control.
  "wiki-rail-reveal": 3083,
  // The Shelf's 10-newest window and its Show more / Show all footer.
  "summaries-shelf-paging": 3084,
  "summaries-shelf-paging/huginn": 3085,
  // The doc panel's reader: the Latest rail (and, later, the header and cards).
  "summaries-reader": 3086,
  "summaries-reader/huginn": 3087,
  // MUNINN_PROFILE=nais + MUNINN_AUTH=local at role `user`: the wiki read slice
  // as a team member sees it on the pod.
  "wiki-nais-read": 3088,
  // The same spec's second muninn: nais at role `admin`, for the zone rows.
  "wiki-nais-read/admin": 3089,
  // Not bound by anything: the nais reader's `KNOWLEDGE_API_URL` points here so
  // the provenance/graph huginn legs meet a closed port, never a live huginn.
  "wiki-nais-read/dead-huginn": 8795,
  // Not bound by anything: the same spec's `CLAUDE_USAGE_URL`, so a leg that
  // should not exist on nais meets a closed port, never a live ledger.
  "wiki-nais-read/dead-ledger": 8791,
  // ⇪ Felles: one muninn, an allowlisted wiki and one that is not.
  "wiki-felles-publish": 3100,
  // The find palette: one muninn over a temp wiki.
  "wiki-find": 3101,
  // Not bound by anything: the palette spec's huginn and claude-usage, so its
  // Everywhere section can never reach a live service on this machine.
  "wiki-find/dead-huginn": 8793,
  "wiki-find/dead-ledger": 8792,
  // The palette's Everywhere section: one muninn, plus in-process stubs for
  // huginn and claude-usage.
  "wiki-find-everywhere": 3102,
  "wiki-find-everywhere/huginn": 3103,
  "wiki-find-everywhere/ledger": 3104,
  // The doc panel's ✓ Fact check section and the rail's fact-check badge.
  "summaries-factcheck": 3105,
  "summaries-factcheck/huginn": 3106,
  // 3120 rather than the next free 31xx: parallel lanes are adding specs.
  "gardener-factcheck-flag": 3120,
  "gardener-factcheck-flag/fake": 8780,
  // ➕ Add / ✎ Integrate write-back: one muninn, one in-process huginn + LLM stub.
  // 3125 rather than the next free 31xx: parallel lanes are adding specs.
  "summaries-factcheck-writeback": 3125,
  "summaries-factcheck-writeback/huginn": 3126,
  // The <Question> answer card in the reader: one muninn over two temp wikis.
  // 3130 rather than the next free 31xx: the answer-card PRs add specs too.
  "wiki-question-card": 3130,
  // The answer store's API (answer cards PR 2): one muninn with an owner, one without.
  "wiki-answers": 3131,
  "wiki-answers/no-owner": 3132,
  // The answer card's composer, edit and log (answer cards PR 3).
  "wiki-answer-card": 3133,
  "wiki-question-table": 3458,
  "wiki-question-package": 3459,
  "wiki-package-visit": 3481,
  "wiki-story": 3460,
  "wiki-try-rule": 3480,
  // The answer export button (answer cards PR 4): auth off, and nais at role `user`.
  "wiki-answer-export": 3134,
  "wiki-answer-export/user": 3135,
  // Answers on the pod (answer cards PR 5): entra + nais with a stub Texas and
  // a stub scanner, plus a second muninn with no scanner configured.
  "wiki-answers-nais": 3136,
  "wiki-answers-nais/no-scanner": 3137,
  "wiki-answers-nais/texas": 3138,
  // Three wikis in one process: the instance default, the file default and no
  // default side by side.
  "wiki-lens": 3139,
  // The top of a report page (reader lenses PR 2): <More>, <StatusRows> and
  // a DecisionLog item's first sentence in Overview.
  "wiki-readable-top": 3140,
  // The «Oppfølging» block's viewer roles (reader lenses PR 3, D30) with auth
  // off (owner in a group) and in local mode (no role).
  "wiki-oppfolging-roles": 3141,
  "wiki-oppfolging-roles/local": 3142,
  // `bun run preview:role`'s env (`MUNINN_LOCAL_IDENT` in a group).
  "wiki-oppfolging-roles/preview": 3143,
  // Overview's compact DecisionLog and CaseBoard rows (reader lenses PR 10, D41, D42).
  "wiki-compact-lists": 3144,
  // "New since last read" (reader lenses PR 4, D20, acceptance 8).
  "wiki-new-since": 3145,
  // The Agent lens (reader lenses PR 5): a stub plan-card, no PLAN_CARD_BIN,
  // the real plan-card, and the nais profile at role user and admin.
  "wiki-agent-lens": 3146,
  "wiki-agent-lens/unset": 3147,
  "wiki-agent-lens/real": 3148,
  "wiki-agent-lens/nais-user": 3149,
  "wiki-agent-lens/nais-admin": 3150,
  // Work map P4: the rail's effort folds, over a seeded map, with a fake
  // claude-usage so Work threads and Pick up are on screen too.
  "wiki-rail-efforts": 3192,
  "wiki-rail-efforts/ledger": 3193,
  // Theme map P2: the What you're following card and the rail's theme folds,
  // over a seeded themes map.
  "wiki-theme-card": 3194,
  // Rail tabs PR 1: Efforts, Latest and Earlier in effort mode, over a seeded
  // map, a themes map and a no-map wiki with a fake claude-usage for Pick up.
  "wiki-rail-tabs": 3300,
  "wiki-rail-tabs/ledger": 3301,
  // Theme map P3: the theme page (`?effort=<id>` on a themes map).
  "wiki-theme-page": 3195,
  // Decision inbox P3a: the Decisions section on the Your work card.
  "wiki-decision-inbox": 3196,
  // Decision triage visibility PR 3: Run now on a server whose pass is on, model off.
  "wiki-decision-run-now": 3199,
  // The Your work card's tab row and Sync tab (status-loop PR 2): its own muninn, the status run on with a stub script.
  "wiki-work-card-sync": 3430,
  // The Your work card's Status tab (status-loop PR 3): its own muninn with a stored sweep result in a temp HOME.
  "wiki-work-card-status": 3431,
  // The Your work card's Respond tab (status-loop PR 4): its own muninn with a stored sweep result in a temp HOME and answers in the test database.
  "wiki-work-card-respond": 3432,
  // A Status row's «Ask» (status-loop PR 5): Discuss on the plan page with the row's facts; a stored sweep in a temp HOME, the fake Messages API.
  "wiki-status-ask": 3433,
  // Its read-only instance (MUNINN_WIKI_READONLY): Ask still shows, since Discuss runs there.
  "wiki-status-ask/readonly": 3434,
  // The quiet header (A): the top bar's «Mer», the status line and «Om siden».
  "wiki-quiet-header": 3261,
  // Answer first (reader calm PR 2): «Oppfølging» under the summary box; no body reading width (D25).
  "wiki-answer-first": 3262,
  // Overview's letters and width, against All, the chat's panel and an exported file.
  "wiki-larger-letters": 3516,
  // Page header PR 3: the effort card and the series card in All, on a seeded work map.
  "wiki-head-card": 3263,
  // Effort line PR 1: the ARBEIDET line, its fold per lens, its cost, the cards' words on a no and an en wiki.
  "wiki-effort-line": 3424,
  // Effort line PR 2: the <PageChain> path and «Hva som er bestemt» on a no wiki.
  "wiki-page-chain": 3425,
  // Fag wiki areas P4: the rail's Areas section and ?area= on a seeded areas map, beside a work wiki.
  "wiki-areas": 3426,
  // The fag quiz (plan muninn-fag-quiz, P1): `bun run preview:role`'s env with a quiz bank, as a fag member and as a colleague in no group.
  "wiki-quiz/fag": 3440,
  "wiki-quiz/none": 3441,
  // A colleague's first minute on the pod: muninn, its stub Texas, the stub model API and the login proxy in front.
  "pod-first-minute": 3450,
  "pod-first-minute/texas": 3451,
  "pod-first-minute/model": 3452,
  "pod-first-minute/proxy": 3453,
  // Mermaid in the reader's palette, readable size and the ⤢ full-window view.
  "wiki-mermaid-readable": 3417,
  // Wiki render richer PR 2: selection text and ref nouns over the reader shapes.
  "wiki-reader-shapes": 3200,
  // Wiki render richer PR 3: before → after chips and the section bar.
  "wiki-section-bar": 3240,
  // Issue #623: the reader at phone and tablet widths.
  "wiki-phone-width": 3241,
  // Done on a `you`-lane step: preview, remove, the next Done, the stale refusal.
  "wiki-step-done": 3242,
  // The owner-step check chips beside Done: env and migration probes on a spawned muninn.
  "wiki-step-checks": 3244,
  "wiki-step-checks/readonly": 3245,
  // Living facts PR 4: cross-page ids (`D9 i [[page]]`) over a two-page wiki.
  "wiki-cross-refs": 3250,
  // Living facts PR 3b: live chips over three synthetic wikis.
  "wiki-live-facts": 3251,
  // Discuss P1: «Ask Claude Code» copies a prompt; a read-only wiki and an opted-out one beside it.
  "wiki-discuss-handoff": 3252,
  // Discuss v3 P6: the page card, «Ask here» in a card and the Explained rows that took the Discuss tab's place, against a claude-sdk bot on the fake Messages API; a read-only wiki beside it.
  "wiki-discuss-page-card": 3253,
  // Discuss P4: the proposed edit's diff card and Apply, on a git wiki with no remote.
  "wiki-discuss-apply": 3254,
  // Discuss v2 PR 4: the pane on the page's thread, a follow-up, Edit → Apply, pop out to /chat.
  "wiki-discuss-thread": 3256,
  // Discuss v2 PR 5: the selection menu's bar, right-click menu and inline cards.
  "wiki-selection-menu": 3257,
  // A RunChecklist step and a Fold by their own anchors: a fresh load, an in-page link, a link from another page.
  "wiki-step-anchors": 3258,
  // Discuss v2 PR 6: key marks beside a fact chip, the hover peek, the Trace view and its thread.
  "wiki-trace": 3259,
  // Discuss pane room PR 1: the right pane's drag handle, answer lists in the pane, the Trace follow-up box.
  "wiki-pane-room": 3418,
  // Discuss v3 P2: an inline card's follow-ups (origin, stored passage), against a claude-sdk bot on the fake Messages API.
  "wiki-discuss-follow-up": 3419,
  // Discuss v3 P5: the Explained tab, ✨ marks and an open card back after a browser reload.
  "wiki-discuss-explained": 3420,
  // Cross-wiki links: a path to another wiki's page and the twin chip, on the full surface and on the pod's read slice.
  "wiki-cross-wiki": 3421,
  "wiki-cross-wiki/slice-one": 3422,
  "wiki-cross-wiki/slice-both": 3423,
  // F26: a hostile <Question id> in the reader, with a glossary term after it.
  "wiki-reader-html-gate": 3255,
  // Architecture review B6: an Ask stream (a stubbed EventSource) while the reader opens a stored turn.
  "wiki-ask-pane-view": 3277,
  "plans-write": 3041,
  "plans-write/readonly": 3042,
  "plans-write/no-queue": 3043,
  // Not bound by anything — the opposite. `plans-write` points `CLAUDE_USAGE_URL`
  // here BECAUSE nothing answers: a dead ledger is the state its assertions are
  // written against. It is registered so the number is reserved against a future
  // spec binding it, which would quietly turn those assertions into a live-ledger
  // run.
  "plans-write/dead-ledger": 8799,
  "gardener-batch": 3243,
  // Not bound: approve's reindex points here so it fails fast on a refused connect.
  "gardener-batch/dead-huginn": 8800,
  "chat-catch-up": 3462,
  // The search box of a wiki's first page, on the pod's profile, and its stand-in model.
  "wiki-ask-box": 3476,
  "wiki-ask-box/fake": 3477,
  // The side panel of a wiki's first page: for the group `fag`, and for three others in turn.
  "wiki-start-side": 3478,
  "wiki-start-side/others": 3479,
  // The same with nobody logging in.
  "wiki-ask-box/off": 3488,
  "chat-answer-text": 3471,
  "chat-answer-sources": 3472,
  // The model service of that spec.
  "chat-answer-sources/fake": 3473,
  "chat-source-panel": 3474,
  // The same chat on the shared instance, for a teammate.
  "chat-source-panel/nais": 3487,
  // The model service of that spec.
  "chat-source-panel/fake": 3475,
  "chat-steps-and-header": 3490,
  // The same chat on the shared instance, for an admin and for a teammate.
  "chat-steps-and-header/nais": 3491,
  // The model service of that spec.
  "chat-steps-and-header/fake": 3492,
  "search-slides": 3497,
  "search-slides/huginn": 3494,
  "slide-viewer": 3495,
  "slide-viewer/huginn": 3496,
  "gardener-shelf": 3454,
  "gardener-shelf/fake": 8801,
  // The numbers and the Activity list of the status page.
  "home-counts": 3489,
  // The first page, which shows a day, with a bot, a wiki, slides and rows of its own.
  "day-page": 3493,
  // The words around a Norwegian and an English wiki, for a teammate.
  "wiki-norwegian-frame": 3470,
  // The owner's English tools on a Norwegian wiki.
  "wiki-norwegian-tools": 3483,
  // `/usage` as the shared instance serves it, for an admin and a teammate, and its login service.
  "usage-page": 3500,
  "usage-page/texas": 3501,
  // The find box on every page but the reader, over two wikis.
  "find-box": 3520,
  "find-box/dead-huginn": 8811,
  "find-box/dead-ledger": 8812,
  // The chat with no login and in English, then for a teammate on the shared instance, and the model service.
  "chat-ordinary-user": 3511,
  "chat-ordinary-user/nais": 3512,
  "chat-ordinary-user/fake": 3513,
  // A proxy in front of the first, which resets and cuts connections.
  "chat-ordinary-user/proxy": 3514,
  // The map of a wiki's pages, and an instance whose first wiki has none.
  "wiki-page-map": 3521,
  "wiki-page-map/bare": 3522,
  // The same map: every press on it, and random walks.
  "wiki-page-map-use": 3524,
  // The header where the first wiki has a map.
  "site-nav/map": 3523,
  // The plans that stand still on the plan board, and a made-up ledger that answers in each of its states.
  "plans-still": 3530,
  "plans-still/ledger": 8815,
  // What is new in each summary on `/summaries`, with a bot of its own, and its huginn.
  "summaries-new": 3535,
  "summaries-new/huginn": 8816,
} as const;

export type E2ePortName = keyof typeof E2E_PORTS;

/** The port for one spec process. A typo'd name is a compile error, not a
 *  silently-shared default. */
export function e2ePort(name: E2ePortName): number {
  return E2E_PORTS[name];
}
