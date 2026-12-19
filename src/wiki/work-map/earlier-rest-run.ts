/**
 * `--run` of `scripts/work-map-earlier-rest.ts`: one paid model call over the
 * pages no effort holds, its answer written as a preview (plan
 * `muninn-wiki-rail-tabs`, «One organizer run over the rest»).
 *
 * Everything that can refuse does so before the call. The raw answer is saved
 * before it is parsed, with the ids the model was shown, so a saved answer is
 * worked through again ({@link parseSavedRest}, `--answer`) at no cost.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { WikiListing } from "../core/wiki-filter.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { WikiIndex } from "../store.ts";
import { readEarlierList, readFileState } from "./earlier.ts";
import { EARLIER_PREVIEW_FILE, previewAdditions, readPreview, serializePreview, type PreviewAdditions } from "./earlier-preview.ts";
import {
  buildRestPrompt,
  nothingToAdd,
  parseRestAnswer,
  previewFromAnswer,
  REST_PROMPT_MAX,
  REST_SYSTEM_PROMPT,
  restPromptChars,
  selectRest,
  type HeldPages,
  type LeftOutPage,
  type RestLeftovers,
  type RestPrompt,
  type RestWiki,
} from "./earlier-rest.ts";
import { WORK_MAP_INPUT_TIMEOUT_MS, type WarmInputDeps } from "./inputs.ts";
import { readMapFile } from "./map-file.ts";
import { workMapOrganizable, type ModelReply, type ModelRequest, type WorkMapRunDeps } from "./run.ts";
import { WORK_MAP_STATE_DIR } from "./state.ts";
import { WORK_MAP_FILE, writePreviewFile } from "./write.ts";

/** The call's own limit. The input is larger than any nightly one, whose limit
 *  is 5 minutes (`WORK_MAP_TIMEOUT_MS`). */
export const REST_TIMEOUT_MS = 600_000;
/** Where the raw answers are kept, outside the wiki. */
export const REST_ANSWER_DIR = path.join(WORK_MAP_STATE_DIR, "rest");

const savedSchema = z.object({
  wiki: z.string(),
  at: z.number(),
  model: z.string(),
  costUsd: z.number().optional(),
  shown: z.object({ pages: z.record(z.string(), z.string()), efforts: z.array(z.string()) }),
  text: z.string(),
});
export type SavedRest = z.infer<typeof savedSchema>;

/** An `--answer` file; throws on another shape. */
export function parseSavedRest(text: string): SavedRest {
  const parsed = savedSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error("not a saved answer (needs wiki, at, model, shown and text)");
  return parsed.data;
}

/** The rail's own answer to which effort holds a page (`railEarlierOf`), handed
 *  in: it lives in the dashboard, a layer above this file. */
export type HeldBy = (w: { map: RestWiki["map"]; list: RestWiki["list"]; pages: readonly WikiListing[]; now: number }) => HeldPages;

export interface RestInput extends RestWiki {
  ask: RestPrompt;
  asked: number;
  leftOut: LeftOutPage[];
  /** claude-usage's worked times are in the index. */
  worked: boolean;
}

type Refused = { ok: false; reason: string };

/** What both `--run` and the free mode read. Writes nothing. */
export async function gatherRest(wiki: string, root: string, deps: { now: number; inputs: WarmInputDeps; heldBy: HeldBy }): Promise<{ ok: true; input: RestInput } | Refused> {
  const marked = await markedList(root);
  if (!marked.ok) return marked;
  const { now, inputs } = deps;
  const ledger = inputs.urlConfigured ? await inputs.ledger(root, WORK_MAP_INPUT_TIMEOUT_MS) : null;
  const index: WikiIndex | null = await inputs.rebuildIndex(root);
  if (!index) return { ok: false, reason: `the wiki index of ${root} could not be built` };
  const { map, list } = marked;
  const held = deps.heldBy({ map, list, pages: index.pages as unknown as WikiListing[], now });
  const { ask, leftOut } = selectRest(index.pages, held, map.runAtMs, now);
  const w: RestWiki = { wiki, map, list, index, now };
  const prompt = await buildRestPrompt(w, ask, held, async (rel) => {
    const file = await readFileState(path.join(root, rel));
    return file.kind === "text" ? file.text : null;
  });
  return { ok: true, input: { ...w, ask: prompt, asked: ask.length, leftOut, worked: !!ledger?.ok && !!index.workedCoverage } };
}

/** The map and the list, once the series script has marked the list: without
 *  the mark a series' pages would be in the input. */
async function markedList(root: string): Promise<{ ok: true; map: RestWiki["map"]; list: RestWiki["list"] } | Refused> {
  const file = await readFileState(path.join(root, WORK_MAP_FILE));
  const stored = file.kind === "text" ? readMapFile(file.text) : null;
  if (stored?.kind !== "work") return { ok: false, reason: `${path.join(root, WORK_MAP_FILE)} is not a readable work map` };
  const list = await readEarlierList(root);
  if (!list.ok) return list;
  if (!list.list.placed) return { ok: false, reason: "the earlier list has no mark: apply scripts/work-map-earlier-series.ts first" };
  return { ok: true, map: stored.map, list: list.list };
}

