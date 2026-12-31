/**
 * The instance-profile env names a TEST must never inherit from the developer's
 * `.env` — the single list behind both hermetic harnesses.
 *
 * Bun auto-loads `.env` for every `bun` invocation. That is correct for
 * `bun run start`, and wrong for anything that asserts behaviour: these flags
 * describe WHICH INSTANCE this is, so a suite that inherits them is green on the
 * machine it was written on and red on the other one. It has now bitten twice —
 * `MUNINN_WIKI_READONLY=1` on the Mac mini turned 45 `bun test` cases red (the
 * reason `preload.ts` exists), and the same flag reaching a Playwright-spawned
 * muninn turned the e2e suite red there while the laptop stayed green.
 *
 * TWO consumers, two application modes, ONE list:
 *   - `src/test/preload.ts` DELETES them from this process (`bun test`);
 *   - `e2e/e2e-env.ts` assigns them `""` in the env of every muninn Playwright
 *     spawns. A delete does NOT work there: the child re-reads `.env` itself, so
 *     the absence of a name is exactly what makes Bun fall back to the dotenv
 *     line. Only an explicit empty-string assignment beats it (the same rule
 *     `blank-bot-tokens.ts` documents for platform tokens).
 *
 * Adding a flag here costs no coverage as long as the tests that DO exercise it
 * set it themselves — which is the existing convention: the wiki-readonly tests
 * drive `__setWikiReadonlyForTest`, the auth tests pass an explicit env record to
 * `resolveAuthConfig(env)`, and the sync tests build their own repos and set
 * `SYNC_REPOS` per case.
 */

/** `MUNINN_WIKI_READONLY` — the INSTANCE write switch (the mini is the
 *  non-write-owner and carries it). It is read through the wiki seams' default
 *  `isWikiReadonly()`, so an ambient value flips `written` to `forbidden` under a
 *  test that never mentioned it: 45 red cases on the mini, 23 e2e specs later.
 *
 *  ⚠️ Its per-wiki sibling `WIKI_READONLY_ROOTS` is deliberately NOT here, and
 *  must not be added. It is not an instance-profile flag — it is a per-root
 *  PERMISSION GUARD, and the thing it guards (`WIKI_EXTRA`) is not blanked
 *  either. Blanking only the guard leaves the wiki REGISTERED with its
 *  protection removed: this laptop registers `memory=~/.claude/projects` — Claude
 *  Code's own auto-memory, loaded into every session's context — and root
 *  `CLAUDE.md` states the rule outright, that "registration alone makes it
 *  writable and model-reachable over HTTP". Measured on a booted server: with the
 *  root blanked, `/wiki?wiki=memory` renders `__WIKI_READONLY_WIKI__ = false`,
 *  the three content seams stop refusing and the `?wiki=`-steerable egress routes
 *  stop 403-ing before their model call. Nothing needs it blank: every failure
 *  this file exists for was `MUNINN_WIKI_READONLY`. */
const WIKI_WRITE_FLAGS = ["MUNINN_WIKI_READONLY"];

/** `SYNC_REPOS` reaches further than it looks: it stands the daily
 *  `wiki-committer` sweeper DOWN for any repo it covers (`syncCoversToplevel`),
 *  so a developer carrying the real mimir/huginn-jarvis entries sees the
 *  sweeper's tests exercise the subsumption branch instead of the one they
 *  assert. `e2e/plans-write.spec.ts` had already hand-blanked this at one spawn
 *  site — that one-off is what this list generalises. */
const SYNC_FLAGS = ["SYNC_REPOS"];

/** The `MUNINN_AUTH` family is the flag a developer's `.env` is MOST likely to
 *  carry once local mode is on: the mini publishes `127.0.0.1:3010` to a tailnet
 *  and is exactly the instance that wants it. `resolveAuthConfig()` reads
 *  `process.env` by default, and in e2e it is worse than a changed resolution —
 *  an ambient `MUNINN_AUTH=local` puts the whole spawned dashboard behind a
 *  token every spec would then 401 against. `NAIS_CLUSTER_NAME` is not ours, but
 *  it is what turns the unauthenticated-boot REFUSAL on, so a nais-shaped env
 *  fails every bare-config test and stops a spawned e2e server from booting at
 *  all. */
