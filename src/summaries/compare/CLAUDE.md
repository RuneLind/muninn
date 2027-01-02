# `src/summaries/compare/`

What is new in a summary: each of its points is compared with the points of every summary saved before it. This folder keeps the points, finds the nearest older ones, and lets three models in a row judge which points the reader had before. Nothing is shown yet.

- **Off by default.** `job.ts` starts only when the summarizer bot's `config.json` has `"summaryCompare": true` and the scheduler is on. Off means no timer, no listener and no call.
- **A point** (`points.ts`, pure) is a bullet or a short paragraph of the source file. Any change to those rules changes `points_hash`, but a document is read again only when huginn's `modifiedTime` or the model moves, so after a changed rule run `UPDATE summary_compares SET modified_time = 'read again'` and then `scripts/fill-summary-points.ts`. Never delete the rows for it: `saved_at` goes with them, and the capture prompts it came from are kept for 90 days only.
- **The vectors** come from huginn's `POST /api/embed` and from `EMBED_MODEL` only (`embed-client.ts`). An answer that is not whole and right throws: a zero or missing vector would read as «never seen before». To change the model, change `EMBED_MODEL`: every row with another name is read again, 25 in each run, and vectors of two models are never compared.
- **`saved_at`** (`saved-at.ts`) decides what is «older». It is set at the first read and never moved, also when a summary is made again. Order: the candidate row (Anthropic), the first capture prompt about the same video or page that is near the document's day (Anthropic, whose day is the post's own: from that day on), the file's own time on the day it was saved, the start of the document's day. The document's `date` is a UTC day and huginn's `modifiedTime` is local time: never compare them as text.
- **A moved document keeps its `saved_at`**: another category is a new id with the same url. It takes the time from the row in its collection whose id is no longer listed, and that row stays until the new id is read.
- **A copy of the same video is never a neighbour** (`copyKeyOf`).
- **A document is removed when two full runs in a row do not find it** (kept in memory; a restart starts over). A delete made in muninn removes it at once.
- **Nothing is removed on a doubtful listing**: one that failed, is empty, or lacks more than 20 documents and more than 2% of those the table has for that collection. After a real clear-out of that size, delete the rows by hand: a warning, once for each reason until the listing is believed again, is the only sign that they wait.
- **A huginn that is late is not asked again at once**: a call given up on still runs there, so the run ends and the next hourly one goes on. Only what was saved while that run was on is still looked for each minute.
- **A stop ends the run at once**: every call to huginn takes the run's signal, and nothing is written or removed after it. A new `await` before a write needs a new look at the signal.
- **The pokes**: every writer of a summary document calls `notifySummaryDocumentStored` (`../document-stored.ts`) once huginn has confirmed the write. A new writer does the same; without it the document waits for the hourly run.
- The first read of everything is `scripts/fill-summary-points.ts`, not the job.

## Verdicts

- **Three looks** (`looks.ts`, pure): Haiku, Sonnet, Opus, each named in its call. Each is stricter and sees only what the one before left as had or in part. The prompts, batch sizes and limits are measured together: changing one means measuring the whole again.
- **A wrong answer never becomes a verdict.** Every point asked about needs exactly one answer with a known word, and for the first look a letter that was shown. An answer that is missing, doubled, unknown, cut or no JSON is asked for once more; then the whole comparison of that summary fails. A call that fails is not made again at once: the router has tried the CLI already.
- **No model is asked** about a point whose nearest older one is less alike than `ASK_FROM`: it is new.
- **The older point is copied**, since its summary can be made again. Removing a summary goes through `removeSummaries` (`src/db/summary-verdicts.ts`), which takes the verdicts that rest on it and counts again. Rows deleted by hand in SQL leave such verdicts standing.
- **Any statement that puts new points in a summary** sets `toBeJudgedAgain`. A verdict is stored only when hash and model are still those that were judged.
- **The job** (`judge.ts`) judges one summary a minute, newest first, saved on `JUDGE_SINCE` or later, and none while more than `UNREAD_MAX` summaries are unread: «older» would be wrong, and a finished comparison is not made again. At most `COMPARISONS_A_DAY` tries in 24 hours, kept in `compare_tries` so that a restart does not reset them. A failed one is tried again after 10 minutes, after an hour, and then on two nights at 03:00: five tries in all.
- **A failure is seen** on `/agents` and among the failed runs on `/traces` and the day's page: one `summary-compare` trace each, a span for each look. An error text holds no word of a summary or an answer.
- By hand: `scripts/compare-summaries.ts`. On the CLI backend the user's own `~/.claude` settings (effort, CLAUDE.md) go with each call, so its price and time are not the other backends'.
