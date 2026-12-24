# Gardener — Wiki Page Drafting Pipelines

Three drafting pipelines (and two mechanical fix kinds, lint and Stale check) feed the human review gate at `/wiki/gardener` (approve/reject, CAS). Watcher-side scheduling detail: `src/watchers/CLAUDE.md`.

The gate's write verbs — `proposals/:id/{approve,reject}`, `proposals/group/:groupKey/{approve,reject}`, `lint-proposals`, the four backlog prune verbs, the five backlog run verbs (`backlog-{run,reset,cancel,recover,dismiss}`) and `source-draft-{run,backlog,doc}` — answer **415** to anything that is not `application/json` (`dashboard/routes/json-request.ts`), so a bodyless client sends `{}`. A `text/plain` or bodyless POST is a CORS *simple* request; the gate is defence in depth beside the origin guard (`src/auth/origin.ts`), which refuses a cross-site page in every mode. `dashboard/routes/write-route-json-gate.test.ts` walks every write route `createDashboardRoutes` registers and requires that 415 unless the route is on its reasoned allowlist, so a new write route starts red there.

**One approve path.** `runApproval` (`approve.ts`) holds a single row's checks (read-only wiki, stem collision, fact-check lock), the draft→approved claim and the apply. It sets no final status: `claimed: false` changed nothing, `claimed: true` leaves the row `approved` for the caller to settle by the list on `ApprovalAttempt`. New code that applies a row calls this, never `applyWikiProposal`. The caller refuses a grouped row and a read-only instance first.

**Page hashes, for undo** (`auto_meta`, migration 101; plan `muninn-gardener-auto-apply`). A row added with no click carries the hash of its page as created and after each `## See also` line an apply added; undo will delete only such a version. An approved update, a lint fix or a Stale check fix adds none. Each hash is saved BEFORE its write, and with no saved hash the row's own page is not written; an `update` row never gets one, since its page existed before muninn. A `## See also` edit by the wire stage adds a hash only while the page still matches one, so a hand-edited page stays protected.

**Auto-add** (`autoAddCaptured`, `auto-add.ts`; off unless the bot's `gardener.autoApply.collections` lists the collection). Only the capture trigger calls it: a backlog, run-now or Redraft draft waits for a review. A draft it does not add is, or goes back to, a `draft` with the reason in `auto_meta.held`, never `stale` or `error`. The claim sets `addedAt` in the same statement, so an `approved` row without it is a person's click and is never picked up. A claim over 10 minutes old was left by a restart; the next capture finishes it before its own page, by the table in `auto-add.test.ts`. A page recorded as written that is not there now is never written again without a click: it may have been moved or deleted. A new reason for undo to refuse a page belongs in `holdReason` too. An unusual draft waits (`auto-add-rules.ts`: another frontmatter field, another component than `Callout` and `Verdict`, a `created` date that is not the drafting day, a web address in the title (`HOST_AND_PATH`: a lower-case host, no `.md` or `.sh`), an alias over 120 characters), and so does one whose name some page already links to. A related page with uncommitted changes gets no link, unless all of them are «See also» lines muninn adds; a click on Approve links and commits it as before.

**While git waits for a person** (a merge, rebase, cherry-pick or conflict anywhere in the repo; `wikiGitBlock`, `src/wiki/commit.ts`) an apply is refused before it writes: Approve answers 409 and the draft stays, auto-add holds it for a click, undo answers `busy` at once, and a group Dismiss or the self-heal that may meet a written page settles nothing (D10, S7). A half-done row keeps its claim, and a later capture finishes it.

**Undo** (`undoAutoAdd`, `undo.ts`; `POST …/proposals/:id/undo`) takes such a page out within 7 days: links first (`removeLinksTo`, `unlink.ts`), then the page, the log entry, and the row `applied → rejected`, in one write section. Its state is saved in `auto_meta.undo` before the first write, so a second run finishes a stopped one; `removing` in it means the page itself was next, and only a run that has read the page clears it. It refuses, before any write, over someone's uncommitted edit on a linking page (`busy`) and when a link cannot be told apart or taken out (`by-hand`). A new shape of line in `wire.ts` needs its row in `unlink.test.ts`, «which lines go whole». A row with `undo.finishedAt` is never deleted with its summary: it is what makes a new capture of the document wait for review.

**The shelf** (`shelf.ts`, `GET /api/wiki/gardener/added`; client `wiki-gardener-shelf*.ts`) lists those pages on the gate; `shelfState` has the states. Undo first asks `GET …/proposals/:id/undo` (`previewUndo`), which shares `lookAt` with undo: a new refusal goes there, never in one of the two alone. Undo adds what depends on the moment of the write: uncommitted edits, and a page that changes under it.

**Batch review (2026-11-11).** The gate files every ungrouped draft into one of three sections (`sectionOf`, `wiki-gardener-batch.ts`): "AI and tech" (outside `life/`), "Life" (`life/`, no film/TV tag) and "Entertainment — films and TV" (`category` on the listing, `proposalCategory` in `category.ts`: a `life/` target AND a film/TV tag in frontmatter `tags:`, inline, comma or block list; `documentary` and a plain `streaming` are not on the list). A wiki with no `life/` row in any status (`hasLifeDomain`) has one section, "Drafts", and no section chips. The chip row (All sections · AI · Life · Entertainment) shows one section alone; each chip counts the drafts the status and kind filters let through. Each button names its section and what it takes ("Approve 20 of 22 AI drafts"; Entertainment adds Reject all); a batch acts on one section only (client `runBatch`). A batch has no route of its own: it posts the per-card `approve`/`reject` route one card at a time, so every guard above still runs, and each approve still commits and reindexes on its own. The rules, each from a review finding:

- **Planned at the click, narrowed never widened.** The batch takes the cards on screen; a fresh listing read first only drops ids (settled elsewhere, now `drifted` or locked, gone), never adds one the reviewer did not see, and never replaces local rows (`narrowBatch`).
- **Approve all leaves for a human:** a fact-check-locked card, a drifted one, both cards of a same-`target_path` pair, and a create draft whose page an applied row wrote at or after the draft's `createdAt` ("page written since drafting"). An older applied row does not block: the page was deleted or moved since. A row applied in this tab carries `resolvedAt: null` (later than any draft), never the browser clock.
- **It stops on a 5xx, an `error` outcome, a read-only 403, a network failure or `uncommitted: true`** (`batchStopReason`), since an `error` answer has already turned its row terminal and most of those are faults every later card shares; a 409 or `stale` is the card's own and the batch moves on, but a 409 with `git: true` stops it. Stop ends it after the card in flight.
- **One painter per card.** Every card's lock and note come from `paintCardState` in `render()`, read off `actsInFlight`, `redraftsInFlight`, `batchQueued` and `cardNotes`; `act()`, `redraft()` and `runBatch()` change that state and re-render. A batch re-renders after each card, so a painter that wrote to the element captured at click time left a failed click stuck on "Applying…".
- **The result belongs to its view:** a filter change drops a finished batch's result, and a running one's when it ends.

## Wiki gardener (weekly)

The `wiki-gardener` watcher clusters recent summaries (Haiku + interest profile) and drafts wiki-page proposals into `wiki_proposals`. Approve writes the page into the bot's `wikiDir`, inserts a `log.md` entry, **wires it in** (`wire.ts`: index.md catalog line for concepts + `## See also` backlinks on up to 3 persisted `related_pages`; entities skip the index — surfaced in the gate's wiring preview; source pages get their `related_pages` from the Source drafter below), and fires the huginn reindex union of touched collections.

Drafts are contained at persist + apply time: unresolvable body wikilinks de-link to bold (`containBodyLinks`), `sources:` is sanitized to http(s)-only with a pending-ingestion callout for URL-less docs.

The index one-liner is truncated at a WIKILINK-SAFE boundary (`truncateOneLiner`, `wire.ts`): a bare 119-char slice can land inside `[[Some Page]]` and ship a dangling `[[`, which a line-based `\[\[([^\]]+)\]\]` scan then matches across the newline, consuming the NEXT entry's link. Truncate, never repair — appending `]]` invents a target the summary never asserted, and `insertIndexLine`'s idempotence check reads `[[Title]]` substrings. The **dangling-open cut runs regardless of length**: the invariant is "a one-liner never contains a partial link", not "truncation never creates one", and the rationale is model-written — a 40-char one carrying a bare `[[` or a nested `[[Foo [[Bar]]` shipped verbatim past a `length <= ONE_LINER_MAX` early return, whereupon the linter reported the gardener's own write. Three rules: the backup goes to the FIRST dangling opener via the SHARED `firstDanglingWikilinkOpen` (`src/wiki/store.ts`), which the linter's `index-truncation` check also runs — one predicate, so the writer and the detector cannot disagree about what "dangling" means (they DO differ on normalization: the lint strips inline code spans first, the writer decides on raw text — the writer is the strict side, so a rationale quoting `` `[[` `` in a code span is over-cut rather than ever shipping debris); the cut is by code point (`truncateUnits`), since a bare `slice` through an emoji writes a lone surrogate into `index.md`; and a rationale that degenerates under `ONE_LINER_MIN` after the safe cut falls back to the first body paragraph, which is why that source choice happens AFTER truncation. Measurements + the detector: the `index-truncation` block in **`src/watchers/reference/notes.md`** owns those numbers.

