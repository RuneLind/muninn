/** The plan statuses a run sweeps, the Status list shows and the write route takes. The one definition, in a
 *  module that imports nothing, so the client bundle (`wiki-status-tab.ts`) takes it without server code. */
export const OPEN_PLAN_STATUSES: ReadonlySet<string> = new Set(["proposed", "ready", "in-flight", "blocked"]);
