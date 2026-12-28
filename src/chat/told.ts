/**
 * What role `user` is told by the chat's routes and socket. Their page has no panel for the machinery
 * behind an answer, so what only that panel shows is left out; ids and times that nothing there reads
 * can still come along. Everybody else, also where nobody logs in, is told all of it.
 */
import type { AuthRole } from "../auth/role.ts";
import type { DevRun, DevRunHandoff } from "../db/dev-runs.ts";

type Role = AuthRole | null | undefined;

export const hasPanels = (role: Role): boolean => role !== "user";

/** `value`, without the named fields for role `user`. */
export function told<T extends object, K extends keyof T>(role: Role, value: T, ...details: K[]): Omit<T, K> {
  if (hasPanels(role)) return value;
  const rest = { ...value };
  for (const key of details) delete rest[key];
  return rest;
}

/** A saved report or spec: the trace is the benchmark's, and stands in the front matter only. */
export const savedFor = (role: Role, content: string): string =>
  hasPanels(role) ? content : content.replace(/^---\n[\s\S]*?\n---/, (front) => front.replace(/\nanalysis_trace_id:.*/g, ""));

/** A research run for its card: its state, `specPath`, `reengageCount` and the ids, and who works on it. */
export const devRunFor = (role: Role, { run, handoffs }: { run: DevRun; handoffs: DevRunHandoff[] }) => ({
  run: told(role, run, "analysisTraceId", "workplanPath", "e2eSpecPath"),
  handoffs: handoffs.map((h) => told(role, h, "correlationToken", "lastMessage", "peerId")),
});
