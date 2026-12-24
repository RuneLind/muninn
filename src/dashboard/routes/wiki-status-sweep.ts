/**
 * The status run's routes (`src/wiki/status-sweep/`), in the `wiki` tool
 * group, so `MUNINN_PROFILE=nais` drops them with the rest of the
 * filesystem-bound wiki surface.
 *
 *  - `GET /api/wiki/status-sweep?wiki=` — `{ wiki, configured, off?, state,
 *    result, running?, busyWith? }`: whether both variables are set, why no
 *    run may start here (absent when one may), the run state and the stored
 *    sweep JSON (null when there is none). `running` (`{wiki, startedAt}`) is
 *    present only while THIS wiki's run is in flight; `busyWith` names the
 *    other wiki whose run is in flight, which a POST for this one would meet
 *    with 409. A run in flight in another process on this machine counts too
 *    (the run-spacing rule, `spacing.ts`). At most one of the two is present.
 *    File reads and `kill(…, 0)` probes: no spawn, no write, no GitHub.
 *  - `POST /api/wiki/status-sweep/run?wiki=[&force=1]` — starts a run and
 *    answers 202 at once (a run takes minutes). The checks, in order: a JSON
 *    request (415), the readonly instance (403), the wiki (400/404), a readonly
 *    root (403 `{error, readonly: true}`), the off gates and the list (403),
 *    then the run-spacing rule (`spacing.ts`): a run in flight (202 joined for
 *    this wiki's run in this process; 409 for another wiki's, or any run of
 *    another process) and a 10-minute cooldown after the wiki's last start
 *    (429, a start in the future counted from when it was first seen) unless
 *    `force=1`. A 202 means
 *    the run is in flight, not that its child has started: the child starts
 *    no sooner than `STATUS_SWEEP_RUN_GAP_MS` (60 s) after the last child
 *    ended, so it may start up to 60 s after the 202. The run is in flight
 *    through that gap, so another wiki's POST gets 409 during it.
 */

import type { Context, Hono } from "hono";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { isReadonlyWikiRoot, wikiNoEgressReason } from "../../wiki/readonly.ts";
import { resolveWikiRequest } from "../../wiki/registry.ts";
import { statusSweepDepsFor } from "../../wiki/status-sweep/loop.ts";
import { decideStatusSweepRequest, startStatusSweepRun, statusSweepInFlight, statusSweepRunnable, type StatusSweepDeps } from "../../wiki/status-sweep/run.ts";

export { STATUS_SWEEP_RUN_COOLDOWN_MS } from "../../wiki/status-sweep/spacing.ts";
import { requireJsonRequest } from "./json-request.ts";
import { readonlyRefusal } from "./route-utils.ts";

const log = getLog("dashboard", "wiki-status-sweep");

function resolve(c: Context, deps: StatusSweepDeps) {
  return resolveWikiRequest([...deps.registry()], c.req.query("wiki"), c.req.query("bot"), undefined).entry;
}

export function registerWikiStatusSweepRoutes(app: Hono, config: Config, depsFor: () => StatusSweepDeps = () => statusSweepDepsFor(config)): void {
  app.get("/api/wiki/status-sweep", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const configured = !!deps.config.bin && deps.config.wikis.length > 0;
    const gate = statusSweepRunnable(entry.name, deps);
    // Who runs now: the spacing rule's answer to a forced Run now, which only decides.
    const d = await decideStatusSweepRequest({ kind: "run-now", wiki: entry.name, force: true }, deps);
    const running = d.verdict === "join" ? statusSweepInFlight() : d.verdict === "busy" ? d.running : null;
    const { state, fault } = await deps.store.readWithFault(entry.name);
    const mine = !!running && running.wiki.toLowerCase() === entry.name.toLowerCase();
    return c.json({
      wiki: entry.name,
      configured,
      ...(gate.ok ? {} : { off: gate.reason }),
      state,
      ...(fault ? { stateFault: fault } : {}),
      result: await deps.store.readResult(entry.name),
      ...(running && mine ? { running } : {}),
      ...(running && !mine ? { busyWith: running.wiki } : {}),
    });
  });

  app.post("/api/wiki/status-sweep/run", async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const readonly = readonlyRefusal(c, log);
    if (readonly) return readonly;
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    if ((deps.isReadonlyRoot ?? isReadonlyWikiRoot)(entry.root)) {
      log.info("Read-only wiki {wiki} refused POST /api/wiki/status-sweep/run", { wiki: entry.name });
      return c.json({ error: wikiNoEgressReason(entry.name, entry.root), readonly: true }, 403);
    }
    const gate = statusSweepRunnable(entry.name, deps);
    if (!gate.ok) return c.json({ error: gate.reason, off: true }, 403);
    const d = await decideStatusSweepRequest({ kind: "run-now", wiki: entry.name, force: c.req.query("force") === "1" }, deps);
    if (d.verdict === "busy") return c.json({ error: `a status run for ${d.running.wiki} is in flight`, running: d.running }, 409);
    if (d.verdict === "cooldown") {
      return c.json({ error: "a status run started less than 10 minutes ago", lastStartedAt: d.lastStartedAt, retryAfterMs: d.retryAfterMs }, 429);
    }
    // "join" and "start" both go through the single flight, which joins or starts.
    const started = startStatusSweepRun(entry.name, deps);
    if ("busy" in started) return c.json({ error: `a status run for ${started.busy.wiki} is in flight`, running: started.busy }, 409);
    started.flight.promise.catch(() => {});
    return c.json({ joined: started.joined, startedAt: started.flight.startedAt }, 202);
  });
}