const AUTH_FLAGS = [
  "MUNINN_AUTH",
  "MUNINN_LOCAL_TOKEN",
  "MUNINN_LOCAL_USER",
  "MUNINN_LOCAL_NAME",
  // `MUNINN_LOCAL_ROLE` decides whether the pinned identity is admin, i.e. what
  // the zone model lets it call. A machine whose `.env` sets it would spawn e2e
  // muninns at role `admin` while the other machine spawns `user`, and the
  // acceptance rows would flip by HOST — the same failure shape as
  // `MUNINN_WIKI_READONLY`, on a flag whose direction is "grants more".
  "MUNINN_LOCAL_ROLE",
  // `MUNINN_LOCAL_IDENT` gives the pinned identity answer groups, so a
  // developer's value would mark lanes «deg» on one machine only.
  "MUNINN_LOCAL_IDENT",
  "MUNINN_ADMIN_IDENTS",
  "MUNINN_ALLOWED_ORIGINS",
  "NAIS_CLUSTER_NAME",
  // The `entra` half. Inert on their own — nothing reads either unless
  // `MUNINN_AUTH=entra`, which is blanked above — but they are the same class
  // of value (this instance's deployment identity), and leaving them ambient
  // would mean an entra-shaped `.env` decides which tenant a spawned server
  // stamps onto provisioned rows. The specs that DO exercise entra set both
  // themselves, per this file's convention.
  "MUNINN_TENANT",
  "NAIS_TOKEN_INTROSPECTION_ENDPOINT",
];

/** The Vertex credential seam (`src/config.ts` → `resolveVertexConfig`, plus the
 *  Haiku router's `vertex` backend). Four of these are the AGENT SDK's own
 *  names, which is why they belong here:
 *  the SDK reads `process.env` directly, so a developer who has run the Vertex
 *  smoke and left `CLAUDE_CODE_USE_VERTEX=1` in `.env` would have every
 *  `assertHaveAuth()` case waive the Anthropic-credential requirement — a green
 *  suite on that laptop and a red one everywhere else, which is this file's
 *  whole failure shape. `CLOUD_ML_REGION`/`VERTEX_REGION` matter for the
 *  opposite reason: `global` in either REFUSES, so an ambient one would fail
 *  every bare `loadConfig()` test on that machine alone. The tests that DO
 *  exercise the seam pass an explicit env record to `resolveVertexConfig(env)`,
 *  per this file's convention. `ANTHROPIC_API_KEY` is deliberately NOT here —
 *  it is a personal credential, not an instance-profile flag, and the suites
 *  that care about it already set and clear it themselves. */
const VERTEX_FLAGS = [
  // The model the Haiku router's `vertex` backend calls. Latent rather than
  // live today — the resolver's own tests pass an explicit env record — but the
  // ROUTER path reads `process.env`, so the first assertion about the default
  // model through it would be green on a machine with no override and red on
  // one carrying `HAIKU_VERTEX_MODEL`. Exactly this file's failure shape.
  "HAIKU_VERTEX_MODEL",
  "CLAUDE_CODE_USE_VERTEX",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "ANTHROPIC_VERTEX_BASE_URL",
  "CLOUD_ML_REGION",
  "VERTEX_PROJECT_ID",
  "VERTEX_REGION",
];

/** The Vimeo capture vertical's two knobs. Both are the same class of value: they
 *  say WHERE this process looks for Vimeo, and a developer who has pointed either
 *  at a local stub while debugging a capture would otherwise have the vertical's
 *  suites resolve a different endpoint on that machine than on the other one —
 *  this file's whole failure shape. `VIMEO_OEMBED_BASE` is read at call time by
 *  `vimeoOembedBaseUrl()`, and the tests that exercise it pass an explicit
 *  `baseUrl`, per this file's convention. `VIMEO_HARVEST_STUB` is listed AHEAD of
 *  the loader that reads it (PR 2's summarizer): the name has to be blanked from
 *  the first moment anything can read it, and a name added later, after a suite
 *  has already been written against ambient state, is exactly how this list gets
 *  a hole. `VIMEO_WHISPER_MODEL_PATH` (v2 PR 5) names the model the no-captions
 *  fallback transcribes with; the config tests assert its DEFAULT chain, which a
 *  developer's multilingual model would otherwise satisfy on one machine only. */
