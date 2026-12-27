import type { Hono } from "hono";
import { resolveServingProfile } from "../config.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("dashboard");

/** An error no route caught is printed by Hono as it came. On the shared instance the log says what
 *  kind it was instead; the answers are Hono's own. Elsewhere Hono's handler stays. */
export function logUncaughtRouteErrors(app: Hono): void {
  if (resolveServingProfile() !== "nais") return;
  app.onError((err, c) => {
    if ("getResponse" in err) {
      const res = err.getResponse();
      return c.newResponse(res.body, res);
    }
    log.error("{method} {path} failed: {error}", { method: c.req.method, path: c.req.path, error: loggedError(err) });
    return c.text("Internal Server Error", 500);
  });
}
