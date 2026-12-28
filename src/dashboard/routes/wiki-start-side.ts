/**
 * The side panel of a wiki's first page: what the page is told about its
 * viewer, and `GET /api/wiki/open-notes?wiki=`, the notes that wait for the
 * answer group `fag` (`openNote` in a bot's `startPage`). Everybody else gets
 * 403: the notes are what the wiki's keepers disagree with themselves about.
 */
import type { Context, Hono } from "hono";
import { sessionIdentity } from "../../auth/guard.ts";
import { authMode } from "../../auth/policy.ts";
import { startPageFor } from "../../bots/start-page-lookup.ts";
import { resolveServingProfile, resolveWikiAnswerConfig, type Config } from "../../config.ts";
import { FAG_GROUP, viewerGroupKeys } from "../../format/question.ts";
import { DEFAULT_QUESTION_LANGUAGE, type QuestionLanguage } from "../../format/question-labels.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { openNotesOf } from "../../wiki/open-notes.ts";
import type { WikiRegistryEntry } from "../../wiki/registry.ts";
import { getWikiIndex, readWikiReaderConfig } from "../../wiki/store.ts";
import { servesWikiReadSliceOnly } from "../route-groups.ts";
import type { WikiStartSide } from "../views/components/wiki-start-side-model.ts";
import { quizBankDirFor } from "./wiki-quiz.ts";
import { resolveReadRequest } from "./wiki-read-scope.ts";

const log = getLog("dashboard", "wiki-start-side");

export const WIKI_OPEN_NOTES_PATH = "/api/wiki/open-notes";

/** Is the person signed in here in `fag`? Nobody is where nobody signs in:
 *  `viewerGroupKeys` would let the instance's owner stand in for every visitor. */
function viewerIsFag(c: Context, config: Partial<Config>): boolean {
  const mode = authMode();
  if (mode === "off") return false;
  const { owner, groups } = config.wikiAnswers ?? resolveWikiAnswerConfig();
  return viewerGroupKeys(mode, sessionIdentity(c), owner, groups ?? new Map()).includes(FAG_GROUP);
}

/** What the page needs to draw the panel, or null for a wiki no bot names. */
export function startSideFor(c: Context, entry: WikiRegistryEntry | undefined, config: Partial<Config>): WikiStartSide | null {
  const start = startPageFor(entry?.name);
  if (!entry || !start) return null;
  const isFag = viewerIsFag(c, config);
  return {
    openNote: (isFag && start.page.openNote) || null,
    quiz: isFag && quizBankDirFor(entry.name, config) !== null,
  };
}

/** The language of the wiki at `root`, for the frame the server draws around it, and its own words
 *  for its page types. Null where no wiki is served. */
export async function wikiWordsOf(root: string | null): Promise<{ language: QuestionLanguage | null; typeLabels?: Record<string, string> }> {
  if (root === null) return { language: null };
  const config = await readWikiReaderConfig(root);
  return { language: config?.language ?? DEFAULT_QUESTION_LANGUAGE, typeLabels: config?.typeLabels };
}

export function registerWikiOpenNotesRoute(app: Hono, config: Config): void {
  const readSliceOnly = servesWikiReadSliceOnly(config.profile ?? resolveServingProfile());

  app.get(WIKI_OPEN_NOTES_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, c.req.query("wiki"), undefined);
    if (unknownWiki || !entry) return c.json({ error: "no wiki configured for that name", code: "no_wiki" }, 404);
    if (!viewerIsFag(c, config)) return c.json({ error: `only a member of the group ${FAG_GROUP} sees these notes`, code: "not_in_group" }, 403);
    const words = startPageFor(entry.name)?.page.openNote;
    if (!words) return c.json({ error: `no bot looks for notes in wiki "${entry.name}"`, code: "no_open_note" }, 404);
    try {
      const index = await getWikiIndex({ root: entry.root });
      if (!index) return c.json({ error: "wiki directory not found", code: "wiki_unavailable" }, 503);
      return c.json(await openNotesOf(index, words));
    } catch (e) {
      log.error("open notes of {wiki} could not be read: {error}", { wiki: entry.name, error: loggedError(e) });
      return c.json({ error: "the pages could not be read", code: "notes_unavailable" }, 500);
    }
  });
}