const VIMEO_FLAGS = ["VIMEO_OEMBED_BASE", "VIMEO_HARVEST_STUB", "VIMEO_WHISPER_MODEL_PATH"];

/** The two claude-usage endpoints, and they are this file's failure shape exactly.
 *  `CLAUDE_USAGE_URL` says WHETHER this instance prices anything at all — the
 *  wiki provenance block and the /plans board both derive `configured` from
 *  whether it is set, and both skip the fetch entirely when it is not. This
 *  laptop's `.env` sets it and the mini's does not, so a suite (or a spawned e2e
 *  server) that inherited it took the fetching branch on one machine and the
 *  unconfigured branch on the other — green here, red there, from a name no
 *  assertion mentions. `CLAUDE_USAGE_PUBLIC_URL` is the same class one field
 *  over: set, every session chip carries a `url`; unset, none does. The tests
 *  that exercise either pass an explicit context or set the variable themselves,
 *  per this file's convention. */
const CLAUDE_USAGE_FLAGS = ["CLAUDE_USAGE_URL", "CLAUDE_USAGE_PUBLIC_URL"];

/** The wiki Stamp seam — WHETHER this instance can write a provenance line at
 *  all, and WHICH roots it may write into. `WIKI_STAMP_BIN` and
 *  `WIKI_STAMP_ROOTS` are read at REQUEST time by `stampConfigFromEnv`, and
 *  `stampableFor` derives the payload's `stampable` flag from both — so a
 *  developer whose `.env` points at a real claude-usage checkout would have the
 *  route's 501 cases take the spawn branch on that machine and the refusal
 *  branch on the other, and every `stampable` assertion answer differently on
 *  each. That is this file's failure shape exactly, and it is worse here than
 *  elsewhere: the branch these names select is the one that WRITES. The tests
 *  that exercise the seam pass an explicit `StampConfig` or set the variables
 *  themselves. `WIKI_STAMP_BUN` (the interpreter) rides with them: it decides
 *  what a spawn actually runs. */
const WIKI_STAMP_FLAGS = ["WIKI_STAMP_BIN", "WIKI_STAMP_ROOTS", "WIKI_STAMP_BUN"];

/** The ⇪ Felles publish seam (`src/wiki/felles-publish.ts`): a developer's
 *  value would put `fellesPublish` on every matching `/api/wiki/pages` payload
 *  and point the route at a real script that uploads. `FELLES_WIKI_BUCKET`
 *  rides along: it lands in the payload and the copied command line. */
const FELLES_PUBLISH_FLAGS = ["FELLES_WIKI_PUBLISH_BIN", "FELLES_WIKI_PUBLISH_WIKIS", "FELLES_WIKI_BUCKET"];

/** The Agent lens (`src/wiki/plan-card.ts`): a developer's value would put
 *  `agentLens: true` on every plan page a suite renders and point the route at
 *  a real plan-card that calls claude-usage. The specs that use it set it. */
const PLAN_CARD_FLAGS = ["PLAN_CARD_BIN"];

/** Answer cards (`WIKI_ANSWER_WIKIS`, `WIKI_ANSWER_OWNER`, `WIKI_ANSWER_SCANNER`,
 *  `WIKI_ANSWER_GROUPS` and the two retention windows): a developer's value
 *  would make every matching card answerable, name an owner on every
 *  `/api/wiki/page` payload, run a local scanner module over every answer a
 *  suite saves, turn a target named like a group into that group, or start a
 *  sweep that deletes a spawned server's answers. The specs that use them set them explicitly. */
const WIKI_ANSWER_FLAGS = [
  "WIKI_ANSWER_WIKIS",
  "WIKI_ANSWER_OWNER",
  "WIKI_ANSWER_SCANNER",
  "WIKI_ANSWER_GROUPS",
  "WIKI_ANSWER_RETENTION_DAYS",
  "WIKI_ANSWER_UNEXPORTED_DAYS",
];

/** `CHAT_TEXT_RETENTION_DAYS`: how long this instance keeps chat text. A
 *  developer's value would have a spawned server delete rows a spec seeds old. */
const CHAT_RETENTION_FLAGS = ["CHAT_TEXT_RETENTION_DAYS"];

/** `SELF_CHECK_AT_BOOT`: a developer's `1` would have every spawned server call
 *  its bots' models after boot. `e2eEnv()` sets it to `0`, since blank means on
 *  under the nais profile. */