Everything after the model call is `finalizeDraft` (`finalize-draft.ts`), shared with any other caller that drafts into the gate. It starts with `normalizeFrontmatterScalars` (`draft.ts`; the source drafter and `pinFrontmatterTitle` run it too): a `title:` or an `aliases:`/`sources:` list item that strict YAML reads differently from `parseFrontmatter` is quoted, compared per value since one bad value makes a block parse throw. What no quoting fixes (`[Doe's Law, X]`: the splitters disagree) is left and logged.

Requires `wikiDir`; per-bot `gardener` config block; seed via `scripts/setup-wiki-gardener.ts`.

## Consolidation gardener (weekly)

`synthesis-drafter.ts` + the `consolidation-gardener` watcher (seed `scripts/setup-consolidation-gardener.ts`) drafts saga-style `synthesis` proposals across a wiki's OWN pages (semantic clusters of the Atlas overlay) into the same gate, keyed by `wiki_name` — the automation leg of the Atlas "Draft synthesis" button. Topic-key dedup skips clusters already drafted via the button.

Its model call is **fenced** (`runFencedOneShot`, see Source drafter below) — the drafted page is the call's RETURN TEXT, so a reachable `Write` loses it. The seven observability strings the seam is parameterized with are pinned by a test (`SYNTHESIS_ONESHOT_IDENTITY`, plus one case that reads `traceName`/`platform` off the REAL trace root rather than the literal object); unlike the source drafter it has NO text-only retry; it relies on the fence alone, which since #580 binds on all four connectors (`toolsDisabled` — see Source drafter below).

## Source drafter (per-article, auto-triggered after every capture)

`source-drafter.ts` takes the drafted page from the one-shot's **return text**, so its model call is fenced against the file-writing tools (`FENCED_EXCLUDED_TOOLS` in `src/core/fenced-one-shot.ts`, re-exported as `DRAFTER_EXCLUDED_TOOLS`; the synthesis drafter above and the fact-check integrate proposer share the same seam) — without that fence the model can satisfy the prompt by writing the `.mdx` to disk and replying "File created successfully…", which parses to no frontmatter title and silently drops the draft (3 lost in one week, 2026-07-28). Since #580 the fenced run has NO tools at all — the clone sets `toolsDisabled` (no built-ins, no MCP servers, no custom agents, mapped per connector in `src/core/fenced-one-shot.ts`) and keeps the deny-list as the belt. The deny-list alone had drifted: Claude Code 2.1.281 shipped `Workflow`, `Monitor`, `SendMessage` and `EnterWorktree` past it, and the bot's MCP servers (gmail, calendar) were never fenced. An EMPTY `allowedTools` still means the full surface; `toolsDisabled` is the only way to say "none".

**Prompt markers.** The create, revise and weekly draft prompts and the fact-check rider fence their data with `promptMarkers(nonce)` (`src/utils/prompt-fence.ts`), one random token per call, so the text stays byte-exact and cannot spell the closing line. A new block uses it too.

**Wiring (2026-09-24).** A source proposal's `related_pages` is its own first resolved body wikilink, concept/entity preferred (`sourceRelatedPages`, cap `SOURCE_BACKLINK_CAP` = 1), in both create and update mode, so the wire stage gives the page one inbound `## See also` link. Two kinds of link are refused, not demoted: one whose `|label` shares no meaningful token with the host's title, name, alias or link text (`[[RAG|quantum mechanics]]`; `labelNamesHost` accepts `[[Andrej Karpathy|Karpathy]]` and `[[Subagents|sub-agent]]`), and a host in the other domain (ai vs `life/`), which would erode the wiki/wiki-life split. Before this every source row persisted `[]` and every approved page was born an orphan: the linter reported 242 jarvis orphans, 240 of them source pages. Run over those 240, the helper de-orphans 237; the 3 left have no same-domain, honestly labeled body link. Cap 1 de-orphans as many pages as 3 at a third of the edits; the extra two land on hubs such as `entities/Claude Code.md`.

### Summary code blocks — what the drafters read (2026-09-15)

huginn's JSON `text` removes every fenced block. The capture trigger passes the summarizer's own output in-process, so it always had the code; run-now, the backlog and per-doc re-drafts, and the weekly harvest read huginn, so they go through `fetchSummaryDoc` (`summary-doc.ts`): the source file via `?raw=1` (`readSummarySourceText`, cleaned copy as the fallback) with the `## Transcript` appendix cut, on the fallback copy too. That still did not keep code on capture drafts — the prompt said "synthesize, don't transcribe" — so `SOURCE_CONVENTIONS_DIGEST` carries a VERBATIM MATERIAL rule: quoted prompts, configs and snippets go into the page as fenced code, whole up to 40 lines. Census and re-draft numbers: mimir `plans/muninn-summary-code-in-wiki.mdx`. Measure with `scripts/measure-summary-code.ts` — `--proposal <id>` and `--page <relPath>` score a stored draft and a page on disk with no model call, `--survey` scores every applied source page (that is how the candidate list is regenerated, not copied from the plan), and `--redraft <collection>/<docId>` calls the model and persists nothing.

### Backfilling a page that already lost its blocks (2026-09-16)

