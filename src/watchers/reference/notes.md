# Watchers Module

Background monitors that check external services at intervals and send alerts via Telegram.

## Architecture

```
Scheduler tick (every 60s)
  → getWatchersDueNow() — interval-based from DB
  → isScheduledTimeDue() — the set hour and whole days since the last run (hour/minute in config)
  → waitsOutQuietHours() — a row with a set hour waits, unmarked, while the owner's quiet hours last
  → runChecker() — dispatches to type-specific checker
  → dedup (lastNotifiedIds rolling window, max 600)
  → formatAlerts → sendMessage → saveMessage → updateWatcherLastRun
```

## Watcher Types

| Type | File | Data Source | Model |
|---|---|---|---|
| `email` | `email.ts` | Haiku with Gmail MCP tools | Configurable via `config.model` |
| `news` | `news.ts` | Google News RSS (no AI) | — |
| `x` | `x.ts` | Huginn x-feed collection (knowledge API) | Configurable, Sonnet recommended |
| `anthropic` | `anthropic.ts` | GitHub Atom feeds + llms.txt/blog diff | Haiku gate (Highlights) / Sonnet digest (Daily/Weekly) |
| `wiki-gardener` | `wiki-gardener.ts` | Recent summary collections (knowledge API) | Haiku cluster + bot-connector draft |
| `wiki-linter` | `wiki-linter.ts` | The bot's on-disk wiki tree (no AI) | — |
| `wiki-committer` | `wiki-committer.ts` | The bot's wiki git repo (no AI) | — |
| `consolidation-gardener` | `consolidation-gardener.ts` | The wiki's OWN pages via the Atlas semantic overlay (knowledge API) | Bot-connector synthesis draft (`draftAndPersistSynthesis`) |
| `youtube-discovery` | `youtube-discovery.ts` | The last 7 days' `youtube-summaries` (knowledge API) + yt-dlp search | Haiku router (the row's bot): queries + rank |

## Interest-profile personalization (gate/capture prompts)

The `x`, `anthropic`, and `email` gate/capture/digest prompts carry a hardcoded
BASELINE of criteria (topics for x/anthropic; the notify/don't-notify rules for
email). For **x** specifically, `DEFAULT_X_PROMPT` (Daily) and
`DEFAULT_X_HIGHLIGHTS_PROMPT` name the topic baseline explicitly — AI, LLMs and
agents, developer tools, software engineering, open source, cloud/infrastructure,
and tech industry news, plus an off-topic skip clause (sport, celebrity, politics,
memes, engagement-bait — *regardless of engagement*) — which the injected profile
then augments (never narrows). On top of that,
each run loads a per-user **interest profile** — a periodically-refreshed
distillation of the bot user's active goals + recent memories (`interest_profiles`
table; built by `src/profile/generator.ts` on a scheduler step gated by a
"stale > 7 days" predicate). `withInterestProfile()` (`src/profile/inject.ts`)
appends it as a clearly-delimited section that **augments, never narrows** the
baseline — the anti-filter-bubble guard: baseline topics always qualify on their
own; the profile only RAISES relevance for the user's own interests.

- **Loaded once per watcher run** (not per candidate), via
  `loadInterestProfile(watcher.userId, botName)` — keyed on the **watcher's own
  owner** (the identity the run personalizes against), NOT `bot_default_user`
  (which the web-chat dropdown clobbers via `syncDefaultUser`, and which leaks
  one user's interests into another's alerts on a multi-user bot). Best-effort:
  no user / no profile row / any DB error → returns `null`, and the prompt is
  **byte-identical to today**. `loadInterestProfileForBot(botName)` (the
  `bot_default_user` resolver) survives only as the fallback for the user-less
  **manual gardener drain** (no watcher in scope). The scheduler refresh
  (`maybeRefreshInterestProfile`, `src/scheduler/profile-refresh.ts`) mirrors
  this: it refreshes a stale profile for **every distinct owner of an enabled
  watcher** (`getEnabledWatcherOwners`), not just `bot_default_user`; the
  in-flight guard is keyed `bot:user`, and six hours pass between two tries for one
  owner (`PROFILE_RETRY_MS`), because an unusable answer leaves the profile stale. A
  bot with no enabled watchers refreshes nobody.
- Wired at: the anthropic `runGate` + `runDigest` criteria, the X `runAlertPath`
  (highlights/digest) + `runCaptureGate` (capture) prompts, and the `email`
  checker (`checkEmail`). Email's criteria sit mid-prompt (the `CRITICAL` +
  "Return ONLY a JSON array" format contract comes AFTER the user criteria), so
  it wraps the **full assembled prompt** — the profile block lands after the
  format contract, keeping `withInterestProfile`'s "output-format instructions
  above still apply" trailer truthful — rather than wrapping the criteria alone
  (which would put that trailer before the format block). Augment-only holds:
  importance triage still fires on objectively-important mail (payment reminders,
  security alerts) for topics the profile never mentions.
- No config knob — personalization is automatic and silent when a profile exists.
  The profile is visible only via the DB this PR (no dashboard UI yet).

## X/Twitter Watcher — Key Lessons

### Architecture

The X watcher reads from huginn's pre-indexed `x-feed` collection via the knowledge API. It does NOT call the X API — huginn's fetcher + indexer runs separately to keep the collection fresh. The watcher just queries the collection, ranks tweets by engagement score, and sends the top-N to an LLM for digest creation.

> **Legacy note:** The codebase still contains a `fetchFromPython()` path that shells out to `x_fetcher.py` directly. This path is no longer used in production — the collection path (`config.collection: "x-feed"`) is the only active path.

### Rank read (`combined_score`, metadata-preferred)

Tweets are ranked by a per-doc `rankScore` before being sent to the LLM: descending
sort in `fetchFromCollection`, then top-N (default 30, configurable via `config.topN`),
so the LLM receives a pre-ranked, filtered set rather than all recent tweets. The score
originates in huginn — a `combined_score` (engagement × relevance; engagement uses X's
open-sourced signal weights: retweets 20x, replies 13.5x, bookmarks 10x, likes 1x,
normalized by sqrt(views), with boosts for long-form notes, quotes, media).

**How `fetchFromCollection` reads it:** it prefers `Number(data.metadata?.combined_score)`
(guarded by `Number.isFinite`) from the document's whitelisted **metadata**, falling back
to the text-regex `extractRankScore(data.text)` only when metadata is absent/non-numeric.
The `Number(...)` coercion is load-bearing — huginn's `read_frontmatter` serves frontmatter
values as **strings** (e.g. `"0.5991"`), which would sort lexicographically if used raw.

