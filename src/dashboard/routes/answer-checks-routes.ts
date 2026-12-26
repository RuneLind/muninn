import type { Hono } from "hono";
import { MAX_CHECKED_CLAIMS } from "../../answer-sources/limits.ts";
import { requireOwnedResource } from "../../auth/resource-guard.ts";
import { discoverAllBots } from "../../bots/config.ts";
import { getCheckedAnswerTexts, getSourceCheckReport } from "../../db/answer-source-checks.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { isValidUuid } from "./route-utils.ts";
import { ANSWER_CHECK_DAYS, renderAnswerChecksPage } from "../views/answer-checks-page.ts";

const log = getLog("dashboard", "answer-checks");

/**
 * How the checks of chat answers against the wiki went, for admins. Both reads
 * show other people's text, so with Entra login both leave a trace: the list as an audited
 * collection (`src/auth/zones.ts`), one answer through its owner's guard.
 */
export function registerAnswerChecksRoutes(app: Hono): void {
  // All bots, as the chat has them (`src/index.ts`): one without a platform token is checked there too.
  app.get("/answer-checks", (c) => c.html(renderAnswerChecksPage(discoverAllBots().some((b) => b.answerSources))));

  app.get("/api/answer-checks", async (c) => {
    const days = ANSWER_CHECK_DAYS.find((d) => String(d) === (c.req.query("days") ?? "7"));
    if (!days) return c.json({ error: `days must be one of ${ANSWER_CHECK_DAYS.join(", ")}` }, 400);
    try {
      return c.json(await getSourceCheckReport(days, MAX_CHECKED_CLAIMS));
    } catch (err) {
      log.error("Answer checks not read: {error}", { error: loggedError(err) });
      return c.json({ error: "The checks could not be read" }, 500);
    }
  });

  app.get("/api/answer-checks/:messageId", async (c) => {
    const id = c.req.param("messageId");
    const missing = () => c.json({ error: "Answer not found" }, 404);
    if (!isValidUuid(id)) return missing();
    const owned = await requireOwnedResource(c, "message", id);
    if (!owned.ok) return missing();
    const texts = await getCheckedAnswerTexts(id);
    return texts ? c.json(texts) : missing();
  });
}
