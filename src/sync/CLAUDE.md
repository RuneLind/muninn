# Repo sync loop (`src/sync/`)

Muninn runs on two machines (laptop + Mac mini) against the same shared repos —
the mimir wiki, huginn-jarvis (a wiki NESTED inside a bigger repo), the skills
repo, muninn itself — and they converge ONLY through GitHub. Nothing synced them
automatically before this; the laptop once sat a commit behind for a week.

Four files, one job:

| File | Role |
|---|---|
| `config.ts` | `SYNC_REPOS` parsing (pure — no git spawn, no env reads). Modes, path resolution, the same-repo dedup, the plain-over-a-wiki warning. |
| `decide.ts` | The PURE decision layer: what to stage, what to hold, what the card says. No git, no fs, no clock read (`now` is a parameter). |
| `coverage.ts` | Which registered wikis no entry covers (git reads only): the `unsynced` list on the card and the POST answer. |
| `run.ts` | The per-repo state machine: fetch → pre-flight → (locked) status → commit → rebase → (unlocked) push → refresh the reader cache. Plus the in-memory ledger the card reads. |

Surface: `POST /api/sync/run` (the ONE code path both triggers use — a 15-minute
launchd `curl` and the `/models` **Repo sync** card) and `GET /api/sync/status`
(the card's fetch-free poll). Route contract: the `sync-routes.ts` row in
`src/dashboard/reference/notes.md`. Config reference: the `SYNC_REPOS` section
at the end of this file.

## The locking contract (stated ONCE, here)

Every other spelling of this points at this section rather than repeating it.

Two INDEPENDENT queues already exist and this loop joins both:

1. the **COMMIT queue** — `runExclusiveQueued`, keyed on the git toplevel
   (`src/wiki/commit.ts`), which every wiki write's commit tail runs on;
2. the **WIKI-WRITE queue** — `runWikiWriteExclusive`, realpath-keyed on the wiki
   root (`src/wiki/queue.ts`), spanning read→CAS→write→log.md.

Rules, in order of importance:

- **Network I/O never holds a lock.** The fetch runs before either lock is taken
  and the push after both are released — the measured 3s-push-stall rationale
  recorded in `src/gardener/apply.ts` (the "measured: a 3s push stall blocked a
  concurrent append for 3s" sentence). A remote that hangs must never park a page
  write.
- **There are THREE locks per wiki root, not two.** Inside each root's in-process
  write queue the local section also takes the CROSS-PROCESS lockfile,
  `<root>/.wiki-write.lock` (`src/wiki/lockfile.ts`, `withWikiFileLock`) — the
  same file claude-usage's `wiki-stamp` CLI takes. **ALSO, not INSTEAD:** the two
  answer different questions, and the queue is the one of the pair that always
  holds, since `takeWikiWriteLock` degrades to "proceed unlocked" on every errno
  but EEXIST. A round of this PR shipped the lockfile in the queue's place, and
  the local section then ran with no in-process exclusion on that degrade path
  while a concurrent `writeWikiPage` waited 2 s on the file lock and answered
  `locked` — muninn 409ing against its own sync, where queueing had made it wait
  and then succeed (pinned by `wiki-file-lock.test.ts`, both directions).
  `runWikiWriteExclusive` says nothing about another process, and `git rebase`
  is the one operation here that rewrites a working tree wholesale: a stamper
  that read a page before the rebase and renamed its replacement over it
  afterwards REVERTS whatever the rebase
  pulled in, and the next tick commits and pushes that revert as if a human had
  made it. Held over the local section only, so it holds no network I/O. A held
  lock is a hard `deferred` carrying **`sectionSkipped`**, which withholds the
  sweeper evidence stamp — an ordinary hard `deferred` means "status, add/commit
  and the rebase gate all ran and the loop chose to wait", and this one means
  nothing ran at all. The loop's own lockfile is filtered out of
  `listDirtyEntries` by basename (it is dirty by construction on every tick,
  since the lock is held across the loop's own `git status`), so it is neither
  staged nor reported as `denied`.
- **The locks are taken in a PINNED ORDER: commit first, wiki-write second, the
  lockfile inside that.** So a hung push (which holds only the commit queue) can
  park the sync, never a page write. Multiple wiki roots — a `plain` repo
  CONTAINING registered wikis, see below — nest in SORTED order, because an
  arbitrary order between two repos sharing two wikis is a deadlock.
- **Deadlock invariant:** commit-first/write-second is safe ONLY because every
  current writer keeps its commit tail OUTSIDE its write section (stated in
  `src/wiki/queue.ts` and `src/gardener/CLAUDE.md`). A future writer that commits
  from INSIDE its write section takes the two in the opposite order and deadlocks
  against this loop. If you add one, this ordering must change with it.
- The local section takes the commit lock DIRECTLY (`runExclusiveQueued`) rather
  than routing through `commitWikiChange`, which would release the lock around its
  own commit — leaving the rebase unprotected against a gardener commit tail — and
  dispatch an immediate push that would be non-fast-forward before the rebase ran.
- **Hold duration, honestly:** the local section is status + add/commit + rebase,
  all local — tens of ms on a clean repo, seconds on a big rebase. The push, the
  fetch and the huginn reindex kick are all outside it.

## Only this loop converges a wiki checkout

Every other writer commits without integrating: `commitWikiChange`'s plain
`git push` is refused non-fast-forward once origin has moved, and the plan stamp
(`squash-pr-message/scripts/stamp-plan.ts`) and the plan updates push from a temp
worktree that never touches the checkout. A checkout with local commits and a
moved origin stays diverged until a tick rebases it, and the reader serves its
stale files meanwhile (2026-12-01: mimir ahead 2, behind 21, after the
2026-08-28 `.env` restore dropped `SYNC_REPOS` on the laptop). So
`coverage.ts` lists every registered wiki with an upstream (else an
`origin/main`, the loop's own fallback) whose toplevel no entry covers, in any
mode, each git call bounded at 5 s, and the routes put it on the card, in the POST answer
the launchd log keeps, and in one warn per wiki per process. Pinned against the
rebuilt divergence, conflict included, in `coverage.test.ts`.

## Why deferral is not failure

On most ticks during a live editing session a wiki carries fresh modifications:
the quiet-period filter deliberately leaves them uncommitted, and git then refuses
to rebase. That is the design working — the tick ends as `deferred` and the next
one picks it up. (Ruled against `git rebase --autostash`: a stash-pop conflict on
the file being edited is worse than waiting 15 minutes.) Deferral only becomes
visible when it PERSISTS — `syncTone` flips the card to warn after
`SYNC_DEFERRAL_WARN_AFTER` (4) consecutive deferrals or ~2h without a clean sync.

Two KINDS of deferral, and the difference is load-bearing:

- **Hard** (`state` set inside the local section): the tick stops, nothing is
  pushed. Only when the repo is BEHIND its upstream and rebase-blocking dirt
  remains — i.e. there is remote work we cannot integrate.
- **Soft** (`holdReason`): the commit, rebase and push all still run; the tick just
  reports `deferred` at the end. Quiet-held files live here. Reporting them `ok`
  with streak 0 meant a held page could sit uncommitted forever behind a green
  card that never escalated.

**A refused rebase does NOT block the push when we are not behind.** A rebase
exists to integrate remote work; with none to integrate, refusing to push behind it
is what wedged a nested wiki forever — huginn-jarvis normally carries tracked dirt
OUTSIDE the wiki subtree (another process owns the rest of that repo), so every
tick deferred while `ahead` grew and the wiki's own commits never left the machine.
The deferral reason is derived from the actual blocking sets
(`describeDeferralReason`) and distinguishes a quiet hold from outside-subtree dirt.

Two things the deferral REPORT must not conflate, both fixed after they shipped:

- **Only a path held on its own mtime is an "edit".** A deletion has no mtime
  and the old half of a rename was never touched — they are held BECAUSE
  something else is fresh, so they carry their own clause
  (`companionHeld`, keyed off the exported `DEFER_REASON_*` strings via
  `isFreshMtimeHold`/`isCompanionHold`). Folded into the mtime count, the card
  claimed edits to a file that had just been deleted.
- **Out-of-scope dirt is not "deferred".** It rides `deferredFiles` for
  visibility, but the loop will never commit it however long you wait, so it is
  labelled as another process's work rather than as an uncommitted change
  pending on a tick that cannot help.

## Rules that are not obvious from the code

- **The denylist applies to UNTRACKED entries only.** A tracked file is already the
  repo's decision to version it (a committed `.obsidian/workspace.json` is routine
  in an Obsidian vault), and dropping a tracked path from staging cannot make it
  clean — it stays dirty, and tracked dirt is what makes `git rebase` refuse, so
  the entry would wedge the repo on EVERY tick forever.
- **A future mtime is not fresh.** `now - mtime < quietMs` is permanently true for
  a stamp ahead of the clock, so the file would defer itself and hold every
  deletion with it forever. More than `FUTURE_MTIME_SKEW_MS` (48h) ahead ⇒ treated
  as aged — the wiki store's future-date guard rationale.
- **`C` is not `R`.** git pairs copy records too, but a copy's source still exists;
  only `R` entries stage their `origPath` as a deletion.
- **Every `git status` runs `--no-optional-locks`** (`STATUS_READONLY_ARGS` in
  `commit.ts`). A plain status opportunistically rewrites `.git/index` (measured:
  the index mtime moves), i.e. takes `index.lock` — from unlocked read paths, while
  the locked `git add` runs against the same index.
- **Only network verbs are timed, and they run in their own process group.**
  `runGit`'s `timeoutMs` implies `detached: true` so the timeout kills the GROUP:
  measured on a fixture push through a hung `GIT_SSH_COMMAND`, `proc.kill(9)` alone
  left the ssh child alive holding the connection and the inherited pipes.
  One exception, `coverage.ts`: it times its local reads (`rev-parse`,
  `rev-list`, `symbolic-ref`, `config --get`) because it reads wikis no entry
  vouches for, where a root on a stalled volume must not park the tick. Those
  verbs take no `index.lock`, so a kill leaves nothing to wedge; never time a
  local write verb.
- **`index.lock` contention is transient at BOTH ends of a tick** — the pre-flight
  already says so, and `isTransientGitLockFailure` keeps a mid-section add/commit
  failure consistent with it instead of raising a red card for a self-healing race.
- **A branch with no upstream is not pushed by guesswork.** Ahead/behind fall back
  to `origin/main` (labelled `upstreamFallback`), but `git push` with no upstream
  fails every tick — so the loop refuses with a `blocked` card telling you to run
  `git push -u origin <branch>` once. Pushing an explicit `HEAD:<branch>` would be
  the loop guessing which remote branch this one tracks.
- **An empty pathspec is not a narrow commit, it is the WHOLE INDEX.** When every
  path vanished mid-tick the argv ends in a bare `--`, and git then commits
  whatever ANOTHER process has staged under a `[sync] 0 file(s)` subject
  (verified against real git). Nothing left to commit ⇒ no commit is attempted.
  Same class: `commitBody([])` would pass `-m ""`, a real blank paragraph.
- **Lock roots sort on the QUEUE KEY, not the configured string.** The locks are
  realpath-keyed (`wikiWriteQueueKey`), so sorting raw spellings is an incidental
  total order that a symlinked or `/tmp` root breaks — and two repos taking two
  shared wikis in opposite orders is precisely the deadlock the sort prevents
  (`sortedLockRoots`).
- **The ledger's default state is `unknown`, not `ok`.** `unknown` is the absence
  of evidence: it renders "not synced yet" in a neutral tone, and the card's
  label, tone AND payload `state` all derive from it rather than the label alone
  saying so while the machine-readable field said "in sync".
- **The ledger is in-memory, per process, and `running` never touches it.** A dry
  run and an in-flight `running` answer both REPORT without recording: recording
  `running` zeroed the deferral streak and cleared `lastError`, so a card polled
  during a slow tick went green.
- **Sweeper subsumption requires EVIDENCE, not configuration.** `SYNC_REPOS` being
  parseable used to stand the daily `wiki-committer` down forever — including on a
  machine whose launchd job was never installed, which is the 2026-07-23 page-loss
  shape. `syncSubsumesSweeper` also requires evidence inside
  `SYNC_SUBSUME_MAX_AGE_MS` (~26h); short of that the sweeper runs AND warns.
- **The evidence is `lastLocalSectionMs`, not `lastRunMs` — "the loop ran" and "the
  loop could commit" are different claims.** `recordLedger` stamps `lastRunMs` on
  EVERY tick, and a tick that returns at a FAILED FETCH (origin unreachable for days:
  offline, VPN down, an expired deploy key) commits nothing yet used to refresh that
  clock — the same page-loss shape again, reached through "the loop runs but never
  commits". So the clock is stamped only once a tick reaches step 5, the local section,
  **AND comes out of it without failing there** — reaching it is not enough. A tick
  that gets all the way to `git commit` and dies inside it every 15 minutes (a signing
  key that expired over a reboot, a pre-commit hook that started refusing, a bad
  `user.email` — reproduced with `commit.gpgsign=true` + `gpg.program=/bin/false`)
  commits exactly as little as one that never left the fetch, and stamping it renewed
  the stand-down forever: the same shape one step later. **The rule, exactly as
  implemented: an `error`, `transient` or `blocked` outcome from BEFORE or INSIDE the
  local section stamps no evidence — but one from AFTER it (a failed push, the
  no-upstream `blocked`) DOES stamp, because the local commit path genuinely worked
  and the sweeper could add nothing the loop did not already commit — except that the
  push RETRY runs a second local section, and a failure INSIDE that one (`git commit`
  refused after a re-rebase) stamps nothing either.** A hard
  `deferred` stamps (the commit path ran, the loop chose to wait), and so does a soft
  hold, which never reaches that branch at all — it sets `holdReason`, pushes, and
  exits through the final return, which passes `commitPathOk: true` unconditionally. A
  rebase-conflict `blocked` does NOT: it fails INSIDE the section, needs a human and
  its work never leaves the machine, and it subsumes on the explicit exception below
  anyway, so withholding the stamp costs nothing and keeps the daily warn. `finish`'s
  `commitPathOk` flag defaults to FALSE so a new early return can only ever under-claim
  coverage.
  **Two residuals, accepted.** (a) A loop whose PUSH has failed for days keeps
  subsuming and the daily warn stays silent — diagnosable rather than silent overall,
  because the `/models` Repo sync card is red while its "last commit pass" is fresh,
  which says the diagnosis is the push and not the commit, and the commits themselves
  are safe on disk. (b) A repeating hard `deferred` with nothing IN-SUBTREE dirty
  stamps evidence without ever invoking `git commit`, so a broken signing key is
  undetected in that state until in-subtree dirt appears — at which point the commit
  runs, fails inside the section, and the stamping stops.
  **Evidence is the ONLY thing that subsumes, with one exception.** `subsumed =
  fresh(lastLocalSectionMs) || state === "blocked"`. `blocked` subsumes regardless of
  freshness because the sweeper is not a safe substitute there at all: it is the
  unmerged-paths / interrupted-operation refusal, and `listWikiSubtreeDirty` treats a
  `UU` entry as ordinary dirt, so a sweep would stage and commit a human's
  half-finished merge. The ledger is in memory, so a restart empties that `blocked`:
  the sweeper therefore runs the loop's own check on the tree itself every tick
  (`treeOperationBlock`, `src/wiki/commit.ts`: the pre-flight plus unmerged paths
  anywhere in the repo, no lock taken) and stands down with the reason (F37, arch
  review 2026-11-16). `commitWikiChange` runs it too, before it stages anything. The pre-flight covers a rebase, `git am`, a merge, a
  cherry-pick, a revert (`REVERT_HEAD`, `--no-commit` included), a sequence paused
  after a resolved conflict (`sequencer`), a bisect (`BISECT_LOG`) and an
  `index.lock` young (transient), old or dated in the future (blocked) — the last
  three entries and the future-dated lock are F37's, and they block `syncRepo`'s
  own tick too. Each block reason names its remedy (`git bisect reset`,
  `git cherry-pick --quit` / `git revert --quit`, `--continue`/`--abort`, removing
  the lock). In `syncRepo` the fetch runs FIRST and the pre-flight after it: a
  fetch writes only remote-tracking refs, `FETCH_HEAD` and objects, so it is safe
  in every blocked state, and the card's ahead/behind and last fetch stay live
  through a bisect; a block outranks a failed fetch in the reported state. The
  conditions that produce `blocked` (a leftover `MERGE_HEAD`, a stale `index.lock`,
  conflict markers) persist across ticks until a human clears them, which is what
  makes a one-tick sample sound there and nowhere else. Every OTHER state — `error`,
  `transient`, `paused`, no-upstream, not-a-repo, a cold ledger, and a rebase conflict
  that never converges — falls through once the evidence is stale; `paused` harmlessly, since the sweeper applies the same
  off-default-branch rule to itself and no-ops (`onDefaultBranch` guard,
  `src/watchers/wiki-committer.ts`). The rejected spelling was `fresh(lastRunMs) &&
  state !== "error"`: `lastRunMs` is re-stamped every 15 minutes, so ANY tick stopping
  before the local section in a non-error state renewed the stand-down forever — and a
  single `transient` tick (a young `index.lock`) re-armed 26h of silence in the middle
  of an offline week.
  **The warn is DECOUPLED from the stand-down:** `configuredButIdle =
  !fresh(lastLocalSectionMs)`, so a loop that has not committed in ~26h always warns,
  including while `blocked` subsumes — the one thing that must never happen is a
  silent stand-down over a wiki nothing is committing. Residual, accepted: a healthy
  pass still buys ~26h of grace, so at most ONE daily sweep is skipped after the remote
  goes away; and `blocked` subsumes for as long as it lasts, but never silently.
- **The evidence stamp is not the answer to "will the next tick commit this page".**
  A rebase-conflict `blocked` and an in-section `rebase failed` withhold the stamp
  although their commit landed, and the next tick commits again. So the ledger also
  records `lastCommitStep` (`passed` / `failed` at `git add`/`git commit`, either
  section / `not-reached`), and `syncLoopOutlook` (`decide.ts`, read by Done) calls a
  `blocked`/`error` after a passed step `unpushed`, not `stopped`. Its `sweeper`
  field is `sweeperOutcome`, the table below (F36).

## Who commits a page the plans board left dirty

The board's writes pass no committer (`src/plans/write.ts`). Done's refusal of such a
page (`pendingBoardWriteMessage`, `src/plans/board-dirt.ts`) names the loop from
`syncLoopOutlook` and the daily sweep only when the root is one `sweeperCommits` says
the sweeper commits AND `sweeperOutcome` answers `commits`. `sweeperOutcome` is
`sweeperSubsumption` (stands down) first, then `paused` (no-op: the sweeper's
`onDefaultBranch` guard), then commit step `failed` with state `error` (refused: the
sweeper's `git add`/`git commit` runs in the same repo with the same config and
hooks), else `commits`. One row per outcome a recorded tick ends in. *Fresh* is
`lastLocalSectionMs` inside `SYNC_SUBSUME_MAX_AGE_MS` (~26 h), from this tick or an
earlier one; a row that stamps is always fresh right after it. Fresh evidence stands
the sweeper down in every row, so the *stale* column decides the sweep.

| # | The tick ends at | state | step | stamps | Loop commits the page next tick | Sweeper, stale | Done (outlook) | Sweep named, stale |
|---|---|---|---|---|---|---|---|---|
| 1 | no tick since boot | `unknown` | not-reached | — | if it runs | commits | never-run | yes |
| 2 | not a git repo | `error` | not-reached | no | no | finds no repo | unreachable: the page has no `HEAD`, Done keeps its plain refusal | — |
| 3 | pre-flight: operation in progress, old or future `index.lock` | `blocked` | not-reached | no | no | stands down | stopped | no |
| 4 | pre-flight: young `index.lock` | `transient` | not-reached | no | yes | commits | healthy | yes |
| 5 | fetch failed | `error` | not-reached | no | no | commits (push fails) | stopped | yes |
| 6 | unmerged paths | `blocked` | not-reached | no | no | stands down | stopped | no |
| 7 | off the default branch | `paused` | not-reached | no | no | no-op | stopped | no |
| 8 | no upstream and no `origin/main` | `error` | not-reached | no | no | commits (no push) | stopped | yes |
| 9 | wiki lock held by another process (`sectionSkipped`) | `deferred` | not-reached | no | yes | commits | healthy | yes |
| 10 | `git add`/`git commit` lost `index.lock` | `transient` | failed | no | yes | commits | healthy | yes |
| 11 | `git add` refused | `error` | failed | no | no | refused | stopped | no |
| 12 | `git commit` refused (signing, hook, `user.email`) | `error` | failed | no | no | refused | stopped | no |
| 13 | hard `deferred` (behind, rebase-blocking dirt) | `deferred` | passed | yes | yes | — | healthy | — |
| 14 | rebase conflict | `blocked` | passed | no | yes, unpushed | stands down | unpushed | no |
| 15 | rebase never started | `error` | passed | no | yes, unpushed | commits | unpushed | yes |
| 16 | `ok`, or a soft hold | `ok`/`deferred` | passed | yes | yes | — | healthy | — |
| 17 | push failed (either push) | `error` | passed | yes | yes, unpushed | — | unpushed | — |
| 18 | push rejected, then re-fetch failed or rejected again | `retrying` | passed | yes | yes | — | healthy | — |
| 19 | no-upstream refusal | `blocked` | passed | yes | yes, unpushed | — | unpushed | — |
| 20 | retry section: `git add`/`git commit` refused | `error` | failed | no | no | refused | stopped | no |
| 21 | retry section: lost `index.lock` | `transient` | failed | no | yes | commits | healthy | yes |
| 22 | retry section: rebase conflict | `blocked` | passed | no | yes, unpushed | stands down | unpushed | no |
| 23 | retry section: rebase never started | `error` | passed | no | yes, unpushed | commits | unpushed | yes |
| 24 | retry section: hard `deferred` | `deferred` | passed | yes | yes | — | healthy | — |
| 25 | retry section: wiki lock held | `deferred` | passed | no | yes | commits | healthy | yes |
| 26 | a throw | `error` | not-reached | no | unknown | commits | stopped | yes |

A `—` in the stale columns: that row stamps, so its evidence is fresh. A ledger whose
last tick is older than `SYNC_STALE_SUCCESS_MS` reads `idle` whatever its row (except
the stopped ones), with the same sweep answer. Without `sweeperCommits` no row names
the sweep. Pinned row by row in `run.test.ts` («the board-dirt state table»).
**Residual, accepted:** the ledger keeps only the LAST tick's step, so a refused
commit followed by ticks that stop earlier (row 12, then row 5 while offline) reads
row 5 and names a sweep that will be refused.
- **A `plain`/`status-only` repo containing a registered wiki takes that wiki's
  write lock.** Its rebase rewrites the wiki's working tree, and the wiki-mode
  config error actively steers people into this shape ("… or use mode plain"). The
  parse warns loudly and records `containedWikiRoots`; `withLocks` nests them.


<!-- moved out of the root CLAUDE.md by /doctor on 2026-09-08 -->

## `SYNC_REPOS` — the full entry from the root `CLAUDE.md` env table

Comma-separated `name=path:mode` entries driving the **repo-sync loop** (`src/sync/`, `POST /api/sync/run`) — e.g. `mimir=../mimir:wiki,claude-skills=~/.claude/skills:plain,muninn=.:status-only`. Paths take the same resolution as `WIKI_EXTRA` (`~`, relative-to-repo-root). Modes: `wiki` (auto-commit behind a 5-min quiet period + rebase + push; **must** name a REGISTERED wiki root or the entry is warned about and dropped), `plain` (pull/rebase only, never commits or pushes), `status-only` (fetch + report only). Unset ⇒ no loop; the `/models` Repo sync card still shows any registered wiki with an upstream that no entry covers (see «Only this loop converges a wiki checkout»), and hides only when there is none. A `wiki` entry stands the daily `wiki-committer` sweeper down for that repo **only on EVIDENCE the loop got THROUGH its commit path** — neither configuration, nor "a tick ran", nor "a tick reached the commit path and failed there" counts, so `syncSubsumesSweeper` requires a tick that reached the LOCAL (commit) section AND did not fail inside it, inside ~26h (`SYNC_SUBSUME_MAX_AGE_MS`). One exception: a `blocked` tick subsumes regardless of freshness, because a sweep there would commit a human's half-finished merge; the sweeper also runs the loop's tree check itself every tick (`treeOperationBlock`), since a restart empties the ledger. The rule exactly as implemented: an `error`, `transient` or `blocked` outcome from BEFORE or INSIDE the local section stamps no evidence — but one from AFTER it (a failed push, the no-upstream `blocked`) DOES stamp, because the local commit path genuinely worked and the sweeper could add nothing the loop did not already commit — except a failure INSIDE the push retry's second local section, which stamps nothing either. No state subsumes on its own — `error`, `transient`, `paused`, no-upstream, a cold ledger all fall through once the evidence is stale — but a state reached after the local section carries a fresh stamp with it. Two residuals, accepted: (a) a loop whose PUSH has failed for days keeps subsuming and the daily warn stays silent (the `/models` card is red with a FRESH "last commit pass" — the diagnosis is the push, not the commit); (b) a repeating hard `deferred` with nothing in-subtree dirty stamps evidence without ever invoking `git commit`, so a broken signing key is undetected in that state until in-subtree dirt appears. The WARN is decoupled from the stand-down: no commit pass in ~26h always logs one, including while `blocked` subsumes.