> **Stale-claim correction:** the older doc said the score was extracted from the tweet's
> markdown footer `**Engagement Score:** N`. That never actually worked — `extractRankScore`
> only matches snake_case `combined_score:` / `engagement_score:`, never the footer's
> Title-Case label, and huginn strips YAML frontmatter from the served `text` (so the
> frontmatter scores weren't in `text` either). Net: before the metadata read, every
> collection-path tweet had `rankScore = 0` and the sort was a no-op. The metadata read
> (paired with huginn whitelisting `combined_score` into `metadata`) is what makes ranking
> real. Absent metadata ⇒ byte-identical to the old (0-valued) behavior, so the change is
> safe to land before the huginn whitelist PR.

### Score-ordered document cap (`orderDocsForCap`)

`fetchFromCollection` caps the window at `maxDocs` (80) **before** fetching bodies. That
cap used to slice an id-sorted list — and ids are `YYYY-MM-DD_<handle>_<id>.md`, so within
a day it was **alphabetical by handle**. On 2026-07-24 the 1-day window held 389 docs and
the cut landed in the B's; ranking then ran only over those survivors. The Weekly row fed
80 of ~2,100 week docs, chosen alphabetically.

The listing is now requested with huginn's opt-in **`include_scores`**
(`GET /api/collection/<c>/documents?include_scores=1` — attaches `combined_score` plus its
`relevance_score`/`engagement_score` inputs, coerced to floats server-side) and ordered by
`orderDocsForCap` before the slice. `listingScore` re-parses muninn-side regardless of the
server coercion — a lexicographic sort over `"0.9"` vs `"0.1234"` fails **silently**. It is
deliberately stricter than `Number()`, mirroring huginn's own `float()` + `isfinite` guard:
`null`/`undefined`/`""`/`"   "` and booleans are rejected (`Number()` maps them to a finite
`0`, or `1` for `true`, which would sink a scoreless doc or top the whole listing), and
strings must trim to a **decimal** literal — so `"0x10"` and `"Infinity"` are rejected too.

**Per-doc degrade — positional hold, not all-or-nothing.** The alphabetical order is the
baseline; a doc with no finite score is **pinned to the index it holds there**, and the
scored docs are sorted `combined_score` DESC (tie-break `localeCompare`) into the remaining
slots. The rationale is **kept-set identity with the old behavior**: an unscored doc keeps
exactly the cap odds it had before the change — inside the old cap ⇒ still inside, outside
⇒ still outside. No more, no less. (An earlier version of this note claimed alphabetical
order supplied recency that sinking would invert. That was **false** — `localeCompare` on
`YYYY-MM-DD_…` ids is *oldest*-first, so the newest docs already sat at the tail, and the
old `// oldest first for deterministic cap` comment was accurate. Sinking wouldn't have
inverted recency; it would just have moved unscored docs for reasons unrelated to their
quality.) When **no** doc has a finite score (older huginn, which ignores the unknown query
param) every doc is pinned ⇒ the order is byte-identical to the old alphabetical behavior.

**Coverage is logged, not assumed.** The `Collection: …` info line carries
`scored=<n>/<total>` over the in-window candidate set, and `coverageWarning` warns at **zero**
scored docs (enrichment absent — old huginn) *and* at a nonzero minority below 50% (the
enrichment works but huginn's scorer is behind its fetcher). The second case is the live one:
the Weekly window measured 38.6% coverage, where most cap slots are still filled by pinned
docs and the cut is effectively still alphabetical.

Consequence: `compacted` is re-sorted by the same `combined_score` after fetch, so
top-80-then-top-30 ≡ top-30 — `maxDocs` no longer shapes digest content **at full listing-score
coverage**. The qualifier is real: the listing and the per-doc body fetch resolve scores by
different routes (the per-doc path always resolves a score, falling back to the text-regex
`extractRankScore`), so a partially-scored window still lets `maxDocs` decide which docs are
even fetched. Second-order effect worth naming: the capture batch (`captureCandidates`) is now
the score-top-80 rather than an alphabetical sample — an implicit engagement pre-filter
*upstream* of the capture gate. That is a stated, accepted direction, not an accident.

### X-Article amplification signal (`x-amplification.ts`)

huginn writes the `- **Article:** <permalink>` footer on **every** doc whose tweet or quote
target carries an X Article — the article's own (promoted, discovery-dated) doc AND each
amplifier doc that quote-tweeted it — so `TweetDoc.articleUrl` is a group key. Applied at the
**ranking step** in `fetchFromCollection` (after fetch, before the `topN` slice), it does two
things, both scoped to the **digest listing only** (`compacted` itself is untouched, so the
capture batch, `trackingIds` and the `minScore` gate's `topScore` are byte-identical):

1. **Collapse** — exactly one doc per article reaches the digest. The representative is the
   group's **highest-scoring member, whatever its `docType`** — collapse is never an unforced
   content downgrade. (An earlier cut preferred the article doc regardless of rank; measured
   on the real window that made **5 of 7** multi-doc groups keep a LOWER-scoring doc — worst
   case an amplifier note at rank 40 / 0.6122 dropped for the article doc at rank 112 / 0.5502,
   a self-quote no promotion could ever rescue, so collapse deleted an in-band doc and put
   nothing in the band. 5 of the 7 collapsible carriers are substantive `note` docs of the
   amplifier's own, not near-duplicates.) This also dedups **the same article promoted twice**
   (two discovery dates a week apart are two docs, one group). Without collapse a popular
   article takes N+1 near-identical digest slots — amplifier docs now carry the article's title
   + preview in their quote block (the PR-1 reviewer MED; measured as three adjacent
   near-identical scores).
2. **Promote** — an article referenced by ≥ `amplificationMinAuthors` (3) **distinct
   amplifying authors** takes one of at most `amplificationMaxPromotions` (1) **reserved
   digest slots**, entered at the **bottom** of the top-N band. What gets promoted is the
   group's **article doc**, and it **replaces** the group's representative in the listing.
   Distinct authors are normalized handles (one account quote-tweeting three times is ONE
   author) **excluding the article's owner**, parsed from the permalink
   (`x.com/<owner>/article/<id>`) — an author posting or self-quoting their own article is not
   amplification.

**The one-slot invariant.** An article group occupies exactly ONE listing slot, always. By
default that is the representative at its own rank; on promotion the article doc takes over
that same slot and moves to the band bottom, and the representative leaves the listing (it
joins `collapsed`). Promotion is only *considered* for a group whose representative sits
**outside** the top-N band — a group already represented inside the band needs nothing, and a
second entry would break the invariant. So each promotion pushes exactly one non-group doc out
of the band, and displacement is bounded by `min(maxPromotions, topN)` (the effective cap is
clamped both ways: the insert index never goes negative, and `amplificationMaxPromotions` is
itself validated `0..20`). When the article doc IS the representative, promotion is a pure move
and nothing is replaced.

**Why a reserved slot and not a calibrated score boost.** Measured over the real 2026-07-25
two-day window (476 docs, 100% listing-score coverage): top-30 bar **0.6201**, top-10 bar
**0.6535**, top-80 cut **0.5777**, max **0.7493**. The whole usable band is 0.13 wide, so a
multiplier big enough to lift a mid-band article (rank 67, 0.5903) over the bar (≈ ×1.051)
applied to the day's top article (0.7493) yields 0.7874 — a permanent, unassailable digest
lead for whatever the amplifiers liked. And a multiplier's **displacement is unbounded**: N
qualifying articles push N docs out. A reserved slot inverts both: worst case is exactly
`maxPromotions` displaced docs no matter how junk or how widely quoted the article is, the
promoted doc lands at slot 30 (never the lead), and no score is ever multiplied, so every
other doc's ordering is unchanged.

**Calibration (2026-07-25, real corpus) — window census vs the production population.** The
committed fixture is the 476-doc **2-day window**; production runs `applyAmplification` on
`compacted`, the top-`maxDocs` (80) score-ordered batch. Both numbers matter, and they differ:

- *Window census (476 docs):* 32 article-footer docs in **25 groups**, 7 of them multi-doc, max
  group size **2**, max distinct amplifiers **1** — i.e. **no organically-amplified article
  exists yet** (the fetcher's footer change is days old; the trq212 six-amplifier case predates
  it). The ≥3-author cases in the replay tests are therefore SYNTHETIC extensions of real
  groups, and are labelled as such. The window holds **25 article docs**, of which only **6**
  sit inside the 80-doc cap (ranks 1 / 15 / 26 / 38 / 57 / 67, 0.7493 → 0.5903) — an earlier
  version of this note wrongly said article-class docs "all sat at ranks 1–67".
- *Production population (top-80 batch) — today's real behavior:* **7** article-footer docs in
  **7 groups**, **0 multi-doc groups**, hence **0 collapsed and 0 promotions**, and the digest
  top-30 is identical to the un-amplified baseline. The "collapse drops 7 duplicate slots"
  figure is **window-level only**; on the production path it is 0, and the `Collection: …
  article-collapsed` log field reads **0** on today's data. A nonzero value there is the first
  sign the mechanism has real surface.

**Known v1 limitation — the BINDING constraint.** Amplification cannot rescue an article that
missed the `maxDocs` listing cap (that cap is listing-score based and runs *before* bodies, and
therefore before any `articleUrl`, exist). Concretely: **promotion requires the article doc AND
≥ `amplificationMinAuthors` amplifier docs inside the same 80-doc score-ordered batch.** Not a
dead letter, though — with PR 1's parse lift, amplifiers of AI-relevant articles re-scored at
**0.59–0.65** (pvncher 0.6457, startupideaspod 0.6420, AnatoliKopadze 0.5950) against the 2-day
top-80 cut of **0.5777**, i.e. three of four measured amplifiers clear the cap post-lift. The
fixture still carries their PRE-lift ranks (99–153). Accepted; see the `maxDocs` row for why 80
stays.

**Also known + accepted:**
- **Collapse is NOT bounded by `maxPromotions`** — that knob bounds promotion displacement
  only; a degenerate group of N amplifiers collapses N−1 docs out of the listing. Measured max
  group size today is **2**, so this is theory, and collapse is a de-duplication fix rather
  than a ranking preference.
- **The `minScore` gate's `topScore` still reads `compacted[0]`**, which collapse may have
  dropped from the listing. A deliberate behavioral-parity choice: a collapsed amplifier is
  still a real, fetched tweet the run considered, so the gate keeps behaving exactly as before.
- **On Highlights (`dedupByTweetId: true`) a collapsed amplifier is marked seen without having
  been shown** — `trackingIds` rides `compacted`, not the listing. Accepted: the capture path
  still sees the doc; only the digest listing loses it.

Pure + unit-tested in `x-amplification.test.ts` (grouping, threshold, collapse semantics,
promote-replaces-representative, boundedness incl. the `topN`-clamp cases, config validation,
plus two replays over the committed `__fixtures__/x-feed-2026-07-25-window.json`: the
**production** top-80 slice asserting today's inert output, and the **window** census asserting
pre/post digest composition on synthetic amplification). A promotion logs one line
(`Amplification: promoted <url> (N distinct amplifiers) into rank Y, taking the group's slot at
rank X (replacing <docId>)`); the `Collection: …` info line carries `N article-collapsed`.

### Prompt size is critical

The collection path must send **compact one-liners** (`compactTweetText`), not full markdown documents: full docs made the Sonnet digest call time out even at 180s. The compact format matches what the direct fetcher produces: `@handle: text (likes, views)\n  URL: url`.

### Collection path gotchas

1. **Date filtering required**: The collection has ALL indexed tweets (800+). Without filtering to today+yesterday by filename date prefix, the watcher sends ancient tweets to the model.
2. **Timezone matters**: Huginn indexes with local dates (Europe/Oslo). Use `Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo" })` — NOT `toISOString()` which gives UTC and causes off-by-one near midnight.
3. **Document ID prefix**: Huginn prepends `[2026-03-21_handle_id]` to document text. Must strip before sending to model.
4. **Batch fetches**: Huginn is a Python server — don't fire 80 concurrent requests. Batch at 20.

### Dedup

- In item mode (see Alert digests) a picked post is `x-item:{tweetId}`, with no content hash
- Tweet IDs tracked as `tw:{tweetId}` in `lastNotifiedIds` (shared rolling window, max 600)
- `trackingIds` on `WatcherAlert` — runner persists these alongside the alert ID
- The alert ID `x-digest-{timestamp}` is always unique (never deduped by ID), but individual tweet IDs in `trackingIds` prevent re-processing
- Collection path filters by `lastNotifiedIds` BEFORE fetching full docs (avoids wasted API calls)

### Config fields (stored in watcher JSONB config)

| Field | Default | Description |
|---|---|---|
| `collection` | `"x-feed"` | Collection name. Required for the active collection path. |
| `model` | Haiku | Model for summarization (e.g. "claude-sonnet-5-6") |
| `timeoutMs` | 300000 | Model call timeout (ms). Set 600000+ for Sonnet with large backlogs. Read by BOTH legs off the same default: the digest call, and the capture leg's completion budget (`min(timeoutMs + 30s, tick 600s) − 60s`). |
| `maxDocs` | 80 | Max documents to fetch from collection per run. The cap is **score-ordered** (see "Score-ordered document cap"), so at full listing-score coverage it no longer shapes digest content — only fetch cost and the capture batch. Below full coverage it still selects which docs are fetched at all. **Calibrated 2026-07-25 and deliberately kept at 80** for the X-Article work: the live 2-day window held 476 docs at **100%** listing-score coverage, 80th-place `combined_score` = **0.5777**, and the 6 of the window's 25 article docs that sit inside the cap are at ranks 1/15/26/38/57/67 (0.7493 → 0.5903). Raising to 200 (cut ≈ 0.500) would admit 10 more articles, all from the low-engagement tail the gate's 0.6 floor rejects anyway, at ~200 doc fetches per 2h run. Revisit only if a `Collection: …` log line shows `newCount` regularly above 80 (the first post-quiet-hours run is the one binding case). |
| `topN` | 30 | Max tweets sent to LLM after engagement ranking |
| `prompt` | `DEFAULT_X_PROMPT` | Custom prompt (overrides default two-tier format). Not used in item mode, see Alert digests |
| `apiUrl` | `KNOWLEDGE_API_URL` env | Knowledge API URL |
| `windowDays` | 2 | Rolling day window (Europe/Oslo). 1 = today only, 7 = last week. |
| `dedupByTweetId` | `true` | Filter out tweets already in `lastNotifiedIds`. Set `false` on daily/weekly digests that re-rank the full window. |
| `minScore` | — | Pre-LLM gate on `rankScore` (metadata `combined_score` preferred; text-regex `combined_score`/`engagement_score` fallback). If set and top tweet is below, the watcher silently tracks the fetched IDs and skips the LLM call entirely — no message sent. **NB — the seed needs re-tuning:** the `0.85` floor `scripts/setup-x-watchers.ts` seeds is structurally unreachable (live max `combined_score` ≈ 0.8028), so a freshly seeded Highlights row silences every run; the live row runs `0.6`. Re-tune the seed below the post-rescore ceiling — expect **0.6–0.75**. |
| `quietMode` | `false` | Allows the LLM to reply with literal `SKIP` (any case, optional surrounding markdown/punctuation) to suppress the alert. The fetched IDs are still tracked so the same tweets aren't re-evaluated next run. Item mode reads `SKIP` as an empty list also without it. |
| `captureCandidates` | `false` | Persist high-value **long-form** tweets into the `summary_candidates` inbox (Candidates → Summaries). Collection path only. Runs on the FULL fetched batch, BEFORE and independent of the `minScore`/`quietMode` silencing — a run that alerts nothing can still capture. See "Candidate capture" below. |
| `candidateMinScore` | 0.6 | Inbox capture floor for **top-5%-author** long-form (`x-post`) tweets — long-form tweets scored ≥ this by the capture gate are queued. Independent of the alert `minScore`. |
| `candidateMinScoreNonTop` | 0.75 | Stricter capture floor for **non-top-5%-author** long-form (`x-post`) tweets (unknown authors, and — deliberately — EVERY author when the author-scores file is unavailable). Effective floor is `max(x-post base, candidateMinScoreNonTop)`, raise-only. **Never applies to `**Type:** article` docs** (long-form by construction — see the precedence table below, under "Candidate capture"). Author tier is resolved once per run from huginn's `x-feed-author-scores.json` percentile cuts (`getAuthorTierThresholds`); the tier (top 1% / top 5%, never the raw score) is also injected into the capture-gate prompt as an author-rank prior. Degrade direction is safe — scores-file outage ⇒ fewer captures, never a silent widening. **Never applies to `x-link`** (link-tweets are already top-author-only by eligibility). |
| `amplificationMinAuthors` | 3 | Distinct **amplifying** authors (normalized handles, the article's own owner excluded) required before an article earns a reserved digest slot. See "X-Article amplification signal". Validated at read time — a non-integer / `< 1` value is warned about and dropped back to the default. |
| `amplificationMaxPromotions` | 1 | Reserved digest slots per run — the **bound** on promotion displacement (at most this many docs can ever be pushed out of the digest by a promotion; collapse is separately unbounded). `0` disables promotion; **collapse still runs** (it is a de-duplication fix, not a ranking preference). Validated like the field above, as an integer in **`0..20`** — the upper bound exists because the knob's whole job is to CAP displacement, so a fat-fingered `1e9` must not silently uncap it. At run time the effective value is further clamped to `min(maxPromotions, topN)`. |
| `candidateMinScoreByKind` | — | Per-kind capture-floor overrides `{ "x-post"?, "x-link"? }` (name + semantics mirror the anthropic vertical). `"x-post"` overrides the long-form base floor (else `candidateMinScore`, 0.6) — the non-top raise still stacks on top; `"x-link"` sets the pointer-tweet floor (else 0.7). |
| `captureMaxItems` | **3** (`DEFAULT_CAPTURE_MAX_ITEMS`, max 25) | **Per-run capture limit K** — the maximum items ONE gate run may admit, applied **after** the per-kind floors. Both a prompt clause (`withCaptureLimit`, appended to the base prompt *before* `withInterestProfile` so the profile block still lands last) and a deterministic post-gate cap (`applyCaptureLimit`). ⚠️ **Degrade direction is the INVERSE of every other capture knob:** absent or invalid ⇒ **ON at the default**, never unlimited — an unbudgeted gate is the defect this exists to fix, so a mistyped value must not silently restore it (contrast `captureAmplifyMin`, where invalid ⇒ off). Sizing: mean `aboveFloor` was **17.9** over 26 measured runs at ~7.7 capture runs/day, so K=3 ⇒ ~23 rows/day against ~138 pre-budget. Wave admissions (step 2b) are deliberately NOT capped — a wave paying out is cross-run bookkeeping, not this run's discretionary pick. See the «Capture limit (2026-07-29)» bullet below. |
| `captureAmplifyMin` | — (**OFF**) | **Step 2b flag.** Distinct POINTER authors a destination needs before SUB-TIER pointers (authors outside the tracked top-5%, which `isLinkTweet` excludes so they vanish today) can earn it a candidate row. **Unset ⇒ the whole any-tier path is off**: no gate-batch growth, no votes, byte-identical to step 2a. A present-but-invalid value (non-integer, `< 1`, wrong type) is warned about and also treated as OFF — the degrade direction for a mistyped knob must be "no batch growth", never "capture everything". The warn is emitted **once per process per watcher per bad value** (the knob is read on every 2h capture run, and a static config defect repeated forever is noise). Recommended value 3 (`DEFAULT_CAPTURE_AMPLIFY_MIN`); that ≥3-distinct-authors bar IS the compensating control for relaxing the top-author-only gate, so `1` effectively captures every pointer tweet on X. ⚠️ **Enablement gate — not just a preference:** turning it on grows the capture gate's batch by up to **+26** items (`maxDocs` 80 minus today's ~54 eligible floor), and the gate is the leg that ran **~18h with zero successful runs** on 07-25. Enable only once the `x-capture-gate ok` outcome log shows **≥2× duration headroom at current n**, or once chunking has shipped. See "Any-tier amplifier admission" below. |

### Silent alerts and the quality-gate pattern

When `minScore` or `quietMode` suppresses a digest, `checkX` returns a single `WatcherAlert` with `silent: true` and populated `trackingIds`. The runner detects the flag (see runner.ts) and persists the IDs into `lastNotifiedIds` without sending, saving, or logging to `activityLog`. This keeps re-evaluation cost bounded — tweets that were considered and rejected won't be re-fetched next tick.

### Candidate capture → the Candidates → Summaries inbox (Claude Learning Center, Phase B — X → shelf)

With `captureCandidates: true` the X Highlights row feeds the SAME `summary_candidates` → `/summaries` → shelf pipeline the anthropic watcher uses, so high-value X content joins the reading shelf. The mechanics mirror the anthropic capture, with X-specific twists:

- **Placement is load-bearing.** `checkX` has two silencing paths that permanently track tweet IDs (the pre-LLM `minScore` early return and the post-LLM `quietMode` SKIP). The live X Highlights row runs `minScore/quietMode`, so most runs silence the whole batch and never re-consider those IDs. Capture therefore runs on the **full fetched batch** (all docs via `FetchResult.docs`, NOT the `topN`-sliced digest subset), **before and independent of** both silencing paths — a run that alerts nothing still captures.
- **Two capture classes fed to ONE gate call:**
  - **`x-post` — long-form** (`isLongFormTweet`): an extracted tweet *body* ≥ 800 chars (measured PRE-truncation, since x-feed docs carry ~350–450 chars of fixed scaffolding) OR a long-form `**Type:**` marker — **`note` OR `article`** (`parseDocType` → `XDocType`; `TweetDoc.docType`, which replaced the old boolean `isNote`). A short plain tweet is its own summary — never captured this way.
    - **X Articles are marker-only by necessity.** huginn's fetcher writes an `**Type:** article` doc whose body is just the article TITLE + a ~190-char preview (≈280–460 chars measured), so the 800-char fallback can NEVER rescue the class — before the marker widening the entire X-Article species was invisible to capture. The doc also carries a dedicated `- **Article:** <url>` footer line, parsed by `extractArticleUrl` into `TweetDoc.articleUrl` and used as the candidate `url` (so `/summaries` links to the article, not the announcing tweet). **The footer is NOT article-only** — huginn writes it on any doc whose tweet OR quote target carries an article (`article_source = tweet if article else qt`), so amplifier notes carry one too; the capture path therefore gates the candidate url on `docType === "article"` (`doc.docType === "article" ? (doc.articleUrl ?? doc.url) : doc.url`). Without that gate a capture-eligible amplifier note would key its row on ANOTHER author's article URL and collide with the promoted article doc on `UNIQUE(source, url)` — the summarizer resolves content by `sourceDocId`, so the row would serve the wrong body under that title. `extractArticleUrl` is likewise anchored to the FOOTER region (lines after the last `---`, line starting `- **Article:**`) so author-controlled body text can't inject a candidate url, and `parseDocType` matches the anchored `- **Type:**` line's value EXACTLY (`note` checked first — a note that links an article stays a `note`). That parse is deliberately **NOT** a widening of `extractDocLinks`/`SKIP_HOSTS`: those links are direct-FETCHED by `pickEnrichmentLink` when summarizing, and an `x.com/…/article/…` URL would only ever yield X's login wall in the prompt. Content resolution is unaffected either way — the summarizer reads `sourceDocId`, never the candidate URL. v1 summarizes from title + preview (thin but honest; real article text needs X auth).
    - The digest/gate prefix `[ARTICLE/NOTE]` is **shared** by both species (it already names both); the legacy `fetchFromPython` path's `tweet_type` check was widened in the same change.
  - **`x-link` — pointer tweets** (`isLinkTweet`, PR 3): NOT long-form, carries ≥1 external destination link (parsed from the doc's **plural** `**Links:**` footer by the shared `extractDocLinks` in `src/summaries/doc-links.ts` — the singular `**Link:**` permalink is on every tweet and is ignored, so a raw link count is never a predicate), AND the author is **top-5% (or top-1%)** of tracked authors (keeps volume + gate cost bounded). A pointer tweet's value is the external link it points at (a 28-min video, an article), not its short text, so the summarizer follows the link — `kind: "x-link"` scopes the summarize path (`src/anthropic/summarizer.ts`) to treat the LINKED content as the primary subject (the enrichment path already wired in PR 2). Long-form wins outright: a tweet that is both long-form and link-carrying is captured as `x-post`. Since step 2a an `x-link` row is keyed on its **normalized destination URL**, not the tweet permalink — see "Destination-URL keying" below.
- **One extra Haiku gate** (`DEFAULT_X_CAPTURE_PROMPT`, the anthropic gate's `{n,score,why}` shape) over the eligible subset (both classes). Each `x-link` post's gate line names its destination (`links to: <domain> — <url>`) so the model weighs the linked content, not just the short tweet text. Candidates scored ≥ their **floor** (see below) are upserted with `source: 'x'`, `title: "@handle: <first line>"`, `candidateSrc: "X (@handle)"`, `kind` (`x-post`/`x-link`), and `sourceDocId` = the huginn `x-feed` doc id (the summarizer fetches `/api/document/x-feed/<id>` for content — tweet URLs aren't directly fetchable).
- **Destination-URL keying for pointer candidates (2026-07-26, X hype-dedup step 2a).** **The candidate `url` is no longer always the tweet URL.** A `x-link` candidate is keyed on the NORMALIZED DESTINATION URL (`destinationGroupKey`, `src/summaries/destination-url.ts`); `x-post` and every anthropic kind are untouched. Why: a "X just dropped …" wave arrives as N pointer tweets from N authors at ≈1 per 2h batch **over days**, so tweet-URL keying yields N near-identical 0.9+ inbox rows and in-batch dedup (the gate prompt's in-list rule) can almost never fire. Keying on the destination collapses the wave to ONE row ACROSS runs.
  - **Group key = `normalize(links[0])`** — the first external link only, matching the gate's `links to:` line and `pickEnrichmentLink`'s single-link design. Two docs listing the same pair in a different order key differently and don't collapse (accepted).
  - **The normalizer** strips the fragment, trailing slashes and tracking params (`utm_*`, `si`, `ref`), **KEEPS the rest of the query**, upgrades `http://`→`https://`, lowercases scheme+host only (never path/query), strips a leading `www.` from the host, and canonicalizes every YouTube shape (`youtu.be/<id>`, `/shorts/`, `/embed/`, `/live/`, `watch?v=`) to `https://youtube.com/watch?v=<id>`. It is deliberately **NOT** `normalizeArticleUrl` (`x-amplification.ts`), which strips the whole query and would collapse every `youtube.com/watch?v=…` into one key.
    - **Host variance is the norm, not the exception:** real x-feed data carries BOTH `anthropic.com` and `www.anthropic.com`, and 12 real http/https collapse pairs — hence the `www.`-strip and the scheme upgrade.
    - **Deliberate non-decisions.** Query params are **NOT sorted**: zero real occurrences of a same-destination pair disagreeing only on param order, and reordering risks order-sensitive servers when the key is later fetched. `ref` is stripped alongside `si`/`utm_*` — the borderline one (a few sites use `ref` as a real selector); on the wave-collapse side of the trade, **watch it**. The `http→https` upgrade **keeps an explicit port**, so a `http://host:8080/x` key is unfetchable as written — zero real occurrences, not worth a special case.
    - A hash **route** is KEPT when the path is empty and the fragment starts with `/` (`site.example/#/post/123` — hash-routed SPAs, where the route IS the address); every other fragment is dropped as today.
  - **Tweet-URL keying is kept** (null group key) when there is no external link, when it doesn't parse / isn't http(s), when the host is x.com/twitter.com/t.co (defence in depth — `extractDocLinks` already filters those), and for a **PDF destination** (`isPdfUrl` — a `.pdf` extension OR a `/pdf/` path SEGMENT, so the extension-less arxiv form `arxiv.org/pdf/2401.00001v1` is fenced too). **Rationale, corrected:** it is NOT that a destination-keyed PDF would summarize raw bytes — enrichment already `res.text()`s the PDF today on the tweet-keyed path, so the model sees identical content either way. The carve-out is **conservative v1 scoping**: the PDF pointer class holds the most-valued summarized candidates on the shelf (the Andrew Ng PDF), and the plan pins its exact current behavior rather than moving two things at once. Real PDF text extraction + destination-keying for PDFs is a **named follow-up**; until then a paper drop gets no wave-collapse (N pointer rows), a stated trade. Long-form is never re-keyed (`kind === "x-link"` implies `docType === null`, since long-form wins the kind resolution outright).
  - **Persisted fields, all from the REPRESENTATIVE** (the best-scoring wave member seen so far): `url` = normalized destination, `sourceDocId` = that member's x-feed doc id, `score`/`why` = its gate output, `title`/`candidateSrc`/`author`/`authorScore` = its, `kind` = `x-link`.
  - **Written through `upsertDestinationCandidate`, NOT the shared `upsertCandidate`.** The shared upsert's conflict path has MIXED precedence (`why`/`title`/`candidate_src` follow the winning score; `source_doc_id`/`author`/`author_score` are newest-non-null-wins `COALESCE`) — correct when the `url` IS the tweet, but on a destination key each admission comes from a DIFFERENT member, so repeated upserts would pair one member's score/why with another's doc and the summary body would come from the member that LOST. The destination writer takes EVERY mutable column from the incoming member under ONE shared predicate (`EXCLUDED.score > stored.score`) — never per-column differing precedence — so the row is always one member's fields, whole.
    - **Re-admittable vs terminal.** A destination key is long-lived, so "never touch a non-`new` row" would let one row POISON its key forever (empirically: an auto-expired row silently swallowed a later 0.97 wave). Re-admittable: `new`, `error` (a transient failure with no automatic retry path), and `dismissed` **with `dismissed_reason = 'expired'`** (auto-expiry after 14 idle days is bookkeeping, not a judgement). Terminal: MANUAL dismissal — the intended dismiss-once bonus, **dismissing the topic once permanently suppresses later wave members** — plus `summarized`/`summarizing`. A winning admission onto a re-admittable row also resets `status = 'new'`, `dismissed_reason = NULL`.
    - **`updated_at` is bumped unconditionally on re-admittable rows**, even on a tie/loss. Load-bearing: a destination under continuous hype would otherwise never refresh its 14-day expiry clock, expire mid-wave, and start poisoning its own key.
    - Expressed as a conflict-path write so the read-compare-write is atomic against two concurrent runs.
  - **Summarizer follow-through** (`src/anthropic/summarizer.ts`, both KIND-GUARDED on `x-link` + a non-x.com candidate url, so no other kind's behavior moves): (1) enrichment prefers the **candidate `url`** over the doc's `links[0]` — a multi-link representative would otherwise summarize the wrong destination; (2) a **stale-doc fallback** fetches the candidate `url` when the representative's x-feed doc no longer resolves (the collection caps at 5000 docs and re-index mints fresh ids) — routed through the ENRICHMENT machinery (`pickEnrichmentLink` → `fetchEnrichmentContent`), not a bare direct fetch, so a YouTube destination gets its transcript instead of a raw JS shell being "summarized" into the terminal `summarized` status. That path also marks the content `destinationOnly`, which flips the base system prompt from the X tweet framing to the article framing (there is no tweet in the body) and swaps in a destination-only framing line. The general "no URL fallback on the source-doc path" rule stands for everything else — it exists for x.com login walls, and a destination-keyed row's url is a non-x.com artifact by construction.
  - **Suppression is terminal, accepted:** collapsed members are marked seen via `dedupByTweetId`; the top-scoring member IS the representative and the digest lane surfaces the others independently.
  - **Transition window is empirically nil:** prod has **0** `new` `x-link` rows (420 `new` are `x-post`), so no mixed-keying cohort to migrate or reconcile.
  - **UI affordance:** the inbox title anchor now opens the DESTINATION while the title still reads `@handle: …`, so a small secondary **post ↗** link is rendered on destination-keyed `x-link` rows (`sum-candidates.ts`), derived from the x-feed doc id shape `<yyyy-mm-dd>_<handle>_<tweetid>.md` (handles may contain `_`, so the parse anchors on the trailing all-digits segment). An unrecognized doc-id shape renders nothing. **Status after step 2b:** the `x_link_amplifiers.tweet_permalink` column now *exists* and holds each recorded pointer member's permalink verbatim, but the inbox link is still DERIVED from the doc id — making it first-class means joining a second table into the candidates listing (a per-row lookup on the `/summaries` hot path) for a link the doc-id parse already produces correctly in every observed shape. Deliberately not wired; the column is there for the day the parse breaks or the shape changes.
  - **The queued-count log counts DISTINCT candidate urls**, not admissions — several pointer tweets in ONE batch can now collapse onto the same key, and this is the metric used to watch whether 2a works.
  - **Watch list:** (a) the first destination-keyed row's summary quality when it goes through the stale-doc fallback path (pure destination content, article framing); (b) the provenance hop when two bots capture the same destination — `watcher_id`/`bot_name` follow the WINNING member, so a row's provenance can move between bots (known, provenance-only, no functional effect); (c) `ref`-stripping false collapses.
  - No migration, no gate-batch growth. Unit-tested in `x.test.ts` (cross-run collapse + coherent representative, multi-link keying, `.pdf` stays tweet-keyed, manual-dismissed row not resurrected, auto-expired row IS re-admitted, distinct queued-count, long-form never re-keyed), `src/summaries/destination-url.test.ts` (the normalizer — www/YouTube canonicalization, hash routes, the widened PDF fence), `src/db/summary-candidates.test.ts` (real-Postgres re-admission semantics: error + expired re-admitted, manual/summarized terminal, tie bumps `updated_at` only), and `src/anthropic/summarizer.test.ts` (enrichment preference + kind guard + stale-doc fallback).
- **Capture limit (2026-07-29) — the shelf's volume+dedup lever, and WHY it is the right one.** The alert leg and the capture leg run in the SAME `checkX` call, on one fetch, over one window (`x.ts` — capture starts, then `runAlertPath` is awaited, then capture is awaited in `finally`). On 2026-07-29 that pair produced, from identical input: **1** digest line for the 44-tweet "Graph Engineering" hype wave, and **~10** shelf rows. Window, cadence, corpus, ranking and interest-profile are all held constant across that pair, so the gap is attributable to the two things that differ — **model tier** (`config.model` Sonnet 5 for the alert leg vs a hardcoded `DEFAULT_MODEL` Haiku for the gate) and **budget** ("Top Picks (3–5)" vs an absolute floor with no cap). That is a controlled experiment sitting in production, and it **rules out** the global-window-ranking theory that an earlier draft blamed. `captureMaxItems` changes the budget variable alone, on the row capture already runs on — no window, cadence or recall change — so any measured improvement is attributable to it.
  - **Composition order binds: floor FIRST, then budget** (`applyCaptureLimit`'s contract). Budget-then-floor would admit FEWER than K whenever a high-scoring item is floor-blocked (a sub-tier pointer is floor-blocked *unconditionally*), silently under-capturing a strong batch. In the shipped order a weak batch admits fewer than K (correct) and a strong batch admits exactly K. Unit-tested via the kind-floor asymmetry: an `x-post` at 0.74 (floor 0.75) must not consume the slot that an `x-link` at 0.72 (floor 0.7) earns.
  - **Truncation is score-ordered, not parse-ordered.** `parseGateScores` gives no ordering guarantee, so "first K" would be arbitrary; ties break toward the lower index, which is the batch's `combined_score` DESC order.
  - **The prompt clause must forbid padding.** Told only "return at most K", a model reliably returns exactly K — turning a quiet batch into K forced captures. The floors would still hold the bottom, but the shelf would stop reflecting how good the day actually was.
  - **`scores` stays complete through the gate's return.** Admission is expressed as a separate n-set (`CaptureGateResult.admitted`), NOT by stripping non-admitted entries — the step-2b amplifier table records a vote with score/`why` for every pointer the gate saw, including floor- and budget-rejected ones, and stripping would silently hollow it out.
  - **Log fields:** `aboveFloor` stays **pre-budget** so the historical series spans the ship date; new `budget` and `admitted` (= `min(aboveFloor, K)`) carry the post-budget number the shelf's daily volume is mined from.
  - ⚠️ **`aboveFloor` and `scored` are NOT comparable across this ship date.** The limit is a PROMPT clause as well as a deterministic cap, so post-limit the model returns at most K items *at all* — which caps `scored`, and therefore caps `aboveFloor`. Pre-limit runs measured mean `aboveFloor` **17.9**; post-limit it is structurally ≤ K. **Only `n` (items FED to the gate) spans both eras.** The pre-limit distribution is recorded here as the baseline — do not try to re-derive it from post-limit lines, and do not read `aboveFloor − admitted` as "items displaced by the cap": that difference can now only reflect floor rejections among the ≤K returned items.
  - **Budget-rejected items are dropped PERMANENTLY, not deferred.** `trackingIds` rides the full fetched batch and is persisted into `lastNotifiedIds` on every non-error exit, and (on `dedupByTweetId: true`, which the live capture row runs) the next fetch filters on it. So an item that clears its floor but loses the limit race is never reconsidered — this is a *limit*, not a throttle. Same semantics as a floor rejection, but worth knowing before raising K to "catch up".
  - **Step-2b interactions (dormant — `captureAmplifyMin` unset — but on its enablement checklist):** (a) a pointer that cleared its floor and lost only the LIMIT race must never queue a wave check, or it would get an uncapped same-run admission through the path that deliberately isn't capped — enforced by keying the queue on `passedFloor`, and it is why `decideAdmissions` returns both sets; (b) the prompt clause means most pointers now get **no score at all**, so their `x_link_amplifiers` votes are NULL-score. `getAmplifierGroup` picks `best` only from non-NULL rows, so a legitimate 3-author wave can accumulate and still never admit. Re-check this before enabling 2b.
  - **Watch:** whether the largest single wave drops to ≤2 rows; whether K=3 lands in the 15–25 rows/day band; and whether Rune judges a good item missing from the shelf (the only available displacement signal — see the comparability note above). If so, raise K before weakening the floors.
- **Any-tier amplifier admission (2026-07-26, X hype-dedup step 2b) — SHIPPED FLAG-GATED OFF.** Step 2a collapsed a wave of TOP-TIER pointers onto one destination row. **Sub-tier** pointers — same short-tweet-with-a-link shape, but the author is outside huginn's tracked top-5%, so `isLinkTweet` rejects them — still vanish entirely. Step 2b gives them a route in that does NOT relax the bar to "any author": they earn a row by CONSENSUS. With `captureAmplifyMin` unset (the shipped default) **none of this runs** — no batch growth, no votes, no behavior change.
  - **Batch growth is the whole cost, and it is the reason the flag is off.** Enabled, `isAmplifierPointer` adds sub-tier pointers to the ONE capture-gate call, bounded by the existing `maxDocs` (80): up to **+26** items over today's ~54 eligible floor. A sub-tier pointer whose link yields no group key (no parseable external link, an x.com self-link, or a **PDF** destination — step 2a keeps those tweet-keyed) is excluded from the batch too: it could never be admitted, so scoring it would be pure cost. That exclusion is also what satisfies "sub-tier `.pdf` pointers are simply not promoted" — they vanish exactly as today.
  - **Votes (`x_link_amplifiers`, migration `067`, mirrored in `db/init.sql`), keyed `(url_key, author)`.** Every pointer inserts one vote per destination; the PK makes one account pointing five times ONE vote, forever. A pointer the gate OMITTED or scored below the floor still votes (NULL/low score) — **votes and admission are decoupled**, since a pointer is evidence its author pointed regardless of what the gate thought of it. Same-author repeat with a strictly higher score refreshes the recorded member (`> `, so the first arrival keeps a tie). **Null-author pointers are SKIPPED** (the parser's "unknown" handle fallback) — an unattributable vote can't be a DISTINCT author, and counting it would let one unparseable-handle class fake a whole wave.
  - **Why the score/title/why/doc columns exist:** by the time member three arrives, members one and two were consumed and marked seen in EARLIER runs and their x-feed docs are not in this batch. Without the recorded snapshot, "admit from the top-scoring member of the wave" is impossible and the representative could only ever be the current run's pointer.
  - **Only POINTER authors count (CAPPED item 3).** A LONG-FORM post carrying the group URL keeps its own tweet-keyed `x-post` row (judged under step 1's repackaging cap) and records a `pointer = false` vote for **OBSERVABILITY ONLY** — never counted toward `captureAmplifyMin`, never eligible as the representative. Counting long-form voters would let two footnote links + one pointer admit a destination row *alongside* the two x-post rows (the exact duplication this plan removes) and would hollow out the ≥3-authors bar. Enforced in two independent places, because the count alone is not enough: `getAmplifierGroup` counts + ranks `WHERE pointer`, **and** the content columns are POINTER-ONLY on insert (a `pointer = false` vote writes NULL score/title/why/permalink/doc). The second guard is load-bearing — a long-form-FIRST author would otherwise seed the row with essay content at a high score, and their later pointer (a lower, pointer-scored number) could not beat it, handing the representative slot to a long-form post through the back door. `pointer` is otherwise sticky-TRUE, so a long-form-first author is promoted, not disenfranchised.
  - **Admission.** Top-tier pointer ⇒ immediate destination row (step 2a, unchanged). Otherwise, when `count(DISTINCT pointer author) ≥ captureAmplifyMin` **AND** the best recorded POINTER member clears `captureFloorForXLink` (0.7), a row is written FROM THAT MEMBER (its score/why/title/sourceDocId/author) through step 2a's `upsertDestinationCandidate` — so dismissal terminality, error/expired re-admission and the one-coherent-set invariant are INHERITED, not re-decided. The quality bar does not move: three cheerleaders at 0.65 admit nothing. `authorScore` is written NULL (the vote table records no PageRank snapshot; it's a transparency-only column and a sub-tier member's defining property is having no rank worth showing). The check runs at most once per destination per run, and a *top-tier* pointer that fell below the floor triggers it too — its vote is as real as a sub-tier one. **The check is DRAINED AFTER the persist loop, never inline.** Votes are written per item as the loop walks, so an inline check at the first non-directly-admitted pointer of a group cannot see a threshold crossed by a LATER member of the SAME batch — and the group is never re-checked, because the earlier members are consumed and marked seen (empirically: alice in run 1, then bob + carol in one run-2 batch ⇒ 3 distinct authors, best 0.9, ZERO rows). The loop therefore only COLLECTS group keys; the drain runs them once each after every vote in the batch has landed, skipping any destination a direct admission already wrote this run. A suppressed write (the writer's terminality guard: manually dismissed / summarizing / summarized) is reported honestly — `upsertDestinationCandidate` returns whether a row was actually written (`RETURNING id`), and the log reads `suppressed by candidate status` instead of `admitted from @author`.
  - **`passesCaptureFloor` returns false for sub-tier pointers unconditionally**, so the gate's `aboveFloor` field keeps meaning exactly "would be captured by the persist loop"; wave admissions show up as their own `Capture: N pointer authors amplified <url>` info line instead.
  - **Prune:** rows older than ~30 days are dropped by `pruneXLinkAmplifiers`, attached to the same `/summaries` load call site as `expireStaleCandidates` — cleanup therefore depends on dashboard visits (accepted; the miss is unbounded growth of a tiny table, never incorrectness). A dormant group's votes age out and must re-accumulate, which is the intended "wave went cold" behaviour.
  - **Farm-ring risk — documented, not built.** The ≥3-distinct-authors threshold is the ONLY compensating control for relaxing the top-author-only gate, and `author_score` is farm PageRank so it can't be used as a quality prior. The author-scores JSON's `community` field feeding a same-community discount on the distinct-author count is the named **v2 lever**.
  - **Enablement watch list (first week after the flag goes on)** — the things this design knowingly trades away:
    - **(a) In-list dedup competition in the gate prompt.** The capture prompt tells the model "if several posts point at the same resource, keep only the strongest and omit the rest". With the flag ON, sub-tier pointers join that list and compete with a TOP-TIER pointer at the same destination — and if the model omits the top-tier one, that run loses a **direct** admission it would land today. The wave path only recovers it once ≥3 distinct authors have voted. Watch whether top-tier `x-link` direct admissions drop in the first week post-enablement.
    - **(b) Prune is keyed on `first_seen`, not last activity.** An author who keeps pointing at the same destination for >30 days loses their vote to `pruneXLinkAmplifiers`, so a genuinely slow-burn wave may never assemble ≥3 live votes at once. Accepted for the observed wave shape (≈1 member per 2h batch over days, not months); revisit only if a known multi-week wave visibly fails to admit.
    - **(c) Vote writes are serial per-item DB round trips**, inside the persist loop and therefore **outside** the capture budget deadline (which bounds only the gate call). Tens of ms at n=80 — known and accepted, but it is real wall clock added to every capture run once the flag is on.
    - **(d) `author_score` is written NULL on wave admissions even when the best recorded member is top-tier.** The vote table records no capture-time PageRank snapshot, so `/summaries` shows no author tier on those rows. Transparency-only; no functional effect.
  - **Deploy note:** run `bun run db:migrate` **before or with** the restart that ships this. `pruneXLinkAmplifiers` is called unconditionally on the `/summaries` load path (not flag-gated), so an unmigrated DB warn-logs `relation "x_link_amplifiers" does not exist` on every page load until migrated. Harmless (try/caught, never breaks the page) but noisy.
  - Unit-tested in `x.test.ts` (three runs / three distinct sub-tier authors: no row until the third, then one row from the BEST recorded member — not the third and never the long-form voter; the floor still binds; long-form keeps its own row and votes observability-only; the threshold crossed by a later member of the SAME batch still admits exactly one row from the best member; flag unset ⇒ zero votes + zero batch growth + the gate never called, and on a MIXED batch the gate prompt carries only the long-form item; sub-tier `.pdf` never enters the batch; gate-omitted pointer still votes; an amplifier DB failure never breaks capture) and `src/db/x-link-amplifiers.test.ts` (real Postgres: PK idempotence, the strictly-greater refresh rule, NULL-score votes, pointer-only content, sticky-TRUE promotion, group isolation, prune); the writer's written/suppressed return value is covered in `src/db/summary-candidates.test.ts`.
- **One-shot backlog sweep (2026-07-26, X hype-dedup step 3).** Steps 0–2b only change FUTURE capture; the ~420 `new` X candidates already on the shelf were captured under the uncalibrated gate and would otherwise sit there until `expireStaleCandidates(14)`. `scripts/sweep-x-hype-backlog.ts` clears them in one go — dry-run by DEFAULT (`--execute` to write; `--before <date>` cutoff, `--source` to retarget the vertical; both `--flag value` and `--flag=value` forms, and any unrecognized `--token` is a usage error + exit 1 so an `--exeucte` typo can't read as a clean dry-run) — setting `status = 'dismissed', dismissed_reason = 'hype-dedup-sweep'` (`HYPE_DEDUP_SWEEP_REASON`, exported from `src/db/summary-candidates.ts`). **`--execute` REQUIRES an explicit `--before`** (the implicit "now" default is fine for exploring in a dry-run, far too blunt for a bulk write); a date-only `--before` parses as **UTC midnight**. The dry-run prints a per-UTC-day `created_at` breakdown of the eligible set so the operator sees which era they are clearing, and warns (listing the distinct `source` values present) if the source matched zero rows. The WHERE is additionally scoped to **tweet-permalink** URLs (`^https?://((www|mobile)\.)?(x|twitter)\.com/`): the backlog is by definition pre-#385 and therefore tweet-keyed, so a destination-keyed row can never be swept by an over-broad cutoff. A **script, not a migration**: a migration would replay on any environment created later and dismiss a legitimately fresh backlog. `candidateOutcomeStats` gives the reason its own bucket (`dismissedSwept`, rendered as a **Swept** column on the `/summaries` Calibration tab) — counted in `total`, EXCLUDED from the acceptance-rate denominator like `expired`, so a few hundred bulk dismissals can't tank the metric the recalibrated gate is judged against; a sibling `dismissedOther` catch-all ("Other" column) counts any dismissal whose free-text reason is none of manual/expired/swept, so a future reason can't silently fall out of `total`. The sweep reason is also **re-admittable** by `upsertDestinationCandidate` (alongside `expired`) — bulk bookkeeping must never poison a destination key. **Recoverable by SQL only** — nothing is deleted, but there is no un-dismiss endpoint or UI. Post-sweep the shelf is defined by post-ship captures.
- **Capture-gate prompt is CODE-ONLY.** `runCaptureGate` reads `DEFAULT_X_CAPTURE_PROMPT` unconditionally — the watcher row's `config.prompt` reaches ONLY the alert/digest path (`runAlertPath`). So a calibration change to the capture prompt ships with the code, with **no seeded-prompt migration** (unlike the Daily/Highlights alert prompts, whose DB-seeded `prompt` keys had to be stripped on 2026-07-20 to pick up code defaults).
- **Capture-gate calibration (2026-07-26, X hype-dedup step 1).** The `/summaries` candidate shelf was wall-to-wall ALL-CAPS engagement-farm pointer tweets at 0.9–0.95: the displayed score is verbatim the gate output, and the prompt's only anchors were ~1.0 / ~0.7 / ~0.6 — nothing separated 0.9 from 0.95 (measured: corr(gate score, `author_score`) = **−0.001** over 659 candidates; histogram 0.95×41 / 0.90×64 / 0.85×140 / 0.80×122). The frame verdict was that the pointer *content* is wanted — the problem is redundancy + credibility-blind ranking, **not** topical misfire — so this is a calibration change, not a harsher relevance cut. Three prompt edits, asserted in `x.test.ts`:
  - **Repackaging cap (~0.8), LONG-FORM ONLY.** A long-form note whose value is mostly a secondhand repackaging of someone else's artifact (course, paper, article, video, release) is scored BY THAT ARTIFACT and capped at 0.8, unless it adds original analysis/benchmarks/first-hand experience.
  - **The pointer carve-out is load-bearing, not politeness.** The cap explicitly does NOT apply to pointer items (a `links to:` line) — those keep the prompt's existing contract of being scored on the DESTINATION, uncapped, so a pointer to a primary source can still score ≥0.9. Rationale: destination-keyed candidate rows (the later destination-URL-keying step) inherit the representative pointer's gate score, so a blanket ≤0.8 cap would pin every promoted artifact below the **0.85** the inbox's `LIMIT 200` currently cuts at, while uncapped hype threads sat above them — step 1 would suppress exactly what the next step promotes.
  - **Real 0.8/0.9 anchors + in-list dedup.** ≥0.9 is RESERVED for a **primary source ONLY** — the artifact itself (the author's/destination's own work, paper, repo, release, announcement), never coverage of one — so the UI's ≥0.9 "high" band is **biased toward** artifacts. Prompt compliance is best-effort — an identical item scored 0.85 on one run and 0.9 on a straight re-run — and the plan's stated fallback was a **deterministic post-gate clamp** if the first week of `ok` lines showed poor compliance. Step 1 shipped none; the measurement came in and the clamp **shipped 2026-08-19**, so **the 0.8 repackaging cap is now enforced in code** (see "Repackaging clamp" below). The **0.85 non-primary-source ceiling remains prompt-only** — nothing clamps it. Loud framing/ALL-CAPS/engagement volume are explicitly named as non-evidence (ceiling 0.85 without that standing); 0.8 = strong secondhand coverage (and the repackaging ceiling).
    - **The author-rank line is NOT a credibility signal**, and the prompt says so. An earlier cut also licensed ≥0.9 for "material from a top-tier author" — but every eligible pointer carries an `(author rank: top 1%/5%)` line BY CONSTRUCTION (`isLinkTweet` requires `tier != null`) and that rank is farm PageRank (corr **−0.001**), so the disjunct re-authorized exactly the pointers being calibrated away. Hard rule from the plan: `author_score` is never a positive quality prior.
    - **Both ceilings are phrased topic-independently** ("not lifted by how well the item matches the reader's interests"), because `withInterestProfile` appends its "can RAISE relevance" block **LAST** — after the ladder — and that block lives in the shared `src/profile/inject.ts` used by the other watchers, so it must not be narrowed for an x-only fix.
    - **Anti-clustering line.** The shelf's `LIMIT 200` cut sits at 0.85 and 0.85 is already the largest histogram bucket (×140), so a *named* ceiling invites a pile-up: the prompt states 0.85 is a maximum, not a default, and to use intermediate values (0.75, 0.65) freely.
    - In-list dedup, widened past pointer-only wording so long-form recap waves are covered too: "If several posts in this list point at, cover, or announce the same resource or announcement, keep only the one whose content (or destination) is most worth reading — score that one and omit the rest" — cheap in-chunk topic dedup, bounded to ONE gate call's list (it cannot dedup across runs; cross-run dedup is the destination-URL keying step's job).
  - **Watch items — first week of `x-capture-gate ok` lines** (alongside the p95-duration chunking read): (1) **a 0.85 score mode.** If the score histogram now piles at 0.85 the anti-clustering line failed and the ceiling just moved the bucket — that's the trigger for the deterministic post-gate clamp/spread. (2) **an `aboveFloor` volume drop concentrated in non-top long-form.** The repackaging cap plus the 0.75 `candidateMinScoreNonTop` raise leaves that class only the **[0.75, 0.8]** window, so a capture-volume collapse there is a floor/cap collision, not a quality signal — re-cut `candidateMinScoreNonTop` rather than loosening the cap.
- **Repackaging clamp (2026-08-19) — the deterministic half of the step-1 repackaging cap above.** The prompt asks for a ≤0.8 ceiling on secondhand long-form and does not get it. Measured on prod 2026-08-19 over `source='x' AND created_at >= '2026-07-29 12:00'` — **375** rows, all `x-post`: **95** carry the shape, **84** of them stored strictly above 0.8 (0.90×38, 0.85×28, 0.88×6, 0.92×4, 0.95×2, and one each at 0.81/0.82/0.83/0.84/0.87/0.89) and 9 stored at exactly 0.8. Examples: `@vicky_grok: EXO JUST SHOWED HOW SELF-IMPROVING AI AGENTS ACTUALLY WORK.` 0.92, `@Dipanshu_AI: Anthropic just released a 4-hour course…` 0.88. Corpus-wide the shape is **374 of 1453** `x-post` rows (25.7%). The clamp (`clampScores` in `gate-scores.ts`, shape + cap in `repackaging-shape.ts`) is the fallback the step-1 prompt docblock always named. **This block owns those numbers** — the code comments point here rather than restating them.
  - ⚠️ **`score` is `float4`, so the acceptance query must round.** `score > 0.8` in Postgres compares the stored `float4` (0.800000012…) against numeric `0.8` and is **TRUE for a row stored at 0.8** — that is where an earlier "93 of 95 above 0.8" came from. Judge the clamp with `round(score::numeric, 2) > 0.8`, which is how the 84/9 split above was measured.
  - **Shape**, on the candidate's **handle-stripped title** — `candidateTitle(doc)` minus its `@handle: ` prefix, i.e. whitespace-collapsed and truncated at 140 chars, the exact slice the census scored: an ALL-CAPS run of ≥8 letters, a leading 🚨, or `just (dropped|released|launched|published)`. The census SQL, corrected to the same handle-stripped form the code applies, is `regexp_replace(title,'^@\S+:\s*','') ~ '[A-Z]{8,}' or regexp_replace(title,'^@\S+:\s*','') like '🚨%' or title ~* 'just (dropped|released|launched|published)'`. It is NOT the census predicate *verbatim*: the census ran `title like '🚨%'` against full titles, which all start `@handle: `, so that clause was **dead** (0 matches) — in the code it is live — 8 stripped in-window titles open with 🚨, and for **3** of them (@Nova0xz, @anyelamarillo, @cyrilXBT) that clause is the ONLY one matching, all plainly hype. Judging `gateExcerpt` instead of the title would over-match (1200 chars eventually contain an acronym run), and an **empty first line is never clamped** — `candidateTitle` then falls back to the 500-char compact digest, which carries a second `@handle:` prefix and the tweet URL, so an ALL-CAPS handle would clamp itself on text no census ever scored.
  - **Known cost, stated honestly.** **0 of the 95** in-window shape rows were ever summarized. But corpus-wide, **2 of the 9 X rows ever accepted DO carry the shape** — `@Sprytixl: ANTHROPIC JUST LEAKED…` (0.95, 2026-07-04) and `@0xMovez: Andrew Ng just dropped 12-page PDF…` (0.95, 2026-07-25). Both predate the window; both would have been clamped to 0.8 and ranked lower (not necessarily dropped — 0.8 clears the 0.75 non-top floor). That is the false-positive rate the widening ban is protecting, not a clean zero.
  - **Long-form `x-post` only; `x-link` pointers are NEVER clamped.** Same carve-out as the prompt's, for the same reason: destination rows inherit the representative pointer's score, so capping pointers would pin every promoted artifact below the inbox's 0.85 cut while uncapped hype sat above it.
  - **Applied right after `parseGateScores`, before `indexScoresByN`/`decideAdmissions`** — so it shapes the persisted score AND the K-slot race in `applyCaptureLimit`. A clamped 0.8 note now loses to a 0.9 primary source; that displacement is the mechanism behind "at least one row names the artifact rather than a tweet about it". Never raises; `why` is untouched. `clampScores` itself takes the cap as a REQUIRED argument (`REPACKAGING_SCORE_CAP` lives with the predicate, not with the generic helper) so the anthropic caller cannot inherit an X ceiling by accident.
  - ⚠️ **An x-post floor above 0.8 turns the clamp from a re-ranker into a class ban.** With `candidateMinScoreByKind["x-post"]` (or `candidateMinScore`) set above 0.8, every shaped item lands exactly at the cap and fails the floor, so the whole class stops being captured rather than being ranked lower. The defaults (0.6 base, 0.75 non-top raise) are safe.
  - **New writes only.** `upsertCandidate` keeps `GREATEST(stored, incoming)`, so the 84 existing above-cap rows keep their pre-clamp highs — clearing them is a separate decision.
  - **Live home of the organic metric: the `/summaries` Calibration tab.** Its "Last N days" block (`GET /api/anthropic/candidates/stats?days=`, `candidateRecentStats`) renders `repackagingShapedAbove08` per window — **`kind='x-post'` rows only** whose handle-stripped title is shape-matched by the SHIPPED `isRepackagingShaped` and whose `round(score,2)` is still above the cap. **Target 0**; it runs the predicate in TS over the window's rows rather than re-stating the three clauses as SQL, so the dashboard cannot drift from the code — and for the same reason it mirrors `clampScores`' other two exclusions clause for clause: `x-link` pointers (never clamped, by design) and the empty-first-line fallback (a title still starting with `@\S+:` after one strip). Counting either would pin the target-0 metric permanently above zero for reasons that are not misses; prod carries 3 x-link rows today, 0 flagged, latent. **The count is floored at `REPACKAGING_CLAMP_SHIPPED_AT`** (`2026-08-19T12:04:10Z`, the merge of #454, declared beside `REPACKAGING_SCORE_CAP` in `repackaging-shape.ts`): the "new writes only" rule above cuts both ways — `GREATEST(stored, incoming)` keeps every one of the 84 pre-clamp highs forever, so a count over rows captured before the clamp measures the ratchet rather than the clamp, and a 90-day window would report a permanent non-zero that no fix can move. The payload states the effective floor (`recent.repackaging = {cap, since, floored}`) and the tab says so under the table when `floored`. The hand-run census SQL above stays the auditing form; the tab is what to look at day to day.
  - **Log-side companion:** the `x-capture-gate ok` line carries `clamped=<n>` — DISTINCT `n` lowered (an off-contract duplicate entry must not print `clamped > scored`), `ok` outcomes only, same rule as `scored`.
- **Per-kind capture floor (single source of truth, `captureFloorForTier` / `captureFloorForXLink`).** Full precedence table:

  | kind | `**Type:**` | author tier | floor |
  |---|---|---|---|
  | `x-post` | `article` | any | base (0.6) — **non-top raise NEVER applies** |
  | `x-post` | `note` / body ≥ 800ch | top1 / top5 | base (0.6) |
  | `x-post` | `note` / body ≥ 800ch | null (non-top) | `max(base, candidateMinScoreNonTop)` (0.75) |
  | `x-link` | any | top1 / top5 | `candidateMinScoreByKind["x-link"]` → 0.7 |

  Base = `candidateMinScoreByKind["x-post"]` → `candidateMinScore` → 0.6. **Why articles are exempt from the non-top raise:** that raise exists to suppress SHORT hype posts from unknown authors that merely clear the 800-char body floor. An X Article is long-form BY CONSTRUCTION, so the raise would filter on a signal that doesn't apply — and would silently kill the whole class (articles from top-5% authors are rare). The exemption skips the *raise*, it never undercuts an explicitly raised base. `x-link` never takes the raise either (link-tweets are top-author-only by eligibility).
- **Author-tier capture floor + gate prior** (`resolveAuthorTier` / `captureFloorForTier`, both pure + unit-tested). The author's PageRank score is the strongest capture prior, so before the floor check the run resolves — once per run — huginn's percentile cuts (`getAuthorTierThresholds`) and each eligible doc's author score (`getAuthorScore`, moved above the loop from the old persist-time lookup). A **top-5% (or top-1%) author** keeps the base `candidateMinScore` (0.6); every other author — unknown, unranked, and **deliberately every author when the scores file is unavailable** (null thresholds ⇒ tier null) — must clear `max(candidateMinScore, candidateMinScoreNonTop)` (default 0.75). One knob, raise-only; the degrade is a SAFE direction (fewer non-top captures), never a silent widening. The resolved tier (**top 1% / top 5%, tier only — never the raw float**) is also appended to each numbered post in the capture-gate prompt as an `author rank:` prior line, so the gate judges content WITH the prior while the deterministic per-tier floor stays the backstop. Not in scope: re-ranking the inbox by author (transparency-only `author_score` snapshot on the row is unchanged).
- **Capture-gate retry + hard completion budget (2026-07-26).** The gate failed **intermittently on 07-22 and 07-24, then continuously from 07-25 15:21 (~18h of zero successful capture runs)**: one Haiku call over the whole eligible list with a hardcoded 90s timeout and no retry, timing out at n=64/57/54/61/54 but **also** at n=6/14/19. The small-n failures **co-occurred with host contention** (a concurrently timed-out scheduler tick / SDK call in the same window), i.e. a spawn/model-latency tail rather than batch size — and a transient contention tail is exactly the failure class a retry remedies. Three changes, all in `x.ts`:
  - **One retry** per gate call (`CAPTURE_GATE_MAX_ATTEMPTS` = 2) and the per-attempt timeout raised **90s → 180s** (`CAPTURE_GATE_TIMEOUT_MS`).
  - **A hard completion budget**, because overrunning the run's time box is catastrophic rather than soft: `withWatcherTimeout` rejects, the runner's catch re-saves the OLD `lastNotifiedIds`, so the whole batch is re-fetched next run and the bulge grows. Invariant (**capture leg only** — the digest leg is unbounded by this and can still blow the net when the pre-digest fetch runs long; known residual, out of scope): `captureBudget = min(watcherNet, TICK_TIMEOUT_MS) − CAPTURE_BUDGET_SAFETY_MARGIN_MS` (60s), where `watcherNet = (config.timeoutMs ?? 300_000) + WATCHER_TIMEOUT_MARGIN_MS` (30s). **The scheduler tick (600s, `TICK_TIMEOUT_MS`) is the TRUE ceiling**, not the watcher net — X Highlights' 630s net loses that race, so its budget is **540s**, not 570s. The net's default is read from the SAME `config.timeoutMs ?? 300_000` the digest leg uses (a row with no configured timeout gets a 270s budget); deriving it from `computeWatcherTimeoutMs`'s unrelated 120s no-config FLOOR gave 60s — worse than the pre-retry flat 90s, with the retry permanently budget-dead. A derived budget below one per-attempt timeout is **warned about at capture entry**, so a degraded config is visible rather than silent. Each attempt gets `min(180s, deadline − now)` (`captureAttemptTimeoutMs`), and an attempt is **never started** when under `CAPTURE_GATE_MIN_ATTEMPT_MS` (**45s**, calibrated from the fastest observed successful call, 22.9s — re-cut it from the first week of `ok` lines) remains. Capture runs CONCURRENTLY with the digest call (started early in `checkX`, awaited in its `finally`), so the run's wall clock is `max(capture, alert)` and no alert reserve is subtracted — only the margin. The deadline is anchored at **`checkX` entry** (effectively the runner's clock) and NOT at capture start, which sits behind up to `maxDocs` (80) per-doc HTTP fetches and would silently overshoot. `computeWatcherTimeoutMs` **and** `TICK_TIMEOUT_MS` live in `src/watchers/timeout.ts` (a zero-value-import module) so checkers can read them without closing a `runner → x → runner` cycle; `watchers/runner.ts` re-exports `computeWatcherTimeoutMs` for legacy callers and `src/scheduler/runner.ts` imports the tick constant from there.
  - **An unconditional per-call outcome log** — the measurement surface, since nothing else records gate duration (`haiku_usage` has no duration column and writes only on success, `spawnHaiku` mints no `claude` span here, and `Capture: queued` only logs when `captured > 0`). One grep-stable prefix, emitted on success AND failure AND budget-exhaustion: `x-capture-gate <ok|failed|budget-exhausted>: n=… [scored=… clamped=… aboveFloor=… maxItems=… admitted=…] durationMs=… attempt=k/2 attemptTimeoutMs=… promptChars=… [error=…]`. **The rendered placeholders and the JSONL sink props carry identical names** (`attemptTimeoutMs`, never a rendered-only `timeoutMs` alias) so a mining script written off the documented line finds the field in the sink. `n` (items fed to THIS call) is load-bearing — the chunking decision reads a duration-vs-n correlation, and any later batch growth must be splittable pre/post off this field. `scored` is the USABLE count (`indexScoresByN` size, out-of-range/duplicate `n`s dropped); `aboveFloor` is the PRE-limit floor-passing count and `admitted` is what the run actually captures (`decideAdmissions` owns both, so the log and the persist loop cannot disagree) — see the comparability warning in "Capture limit" before mining `aboveFloor` across the 2026-07-29 ship date. Both are **omitted on non-`ok` lines** (a `0` there is indistinguishable from "ran, scored nothing"). `durationMs` is read the instant `spawnHaiku` returns, so on `ok` lines it is MODEL latency — on `failed` lines it is censored (it equals the attempt timeout), so **correlations must be fit on `ok` lines only**. `attempt` counts attempts actually MADE (a `budget-exhausted` line before attempt 2 reports `1`).
  - **Phase-B chunking threshold:** read the first week of `x-capture-gate` `ok` lines; **chunk when p95 `durationMs` > 90s at current n**.
- **Capture-gate failure stance (decided):** on a capture Haiku error (after the retry), log and proceed with the normal alert path — the run's long-form tweets are lost to the inbox this run (best-effort). We deliberately do NOT hold tweet IDs back from tracking: entangling alert dedup with capture health would re-surface already-alerted tweets. Best-effort throughout — a DB error never breaks the alert path. Dedup rides the table's `UNIQUE(source,url)` + the upstream `lastNotifiedIds` filter.

Summarizer + inbox are source-aware: `resolveContent` fetches the `x-feed` doc when `source_doc_id` is set (X system-prompt variant), the summary still lands on the shared `anthropic-summaries` shelf, and the inbox route (`GET /api/anthropic/candidates`) reads `source: ["anthropic","x"]` with a small source badge per row. `dashboard_url` stays `source=anthropic` for all rows (that param keys the shelf registry, not the candidate origin). Column added in migration `048` (`source_doc_id`, nullable), mirrored in `db/init.sql`.

### 3-watcher pattern (daytime alerts + daily + weekly)

Instead of one X watcher doing everything, run three rows with shared `collection: "x-feed"` but distinct configs. Each has its own `lastNotifiedIds` column so they don't step on each other's dedup.

| Name | Schedule | `windowDays` | `dedupByTweetId` | `minScore` | `quietMode` | Prompt |
|---|---|---|---|---|---|---|
| X Highlights | every 2h (08:00–22:00) | 2 | true | `0.85` (tune; live row runs `0.6`) | `true` | `DEFAULT_X_HIGHLIGHTS_PROMPT` — returns `SKIP` unless genuinely exceptional |
| X Daily Digest | interval 24h + `hour: 12, minute: 0` | 1 | false | — | false | `DEFAULT_X_PROMPT` (two-tier) |
| X Weekly Digest | interval 7d + `hour: 18, minute: 0` | 7 | false | — | false | Custom ("themes of the week" + top picks) |

> **Why Highlights runs `windowDays: 2`, not 1.** It is quiet-hours gated, so at ~22:00 it stops and doesn't run again until ~08:00. On a 1-day window a doc indexed at 19:45 gets ~1–2 runs before the night skip, and by the next morning it is **out of window forever** (the window has rolled to "today"), while `dedupByTweetId` has already filtered it if it *was* seen. The 2-day window is what makes an evening arrival still reachable on the first morning run.

Day-of-week is not a first-class scheduler concept — the weekly watcher's "day" is whichever day of the week it was first run; `isScheduledTimeDue` counts seven Oslo days from the last run and then waits for the hour, so a late start moves the weekday only when it passed midnight.

Existing X watchers keep their current behavior because all new fields are opt-in: `windowDays` defaults to 2 (today+yesterday), `dedupByTweetId` defaults to true, `minScore` and `quietMode` are unset.

### No fallback on model failure

If the model call fails (timeout, crash), the watcher returns `[]` — no Telegram message sent. This is intentional. The raw-text fallback was noisy and confusing. Failed tweets are NOT tracked, so they retry on the next run.

## Runner (runner.ts)

### Manual trigger via force_next_run

The dashboard "Run" button sets `force_next_run = true` in the DB. The next scheduler tick picks it up through the same `runWatchers` path (with tracing). Forced watchers skip `isScheduledTimeDue` and quiet hours. The flag is cleared by `updateWatcherLastRun()`.

### What is written after a send

Right after Telegram has accepted the at-once alerts, their ids go on the row (`recordNotifiedIds`), then come Slack and the `messages` row. A Slack failure is only logged. A failed save also lets the run go on, so the activity row, the ids and the coverage are written and the alert is not sent again, and then ends it as failed: run health, the "Watcher failing" alert and the trace see it. The exception is a run that sent nothing because of quiet hours: its `messages` row is all the user gets, so a failed save fails it at once and its ids stay off the row. A goal message and a scheduled task work the same way: the stamp, or the task's next time, is written right after the send, and a failed write or save makes the trace an error. A write that failed is tried again at the next tick without a send (`unstamped` in `goal-runner.ts` and `task-executor.ts`), unless the owner has edited the row or the task's next time has come. For a task that write carries the time of the send and the next time worked out then, so an interval keeps its rhythm. Run on the dashboard (`byHand`) always sends, and the next time is then the one after that run.

`doneIds` is what the run would have on the row at any moment; every write starts from it, the one in the failure path too. When a write fails, `unwrittenIds` keeps the ids in this process, and the watcher's next run counts them as known and writes them. A restart in between loses them, and then the alert goes out once more.

### What a run's span records

The `watcher:<type>` span is opened with `watcherName`, because a user can have two watchers of one type, so every ending has it: success, failure, quiet hours, skipped. A mail check that finished adds `mailsFound`, the number of different mails its searches returned (`searchedMailIds`), and never their text; also when sending the alert failed afterwards. The field is absent, not 0, when the count cannot be told.

### Alert digests (`alert-route.ts`, `digest-sender.ts`)

Off unless the bot's `config.json` has `alertDigest.slots`. With it on, `alertRoute` sends each visible alert one of three ways:

| Route | Which alerts |
|---|---|
| `now` | urgent mail, a dead source inside a watcher (`HEALTH_ALERT_SOURCE`), every alert of a forced run |
| `now-silent` | an X or Anthropic row with `interval_ms` of 7 days or more, sent whole without sound; with sound when a dead-source alert goes out in the same message |
| `held` | everything else: a row in `held_alerts`, no Telegram message and no `messages` row |

`runWatchers` stores the held alerts before it sends the others. When storing fails, all go out at once in one message. When the at-once send fails, the run fails as before, but its held and silent alerts stay recorded as notified, by id and `trackingIds` only: the model rewords mails, so an unsent one can get a held one's content hash on the next run. Those ids are written right after the hold (`recordNotifiedIds`), before the send, so a run that is cut does not hold or send them again. The exception is an X row with `dedupByTweetId: false` whose answer is held as one block: the block has a new id each run, so its posts are held a second time. A row with `slackChannels` posts its held alerts to Slack right after those ids are written, and the others after their Telegram send, so a mixed run gives two Slack messages. When the at-once send fails, Slack has only the held alerts until the run that delivers the rest. Nothing is posted in quiet hours, except by a forced run.

**Item mode** (`itemMode` in `alert-route.ts`, `digest-items.ts`): an X row and the daily Anthropic digest then hand over each post they pick as an alert of its own, so it gets its own line. Not in a forced run, on a weekly row or on a row with `slackChannels`; Anthropic Highlights already did. `DEFAULT_X_ITEM_PROMPT` / `DEFAULT_ANTHROPIC_ITEM_PROMPT` replace the row's own `config.prompt`. The model answers with at most 5 `{n, headline}`; code looks `n` up in the list the prompt showed (`FetchResult.listed`, for X after amplification and the `topN` slice) and supplies the link and the X score.

- Ids: `x-item:<post id>` for X, the candidate's own id for Anthropic. A picked post's `tw:` id rides on its own alert and the rest on one silent alert, so a post neither queued nor sent is offered again. A picked Anthropic doc or blog post is not: its snapshot has moved by then.
- Every X row leaves out the posts it has handed over: those with an `x-item:` id in `lastNotifiedIds` or a row of this watcher in `held_alerts` (`listHeldAlertIds`). The first is not enough: X Highlights records the ids of up to 80 posts a run, so the 600 last about a day while `windowDays` is 2, and a post offered twice takes a pick and adds no row. Another row's posts stay candidates, so one that Highlights had in "+N more" can become a line from X Daily. When the read fails, the run logs it and goes by `lastNotifiedIds`. On a row with `dedupByTweetId: false` the `tw:` ids filter nothing, so a post seen and not picked stays a candidate.
- An empty list, or `SKIP`, records the batch and counts as `ok` for `x:digest`. A blank answer (also an empty code fence, or only control and zero-width characters), or one whose numbers are all outside the list, is a failure: nothing is held or recorded. Picks after the fifth are dropped with a warning that names their numbers. Any other answer that is not a list is held as one block, with the ids of today's digest alert.
- Only a clean list is read: one code fence around the whole answer is removed, and the rest must parse as a JSON array of objects, or as an object whose only key holds one (under any name). Everything else is a block: prose around a list, a bare item, an object with a second key (`{"items": [], "note": …}`), an array with anything but objects in it. Do not add shapes: a wrong reading silences posts without a trace, a block costs one dull line.

`runSchedulerTick` asks `hasDigestWork` on every tick of every bot, also without the switch, and calls `sendDueDigests` after the tasks and goals and before the watchers. After a step with work it reads the due watchers again, because a later tick may have run them. Per owner:

1. Due are the alerts queued before the latest slot that has passed on the owner's clock (`digest-slots.ts`). So a slot slept through is sent on waking, and two give one digest. With the switch off, everything held is due.
2. Nothing is sent in the owner's quiet hours. A step can take minutes, so quiet hours and the slot are read again right before each digest is claimed and before each notice.
3. The rows are claimed, built into one message (`alert-digest.ts`) and sent. It has no sound when an enabled briefing of the same bot is set for the 15 minutes from the slot on that weekday.
4. After the send the rows are marked sent, then one `messages` row (`watcher:digest`) is stored and linked. A digest of repeats only is marked sent and not sent.

**Failed test runs** (`failedTestRun`, `failedRunsLine`, `runsLine` in `alert-digest.ts`): GitHub's mails that a CI or test workflow failed share one line after the ordinary mails, and it always has one of the group's 8 places. They are read from the sender's address and the whole subject, as the watcher's model copied them out of the mail, and not from its summary. A workflow with a word that begins with «deploy» stays an ordinary line, also «Test and deploy». One repository is named once in the head, several before each name. Names are cleaned and cut before they are counted: titles that then read alike are one name with their sum. Each name is cleaned like any other line (`lineText`) and keeps marks that make no formatting. But two names can make formatting together, as `*a` and `b*` do. So when the finished line does not render as it is written, it is built once more, counting included, with every `*`, `~`, backtick, `<` and `>` taken out of all its names, and every `_` that is not inside a word. A finished line is never changed: then two names could read alike and not be counted together. One title has the rest of the line, two have the same length of at most 90, more have 60. A name that does not fit is skipped; «and N more» counts its runs. With room for no name the line is «Tests failed 3 times in 2 repositories». Every mail behind the line gets `line`.

**A story is told once** (`digest-stories.ts`), only with `alertDigest.oncePerStory`, and only for X rows with a headline. Posts are one story when they have the same link or are alike: their headlines' vectors (`generateEmbedding`) have a dot product of 0.72. In one digest every pair of a story must also have the same link, or reach 0.68 and not name different versions (below), or half-alike posts would chain together. What has told a story is an X `line` of the last 7 days (fewer when `CHAT_TEXT_RETENTION_DAYS` is lower: the rows are gone by then) with the link of one of its posts or alike to one, and any watcher's `line` earlier that day with the link of one; the words of another watcher's line are not read. `more` and `repeat` have told nothing. A story told before is left out and counted on the last line, «Left out: 1 story you have had before», unless a post of it tells news (below). The front page's news (`src/today/day.ts`) goes by the same function, switch or not, with the X lines of the seven days before.

**A new version is a new story** (`namesNewVersion`), because the vectors hardly see a number: 585 real headlines score 0.955 to 0.997 against themselves with only the version number changed. A post of a story told before tells news when it names a version of something that the lines that told the story, taken together, name only in other numbers, older or newer, and when its own link was none of those lines. When they name no version of that thing, the words decide. Two posts of one digest name different versions when one names a version of something that the other names only in other numbers.

What is read as a version (`NAMED_VERSIONS`) is a number, and its name is the run of letters right before it, or before one hyphen or space in between: «Qwen3.5», «GPT-6.3», «Opus 5.6». After a space the letters need a capital among them, or the number a `v` in front or three parts: «in 3 months» names nothing, «skills v1.3» does. A later number in a list belongs to the same name when it has a point in it and stands after `/`, a comma, «and», «or» or «&», one of them alone: «Opus 5.5 and 5.6», but not «Opus 5 and 6». A wrong match hides news and a repeat only costs a line, so in doubt it is new: «Qwen 3.8 27B» after «Qwen 27B». Not seen, and so left out when the words are alike: a number with no such name before it («from GPT 6.4 to 6.5», «Node.js 26», «GPT-oss 2»), another name («Sonnet 5.6» after «Opus 5.6»), another word after the number («Gemini 3.6 Pro» after «Gemini 3.6 Flash»), a release after its announcement, and «is not safe» after «is safe».

A new story is one line, with «(3 posts)», which counts different links (`countPosts`): two watchers often find the same post. The line is the best-scored post, or in a story told before the best-scored of those that tell news, and it stands where the story's best post would. The other posts of a story, and all of one left out, get `repeat`, and a link of any of them is no line again in X or in a group after it. Mail comes first and keeps its line.

Comparing never costs a digest: an error, a missing vector or 5 seconds without an answer (`COMPARE_LIMIT_MS`, half of what a shutdown waits for a tick) gives a warning for each attempt to send, beside the error line the model's own function writes, and links alone decide. A new step there must keep to that, because it runs between the claim and the send.

**The best save goes first** (`best-save.ts`, only with `alertDigest.bestSave`; what is best: `src/today/`). When a digest is due, right before its alerts are claimed, the owner gets one silent photo: the best slide of the best video whose source page was added since the slot of their last `watcher:digest` row (at most three days back, 24 hours with none). It counts from the slot because a digest can be refused for a while, and a page added meanwhile has not been looked at. It is stored as `watcher:best-save`, and its link says which video it was, so the same video is not sent again for 14 days. That holds while the row is there: when `CHAT_TEXT_RETENTION_DAYS` is lower, it can come again sooner after a restart.

- One a slot: a refused digest is tried every minute, and each try would else send the next best. So nothing is sent when the slot already has a digest or a photo.
- The whole step has 3 seconds (`BEST_SAVE_LIMIT_MS`): with the 5 for headlines, a shutdown's 10 still hold the digest of one owner, but not always those of two. An error or the limit is one warning, and the digest follows. The warning says «left out» only when the photo surely did not arrive.
- A photo is tried again only when it surely did not arrive: Telegram refused it with a code under 500, or no connection was made. After a lost connection, a 5xx, an answer that cannot be read or the limit it can have arrived, so this process does not send it again. After a restart only the rows count.
- The step's result, its span and `/agents` count a photo that Telegram said it took, also when its row is slow or could not be stored, and the activity list gets one line. One whose arrival is not known is not counted. With overlapping ticks only the one that began the step counts it.
- In a chat turn's and a briefing's prompt (`getRecentAlerts`) the photos of the last 24 hours stand beside the five newest other rows, not among them.
- A page that cannot be read costs only itself (`loadSaves`): one warning for all of them, with their error codes and no path.
- It goes out before anyone knows what the digest holds, so a digest of repeats only leaves the photo alone.

A send without an answer, a 429 and a 5xx give the claim back and do not count; a 429 waits as long as Telegram asks, counted from its answer. While an open row has that `retry_at` to come, the bot sends its owner no digest and no notice; then one digest takes all that was queued before the latest slot. On a failed row it holds back that owner's notices only, and then one notice covers them all. Each wait is logged with the time it ends. Any other error counts, and the fifth fails the rows. A claim older than 10 minutes also fails, because its digest may have arrived. Failed rows give their owner one notice (`watcher:health`), with a part per failed digest; it is retried by the same rules, and its state is in the rows (`notice_attempts`, `notice_done_at`; `retry_at` is its reservation). A reservation counts as an attempt until an answer that does not count takes it back, so a notice whose sender dies each time ends after five.

When the database is away after a send, the outcome (give back, close and store, settle) waits in memory (`waitingWrites`) and is written at the start of the bot's next digest step. Until then its owner gets nothing new and the bot's old claims are not failed. It is given up after 60 steps that failed (about an hour; half of that when another owner of the bot has work every minute, longer when each try is slow), with an error line; a restart loses it. The 10-minute rule then applies. When one of its queries has had no answer for 60 seconds (`WRITE_ANSWER_MS`), the owner and the sweep go on without it: if the query comes through later, the steps after it still run, and if it fails, the write waits again. A late query on `held_alerts` matches on the claim, or on a notice's reservation, so it changes no row that has moved on. Storing the message is a plain insert, so a digest Telegram has is stored in `messages` even then. A notice Telegram has is not sent again by the same process (`toldRows`). A missing table (42P01) is logged once per process and stops nothing.

### Wiki-readonly skip (`MUNINN_WIKI_READONLY`)

`runChecker` returns `[]` with one `log.info` for the wiki-DRAFTING types
(`wiki-gardener`, `consolidation-gardener` — `shouldSkipWikiDraftingRun` /
`WIKI_DRAFTING_WATCHER_TYPES` in `./wiki-drafting.ts`) when `isWikiReadonly()`.
`POST /api/watchers/:id/trigger` already refused those two, but the SCHEDULED
path reached the same checkers unguarded, so a readonly instance left with
`SCHEDULER_ENABLED=true` kept minting weekly proposals — and spending model calls
— that only the write owner can apply. Both call sites read the same set, which
is why it lives here rather than in `data-routes.ts`. `wiki-linter` (report-only)
and `wiki-committer` (git, which the flag deliberately leaves open) are NOT
skipped. The skip is not an error: the run still advances `last_run_at`. **All nine**
checkers are reachable through the injectable `WatcherCheckers` seam
(`runChecker`'s 4th arg) purely so a test can assert WHICH checker a run reaches
— every checker degrades to `[]`, so a return value proves nothing. It began
scoped to the four wiki checkers, for the readonly guard; it was widened
2026-08-14 because the four types WITHOUT a seam had no dispatch coverage at all
— a refactor deleted `case "email"` and every tick returned `[]`, which the
runner reads as a quiet inbox, so run-health saw a healthy run and the user
would have silently stopped receiving mail alerts, with tsc clean and the full
suite green. **A tenth checker type must be wired through this seam and given a
dispatch test**, or deleting its branch is invisible.

### Time-of-day scheduling

Watchers with `config.hour`/`config.minute` start at/after that time, at most once per Oslo day. Text counts as the number (`"10"`), and an hour that is none (`"abc"`, 24) as midnight. The rule is in `src/watchers/schedule.ts` (`isScheduledTimeDue`), and the pages that show the next start (`/agents`, `/wiki/gardener`, the dashboard's Watchers card) read it through `computeWatcherNextRun` in the same file.

Such a row counts whole Oslo **days** from its last run, never hours: `interval_ms` is rounded to days, at least one. Counted in hours each start came one run later than the last, and one late start made every later one late: on 2026-12-28 four of six weekly rows set to 10:00 or 18:00 had moved to 22:24-22:53. `getWatchersDueNow` therefore returns every enabled row with a set hour, inside its interval too, and the day rule decides.

A due row with a set hour that meets the owner's quiet hours **waits** (`waitsOutQuietHours` in `runner.ts`): `getDueWatchers` leaves it out, so no trace is opened each minute, and `runWatchers` leaves it unmarked when the quiet hours began after that look. It starts the next time its hour has passed outside the quiet hours, so a row set to 18:00 starts the next evening and not at first light. Two kinds are still skipped whole and marked as run: a row with no set hour, and a row whose hours from the set one to midnight are all quiet, because waiting would never end and nothing would show it.

**Warning**: If `config.hour` is set but interval < 24h, the time-of-day constraint wins (runs once daily). The dashboard shows a warning banner for this case.

### Truthful `/agents` connector + model (`watcherConnectorInfo`)

The `/agents` run card shows the backend + model that **actually ran**, not the
bot's chat connector. `watcherConnectorInfo(watcher, botConfig, botFallbackModel)`
(pure, exported, unit-tested) derives it per type:

- `email` / `x` / `anthropic` → **always the Claude CLI** (`"Claude Code"`) on
  `config.model ?? DEFAULT_MODEL`. These checkers run via `spawnHaiku`, which
  unconditionally spawns `claude -p` and never consults the Haiku router — so the
  bot's chat connector (`claude-sdk`) / `HAIKU_BACKEND` resolution (`anthropic`)
  is irrelevant. Stamping the chat connector here (the pre-fix `setConnectorInfo`
  call) was an active lie.
- `wiki-gardener` / `consolidation-gardener` → labelled from the **bot's own
  connector/model** — their draft (`executeOneShot`, the dominant work) runs
  there; the gardener's Haiku cluster is the minor part. `botFallbackModel`
  (resolved once per batch from `loadConfig().claudeModel`) mirrors the fallback
  every other `setConnectorInfo` caller passes.
- `news` / `wiki-linter` / `wiki-committer` → `null` (no model runs, so no chip
  is stamped).
- `youtube-discovery` → `{ label: "Haiku router" }`: its two calls per seed go
  through `callHaikuWithFallback` on the row's bot.

### Scheduler context

`startScheduler()` stores `{ api, config, botConfig }` per bot in `schedulerContexts` Map. The dashboard's trigger endpoints use `getSchedulerContext(botName)` to get these for manual runs.

### Per-watcher safety-net timeout

Each watcher's `runChecker` call is wrapped in `withWatcherTimeout` so a hung checker (stuck MCP connection, wedged subprocess) can't block the scheduler tick or starve the watchers behind it. `computeWatcherTimeoutMs(watcher)` (defined in `src/watchers/timeout.ts` alongside `TICK_TIMEOUT_MS` + `WATCHER_TIMEOUT_MARGIN_MS`; re-exported from `runner.ts` for its legacy import site, but **new importers should take it from `./timeout.ts` directly** — `checkX` needs those numbers to derive its capture budget and importing them from `runner.ts` would close an import cycle) returns `max(floor, config.timeoutMs + 30_000)` — a 2-min floor for watchers with no configured timeout, otherwise 30s of headroom ABOVE the checker's own `config.timeoutMs` so a legitimately slow Sonnet/X digest is never cut off prematurely (the net only fires when the inner model timeout is itself stuck). On timeout the existing per-watcher catch advances `last_run_at` (retry-storm prevention), and the orphaned checker promise is swallowed so it doesn't surface as an unhandledRejection.

**The floor is type-specific: `email` gets 180_000, everything else 120_000.** `checkEmail` is the one checker that can spawn TWICE (its bounded retry — see the Email Watcher section), and two 60s attempts plus the retry budget's 10s margin need 130s. At the generic floor the retry was clamped to ~50s against a slowest-HEALTHY tick of 56.5s, so the top decile of good runs could not be rescued. The alternative — telling operators to set `config.timeoutMs: 150000` on the row — was rejected on this repo's own rule that a fix requiring a hand-edited DB row is inert where it matters. A configured `timeoutMs` still only ever RAISES the net. This widens the safety NET only; no single spawn gets longer, and watchers run concurrently so a slower net never starves the others.

Due watchers now run **concurrently**: `runWatchers` fans the due list out through `Promise.allSettled(dueWatchers.map(async (watcher) => …))`. This is safe because each watcher owns its own `requestId` (`agentStatus` is per-`requestId` since the Map rework, so parallel runs don't clobber each other's progress), its own `Tracer`, and its own per-watcher timeout + catch — one slow or failing watcher can't block or skip the others. `allSettled` (not `all`) because each iteration is self-contained error-wise; a rejection must never abort the batch.

### Concurrent-duplicate guard (`claimChecker`/`releaseChecker`)

The scheduler tick races `runWatchers` against `TICK_TIMEOUT_MS` (10 min) and releases `tickRunning` when the race settles — but an orphaned checker (a 45-min gardener, a wedged MCP subprocess) keeps running past that. Because `force_next_run`/`last_run_at` only change at run **END**, the next tick re-selects the same watcher and would dispatch a **concurrent duplicate** (the seeded 45-min weekly gardener already exceeds the 10-min tick, so this is a live bug). A module-level in-flight set keyed on the watcher id — claimed BEFORE `runChecker` and released when BOTH the RAW checker promise has settled (NOT the timeout-raced one, which would free the slot while an orphan still runs) and the run has made its last write — skips the duplicate dispatch until then. A run still sending has not recorded its at-once alerts, so a second run would send them again. **Escape hatch:** a slot older than `2 × computeWatcherTimeoutMs(watcher)` is force-reclaimed with a loud `log.error` (a never-settling checker would otherwise park that watcher until restart). Once the checker has settled, the age counts from there and the limit is 10 minutes (`RUN_TAIL_MAX_MS`), because grammY gives up an unanswered call only after 500 s, longer than 2 × the email net. A run that posts to Slack can outlive that limit, because the Slack client retries for 15 to 30 minutes per channel. Such a run can still send twice, and its late last write replaces the ids of the run that took over. A "Run now" pressed while the slot is held is dropped: its dispatch is skipped, and the write at the run's end clears the flag. The reclaim mints a fresh token, so the stale run's late release (old token) is a no-op and can't free the new dispatch's slot.

Caveats of the parallel model:
- The **phase dial** (`agentStatus.set("running_watcher")` / `set("sending_telegram")`) is a coarse global indicator and races under parallelism — that's expected. The real per-watcher progress lives in the per-`requestId` waterfall. The dial is reset to `idle` **once** after the whole batch settles (not per-watcher), so an early finisher doesn't flip it to idle while siblings still run.
- Concurrency is **unbounded over the due set**, which is naturally small (watchers due in one tick after the interval + time-of-day filters — typically 1–5). DB writes serialize harmlessly on the pool; the parallelism win is in `runChecker` (Haiku/MCP/HTTP), which doesn't hold a DB connection. If a deployment ever has many watchers firing in the same tick (e.g. first tick after long downtime), add a small bounded-concurrency limiter here.

## Email Watcher (email.ts)

Spawns Haiku with the bot's Gmail MCP tools. The prompt has structural parts (Gmail search, JSON format) that are hardcoded, plus a configurable evaluation criteria section (`config.prompt`). Returns individual `WatcherAlert[]` per email with Gmail message IDs for dedup.

The answer is model JSON, so `readMailAlerts` takes only the fields the prompt asks for and cleans them:

- **Urgency** is trimmed and lower-cased. It is `low` or `medium` only when the whole phrase, without quotes, end punctuation and a trailing «priority», is one of the known ones (`LOW_PHRASES`, `MEDIUM_PHRASES`), or `low` when it is empty or missing. Everything else counts as `high` and is logged, also `medium-high` and `not important, but urgent`.
- **An alert without a summary** shows its sender and subject instead.
- **What a run makes of the answer** (pinned row by row in `urgent-mail-once.test.ts`). «Covered» means that the watermark moves past the window. What the search returned does not change it, as long as one search was answered: when none was, the run fails, and without a tool list nothing is covered.

| Answer | The run |
|---|---|
| Words, or JSON too broken to parse | healthy, not covered, not tried again; after an unusable first answer the run fails |
| Not a list, or a list with items of which none is a mail or blank (`[1]`, `[{"alerts":[…]}]`, other field names) | unusable: tried once more, then the run fails, not covered |
| Any other list | its mails are sent or held; healthy, covered |
| The same, without a mail, after an unusable first answer | healthy, not covered: the first answer may have carried a mail |

  A mail has text in its summary, sender or subject. A blank item has at least one of the three as a string and no text in any; the model left its template empty, so there is no mail, whatever the id and urgency say. Every other item cannot be read. Beside a mail or a blank item it is left out for good, with a warning in the log. Holding the window back instead would send an urgent mail again on every run when the model writes a new id for it each time.
- **An id** the model left out, or one that a readable search did not return (`msg_id`, `unknown`), is replaced by one made from the model's id, the sender and the subject, or the summary when sender and subject are missing. An urgent mail's has `urgent` in it, so an ordinary mail does not hold it back. Two such urgent mails with the same model id (or none), sender and subject are one alert, and so are two such ordinary ones. When the search output cannot be read, the model's id is kept.
- **The content hash** is recorded for every mail, because mails from one sender with short summaries share one and what it is for is the same mail offered again when the search did not return the model's id. It drops only a mail that is not urgent and whose id a readable search did not return (`idConfirmed === false`). When the search output cannot be read, or the mail has no id, the mail is kept, so with an unreadable search the same ordinary mail can be held twice. An urgent mail whose id the model garbles is normally sent once, twice when it arrived within the 5-minute overlap (`EMAIL_QUERY_OVERLAP_MS`), and once per run while the coverage write keeps failing or the run has no tool list. With one made-up id every time it is sent again only when the model also changed the sender or subject. A drop is logged at `info`, without mail text.

### Query window + the success watermark (2026-08-14)

**The Gmail query is bounded to "since the last SUCCESSFUL check", not "today".**
`buildGmailQuery` emits `after:<unix seconds>` (Gmail accepts the epoch form; its
operator help documents only `YYYY/MM/DD`). Before this, `after:` was date-only,
so every hourly tick re-evaluated the whole day's unread pile and the work per
tick grew monotonically until it blew the 60s per-attempt budget.

Measured over 48h of live ticks (2026-08-12..14), n=18 successes: output tokens
explain **91%** of tick duration (R²=0.914, ~8.9ms/token) while turn count
explains **none** (R²=0.000); duration tracks hour-of-day at **r=0.776** — mean
21s at 08:00 against 56s at 21:00 — and every 60s timeout fell in the back half
of the day (2/11 before 13:00 vs 7/21 after). Live mailbox at 18:50:
`is:unread after:2026/08/14` → 38 threads, `after:<epoch 1h ago>` → 6. This is
**additive** with the #436 retry, which addresses deferral churn spikes; the
window addresses the baseline they ride on (see
`mimir/plans/muninn-email-watcher-failure-classes.mdx`).

The watermark is a NEW column, `watchers.last_success_at` (migration 069), and
**not** `last_run_at` — which advances on quiet-hours skips and on failures, so a
window derived from it would exclude the overnight pile and every failed tick's
mail having never looked at either. This is the same defect the `news` row in the
silent-failure table below still carries as latent.

Who writes it, and when, is load-bearing — three review rounds landed here:

- **The checker decides coverage; the runner writes it.** `gmailLiveness` returns
  `{failure, reached}`: `failure` drives the retry (unchanged), `reached` is the
  stricter question. They differ on the *unjudgeable* cases — `toolCalls`
  undefined, or no botDir to name the server from — where there is no evidence
  the run broke and equally none that it worked. An unparseable answer, or one without
  mail after an unusable first answer, is also not coverage. Coverage rides out on `checkEmail`'s **return value**
  (`WatcherCheckResult.coveredFrom`), never an out-param: as an optional out-param
  it could be dropped at either call hop with `tsc` clean and the suite green,
  leaving the whole feature inert.
- **The write happens AFTER delivery.** `finishWatcherRun` claims "everything in
  that window has been dealt with", and the next query steps over everything
  older — so it must not run until the alerts are actually out and their ids are
  in `lastNotifiedIds`. A cut that wrote it inside the checker meant a Telegram
  502 advanced the watermark over alerts that were neither delivered nor
  recorded, and the narrower window then stepped past them permanently. The
  compiler does not hold this order. A test does: "the urgent send fails" in
  `runner-held.test.ts` expects `last_success_at` to be empty afterwards.
- **`updateWatcherLastRun` deliberately does NOT touch the column.** It is called
  on every outcome by every watcher type; folding the watermark in meant an
  unmigrated box threw on all three call sites, `last_run_at` never advanced, and
  every enabled watcher was re-dispatched on every 60s tick (the hourly email row
  → 60 Haiku spawns an hour). Separate `markWatcherSuccess`, wrapped non-fatally,
  degrades an unmigrated box to the old date-only query instead.

Bounds: a **5-min overlap** re-offers the boundary (dedup absorbs a re-offer; a
straddled boundary is silent loss), and a **24h ceiling** stops a row disabled for
a week asking for a week of mail — below the old worst case, since the date-only
form derived from `lastRunAt` and expanded to a full week in the same scenario.
`emailLookbackClampMs` reports only *genuinely unevaluated* mail (it does not
count the overlap, which the previous check already read), and
`emailClampWarning` gates the operator warning at 15 min so a marginally-stale
watermark does not print "skipping 0.0h … search Gmail manually".

Cold start (`lastSuccessAt` NULL — every row for one tick after 069, and any row
that has never succeeded) falls back to `buildGmailQueryByDate`. Broad is the safe
direction with no watermark to trust. Consequence worth knowing: a row failing
EVERY tick never records a success, so it keeps the full-day query — the growth
this bounds is preserved on exactly the row already failing.

### Tool fence (2026-10, arch-review A1)

The email spawn opts into `toolSurface: "gmail-read"` (`buildHaikuArgs`,
`src/scheduler/executor.ts`): the Gmail server only, `ToolSearch` plus the three
Gmail reads, `dontAsk`, the known writes disallowed. Every other watcher spawn is
tool-less (`--tools ""`). A run counts as reached only on a `search_emails`
call on the bot's Gmail server key (exact tool name) whose `tool_result` arrived
and is not an error. An error arrives two ways. `is_error` (`ToolCall.isError`)
is the CLI's: a `dontAsk` denial, a disallowed or unknown tool, an MCP transport
failure, and a result the MCP server itself marks `isError`. The Gmail server
(`@gongrzhe/server-gmail-autoauth-mcp` 1.1.11) never marks one: it returns every handler error, including a Gmail
429 or 5xx and an expired token, as a normal text result starting `Error:`, so
`gmailLiveness` reads `ToolCall.output` for that prefix. The CLI's placeholder for
an oversized MCP result also starts `Error:`, so a search too large for
`MAX_MCP_OUTPUT_TOKENS` fails the run loudly (a known gap, not a silent skip). A
search with zero matches returns empty text and counts as reached. A call the stream ended on
before its result is `unterminated`. A successful `list_email_labels` beside a
failed search covers no window. A bot whose
`.mcp.json` has no key containing "gmail" fails the check before the spawn
(`missingGmailServerMessage`) instead of answering `[]` from a tool-less spawn. Email bodies are not content-fenced; the model reads them through a
tool result.

### Bounded retry (2026-08-13)

**The check spawns up to TWICE.** The #434 liveness predicate made a broken run
loud; it did not make it succeed. Root cause, from 96 probe runs on byte-identical
argv: the Gmail tools are presented to the spawn as **DEFERRED**, so 95 of 96 runs
had to resolve `mcp__gmail__search_emails` through a ToolSearch round-trip first —
and when that fails the tool never becomes callable, so the model loops on ToolSearch
(12× observed) or improvises with Bash and answers `[]`. **7 of 56 production-shape
runs (12.5%) never reached Gmail.** Ruled out by measurement and not worth
re-litigating: CLI version (.228 4/8 vs .231 3/8), #431's argv shape (12/16 vs
11/16), `--allowed-tools` (5/12 vs 4/12), gmail-only `--mcp-config` (5/12 vs 7/12).
Deferral tracks the CLI's **built-in tool surface in the agent home**, not the MCP
server count, so muninn cannot switch it off — but the failures are INDEPENDENT per
spawn, which is exactly what a retry fixes: ~12.5% ⇒ ~1.6%.

- **Retried on BOTH shapes** — the predicate failure AND a `spawnHaiku` throw. They
  are one mechanism (a run that loops long enough hits the 60s timeout instead of
  answering `[]`; the 08-13 17:04 transcript shows `search_emails` called at the 10s
  mark then stalling 49s), and some 60s "timeouts" are legitimately slow healthy runs
  — the slowest SUCCESSFUL tick measured **56.5s** against a 60s budget.
- **NOT retried:** a run that reached Gmail (however empty the inbox — that's the
  modal correct output), an unjudgeable run (`toolCalls` undefined ⇒ no evidence of
  failure), or unparseable JSON from a run that did reach Gmail (the answer is real,
  only its formatting is wrong). A post-model `spawnHaiku` throw (e.g. a Postgres
  blip in `attachToolSpans`) IS retried — the result is discarded either way, so a
  re-spawn is the only path to an answer. So is an unusable answer (the table under
  «Email Watcher»).
- **Attempt 1 is byte-identical to pre-retry**: full 60s timeout, run
  unconditionally, budget never consulted. The budget governs only the retry, so no
  config can shorten the one attempt that used to be the whole check.
- **Budget** = `min(computeWatcherTimeoutMs, TICK_TIMEOUT_MS) − 10s`, anchored at
  `checkEmail` entry (`emailRetryBudgetMs`). The margin is small vs `checkX`'s 60s
  because the only post-spawn work is one `extractJson`. Email's **180s net floor**
  means this is never under 170s whatever the row says — so the
  `EMAIL_MIN_ATTEMPT_MS` (45s) guard is **not** a misconfiguration check (an earlier
  cut warned about that and the warn was provably unreachable); it guards WALL CLOCK,
  because a 60s timer can fire ~17 min late after laptop sleep. ⚠️ `EMAIL_MAX_ATTEMPTS
  = 2` is a **cost** decision, not an arithmetic limit — a third attempt *would* now
  fit (60 + 60 leaves 50s, clearing the guard). At ~12.5% per-spawn failure one retry
  reaches ~1.6% and a second ~0.2%, which is not worth a third 60s spawn and ~110k
  input tokens on an hourly job. An earlier note here said three attempts "don't fit";
  that was true only under the old 120s floor.
- **The floor↔constants dependency is asserted, not just documented.** `timeout.ts`'s
  180s floor exists to satisfy constants in `email.ts`, and a real import would close a
  cycle — so `email.test.ts` ("the net holds EMAIL_MAX_ATTEMPTS attempts at FULL
  length") is the only thing binding them. Raising `EMAIL_ATTEMPT_TIMEOUT_MS` (or
  `HAIKU_TIMEOUT_MS`, which it aliases) to 100s would otherwise silently overrun the
  net — the same defect the clamp prevents, re-entering through a different constant.
- **The two decision points are PURE and separately tested** —
  `emailAttemptTimeoutMs(attempt, remainingMs)` and
  `shouldStartEmailAttempt(attempt, remainingMs)`. This is not stylistic: both are
  **mutation-survivable through `checkEmail`**, because every retry test returns from
  attempt 1 instantly and so cannot distinguish a clamped retry from an unclamped
  one. A review deleted the clamp outright with all 29 tests still green — and at the
  old generic net its absence overran the runner by 3ms, which costs the whole
  batch's `lastNotifiedIds`. Anything that moves this logic back inline loses the
  only assertions that fail when it is removed.
- ⚠️ **Semantic wart:** for `x`/`anthropic`, `config.timeoutMs` IS the model-call
  timeout, but `checkEmail` has never passed it to `spawnHaiku` — on an email row it
  widens the runner's net **only**. It is not needed for the retry to work.
- **Measurement surface:** one grep-stable line per check.
  - `email-check ok: attempt=k/2 durationMs=… attemptTimeoutMs=… alerts=N` — logged
    only AFTER the parse succeeds, so `attempt=2` is a true rescue count. A run that
    reached Gmail and returned unparseable text is **not** counted as ok.
  - `email-check unparseable: attempt=k/2 … raw=…` — reached Gmail; words or broken JSON.
  - `email-check failed: attempt=k/2 … reason=… | error=…` — predicate vs spawn throw.
  - `email-check budget-exhausted: attempt=k/2 remainingMs=… budgetMs=…` — `attempt`
    counts attempts actually MADE (so it reports `1` when the retry is refused),
    matching the `x-capture-gate` line's convention so one parser can mine both.
- **Acceptance (2026-08-13, 8 real runs against live Gmail):** 7/8 ok. Two first
  attempts failed; one was rescued (attempt 1 timed out at 60s, attempt 2 ran on a
  clamped 49.9s budget, finished in 43.2s, returned 4 alerts), one failed both and
  threw. Never a third spawn. Measured before the 180s floor landed — under it that
  rescue would have had the full 60s rather than 49.9s.

## Anthropic Watcher (anthropic.ts)

Two tiers over the Anthropic firehose, alert-only. The companion *indexing* half (Huginn `anthropic-knowledge`) already content-hash-diffs the same surfaces, so this watcher is Muninn-only.

- **Tier-1** polls the verified GitHub Atom feeds (`DEFAULT_ANTHROPIC_FEEDS`) via a small Atom parser (`parseRssItems` is RSS-2.0-only and returns 0 on Atom). Dedup by entry id (the GitHub URL) against `lastNotifiedIds`; the runner **skips content-hash dedup for `type='anthropic'`** (ids are stable canonical URLs).
- **Tier-2** (opt-in `config.tier2`) snapshot-and-diffs the feed-less surfaces — the `llms.txt` doc-URL set (**549** since Anthropic's 2026-07-21 restructure; it held ~1953 before) + `anthropic.com/{news,engineering,research}` slug sets — against the `watcher_snapshots` table (one row per source). NOT `lastNotifiedIds` (600-capped, shared with Tier-1) and NOT `config` (the dashboard's `updateWatcher` overwrites the whole blob). URLs absent from the snapshot are candidates; each source's first run records the baseline silently.
- **Haiku gate** (opt-in `config.gate`): the new candidates (Tier-1 entries + Tier-2 additions) are scored 0–1 in **one** Haiku call (`DEFAULT_ANTHROPIC_GATE_PROMPT` — weights Claude Code, agents/tools/MCP, retrieval/evals, and new models highest). Only candidates ≥ `minScore` alert, each carrying a one-line "why it matters"; the rest are tracked silently (one `silent: true` alert), so they aren't re-scored next run. The gate is what makes the high-churn commit feeds safe to enable. `config.quietMode` lets the model reply with literal `SKIP` to suppress the whole batch. On a gate error the run returns `[]` and Tier-2 snapshots are **not** advanced, so the additions re-surface and retry.
- **Body excerpt fed to the gate ("alert depth", Learning Center §10).** The gate scores off **content, not just titles**: each candidate carries an optional truncated body slice (`excerpt`, hard-capped at `MAX_EXCERPT_CHARS` = 300) fed in on its own line by `formatCandidateList(cands, { withExcerpt: true })`. Per-source at the cheapest layer: **Tier-1** captures it *for free* from the Atom `<content>`/`<summary>` during `parseAtomEntries` (commit messages / release notes); **Tier-2 docs** are enriched by a small direct `.md` fetch in `enrichDocExcerpts` (the llms.txt URLs are clean-markdown `.md` per L7 — no Huginn id-resolution and no indexing-lag miss for a brand-new doc), bounded to `MAX_DOC_EXCERPT_FETCHES` (10) with a short per-fetch timeout; **Tier-2 blogs** stay title-only (HTML listings, no cheap clean body). Degrades gracefully — no body → title-only (today's behavior), and a doc-fetch error/over-cap is best-effort (logged, never breaks the run). The doc fetch is **gate path only**. The one-block digest (`formatCandidateList` default, no `withExcerpt`) stays title-only so its up-to-DIGEST_MAX_TIER1-item prompt can’t balloon; its item mode (see Alert digests) shows the Tier-1 excerpts.

**Cold start** (empty `lastNotifiedIds`): the Tier-1 baseline is recorded as a single silent alert and every Tier-2 snapshot is baselined — run 1 fires nothing despite the full doc set. Steady-state runs filter candidates against `lastNotifiedIds` **before** the gate, so the gate only ever sees the delta since the last run.

### Two-layer Tier-2 response guard (2026-07-27, the llms.txt wedge)

**What went wrong.** Anthropic restructured `llms.txt` on 2026-07-21, dropping ~1417 per-SDK
duplicate API-reference URLs (1953 → 549). The single anti-poison guard —
`freshUrls.length < prior.length / 2` — fired, `continue`d, and left the snapshot untouched.
It then fired on **every run since**: 53 consecutive skips across all three anthropic rows,
six days with no diff, no candidate, no digest mention, and **no surface anywhere** —
`last_run_at` kept advancing, because the *watcher* was fine. The blog leg kept working the
whole time, which is exactly what made it invisible.

> **The rule this encodes.** Any defensive skip that can persist across runs needs three
> things: a **counter** (how many consecutive times), a **bound** (after N, do something
> different), and a **surface** (somewhere a human or an alert can see it). A guard with
> none of them converts a temporary anomaly into permanent silent data loss.

**Layer A — stateless response validity (`assertValidTextResponse`, the PRIMARY defence).**
The two threat models the old guard named — a JS challenge, a truncated transfer — are
directly detectable on the response itself, with no reference to history. Before parsing,
`fetchLlmsTxtDocs`/`fetchBlogSlugs` reject a non-2xx, a non-`text/*` content type (and
`text/html` specifically for `llms.txt`), a body under a byte floor
(`LLMS_MIN_BODY_BYTES` 1 KB / `BLOG_MIN_BODY_BYTES` 512 — deliberately generous, since the
file legitimately shrank 72% once and will again), a body that parses to zero doc links,
and a truncated body. A rejection **throws**, so the existing per-source catch treats it as
a FETCH ERROR: skipped, snapshot untouched, and — load-bearing — **the Layer-B counter is
not advanced**, because a broken response is not evidence of a sustained upstream change.
Layer A alone would have let the 07-21 restructure through on day one.

⚠️ **Do NOT implement truncation as "the last line must be a markdown list item."** The real
file ends in PROSE: `For more comprehensive documentation, see [llms-full.txt](…)`. A tail-shape
check rejects every healthy fetch forever — a stateless wedge with no counter and no self-heal,
i.e. the same anti-pattern in a new place. `isTruncatedMarkup` instead looks for an
**unterminated `[…](…` fragment**, pinned by a fixture test against the real 57 KB body
(`__fixtures__/llms-txt-2026-07-27.txt`, `text/plain; charset=UTF-8`, 549 parsed URLs).

**Layer B — the ratio guard, now bounded (`shouldAcceptShrink`, pure + exported).** The
`< prior/2` test is kept as a backstop, but a *sustained, content-stable, removal-dominated*
shrink now self-heals. **All** must hold:

| Condition | Constant | Why |
|---|---|---|
| `(skips ≥ 3 && elapsed ≥ 24h) \|\| elapsed ≥ 72h` | `GUARD_MIN_SKIPS`, `GUARD_MIN_WAIT_MS`, `GUARD_MAX_WAIT_MS` | Run counts alone are cadence-blind: 3 runs is ~6h on the 2h Highlights row but **three weeks** on the 7d weekly row. The conjunction slows the fast row past a plausible upstream incident; the wall-clock ceiling is what unwedges the slow ones. |
| Consecutive samples ≥ 95% Jaccard | `GUARD_STABILITY_JACCARD` | **Content** stability, not size. Equality never fires (the live wedge drifted 541→545→548→549), and a ±10% *size* band is not a stability test at all — a cached truncated body and a challenge page are both deterministic while they last. This is why the guard record stores the previous URL **SET, not a hash**: a hash supports only equality. |
| `\|prior \ fresh\| ≥ 10 × \|fresh \ prior\|` | `GUARD_REMOVAL_DOMINANCE` | Removal-dominance, **not** strict subset. A `fresh ⊆ prior` rule is falsified by the live data — 13 additions (69 on the weekly row) existed on day one, so a subset rule would never fire and the wedge would recur unchanged. A garbage page inventing a URL space is additions-dominated and still rejected. |
| `max(prior.length, fresh.length) ≥ 100` | `GUARD_MIN_SET_SIZE` | The same guard governs `tier2:blog:*`, whose sets are 11–25 URLs; ratio reasoning at n=11 is noise, so **blog sources keep today's behavior exactly**. Gated on the MAX, so a baseline that legitimately falls under 100 doesn't lose its self-heal forever. |

⚠️ **There is deliberately NO absolute cap on additions in the accept predicate**, though the
plan drafted one (`|fresh \ prior| ≤ burstCap`). It re-creates the very wedge this guard
removes: while a source is skipped its `prior` is frozen while upstream keeps publishing, so
`added` only ever GROWS — once past the cap the predicate could never accept again, at any
skip count or elapsed time, recoverable only by hand-editing the snapshot. The live rows
accrue ~2 new URLs/day and the weekly row showed 69 in one window, so a ~2-week outage would
re-wedge the source permanently. Additions-dominated garbage is already rejected by the 10×
dominance test, and a legitimate shrink carrying many additions is bounded by the burst cap
**at the call site**, which carries the remainder instead of refusing the whole fetch.

⚠️ **`isTruncatedMarkup` runs on the llms.txt path ONLY** (`checkTruncation: true`). It is a
markdown heuristic, and the blog listings are 150–420 KB Next.js RSC payloads whose trailing
script chunk is dense with `[`/`]` inside JSON strings — measured, the last `[` sits ~30 bytes
before the last `]` on all three sections. One unbalanced bracket there would wedge the
section permanently and statelessly. It also buys nothing: `parseBlogSlugs` reads `href="…"`
and never consumes markdown links.

**Guard record** — key `` `${src.key}:guard` `` → **`tier2:llms:guard`** (`src.key` already
carries the `tier2:` prefix; `tier2:<key>:guard` would yield `tier2:tier2:llms:guard`).
Shape `{consecutiveSkips, firstSkipAt, lastSample: string[]}` (~40 KB for llms.txt, in a
table already holding 1953-element arrays). It is **diagnostic state, not baseline state**:

- Written **eagerly in `fetchTier2`** on a skip — `persistTier2` runs only after a clean
  gate/digest pass, which a skipped source never reaches.
- **Read on every run**, not just shrunken ones: a stale `consecutiveSkips: 2` surviving
  healthy runs would let the next shrink heal after one skip, defeating both bounds.
- **Cleared only where the baseline actually advances**, via a `clearGuard` flag pushed
  through `fresh` so the reset and the advance land **atomically in `persistTier2`**.
  Otherwise a gate timeout on the accepting run resets the wait and the source could never
  heal under a persistently failing gate. The flag is set only when a record exists, so a
  healthy run writes no spurious delete (this is why `anthropic.test.ts`'s exact-`setCalls`
  assertion still holds unchanged).
- The accept predicate is **re-evaluated each run rather than consumed**, so a run that
  accepts and then fails its gate simply retries.
- **Known residual (accepted):** because only `persistTier2` clears the record and
  gate/digest failures return before it, a stale streak can survive *healthy* runs while
  the gate is persistently failing, letting a later shrink heal in ~2 skips rather than a
  fresh window. Clearing inline instead is strictly worse — a gate timeout on the
  accepting run would reset the accrued wait and the source could never heal at all while
  the gate is broken. The stability test still has to hold across those runs.

**On accept the fetch is treated as healthy** — normal diff, candidates, `persistTier2`.
Exactly ONE persist rule applies, and it must be stated because two plausible ones collide:

> **Persist `fresh \ carried`** — the full fresh set minus any additions withheld by the
> burst cap.

Never `prior ∪ emitted` on a shrink: that keeps all 1417 removed URLs, makes the baseline
*larger*, re-trips the ratio guard next run against a baseline that can only grow, and
clears the guard record each time — **a permanent wedge reached through the fix**. Never the
intersection either (a Phase-1 re-baseline device only; it would leave the just-emitted URLs
outside the baseline so they re-diff next run).

**Candidate burst cap — `TIER2_CANDIDATE_BURST_CAP` (40), per source, GATE PATH ONLY.**
`runGate` puts every candidate into ONE uncapped Haiku prompt and a gate failure returns
*without* persisting, so an oversized batch re-forms every run — a second silent wedge. The
cap bounds one source's additions per diff; the remainder is **carried by being withheld
from the persisted snapshot**, so it re-diffs next run and drains over successive runs.
Passed into `fetchTier2` as `config.gate && !config.digest ? CAP : null`, so the digest
path's "**Tier-2 additions are NEVER capped**" invariant (its dedup IS the snapshot, so an
un-surfaced addition is lost forever) is untouched and still pinned by its test. In practice
only `e9bb5502` (Highlights) is affected.

### Per-source health + escalation (`src/watchers/source-health.ts`)

The guard above supplies the **counter** and the **bound**; this is the **surface**, and the
part that would have caught the wedge on day one regardless of cause. Generic by design
(the Phase-4 audit expects more watchers with this shape), stored in `watcher_snapshots`
under **`source:health`**, so there is no migration.

- **Per-source outcome, recorded every run** — `ok` / `skipped` / `error` with a timestamp,
  a short reason, a `consecutive` failure count, and `lastOkAt`. Written for the SKIPPED
  sources too, which is the whole point: a skipped source never reaches `persistTier2`, so
  before this it left no durable trace anywhere. Persisted unconditionally and ahead of
  every early return in `checkAnthropic`, and best-effort throughout — health is
  observability and must never break the path it observes.
- **Escalation** after `HEALTH_ESCALATE_AFTER` (3) consecutive non-`ok` runs, or after the caller's
  `openSourceHealth(..., { escalateAfter })` (`youtube-discovery` passes run health's
  `runEscalateAfter`, 1 on its weekly row; `healthAlertId`'s nag bucket counts from that
  threshold). An `error` marked `{ partial: true }` (part of the run's work succeeded) alerts
  with "part of the last run still succeeded" instead of "no successful run in Nh" and
  "not producing data". One generic
  `watcher-health` `WatcherAlert`, seeded into `baselineAlerts` so it rides EVERY return
  path — including the "no new candidates" early return and both failure returns, which is
  exactly when a dead source most needs to be heard.
  - **`buildHealthAlerts` is PURE and emits on EVERY run past the threshold**; suppressing
    the repeats is the **runner's id-dedup** job. This split is load-bearing. The obvious
    design — alert once, record that we did, stay quiet for N more failures — must commit
    its bookkeeping when the alert is *built*, long before the runner delivers it. A
    `withWatcherTimeout` rejection or a transient Telegram error after that write swallows
    the alert **and** the record of it, silencing the source for another full window. The
    runner writes `last_notified_ids` only *after* a successful send or a hold, so an undelivered
    alert is simply re-emitted next run. (A run that failed as a whole: see Run-level health.)
  - **The id (`healthAlertId`) must be stable within an episode and distinct across
    episodes**: `watcher-health:<watcher>:<key>:<lastOkAt|never>:<nagBucket>`. Keying on
    `consecutive` alone (the first cut) produced a **byte-identical id for a second wedge**
    — `recordOutcome` resets the streak on recovery — and the 600-id `lastNotifiedIds`
    window (already full on the live rows) dropped it, so the next chance to be heard was
    24 further failures: 48h on the 2h row, **~24 weeks** on the weekly one. The nag bucket
    (`HEALTH_RE_ESCALATE_EVERY`, 24) is what lets a long wedge speak up again.
  - **Content-hash dedup is skipped PER ALERT for `source === HEALTH_ALERT_SOURCE`**
    (`dedupContentHash` in `runner.ts`, constant exported from `source-health.ts`), not by
    adding a type to the skip list. Every health alert shares one prose skeleton — no
    `Fra|From … —` sender, and `extractProperNouns` sees only boilerplate — so real
    `buildHealthAlerts` output for the X row fingerprints four DISTINCT records (two
    `x:digest` episodes, `x:capture-gate`, `x:author-scores`) to **one** hash: the first
    escalation stored it and silently swallowed every later one, and the nag, until it aged
    out of the 600-entry window — days on a busy row, at a rate set by that watcher's
    ordinary alert volume rather than by anything in the health code.
    **Whether the collision happens at all depends on the watcher's NAME**, which is the
    reason not to reason about it case by case: `extractProperNouns` skips ONE sentence-initial
    capital, and what survives is set by the interpolated name — a multi-word name's second
    capitalised word absorbs that skip and un-shields the boilerplate `The` (from "The watcher
    itself is running fine"), while a single-word name (in backticks, never matching the
    capital regex) lets `The` absorb it, so sender AND nouns are empty and `contentHash`
    returns `null` outright (measured: `"X Daily Digest"` → `h:5324387307693335327` for every
    source, `"Anthropic"`/`"News"`/`"email"` → `null`). Renaming a watcher would therefore
    silently arm or disarm the bug. The PER-ALERT exemption is what makes the fix
    independent of the name — it holds for every watcher, named anything.
    `x` itself must stay OUT of the type list — `x-digest-${Date.now()}` is per-run unique,
    so content-hash is the only thing catching a re-summarised identical digest.
- **Staleness for the dashboard chip** — `max(3 × interval, 24h)`, ceilinged at
  `max(4 days, 2 × interval)`. A raw 3× multiplier is meaningless at both ends of our
  cadence range: 6h on the 2h Highlights row (twitchy) and 21 days on the 7d weekly row
  (uselessly permissive — the wedge it came from lasted six). The ceiling is itself floored
  at 2 intervals because a window *shorter than the poll interval* is nonsense: a 7d
  source's `lastOkAt` is ~7d old on its very next run, so a flat 4-day ceiling made one
  transient 503 render red `stale` and left `warn` unreachable on that row. Levels: `ok`
  (advanced this run), `warn` (failing but inside the window), `stale` (no success inside
  the window, or never succeeded).
- **Only a FETCH failure judges the source.** The per-source `try` also covers snapshot
  reads, so a Postgres blip would otherwise be recorded as "this source is broken" on all
  four sources at once, escalating four alerts each claiming "the watcher itself is running
  fine". A failure after the fetch succeeded carries the prior record forward unjudged.
- **The map is rebuilt from the sources configured THIS run**, not spread from the prior
  one, so a section dropped from `blogSections` doesn't linger forever, keep being
  evaluated for escalation, and keep a frozen chip on the dashboard.
- **Surface**: `GET /api/watchers` attaches a per-watcher `sourceHealth[]` (best-effort per
  row), and the watcher detail pane renders a chip per source with the outcome, reason,
  last-ok age and streak in its tooltip. **`last_run_at` being fresh no longer implies the
  watcher is actually doing anything.**

### Run-level health (2026-08-14, `run-health.ts`)

The audit table above is about guards INSIDE a run. A checker that **throws** never
reaches its own recorder, and its entire consequence was one `log.error` plus a red
CHILD span — so the email watcher failed 7 of 12 organic ticks on 2026-08-13 with the
user told nothing. `src/watchers/run-health.ts` closes that, generically for every
type, off the runner's `catch`:

- **Storage:** its own `watcher_snapshots` key **`run:health`**, entry key
  `watcher:run`. NOT `source:health` — the per-source recorder rebuilds that map from
  the sources configured this run and drops anything it did not mark, so the two would
  delete each other. The entry key is namespaced for the same reason `healthAlertId`
  keys on it: a per-source key literally called `run` would hide the chip AND let a
  source escalation suppress a run escalation through `lastNotifiedIds`.
- **Threshold is cadence-aware.** `runEscalateAfter(intervalMs)` — 3 consecutive
  failures normally, but **1** at `intervalMs >= 24h`. A run COUNT is nonsense at the
  weekly rows: three runs is ~3h on the hourly email row and three WEEKS on the two
  weekly digests and both gardeners, after which the nag bucket waits 24 more weeks.
  Same arithmetic source-health's own docstring calls out for alert ids.
- **The first record seeds `lastOkAt` from the row's `last_run_at`.** Without it the
  first escalation after deploy claims a months-old watcher "has never completed a
  run", and `healthLevel` reads a null `lastOkAt` as infinite staleness — painting the
  FIRST failure of a healthy watcher red `stale` rather than amber `warn`. The alert
  says "last completed a run Xh ago", the weaker claim, because `last_run_at` advances
  on failures too.
- **Activity rows are keyed on whether the USER WAS INFORMED** — not on what was due,
  and not on whether something went out on this particular run. `deliverFailureAlerts`
  returns a `DeliveryOutcome` (`sent` / `deduped` / `held`) because "sent nothing" has
  three causes: a DEDUPED repeat means the user was told on an earlier run and the id
  is doing its job, while a HOLD or a send failure means they were not told at all.
  Collapsing them into `ids.length === 0` made the steady state of every wedged
  watcher report as "escalation not delivered" on every run — ~23 rows a day on the
  hourly email row, each one false.
- **Rows fire**: one on the first failure of an episode, one when an escalation is
  delivered, and one EVERY run when an escalation was due but the user was not
  informed — held by quiet hours, or the send failed (a broken watcher plus a broken
  channel is where a fallback surface matters most).
  Deduped otherwise: the hourly email row would write 24 `activity_log` rows a day —
  and fan 24 SSE events to every open tab — for one wedged watcher. A FLAPPING
  watcher still writes one row per failure; each failure resets the streak, so each
  is genuinely a new episode.
- **Delivery** (`deliverFailureAlerts`) is Telegram-only, records only the ids it
  actually SENT, goes through `sendTelegramMarkdown`, so a long error text is split and never refused
  for its length, and saves the message under source **`watcher:health`** —
  still inside `PROACTIVE_SOURCE_PREFIXES`, but no longer indistinguishable from a
  real email digest inside the prompt's bounded alerts block.
- **An alert that did not get out waits** (`waitingAlerts`, `retryFailureAlerts`): after a
  Telegram error or a quiet-hours hold it is kept in memory, one per watcher, and every
  scheduler tick tries it, in a step `failure_alerts` before the watchers. It follows no
  digest slot. Before, a daily row waited a day and an hourly row that worked again never told.
  - The tick waits five seconds for the whole step (`LATE_SEND_WAIT_MS`), since grammY can wait
    500 s for an answer. A send that is still out goes on behind the tick and ends as it would have in
    time; until then no tick tries its alert again, and the step starts no other send. Its span stays
    open and reads as unfinished, then gets the result, with `outlastedTick`. A shutdown waits
    for it as for a tick.
  - It is sent outside the owner's quiet hours, and after the time a 429 asks for. That wait
    (`chatWaits`) is the chat's: it holds every failure alert of the bot to that owner, also a new
    one, and it is over when the wall clock or the process's own clock says so. Of two waits the later
    end counts, by each clock, so none of them is lost. No answer,
    429 and 5xx are tried without a limit; any other error counts, and the fifth gives the alert
    up with one error line (`readSendError` in `send-error.ts`, the digests' rule too). No
    answer can mean that Telegram did take it, so it can come twice. A watcher that fails again
    after its alert was given up starts a new one; in the tick of the fifth refusal that one waits
    for the next tick, so a tick tries no alert twice. Only a run that outlives its tick (ten minutes)
    can add a try beside a later tick's.
  - The late message (`lateSummary`) begins with when it was written, since its own text speaks from
    that time. When the watcher has worked later, it ends with that time in place of «It is still
    scheduled …». It has the name the watcher had then, in the heading, the activity row and the log
    too, also after a rename. The activity row says «escalated late». When it cannot be read whether the
    watcher has worked, the alert waits for the next tick; the fifth failed read in a row sends it with
    «Whether it has worked again since could not be read.»
  - When the watcher fails again meanwhile, the waiting alert takes the newest text and the next try
    sends it. A run by hand sends it itself, at once and not as a late message, also in the quiet
    hours. It leaves it waiting when this tick has tried it already, when a send of it is still out,
    or when the chat must wait. Its send holds the tick until Telegram answers. An ordinary run never
    sends it, also not when the step could not try it (the watcher's state could not be read): it then
    waits for the next tick. A new episode's alert replaces it and is tried at once, also in a tick that
    has tried the old one, unless the chat must wait.
  - The failure path looks up the known ids right before its send (`withKnownIds`): a late send
    can have ended after the run read its row.
  - Dropped when the watcher is deleted or switched off, and by a restart.
  - The id goes on the row with `addNotifiedIds`, which appends in one statement, and stays in
    `unwrittenIds` until a run has written it: a run under way read the row without it.
- **`handleWatcherFailure` is the whole path in one call and NEVER throws** — the run
  already failed and the catch must still advance `last_run_at`.
- **Every DB seam is a parameter, not a module mock.** A `mock.module` test here
  invalidates `db/*` for its whole `bun test` process; the first cut did
  exactly that and silently broke six of `x.test.ts`'s assertions. Same call
  `runChecker` makes for `WatcherCheckers`.
- **Surface:** `GET /api/watchers` merges both snapshot keys into the one
  `sourceHealth[]` chip list (run entry sorted first, pane label now "Health"). The
  merge/cadence/ordering live in the pure `mergeHealthChips`, not inline in the route
  — the route needs a live DB, so reverting the sort, swapping the spreads, or
  deleting the run-health read outright each left the whole suite green.
- **Cadence is applied to the WHOLE chip list**, per-source entries included. On the
  one live row where that changes anything (`X Daily Digest`, the only hour-gated row
  whose `interval_ms` is under a day) a source's staleness window widens 24h → 72h, so
  a dead source shows amber for three days instead of red after one. Accepted: the row
  really does run daily, and the 24h window was tripping on its normal cadence.
- **Alert ids are built here, not by `healthAlertId`**: the nag bucket must count
  from THIS watcher's threshold (dividing by the shared constant made a row that
  escalates at 1 fire again at 3), and a record whose `lastOkAt` came from the
  `last_run_at` seed uses the fixed episode `"seed"` — that column advances on every
  failure, so an id keyed on it changes every run once the snapshot write starts
  failing, and dedup stops working exactly during a Postgres outage. The flag rides on
  the RECORD, not on whether this call did the seeding — a run-local flag flipped the
  key between run 1 and run 2 and delivered one episode twice. ⚠️ The accepted cost:
  while writes are failing nothing persists, `consecutive` is pinned at 1 and the id
  is constant, so after the first delivery a genuinely new episode is deduped away for
  as long as that id sits in the 600-id window.

### Skip-forever audit (2026-07-27) — dispositions

The llms.txt wedge was a defect *class*, not a one-off, so every other watcher was audited
for guards that can repeat indefinitely with no counter, bound or surface. **Adopting
health at a seam is three lines** — `openSourceHealth(watcher.id, watcher.name)`, `mark(key,
outcome, detail?)`, and `return health.finish()` — and the recorder exists in that shape
precisely because the part that's easy to get wrong is the last one: these checkers'
defining problem is that they early-return, so an escalation built at the bottom of the
function never ships. `carry(key)` preserves a prior record when the run couldn't judge the
source. Sources neither marked nor carried are **dropped**, so a de-configured source can't
linger with a frozen chip.

| Seam | Disposition |
|---|---|
| `wiki-committer` off-default-branch / not-a-repo / dirty-but-uncommitted | **Fixed** — health at `committer:<bot>`, and the off-branch skip raised INFO→WARN. This was the worst one: `src/wiki/commit.ts` applies the SAME rule to per-write commits and *defers to this sweeper*, so a wiki repo left on a feature branch means both layers defer to each other and **nothing is ever committed** — the 2026-07-23 87-page-loss shape, reporting `alertsFound: 0` (identical to a clean tree) the whole time. |
| `x` capture-gate failure ("log and proceed") | **Fixed** — health at `x:capture-gate`. Already firing at ~22% (14 ok / 3 failed / 1 budget-exhausted over three days), and this leg once ran ~18h with **zero** successful runs, visible only as a trace attribute on runs that finished `ok`. The gate's cost scales with `n`, so nothing self-heals once it wedges. |
| `x` `minScore` pre-LLM gate + `quietMode` SKIP | **Fixed** — health at `x:digest`. Both mark tweet ids seen. `rankScore` falls back to **0** whenever huginn stops whitelisting `combined_score` into metadata, so `0 < minScore` would silence Highlights on every run forever while the Daily/Weekly rows (no `minScore`) kept working — the same "siblings kept working" signature as the llms.txt wedge. Silence is this row's advertised normal output, which is what makes it invisible. |
| `x` feed that delivers nothing | **Fixed (2026-12-23)** — health at `x:digest`. An empty date window, or a legacy fetch with no posts, marks `skipped`; a failed listing, or a run where two or more new posts were listed and none loaded, marks `error`. Before this an empty window marked `ok` and a failed listing returned before any mark: the feed was empty from 18 to 19 December 2026 with every chip green. A blank digest answer marks `error` and records no ids, as in item mode. A window whose posts were all seen before is `ok` until the newest post is 12 hours old (`STALLED_AFTER_MS`, read from the post ids), then `skipped`. That check covers the collection path only. |
| `x` author-scores file unavailable | **Fixed** — health at `x:author-scores`. Documented as "transparency-only, never load-bearing", but `isLinkTweet` requires a non-null tier, so a missing/short file silently kills the **entire `x-link` pointer-capture class** and quietly raises every `x-post` floor. The module warns **once per process**, which is an anti-surface. |
| `consolidation-gardener` unknown wiki / no collections / index unreadable / overlay unavailable | **Fixed** — health at `consolidation:<wiki>`. A renamed `WIKI_EXTRA` entry kills the watcher for months at one warn per week. No data is lost (clusters persist; the Atlas button is an independent path), but the feature is 100% dead. |
| `wiki-gardener` `runExclusive` mutex | **Fixed differently** — the right remedy is a bound, not a surface. `GARDENER_MUTEX_MAX_HOLD_MS` (90 min) force-reclaims an abandoned lock with a loud `log.error`, mirroring the runner's `claimChecker` 2×-timeout reclaim; a reclaimed orphan settling later can't free the new holder's slot. Previously a never-settling drain one-shot held the lock forever, skipping every weekly run at INFO (one line per week) and swallowing manual triggers, recoverable only by restart. |
| `email` returning `[]` | **Fixed (2026-08-13)** — predicate + a bounded retry keyed on it (see "Bounded retry" below; the predicate alone made the failure loud, the retry is what makes the check succeed). The liveness predicate lives in `checkEmail`, reading `spawnHaiku`'s returned `toolCalls` rather than the tracer: zero `mcp__gmail__*` calls ⇒ **throw**, because there is no path to a truthful answer that skips `search_emails`. **Be precise about the surface this buys:** the runner's catch does `log.error` + an errored `watcher:email` span (now carrying the run's tokens — see below), then advances `last_run_at` as always. There is **no activity row** (`activityLog.push` is on the success path only), no Telegram, and deliberately no `recordOutcome`/health escalation. Note the errored span is the CHILD: the `scheduler_tick` root still finishes `ok`, so the **`/traces` list row stays green** and only the waterfall detail shows red. `/agents` Recent is DB-backed and does show it, but the failure never enters the in-memory completed-runs ring (the catch calls `clearRequest`, not `completeRequest`), so a live viewer sees the Running card vanish rather than flip to failed. **That open item is CLOSED as of 2026-08-14** — see "Run-level health" below: a failing run now writes an activity row (first failure of an episode only) and escalates one Telegram alert once the streak reaches its threshold. The clauses above describe what the predicate alone bought; the span behaviour (errored CHILD, green `scheduler_tick` root, vanished Running card) is unchanged. Note what it does NOT do: `recordOutcome` still can't be applied naively here ("no important email today" remains the modal *correct* output, so 3 quiet hours would escalate) — the predicate distinguishes **reached Gmail and found nothing** from **never reached Gmail**, which is the distinction health was missing. `toolCalls` undefined (legacy-JSON parser fallback) means "can't tell" and never fires — **but only because `claudeResultToHaiku` now normalizes the stream path's zero-tools `undefined` to `[]`**. StreamParser collapses "called no tools" to `undefined`, the same value the legacy fallback leaves; without that normalization the predicate was inert on exactly the case this row names (broken Gmail MCP ⇒ model answers `[]` having called nothing) and caught only the model-flails-through-Bash shape. Pinned by `executor.test.ts` "saw zero tools vs could not see the run". Measured on the live row the day it shipped: 3 of 7 organic ticks had been returning `[]` without calling Gmail. |
| `news` (`!res.ok`, fetch throw, zero parsed items) | **Noted, latent** — no `news` watcher row exists. Worst shape of all if one is created: zero parsed items logs *nothing*, and `recent` filters on a `lastRunAt` the runner advances even on failure, so articles published during an outage are permanently skipped when the feed recovers. Needs health **plus** a floor on the `since` cursor. |
| Quiet-hours whole-run skip for a ≥24h watcher | **Fixed for a row with a set hour** (2027-01-02): it waits, see "Time-of-day scheduling". It was filed as latent because every such row was set to 09–18, but the starts had crept later each week until one fell inside the quiet hours and lost its week (2026-12-21). **Still latent** for a ≥24h row with no set hour; none exists. |

Judged **safe by construction** and deliberately left alone: `fetchFromCollection` returning
null and per-doc fetch failures in `x` (nothing is marked seen, so the batch re-surfaces);
`wiki-linter` on an unreadable index (findings are transient and recomputed on demand by
`/wiki/gardener`); per-cluster draft failures in both gardeners (nothing is consumed, so the
next run re-drafts); `weeklyConsumedWithDismissed`'s catch (degrades to *more* docs eligible
— the safe direction). One asymmetry worth knowing: `x`'s digest-failure catch is safe on
the 2h Highlights row (re-ranked 2h later) but **loses that day's digest permanently** on
the hour-gated Daily/Weekly rows, because `isScheduledTimeDue` then sees `lastRunAt` inside
today.

> **Carry this forward:** `runner.ts` advances `last_run_at` on *every* failure to prevent
> retry storms. That one line is the enabling condition for this entire defect class — it is
> why `last_run_at` is uninformative. **It must never again be treated as a health signal.**

**One-off unwedge:** `scripts/rebaseline-anthropic-llms.ts` (dry-run by default) rewrote each
row's `tier2:llms` snapshot to its own `prior ∩ fresh` — `inter ≤ fresh` always holds, so an
intersection baseline can never re-trip the guard. Per-row and never a global figure: the
rows were **not** in the same state (Highlights/Daily 1953→536 with 13 new; Weekly, already a
run behind at 1894/07-19, 1894→480 with **69** new).

### 3-row digest cadence (Phase 4)

Like the X watcher, the single Anthropic row is split into three rows that share the same sources (the GitHub feeds + Tier-2 surfaces) but differ in cadence and gate behavior. `scripts/setup-anthropic-watchers.ts` reconfigures the existing row → **Anthropic Highlights** and creates the two digest rows (idempotent — skips by name, never re-clobbers a hand-tuned Highlights config).

| Name | Schedule | mode | gate / `minScore` | `quietMode` | `model` | `lookbackDays` | Prompt |
|---|---|---|---|---|---|---|---|
| **Anthropic Highlights** | every 2h | per-item gate + capture | `gate:true`, `minScore 0.8`, `captureCandidates`, `candidateMinScore 0.5`, `autoPromoteScore 0.9` | — | Haiku | 7 | `DEFAULT_ANTHROPIC_GATE_PROMPT` (standard 0.5–1.0 scoring — so the inbox gets the middle band; alert still gates 0.8) |
| **Anthropic Daily Digest** | 24h + `hour:12` | `digest:true` | — | `true` (prompt invites `SKIP`) | Sonnet | 3 | `DEFAULT_ANTHROPIC_DAILY_PROMPT` |
| **Anthropic Weekly Digest** | 7d + `hour:18` | `digest:true` | — | `false` | Sonnet | 16 | `DEFAULT_ANTHROPIC_WEEKLY_PROMPT` |

- **Per-row snapshot windows.** `watcher_snapshots` is keyed by `(watcher_id, key)`, so each row keeps an **independent** Tier-2 baseline. A row's snapshot, advanced at the row's own cadence, *is* its window: Highlights→last-2h delta, Daily→today's additions, Weekly→the week's. (Cost: each row fetches `llms.txt` and holds its own `llms.txt` baseline (549 URLs since the 2026-07-21 restructure) when it runs — trivial; it's the mechanism, not waste. Rows rarely run in the same tick.)
- **Digest mode** (`config.digest`) rolls a window's candidates into ONE message via a single LLM call instead of per-item alerts. It **caps the Tier-1 portion at 240** (`DIGEST_MAX_TIER1` = 12 feeds × `MAX_PER_FEED` 20 — a safety rail) but **never truncates Tier-2 additions**: Tier-2 dedup is the snapshot, which `persistTier2` advances to the full set unconditionally, so an un-surfaced Tier-2 addition would be lost forever, whereas a dropped Tier-1 item re-surfaces next run via `lastNotifiedIds`. `trackingIds` = the digested set only. On an LLM error the digest returns `[]` without advancing snapshots (the window retries the next *scheduled* run — hence the widened `lookbackDays` as a retry cushion). `quietMode` lets an all-churn day reply `SKIP`.
- **Daytime window for Highlights** is the runner's quiet-hours, NOT `config.hour` — `isScheduledTimeDue` only supports a single once-per-day hour (incompatible with "every 2h"), so Highlights omits `hour` and night-suppression rides `isQuietHours` (same as X Highlights). Absent a configured quiet-hours window the row fires 24/7 every 2h (the `minScore 0.8` gate keeps that rare).
- **Gate-score calibration logging.** The gate path logs one `gate-score n=… score=… min=… surfaced=… …` line per candidate (greppable prefix `gate-score`; `score=omitted` = the model dropped it as churn). Mine the log history after a week of real output to set the final `minScore`.
- **Known structural limit:** Tier-1 is capped at `MAX_PER_FEED` (20) most-recent entries *per fetch* regardless of window, so the Weekly digest only ever sees each busy feed's last ~20 commits — older commits in the week are invisible. Acceptable because the digest is thematic ("themes + top picks"), not exhaustive.

### Config fields (JSONB)

| Field | Default | Description |
|---|---|---|
| `feeds` | `DEFAULT_ANTHROPIC_FEEDS` | Tier-1 Atom feed list (omit to track the code default) |
| `lookbackDays` | 7 | How far back to read each feed (a candidate-set bound, not the dedup key) |
| `tier2` | `false` | Enable the llms.txt + blog slug-set diff |
| `llmsTxtUrl` | `platform.claude.com/llms.txt` | Override the doc index URL |
| `blogSections` | news/engineering/research | anthropic.com listings to diff. Since ~2026-10-20 the engineering listing links `/research/<slug>` (`/engineering/<slug>` 308-redirects there): `BLOG_ARTICLE_PREFIXES` widens its match and `canonicalBlogUrl` canonicalizes to `/research/` on fetch and when reading the baseline (the stored row is rewritten only when `persistTier2` runs), so engineering and research share URLs and Tier-2 candidates are deduped by id (#857) |
| `gate` | `false` | Score new candidates with Haiku (Highlights/per-item path) |
| `digest` | `false` | Roll the window's candidates into ONE digest message (Daily/Weekly path; mutually exclusive with `gate`) |
| `minScore` | 0.5 | Drop scored candidates below this 0–1 threshold (gate path) |
| `model` | Haiku (`DEFAULT_MODEL`) | Gate/digest model (digest rows use Sonnet) |
| `timeoutMs` | 90000 (code) | Model-call timeout. Set ≥150000 so it clears the runner's 120s watcher-timeout floor (the runner widens its net to `timeoutMs + 30s`). |
| `quietMode` | `false` | Allow literal `SKIP` to suppress the batch/digest. Item mode reads `SKIP` as an empty list also without it |
| `hour` / `minute` | — | Time-of-day gate (Europe/Oslo) for digest rows, read by the runner's `isScheduledTimeDue` |
| `prompt` | gate/daily default | Override the gate or digest criteria. A digest in item mode does not use it, see Alert digests |
| `captureCandidates` | `false` | Persist gated candidates into the `summary_candidates` inbox (Candidates → Summaries). Gate path only. Pair with the **standard** gate prompt (`DEFAULT_ANTHROPIC_GATE_PROMPT`) so the 0.5–0.8 middle is scored — the strict Highlights prompt only emits ≥0.8 and would leave the inbox to the alerted items. |
| `candidateMinScore` | 0.5 | Inbox capture floor — candidates scored ≥ this are queued, **independent of `minScore`** (so the relevant-but-not-urgent middle that stays silent on Telegram still lands in the inbox). |
| `candidateMinScoreByKind` | commit 0.7, release 0.8 | Per-kind capture-floor overrides keyed by URL shape (`commit` / `release` / `doc` / `blog`). Unset kinds use max(`candidateMinScore`, built-in kind default); an explicit value wins outright. Exists because Haiku scores keyword-rich GitHub churn 0.55–0.85, so one flat floor either drops good docs or keeps release stubs. Capture-only; alerts keep `minScore`. |
| `autoPromoteScore` | — (off) | Auto-summarize floor (Phase D). A captured candidate scored ≥ this is summarized **in-process** immediately — no manual click — onto the `anthropic-summaries` shelf. **Opt-in**: unset → nothing auto-promotes (the inbox just fills). Requires `captureCandidates`; deduped to rows still `new` (never re-summarizes one already summarizing/summarized). Start high (~0.9–0.95) — each one spends a real Claude call. The kick (`autoPromoteCandidate` in `src/anthropic/summarizer.ts`) resolves the summarizer bot + muninn config itself, since the watcher has neither in scope. |

State table: `watcher_snapshots(watcher_id, key, value JSONB, updated_at)` — keys `tier2:llms` and `tier2:blog:<section>`. Added in migration `046` and mirrored in `db/init.sql` (the `schema-drift.test.ts` guard requires both, identical). `seed`: `scripts/setup-anthropic-watchers.ts` reconfigures the base row → Highlights (`{tier2, gate, minScore:0.8, captureCandidates, candidateMinScore:0.5, autoPromoteScore:0.9}`, standard gate prompt) and creates the Daily/Weekly digest rows (`{tier2, digest, hour, minute, model:sonnet}`).

### Candidate capture → the Candidates → Summaries inbox (Claude Learning Center, Phase B)

The Highlights row's gate already scores + writes a "why" for every new item. With `captureCandidates: true` it also persists each candidate scored ≥ its **kind's capture floor** into **`summary_candidates`** (`src/db/summary-candidates.ts`) — a ranked, pre-annotated reading queue surfaced on `/summaries`. Two cuts on the one score: `minScore` (0.8) → Telegram alert, the capture floor → inbox.

**Shelf-capture policy (2026-07).** The inbox reuses the alert gate's score for a different question ("is a *summary of this page* worth reading?"), and Haiku scores keyword-rich GitHub churn 0.55–0.85 — so capture is source-aware, in `captureGatedCandidates` only: (1) **merge/rollup commits** (`isShelfWorthy`, title `^Merge (pull request|branch(es)|tag|…)` on a `/commit/` URL) are dropped deterministically, whatever their score — a summary of a merge diff is noise (skips log at info, since the adjacent `gate-score` line may say `surfaced=true` for the same item); (2) **per-kind floors** (`captureFloor` + `candidateKind` by URL shape): commits need ≥ 0.7, releases ≥ 0.8, docs/blog stay at `candidateMinScore`. Calibrated against real inbox rows: spec-repo churn scored 0.55–0.68 while every hand-summarized commit scored 0.7+; SDK `v0.x.y` release stubs clustered at 0.75–0.8, and the 0.8 release floor equals the seeded alert `minScore`, so **alerted ⇒ capturable** holds (a release that interrupts on Telegram always has an inbox row to summarize from). Tune per-kind via `candidateMinScoreByKind` after mining `gate-score` logs / `summary_candidates.status` — or read the **Calibration tab** on `/summaries` (display-only), which aggregates that same `summary_candidates` history into per-kind acceptance rates + a suggested `candidateMinScoreByKind` snippet (`candidateOutcomeStats` in `src/db/summary-candidates.ts`; it never writes watcher config — you hand-copy the floors). Acceptance excludes auto-`expired` and pre-051-`unknown` dismissals via the `dismissed_reason` column (migration `051`), counting only human `manual` rejections against summarized rows. Note the layering: the deterministic filter + floors are capture-only (alert logic keeps `minScore` unchanged), while the sharpened gate-prompt LOW list (merge commits, version-stub releases, follow-up corrections) intentionally shifts *scores* for both paths — the prompt is the probabilistic first line, the capture policy the deterministic backstop. Auto-promote inherits the policy for free — its dedup requires a captured row in status `new`, so a filtered candidate can never auto-summarize. So the relevant middle lands in the inbox instead of being dropped silently. Capture is best-effort (a DB error never breaks the alert path) and deduped by the table's `UNIQUE(source,url)` plus the upstream `lastNotifiedIds` filter (each item captured once; re-captures keep the max score, never resurrect a dismissed/summarized row). `status` walks new → summarizing → summarized | dismissed | error; `doc_id` links the resulting `anthropic-summaries` doc (Phase C/D). Table added in migration `047`, mirrored in `db/init.sql`.

**Hybrid curation (Phase D).** A *third* cut on the same score auto-promotes the clear headliners: with `autoPromoteScore` set (≥ ~0.9), every captured candidate at/above it is summarized **in-process right after capture** (`maybeAutoPromote` → `autoPromoteCandidate` → the shared `kickCandidateSummarize` the `/summarize` route also uses), landing on the shelf with no manual click. The mid-band (≥ `candidateMinScore`, < `autoPromoteScore`) waits in the `/summaries` inbox for a hand-pick. Auto-promote is opt-in, fire-and-forget (the slow Claude call never blocks the watcher run), and deduped to rows still `new`. The seed sets it to 0.9 on the Highlights row — but only on a fresh box, since the setup script skips reconfigure when the row already exists.

The stricter `DEFAULT_ANTHROPIC_HIGHLIGHTS_PROMPT` (≥0.8-only) remains exported as a config option for anyone who wants the original quiet-alerting calibration back — but it leaves the inbox to the alerted items only (no middle band), so it's not paired with `captureCandidates`.

## Wiki Gardener (wiki-gardener.ts + src/gardener/)

A weekly watcher that clusters recently-ingested summaries (the four
`SUMMARY_SOURCES` collections) and drafts knowledge-wiki page **proposals** into
the `wiki_proposals` table, plus a **web review gate** (`/wiki/gardener`) that
approves a draft into the wiki (muninn's first wiki write) or rejects it. The
Telegram alert (🌱) names the `/wiki/gardener` route.

Pipeline (`src/gardener/runner.ts` `runGardener`): harvest → cluster →
target-resolve → **map (pass-1)** → draft → shape-gate → persist → notify →
**(web gate) approve → apply**.

- **Harvest** (`harvest.ts`): list docs across the summary collections
  (`GET /api/collection/<c>/documents?include_dates=1`), filter to `date >= now −
  lookbackDays` (default 14) and drop the consumed set (`source_docs` of `applied`
  proposals), then fetch full bodies (batched 20). The listing gives only
  `{id,url,date}`; title/category/author are derived from the fetched body.
- **Cluster** (`cluster.ts`): one Haiku call (`callHaikuWithFallback`, `source:
  "wiki_gardener_cluster"`) with the interest profile injected augment-only.
  Output JSON clusters `{topicKey, kind, domain, label, docIds[], rationale}`.
  This call and the map call below ask for 32,000 tokens and 180 s
  (`GARDENER_ANSWER_ROOM`): thinking counts inside the limit, and at the router's
  4,096 all 21 cluster answers from 2026-09-06 to 2026-12-28 were cut, which read as
  runs with nothing to propose. Measured 2027-01-02: 84 documents took 14,839 tokens.
  **An answer that could not be read is not an empty list.** `parseClusters` and
  `parseDocPageMap` return null for no JSON, no list, or a list with no usable entry.
  A run that then ends with no draft throws ("the model gave no readable answer about
  …"), so run health and the failure alert see it; a run with something to draft
  drafts it and its alert ends "(not complete: …)". The same holds for the backlog
  drain: it ends in error and keeps its journal, so the batch comes back through
  Recover instead of becoming one source page per document.
  The prompt also inlines the **existing concept/entity page titles + aliases**
  (from the wiki index, loaded pre-cluster; source pages excluded, capped at
  500, marked as data not instructions) with a rule to reuse the canonical
  title verbatim for an already-covered topic — that exact-title label is what
  flips target-resolve to `update` instead of creating a near-synonym duplicate
  (the 2026-07-08/07-10 orphan-duplicate defect, fixed in PR #242).
  A pure skip/size/cap filter runs **before any draft call**: unknown docIds
  dropped, `docIds.length >= minClusterSize` (default 3), skip topicKeys with a
  **recently** `rejected` OR a live `draft`/`approved` proposal, cap at
  `maxProposalsPerRun` (default 3).
  - **Rejection SKIP is TTL'd (default 7 days, `GARDENER_DEFAULTS.rejectedSkipDays`
    — a bare constant, not a per-bot config field).** A rejection is a verdict on
    one draft, not a permanent verdict on the topic; before the TTL, healthy
    clusters died on week-old rejections every run. Two seams feed off the single
    rejection history: `rejectedTopicKeys()` (ALL rejections) feeds the
    **cluster-prompt hint** (`rejectedLabels` — informed re-try, so the model
    reuses a prior topicKey instead of coining a near-synonym), and
    `recentlyRejectedTopicKeys(days)` (`resolved_at > now() − rejectedSkipDays`,
    NULL `resolved_at` ⇒ expired/re-tryable) feeds ONLY the **skip set**. TTL-ing
    the hint too would be amnesia — the two are deliberately split in the runner.
    **Sub-TTL ops escape hatch** (a bad-draft rejection on a healthy topic that
    shouldn't wait out even 7 days): move the row OUT of the `rejected` status so
    it leaves the skip predicate immediately — there is deliberately no un-reject UI.
- **Target-resolve** (`target-resolve.ts`): the LOCAL wiki store
  (`getWikiIndex({root: wikiDir})`, loaded before clustering and reused) is the
  oracle — `update` on a normalized title/alias match among **same-domain
  concept/entity pages**. Same-kind matches win outright; a **cross-kind**
  match (PR #247: entity cluster titled like an existing concept page) still
  updates that page, returning a `kind` override the runner uses to re-kind
  the cluster (draft prompt + shape-gate + proposal row) — the wiki's
  classification beats the cluster model's guess. Source/analysis pages and
  cross-domain pages are never match targets (a title collision with them
  stays a `create` — nothing downstream re-checks the existing page's type
  before an update overwrites it). Otherwise `create` (huginn scores are never
  consulted).
- **Map — pass-1 doc→page mapping** (`doc-page-map.ts`, runs AFTER target-resolve,
  BEFORE the size/cap gate): whether a doc gets *clustered at all* is pass-0's roll;
  a doc that squarely belongs on an existing page shouldn't depend on it. A second
  cheap Haiku call (`callDocPageMap` seam, `source: "wiki_gardener_map"`, same
  backend + tracer as the cluster call) maps each harvest-window doc onto AT MOST
  one existing concept/entity page (candidate policy = `resolveTarget`'s; the map
  excerpt `mapExcerptOf` surfaces section HEADINGS so a multi-topic news-roundup doc
  reveals its breadth, unlike the cluster prompt's heading-stripped `excerptOf`).
  `mergeDocPageMappings` folds each valid mapping into `resolvedAll` — **the mapped
  page WINS** (a strong doc→P mapping lands on P regardless of the doc's membership in
  OTHER clusters; the old covered-skip that dropped the mapping whenever the doc sat in
  any update cluster is gone): **deduped** (the mapped page's OWN update cluster already
  contains the doc → the one true no-op), **append** (a resolvedAll update cluster
  already targets that page → add the doc, deduped), else **synthesize** a 1-doc
  update cluster (label = page title, topicKey = slug, resolved through the SAME
  `resolveTarget`; honors the same live/recently-rejected skip set as pass-0 → tallied
  `skip`). Before synthesizing, a **collision guard**: if a DIFFERENT resolvedAll
  cluster already carries the synthesized topicKey (e.g. a pass-0 create whose slug
  coincides — NOT the mapped page's own update, caught by the dedup/append above), the
  synthesis is dropped and tallied `collision` — drafting both would waste a draft call
  since the pass-1 rescue always loses to the pass-0 cluster's earlier
  `insertWikiProposal` `ON CONFLICT (COALESCE(wiki_name, bot_name), topic_key) DO NOTHING`. A doc may end up
  in both a create AND a synthesized update (no cross-mode dedup). Skipped entirely when
  the wiki has no concept/entity pages (no candidates ⇒ no call); best-effort (a
  map-call error degrades to "no mappings", never aborts the run). A `map` stage span
  carries `{mapped, synthesized, appended, deduped, collision, skip_dropped}`; one
  adjacent structured log line reports the outcome. **Known limit:** the
  synthesized/mapped update still competes in the size/cap gate
  unchanged — on a mature wiki where most single docs match an existing page, the
  weekly `maxProposalsPerRun` (3) is the binding constraint on which mapped docs
  actually draft; the backlog drain's higher cap (8) keeps more.
- **Draft** (`draft.ts`): one `executeOneShot` per cluster on the bot's connector
  (explicit `timeoutMs: 300000`, `toolSurface: "none"` — no tools, no MCP). Summaries are inlined as
  **untrusted** delimited data. The **shape-gate** rejects a draft unless the
  frontmatter parses with required keys, `type` matches the cluster kind, the body
  is non-empty, and `target_path` is **path-confined** (relative, `..`-free,
  inside `wikiDir` under `concepts/`/`entities/`/`life/**` matching the domain, or
  the update target's existing dir). After the gate, an **alias-hijack guard**
  (`stripOwnedAliases`, PR #246) deletes any alias an existing DIFFERENT page
  already owns as title/name/alias (kept aliases preserved raw, never
  re-encoded; update drafts keep their own page's aliases; warn-logged). The
  same strip re-runs at **apply time** against a fresh index (a canonical page
  created while the proposal awaited review still wins its aliases; the target
  path counts as self so create re-runs after a crash-after-write stay
  idempotent).
- **Phantom-source containment (PR 4).** The drafter sees only the target body +
  doc summaries, so it invents `[[source pages]]` that don't exist. Three parts:
  (a) the conventions digest tells it to list source **URLs verbatim**, prefer
  URLs over `[[source page]]` refs, and never fabricate source-page names (a
  resolved `[[ref]]` surviving guard (b) is intentional — softened, not banned);
  (b) a deterministic guard in two halves — *persist-time* `replaceUnresolvedSourceLinks`
  (`draft.ts`, run in the runner after `stripOwnedAliases`, before insert) drops
  frontmatter `sources:` entries that are unresolved `[[wikilinks]]` and appends
  the cluster's real `source_docs` URLs (same raw-preserving edit as the alias
  strip; null index ⇒ every wikilink treated as broken), and *persist-time*
  **body containment** `containBodyLinks`/`containDraftBodyLinks` (`draft.ts`, run
  in the runner after `replaceUnresolvedSourceLinks`, before insert; re-run at
  **apply time** against the fresh index for TOCTOU symmetry with the alias
  re-strip) de-links every unresolvable **body** `[[wikilink]]` to plain bold text
  — `[[Zone 2 Cardio]]` → `**Zone 2 Cardio**`, `[[X|label]]` → `**label**`. This
  is symmetric with the `sources:` guard: a wikilink is a CLAIM that a page exists,
  and only the wiki index can make that claim. Self-referential links (target ==
  the page's own title) are de-linked too (in update mode the page resolves against
  itself, but a page linking itself is never real navigation); NO `[[#Heading]]`
  anchor rewrite (the render emits no heading ids, so an anchor would be a dead
  link that only looks healthy — bold is honest); fenced ```code``` blocks + inline
  `code` spans are left verbatim. **Null index ⇒ SKIP containment** (can't tell
  resolvable from phantom; don't de-link a whole draft on an index outage — warn +
  proceed). The split/rejoin preserves frontmatter bytes verbatim (`stripFrontmatter`
  is lossy). What it de-linked is persisted on the row in the `contained_links`
  JSONB column (`{delinked: string[]}`, migration 061, nullable) and rendered on the
  review gate as a neutral informational `N links auto-de-linked` chip. The legacy
  read-time scanner `scanUnresolvedBodyLinks` (`draft.ts`) survives ONLY as the
  fallback for rows with a NULL `contained_links` (drafted before containment) —
  those still show the old amber `N unresolved links` chip; the draft's own title is
  never flagged; (c) an optional `searchRelated` seam
  (`GardenerDeps` → `SharedGardenerSeams` → `buildGardenerSeams`, one huginn
  `/api/search` per `wikiCollections` collection in brief mode / corrective off,
  merged + capped top-3) inlines a "POSSIBLY-RELATED EXISTING PAGES" block into
  the draft prompt so the model folds into / See-also's siblings instead of
  duplicating. The seam is **omitted entirely when `wikiCollections` is empty**
  (absent seam ⇒ no block, never an unscoped search) — extending the
  `SharedGardenerSeams` Pick is load-bearing (without it the optional seam never
  threads through and the feature silently no-ops). Any `searchRelated` error
  degrades to no block, never aborts the draft.
- **Persist + notify**: each proposal is persisted **as its drafting completes**
  (a mid-run timeout can't strand undrafted proposals). One alert with a
  **per-run-unique id** (`wiki-gardener:<proposal ids>`) — the runner's
  `lastNotifiedIds` dedup runs unconditionally, so a static id would drop every
  run after the first. `dedupContentHash`'s per-type skip list covers `wiki-gardener`.
- **Weekly-run drop-tally snapshot (drain parity).** `checkWikiGardener` wires the
  runner's `onTally` hook (fires once after clustering, before the draft loop) and
  persists a `WeeklyGardenerRun` (`{finishedAt, clustersFound, kept, dropped,
  dropTally, evictedTopics, unread?}`) to `watcher_snapshots` key **`gardener:lastRun`** via
  the existing `setWatcherSnapshot` — DISTINCT from the drain's `backlog:lastRun`
  (`LastBacklogRun`), whose `attemptedDocs`/`fallbackDrafted` shape would collide.
  Written in a `finally` around the run (success AND throw-after-clustering — the
  tally's cluster counts are honest even if a later draft throws), best-effort so a
  snapshot write never masks the run's error. The pure builder `buildWeeklyGardenerRun`
  is exported + unit-tested. `onTally` gained a third arg (`allDropped:
  ClusterDropEntry[]`) so `evictedTopics` is the LOSSLESS structured tail
  (`{topicKey, reason, size}`), not the trace-capped 500-char topics string; the
  drain ignores the arg. Surfaced on `/wiki/gardener` via the GET's `weeklyRun` live
  field + the strip's `weeklyRunHtml` branch ("N clusters found, K kept (reason) — D
  dropped") — the cap-eviction the page previously showed nothing about.

**Review gate + apply (PR 2).** The `/wiki/gardener` dashboard page
(`src/dashboard/routes/wiki-gardener-routes.ts` + `views/wiki-gardener-page.ts` +
the bundled `wiki-gardener-browser.ts` client) lists a bot's proposals with a
rendered markdown preview (reuses `renderWikiHtml`), a current-file→draft unified
diff for `update` mode (`src/utils/line-diff.ts`, dependency-free LCS line diff),
the source summaries, and Approve / Reject buttons (draft rows only). The `/wiki`
header carries a 🌱 Gardener link + pending-draft count badge.

- **Status machine** (CAS in `src/db/wiki-proposals.ts`, mirroring dev_runs):
  `draft → approved → applied | stale | error`, and `draft → rejected`. Each
  transition is `UPDATE … WHERE id=… AND status=<from>` returning the row; a lost
  race returns null → **409**. Endpoints: `POST /api/wiki/proposals/:id/{approve,
  reject}` and `GET /api/wiki/proposals?bot=<name>` (all statuses, newest first).
- **Apply** (`src/gardener/apply.ts`, DB-free + temp-dir-testable — the route owns
  the status CAS): update mode first resolves the target against the LOCAL wiki
  index (an unindexed target ⇒ `error` — the row's own path is never trusted as
  its confinement anchor) → re-run path confinement (defense in depth; reserved
  basenames `log.md`/`index.md`/`CLAUDE.md` are always rejected, also at the
  shape-gate) → staleness check (`update`: sha256(current) must equal `base_hash`;
  `create`: target must not exist — either mismatch ⇒ `stale`, no write) →
  `Bun.write` the draft → insert a `log.md` entry **after the `# Activity Log`
  header, before the first `## [`** (`## [YYYY-MM-DD] create|update | <Title>` +
  `- via wiki-gardener, N sources`, Europe/Oslo date; creates log.md if missing) →
  **WIRE STAGE** (`src/gardener/wire.ts` — stops every gardener page shipping as an
  ORPHAN: before this PR the page was written but never linked in) → refresh the
  wiki-store cache (`getWikiIndex refresh`) → fire-and-forget huginn reindex over
  the **union** of the target's collection + every collection the wire stage
  touched (each `life/**` → `wiki-life`, else `wiki`; failures warn, never fail or
  delay the apply) → mark `applied`. `stale`
  rows show an explanation and become eligible again on the next weekly run.
  - **Wire stage** (`buildIndexEntry` / `insertIndexLine` / `buildSeeAlsoEdit`,
    pure + unit-tested; best-effort **per file** — a wiring failure warns and
    continues, the page write stays source of truth): (a) inserts the page's
    `## Concepts` **index.md** bullet (`- [[Title]] — <one-liner>`, one-liner from
    rationale/first body paragraph ≤120 chars, **cut back to before any `[[` the
    cap would split** — a bare slice shipped an unclosed `[[`, and a link starting
    at/near offset 0 drops the one-liner entirely rather than emitting `— [[…`)
    in case-sensitive ASCII order within
    the byte-matched `### AI / Claude / Coding` (domain ai) or `### Health / Learning`
    (domain life) block — **create mode only**; **entity ⇒ skipped** (People/Orgs/
    Products isn't derivable — file manually) and a **missing `###` ⇒ skip, never
    creates a heading**; (b) adds an inbound `## See also` `[[link]]` on up to 3 of
    the proposal's **`related_pages`** that still resolve in the fresh apply-time
    index (creates the `## See also` section if absent). Both edits are idempotent
    (a `[[Title]]` already present ⇒ no-op) and **bypass the base_hash CAS**
    (additive, re-read at apply time — accepted tiny race). `related_pages` is the
    persisted output of the runner's `searchRelated` seam (`jsonb [{title, relPath?}]`,
    migration 062, nullable) — the top-3 related pages that previously only fed the
    draft prompt and were thrown away. **Both the normal write path AND the re-run/
    early-return recovery path run the wire stage** (the crashed pass may never have
    reached it). Legacy rows (`related_pages` NULL) get the index entry only. The
    review gate previews the planned wiring (index line or entity-skip note + the
    pages that will gain a See-also link) in a "Wiring on approve" card, computed
    read-time from `related_pages` + the live index (`wiki-gardener-wiring.ts`).
  (A **manual** counterpart to this fire-and-forget reindex now exists on the
  `/wiki` reader's Index card — `POST /api/wiki/reindex` fans huginn's per-collection
  `/update` over every backing collection and polls `/update-status`; see the
  wiki-routes row in `src/dashboard/CLAUDE.md`.)
- **Recovery + races**: apply is **re-run safe** (target already == draft ⇒
  `applied` without rewriting or duplicating the log entry), and the approve
  endpoint also accepts rows stuck at `approved` (crash between the approve CAS
  and the terminal CAS) — re-approving re-runs apply. Applies are **serialized per
  wiki root** (in-process single-flight), so two create proposals racing to the
  same `target_path` resolve one `applied` / one `stale`. Every terminal CAS
  result is checked — a lost CAS is surfaced as 409, never reported as success.

**Manual "Ingest backlog" drain (PR 2).** The weekly run only clusters a *recent*
window, so the all-time tail of never-ingested summaries grows unbounded (measured
by `src/wiki/ingest-backlog.ts`). The **"Drain a batch (N)"** button on
`/wiki/gardener` drains that tail through the SAME `runGardener` pipeline in bounded
batches — one click replaces a manual ingest session, every judgment call becomes a
reviewable proposal. Clicking the primary button expands an inline informed-consent
confirm panel (`[Start batch] / [Cancel]`, PR 1) — it explains that a click drains a
bounded batch of `min(batchSize, remaining)` (not all N) as a ~10–20 min background AI
job — before any POST fires. The strip renders one honest labeled sentence (total never
ingested · per-source · **eligible now** = `remaining` · **offered in past runs** =
`queued − remaining`, the offered-and-still-queued count that makes the sentence add up,
NOT the raw all-time `offered` · **drafts awaiting review** = client-side count of
`status === "draft"` proposals) from the pure `backlogStripModel` in
`views/components/wiki-gardener-strip.ts` (unit-tested, DOM-free). Mechanics live in
`src/gardener/backlog.ts`:
- **Shared constants** (`BACKLOG_BATCH_SIZE 40`, `BACKLOG_MAX_PROPOSALS 8`,
  `DRAFT_TIMEOUT_MS` — hoisted here from the checker; the weekly checker imports it
  back) so route, helper, and checker can't drift.
- **consumed-complement trick**: rather than teach `harvestDocs` an "only these ids"
  option, the run marks every listed doc EXCEPT the selected batch as consumed, so
  harvest's existing consumed-filter caps to exactly the batch; `lookbackDays` is
  `BACKLOG_LOOKBACK_DAYS` (~10y) so the window filter never drops an old doc. Huginn
  is listed ONCE per run (`assembleBacklog`) and `runGardener.listDocs` is served
  from that memoized snapshot.
- **Batch selection**: newest-first over queued docs, minus already-**offered** keys,
  capped at the batch size. Offered memory is a per-watcher `watcher_snapshots` set
  (`backlog:offered`) persisted **BEFORE** `runGardener` runs (at-most-once — a
  crashed run skips its batch rather than re-offering it and starving the tail). A
  rejected proposal's docs re-enter the queued COUNT but stay offered (never
  re-offered); recovered only by the **Reset** affordance (`backlog-reset` writes an
  empty snapshot). The `Reset offered (N)` button shows whenever `queued − remaining > 0
  && !running` (PR 1 — no longer only in the fully-drained "all offered" state), gated +
  labelled on the SAME offered-and-still-queued count as the strip so it never renders
  `Reset offered (0)`; the all-offered state keeps its "all offered / Reset to re-run"
  wording. The offered set needs the `wiki-gardener` watcher_id (the
  snapshot FK) — no row ⇒ the feature is unavailable (control hidden / 404).
- **Progress + soft cancel** (PR 2): `startBacklogRun` seeds a per-bot
  `BacklogProgress` (`getBacklogProgress`) synchronously when the mutex is acquired
  (`stage: assembling → harvesting → clustering → resolving → drafting`, plus
  `draftsDone`/`draftsTotal`/`currentTopic`) and clears it when the run settles. The
  work fn (under the mutex) threads three optional seams into `runGardener` —
  `onProgress` (writes the progress map at the same points the tracer marks),
  `shouldAbort` (reads `cancelRequested`), `onAborted` (captures the skipped keys).
  `runGardener`'s return type is unchanged (`Promise<WatcherAlert[]>`); the weekly
  checker passes none of these, so its behavior is byte-identical. `shouldAbort` is
  polled at the top of each draft iteration AND once right after clustering (so a
  cancel during harvest/cluster doesn't wait for resolve + the first draft). On abort
  the loop `break`s — already-persisted proposals are kept — and `onAborted` returns
  the not-yet-drafted clusters' docs **minus the docs of clusters that already
  produced a proposal** (clusters may share a doc). The work fn then re-persists the
  offered set = `offeredWithBatch − skippedKeys`, so exactly the cancel-prevented
  docs return to the queue while declined/never-clustered docs stay offered (at-most-
  once preserved — re-offering the ≤8 surviving-but-declined docs would starve the
  tail). `requestBacklogCancel` returns false when no run is in flight (the likely
  cancel-racing-settle case). Deliberate non-goals: no hard-abort of an in-flight
  draft (soft cancel bounds stop latency at ≤ one draft), no SSE (progress rides the
  existing 3s GET poll), no offering-after-drafting. The last-run record grows an
  optional `cancelled: {drafted, of}` field (`of` = `draftsTotal` from the last
  `onProgress`) — distinct from `error`.
- **Crash safety — run journal + recovery** (PR 3): before offering a batch the
  work fn persists a **run journal** to `watcher_snapshots` key `backlog:run`
  (`{startedAt, batchKeys}`), and the settled outcome to `backlog:lastRun` (a durable
  fallback the extended GET reads after a restart drops the in-memory `lastBacklogRuns`
  map). Journal order matters: written **BEFORE** `persistOffered` (a crash between the
  two recovers as a harmless no-op — subtracting keys never offered — whereas the
  reverse would recreate the unjournaled strand). The journal is cleared on a
  success/cancel settle but **deliberately KEPT on the error settle** — a `runGardener`
  throw (huginn 500 mid-harvest, draft-timeout escalation) strands its batch exactly
  like a process crash, so leaving `backlog:run` in place routes the errored batch
  through the same Recover/Dismiss banner (detection is `journal exists && !running`,
  which holds after an error settle too). The settle uses a two-arg `then(onFulfilled,
  onRejected)` so a clear-journal hiccup in the success path can't be miscaught as an
  error outcome. **Interrupted-run detection** (GET, outside the cache): when a journal
  exists and no run is in flight, the GET adds `interrupted: {at, batchSize, drafted}`,
  where `drafted` = journal batch keys found in the bot's proposals' `source_docs` with
  `created_at ≥ startedAt` (the shared pure `draftedKeysSince(proposals, startedAt,
  batchKeys)` scan — the **time bound is load-bearing**: `source_docs` persist on
  terminal rows, so after a Reset a re-batched doc could match an OLDER run's rejected
  proposal and be wrongly counted as drafted, hence never returned). **Recovery**:
  `backlog-recover` returns the undrafted docs (`batchKeys − draftedKeys` — the coarse
  math, chosen because a crash may predate clustering so no cluster info exists) to the
  offered pool and clears the journal; `backlog-dismiss` clears only. Both run under
  the per-bot mutex (run in flight ⇒ 409) — a stale banner's Dismiss in another tab
  must not null a live run's journal. A fresh Ingest
  **auto-recovers a pending journal in-mutex as the work fn's first step** (before
  `assemble()`), NOT as a route pre-flight — a check-then-recover in the route is the
  same lost-update TOCTOU class the reset guard documents (two near-simultaneous clicks
  can interleave a recover's offered-write between another run's offered read and its
  union persist). Under the mutex, recover and the new run's read/persist serialize by
  construction; recovered docs are newest-first candidates for the very batch being
  started, so auto-recover (vs a 409) keeps the one-click UX and is strictly safe. The
  banner's Recover/Dismiss buttons (`data-backlog-action="recover"/"dismiss"`) render
  from the pure `backlogBannerHtml` in `wiki-gardener-strip.ts`.
- **Low-volume source fallback** (R4): the drain can produce zero cluster drafts on
  THREE paths — the insufficient short-circuit (batch < `minClusterSize`, before
  `runGardener`), the harvest floor inside `runGardener` (docs < `minClusterSize` → `[]`),
  and the cluster-size gate zeroing a batch that ran. In every case the work fn falls
  back to drafting the batch docs individually as SOURCE pages (`runSourceFallback`),
  **except** when clusters DID form and pass the gate but every draft failed transiently
  (`keptClusters > 0`): the completed-path fallback is gated on `!(keptClusters > 0)` so
  cluster-worthy docs aren't permanently converted to per-doc source pages (they'd become
  pending and never re-cluster) and the strip shows the honest R1 draft-failure copy
  instead of the "(fallback — nothing clustered)" lie. `keptClusters` is undefined on the
  harvest-floor early return, so that path still falls back (the guard is `!(keptClusters
  > 0)`, not `=== 0`). The fan-out also honors a soft cancel (`shouldStop`) and drives a
  "drafting" progress stage.
  injected as the optional `draftSourceFallback` seam on `StartBacklogRunDeps` and bound
  at the route to the now-exported `draftOneBacklogDoc` (via `defaultSourceBacklogDeps`) —
  NOT bare `draftSourcePage` (needs a body+url the drain discarded) nor
  `runSourceDraftBacklog` (re-takes THIS mutex → null). `assembleBacklog` now also returns
  the selected `BacklogCandidate[]` as `batch`, so the fallback drafts from separate
  `collection`/`id` fields and never parses a `<collection>/<id>` key (slashed doc ids
  like `ai/rag/Foo.md` would corrupt a naive split). The seam fetches each body
  internally; the fan-out caps at `BACKLOG_MAX_PROPOSALS` (8) REAL model attempts (cheap
  covered/skipped don't consume the cap; a per-doc throw is contained → one bad doc never
  aborts the rest). The count is persisted as a DISTINCT `fallbackDrafted` on
  `LastBacklogRun` — never folded into `drafted` (gardener CLUSTER proposals), so the #311
  zero-draft rollback still fires (keyed on `drafted === 0`) and the fallback's drafted
  docs get credited as pending via their own proposals. The strip renders "drafted N
  source pages (fallback — nothing clustered)" (or the insufficient-path variant) when
  `fallbackDrafted > 0`.
- **Dismissed memory** (`backlog:dismissed`, PR 2 prune): a sibling snapshot set of
  `backlog:offered` with different semantics — offered means "a drain already spent a
  batch slot on this", dismissed means "a human said never select this". It is unioned
  into ALL THREE selection seams (the drain's `assembleBacklog` exclusion, the source
  drafter's `selectSourceBacklogDocs`, and the weekly harvest's `consumedDocIds` via the
  exported `weeklyConsumedWithDismissed` — the weekly path's ONLY exclusion seam, so
  without it a doc dismissed today is clustered by the very next weekly run), and it
  WINS over `offered` in the review gate's bucket partition (otherwise `Reset offered`
  would silently un-dismiss it). It is deliberately kept OUT of `assembleBacklog`'s
  returned `offeredBefore`, because the caller persists `offeredBefore ∪ batch` back to
  `backlog:offered`. Edited from the `/wiki/gardener` backlog inspector — see the
  `wiki-gardener-routes.ts` row in `src/dashboard/CLAUDE.md` for the routes, guards,
  counter layering, and the huginn DELETE proxy that pairs with it.
  **`scripts/retire-backlog-tail.ts` stays on the OFFERED set by design** (census
  semantics — "a run has accounted for this", and `Reset offered` un-retires it);
  dismissed is the never-select store that nothing resets implicitly. Folding retire
  onto the dismissed set is deferred past v1.
- **Per-bot gardener mutex** (`runExclusive`): acquired by BOTH the backlog run and
  `checkWikiGardener`. A second backlog click while running returns `{state:"running"}`;
  a weekly fire during a backlog run returns `[]` (logged) — the runner still advances
  `last_run_at`, so that week's organic run is skipped (the in-flight batch covers the
  newest docs). The inline backlog path **never** writes `last_run_at`/`force_next_run`
  and drops `runGardener`'s alerts (no Telegram — the user is at the dashboard).
- **Routes** (`wiki-gardener-routes.ts`): `POST /api/wiki/gardener/backlog-run`,
  `POST /api/wiki/gardener/backlog-cancel`, `POST /api/wiki/gardener/backlog-reset`,
  `POST /api/wiki/gardener/backlog-recover`, `POST /api/wiki/gardener/backlog-dismiss`,
  and the extended `GET /api/wiki/ingest-backlog` (adds `running`/`offered`/`remaining`/
  `lastBacklogRun`/`watcherSeeded`/`progress`/`interrupted` + the batch constants
  `batchSize`/`maxProposals` so the confirm panel never hardcodes them, merged fresh
  OUTSIDE the 5-min cache — never mutating the cached object). `BacklogRouteDeps`'
  offered read/write is generalized to per-key `getSnapshot`/`setSnapshot` (the offered
  set, run journal, and last-run all share `watcher_snapshots`), plus `listProposals`
  for the interrupted-run scan. The shared gardener seams are
  factored into `buildGardenerSeams` (exported from `wiki-gardener.ts`) so the weekly
  checker and the backlog run wire identical fetch/cluster/draft/DB seams. The client
  strip (PR 2) replaces the disabled `Running…` button with a live progress line
  ("⏳ Drafting 3/6 — *topic* · started 14:32 · 3 drafts ready below `[Cancel]`") while
  `progress` is present; a weekly run (`running` true, `progress` null) keeps the plain
  disabled `Running…`. The pure progress-line/outcome builders live in
  `views/components/wiki-gardener-strip.ts` (DOM-free, unit-tested); DOM writes stay in
  `wiki-gardener-browser.ts`.

**Config** (per-bot `config.json` `gardener` block, validated at discovery):
`{ enabled?, minClusterSize?, lookbackDays?, maxProposalsPerRun? }`. Requires the
bot to have `wikiDir` set (a missing `wikiDir` warns and returns no alerts). The
backlog run reuses `minClusterSize` but overrides `lookbackDays`/`maxProposalsPerRun`.

**Seed**: `bun scripts/setup-wiki-gardener.ts [--apply]` creates the jarvis
`wiki-gardener` row — weekly interval, `config.hour: 10` (daytime, clear of quiet
hours), `config.timeoutMs: 2700000` (net headroom for cap 8 drafts at 300s + cluster + harvest;
a timed-out run advances last_run_at and loses the week).

Schema: `wiki_proposals` (migration `057`, mirrored in `db/init.sql`; the
`contained_links` column is migration `061`, `related_pages jsonb` [apply-time
See-also wiring memory] is migration `062`); the `watchers.type` CHECK gains
`'wiki-gardener'` (migration `056`).

## Wiki Linter (wiki-linter.ts + src/wiki/lint.ts)

A weekly sibling of the gardener that checks a bot's knowledge wiki for hygiene
issues and emits ONE summarizing Telegram alert (🧹) pointing at
`/wiki/gardener`, which hosts a **Lint findings** section. Findings are
**transient** — recomputed on demand from the wiki tree via `getWikiIndex` + the
`lintWiki` engine; there is no findings table and **nothing is ever written to
the wiki** from this path.

⚠️ **It is no longer purely a report, and the qualifier is exact.** Since check 8
(the three SERIES checks, `src/wiki/lint-series.ts`) a finding can carry a `fix`,
and the run SEEDS those into `wiki_proposals` as `kind: "lint"` rows for the
human review gate — a DB write, never a wiki one, and refused outright when the
instance is wiki-readonly or the ROOT is registered read-only. A pass seeds
when the bot has a `wikiDir`, `getWikiIndex` reads the wiki, and neither
read-only check refuses; it seeds even with zero fixable findings. A pass with
no `wikiDir` or an unreadable wiki returns `[]` before seeding. The seeder's
self-heal retires every live group no current finding mints (`draft` rows, and
`approved` rows no Accept or Dismiss holds), and a wiki
whose fixable findings are all fixed is exactly where that matters. The cost is
one indexed read per wiki per week. Do not restore a `fixable.length` guard in
`wiki-linter.ts`; the first cut had one, and it left fixed cards live forever.
Seeding is best-effort: a seeding failure warns and the report still goes out.
Rules and cuts: `src/wiki/CLAUDE.md`; the rows, the group apply and why
Dismiss is durable: `src/gardener/CLAUDE.md`.

- **Lint engine** (`src/wiki/lint.ts`): pure functions over a built `WikiIndex`
  plus per-file content reads. Each finding is `{ check, relPath, message,
  detail?, fix? }` — `fix` on check 8's findings alone. The full set of checks
  is `LINT_CHECKS` in `src/wiki/lint.ts`. Where each check's rules live:
  checks 1–5 and 7 in the list below; check 6 splits, with its lint-specific
  facts in the list below and the rule it enforces in `src/web/reference/notes.md`;
  check 6b has a one-line summary below and its rule in `src/web/reference/notes.md`;
  check 10 (`question-block`) and check 10b (the card shape) are in the answer
  cards' **Lint** bullets in `src/web/reference/notes.md`; checks 8, 9 and 11 onward are in the «Lint check N»
  sections of `src/wiki/reference/notes.md`, which this command lists:
  `grep -n '^#.*Lint check' src/wiki/reference/notes.md`.
  The engine's first checks:
  1. **broken-link** — re-runs `extractWikilinks` + `extractMarkdownLinks` per
     page and resolves against the index (the store's builder silently drops
     unresolved targets, so resolution is recomputed here); `../`-escapes are
     external refs, not broken.
  2. **orphan** — pages with no inbound `backlinks`; reserved basenames
     (`log.md`/`index.md`/`CLAUDE.md`, same set as `src/gardener/draft.ts`) are
     skipped as subjects AND discounted as sole-linkers (an index-of-contents
     must not mask a page nothing else references). Explainers (`.html`) never
     join the graph, so they're excluded as subjects.
  3. **stale-updated** — a frontmatter page (`---` fence) missing `updated:`,
     whose `updated:` is unparseable, or whose `updated:`/`created:` is stamped
     more than `FUTURE_DATE_SKEW_MS` (48h) in the future — the stamp the reader's
     recency sorts drop SILENTLY by design (`isImplausibleFutureDate`, imported
     from `wiki-filter.ts`: one predicate, one constant, two consumers), so this
     is its only operator-visible signal. The two fields are checked
     INDEPENDENTLY: the missing/unparseable `updated` branches deliberately do
     NOT return early, or a page whose future `created:` is corrupting "Recently
     added" would report only the mild missing-updated finding. Plain
     no-frontmatter files are skipped (not the gardener's page shape); "older
     than mtime" is NOT flagged.
  4. **missing-sources** — a `concept` page that cites no sources. **Scoping
     note:** the gardener's own draft convention (`draft.ts`) uses a `sources:`
     frontmatter list + a `## See also` section, NOT a `## Sources` heading — so
     the check accepts EITHER a `## Sources` heading OR a non-empty `sources:`
     frontmatter (the conservative reading; a literal `## Sources`-only check
     would flag every gardener-written page). `entity` stubs + reserved files
     are out of scope.
  5. **index-truncation** — a line carrying a DANGLING `[[`. **This block owns
     the numbers**; `src/gardener/CLAUDE.md`, `wire.ts`, `store.ts` and `lint.ts`
     point here rather than re-stating them.

     A wikilink cannot span lines, so a dangling `[[` is debris from a truncated
     line — which the gardener's own `indexOneLiner` produced until 2026-08-29 by
     slicing at 119 chars regardless of where a `[[` sat. It matters beyond
     cosmetics: a line-based `\[\[([^\]]+)\]\]` scan WITHOUT a `\n` exclusion
     (which the 2026-08-16 index lint was) then matches across the break and
     reports the swallowed next entry as uncatalogued — 26 false "missing from
     index" findings and 17 duplicate entries in that pass. Measured on the live
     roots the day it shipped: jarvis 5 (all real, all `index.md`), memory 1 (a
     real `[[[link\nspanning]]]`), mimir 0, melosys-kode-wiki 0 — i.e. no false
     positives over 2,284 pages. Reserved infra is IN scope here (index.md is
     exactly where it lands).

     **The predicate is SHARED with the writer** — `firstDanglingWikilinkOpen`
     (`src/wiki/store.ts`), which `truncateOneLiner` backs its cut up to and this
     check reports — so the two cannot disagree about what "dangling" means. It
     answers the FIRST dangling opener, and dangling has TWO branches: no `]]`
     follows on the line (the cross-line swallow), or another `[[` intervenes
     before it (`[[Foo [[Bar]]` → the phantom target `Foo [[Bar`, eating the real
     `[[Bar]]`). Both used to be judged by `lastIndexOf("[[")`, which sees
     neither once a LATER opener closes normally: `…[[Unclosed junk …[[Real
     Page]]` shipped and reported clean.

     Four exclusions, each a false positive: **fenced blocks**, via the SHARED
     `fencedLineMask` (`src/wiki/core/wiki-integrate.ts` — CommonMark opener
     and closer rules, reused rather than re-implemented; the naive
     `/^\s*(```|~~~)/` toggle lets ``` and `~~~` close each other, lets a
     3-backtick line close a 4-backtick block, and — worst, because it is silent
     and unbounded — is flipped ON by an ordinary prose line carrying an inline
     code span, masking the rest of the file); **YAML frontmatter**, whose values
     are strings (`title: 'A [[weird'`); **inline code spans**, stripped PER LINE
     with CommonMark's run-length pairing (not via `stripCodeSpans`, whose fence
     removal joins the lines around a block and could balance a genuine dangling
     `[[` against a later line's `]]`; and not via a `` `[^`]*` `` replace, which
     mis-pairs the double-backtick form); and **an MDX/JSX `{[[` opener**
     (`<ComparisonTable rows={[[`, mimir house style) — that narrow and no wider.
     The finding quotes the RAW line, since a quote from the code-span-stripped
     text greps to nothing. An INDENTED code block is still in scope (accepted).
  6. **nested-annotation** — a `[[wikilink]]` whose TARGET carries component
     markup: `[[<Fact n="4" v="ok">Some Page</Fact>]]`, which makes the markup the
     link target. Shipped by the fact-check integrate pass on 2026-08-10 (jarvis
     commit `1c1f978`, three links on one page, repaired by hand 2026-08-16). **The
     whole rule — the write-side expansion, the correction refusal, the post-splice
     repair and why the shape is what it is — lives in `src/web/reference/notes.md`**, stated
     once; this check is its third line of defence, over pages nobody wrote through
     those seams (a hand edit, another writer, a regression), and it consumes that
     rule's own `NESTED_MARKUP_RE` rather than a copy.

     Lint-specific facts: exclusions are `index-truncation`'s, through the same
     shared helpers in `src/wiki/core/wiki-integrate.ts` (`fencedLineMask`,
     `frontmatterEndLine`, `maskJsxArrayOpeners`, plus `maskLineCodeSpans` from `src/format/code-spans.ts`) — all of
     which matter concretely, since mimir's own plan for this fix quotes the broken
     shape in a ```markdown fence and again in backticks, six times over. The
     excerpt is LOCATED in the masked line and QUOTED from the raw one at that
     offset, which is what makes it greppable: `search`ing the raw line found the
     backticked documentation occurrence on a mixed line, and an offset into the
     code-span-STRIPPED line indexes a string that appears in no file. Reserved
     infra is IN scope (the shape is a dead link wherever it lands). Re-measured
     2026-08-30: **jarvis 0 (1,148 pages), mimir 0 (477)** — the earlier "1,625
     pages" was those two counts added together and attributed to mimir alone — and
     a control copy of mimir's plan page with ONE live occurrence added reports
     exactly that line and none of its six documented ones.
  6b. **unrendered-fact-mark** — a page whose zone-aware `countFactWrappers` differs from the `fc-mark` elements (inline span and `fc-mark-block` alike) `formatWebHtml` renders for its body: a `<Fact>` shipping as literal markup, such as one across a table row's pipes written before #500. Report-only; the rule is in `src/web/reference/notes.md`.
  7. **stem-collision** — two same-stem MARKDOWN pages, one of which `store.ts`'s
     precedence rule (`.md` > `.mdx`) therefore DROPPED from the index. The
     continuous regression guard behind the apply path's approve-time refusal
     (`src/gardener/CLAUDE.md`); it exists because the drop is otherwise invisible
     — the shadowed page is not in `index.pages` at all — so the check reads the
     store's own new `WikiIndex.shadowed` record rather than scanning for pairs.
     The finding is filed against the SHADOWED page, the one that vanished.

     **This section OWNS the same-stem census.** `lint.ts`, `store.ts` and
     `src/gardener/CLAUDE.md` point here rather than restating numbers — three
     different counts for one measurement is what the first cut shipped. Everything
     below re-measured 2026-08-30 over all **six** registered roots (jarvis 1,148
     pages · capra 70 · huginn-nav 540 · mimir 477 · melosys-kode-wiki 355 · memory
     304), with `scripts/`-free read-only index builds.

     **Cross-extension SHADOW groups (what `index.shadowed` records): 11 groups /
     22 pages, and every single one is a `.md` page shadowing a same-stem `.html`
     explainer** — jarvis 1, mimir 4, melosys-kode-wiki 6, the other three roots 0.
     Markdown-vs-markdown shadows: **0**. So with the `.html` exclusion in place
     this check reports **0 on all six roots**.

     **Same-EXTENSION same-stem groups (the `displayTitle` shape, never shadowed and
     never reported): mimir 5 groups / 11 pages** — 4 groups / 9 pages once the
     reserved `index` group is discounted, e.g. three `projects/<x>/architecture.md`
     — **melosys-kode-wiki 2 / 4, memory 2 / 32** (the 30 per-project `MEMORY.md`
     hubs), the other three roots 0.

     **Three exclusions, each stated because each is a real population.**
     *Same-EXTENSION twins in two folders are NOT reported*: `store.ts` calls them
     "two real pages that simply share a filename" and keeps both behind a
     `displayTitle` prefix, so they are not in `index.shadowed` at all — reporting
     them would be a permanent unfixable list, and the write-side guard
     (`findStemTwin`) allows the cross-folder case for the same reason. *Reserved
     infra* (`index`/`log`/`CLAUDE`) is out, the `checkStaleUpdated` exclusion, and
     the same set the guard exempts. *A shadowed `.html` EXPLAINER is out* — **and
     this is where the check's scope deliberately DIVERGES from the write guard,
     which DOES count `.html`.** The two answer different questions: the guard
     refuses a write that would CREATE a shadow, this reports shadows that already
     exist, and all 11 live ones are pre-existing pairs a human kept. Including them
     would ship this check permanently red on three of the six wikis while costing
     the guard nothing on a wiki nobody is writing to. ⚠️ The rationale the first
     cut gave for this exclusion — that the pairs are MDX-compile-pipeline output
     "which `store.ts` already handles with `pipelineSourceSiblingHtml`" — is
     **false and was checked**: that helper drops a `<dir>/src/<stem>.mdx` SOURCE and
     never touches an `.html`, none of the four mimir `.html` twins has such a source
     or the `<!-- generated from` marker, and one of them
     (`blogs/claude-hivemind-reply-correlation.html` under
     `plans/claude-hivemind-reply-correlation.md`) is cross-folder. They are
     hand-authored. Reporting them properly is worth its own check with its own
     remedy; it is not this one.
- **Adding a check is compiler-enforced now.** `LintReport.counts`, the watcher's
  `CHECK_SUMMARY` and the gardener page's `LINT_LABELS` are all
  `Record<LintCheck, …>`, and `summarizeCounts` iterates `LINT_CHECKS` itself
  rather than a re-typed order — it walks the CHECKS, not the label map, so a
  hand-kept order missing a new check alerted with an empty sentence even with
  every map full. In the client bundle `LintCheck` must come in as `import type`
  only; a value import drags `node:path`/`Bun.file` into the browser bundle.
- **Route**: `GET /api/wiki/linter-findings?wiki=` (in `wiki-gardener-routes.ts`)
  resolves the wiki like the proposals route, runs `lintWiki` on demand, and
  returns `{ findings, counts, generatedAt }`. A missing/unreadable wiki degrades
  to a 200 with an `error` field, never a 5xx. `getWikiIndex` already TTL-caches,
  so no extra cache. **Works for EVERY registered wiki, bot-owned or standalone**
  — it used to refuse `entry.source !== "bot"` and then resolve a bot it used for
  nothing but a `log.warn` field, which left the standalone `WIKI_EXTRA` wikis
  (mimir, melosys-kode-wiki — the two carrying the most hand-authored
  frontmatter) with no lint surface at all. Linting is a pure index read: no
  connector, no collections, no bot-keyed DB rows. The gardener page's client
  therefore calls `loadLint()` UNCONDITIONALLY, including on a wiki it reports as
  gardener-"unavailable" (standalone, no collections).
- **Watcher** (`wiki-linter.ts`): stays deliberately BOT-ONLY — it delivers a
  Telegram alert and a bot is what owns a delivery channel, unlike the on-demand
  route above. Skips (returns []) when `wikiDir` is unset or
  the wiki is unreadable; otherwise summarizes the counts into one `WatcherAlert`
  (`Wiki lint: 3 broken links, 2 orphans, … — review at /wiki/gardener`) with a
  per-day-stable id `wiki-lint-<YYYY-MM-DD>` (`todayOslo`). The runner's
  `dedupContentHash` skip list covers `wiki-linter` — the dated id dedups same-day
  re-runs, and skipping content-hash lets an identical count next week still
  notify (content-hash would false-drop a recurring report).
- **Seed**: `bun scripts/setup-wiki-linter.ts [--apply]` — weekly interval,
  `config.hour: 11` (one hour after the gardener's hour-10 slot so the two wiki
  watchers don't fire in the same tick), `config.timeoutMs: 300000` (lint is
  fast — fs + parsing). Idempotent: skips if a `wiki-linter` row already exists.
- Schema: the `watchers.type` CHECK gains `'wiki-linter'` (migration `058`,
  mirrored in `db/init.sql`).

## Wiki Committer (wiki-committer.ts)

A **daily** commit sweeper that catches wiki writes the per-write commit seam
(`src/wiki/commit.ts`) missed: manual edits outside muninn, a crashed
gardener-apply run, and writes SKIPPED because the repo was off its default
branch when they landed (the seam deliberately defers those). It exists because a
wiki repo silently accumulating uncommitted pages is one `git clean` away from
losing them (the 2026-07-23 huginn-jarvis incident).

- **Subsumed by the repo-sync loop — but only on EVIDENCE it runs.** On a machine
  running `SYNC_REPOS` (`src/sync/`), this sweeper stands down for every repo a
  `wiki`-mode entry covers AND whose sync ledger shows a tick that got THROUGH
  its LOCAL (commit) section without failing in it, within
  `SYNC_SUBSUME_MAX_AGE_MS` (~26h, just over this sweeper's own daily cadence) —
  `syncSubsumesSweeper` in `src/sync/run.ts`, compared on git TOPLEVELS so
  huginn-jarvis's nested wiki root matches its repo. Standing down is not merely
  a de-duplication: the sweeper has NO quiet period, so it would commit the file
  the loop is deliberately holding back because it was edited 30 seconds ago, and
  it pushes without ever rebasing, so on a two-machine setup its pushes are silent
  non-fast-forward failures. The skip is marked `ok`, not `skipped` — the work IS
  being done, by the loop, so a health streak here would escalate an alert on a
  healthy configuration. **Configuration alone is NOT evidence:** parseable
  `SYNC_REPOS` used to stand the sweeper down forever, so a machine whose launchd
  tick was never installed (or whose plist silently failed to load) had nobody
  committing the wiki at all — the 2026-07-23 page-loss shape reached through the
  fix for it. **Nor is a tick that RAN evidence:** a tick whose fetch fails
  (unreachable origin) commits nothing and used to refresh the freshness clock
  anyway, holding the sweeper down for as long as the machine stayed offline —
  hence the local-section clock above. **Nor is a tick that merely REACHED the
  commit path:** one that dies inside it every 15 minutes (a signing key that
  expired over a reboot, a refusing pre-commit hook, a bad `user.email`) commits
  just as little. **The rule exactly as implemented:** an `error`, `transient` or
  `blocked` outcome from BEFORE or INSIDE the local section stamps no evidence —
  but one from AFTER it (a failed push, the no-upstream `blocked`) DOES stamp,
  because the local commit path genuinely worked and this sweeper could add
  nothing the loop did not already commit (except a failure INSIDE the push retry's
  second local section, which stamps nothing either); a hard `deferred` stamps for
  the same reason. Two residuals, accepted: (a) a loop whose PUSH has failed for days keeps
  subsuming and this daily warn stays silent — the `/models` Repo sync card is red
  with a FRESH "last commit pass", which says the diagnosis is the push, not the
  commit; (b) a repeating hard `deferred` with nothing in-subtree dirty stamps
  evidence without ever invoking `git commit`, so a broken signing key is
  undetected in that state until in-subtree dirt appears.
  **One state subsumes without evidence:**
  `blocked`, because a sweep would commit a human's half-finished merge
  (`listWikiSubtreeDirty` treats a `UU` entry as ordinary dirt). **The sweeper
  runs the loop's own tree check on EVERY tick** (`treeOperationBlock`, F37, arch
  review 2026-11-16): the ledger is in memory and a restart empties that
  `blocked`, so after a subsumption check that falls through, a rebase, `git am`,
  merge, cherry-pick, revert, paused sequence, bisect, unmerged paths or an
  `index.lock` anywhere in the repo stands the sweep down. A stale or future-dated
  lock marks `error` with a first-day `wiki-sweep-fail-<date>` alert (as the
  commit failing on that lock used to); the rest mark `skipped` and escalate on
  the streak. A clean repo with a cold ledger still sweeps. The conditions producing `blocked` persist across
  ticks until a human clears them, so a one-tick sample is sound there. Everything
  else — `error`, `transient`, `paused`, no-upstream, a cold ledger — falls through
  once evidence is stale; `paused` harmlessly, since this sweeper no-ops off the
  default branch itself (the `onDefaultBranch` guard below). **The warn is decoupled
  from the stand-down**: `configuredButIdle` is simply "no commit pass in ~26h", so a
  loop that has committed nothing gets a `log.warn` naming the four causes worth
  checking — the 15-min tick not firing, origin unreachable / the loop pre-flight
  blocked, `git commit` itself failing (signing key, pre-commit hook, `user.email`),
  or a muninn restart inside the last 15 min (the sync ledger is in-memory) — even in
  the `blocked` case where it still stands down. It points at the `/models` Repo sync
  card's "last commit pass" field, which is the clock the warn is reading. With `SYNC_REPOS` unset
  the sweeper behaves exactly as before.
- Per tick, for the bot's `wikiDir`: resolve the git toplevel (reusing the
  exported `gitToplevel`/`onDefaultBranch` from `commit.ts`, not reimplemented);
  **not-a-repo / off-default-branch ⇒ no-op** (a feature checkout is left for a
  later run). On the default branch, `listWikiSubtreeDirty(top, wikiDir)` runs
  `git status --porcelain -z -- <wikiDir>` (scoped to the wiki subtree, so
  unrelated repo dirt is never touched; `-z` + a `rawStdout` flag on the shared
  `git()` helper because a leading status-column space would be trimmed away and
  corrupt the first entry) and returns the dirty wiki-relative paths + the subset
  that are **deletions** (absent from disk). It commits exactly those via
  `commitWikiChange` under `[sweep] daily wiki sweep: N files` with the file list
  in the commit body (new `opts.bodyLines`), pushing per `wikiAutoCommit.push ??
  true`.
- **Deletions** are committed too: `commitInner`'s exists-on-disk filter would
  drop a removed page, so the sweeper passes them as `opts.deletions` — those
  bypass the filter and `git add -- <path>` stages the deletion (recorded as a
  `D` in the commit). No `.obsidian` exclusion — Obsidian churn is already
  gitignored in the target repo, and a blanket skip would wrongly drop
  legitimately-tracked `.obsidian` config.
- **Report-only otherwise**: emits a `WatcherAlert` (💾) ONLY when it swept
  (low urgency) or when a sweep it attempted FAILED (medium) — quiet when
  clean/off-branch/not-a-repo, matching the linter. Per-day-stable alert id
  (`wiki-sweep-<YYYY-MM-DD>`); the runner's `dedupContentHash` skip list covers it so a
  recurring daily sweep with the same summary still notifies.
- **Quiet-hours run-exempt**: the sweeper's side effect is a **git commit, not a
  user notification**, so the runner does NOT skip its run during the owner's
  quiet hours (the common overnight 22–08 window would otherwise silence an
  hour-9 sweeper forever). `wiki-committer` is in the runner's
  `QUIET_HOURS_RUN_EXEMPT` set (`isQuietHoursRunExempt`) — during quiet hours the
  checker RUNS (commits + logs activity) but its Telegram/Slack **alert send is
  suppressed** (the alert still persists in-thread, or is held for the next digest
  with the switch on, + activity-logs, so the sweep
  stays auditable without an overnight ping). Every other watcher type keeps the
  original whole-run quiet-hours skip.
- **Seed**: `bun scripts/setup-wiki-committer.ts [--apply]` — daily interval
  (24h, a **1-day staleness floor** so a missed window still fires the next day)
  + `config.hour: 9` (daytime, clear of the common overnight quiet-hours window
  AND of the gardener's 10 and linter's 11 slots), `config.timeoutMs: 300000`.
  Idempotent: skips if a `wiki-committer` row exists.
- Schema: the `watchers.type` CHECK gains `'wiki-committer'` (migration `064`,
  mirrored in `db/init.sql`).

**Index-card badge.** The `/wiki` reader's Index card shows an "uncommitted
changes: N" badge when the wiki's git subtree is dirty (`wikiDirtyStat` on
`GET /api/wiki/index-coverage` — a cheap `git status` line count + the oldest
dirty file's mtime; 0 when not a git repo). Amber normally, **red** once the
oldest dirty file is > 24h old (the sweeper should have caught it); absent when
clean.

## Consolidation Gardener (consolidation-gardener.ts)

The **weekly automation leg** of the consolidation gardener. Where the Atlas
rail's **Draft synthesis** button (PR 2) is a manual, one-cluster-at-a-time
trigger, this watcher scans a wiki's semantic overlay on a weekly cadence, finds
the synthesis-CANDIDATE clusters of the wiki's OWN pages, skips clusters already
drafted/approved/applied, ranks the rest, and drafts the top `capPerRun` through
the SAME PR 2 drafter seam (`draftAndPersistSynthesis`, `src/gardener/synthesis-drafter.ts`)
into the `wiki_proposals` gate under kind `synthesis`. Unlike the concept/entity
gardener (which clusters external summary docs into concept pages) this clusters
the wiki's OWN pages into saga-style `type: blog` narrative pages under `blogs/`.

- **Config** (JSONB on the row): `config.wiki` (required — the wiki name, e.g.
  `"mimir"`), `config.threshold` (edge threshold for `computeClusters`, default
  `0.98` = the Atlas slider default), `config.capPerRun` (max real model drafts
  per run, default 2 — a small cap so a single run never floods the gate; the
  tail drains over subsequent weeks).
- **Run** (`checkConsolidationGardener`, injectable `ConsolidationGardenerDeps`
  seams so it's unit-tested without huginn/DB/model): (1) resolve the wiki via
  `findWiki`/`getWikiRegistry` — no entry / no collections ⇒ warn + skip, **no
  alert**; (2) read the wiki index; (3) fetch the semantic overlay via the SHARED
  `getSemanticOverlay` (`src/wiki/atlas-semantic.ts`, the same seam the atlas
  route + the Draft-synthesis button use) — huginn down ⇒ null ⇒ **non-sticky
  skip, no alert spam**; (4) `computeClusters` at threshold, keep only badged
  `candidate` (non-`tooBroad`) clusters; (5) **PRIMARY dedup** — skip clusters
  whose `synthesisTopicKey(label)` is in `getLiveOrAppliedTopicKeysByWiki` (the
  same live-OR-applied skip-list the button's 409 checks, so a button-drafted OR
  applied cluster is never double-proposed); (6) resolve the synthesis bot
  (`resolveWikiSynthesisBot` — mimir → jarvis via pin) for draft attribution;
  (7) `rankCandidates` (size DESC, then narrative-member SHARE, then id — pure +
  unit-tested) and draft the top `capPerRun` **sequentially** through the drafter
  seam. Never throws for a degraded external source — warns + returns `[]`.
- **Alert** (🧩): only when ≥1 proposal actually persisted, with a **per-run-unique
  id** (`consolidation-gardener:<proposal ids>`) naming `/wiki/gardener?wiki=<name>`.
  A **zero-draft run sends NO alert** (nothing to review). The runner's
  `dedupContentHash`'s per-type skip list covers `consolidation-gardener` (belt-and-suspenders with the
  unique id). **NOT quiet-hours run-exempt** — it alerts a human, so a run landing
  in quiet hours is skipped whole (unlike the `wiki-committer` git-commit sweeper).
- **Telemetry**: the runner threads its `watcher:consolidation-gardener` span into
  `checkConsolidationGardener` via `telemetry.tracer`; each draft's traced one-shot
  attaches a `claude` child span under it (mirrors how `wiki-gardener` reuses the
  runner span), so runs land on `/traces` + `/agents` truthfully.
  `watcherConnectorInfo` labels the row from the **bot's own connector/model**
  (like wiki-gardener — the draft `executeOneShot` is the dominant work).
- **Seed**: `bun scripts/setup-consolidation-gardener.ts [--apply]` (default
  `WIKI=mimir`) — weekly interval, `config.hour: 10` (daytime, clear of quiet
  hours, the wiki-gardener slot), `config.timeoutMs: 1200000` (20 min net headroom
  for cap-2 drafts + overlay fetch). `bot_name` = the wiki's resolved synthesis
  bot; `user_id` = that bot's `getBotDefaultUser` mapping — a missing mapping is a
  **FAIL-LOUD** error (watchers.user_id is NOT NULL; the script refuses to insert a
  placeholder owner). Seeded **disabled** for safety (the orchestrator enables it
  at landing); idempotent (skips an existing row for the same wiki). The generic
  `POST /api/watchers/:id/trigger` route is the Run-now path (no new UI).
- **Home attention**: `src/dashboard/home-attention.ts` surfaces pending wiki-keyed
  synthesis drafts per gardener-capable standalone wiki (`countDraftWikiProposalsByWiki`)
  — bot-keyed `getDraftCounts` never sees them (they're keyed by `wiki_name`).
- Schema: the `watchers.type` CHECK gains `'consolidation-gardener'` (migration
  `066`, mirrored in `db/init.sql`).

## YouTube Discovery (youtube-discovery.ts)

Weekly (plan muninn-youtube-discovery, PR 3; outcomes reworked by architecture review 2026-11-16, F14/F16). Each run lists `youtube-summaries` with dates and takes the documents dated in its window (`discoveryWindowStart`): the last 7 days, widened back to the UTC day of this bot's newest STORED watcher run (`getLatestDiscoverRunAt("watcher", botName)` → `seedWindowStart`, at most 14 days), and further back to `carryFrom`, the oldest seed the previous run left unsearched (its cap or its deadline), at most 28 days (`DISCOVER_MAX_CARRY_DAYS`). The anchor is the stored run, not `last_success_at`: the runner writes that column for email only. A seed with any stored run (any origin, any time) is skipped, so the widened band is never searched twice; then the newest are capped at `config.maxSeeds` (1–10 via `readIntKnob`, default 5) and `runDiscovery` runs once per seed. Each run that made a shelf is saved with `origin: 'watcher'` and `failed` (migration 092: how many of its searches failed; a search that found nothing is a success); the watcher returns no alert of its own, only `health.finish()`. Captures beyond the cap in a busy week stay seeds for later runs through `carryFrom` (newest first each run).

- **Failed seeds:** a seed whose run made no shelf (every search failed, a queries or rank call failed, or the save failed) stores NO row, so an earlier shelf of that seed is untouched and the window anchor does not move. It is recorded in `watcher_snapshots` key `youtube-discovery:state` (`DiscoveryState`: `carryFrom` and `carryTo`, the oldest and newest day of the seeds left unsearched, plus `retry`, doc id → `{attempts, lastAt, error, exhausted?, pending?}`) and is no longer a window seed. Retries run after this week's seeds, in the slots they left under `maxSeeds` plus `MAX_RETRIES_PER_RUN` (5) of their own, only while the deadline allows, fewest attempts first, then the oldest seed, then the oldest failure, so every record gets a turn before any gets a second and a steady capture rate never starves them. Once a failure of an `outage` class (table below) has come with no shelf yet this run, from a week seed or a retry, the remaining retries stand down (logged, not charged an attempt): a 3-week yt-dlp outage would otherwise spend the failed seeds' caps, and a bot with no week seeds learns it from its first retry. A seed-specific failure never stands them down. A seed stops after `MAX_SEED_ATTEMPTS` (3) failed attempts, the first included, each saved by a run that finished: the record is marked `exhausted`, and the warning is logged once, after the final save that marks it lands. A retry reading `not_found` drops the record; so does a run of that seed stored at or after its failure (the reader's Find, any origin) and the seed leaving the listing. The ended check runs before the floor check, over every record. A record that is not exhausted, or a seed `carryFrom` still carried, whose date falls past 28 days with no run of it stored is dropped with one warning per seed and counted as a failed `youtube:store` seed (`N seeds dropped unsearched at the 28-day carry floor` in its detail). A shelf whose searches only partly failed is kept with its `failed` count and is not retried. When the run times cannot be read, a record past the floor is kept unchanged and not retried, and the next run that reads them decides (a carried seed past the floor is let go without a warning, as before).
- **Failure classes (`FAILURE_CLASS`, one table in code, keyed by every `DiscoverRunOutcome` code plus the save, so a new code fails typecheck until classified):**

  | code | class | why |
  |---|---|---|
  | `upstream` | outage | huginn's raw read failed |
  | `model_failed` | outage | the queries or rank call failed in transport (one the deadline cuts is neither: it ends the run uncharged) |
  | `search_failed` | outage | every yt-dlp search of the seed failed |
  | save failed | outage | Postgres refused the shelf |
  | `model_unparseable` | seed | the model answered this document with nothing usable |
  | `not_found` | seed | the document was deleted since the listing (the record is dropped, not charged) |

- **A record's life, every transition:** read: not listed or undated → gone; `pending` → stripped, uncharged, one warning per run naming how many; a run of the seed stored at or after `lastAt` → gone (ended); past the floor and exhausted → gone silently (warned when it exhausted); past the floor, not exhausted → warned and gone, or kept unretried when the run times are unreadable. Planned (fewest attempts, oldest seed, oldest failure, within the budget) → stamped `pending` in the checkpoint. Run: a deadline stop, a deadline cut or a stand-down → unchanged; `not_found` → gone; a shelf → gone; any other failure → `attempts + 1`, `exhausted` at 3. Saved: the final save lands → that is the record, warnings for this run's exhaustions follow; both final saves fail, or the run dies → the checkpoint is the record and the next run strips its `pending`.
- **State robustness:** the stored state is parsed part by part (`parseDiscoveryState`): a malformed retry entry, `carryFrom` or `carryTo` is dropped alone, with a warning, and the rest survives. Before any seed runs the watcher writes a checkpoint: `carryFrom` and `carryTo` = the oldest and newest week seed, and every planned retry stamped `pending` (the run's start) with its count unchanged. The final save is tried twice; if both fail, the checkpoint stands, so no seed the run left is lost, and `youtube:store` is marked `error` with the save failure. A run that dies after the checkpoint (a restart, a `bun --watch` reload, a read that never answers) leaves the same checkpoint. Either way the next run finds the `pending` stamps, warns once, and retries those seeds without charging the lost attempt: whether it ran is unknown, and charging it would exhaust a seed that may have been searched fewer than three times, with no warning. A save that keeps failing therefore retries a seed each run until the 28-day floor, which warns. A run that cannot read the state, or cannot write the checkpoint, stands down: it searches nothing, stores no shelf (the window anchor stays), leaves the stored state as it was and marks `youtube:store` `error`.

- **Deadline:** one run-wide `deadlineAt = start + min(computeWatcherTimeoutMs, TICK_TIMEOUT_MS) − WATCHER_TIMEOUT_MARGIN_MS`, passed to both model calls (the Haiku router's deadline); no seed starts with less than `MIN_SEED_MS` (60 s) left. A row with no `timeoutMs` gets 90 s, so about two seeds; the setup script sets 300 s.
- **Empty listing:** huginn answers with no documents while it rebuilds a collection. While a retry record or the backlog is in time, the run stands down: it marks `youtube:huginn` `error`, warns, searches nothing and keeps them. A record waits when it is not exhausted and the ordinary run would keep it (`recordFate`). The backlog waits while `carryTo`, the newest day it can hold, is on or after the 28-day floor, so older days in it do not end the wait for newer ones. With nothing waiting it is an ordinary quiet run, which clears the records. On a weekly row a listing that stays empty gives at most three such errors, and four when a stored day had to be counted from the first empty run. That run counts from its own day for a future or impossible day, and saves the result, so the wait ends. Without a usable `carryTo` (a state saved before it existed) the backlog waits until 27 days after `carryFrom` pass the floor: the run that saved it can have been no later. A record's `date` counts up to the day of its last failure, which also stands in for a missing one. If the run times cannot be read, a record past the floor waits too. Every run on an empty listing also saves the window's first day as `carryFrom` (with `carryTo` null when no seed is known to wait), because the window alone reaches back 14 days: a capture made during the empty weeks is a seed when the listing is back, up to 28 days old. A listing that has documents but lacks one seed still drops that seed's record. A listing that fails outright saves nothing.
- **Health keys:** `youtube:huginn` (the listing, then each seed's raw read: ok when the listing answered and no read ran; a seed deleted since the listing, `not_found`, is not counted), `youtube:model` (queries + rank calls), `youtube:search` (yt-dlp; a seed fails it when every one of its searches failed), `youtube:store` (saving each shelf). A key is `error` when at least half of the seeds that reached its step failed it (`N of M seeds failed: <first failure>`, marked `partial` when some passed and the run stored at least one shelf, so the alert says part of the run succeeded instead of "not producing data"), `ok` otherwise with the failures in its detail (`youtube:search` adds `N of M searches failed`, over every seed that reached the search step, whatever later step failed), carried when no seed reached it. Retries count like any seed. A model call the run's deadline cuts (it started with under `CUT_START_MAX_MS`, 30 s, left, and rejects with under `DEADLINE_CUT_SLACK_MS`, 1 s, left; the router bounds its last attempt at the deadline, measured rejecting 2–3 ms after it) is no failure: `youtube:model` does not count it, no attempt is charged, a week seed is carried and a retry keeps its record. A call started with more that still rejects at the deadline hung, and is a `model_failed` like any other: the router sizes its attempts from the deadline (a backend attempt gets min(60 s, half the time left), the CLI fallback min(60 s, the rest)), so on the default 90 s row a model that stalls both attempts rejects exactly at the deadline, and a cut judged by time alone left it uncharged every week. A failed listing marks huginn error and carries the other three. `tallyOutcome` reads `DiscoverRunOutcome.stage`. A budget stop is logged, not marked.
- **Escalation (F16):** the recorder is opened with `escalateAfter: runEscalateAfter(effectiveCadenceMs(w))` (`run-health.ts`), so the weekly row alerts after one failed run, as its run health does; the alert id's nag bucket counts from that threshold. Every other `openSourceHealth` caller (x, wiki-committer, consolidation-gardener) passes nothing and keeps 3, though the shared rule would give the daily and weekly ones 1.
- **Known set:** captured ids from the listing's urls ∪ dismissed/queued (`getDiscoverKnownVideoIds`, re-read per seed) ∪ the videos this run already shelved, so a video lands on one shelf per run. A failed save leaves its videos rankable.
- **Profile:** `loadInterestProfile(watcher.userId, botName)`, the owner's, read once per run (on the first rank).
- **Model:** the two calls go through `callHaikuWithFallback` (sources `youtube-discover-queries`, `youtube-discover-rank`), so they follow the row's bot `haikuBackend`; `/models` labels the row `Haiku router (<that bot's backend>)` and reads usage of the rank source (which the page route shares).
- **Seed:** `bun scripts/setup-youtube-discovery.ts [--apply]` — weekly interval, `{hour: 12, timeoutMs: 300000, maxSeeds: 5}`.
- **Tests:** `youtube-discovery.test.ts` injects every seam (`YouTubeDiscoveryDeps`), no `mock.module`.

## Configurable prompts

All watchers support `config.prompt`. Defaults are exported (`DEFAULT_X_PROMPT`, `DEFAULT_EMAIL_PROMPT`) and shown in the dashboard Details tab (labeled "(default)" when using built-in). The dashboard Edit tab pre-fills with the effective prompt.

## Configurable model

`spawnHaiku(prompt, opts)` accepts `opts.model`. Default is Haiku. Watchers pass `config.model` through. Set via dashboard Edit tab. Important: a non-Haiku model (Sonnet) can need a longer model-call timeout, which `config.timeoutMs` sets on `x` and `anthropic`. `checkEmail` never passes it: each attempt gets `HAIKU_TIMEOUT_MS`, 60s.

## Tool-call visibility for Haiku-driven checkers (`spawnHaiku` telemetry)

`spawnHaiku` runs the CLI with `--output-format stream-json --verbose` and parses
it with the same `StreamParser` the chat connector uses, so a Haiku agent's tool
calls surface like a chat turn's. A missing final `result` event (the known CLI
bug) drops to a legacy single-JSON parse (`parseLegacyHaikuOutput`), mirroring
`src/ai/executor.ts`. `HaikuResult` now also carries `toolCalls`, `numTurns`, and
`costUsd` (the latter two optional — direct-SDK Haiku backends leave them unset).

`SpawnHaikuOptions` extends an optional `HaikuTelemetry` seam
(`{ onProgress?, tracer?, captureToolOutputs?, onUsage?, onModelError? }`). The runner builds it per run —
`onProgress = createProgressCallback(requestId, "running_watcher")` fills the
`/agents` Running card's tool mini-log live (and now routes `usage_progress` events
into the run's live token counts), and `tracer = wt` receives tool child
spans (`attachToolSpans`; its `parentLabel` defaults to `"claude"`, which is absent
here so the child spans fall back to the `watcher:<type>` root span) so the traces
waterfall + `getToolUsageStats` pick them up. (The optional 4th `parentLabel` arg
lets the wiki fact-check fan-out attach tool spans under indexed `claude:claim-<i>`
parents instead — the 5 non-factcheck callers keep the default and stay byte-identical.) Threaded through `runChecker` → `checkEmail` / `checkX` (both spawnHaiku sites)
/ `checkAnthropic` (→ `runGate`/`runDigest` → `callAnthropicModel`). The email
watcher's Gmail MCP calls are the primary payoff; X/anthropic gate/digest calls run
no MCP tools, so their mini-log stays empty but `numTurns`/`costUsd` populate.
`wiki-gardener` does not use `spawnHaiku`, so `onProgress`/`onUsage` never fire for
it (no tool mini-log, and — load-bearing — **no tokens on its watcher span's own
attrs**). But it IS handed the telemetry seam now for its `tracer`: `checkWikiGardener`
reuses `telemetry.tracer` (the runner's `watcher:wiki-gardener` span) as
`runGardener`'s `deps.tracer` instead of minting a second, disconnected
`wiki-gardener` root — so the stage spans (harvest/cluster/resolve/draft) and the
per-draft `claude` child span attach directly under `watcher:wiki-gardener`, one
connected `scheduler_tick → watcher:wiki-gardener → stage → claude` tree (see
"Token totals" below). Checkers invoked outside the runner keep working with the
seam absent (`tracer` undefined ⇒ every tracer call is a null-guarded no-op).

**Model-call legibility on `/traces` (#381).** `onModelError` is `onUsage`'s
failure counterpart — fired once per FAILED `spawnHaiku` call (timeout / nonzero
exit / parse error) at the single choke point in `executor.ts`, then rethrown as
before. The runner counts failures in the usage accumulator (`errors` next to
`calls`) and stamps `modelCalls`/`modelErrors` onto the `watcher:<type>` span at
finish, so a run that made no model call (quiet anthropic tick, wiki-committer
git sweep) or whose gate/digest call failed-and-was-swallowed is durably
distinguishable from missing telemetry. A `getRecentTraces` rollup lateral
(mirroring the quiet-skips one) exposes `noModelCall`/`modelErrors` on the tick
row; `fmtBackend`'s blank-cell branch renders a red `model call failed` badge
(beats the quiet-hours label) or a muted `no model call` badge instead of a
dash. The gardener types (`wiki-gardener`/`consolidation-gardener`) are
deliberately NOT stamped — their models run outside spawnHaiku (`executeOneShot`
/ `callHaikuWithFallback` never fire `onUsage`/`onModelError`), so a stamped 0
would lie; their backend surfaces via the depth-agnostic walk lateral over
their `claude` child spans, and their unstamped ticks stay an ambiguous dash.

**Token totals on `/agents` (PR3).** `onUsage` sums a checker's spawnHaiku token
usage across its (possibly multiple, for x/anthropic) calls; the runner stamps the
total + model onto the `watcher:<type>` span attributes and passes them to
`completeRequest`. Because watcher spans are **childless**, `getRecentAgentTraces`
reads `inputTokens`/`outputTokens`/`model` off the watcher span's OWN attributes
(the opposite lookup from the chat child-`claude`-span model join) → they surface
on `/agents` Recent + the completed Running card. The email watcher (~227k input
tokens/run) is the headline payoff. `spawnHaiku` also stamps the telemetry Tracer's
`traceId` onto its `haiku_usage` row (`trace_id` column, migration 060); calls
without telemetry write NULL. The gardener is a special case: its draft
(`executeOneShot`, which never calls `trackUsage`) writes a `wiki_gardener_draft`
`haiku_usage` row at the `callDraft` seam so its dominant token cost isn't lost —
surfaced via the extractor path (`getRecentExtractorUsage` allow-list, alongside
`wiki_gardener_cluster`/`wiki_gardener_triage`), NOT the trace path. The `callDraft`
seam ALSO stamps a `claude` **child** span (via `stampDraftClaudeSpan`) under the
"draft" stage span carrying the draft's model/tokens, and threads `tracer.traceId`
into both `trackUsage` calls + the cluster's `callHaikuWithFallback` so the
`wiki_gardener_cluster`/`_draft` rows join the trace (the #267 join). **This does
not double-count on `/agents` Recent** (the "never both" invariant): the draft
`claude` span is a **child of the "draft" stage span, never the root** — so
`getRecentAgentTraces`' root-child `claude` join (`cs.parent_id = t.id`) can't read
its tokens onto the watcher row — and because the gardener never fires `onUsage`,
the runner stamps **no** token attrs onto the `watcher:wiki-gardener` span itself.
The span is thus token-free on Recent; the `wiki_gardener_*` haiku rows add the
only token numbers. The trace is now a single connected tree (child spans no longer
break the "childless watcher span" assumption `getRecentAgentTraces` relies on for
token reads, precisely because those reads are OWN-attr reads the gardener leaves
unset). The manual drain mirrors this via its own `wiki-gardener-backlog` tracer
(threaded into `buildBacklogGardenerDeps` → `buildGardenerSeams`); its root isn't a
`watcher:%` span, so it never surfaces on the trace-sourced Recent at all.

## Testing

Watcher tests: `runner.test.ts` — tests dedup logic, contentHash, extractProperNouns. Checkers with mockable seams are unit-tested next to their source (`anthropic.test.ts` covers parsing, gate, digest, and the shelf-capture policy against mocked fetch/Haiku/DB; `x.test.ts` similarly). `email.test.ts` covers the email checker's liveness predicate, bounded retry and `coveredFrom` through injected seams; only the live Gmail MCP round-trip needs a manual trigger from the dashboard.
