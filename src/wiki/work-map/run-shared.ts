/**
 * The halves of an organize run the kinds share: the `Built` result every
 * kind's builder returns to the write tail, and, for the two kinds that call
 * a model (`work`, `themes`), the model call with its JSON parse and the
 * stored usage. Here rather than in `run.ts` so the themes and areas builders
 * import no runtime value from `run.ts`.
 */

import { ModelTimeoutError } from "../../ai/connectors/openai-compat-errors.ts";
import { extractJson } from "../../utils/json-extract.ts";
import { sleptThroughText, watchBudget } from "../../utils/slept.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { ModelReply, RunOutcomes, WorkMapRunDeps, WorkMapRunResult } from "./run.ts";
import type { WorkMap } from "./schema.ts";
import type { ThemeMap } from "./theme-schema.ts";
import type { AreasMap } from "./areas-schema.ts";
import type { WorkMapWriteOptions } from "./write.ts";
import type { EffortsListingPage } from "./efforts-file.ts";

/** The model call's own budget. The prototype measured 93 s on mimir's digest. */
export const WORK_MAP_TIMEOUT_MS = 300_000;

/** The call's own timeout, also when some of the answer had arrived first. */
export const timedOut = (err: unknown): boolean => err instanceof ModelTimeoutError || (err instanceof Error && err.cause instanceof ModelTimeoutError);

/** What a kind's builder hands the shared write tail. */
export interface BuiltMap {
  map: WorkMap | ThemeMap | AreasMap;
  commitMessage: string;
  /** The work kind's map again: its write carries the earlier list's nightly
   *  change (`writeWorkMapFile`). A themes or an areas run sets none. */
  tonight?: WorkMap;
  /** The index the run was built from and its clock, for the placing rule. */
  placing?: WorkMapWriteOptions["placing"];
  /** The work kind's listing, with worked times, for the days of the pod's
   *  effort file (`writeEffortsFile`). A themes or an areas run sets none, and
   *  its write removes that file. */
  effortsPages?: readonly EffortsListingPage[];
  logDone: () => void;
  /** Built with no model call (the areas kind): a write that does not land
   *  records `refused`, so it never counts toward the model-failure gate. */
  modelFree?: true;
}

export type Built = BuiltMap | { result: WorkMapRunResult };

/** The model call and its JSON. Marks `progress.modelCalled` before the call,
 *  so a throw after it records `failed`; a timeout the machine slept through is marked `slept`. */
export async function callWorkMapModel(
  entry: WikiRegistryEntry,
  deps: WorkMapRunDeps,
  prompt: string,
  systemPrompt: string,
  signal: AbortSignal | undefined,
  { fail }: RunOutcomes,
  progress: { modelCalled: boolean },
): Promise<{ reply: ModelReply; raw: unknown } | { result: WorkMapRunResult }> {
  if (signal?.aborted) return { result: { outcome: "aborted" } };
  let reply: ModelReply;
  progress.modelCalled = true;
  const budget = watchBudget(WORK_MAP_TIMEOUT_MS, deps.clocks);
  try {
    reply = await deps.model({
      wiki: entry.name,
      prompt,
      systemPrompt,
      model: deps.config.workMapModel,
      ...(deps.config.workMapEffort ? { effort: deps.config.workMapEffort } : {}),
    });
  } catch (err) {
    if (signal?.aborted) return { result: { outcome: "aborted" } };
    const reason = `the model call failed: ${err instanceof Error ? err.message : String(err)}`;
    const slept = timedOut(err) ? budget() : null;
    return { result: slept ? await fail(`${reason} (${sleptThroughText(slept.awakeMs, WORK_MAP_TIMEOUT_MS)})`, true) : await fail(reason) };
  }
  if (signal?.aborted) return { result: { outcome: "aborted" } };
  try {
    return { reply, raw: extractJson<unknown>(reply.text) };
  } catch {
    return { result: await fail(`the answer was not JSON (${reply.text.length} chars)`) };
  }
}

/** The model call's usage, as the work and themes kinds store it. */
export function usageOf(reply: ModelReply): NonNullable<WorkMap["usage"]> {
  return {
    ...(reply.costUsd !== undefined ? { costUsd: reply.costUsd } : {}),
    ...(reply.durationMs !== undefined ? { durationMs: reply.durationMs } : {}),
    ...(reply.inputTokens !== undefined ? { inputTokens: reply.inputTokens } : {}),
    ...(reply.outputTokens !== undefined ? { outputTokens: reply.outputTokens } : {}),
  };
}