The pages drafted before that rule keep their paraphrase — and the drafter answers `covered` for every one of them, since an applied source page puts the doc's url in the wiki. So `draftSourcePage` takes an optional `update: { relPath, currentText }` (`SourceUpdateTarget`) and `scripts/backfill-summary-code.ts` drives it. Update mode is the gardener runner's update idiom on the source drafter, and it flips five create-mode rules that are each wrong when the page being written is the one the doc already has: the coverage check is skipped (it is the REASON to run), the page at the target path is the update target rather than a collision, `stripOwnedAliases` gets `selfRelPath` (else the page's own aliases read as hijacked and are stripped), the shape gate confines to the page's exact path (so a `life/sources/` page is not moved under `sources/`), and the row is `mode: "update"` + `baseHash` — which the `/wiki/gardener` gate already renders as a current→draft diff and `applyWikiProposal` already CASes.

Three things the mechanism will not do. It does not RENAME: a reviser that returns a different `title:` is skipped (`titleMatchKey`, so typography drift is not a rename), because the page keeps the title it was reviewed under. It does not touch the FRONTMATTER: after the title check, `keepCurrentFrontmatter` (`source-drafter.ts`) splices the current page's fence back over the draft's and carries over only the draft's `updated:` line (replaced in place, or appended), before the persist-time alias strip and url pin run. The prompt asks for the same, but `judgeBackfill` reads no frontmatter (`proseText` strips it), so a reviser that emptied `aliases` or `tags`, or dropped a key the prompt does not name, used to pass. It is restored, not refused; a draft or page with no fence passes through unchanged. And it does not re-draft: the prompt is `buildSourceRevisePrompt`, which hands the model the current page plus the blocks it is MISSING — measured by `missingCodeBlocks`, not judged by the model — and tells it to change nothing else. That checklist is load-bearing: the first spelling asked the reviser to find what was missing, and it answered by returning the page with only `updated:` bumped, both config blocks still lost. With the checklist the same page came back 2/2, and a five-page batch went 1/19 blocks kept → 19/19.

Nothing in that path writes to a wiki — it persists proposals a human approves, and it writes no `source_draft_attempts` row either: that ledger is keyed `(bot, collection, doc)` and upserts every column, so a backfill row REPLACES the capture attempt that links the doc to its applied proposal — for a doc that demonstrably has a page. Measured: the batch that proved this mechanism erased five capture rows before the write was removed.

`judgeBackfill` (`source-backfill.ts`) decides what may be persisted, and it checks BOTH promises, because a score over code blocks can only see one of them: the blocks came back (kept blocks and found lines, neither allowed to drop, and a no-op refused), AND the rest of the page survived (`proseRetention` — the fraction of the page's prose SENTENCES still present verbatim). Sentences, not lines: a good revision splits one paragraph around a restored block. Measured 2026-09-16 — the five good revisions score 1.0, 1.0, 1.0, 1.0 and 28/29, while a full re-draft of one of the same pages scores 3/3 on code blocks and **0 of 29** on prose. That is the case the code score cannot see and the reviewer of 39 diffs should not have to.

Two properties of that measure are load-bearing and non-obvious. **Both sides run ONE pipeline** (`proseText`: frontmatter and fences out, wikilink and bold syntax reduced to their words, whitespace collapsed, THEN split into paragraphs and sentences). That is not tidiness — every defect this guard has shipped was the same shape, the two sides normalized differently, and the second one put 17 of 932 live source pages below the floor against THEMSELVES (worst 0.750): a `**bold span crossing a sentence. Boundary**` (10 of the 17) or a `[[Coding vs. Software Engineering Distinction]]` (7) left a dangling marker on one side only. Simulated by inserting a BARE fenced block every seventh line of each of the 932 pages — a construction that isolates the sentinel handling, since it adds no prose — that pipeline refuses 269 pages and the one below refuses none. Inserting the block *with* its one-line lead mid-paragraph is refused by both (269 and 270), and correctly so: a lead dropped into the middle of a paragraph does delete the page's sentence. The real revisions score 30/30 … 28/29 because the model puts its blocks at paragraph boundaries. One pipeline closes the class by construction: sentences are substrings of the text they were split out of, so a page retains itself whatever its markup does. The paragraph sentinel is the one thing the haystack does NOT carry — it is a split marker for the page side, and leaving it in made a paragraph break the reviser introduces read as deleted prose. And it measures SURVIVAL, not sameness: prose the reviser adds is invisible to it, deliberately, because every restored block is introduced by a one-line lead the prompt asks for.

### Attempt ledger — why a doc has no page (2026-07-31)

Three of the four outcomes (`covered`/`skipped`/`error`) persist NO `wiki_proposals` row, so the doc reappears in the `/wiki/gardener` backlog indistinguishable from one the drafter never ran on — the reason lived only in a log line. **`runSourceDraftForInput` (the one seam every entry point funnels through) records every attempt** to `source_draft_attempts` (`src/db/source-draft-attempts.ts`, migration 068): one row per `(bot, collection, doc)`, latest wins, best-effort (a ledger write must never fail the draft it describes). The `?docs=1` backlog rows carry it (`attachDraftAttempts`); an empty map degrades to the byte-identical pre-ledger payload. A drafter added anywhere else is invisible again. Three callers reach the model around that seam: the backfill script, which writes no attempt row on purpose (see above), `scripts/measure-summary-code.ts --redraft`, a measurement that persists nothing, and Redraft, which upserts its row with `trigger_source = redraft` inside the transaction that replaces the proposal.

Both collision skips carry the BLOCKING PAGE (`findCollidingPage` returns the page, not a boolean) so the row deep-links it. **`POST /api/wiki/gardener/source-draft-doc`** re-runs one doc with an optional `title` override: the drafter uses it verbatim and **forgoes the collision retry** — that retry's SKIP branch is exactly what drops these docs, and it must not overrule a title a human chose. An override that is also taken is answered from the index before any model call; `sanitizeTitleOverride` collapses whitespace + drops quotes, since the value is interpolated into the prompt.

### Summary fact-checks — carried into the draft, flagged at the gate (2026-10-06)

A summary fact-check is saved in `summary_factchecks`, keyed `(collection, doc_id)`. The source drafter reads that row through the `getFactcheck` seam, keyed by its own `input.collection` + `input.docId`, and never parses the summary body for it (`factcheck-carry.ts`). In **create mode only**:

- **The rider.** `buildFactcheckRider` lists the ❌/⚠️ claims with their corrections, parsed from `answer`, capped at 2,000 chars. It says the summary "still states" them only when the row matches the doc's raw source file (`summaryFactcheckStale` over the `readSourceText` seam — a re-run since the check may have dropped them); a stale row, a failed read or no reader says it "may still state some of them", Share's rule. Which claims count is `correctableVerdict` (`src/db/summary-factchecks.ts`) over the saved `claims` — the same predicate the gate counts with, so a claim found only as an `answer` heading rides nothing. The rider tells the model to attribute each claim every time, list of the speaker's points included ("The video claims X; sources say Y", the noun from the URL's host first and the collection second, `sourceKindNoun`), to report every claim it does not list as the summary states it, attributed and with no verdict (measured on 3 real runs: 1 judged an unlisted claim outright and 1 was borderline, against 3/3 under a plain "say nothing" rule — the rule is only partly followed), and not to reproduce the fact-check section. When there is no row, or the check found only ✅/❓, the rider is empty and the prompt is byte-identical to the prompt for an unchecked doc (a test pins its hash). A lookup that throws counts as "not checked".
- **The block.** A fact-check section or block the model wrote anyway is stripped right after the model call (`stripReproducedFactcheck`: the sentinel block always, and, when the prompt carried a rider, any h2–h6 heading section whose text, emphasis and leading symbols removed, starts with "fact check"/"fact-check"/"factcheck" as a word — never an H1, never `FactCheck.org`; a section genuinely about a fact-check, such as "Fact check: the 2024 study", goes too). Containment, the pending-ingestion callout and the related-pages pick then read the stripped page, and `buildFactcheckAppendix`'s `.mdx` block is appended last. Persist-time containment never de-links inside the block; the apply-time pass in `apply.ts` reads the whole draft, block included.
- **The record.** The draft's source doc stores `factcheckSha256`, the sha256 of the check's `answer` it was built with.

Update mode (the backfill reviser) does no lookup, adds no rider and appends nothing.

**The gate** (`proposalFactcheckFlag`, on the `/api/wiki/proposals` payload as `factcheck`) looks only at live create-mode `source` rows from a doc whose check found at least one ❌ or ⚠️ (`listSummaryFactcheckMarks` counts in JS, so one malformed `claims` value costs its own row only). A ✅/❓-only check flags nothing. **A draft whose recorded `factcheckSha256` is absent or differs from the saved answer's** is flagged "Drafted without the current fact-check" — a timestamp cannot catch a check saved during the drafter's model call, and a re-check that saved the same answer does not re-lock. The lock is `redraftRefusal`'s own predicate, so a card Redraft would refuse is never locked. A locked card disables Approve and offers **Redraft**; Reject still works. A live create-mode row from such a doc whose draft carries neither the block nor a `Fact check` heading gets a note, and that note never blocks Approve. **`runApproval` enforces the lock too** (architecture review 2026-10, finding 31): it re-derives `proposalFactcheckFlag` from a fresh single-doc read before the draft→approved CAS and refuses (the route's 409 `{factcheck: true}`), so a stale tab cannot approve past it. **A failed marks read is visible, not silent:** the listing still answers 200 but adds `factcheckUnavailable: true` and `factcheckUnknown: true` on each card the lock applies to, which the gate renders as a locked Approve with a note; approve answers 503 on the same failure. A missing `summary_factchecks` table (migration 079 not run) still means no checks, never unknown. Both fields are absent on a healthy read.

**Redraft** (`POST /api/wiki/proposals/:id/redraft`, `application/json`, both read-only refusals and the gardener-disabled 400, under the per-bot `runExclusive`) re-reads the doc through `fetchSummaryDoc` and runs `draftSourcePage` with the old draft's title as the title override and the doc's own title (from its id) as the source title. A doc with no public URL drafts URL-less, as its capture did. Its two live checks skip ONLY the replaced row (`getLiveTopicKeys`/`getLiveSourceDocUrls` take an `excludeId`); the check for the URL already in the wiki, and the checks against every other live proposal, still apply. The persist is ONE transaction (`replaceDraftProposal`), because the partial unique index refuses a second live row: CAS the old row `draft → stale`, insert the new row, upsert the attempt row to point at it (`trigger_source = redraft`). The old row's `resolved_at` is the new row's `created_at` (one `now()`), which is how the listing marks it `replacedBy` (`redraftReplacements`) and the card says "Replaced by a redraft" instead of "Target changed". Its outcomes, exhaustive:

- **`drafted`.** The CAS and the insert each touch one row, and the transaction commits.
- **`superseded_meanwhile`.** The CAS touches 0 rows, because the old row was approved, rejected, applied or already replaced during the model call. The transaction rolls back and nothing changes.
- **`covered` at insert.** The insert conflicts with another live row for the key, and the transaction rolls back. Unreachable today and kept as a defence: `sourceTopicKey` is unchanged since #310, so the new key is the old row's, and while the old row is a draft the index refuses a same-key competitor before it can exist.
- **`covered` or `skipped` before the model call.** The URL is already in the wiki or another live proposal carries it, the doc has no body, or the title override collides. No transaction runs.
- **A model failure, a doc-fetch failure or a post-model skip.** No transaction runs. The old draft and the attempt row stay as they were.

Not caught: a same-URL proposal another vertical inserts during the model call (a different topic key). The capture drafter has the same window.

The gate's client keeps each card's Redraft state outside the DOM, so a re-render during the model call (a poll, a filter, an inspector action) keeps the buttons disabled, and the answer survives the list reload it triggers.

Pages already applied, and the weekly and consolidation drafters, are out of scope.

## Lint fixes (`kind: "lint"`, `src/gardener/lint-proposals.ts`)

