/**
 * `.work-map.json` for an `areas` wiki (plan `muninn-fag-wiki-areas`, P3, D5):
 * a third stored kind beside `work` and `themes`, written by a rule-only run
 * (`areas-run.ts`, no model call). It stores relPaths, effort ids and the work
 * wiki's name, never an href or the fag wiki's own name (the pod registers both
 * wikis under other names or not at all), and every date as UTC
 * `YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DD` (the pod's upload scanner reads Jira's
 * `+HHMM` form as an ID number).
 */

import { z } from "zod";

import { EFFORT_STATES } from "./schema.ts";

export const AREAS_MAP_VERSION = 1;
/** Log entries from this many days before `workWiki.runAtMs` on (no upper end). */
export const AREAS_LOG_WINDOW_DAYS = 45;
/** Jira issues from this many days before `workWiki.runAtMs` on (no upper end); P4's windows filter it. */
export const AREAS_JIRA_WINDOW_DAYS = 60;

const utcStamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const issue = z.object({
  key: z.string(),
  summary: z.string(),
  status: z.string(),
  /** Absent when Jira says `Unassigned` or nothing. */
  assignee: z.string().optional(),
  reporter: z.string().optional(),
  /** Absent when the snapshot gives no readable date (a cited open issue
   *  still lists in `pageJira`, never in a window). */
  updated: utcStamp.optional(),
});

const effort = z.object({
  id: z.string(),
  name: z.string(),
  oneLine: z.string(),
  /** The work map's state, or `retired` for an effort from its `retired`. */
  state: z.union([z.enum(EFFORT_STATES), z.literal("retired")]),
  /** The fag pages the effort reaches, each with how: `sister`, `path`,
   *  `jira:<KEY>` or `log`. */
  pages: z.array(z.object({ relPath: z.string(), via: z.array(z.string()) })),
});

const epic = z.object({
  key: z.string(),
  summary: z.string(),
  status: z.string(),
  /** The efforts sharing a Jira key with the epic or its issues; a «Whole wiki» one never (D6). */
  efforts: z.array(z.string()),
  /** The epic's issues in the window, newest first (an issue's own area may differ). */
  issues: z.array(issue),
});

const logEntry = z.object({
  date: day,
  kind: z.string(),
  title: z.string(),
  pages: z.array(z.string()),
  /** The effort the log join gave the entry. */
  effort: z.string().optional(),
});

const area = z.object({
  id: z.string(),
  name: z.string(),
  pages: z.array(z.string()),
  efforts: z.array(effort),
  epics: z.array(epic),
  /** Issues whose own area this is, in the window, newest first. */
  issues: z.array(issue),
  /** Assignees and reporters of `issues`, newest first, `Unassigned` dropped. */
  people: z.array(z.string()),
  /** Content changes: entries placed here, those a «Whole wiki» effort owns left out. */
  log: z.array(logEntry),
});

export const areasMapSchema = z.object({
  version: z.literal(AREAS_MAP_VERSION),
  kind: z.literal("areas"),
  /** When this areas run ran (its own clock), not the time the windows count back from. */
  runAtMs: z.number(),
  /** Both windows start that many days before `workWiki.runAtMs` and have no
   *  upper end: work dated after the work map's run is kept too. */
  windows: z.object({ logDays: z.number(), jiraDays: z.number() }),
  /** The work wiki's registry name and its map's `runAtMs`, which both
   *  windows count back from: the efforts' content is as of this date. */
  workWiki: z.object({ name: z.string(), runAtMs: z.number() }),
  /** The newest `updated` in the Jira snapshot, UTC; null with no dated issue. */
  snapshotAt: utcStamp.nullable(),
  areas: z.array(area),
  /** D6: the wiki-wide efforts, in the work map's order. */
  wholeWiki: z.array(effort),
  /** Issues in the window that no area fits, newest first (P4b). Absent in a
   *  map written before it: the overview then shows «—» for them. */
  unplaced: z.array(issue).optional(),
  /** Page → every open issue it cites in `sources.jira`, whatever its age. */
  pageJira: z.record(z.string(), z.array(issue)),
  warnings: z.array(z.string()),
});

export type AreasMap = z.infer<typeof areasMapSchema>;
export type AreasArea = AreasMap["areas"][number];
export type AreasEffort = z.infer<typeof effort>;
export type AreasEpic = z.infer<typeof epic>;
export type AreasIssue = z.infer<typeof issue>;
export type AreasLogEntry = z.infer<typeof logEntry>;

/** Parse stored JSON text; null on any mismatch. */
export function parseAreasMap(text: string): AreasMap | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = areasMapSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
