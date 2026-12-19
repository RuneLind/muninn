import type { Hono } from "hono";
import type { Config } from "../../config.ts";
import { getThumbsDownThread } from "../../db/usage-report.ts";
import { requireOwnedResource } from "../../auth/resource-guard.ts";
import { sessionRole } from "../../auth/guard.ts";
import { assembleUsageReport } from "../usage-report.ts";
import { renderUsagePage, renderUsageThreadMissing, renderUsageThreadPage } from "../views/usage-page.ts";
import { isValidUuid } from "./route-utils.ts";
import { getLog } from "../../logging.ts";

const log = getLog("dashboard", "usage");

/**
 * `/usage`, for the operator of a shared instance: admin-zone by default-deny,
 * kept on the `nais` profile. The page and `GET /api/usage` quote other people's
 * chat, so both are on `AUDITED_COLLECTION_PATHS`.
 *
 * A thumbs-down links to its own thread page and not to `/chat?thread=`: under a
 * session the chat reads the thread as the session's own user, so an admin gets
 * a logged look-up and an empty chat whose input box writes to that thread.
 */
export function registerUsageRoutes(app: Hono, config: Config): void {
  app.get("/usage", async (c) => c.html(renderUsagePage(await assembleUsageReport(config), sessionRole(c))));

  app.get("/api/usage", async (c) => c.json(await assembleUsageReport(config)));

  app.get("/usage/thumbs-down/:messageId", async (c) => {
    const role = sessionRole(c);
    const missing = () => c.html(renderUsageThreadMissing(role), 404);
    const messageId = c.req.param("messageId");
    if (!isValidUuid(messageId)) return missing();
    try {
      const thread = await getThumbsDownThread(messageId);
      if (!thread) return missing();
      // The guard writes the audit row when an admin reads another user's thread.
      if (!(await requireOwnedResource(c, "thread", thread.threadId)).ok) return missing();
      return c.html(renderUsageThreadPage(thread, messageId, role));
    } catch (err) {
      log.error("Usage thread read failed: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.html(renderUsageThreadMissing(role, true), 500);
    }
  });
}