The fourth thing that fills the review gate, and the only one with **no model
call anywhere on its path**. The wiki linter's check 8 (`src/wiki/lint-series.ts`
— rules and cuts there) produces findings carrying a typed `fix`; this module
turns one into proposal rows:

- **one row per touched PAGE** — its own `target_path`, its own `base_hash`
  (sha256 of the file's current bytes, so a page edited between the lint and the
  Accept goes `stale` rather than being overwritten), its own draft, its own CAS;
- **all of them sharing a `group_key`** (migration 077) — `lint:<check>:<12 hex
  of sha256 over the check id, the sub-rule and the sorted member paths>`, so a
  re-run over an unchanged wiki reproduces it byte for byte.

`mode: "update"`, `source_docs: []`, `rationale` = the finding's own sentence.
The `topic_key` is `<group_key>:<relPath>`: the live unique index is
(wiki, topic_key), so the page path has to be IN it or only one member of a group
could be live at a time. Rows are keyed `wiki_name = bot_name = <registry wiki
name>` — a lint row is drafted by no bot, and one name covers both the standalone
and the bot-wiki gate listings.

**The group key hashes the proposed VALUE, not only the member set**
(`groupKeyFor`): 8.2's coined key rides in the sub-rule as `coin:<key>`, 8.3(c)'s
as `join:<key>`. Three pages joining `prov` and the same three joining `prov-2`
are different proposals — and since the skip list is BY KEY, a key that hashed
only the members would let a dismissal of one silence the other forever.

