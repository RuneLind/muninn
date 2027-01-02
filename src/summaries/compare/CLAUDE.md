# `src/summaries/compare/`

What is new in a summary: each of its points is compared with the points of every summary saved before it. This folder keeps the points and finds the nearest older ones. No model judges anything here yet, and nothing is shown.

- **Off by default.** `job.ts` starts only when the summarizer bot's `config.json` has `"summaryCompare": true` and the scheduler is on. Off means no timer, no listener and no call.
- **A point** (`points.ts`, pure) is a bullet or a short paragraph of the source file. Any change to those rules changes `points_hash`, but a document is read again only when huginn's `modifiedTime` or the model moves, so after a changed rule run `UPDATE summary_compares SET modified_time = 'read again'` and then `scripts/fill-summary-points.ts`. Never delete the rows for it: `saved_at` goes with them, and the capture prompts it came from are kept for 90 days only.
- **The vectors** come from huginn's `POST /api/embed` and from `EMBED_MODEL` only (`embed-client.ts`). An answer that is not whole and right throws: a zero or missing vector would read as «never seen before». To change the model, change `EMBED_MODEL`: every row with another name is read again, 25 in each run, and vectors of two models are never compared.
- **`saved_at`** (`saved-at.ts`) decides what is «older». It is set at the first read and never moved, also when a summary is made again. Order: the candidate row (Anthropic), the first capture prompt about the same video or page that is near the document's day (Anthropic, whose day is the post's own: from that day on), the file's own time on the day it was saved, the start of the document's day. The document's `date` is a UTC day and huginn's `modifiedTime` is local time: never compare them as text.
- **A moved document keeps its `saved_at`**: another category is a new id with the same url. It takes the time from the row in its collection whose id is no longer listed, and that row stays until the new id is read.
- **A copy of the same video is never a neighbour** (`copyKeyOf`).
- **A document is removed when two full runs in a row do not find it** (kept in memory; a restart starts over). A delete made in muninn removes it at once.
- **Nothing is removed on a doubtful listing**: one that failed, is empty, or lacks more than 20 documents and more than 2% of those the table has for that collection. After a real clear-out of that size, delete the rows by hand.
- **A huginn that is late is not asked again at once**: a call given up on still runs there, so the run ends and the next hourly one goes on.
- **The pokes**: every writer of a summary document calls `notifySummaryDocumentStored` (`../document-stored.ts`) once huginn has confirmed the write. A new writer does the same; without it the document waits for the hourly run.
- The first read of everything is `scripts/fill-summary-points.ts`, not the job.
