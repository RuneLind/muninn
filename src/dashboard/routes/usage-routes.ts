import type { Hono } from "hono";
import type { Config } from "../../config.ts";
import { sessionRole } from "../../auth/guard.ts";
import { assembleUsageReport } from "../usage-report.ts";
import { renderUsagePage } from "../views/usage-page.ts";

/**
 * `/usage`, for the operator of a shared instance: admin-zone by default-deny,
 * kept on the `nais` profile. The page and `GET /api/usage` quote other people's
 * chat, so both are on `AUDITED_COLLECTION_PATHS`. Neither carries an id or a
 * link that leads from a rated answer to its thread or its person.
 */
export function registerUsageRoutes(app: Hono, config: Config): void {
  app.get("/usage", async (c) => c.html(renderUsagePage(await assembleUsageReport(config), sessionRole(c))));
  app.get("/api/usage", async (c) => c.json(await assembleUsageReport(config)));
}
