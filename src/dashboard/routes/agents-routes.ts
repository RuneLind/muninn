import type { Hono } from "hono";
import { renderAgentsPage } from "../views/agents-page.ts";
import {
  assembleAgentsOverview,
  DEFAULT_AGENTS_OVERVIEW_DEPS,
  type AgentsOverviewDeps,
} from "../agents-overview.ts";
import { assembleAgentsLedger, LEDGER_DAYS } from "../agents-ledger.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";

const log = getLog("dashboard", "agents");

/**
 * `/agents` live-agent dashboard + `GET /api/agents/overview` (JSON). The page
 * renders a server shell; the client subscribes to the `agent_runs` SSE event
 * (on the shared `/api/events` stream) for the live zone and fetches the
 * overview for up-next + recent. An IDLE page (no run starting or finishing)
 * refreshes on four triggers, none of which existed before: a visible-only 30 s
 * poll, the tab becoming visible (sharing the poll's floor), an SSE RECONNECT,
 * and one short retry per failure streak. A stream that closed for good — a
 * non-200, which EventSource never retries — ends the LIVE zone only; the poll
 * stops for the overview's OWN 401/403 and nothing else. `deps` stays
 * injectable for the overview test.
 */
export function registerAgentsRoutes(
  app: Hono,
  deps: AgentsOverviewDeps = DEFAULT_AGENTS_OVERVIEW_DEPS,
): void {
  app.get("/agents", async (c) => {
    return c.html(await renderAgentsPage());
  });

  app.get("/api/agents/overview", async (c) => {
    const overview = await assembleAgentsOverview(deps);
    return c.json(overview);
  });

  // The ledger at the bottom of the page: read when it is opened, never by the overview's poll.
  app.get("/api/agents/ledger", async (c) => {
    const days = LEDGER_DAYS.find((d) => String(d) === (c.req.query("days") ?? "14"));
    if (!days) return c.json({ error: `days must be one of ${LEDGER_DAYS.join(", ")}` }, 400);
    try {
      return c.json(await assembleAgentsLedger(days));
    } catch (err) {
      log.error("Agents ledger failed: {error}", { error: loggedError(err) });
      return c.json({ error: "The ledger could not be read" }, 500);
    }
  });
}
