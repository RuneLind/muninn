/**
 * The work map's two shapes: what the organize model returns (`WorkMapAnswer`)
 * and what `.work-map.json` holds (`WorkMap`), the second read by P2–P4.
 *
 * Effort ids are plain strings in the answer schema, so one odd id cannot
 * reject a night's run; `normalize.ts` slugifies them and drops what is still
 * invalid. The stored schema holds only ids that pass {@link EFFORT_ID_RE}.
 *
 * One tolerance rule for the whole answer (enumerated by `schema-state.test.ts`):
 * - an OPTIONAL field of the wrong type reads as its default: `""` for prose,
 *   `[]` for a list, `0` for confidence, absent for a reference;
 * - a member failing a REQUIRED field is dropped alone. Required: an effort's
 *   id, name, state and `pages` array; a page's id and role; a needs-you
 *   item's title and kind; a theme's name; a related entry's id;
 * - an effort id given as a JSON number (effort, related, theme member) reads
 *   as its string form;
 * - the night rejects only when `efforts` is not an array, or is non-empty
 *   with no valid member. `efforts: []` is accepted.
 * A page a dropped member named still reaches loose: `normalize.ts` puts every
 * active page in no effort into loose.
 *
 * An effort's `proposedName` and `proposedWhy` (plan `muninn-wiki-effort-names`,
 * P1) are optional strings: a name the run suggests beside the current one, and
 * why. `normalize.ts` drops a proposal with no name or equal to the effort's name.
 * P2 stores the authored-name fields (`authoredName` … `formerNames`) on the
 * stored effort only; the model never writes them.
 *
 * A needs-you item's `due` (a day, `YYYY-MM-DD`) and `waits` (who or what waits
 * on the owner) are optional (status-loop PR 4): absent in a map written before
 * them, and a `due` that is not a real calendar day reads as absent.
 */

import { z } from "zod";

import { EFFORT_ID_RE } from "./ids.ts";
export { EFFORT_ID_RE };

export const NEEDS_YOU_KINDS = ["decision", "blocked", "followup", "resume", "stale", "drift", "verify"] as const;
export const EFFORT_STATES = ["active", "cooling", "quiet", "shipped", "blocked", "proposed"] as const;
export const PAGE_ROLES = ["plan", "report", "explainer", "prototype", "reference", "followup", "log", "spin-off"] as const;

export type EffortState = (typeof EFFORT_STATES)[number];
export type PageRole = (typeof PAGE_ROLES)[number];

/** Optional on the wire: `null`, a blank or a non-string means "none". */
export const optionalString = z
  .string()
  .nullish()
  .catch(undefined)
  .transform((v) => (v == null || v.trim() === "" ? undefined : v));
/** A calendar day `YYYY-MM-DD` that exists (no `2026-02-30`); anything else reads as absent. */
export function isCalendarDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(v + "T12:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}
/** Optional on the wire: a day, else absent. */
export const optionalDay = optionalString.transform((v) => (v !== undefined && isCalendarDay(v.trim()) ? v.trim() : undefined));
/** Prose a model may omit, null or mistype: reads as "". */
export const prose = z.string().nullish().catch("").transform((v) => v ?? "");

/** The members of `arr` that pass `item`; the rest are dropped. */
export function validMembers<T extends z.ZodTypeAny>(item: T, arr: unknown[]): z.output<T>[] {
  return arr.flatMap((m) => {
    const r = item.safeParse(m);
    return r.success ? [r.data as z.output<T>] : [];
  });
}
/** A required string id that also takes a JSON number. */
export const effortRef = z.union([z.string(), z.number().transform(String)]);
/** A required array whose odd members are dropped. */
export const members = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).transform((arr) => validMembers(item, arr)) as unknown as z.ZodType<z.output<T>[], z.input<T>[]>;
/** An optional list: absent or not an array reads as empty; odd members are dropped. */
export const list = <T extends z.ZodTypeAny>(item: T) =>
  z
    .array(z.unknown())
    .nullish()
    .catch(undefined)
    .transform((v) => validMembers(item, v ?? [])) as unknown as z.ZodType<z.output<T>[], z.input<T>[] | null | undefined>;

