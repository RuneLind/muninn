# Answer sources

Finds, for each claim in a chat answer, the place on a wiki page that says it, and marks how much of the claim that place says. `checkAnswerSources` (`check.ts`) is the one entry. `src/core/source-check.ts` calls it after a web answer is sent, for a bot with `answerSources` in its `config.json`, stores the result and tells the chat. The claims are cut in `src/format/claims.ts`.

| File | Holds |
|---|---|
| `check.ts` | The entry: which answers are left out, the two model calls, the marks |
| `pieces.ts` | A page cut into pieces, and which pieces a tool had returned |
| `nearby.ts` | Which named words really are missing, and the text the card shows |
| `which-place.ts`, `same-words.ts` | Which of a page's equal places a claim rests on, out of how many, and when two places say the same. The second has no imports: the chat page's search (`source-place.ts`) reads it |
| `prompts.ts` | Both prompts |
| `shown.ts` | What the chat page is told: one mark per claim, and the number of its source. The live event and a thread read both use it |
| `limits.ts` | The time limit and the number of claims; no imports, so the browser can read it |

## Rules

- **Only fetched text goes to the model.** A piece is sent when its whole line stands in a text that a tool returned in the turn. A heading or a row of column names that no tool returned stays out of both prompts; the result still has it, for the card.
- **Which wikis.** `maySendWikiFile` decides per file: a page is used when the nearest root around it is not read-only, or `isModelWikiRoot` says yes. One file is one page, also under two names. This is muninn's only model call on a read-only root; the texts in `src/wiki/` name it as the exception.
- **Another tool leaves the whole answer out.** `wikiTools` names the tools that read the wiki. A call that only gave an error, and `report_intent`, count for nothing.
- **The prompts passed a test on real answers.** A change to one, also a small one, or to how claims or pieces are cut, needs that test again. Raise `CLAIMS_VERSION` when the same answer gives other claims.
- **A mark is never stronger than its proof.** `full` needs a piece that exists and an entry for the claim in both replies. An entry of call 2 that holds something other than text or numbers counts as no entry. A reply we cannot read gives `unchecked`, never `none`.
- **One function decides the missing words and the cut** (`wordsAndText`), so a card never calls a word missing that it shows. Store its cut; never work it out again.
- **A place says which of the page's equal ones it is** (`nth`, from 0) **and out of how many** (`of`), with the page's fingerprint (`hash`, as `GET /api/wiki/page` sends it). `nth` and `of` are left out when the words stand nowhere else on the page, in any form. When two texts are equal is decided in `same-words.ts`. The chat page (`source-place.ts`) never chooses between places: it marks number `nth` only when it finds `of` of them, and only on the page with that fingerprint. `nth` also keeps two equal places from sharing a number (`shownMarks`).
- **No text in logs or traces that this folder writes:** not the question, the answer, a claim or page text. A provider's error can quote the prompt, so `CheckCallError` carries the kind of failure only. The connector logs too: on the shared instance (`MUNINN_PROFILE=nais`) without text, but on a laptop its warning «Model request failed …» holds up to 500 characters of the server's reply, and some servers quote the prompt there. That is so for every call and stays. The fixed words in front of each prompt fill the 160 characters that `src/ai/one-shot.ts` can log.
- **A stored mark belongs to the claim it was made for.** `shownCheck` compares the claim texts with the answer's of today; when they differ, the answer reads as not checked. Never line marks up by number alone.
- `limitMs` counts from the call. The chat gives what is left of `SOURCE_CHECK_LIMIT_MS` since the answer came (`src/core/source-check.ts`), so a wait for a place in the queue takes from it. A wait for the model's quota counts inside it. Time up in call 2 keeps the marks of call 1, none of them full.