const SELF_CHECK_FLAGS = ["SELF_CHECK_AT_BOOT"];

/** The fag quiz's bank directories (`WIKI_QUIZ_BANKS`): a developer's value
 *  would give a spawned server's wiki a Quiz link and serve a real bank. The
 *  quiz tests and specs set it explicitly. */
const WIKI_QUIZ_FLAGS = ["WIKI_QUIZ_BANKS"];

/** The wiki bucket mirror (`src/wiki/bucket-mirror.ts`). A developer's value
 *  would start a poller that writes and DELETES files inside a spawned server's
 *  tmpdir, and change what every `loadConfig()` suite parses. The specs that use
 *  it set what they need explicitly. */
const WIKI_BUCKET_MIRROR_FLAGS = [
  "WIKI_BUCKET_MIRRORS",
  "WIKI_BUCKET_MIRROR_INTERVAL_MS",
  "WIKI_BUCKET_MIRROR_GCS_BASE",
  "WIKI_BUCKET_MIRROR_PROJECT_NUMBER",
];

/** `WIKI_DEFAULT_LENS` (D24): the lens a viewer with no stored choice opens a
 *  wiki in. A developer's `melosys-felles=overview` would flip what a spec's
 *  reader shows first. The lens spec sets it per server. */
const WIKI_LENS_FLAGS = ["WIKI_DEFAULT_LENS"];

/** `WIKI_STALE_CONFIRM_WIKIS` (the Stale check's confirm loop, D16): a
 *  developer's value would start a background model loop in every spawned
 *  server on that machine only. The loop's tests pass the list explicitly. */
const WIKI_STALE_FLAGS = ["WIKI_STALE_CONFIRM_WIKIS"];

/** The decision triage's switch and repo roots (`src/wiki/decision-triage/`): a
 *  developer's value would start a nightly model pass in every spawned server.
 *  `DECISION_TRIAGE_DIR` moves the log and state a spec seeds or a run appends to. */
const DECISION_TRIAGE_FLAGS = ["DECISION_TRIAGE_REPO_ROOTS", "DECISION_TRIAGE_DIR"];

/** Where the find palette's query log is appended (`src/wiki/find-log.ts`). */
const WIKI_FIND_LOG_FLAGS = ["WIKI_FIND_LOG_DIR"];

/** Where openings of the page map are counted (`wiki-page-map.ts`), set as the plan board's below. */
const WIKI_PAGE_MAP_LOG_FLAGS = ["WIKI_PAGE_MAP_LOG_DIR"];

/** Where openings of the plan board are counted (`plans-routes.ts`). The preload
 *  and `e2eEnv()` set it to a temp dir after clearing this list: a test's line
 *  among the real ones would be a wrong count. */
const PLAN_BOARD_LOG_FLAGS = ["PLAN_BOARD_LOG_DIR"];

/** The work map's nightly organize (`src/wiki/work-map/`): `WORK_MAP_WIKIS`
 *  would start a background Opus loop in every spawned server on that machine
 *  only, and the other three change what it runs. The loop's tests pass their
 *  config explicitly. `WORK_MAP_GH_CHECK` turns the card's GitHub check off;
 *  `e2eEnv()` sets it to `off` after blanking this list, since blank means on.
 *  `WIKI_JIRA_SNAPSHOT_DIR` is what an `areas` run reads Jira from. */
const WORK_MAP_FLAGS = ["WORK_MAP_WIKIS", "WORK_MAP_HOUR", "WORK_MAP_MODEL", "WORK_MAP_EFFORT", "WORK_MAP_GH_CHECK", "WIKI_JIRA_SNAPSHOT_DIR", "WIKI_THEME_STORIES", "WIKI_PAGE_MAPS"];

/** The status run (`src/wiki/status-sweep/`): both set would start a daily
 *  sweep loop, with GitHub calls and a facts-file write, in every spawned
 *  server on that machine only. Its tests pass their config explicitly. */
const STATUS_SWEEP_FLAGS = ["STATUS_SWEEP_BIN", "STATUS_SWEEP_WIKIS", "STATUS_PROD_CLAIM_WIKIS", "STATUS_LINE_BEHIND_WIKIS"];