const answerPage = z.object({
  id: z.string(),
  role: z.enum(PAGE_ROLES),
  derivedFrom: optionalString,
});

const answerRelated = z.object({ id: effortRef, why: prose });

/** Required: what the map cannot work without (id, name, state, pages). */
const answerEffort = z.object({
  id: effortRef,
  name: z.string(),
  aliases: list(z.string()),
  oneLine: prose,
  state: z.enum(EFFORT_STATES),
  parent: optionalString,
  pages: members(answerPage),
  why: prose,
  confidence: z.number().nullish().catch(0).transform((v) => v ?? 0),
  next: prose,
  related: list(answerRelated),
  /** A new name the run suggests when the scope moved; never instead of `name`. */
  proposedName: optionalString,
  /** One sentence: why the name no longer fits. */
  proposedWhy: optionalString,
});

const answerNeedsYou = z.object({
  title: z.string(),
  kind: z.enum(NEEDS_YOU_KINDS),
  why: prose,
  action: prose,
  pages: list(z.string()),
  effort: optionalString,
  due: optionalDay,
  waits: optionalString,
});

const answerTheme = z.object({ name: z.string(), efforts: list(effortRef) });

/** The organize model's answer, after `extractJson`. Unknown keys (the
 *  prototype's `corrections` and `views`) are stripped. Only `efforts` is
 *  required at the top level; a non-empty `efforts` with no valid member
 *  rejects, so the run keeps the previous map. */
export const workMapAnswerSchema = z.object({
  summary: prose,
  needsYou: list(answerNeedsYou),
  themes: list(answerTheme),
  efforts: z.array(z.unknown()).transform((arr, ctx) => {
    const valid = validMembers(answerEffort, arr);
    if (arr.length > 0 && valid.length === 0) {
      const first = answerEffort.safeParse(arr[0]);
      const issue = first.success ? undefined : first.error.issues[0];
      ctx.addIssue({ code: "custom", message: `no effort matched the schema${issue ? ` (${["efforts", 0, ...issue.path].join(".")}: ${issue.message})` : ""}` });
      return z.NEVER;
    }
    return valid;
  }) as unknown as z.ZodType<z.output<typeof answerEffort>[], z.input<typeof answerEffort>[]>,
  loose: list(z.string()),
});

/** Each level's fields, for the state-space test. */
export const ANSWER_SHAPES = {
  top: workMapAnswerSchema.shape,
  effort: answerEffort.shape,
  page: answerPage.shape,
  related: answerRelated.shape,
  needsYou: answerNeedsYou.shape,
  theme: answerTheme.shape,
};

export type WorkMapAnswer = z.infer<typeof workMapAnswerSchema>;
/** The answer as the model may write it (optional fields absent). */
export type WorkMapAnswerInput = z.input<typeof workMapAnswerSchema>;

export const effortId = z.string().regex(EFFORT_ID_RE);

const dailyActivity = z.object({
  /** `YYYY-MM-DD`, Europe/Oslo. */
  day: z.string(),
  /** Distinct commits that touched the effort's pages that day. */
  commits: z.number().int().nonnegative(),
  /** Distinct sessions on the effort's pages that day, by session id (an
   *  event with no session id counts alone; inside the sessions window only). */
  sessions: z.number().int().nonnegative(),
});

