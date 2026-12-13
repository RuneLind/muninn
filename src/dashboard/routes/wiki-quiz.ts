/**
 * The fag quiz's read route (plan muninn-fag-quiz, P1):
 *
 *   GET /api/wiki/quiz?wiki=
 *
 * Registered by the `wiki-read` group, so `MUNINN_PROFILE=nais` keeps it, and
 * on that profile it is in the auth user zone's read slice
 * (`WIKI_READ_SLICE_PATHS`, GET only). The wiki resolves through the read
 * slice's own ladder (`resolveReadRequest`), so on the pod only a read-only
 * root is served; its bank is `WIKI_QUIZ_BANKS`'s directory for that wiki.
 *
 * The filter is on the server (`questionsForViewer`): a viewer in no answer
 * group gets only the questions Øv may show; a member of a group
 * (`viewerGroupKeys` over `WIKI_ANSWER_GROUPS`) gets the Kontroll set for
 * their audience plus the Øv set. P2 adds the POST and the stored-objection
 * check.
 *
 * Answers: `{state: "none"}` for a wiki with no bank configured,
 * `{state: "loading"}` while the bank directory does not exist and the wiki
 * has no pages yet (a missing bank once it has is an empty `ok`),
 * `{state: "error"}` when it cannot be read or sits inside a registered wiki
 * root (D4, `quizBankPlacementProblem`), else `{state: "ok", questions,
 * groups, skipped}`. `skipped` counts blocks the bank could not read as
 * questions plus bank entries it would not read, and goes to a group member only; their text never leaves the
 * server.
 */
import type { Hono } from "hono";
import { resolveServingProfile, resolveWikiAnswerConfig, resolveWikiBucketMirrorConfig, resolveWikiQuizBanks, type Config } from "../../config.ts";
import { sessionIdentity } from "../../auth/guard.ts";
import { authMode } from "../../auth/policy.ts";
import { viewerGroupKeys } from "../../format/question.ts";
import { getLog } from "../../logging.ts";
import { getWikiIndex, resolveWikiRoot } from "../../wiki/store.ts";
import { evaluateQuiz, questionsForViewer } from "../../wiki/quiz/evaluate.ts";
import { quizBankPlacementProblem } from "../../wiki/quiz/placement.ts";
import { readQuizBank, readRestsOnPage } from "../../wiki/quiz/read.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { servesWikiReadSliceOnly } from "../route-groups.ts";
import { resolveReadRequest } from "./wiki-read-scope.ts";

const log = getLog("dashboard", "wiki-quiz");

export const WIKI_QUIZ_PATH = "/api/wiki/quiz";

/** The bank directory `WIKI_QUIZ_BANKS` names for this wiki, or null. */
export function quizBankDirFor(wikiName: string | undefined, config: Partial<Pick<Config, "wikiQuizBanks">>): string | null {
  if (!wikiName) return null;
  return (config.wikiQuizBanks ?? resolveWikiQuizBanks()).byWiki.get(wikiName.toLowerCase()) ?? null;
}

export function registerWikiQuizRoutes(app: Hono, config: Config): void {
  const readSliceOnly = servesWikiReadSliceOnly(config.profile ?? resolveServingProfile());

  app.get(WIKI_QUIZ_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, c.req.query("wiki"), undefined);
    if (unknownWiki || !entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const dir = quizBankDirFor(entry.name, config);
    if (!dir) return c.json({ state: "none", wiki: entry.name });
    // D4, checked per request against the whole registry (memoised until restart) and the mirror roots.
    const roots = [resolveWikiRoot(entry.root), ...getWikiRegistry().map((e) => resolveWikiRoot(e.root))];
    const mirrorRoots = (config.wikiBucketMirrors ?? resolveWikiBucketMirrorConfig()).mirrors.map((m) => m.root);
    const misplaced = quizBankPlacementProblem(dir, roots, mirrorRoots);
    if (misplaced) return c.json({ state: "error", wiki: entry.name, error: misplaced });
    try {
      const root = resolveWikiRoot(entry.root);
      // A missing bank is `loading` only until the wiki has pages (the mirror's first poll).
      const bank = await readQuizBank(dir, { wikiHasPages: async () => ((await getWikiIndex({ root }))?.pages.length ?? 0) > 0 });
      if (bank.state === "loading") return c.json({ state: "loading", wiki: entry.name });
      if (bank.state === "error") return c.json({ state: "error", wiki: entry.name, error: bank.error });
      const states = await evaluateQuiz(bank.questions, (page) => readRestsOnPage(root, page));
      const answers = config.wikiAnswers ?? resolveWikiAnswerConfig();
      const groups = viewerGroupKeys(authMode(), sessionIdentity(c), answers.owner, answers.groups ?? new Map());
      return c.json({
        state: "ok",
        wiki: entry.name,
        groups,
        questions: questionsForViewer(bank.questions, states, groups),
        // Only a group member learns the bank holds blocks it could not read.
        ...(groups.length ? { skipped: bank.problems.length } : {}),
      });
    } catch (e) {
      log.error("quiz read failed for {wiki}: {error}", { wiki: entry.name, error: e instanceof Error ? e.message : String(e) });
      return c.json({ state: "error", wiki: entry.name, error: "the quiz could not be read" }, 500);
    }
  });
}
