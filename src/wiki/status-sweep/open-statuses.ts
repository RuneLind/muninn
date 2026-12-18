/** The plan statuses a run sweeps, the Status list shows and the write route takes. The one definition, in a
 *  module that imports nothing, so the client bundle (`wiki-status-tab.ts`) takes it without server code. */
export const OPEN_PLAN_STATUSES: ReadonlySet<string> = new Set(["proposed", "ready", "in-flight", "blocked"]);
/** The statuses «Close the plan?» and «Jira task done» can hold for (`verdicts.ts`); the Respond queue reads it for a row whose status a write changed. */
export const CLOSABLE_PLAN_STATUSES: ReadonlySet<string> = new Set(["in-flight", "blocked", "ready"]);