const storedEffort = z.object({
  id: effortId,
  name: z.string(),
  aliases: z.array(z.string()),
  oneLine: z.string(),
  state: z.enum(EFFORT_STATES),
  parent: effortId.optional(),
  pages: z.array(z.object({ id: z.string(), role: z.enum(PAGE_ROLES), derivedFrom: z.string().optional() })),
  why: z.string(),
  confidence: z.number(),
  next: z.string(),
  related: z.array(z.object({ id: effortId, why: z.string() })),
  daily: z.array(dailyActivity),
  /** The run's suggested name (effort-names P1); absent when it proposed none. */
  proposedName: z.string().optional(),
  /** Why, with `⟦relPath⟧` markers; absent when the model gave none. */
  proposedWhy: z.string().optional(),
  // ── An authored name (effort-names P2): present only on an effort whose head
  // page carries `effort_label:`, all cleared together when the label goes.
  /** The label the run saw on the head page. */
  authoredName: z.string().optional(),
  /** The `effort_label_declined:` value the run saw beside it. */
  authoredDeclined: z.string().optional(),
  /** The head page's relPath the run saw: a label on this page that moved to
   *  another effort stays this effort's name. */
  authoredHead: z.string().optional(),
  /** The growth baseline: the effort's pages, plus every page declaring it,
   *  at the run that first saw the current label or declined value. */
  authoredPages: z.array(z.string()).optional(),
  /** When that run started. */
  authoredAtMs: z.number().optional(),
  /** Pages added on that run's UTC day before it: not growth. */
  authoredDayPages: z.array(z.string()).optional(),
  /** Names this effort had before a Rename, newest first, at most 3; joined to
   *  `aliases` on every run. Kept when the label goes. */
  formerNames: z.array(z.string()).optional(),
});

const retiredEffort = z.object({
  id: effortId,
  name: z.string(),
  /** Newest `gitTouchedMs` or `workedMs` among the pages declaring it; 0 when none has one. */
  lastActive: z.number(),
});

const metadataFilter = z.union([
  z.object({ degraded: z.literal(false) }),
  z.object({ degraded: z.literal(true), reason: z.literal("budget") }),
  z.object({ degraded: z.literal(true), reason: z.literal("steps"), pages: z.number() }),
]);

/** What the run covered, so the card can say it. */
const coverage = z.object({
  /** The sessions memo's window: threads and session events cover it. */
  sessionsSinceMs: z.number(),
  sessionsAsOfMs: z.number(),
  /** Touch times reach back this many days; worked times are all-time. */
  touchWindowDays: z.number(),
  activePages: z.number(),
  threads: z.number(),
  logEntries: z.number(),
  /** Entries inside the window before the cap; above `logEntries` when capped. */
  logEntriesInWindow: z.number().optional(),
  digestChars: z.number(),
  /** The git walk's metadata-only filter; absent without git. */
  metadataFilter: metadataFilter.optional(),
  /** Plain-language warnings the card shows (a degraded walk, a sharp drop in
   *  active pages against the previous run). */
  warnings: z.array(z.string()),
});

export const WORK_MAP_VERSION = 1;

/** `.work-map.json` at the wiki root. */
export const workMapSchema = z.object({
  version: z.literal(WORK_MAP_VERSION),
  wiki: z.string(),
  /** When the run started (its inputs are at least this new). */
  runAtMs: z.number(),
  model: z.string(),
  coverage,
  summary: z.string(),
  needsYou: z.array(
    z.object({
      title: z.string(),
      kind: z.enum(NEEDS_YOU_KINDS),
      why: z.string(),
      action: z.string(),
      pages: z.array(z.string()),
      effort: effortId.optional(),
      /** `YYYY-MM-DD`: the deadline the evidence states (PR 4); absent in older maps. */
      due: z.string().optional(),
      /** Who or what waits on the owner, as the evidence names it (PR 4). */
      waits: z.string().optional(),
    }),
  ),
  themes: z.array(z.object({ name: z.string(), efforts: z.array(effortId) })),
  efforts: z.array(storedEffort),
  /** Declared efforts (P6) with no pages tonight: (previous `efforts` ∪
   *  previous `retired`) ∩ declared slugs, minus tonight's `efforts`. Optional,
   *  so a map written before P6 still parses. */
  retired: z.array(retiredEffort).optional(),
  loose: z.array(z.string()),
  usage: z
    .object({
      costUsd: z.number().optional(),
      durationMs: z.number().optional(),
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
    })
    .optional(),
});

export type WorkMap = z.infer<typeof workMapSchema>;
export type WorkMapEffort = WorkMap["efforts"][number];
export type WorkMapCoverage = WorkMap["coverage"];
export type WorkMapDaily = z.infer<typeof dailyActivity>;
export type WorkMapRetired = z.infer<typeof retiredEffort>;

/** Parse stored JSON text; null on any mismatch. */
export function parseWorkMap(text: string): WorkMap | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = workMapSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
