# Answer sources

Finds, for each claim in a chat answer, the place on a wiki page that says it, and marks how much of the claim that place says. `checkAnswerSources` (`check.ts`) is the one entry; nothing calls it yet. The claims are cut in `src/format/claims.ts`.

| File | Holds |
|---|---|
| `check.ts` | The entry: which answers are left out, the two model calls, the marks |
| `pieces.ts` | A page cut into pieces, and which pieces a tool had returned |
| `nearby.ts` | Which named words really are missing, and the text the card shows |
| `words.ts` | Whether a text says some words, and those words as the claim has them |
| `prompts.ts` | Both prompts |
| `limits.ts` | The time limit and the number of claims; no imports, so the browser can read it |

## Rules

- **Only fetched text goes to the model.** A piece is sent when its whole line stands in a text that a tool returned in the turn. A heading or a row of column names that no tool returned stays out of both prompts; the result still has it, for the card.
- **Which wikis.** `maySendWikiFile` decides per file: a page is used when the nearest root around it is not read-only, or `isModelWikiRoot` says yes. One file is one page, also under two names. This is muninn's only model call on a read-only root; the texts in `src/wiki/` name it as the exception.
- **Another tool leaves the whole answer out.** `wikiTools` names the tools that read the wiki. A call that only gave an error, and `report_intent`, count for nothing.
- **The prompts passed a test on real answers.** A change to one, also a small one, or to how claims or pieces are cut, needs that test again. Raise `CLAIMS_VERSION` when the same answer gives other claims.
- **In doubt a line is a claim** (`claims.ts`): one that is lost is never checked, and nobody is told. A line is left out as a source only when it names one and no word stands directly after the name. A label («Kilder») lets a few words stand beside the names, but only in its own paragraph and in the one list, or the paragraphs, right after it. The words that make a label are listed. Its tests go through a table of lines, places and what stands before them; add a new form there first.
- **Where an address ends.** A link's own address (`[x](…)`, `<…>`) is taken whole. One written in the text ends before the signs that follow it (`bareAddress`). `isLinkAddress` in `check.ts` says which it is.
- **A mark is never stronger than its proof.** `full` needs a piece that exists and an entry for the claim in both replies. An entry of call 2 that holds something other than text or numbers counts as no entry, and two entries of call 1 that say different things leave the claim `unchecked`. A reply we cannot read gives `unchecked`, never `none`.
- **One function decides the missing words and the cut** (`wordsAndText`), so a card never calls a word missing that it shows. Both stay under the sentence's own nearest heading, as the next one opens another subject. Store its cut; never work it out again.
- **Page and claim are compared in one way** (`words.ts`): as words, numbers and signs, each whole. A number with a sign or a unit after a slash is not the bare number, and a share is said only with its sign or the word beside it. There is no list of units, as it would never be complete. In doubt the text does not say it.
- **The card's text of a sentence is what the wiki's reader draws for it**, signs and all (`cutPage`; a test compares with `renderWikiHtml`). So a comment (`<!-- … -->`, `%% … %%`) is text, as in the reader. The exceptions: lines of nothing but tags are no text here, though the reader prints most of them, `<br>` is a space, and the sign or number of a list item is left out, except a day before a month («3. mai 2020»), which stands as the page has it.
- **Cutting a page takes time in step with its length, whatever is in it:** under 200 ms for 100,000 characters, and an answer of that length under 1 s. Finding the page's lines in the fetched text (`fetchedPieces`) takes longer: each line that no tool returned whole is searched for in all of it. With 500 KB fetched, 100,000 characters in lines of 80 took under 0.1 s, in lines of 3 about 11 s. All of it holds the whole process, and `limitMs` cannot stop it. A new pattern in `pieces.ts`, `words.ts` or `check.ts` is tried on long runs of each sign it names.
- **A long line is cut where a sentence ends, never before a number after a word of up to four letters** («kl. 20.00»). So «… for alle. 3 dager …» stays whole too: a piece that is too long costs little, a number without its words a lot.
- **Which links are ours.** An address without a host, or one of this instance's own (`MUNINN_ALLOWED_ORIGINS`) with the path `/wiki`. With `MUNINN_AUTH=off` the server may not know its own address, so any host counts there.
- **No text in logs or traces that this folder writes:** not the question, the answer, a claim or page text. A provider's error can quote the prompt, so `CheckCallError` carries the kind of failure only. The connector logs too: on the shared instance (`MUNINN_PROFILE=nais`) without text, but on a laptop its warning «Model request failed …» holds up to 500 characters of the server's reply, and some servers quote the prompt there. With `claude-cli`, a failed run logs as much of the program's error text. That is so for every call and stays. The fixed words in front of each prompt fill the 160 characters that `src/ai/one-shot.ts` can log.
- `limitMs` counts from the start of the check, and a wait for the model's quota counts inside it. Time up in call 2 keeps the marks of call 1, none of them full.
- **The reason for a failed check is counted later, so it must be true.** `time_up`: the limit was reached. `first_call`: call 1 failed or gave no list, with time left, also when the provider's own words were «timed out». `internal`: a fault in our own code, whether a call was made or not.