/**
 * Instance-profile env families that are open-ended PREFIXES rather than names.
 *
 * `VERTEX_REGION_CLAUDE_*` is the Agent SDK's per-model region override family
 * (`src/config.ts` refuses `global` in any of them, matched by prefix because the
 * family grows with every model). A fixed name list cannot enumerate it — which
 * is exactly the hole: an operator who runs `scripts/smoke-vertex.ts` and leaves
 * `VERTEX_REGION_CLAUDE_4_5_SONNET=global` in `.env` — the very config the guard
 * exists to catch — turns every `loadConfig()`-touching test RED on that laptop
 * and green on the other. That is this file's whole failure shape, arriving
 * through a door the name list structurally cannot close.
 */
export const AMBIENT_INSTANCE_ENV_PREFIXES: readonly string[] = ["VERTEX_REGION_CLAUDE_"];

/** Every name above, in one array. */
export const AMBIENT_INSTANCE_ENV: readonly string[] = [
  ...WIKI_WRITE_FLAGS,
  ...SYNC_FLAGS,
  ...AUTH_FLAGS,
  ...VERTEX_FLAGS,
  ...VIMEO_FLAGS,
  ...CLAUDE_USAGE_FLAGS,
  ...WIKI_STAMP_FLAGS,
  ...FELLES_PUBLISH_FLAGS,
  ...PLAN_CARD_FLAGS,
  ...WIKI_ANSWER_FLAGS,
  ...CHAT_RETENTION_FLAGS,
  ...SELF_CHECK_FLAGS,
  ...WIKI_QUIZ_FLAGS,
  ...WIKI_BUCKET_MIRROR_FLAGS,
  ...WIKI_LENS_FLAGS,
  ...WIKI_STALE_FLAGS,
  ...WORK_MAP_FLAGS,
  ...STATUS_SWEEP_FLAGS,
  ...DECISION_TRIAGE_FLAGS,
  ...WIKI_FIND_LOG_FLAGS,
  ...WIKI_PAGE_MAP_LOG_FLAGS,
  ...PLAN_BOARD_LOG_FLAGS,
  // `MUNINN_PROFILE` — the instance-profile flag by definition: its whole job
  // is to say WHICH DEPLOYMENT this process is. An ambient `nais` drops
  // fourteen route groups and turns every Claude-CLI spawn into a throw, so the
  // wiki/gardener/plans/sync/capture tests would 404 on the machine carrying it
  // and pass on the other. The tests that DO exercise it pass an explicit
  // profile or set the variable themselves. (Spelled here rather than imported
  // from `src/config.ts`: this file is a test PRELOAD, and pulling the config
  // layer into it would evaluate the logging stack before any suite runs.)
  "MUNINN_PROFILE",
  // `MUNINN_BOTS_DIR` — WHICH bots this process has, which is the same class of
  // value as which wikis it may write: a developer who pointed it at a scratch
  // folder while debugging discovery would have every bot-resolution suite read
  // a different roster on that machine than on the other one. The specs that DO
  // use it (e2e/summaries-vimeo.spec.ts) set it explicitly in the spawned env,
  // after the `e2eEnv()` spread.
  "MUNINN_BOTS_DIR",
  // `YOUTUBE_FRAME_SCAN` — WHICH sampler that vertical's slides path runs
  // (`dense` by default, `cadence` the kill switch). Same class of value as the
  // rest: a developer who has turned the dense path off while debugging a
  // capture would have every frames case in `src/youtube/summarizer.test.ts`
  // exercise the cadence branch on that machine and the dense one on the other,
  // which is this file's whole failure shape. That suite sets the mode per case.
  "YOUTUBE_FRAME_SCAN",
  // `MUNINN_GITHUB_TOKEN` — the repo-line lookup's credential
  // (`src/summaries/github-repo.ts`). A developer's token would turn every
  // anonymous-lookup case into an authenticated one on that machine only; the
  // suite passes `token` explicitly.
  "MUNINN_GITHUB_TOKEN",
  // `MUNINN_MACHINE` — which machine an owner-step check answers for
  // (`src/wiki/step-checks/`). A developer's `laptop` would turn every
  // `on=`-less case into a named one on that machine only.
  "MUNINN_MACHINE",
  // `MUNINN_PEERS` — the other machines' muninns a step check asks
  // (`src/wiki/step-checks/peer.ts`). A developer's value would point a suite's
  // named-machine cases at a real tailnet address on that machine only.
  "MUNINN_PEERS",
];
