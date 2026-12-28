/**
 * What role `user` is told by the chat's routes and socket: only what their page uses. It has no panel
 * for the machinery behind an answer. Everybody else, also where nobody logs in, is told all of it.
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

/** A research run as its card shows it. The rest is the Agents panel's. */
export const devRunFor = (role: Role, { run, handoffs }: { run: DevRun; handoffs: DevRunHandoff[] }) => ({
  run: told(role, run, "analysisTraceId"),
  handoffs: handoffs.map((h) => told(role, h, "correlationToken", "lastMessage")),
});