**`lint_meta` (migration 078) carries the two facts no other column can say** —
`seededBy` (the weekly watcher, or the gate's `Propose fixes` button) and
`findingRelPath` (the page the LINT filed the finding against, which is not in
general the row's own `target_path`: an 8.2 cluster is filed against its HEAD
and edits every member). The apply's `log.md` entry names the first and
headlines with the second; the card's title reads the second. Both readers
degrade on a NULL — `wiki-linter`, and the group's first row — so a row written
before the migration renders as it always did. It is a COLUMN rather than two
strings smuggled into `source_docs`, which is a JSONB array of
`{collection, docId, title, url}` documents the coverage and backlog queries
read. Rules: `src/gardener/lint-markers.ts`.

**A page whose edits all no-op contributes no row** (already linked, key already
correct) and a page that REFUSES one — no frontmatter fence, unreadable file —
contributes a refusal and no row, while the rest of the group still proposes: a
blog with no fence must not cost the series its other five members.

**`lint` is never cataloged and never wired.** It IS the wire: `catalogPage`
hard-skips it beside `synthesis`, and the See-also half reads `related_pages`,
which is NULL on these rows. `commitMessageFor` says `[lint] fix: …` and
`logWriterFor` says `via <the seeder>`.

**The GATE's payload skips three read-time passes for this kind**
(`/api/wiki/proposals`, the `mechanical` flag): no `renderWikiHtml` preview, no
`scanUnresolvedBodyLinks`, no wiring preview, and no `legacyNoRelated` note. The
card renders the rationale and the diff and nothing else, and the page is
already in the wiki — a reviewer opens it in the reader. Measured on a mimir
clone: 183 lint rows shipped a **10.3 MB** payload, nearly all of it
`previewHtml`.

⚠️ **The apply path SKIPS `stripOwnedAliases`, `containDraftBodyLinks` and the
trailing-newline normalisation for this kind** (`applyInner`'s `mechanical`
flag). Those three exist to contain MODEL OUTPUT — an invented alias, a
`[[link]]` to a page that does not exist, a ragged tail. A lint draft is the
page's own bytes with one mechanical edit applied, so on this kind they would
only ever rewrite what a human wrote: containment would silently de-link every
pre-existing dangling wikilink on a page whose card promised one `See also` line
and nothing else. Pinned by a byte-exact test in `apply.test.ts`.

### Group apply — one write section, stop on the first refusal

`applyWikiProposalGroup(rows, deps)` takes `runWikiWriteExclusive` **once** and
runs the existing per-row `applyInner` inside it, for the reason the
write-queue section below states: `log.md` is wiki-global, so a group writing N
pages through N sections would interleave with the fact-check and integrate
writers between its own rows — the reviewer approved one edit over N files, and
half of it landing around somebody else's write is not that edit. The commit
tail still runs OUTSIDE the section, as **one** commit over every path the group
touched (twelve commits differing only in which frontmatter line moved is not a
history anyone reads).

A row the apply short-circuits at step 2a — the page already WAS the draft —
**stages nothing of its own**: not its `target_path`, and not the wiki-global
`log.md`, which only a row that WROTE causes an entry in. Staging them made the
one commit claim a page it never touched (a group of one written page plus one
noop said "2 pages"), since the subject counts the staged paths. Whatever the
WIRE stage modified on that row is a real change and stays staged.

It writes **ONE `log.md` entry** for the whole group, inside the same section,
naming every page it wrote and the seeder that proposed it — a twelve-member
series otherwise files twelve entries whose only difference is which
frontmatter line moved, burying the curated ones the log is for. The headline is
the FINDING's page (`lint_meta.findingRelPath`), not `rows[0]`, which is
whichever `target_path` sorts first. The commit subject counts PAGES — the
staged paths minus the wiki-global `log.md` — never the rows the apply reached,
which on a stopped group said "3 pages" over a commit staging one.

It **runs every row's pre-write checks before the first write**
(`preflightGroupRows`, inside the same section). They are the SAME
`checkBeforeWrite` the per-row `applyInner` runs — unindexed or explainer target,
path confinement (`isPathConfined` in `draft.ts`, also the persist gate's), the
alias and containment passes, the base-hash CAS and the create-mode stem collision — so a member the apply would refuse stops the group
with NO page written, and a member whose page already IS its (contained) draft
passes as a no-op. Every row is judged against the wiki as it was before the
group, which is enough because a group is lint update rows. A row that fails
after that (a write error) still stops the group; rows written before it stay
written, since there is no rollback. Two residuals: the group takes the shared
in-process write queue but not the cross-process lockfile, so an external write
between the preflight and row k still stops the group after rows 1..k-1; and
after a stop the other rows go back to `draft` (below), so if the stopped row is
the 8.2 series HEAD carrying `series_label`, a second Accept writes `series:` on
the other members without the label.

**The gate flags drift before the click.** The `/api/wiki/proposals` listing
sets `drifted` on a reviewable update row that Approve would refuse as `stale`.
`listingDrift` runs the apply's own containment (`containForWrite`) and disk
check (`judgeAgainstDisk`) on the listing's index, so the flag says what the
apply does on that index: a page equal to the CONTAINED draft is a no-op, not drift, and
a page equal only to the raw draft (a body link whose target was deleted since
drafting) is drift. A drifted single card keeps an ENABLED Approve and says that
it writes nothing and marks the row `stale`, which frees its topic key at once.
Reject frees the key too, but the drafters skip a recently rejected topic for
`GARDENER_DEFAULTS.rejectedSkipDays` (7 days), so Reject delays the re-draft by
that window. A
group card says what Accept does (`groupDriftNote`): the preflight stops on ONE
blocked row, the route marks only that row `stale` and returns the rest to
`draft`, so N drifted pages take N Accepts, and one more writes the clean pages.

The group route (`POST /api/wiki/proposals/group/:groupKey/approve?wiki=`)
answers 409 `outcome: "stopped"` with `applied[]`, `noop[]` and `stoppedAt`,
and CASes each reached row through its own terminal verb.

⚠️ **Every row left in `approved` goes back to `draft`** — the ones the apply
never reached, and a `forbidden` one, which it reached and refused. The first cut
left them `approved` and called that "re-runnable by a second click", and nothing
rendered the click: the gate drew Accept/Reject on `draft` and on nothing else,
so after a stop the card showed one chip reading `applied`, three pages, and no
buttons at all. The second cut reverted only the UNREACHED ones plus the stopped
row, which strands the read-only refusal's other rows: that path hands back a
`forbidden` outcome for EVERY row with `stoppedAt` on the first, so rows 2..N are
"reached" and were skipped. The decision is the exported pure `groupApplyActions`
(`wiki-gardener-routes.ts`), which is also the only way to drive that branch —
both read-only refusals the route makes fire before the apply is ever called.

Four more rules on that route, each a measured defect:

- **The gate refuses a decision in flight and SKIPS what is settled.** Another
  Accept or Dismiss of the group in flight (`groupVerbsInFlight` in this
  process, checked and set with no `await` between; the group's DB lease in
  any process) answers 409 `{outcome: "mixed",
  error: "another Accept or Dismiss of this group is in flight"}`, and a
  `rejected` row (a dismissal) 409 `{outcome: "mixed", error: "a rejected row
  blocks the group", statuses}`; `applied` and `stale` rows are skipped and
  reported as `skipped: {applied: n, stale: n}`, and the `draft` rows are
  claimed and applied. A group with no `draft` or `approved` row left answers 409
  `{outcome: "nothing-to-apply", statuses}` — a different fact and a different
  remedy — and **that check runs FIRST**, so an all-`rejected` group is reported
  as settled rather than as blocked: with no draft to block there is no other
  apply to wait for, and `mixed`'s remedy never arrives. Refusing on ANY
  non-draft row, which is what shipped first, made the
  stop path above a DEAD END: after a stop the group is `applied` + `stale` +
  `draft`, so the very next Accept answered `mixed` and the reverted rows could
  never be applied at all — the card kept its buttons and they did nothing. That
  is also what the e2e stop case now asserts: a second Accept writes the
  remaining pages and the card settles on `2 applied · 1 stale`.
- **A row `applyInner` short-circuits at step 2a** — the page already WAS the
  draft — is reported in `noop[]`, not `applied[]`. It is `applied` in the DB
  (it is done), but "3 pages written" and "3 pages that already said that" are
  different answers to a reviewer about to look at a diff.
- **Both group verbs REQUIRE a wiki name, and the state space has three cells.**
  `?wiki=<name>` (or the legacy `?bot=<name>`) naming a registered wiki is the
  scope; a name registered nowhere is **404**; **no name at all is 400**, never
  the registry's default entry. Every group DB verb is scoped by
  `COALESCE(wiki_name, bot_name)`. A group key is a sha256 prefix over a check
  id, a sub-rule and a list of wiki-RELATIVE paths — it carries no wiki
  identity, so two wikis holding `plans/a.mdx` and `plans/b.mdx` mint the same
  key for the same finding. The first cut read the wiki off the group's own
  first ROW, which is circular: the query that found the row was already
  unscoped. The second cut fell back to the registry DEFAULT for a bare request,
  to satisfy a client believed to send none — measured, it did not: the only
  bare-client shape is the `WIKI_DIR` override, where that fallback resolves no
  entry and the verb 400s anyway, so it was inert for its own motivation while a
  bare POST from any other caller acted on whichever wiki `defaultWikiEntry`
  picked. The guard failing open on exactly the ambiguity it cites.
- **The gate CLIENT sends the resolved wiki name, which is what makes that 400
  unreachable from the page.** `withBot()` appends `?bot=<window.__WIKI_BOT__>`
  to every gardener fetch, and the `/wiki/gardener` route fills that global with
  the entry it resolved. Under `WIKI_DIR` `resolveWikiRequest` answers no entry
  (it is keyed by NAME; the override names a ROOT), so the page used to inject
  `""` and the client sent nothing — the route matches that root against the
  registry now (`findWikiByRoot`, realpath-aware) and names the wiki whose root
  it is. A root no entry holds keeps the "env override" state and the empty
  name, which is honest: no entry means no proposals surface either, since
  `/api/wiki/lint-proposals` and the listing both need one.

A group whose rows belong to a BOT wiki takes the **bot's own `wikiAutoCommit`
policy** (`groupApplyPolicy`) — its `wikiDir`, its `push` opt-out, its
`catalogKinds` — exactly as the single-row bot-keyed path does. The standalone
shape was used for every group, so a bot that had turned pushing off had its
lint fixes pushed.

### Seeding, and why Dismiss is durable

Findings become rows in two places, both refusing when the instance is
wiki-readonly or the ROOT is registered read-only (the mini must never fill the
gate with rows only the write owner can apply):

- the **`wiki-linter` watcher**, after its lint pass — gated on a finding
  carrying a fix at all, so a wiki whose findings are all hygiene ones never asks
  the DB for a skip list it has no use for;
- **`POST /api/wiki/lint-proposals?wiki=<name>`**, behind the `Propose fixes`
  button in the lint panel of `/wiki/gardener`.

**ONE PAGE, ONE LIVE GROUP.** Two live rows on one `target_path` share a
`base_hash`, so applying either group leaves the other permanently `stale` — and
since the skip rule is by group key, that key is then never re-proposed and the
series is unnameable forever. Measured on a mimir clone: a page that is the
newer end of an 8.1 pair AND a member of an 8.2 cluster got rows in both.
`seedLintProposals` therefore runs four rules over one read of the wiki's lint
rows (`listLintGroupRowsByWiki` — rows, not keys, because three different
questions are asked of them):

1. **SELF-HEAL first — and it runs on a pass with NOTHING to propose.** Every
   live group whose key no CURRENT finding mints is retired
   (`retireVanishedLintGroup`, F35): it claims the group's lease, settles a row
   whose page already IS its draft `applied` (logged and committed, as Dismiss
   does) and marks every other live row, `draft` and stranded `approved` alike,
   `stale`. Its lease is not renewed, so every write is fenced on it (next
   section, cells S1–S6): a lease found gone answers `held` with its
   unsettled rows live, and a `log.md` entry it cannot write leaves the
   whole group live for the next pass. A group an Accept
   or Dismiss holds is left whole and keeps its key and pages (`held`); the
   next pass retires it. The weekly watcher therefore calls the seeder
   whenever the wiki is writable, before its own clean-wiki return, rather than
   short-circuiting on `fixable.length === 0`: a wiki whose fixable findings
   have all been fixed is EXACTLY the state where every live group is
   superseded, and the short circuit left those cards live forever while its
   comment claimed the opposite. That is what retires the
   superseded 8.2 group after an 8.1 accept grows the cluster by one member —
   the key moved, so the old card can only ever apply a stale edit. It runs
   BEFORE the claim pass, so the pages it frees are re-proposable in the SAME
   run rather than a week later.
2. **Blocked keys.** A `rejected` row (the durable dismissal) or a LIVE one
   blocks its key. `applied`/`stale`/`error` block NOTHING: the remaining pages
   get fresh rows with fresh hashes, and the partial unique index covers live
   rows only, so `topic_key` cannot collide.
3. **The page CLAIM.** A finding touching a page a live row already holds is
   skipped this pass and counted in `claimed`. Rows inserted during the pass
   claim their pages too.
4. **Order: CLUSTER findings before 8.1 pairs.** Both can want the same page and
   only one may have it. Skipping an 8.1 pair costs a pass — the finding is
   deterministic and returns unchanged. Skipping a cluster costs its HEAD, which
   is the page the key and the label are derived from, so it does not return
   unchanged: it returns as a different series.

**Dismiss is durable and has no TTL:**
`POST /api/wiki/proposals/group/:groupKey/reject?wiki=` CASes the group's drafts
to `rejected` and **leaves those rows in place**, so every later pass sees the
key and skips the finding. A model can draft a better page next week, but a lint
finding is deterministic and would come back identical forever. That route
carries BOTH read-only refusals, unlike its single-row sibling
(`proposals/:id/reject`, a DB status flip that mutates no wiki): a group
dismissal is a permanent, un-undoable decision about a wiki this instance may not
write.

A finding every page of which REFUSES the edit is counted once per pass
(`refused`), not once per page.

Single-row Approve/Reject keep working unchanged for rows with `group_key IS
NULL`, which is every other kind, and answer 409 `{group: true, groupKey}` for a
grouped row (F35): a group is accepted or dismissed whole, and a single-row verb
honoured neither the in-flight set nor the rest of the group.

### No row stays `approved` without a verb (F35, arch review 2026-11-16)

An Accept that threw after its claim, or a restart mid-apply, left rows
`approved`: Accept and Dismiss both 409'd, the card showed no buttons, and the
rows kept holding their pages against Done, Close and Stale Apply until someone
ran SQL. Now:

- **Each verb holds the group's lease, and with it held an `approved` row is
  stranded, so both verbs take it.** The lease is a DB row
  (`wiki_proposal_group_leases`, migration 093, `claimWikiProposalGroupLease`):
  one statement inserts it or takes one whose `expires_at` passed (TTL 120 s,
  renewed every 30 s while the verb runs, deleted by token in its `finally`). It
  holds across processes: `bun run dev:chat` runs the same routes on the same DB
  and wikis, and a per-process set let a Dismiss there reject rows an Accept here
  was writing, which then landed as `rejected`. A verb that cannot claim answers
  the in-flight 409. A dead process strands its rows for at most the TTL. Accept
  claims `draft` and stranded rows; Dismiss rejects both
  (`rejectWikiProposalGroup` takes `approved`), so a half-stranded group settles
  whole, never as `approved` + `rejected`. The card shows Accept and Dismiss
  while any row is `draft` or `approved`, and "Accept all N" counts both
  (`groupAcceptCount`).
- **Dismiss settles a written row only after logging it, inside the write
  section.** A live row whose page already IS its draft is settled `applied`,
  not `rejected`, and named in `alreadyWritten`. `settleWrittenGroupRows`
  (`apply.ts`) reads each page, compares, logs the pages still uncommitted
  and runs the settle CAS, all in ONE `runWikiWriteExclusive` section; the
  commit runs right after it, and only then are the other rows rejected. A
  queued writer cannot change a page between the read and the settle.
- **Every write a lease holder makes is fenced on its lease.** Each row CAS
  takes the lease (`GroupLeaseRef`) and checks it in the same statement
  (`leaseFence`: `token` matches and `expires_at > now()`): the claim, the
  terminal marks, the revert, the settle, the reject, the self-heal's
  `stale`. The other writes ask `held()` (a DB check) first: each page write,
  the log entry, each Stale check verdict write. An expired lease is never
  renewed (`renewWikiProposalGroupLease` requires `expires_at > now()`), so a
  lease found gone stays gone; a renewal that answers false stops the timer.
- **The log entry and the commit pass ONE gate** (`logGroupPages`, F35 class
  check): inside the write section, the lease is checked right before the
  append, and the append must succeed (`writeGroupLogEntry` answers false for
  an unreadable `log.md` and for an append that throws). Either failing throws
  (`GroupLeaseLostError`, `GroupLogWriteError`) with nothing logged and
  nothing committed; once the entry is written the commit always runs. An
  Accept marks a row `applied` only when its page was logged (`onLogged`) or
  needed no entry (a no-op over a committed page, `markableApplied`); an
  unlogged written row goes back to `draft`. The single-row apply keeps its
  best-effort log (`applyInner` step 4): its re-run is a no-op that logs
  nothing, so a row left live there would never be logged either.
- **An Accept that loses a terminal CAS says so.** A `markProposal` or
  revert that moves nothing (another verb moved the row, or the lease lapsed,
  while this one applied it) answers 409 `{outcome: "conflict", lost,
  applied, …}`, never `applied`. After the lease is claimed the Accept's
  re-read refuses (`mixed`, rejected row) a group a Dismiss elsewhere settled
  between its first read and the claim.
- **Every claimed row is protected from before the claim.** On any throw, the
  Accept's `finally` marks `applied` a row whose page landed and was logged
  (`onRowOutcome` + `onLogged`, so a throw after the write still knows), and
  puts every other claimed row back to `draft`, an unlogged written one
  included (R3; a later Dismiss settles it `applied`, never `rejected`). A
  Stale check group writes its `fixed` verdicts before the status marks.
- **The apply is safe to re-run.** A page an earlier pass wrote is a no-op
  (2a); when it carries uncommitted changes, this pass stages it and names it
  in its entry (`recovered`). That is the path every lost-lease or failed-log
  cell below relies on. A Stale check verdict carry's before-copy is the
  committed copy matching the row's `base_hash` (`committedPageWithHash`).

#### The group verbs × lease × log table

Rules: **R1** a holder logs and commits a written page only while its lease
holds, checked right before the entry; found gone, it logs and commits
nothing, and the next verb logs and commits the page once through
`recovered`/`alreadyWritten`. **R2** 200 only when every row it answered for
reached `applied`/`rejected`/`stale`/`error` in this call; a lease lost after
the claim answers 409 `conflict`. **R3** no row `applied` over an unlogged
page, no unlogged page committed: a log failure answers 500 `logFailed` with
the rows live. **R4** a lease gone at a verdict write is a 409 like any other.
Every cell ends with each written page logged once and committed once, now or
after the next verb. Pinned in `wiki-gardener-routes.test.ts` («F35 class
check», A* and D* by id) and `src/db/wiki-proposals.test.ts` (S*).

| Cell | Verb · lease found gone · log | Rows after | Log/commit now | Answer |
|---|---|---|---|---|
| A1 | Accept · never · writable or missing (created) | `applied` | 1/1 | 200 `applied` |
| A2/A3 | Accept · never · unreadable / append throws | `draft` | 0/0, next Accept 1/1 (`recovered`) | 500 `logFailed`, `unlogged` |
| A4 | Accept · before the claim | unchanged | 0/0 | 409 `conflict` (claimed no row) |
| A5 | Accept · before the claim, rows already `approved` | unchanged | 0/0 | 409 `conflict`, `applied: []` |
| A6 | Accept · after the claim, before the first write | `approved` (or the competitor's) | 0/0 | 409 `conflict`, `applied: []` |
| A7 | Accept · between page writes, no competitor | `approved` | 0/0, next Accept 1/1 | 409 `conflict`, `unlogged` |
| A8 | Accept · between page writes, a Dismiss takes the group | Dismiss: `applied` + `rejected` | Dismiss 1/1, Accept 0/0 | 409; Dismiss 200 `alreadyWritten` |
| A9 | Accept · after the last write, at the log check | `approved` | 0/0, next Accept 1/1 | 409 `conflict`, `unlogged` |
| A10/A12 | Accept · after the log check (append, commit or marks) | `approved` | 1/1; next verb settles, logs nothing | 409 `conflict`, `lost` |
| A11 | Accept (Stale check) · at the `fixed` verdict write | `approved` | 1/1, no verdict | 409 `conflict` |
| D1–D3 | Dismiss · never · no written row / written committed / written uncommitted | `applied` + `rejected` | 0/0 / 0/0 / 1/1 | 200 `rejected` |
| D4 | Dismiss · never · unreadable / append throws | unchanged | 0/0, next verb 1/1 | 500 `logFailed` |
| D6 | Dismiss · after the claim, before the entry | unchanged | 0/0, next verb 1/1 | 409 `conflict` |
| D7 | Dismiss · after the entry, before the settle CAS | unchanged | 1/1; next verb settles, logs nothing | 409 `conflict` |
| D8 | Dismiss · between the settle and the reject | `applied` + live | 1/1 | 409 `conflict`, `alreadyWritten` |
| D9 | Dismiss (Stale check) · at the verdict write | `applied`/`rejected` | as D1–D3, no verdict | 409 `conflict`, `verdictsWritten: false` |
| D10 | Dismiss · git waits for a person · a page carries its draft, a row is `approved`, or git holds a `draft` row's text | unchanged | 0/0, next verb 1/1 if uncommitted | 409 `conflict`, `git: true` |
| D11 | Dismiss · git waits for a person · none of these | `rejected` | 0/0 | 200 `rejected` |
| S1 | self-heal · never | `applied` (written) + `stale` | 1/1 for uncommitted pages | `held: false` |
| S2 | self-heal · never · unreadable / append throws | unchanged | 0/0 | throws `GroupLogWriteError`; next pass retries |
| S3 | self-heal · claim refused | unchanged | 0/0 | `held: true` |
| S4 | self-heal · before the entry | unchanged | 0/0 | `held: true` |
| S5 | self-heal · after the entry, before the settle CAS | unchanged | 1/1; next pass settles, logs nothing | `held: true` |
| S6 | self-heal · before the `stale` CAS | settled rows `applied`, rest live | as S1 | `held: true` (rows moved < live rows) |
| S7 | self-heal · git waits for a person · as D10 | unchanged | 0/0 | throws `GroupGitWaitsError`; next pass retries |

A competitor that takes the group after expiry is its own row from its own
start: it sees the pages on disk and logs them through its `recovered` path.
"After the log entry, before the commit" is not a separate cell: the commit
does not gate the rows (a logged page that stayed uncommitted would be logged
again by the next verb), so a loss there surfaces at the marks (A10) or the
settle (D7/S5). It is REPORTED: every answer Accept, Dismiss and the
single-row approve send after a commit was attempted carries Done's shape
(`commitFailureFields`, `src/wiki/commit.ts`: `commitReason`, and
`uncommitted: true` for `error`/`not-default-branch`/`git-operation`), the card says
what to do (`uncommittedNote`), and a batch stops on it. The rows stay `applied`.
The self-heal has no answer and logs it at `error`. Known limitation, kept on
purpose: a clean no-op re-approve on a non-default branch still warns. A
dirtiness check for it (#897, fix round 1) read a git-ignored page as committed
(`git status` never lists one) and was removed. Residuals: the check is not atomic with the append, so a lease that
expires in that gap (its renewals failing for 90 s) lets one entry land, and
the competitor may log the page again; a commit that fails after the entry
leaves a logged, uncommitted page the next verb logs a second time; a dead
pass's page the sync loop or the sweeper committed first gets no group log
entry; a wiki outside git recovers nothing.

## Stale check fixes (`kind: "stale-check"`, `src/gardener/stale-proposals.ts`)

The fifth thing that fills the gate, plan `muninn-wiki-drift-check` PR 3 (D9, D19, D20, D28). The reader's **Send to Gardener** on the STALE tab turns one drafted edit into a card: one card per CHANGED page (the page whose tab sent it, `stale_meta.changed`), one row per page the edits write, one Accept (`applyWikiProposalGroup`). No model call anywhere on this path.

- **Keys.** Topic `stale-check:<changed>:<page>:<12 hex of the row's edit list>`, group `stale-check:<changed>:<n>`. `n` is one past the highest number ever used for that changed page, in any status, so a key never names two groups.
- **`stale_meta` (migration 086)** carries `changed`, the row's `edits` (each `{kind, page, link, old, text, variant, reason}`) and `supersedes`. A column, not `lint_meta`, whose shape the lint readers own.
- **Send never edits an open group (D20).** `supersedeStaleCheckGroup` runs ONE transaction, serialized per wiki on the page-claims lock (`lockWikiPageClaims`, `pg_advisory_xact_lock` on `wiki-page-claims:<wiki>`): the live rows for `changed` must be exactly the ones the redraft read and all `draft` (`conflict` otherwise), no target page may be held by a live page holder outside them (`held`; a holder is a live grouped row of any kind or a live ungrouped `update` row, `listLivePageHolders`), then group n goes `stale` (D28, the status a retired lint group takes, under that filter) and group n+1 is inserted. Each row is redrafted with no model call: its edits re-applied to the page's CURRENT bytes (`applyStaleEdits`, which recomputes the windows on the live file, `src/wiki/CLAUDE.md` «Stale check — the fix paths»), `base_hash` the sha256 of those bytes. An old edit that no longer places is dropped and reported (`dropped`); the new edit not placing refuses the Send. Two edits to one page merge into one row; a fix already on the live card refuses («already in review»); a group with an `approved` row (mid-apply) refuses.
- **Mechanical, like `lint` (`isMechanicalKind`).** The gate listing skips the preview, the unresolved-link scan and the wiring preview; the apply skips `stripOwnedAliases`, `containDraftBodyLinks` and the trailing-newline normalisation, so a pre-existing dangling wikilink on the page survives an Accept byte-exact (pinned in `apply.test.ts` and `e2e/wiki-stale-fix.spec.ts`); `catalogPage` hard-skips the kind; rows carry `related_pages: []`, so the wire stage adds no See-also.
- **Accept** runs `applyWikiProposalGroup`: one write section, every row's pre-write checks first. `checkBeforeWrite` adds one for this kind: after the CAS, the row's edits are placed again on the live bytes and must give the stored draft, else `stale` («the drafted edits no longer place»). ONE `log.md` entry, headed `update | Stale check: <changed>` (`draftTitle` names the changed page, never the linking page's title or the topic key), `- via stale-check, N pages: …`; ONE commit, `[stale-check] fix: N pages (<group key>)` (`groupCommitMessageFor`'s kind argument); a single row's subject is `[stale-check] fix: <page>`. After it, the route writes a `fixed` verdict on each written linking page's new passage (D29, `writeFixedVerdicts`, best effort) and answers `fixed: n`.
- **A stopped Accept** (`outcome: "stopped"`) still writes `fixed` for the rows it wrote before the stop, and answers `notLanded`: each row that wrote nothing, with the status it now has and its edits. A row whose write failed (`writeFailed`: its pre-write checks passed and the write threw) goes back to `draft`, not `error`: `error` renders no diff and no verb, and a later Send carries only live rows, so its edits would be lost. A pre-write refusal (a linking page deleted or moved since Send) keeps `error`, so the next Accept skips it and applies the other rows. A lint row keeps `error`. A failed commit does not hold back the `fixed` verdicts or their carry: the keys hash the page content, so they are the same before and after the commit, as on the single-row Apply.
- **Dismiss** (`proposals/group/:groupKey/reject`) turns the card's edits into «kept as written» verdicts (`keptAsWritten`): a reader `true` row on each key, derived from the pages as they are now, whose stored verdict still carries the edit (`edit.old` equal), so the STALE tab reads Still true and Check skips it. A key that moved since the Send (the changed page or the linking passage changed, the target plan's status moved), a verdict re-judged with another edit, or a model row the 90-day cleanup removed gets no row: a reader row never ages out and a model upsert never overwrites it, so one there would claim a pair nobody judged. A fix carries the stored verdict to the new key (`carryPassageVerdicts`), so a fix alone skips nothing. Answers `kept: n, keptSkipped: m`.
- **The gate (D28).** A kind filter beside the status chips (All kinds · Stale check · Lint · Drafted pages; `kindMatches`); the card tag reads STALE CHECK (`badge-stale-check`, CSS upper-case) — «Stale check», because `stale` is already a status chip; a superseded group's card says «replaced by group n+1» (`replacedByGroup` on the listing, from group n+1's `supersedes`).

**The lint seeder's read is split (D19).** `listLintGroupRowsByWiki` returns every grouped row with its `kind`. The self-heal and the blocked keys read `lint` rows only, so a lint run never retires or blocks a Stale check card; the page claim reads every live grouped row of any kind, so a lint run skips — as `claimed` — a finding on a page a Stale check card holds. Send and Apply read a wider claim (`listLivePageHolders`): every live grouped row, plus every live ungrouped `update` row (a wiki-gardener concept/entity update, a consolidation update), since a write to the page would stale it; an ungrouped `create` row holds nothing. The lint seeder's own claim is unchanged.

**Send and the lint seed serialize per wiki.** The seeder reads its claims once, then builds rows from the pages; a Send could commit a page in between. `insertLintGroupRows` therefore inserts one finding's rows in ONE transaction under the page-claims lock Send takes, re-checks lint's claim rule there, and inserts nothing when a live grouped row now holds a page (counted `claimed`). The lock is transaction-scoped: no lock is held across file reads, model or network calls. Pinned in `src/db/wiki-proposals.test.ts` («a Send racing a lint seed»): a barrier test, and two tests that read `pg_locks` to prove each writer waits on the other.

## Stem collisions — the apply path refuses, at approve time

`store.ts`'s precedence rule (`.md` > `.mdx` > `.html`) DROPS the loser when two
same-stem pages have DIFFERENT extensions, so one of them simply disappears from the
reader: unreachable, contributing no backlinks, with `[[Stem]]` silently resolving to
the winner. Measured 2026-08-29 on the jarvis wiki: a source page was
drafted first as `sources/<Stem>.mdx`, an approved ENTITY proposal then landed
`entities/<Stem>.md`, and the source page vanished.

**No drafter-side check could have prevented that** — the drafter ran first, and
`applyWikiProposal` had no stem check at all: its only create-mode guard is
path-EXACT (`current !== null` ⇒ `stale: "target path already exists"`). So the guard
lives in TWO places, and both are load-bearing.

**In `runApproval`, pre-CAS** — where a human can act on the refusal. Four
clauses:

- **`status === "draft"` ONLY.** The gate renders Approve/Reject on that status and
  nothing else, so a 409 on any other status is a refusal with no verb behind it: an
  `approved` crash-recovery row (whose whole purpose is to be re-runnable) 409s
  forever, and a terminal `error`/`rejected`/`stale` row is told about a collision
  instead of the truth, which is that it is not reviewable.
- **Above the draft→approved CAS**, the same position and the same reason as the
  read-only refusal beside it: a refusal after the flip strands the row in
  `approved` with no verb. The row stays a draft and a re-click just refuses again.
  There is no new terminal STATE — there is no model at apply time to rename with,
  so the answer is a refusal a human acts on. (The in-queue half below does carry
  its own `ApplyOutcome` variant, `collision`; that constraint was about the row's
  STATUS, and the route answers that variant by putting the row back to `draft`.)
- **CREATE mode only.** An update rewrites a page that already exists; a twin
  standing elsewhere is a pre-existing collision the write did not create, and
  refusing would make that page permanently un-updatable.
- **`refresh: true` on the index READ — this guard's own, not the apply's.** The
  store's index is a 5-minute TTL cache,
  and measured, the exact historical incident REPRODUCES with the guard installed
  if the twin lands through a non-refreshing path (a pull, the sync loop, a hand
  edit) while the cache is warm. An approve is human-paced; every comparable write
  seam already refreshes (`page-write.ts`, `sync/run.ts`). A null index degrades to
  a skipped check with a warn — and so does a THROWING `buildWikiIndex`, which
  otherwise escaped as a Hono 500 on a row that
  stayed a draft with no explanation. An unresolvable wiki root logs the skip too.

Refusal shape: `409 {error, collision: true}` — the `{error, readonly}` convention,
since the gate renders `data.error` verbatim. `collision` is the marker,
`git: true` beside it ends a batch; the blocking page's path and title also rode as fields and nothing read
them, the same reason this file dropped `outcome: "forbidden"`.

**Inside `applyWikiProposal`'s write queue, before the create-mode write** — because
the pre-CAS guard sits OUTSIDE that queue and each gate card only disables its OWN
buttons, so two colliding proposals approved together both pass it and the second
write lands the twin. It reuses the same predicate over the in-queue index and
returns the `collision` `ApplyOutcome` carrying that guard's own refusal sentence
(`stemCollisionMessage`, one spelling for both paths). This is also what covers the
one case the pre-CAS guard deliberately skips: an `approved` crash-recovery re-run
whose twin appeared inside the crash window.

Two rules on that half, both corrected after review:

- **A collision must NOT burn the row.** The first cut returned `{outcome: "error"}`,
  which the route's fall-through handed to `markWikiProposalError` and answered 500:
  the row landed TERMINAL, the gate rendered no verb, and the reviewer lost the
  remedy — on a refusal where nothing was written and the wiki is what needs fixing.
  So `collision` is its own outcome, and the route answers it by CAS-ing the row
  **`approved → draft`** (`revertWikiProposalToDraft`, the one CAS here that does not
  stamp `resolved_at`) and returning the pre-CAS guard's exact 409 body. A re-click
  then just refuses again, harmlessly. This is the same policy the route already
  stated for the read-only refusal beside it — "flipping it to error would burn a
  perfectly good draft on a policy answer" — and it is why the pre-CAS guard's "no
  new `ApplyOutcome`" constraint stopped binding: its rationale was rows stranded in
  `approved` with no verb, which reverting removes.
- **The in-queue index is NOT built with `refresh: true`.** Freshness for the race
  this covers comes from the PREVIOUS apply: every write path awaits
  `deps.refreshIndex()` before releasing the queue, so the second of two concurrent
  approves reads a cache the first refreshed after writing. Refreshing again would
  rebuild the whole index (245 ms on jarvis) inside the shared per-wiki write queue
  on every approve — the one thing that queue's docblock says not to grow. Residual,
  accepted and stated in the code: a twin landing OFF-PATH (a pull, a hand edit)
  inside the TTL window is missed by this check on an `approved` re-run, the one path
  the refreshing pre-CAS guard does not cover.

**`findStemTwin` (`source-drafter.ts`) is the ONE stem-twin resolver** — the drafter's
`findCollidingPage`, its title-override pre-flight, `runApproval` and the apply
re-check all call it. A twin BLOCKS on exactly two conditions:

1. **It would SHADOW, or be shadowed by, the new page** — same stem, DIFFERENT
   `extRank`. `.html` is IN, both directions: an apply landing `blogs/<Stem>.md` over
   an existing `blogs/<Stem>.html` makes the explainer vanish just as quietly, and
   measured 2026-08-30 that `.md`-over-`.html` shape is the only shadow live on the
   six real roots.
2. **It sits in the SAME FOLDER under the same stem** — today implied by (1), stated
   because it is the rule a reader expects.

**The twin it NAMES is the lowest-`extRank` one.** Any twin refuses, so the
outcome does not move — but `index.pages` is relPath-sorted and, since the rail's
attachment groups (`src/wiki/CLAUDE.md`), a same-folder same-stem `.html` is IN it
rather than dropped, so a first-match started naming `x.html` where the reviewer
needs `x.md`: the html is that page's own diagram, and renaming it fixes nothing.

**A SAME-EXTENSION twin in a DIFFERENT folder is ALLOWED**, deliberately narrowing
the first cut (which refused every same-stem markdown pair on a "one title
namespace" argument). `store.ts` supports that shape on purpose — it keeps both
pages behind a `displayTitle` prefix — and mimir carries 4 such groups over 9 pages,
so refusing them made a consolidation proposal for another
`projects/<x>/architecture.md` permanently unapprovable, and on the drafter side it
burned the one collision retry and refused human-chosen titles. Reserved basenames
(`index`/`log`/`CLAUDE`) are exempt, and every stem comparison folds through NFC
(`stemKey`) so an NFD filename on macOS is not invisible to an NFC query.

The linter's `stem-collision` check (`src/watchers/reference/notes.md`, which OWNS the census
numbers for both shapes) is the continuous regression guard — with one deliberate
scope split, stated on both ends: the guard counts `.html`, the lint does not,
because the guard refuses a write that would create a shadow while the lint reports
pre-existing pairs a human kept.

## Write-queue serialization (load-bearing)

**`applyWikiProposal` serializes on the SHARED per-wiki write queue** (`src/wiki/queue.ts`, realpath-keyed on the wiki ROOT) — the same chain `writeWikiPage` holds, because `log.md` is wiki-GLOBAL and the gardener + fact-check append/integrate families are three read-modify-writers of one file (they raced until 2026-07-30). Two rules for anything joining that chain:

1. The section must span read→CAS→write→log.md — a queue entered after the CAS can't close the race.
2. The **commit tail must run outside it** — `commitWikiChange` dispatches its push without awaiting it, and the push is bounded only by `GIT_NETWORK_TIMEOUT_MS` (60s, added with the repo-sync loop), so one unreachable origin would park every other writer on that wiki for up to a minute.

A single-row apply and undo also hold the wiki's lock file (`runWikiWriteLocked`), against a second muninn process; a group apply holds the queue only.

Cataloging policy (`catalogKinds`) and commit/push behavior: see `src/wiki/CLAUDE.md` (`wikiAutoCommit`); code in `src/wiki/commit.ts` + `catalogPage`/`buildIndexEntry` in `wire.ts`.

### The queue does not bind external editors — and the 2026-08-16 "clobber" never happened

The jarvis wiki's own `log.md` carries a note claiming the gardener "committed twice
during this lint and clobbered an earlier version of this entry", with
`insertLogEntry`'s read-modify-write named as the mechanism. **That note is wrong,
and it is wrong twice over.** Reconstructed from the wiki's git history (which can
refute a clobber of COMMITTED content only — an overwrite of an uncommitted edit
before 21:31:27 would leave no trace; the stronger closure is that `applyWikiProposal`
had already joined the shared write queue on 2026-07-30, before the incident, so no
in-process race existed to lose an earlier version either):

- 21:31:27 — the gardener's last apply; the manual lint entry is not yet on disk.
- 21:32:54 — the source-drafter's own commit contains **both** its new entry and the
  manual lint entry. Its read-modify-write picked the manual entry up and
  *preserved* it, splicing its own block above it (newest-first).
- 21:35:08 — the lint session, seeing its entry no longer at the top of the file,
  concludes it was clobbered and writes a longer replacement.

Both versions are in `log.md` today, ~19 lines apart. The entry was **displaced one
position downward, not deleted** — the failure was a misreading of a newest-first
splice, and the residue is a duplicated entry plus a false root-cause note that a
later session then "confirmed" against this file, cementing the wrong mechanism.

The stronger check, measured with `--numstat` (2026-08-30): across the wiki's
entire history, **8** commits delete lines from `log.md`. Five delete a `## `
HEADING and all five are human lint/rename commits; the other three delete
bullets only — two human edits and ONE `[sync]` loop commit (`731beb1`), which
carried the human's own 21:59 rewrite of the concurrency note from the other
machine. So the honest invariant is: **no unattended writer has ever deleted a
log HEADING, and none has removed a line it did not itself author** — not "no
writer commit ever deleted a line". Re-derive with

```
git log --all --format='%H|%ad|%s' --date=short -- data/wiki/log.md | while IFS='|' read -r h d s; do
  n=$(git show --numstat --format='' "$h" -- data/wiki/log.md | awk '{print $2}'); [ "${n:-0}" != 0 ] && echo "$d $n $s"; done; true
```

(NB an earlier spelling grepped `^-[^-]`, which is blind to deleted markdown
BULLETS — `- **x**` renders as `-- **x**` in a diff — and undercounted 8 as 5.
Any grep over this file also needs `-a`: macOS grep judges `log.md` binary in
the default locale and silently returns empty without it. The trailing `true`
keeps the pipeline exit 0 under `set -e`.)

**So no lock was built, and none should be.** The in-process race is already closed by
the shared write queue above, and the read sits immediately before the write inside
that span (`apply.ts` step 4). The rebase-side loss is closed too: the wiki declares
`log.md merge=union` and the sync loop warns when a wiki does not
(`logMergeUnionWarning`, `src/sync/run.ts`) — a union merge duplicates at worst, never
drops. The one shape left is an editor or agent saving a whole-file buffer it read
before the gardener's write. **No muninn-side lock can bind that**, advisory or
otherwise: the writer is another process that never asked us. A lock would buy nothing
and could park the weekly run.

**No detector either, deliberately.** The cheap restart-proof design — compare the
on-disk `log.md` against `git show HEAD:log.md` and warn on a heading that vanished —
was measured against the history above and dropped: it would not have fired in the
21:31→21:35 incident window (both writer commits are pure insertions) — it WOULD
have fired at 22:33 that day, on the human's own disambiguating rename, which is
the noise argument demonstrating itself — it has zero true positives in the corpus, and the only
window in which it *can* fire is while a human is deliberately editing log headings,
so its precision is ~0 by construction. It would also put a `git` subprocess inside the
per-wiki write critical section, which rule 2 above exists to keep subprocess-free. If
this is revisited, that noise argument is the thing to refute first.

**Operational rule, for humans and agents editing `log.md` or `index.md` by hand:**
commit the edit immediately, and expect an unattended writer to splice its own entry
*above* yours between your read and your save — your entry moving down the file is
normal and is not a loss.
