import type { Hono } from "hono";
import { auditingEnabled } from "../../auth/audit.ts";
import { sessionRole } from "../../auth/guard.ts";
import { authMode } from "../../auth/policy.ts";
import { requireOwnedResource } from "../../auth/resource-guard.ts";
import type { Config } from "../../config.ts";
import { getRatedConversation } from "../../db/usage-report.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { assembleUsageReport } from "../usage-report.ts";
import { renderConversationMissing, renderConversationPage, renderUsagePage } from "../views/usage-page.ts";
import { isValidUuid } from "./route-utils.ts";

const log = getLog("dashboard", "usage");
/** The form of {@link ThumbsDownAnswer.answer}. */
const ANSWER = /^[0-9a-f]{32}$/;
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * `/usage`, for the operator of a shared instance: admin-zone by default-deny,
 * kept on the `nais` profile. The page and `GET /api/usage` are on
 * `AUDITED_COLLECTION_PATHS`; a conversation is audited by its owner's guard.
 *
 * A thumbs-down links to this page and not to `/chat?thread=`: under a session
 * the chat lists the signed-in person's threads, so an admin does not get to a
 * colleague's there.
 */
export function registerUsageRoutes(app: Hono, config: Config): void {
  app.get("/usage", async (c) =>
    c.html(renderUsagePage(await assembleUsageReport(config), { role: sessionRole(c), logged: auditingEnabled(authMode()) }), 200, NO_STORE));

  app.get("/api/usage", async (c) => c.json(await assembleUsageReport(config), 200, NO_STORE));

  app.get("/usage/conversation/:threadId", async (c) => {
    const role = sessionRole(c);
    const missing = () => c.html(renderConversationMissing(role), 404, NO_STORE);
    const threadId = c.req.param("threadId");
    if (!isValidUuid(threadId)) return missing();
    try {
      const asked = c.req.query("answer") || undefined;
      const answer = asked && (ANSWER.test(asked) ? asked : "none"); // no answer's token, so it is not found
      const page = Number(c.req.query("page") || NaN);
      const conversation = await getRatedConversation(threadId, { answer, page: Number.isSafeInteger(page) ? page : undefined });
      if (!conversation) return missing();
      // Writes the audit row when an admin reads another person's thread.
      if (!(await requireOwnedResource(c, "thread", threadId)).ok) return missing();
      return c.html(renderConversationPage(conversation, role, answer), 200, NO_STORE);
    } catch (err) {
      log.error("Usage page: a conversation was not read: {error}", { error: loggedError(err) });
      return c.html(renderConversationMissing(role, true), 500, NO_STORE);
    }
  });
}