export interface RestRunDeps extends Pick<WorkMapRunDeps, "config" | "registry" | "isReadonly" | "isReadonlyRoot"> {
  now: () => number;
  inputs: WarmInputDeps;
  heldBy: HeldBy;
  /** The paid call. Never reached with `answer`. */
  model: (req: ModelRequest) => Promise<ModelReply>;
  /** Default {@link REST_ANSWER_DIR}. */
  answerDir?: string;
}

export type RestRunResult =
  | { ok: true; additions: PreviewAdditions; left: RestLeftovers; input: RestInput; answerFile: string; costUsd?: number; written: true }
  /** `nothing`: why it adds nothing, so no preview was written. `removed`: the
   *  one it was to replace is gone. */
  | { ok: true; additions: PreviewAdditions; left: RestLeftovers; input: RestInput; answerFile: string; costUsd?: number; written: false; nothing: string; removed: boolean }
  | { ok: false; reason: string; answerFile?: string };

/**
 * One run. `answer` is a saved one, worked through again with no model call;
 * `replace` writes over a preview that exists.
 */
export async function runRest(wiki: string, deps: RestRunDeps, opts: { replace?: boolean; answer?: { file: string; saved: SavedRest } } = {}): Promise<RestRunResult> {
  const org = workMapOrganizable(wiki, deps);
  if (!org.ok) return org;
  const entry: WikiRegistryEntry = org.entry;
  const { root } = entry;
  if (opts.answer && opts.answer.saved.wiki.toLowerCase() !== entry.name.toLowerCase()) {
    return { ok: false, reason: `the saved answer is about ${opts.answer.saved.wiki}, not ${entry.name}` };
  }
  if (!opts.replace && (await readPreview(root)).kind !== "none") {
    return { ok: false, reason: `${EARLIER_PREVIEW_FILE} exists and may have been edited: apply it, delete it, or pass --replace` };
  }
  const gathered = await gatherRest(entry.name, root, { now: deps.now(), inputs: deps.inputs, heldBy: deps.heldBy });
  if (!gathered.ok) return gathered;
  const { input } = gathered;

  let saved: SavedRest;
  let answerFile: string;
  if (opts.answer) ({ saved, file: answerFile } = opts.answer);
  else {
    if (!input.worked) return { ok: false, reason: "claude-usage gave no worked times, and the prompt and «newer than the map» read them" };
    if (!input.asked) return { ok: false, reason: "there is no page to ask about" };
    const chars = restPromptChars(input.ask);
    if (chars > REST_PROMPT_MAX) return { ok: false, reason: `the prompt is ${chars} characters, over the limit of ${REST_PROMPT_MAX}` };
    // A folder that cannot be made is found out before the call is paid.
    const dir = deps.answerDir ?? REST_ANSWER_DIR;
    await mkdir(dir, { recursive: true });
    const { workMapModel, workMapEffort } = deps.config;
    const reply = await deps.model({ wiki: entry.name, prompt: input.ask.text, systemPrompt: REST_SYSTEM_PROMPT, model: workMapModel, ...(workMapEffort ? { effort: workMapEffort } : {}) });
    saved = { wiki: entry.name, at: input.now, model: reply.model ?? workMapModel, ...(reply.costUsd !== undefined ? { costUsd: reply.costUsd } : {}), shown: input.ask.shown, text: reply.text };
    answerFile = path.join(dir, `${entry.name.toLowerCase().replace(/[^a-z0-9._-]/g, "_")}-${new Date(input.now).toISOString().replace(/[:.]/g, "-")}.json`);
    try {
      await writeFile(answerFile, `${JSON.stringify(saved, null, 1)}\n`);
    } catch (err) {
      return { ok: false, reason: `the answer could not be saved (${err instanceof Error ? err.message : String(err)}). It is:\n${JSON.stringify(saved)}` };
    }
  }

  const parsed = parseRestAnswer(saved.text);
  if (!parsed.ok) return { ...parsed, answerFile };
  const { preview, left } = previewFromAnswer(parsed.answer, saved.shown, input, { runAtMs: saved.at, model: saved.model, ...(saved.costUsd !== undefined ? { costUsd: saved.costUsd } : {}) });
  const additions = previewAdditions(input.list, input.map, preview);
  const done = { ok: true as const, additions, left, input, answerFile, ...(saved.costUsd !== undefined ? { costUsd: saved.costUsd } : {}) };
  // A preview that adds nothing would only stand in the way of the next run. The
  // one `replace` names goes all the same: left there, it would read as this answer.
  const nothing = !additions.efforts.length;
  if (nothing && !opts.replace) return { ...done, written: false, nothing: nothingToAdd(additions), removed: false };
  const wrote = await writePreviewFile({
    wikiDir: root,
    content: nothing ? null : serializePreview(preview),
    ...(opts.replace ? { replace: true } : {}),
    ...(deps.isReadonly ? { isReadonly: deps.isReadonly } : {}),
    ...(deps.isReadonlyRoot ? { isReadonlyRoot: deps.isReadonlyRoot } : {}),
  });
  if (nothing && (wrote.outcome === "written" || wrote.outcome === "noop")) return { ...done, written: false, nothing: nothingToAdd(additions), removed: wrote.outcome === "written" };
  if (wrote.outcome !== "written") return { ok: false, reason: `the preview was not ${nothing ? "taken away" : "written"}${"reason" in wrote ? `: ${wrote.reason}` : ""}`, answerFile };
  return { ...done, written: true };
}
