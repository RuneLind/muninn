/**
 * The `areas` kind's rules (plan `muninn-fag-wiki-areas`, P3), pure: fag pages,
 * the fag `log.md`, the work wiki's map and pages and the Jira snapshot in, the
 * stored map out. No model call (D3), no I/O; `areas-run.ts` reads the inputs.
 *
 * Ported from the prototype's `build-data.ts` as it is, each kind with its own
 * fallback chain:
 *
 * - a page's area: its `area:` frontmatter, else the first area (configured
 *   order) with one of its tags, else the first whose words its lower-cased
 *   title contains, else the fallback (D4);
 * - an effort reaches a fag page by a `sister:` entry or a fag-wiki path in a
 *   work-wiki page's text (both read by the cross-wiki matcher, D9), by a Jira
 *   key in such a page's frontmatter that a fag page cites, or by a log entry
 *   it owns; its area is the majority of those pages' areas, else its name's
 *   words; a «Whole wiki» id never gets an area (D6);
 * - a log entry joins the effort scoring highest (ties: the effort first in
 *   `efforts`, then `retired`) at `minScore` or more; its area is the majority
 *   of the fag pages it links;
 * - an issue's area is the majority of the areas of the fag pages citing it,
 *   else its summary's words, else its epic summary's words unless that epic is
 *   a catch-all; an epic's is the majority over the pages citing it or its
 *   issues, else its summary's words, and a catch-all epic has none (D7).
 *
 * A majority tie goes to the area first in configured order.
 */

import { resolveCrossWikiPath, resolveTwins, type CrossWikiTarget } from "../cross-wiki.ts";
import { splitFrontmatter } from "../page-text.ts";
import { parseFrontmatter } from "../store.ts";
import { parseIssueUpdated } from "../trackers/jira-lookup.ts";
import { foldText, type AreasConfig } from "./areas-config.ts";
import {
  AREAS_JIRA_WINDOW_DAYS,
  AREAS_LOG_WINDOW_DAYS,
  AREAS_MAP_VERSION,
  type AreasEffort,
  type AreasEpic,
  type AreasIssue,
  type AreasLogEntry,
  type AreasMap,
} from "./areas-schema.ts";
import { daysBackIn, osloCalDay } from "./ids.ts";
import type { WorkMap } from "./schema.ts";

const UNASSIGNED = "Unassigned";

export interface AreasInputs {
  config: AreasConfig;
  /** The areas run's own clock, stored as the map's `runAtMs`. The windows
   *  count Europe/Oslo calendar days back from `workMap.runAtMs`'s day
   *  instead, with no upper end (D14). */
  nowMs: number;
  /** Warnings from reading the inputs (a folder that could not be listed). */
  warnings?: readonly string[];
  /** The area pages, in configured folder order. */
  pages: readonly { relPath: string; text: string }[];
  logText: string | null;
  workMap: WorkMap;
  /** Work-wiki page text by relPath (the pages the efforts list); absent when unreadable. */
  workPages: ReadonlyMap<string, string>;
  /** The Jira snapshot's files' text. */
  jira: readonly string[];
  /** Cross-wiki targets for paths into the fag wiki: the fag wiki only, its
   *  `page` answering for area pages only. */
  targets: readonly CrossWikiTarget[];
}

interface FagPage {
  relPath: string;
  title: string;
  tags: string[];
  area: string | undefined;
  jira: string[];
}

interface Issue {
  key: string;
  summary: string;
  status: string;
  type: string;
  assignee: string;
  reporter: string;
  epic: string;
  epicSummary: string;
  /** NaN when the snapshot gives no readable `updated`: such an issue is in no window. */
  updatedMs: number;
}

/** UTC `YYYY-MM-DDTHH:MM:SSZ`, never Jira's `+HHMM` form. */
export function utcStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function scalar(fm: Record<string, string | string[]>, key: string): string {
  const v = fm[key];
  return typeof v === "string" ? v : "";
}

/**
 * `sources.jira` keys, read by its own line reader (D10: `parseFrontmatter`
 * reads one nesting level and stays so): the lines under a `jira:` child of the
 * top-level `sources:` key, up to the next line at that child's indent or
 * shallower. Every key in them counts, a summary's included, as the prototype
 * read the block.
 */
export function sourcesJiraKeys(markdown: string, keyRe: RegExp): string[] {
  const fm = splitFrontmatter(markdown.replace(/\r\n/g, "\n")).frontmatter;
  if (fm === null) return [];
  const lines = fm.split("\n");
  const indentOf = (l: string) => l.length - l.trimStart().length;
  let inSources = false;
  let block: string[] | null = null;
  let jiraIndent = 0;
  const out: string[] = [];
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = indentOf(line);
    if (block) {
      if (indent > jiraIndent) {
        block.push(line);
        continue;
      }
      out.push(...keysIn(block.join("\n"), keyRe));
      block = null;
    }
    if (indent === 0) {
      inSources = /^sources\s*:\s*$/.test(line);
      continue;
    }
    const m = inSources ? /^(\s+)jira\s*:(.*)$/.exec(line) : null;
    if (m) {
      jiraIndent = m[1]!.length;
      block = [m[2]!];
    }
  }
  if (block) out.push(...keysIn(block.join("\n"), keyRe));
  return [...new Set(out)];
}

function keysIn(text: string, keyRe: RegExp): string[] {
  const flags = keyRe.flags.includes("g") ? keyRe.flags : `${keyRe.flags}g`;
  return [...new Set(text.match(new RegExp(keyRe.source, flags)) ?? [])];
}

const YAML_ESCAPES: Record<string, string> = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b",
  " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\u0085", _: "\u00a0", L: "\u2028", P: "\u2029",
};

/** A YAML scalar's value: a double-quoted one with its escapes decoded, a
 *  single-quoted one with `''` read as `'`, a plain one trimmed. */
function yamlScalar(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (!(v.length >= 2 && v.startsWith('"') && v.endsWith('"'))) return v;
  return v.slice(1, -1).replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[^])/g, (all, e: string) => {
    if (e.length > 1) {
      const cp = Number.parseInt(e.slice(1), 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
    }
    return YAML_ESCAPES[e] ?? all;
  });
}

/**
 * A snapshot file's top-level `key: value` lines, each value as {@link yamlScalar}
 * reads it. Its own reader, not `parseFrontmatter` (D10: that one stays as it
 * is): lines split on `\n` only, so a LINE SEPARATOR (U+2028) in a summary stays
 * in the value, and quoted values are decoded rather than kept with their escapes.
 */
function snapshotFields(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const fm = splitFrontmatter(text.replace(/\r\n/g, "\n")).frontmatter;
  if (fm === null) return out;
  for (const line of fm.split("\n")) {
    const m = /^([A-Za-z_][\w-]*):[ \t]*([^]*)$/.exec(line);
    if (m) out.set(m[1]!, yamlScalar(m[2]!));
  }
  return out;
}

/** One snapshot file's issue, or null without an `issue_key`. */
function parseIssue(text: string): Issue | null {
  const f = snapshotFields(text);
  const field = (k: string) => f.get(k) ?? "";
  const key = field("issue_key");
  if (!key) return null;
  return {
    key,
    summary: field("summary"),
    status: field("status"),
    type: field("issue_type"),
    assignee: field("assignee"),
    reporter: field("reporter"),
    epic: field("epic_link"),
    epicSummary: field("epic_summary"),
    updatedMs: parseIssueUpdated(field("updated")) ?? Number.NaN,
  };
}

function storedIssue(i: Issue): AreasIssue {
  const person = (s: string) => (s && s !== UNASSIGNED ? s : undefined);
  const assignee = person(i.assignee);
  const reporter = person(i.reporter);
  return {
    key: i.key,
    summary: i.summary,
    status: i.status,
    ...(assignee ? { assignee } : {}),
    ...(reporter ? { reporter } : {}),
    ...(Number.isFinite(i.updatedMs) ? { updated: utcStamp(i.updatedMs) } : {}),
  };
}

// Path tokens: a fag-wiki path ends at the first `.md`/`.mdx` that names a page,
// before any of PATH_END. It starts after the last PATH_DELIM before its root,
// minus a leading `file://`. Every other character (`:` `@` `+` `%` `&` `#` `_`)
// stays in the token, so the matcher's own rule decides (D9: the spelling at
// the token's start or after a `/`): `x:root/` and `_root/` never match, and a
// root written in full that holds such a character still does.
const PATH_END = /[)\]\n`"|]/;
const PATH_DELIM = /[\s"'`()[\]{}<>*,;=|]/u;
const FILE_SCHEME = "file://";

/** Every fag page a work-wiki page's text names by path, through the matcher. */
export function fagPathsIn(text: string, targets: readonly CrossWikiTarget[]): string[] {
  const t = text.normalize("NFC").replace(/\\/g, "/");
  const out = new Set<string>();
  for (const target of targets) {
    for (const spelling of target.spellings) {
      const needle = `${spelling}/`;
      for (let at = t.indexOf(needle); at !== -1; at = t.indexOf(needle, at + 1)) {
        let start = at;
        while (start > 0 && !PATH_DELIM.test(t[start - 1]!)) start--;
        if (t.startsWith(FILE_SCHEME, start)) start += FILE_SCHEME.length;
        const from = at + needle.length;
        let stop = from;
        while (stop < t.length && !PATH_END.test(t[stop]!)) stop++;
        for (let end = t.indexOf(".md", from); end !== -1 && end + 3 <= stop; end = t.indexOf(".md", end + 1)) {
          const ends = t[end + 3] === "x" && end + 4 <= stop ? [end + 4, end + 3] : [end + 3];
          const hit = ends.map((e) => resolveCrossWikiPath(t.slice(start, e), [target])).find((h) => h?.kind === "page");
          if (hit?.kind === "page") {
            out.add(hit.page.relPath);
            break;
          }
        }
      }
    }
  }
  return [...out];
}

/** In an areas window of `days`: the value's Europe/Oslo calendar day is at
 *  most `days` before the anchor's (no upper end), as the reader's
 *  `issueInWindow`/`logInWindow` count on its local calendar (D14). A date-only
 *  value is its day as written; an impossible or unreadable one is in no window. */
export function inAreasWindow(v: string | number, anchorMs: number, days: number): boolean {
  const back = daysBackIn(v, anchorMs, osloCalDay);
  return back !== null && back <= days;
}

export function buildAreasMap(input: AreasInputs): { map: AreasMap; warnings: string[] } {
  const { config, nowMs } = input;
  // The windows count back from the work map's run, so a run after a failed or
  // skipped work-wiki night still lines up with the efforts it reads. No upper
  // bound: newer work is kept, as the prototype's reference script keeps it.
  const windowAnchor = input.workMap.runAtMs;
  const keyRe = config.jira.keyRe;
  const warnings: string[] = [...(input.warnings ?? [])];
  const areaIds = config.areas.map((a) => a.id);

  // ── fag pages ────────────────────────────────────────────────────────────
  const fag: FagPage[] = input.pages.map(({ relPath, text }) => {
    const fm = parseFrontmatter(text);
    const tags = fm.tags;
    const stem = relPath.split("/").pop()!.replace(/\.md$/, "");
    return {
      relPath,
      title: scalar(fm, "title") || stem,
      tags: Array.isArray(tags) ? tags : [],
      area: scalar(fm, "area") || undefined,
      jira: sourcesJiraKeys(text, keyRe),
    };
  });
  const isFag = new Set(fag.map((p) => p.relPath));
  const fagByTitle = new Map<string, string>();
  for (const p of fag) {
    fagByTitle.set(foldText(p.title), p.relPath);
    fagByTitle.set(foldText(p.relPath.split("/").pop()!.replace(/\.md$/, "")), p.relPath);
  }

  const areaOfText = (text: string): string | null => {
    const t = ` ${foldText(text)} `;
    return config.areas.find((a) => a.words.some((w) => t.includes(w)))?.id ?? null;
  };
  const pageArea = new Map<string, string>();
  for (const p of fag) {
    let area: string | undefined;
    if (p.area !== undefined) {
      if (areaIds.includes(p.area)) area = p.area;
      else warnings.push(`${p.relPath}: area: ${p.area} is not a configured area; placed by the rules.`);
    }
    area ??= config.areas.find((a) => p.tags.some((t) => a.tags.includes(foldText(t))))?.id;
    if (area === undefined) {
      const t = foldText(p.title);
      area = config.areas.find((a) => a.words.some((w) => t.includes(w)))?.id;
    }
    pageArea.set(p.relPath, area ?? config.fallback);
  }
  /** The most frequent area; a tie goes to the area first in configured order. */
  const majority = (ids: readonly (string | null | undefined)[]): string | null => {
    const count = new Map<string, number>();
    for (const id of ids) if (id) count.set(id, (count.get(id) ?? 0) + 1);
    let best: string | null = null;
    let bestN = 0;
    for (const id of areaIds) {
      const n = count.get(id) ?? 0;
      if (n > bestN) [best, bestN] = [id, n];
    }
    return best;
  };

  const fagByKey = new Map<string, string[]>();
  for (const p of fag) for (const k of p.jira) fagByKey.set(k, [...(fagByKey.get(k) ?? []), p.relPath]);

  // ── fag log, the window ──────────────────────────────────────────────────
  interface Entry { date: string; kind: string; title: string; pages: string[]; jira: string[]; effort?: string }
  const log: Entry[] = [];
  for (const part of (input.logText ?? "").replace(/\r\n/g, "\n").split(/\n(?=## \[)/)) {
    const m = /^## \[(\d{4}-\d{2}-\d{2})\] (\w[\w-]*) \| (.*)/.exec(part);
    if (!m) continue;
    if (!inAreasWindow(m[1]!, windowAnchor, AREAS_LOG_WINDOW_DAYS)) continue;
    const links = [...part.matchAll(/\[\[([^\]|#]+)/g)].map((x) => fagByTitle.get(foldText(x[1]!.trim()))).filter((r): r is string => !!r);
    log.push({ date: m[1]!, kind: m[2]!, title: m[3]!.trim(), pages: [...new Set(links)], jira: keysIn(part, keyRe) });
  }

  // ── Jira ─────────────────────────────────────────────────────────────────
  const issues = new Map<string, Issue>();
  for (const text of input.jira) {
    const i = parseIssue(text);
    if (i) issues.set(i.key, i);
  }
  let newest = -Infinity;
  for (const i of issues.values()) if (Number.isFinite(i.updatedMs) && i.updatedMs > newest) newest = i.updatedMs;
  // An undated issue (NaN) has no day, so it is in no window.
  const recent = [...issues.values()].filter((i) => inAreasWindow(i.updatedMs, windowAnchor, AREAS_JIRA_WINDOW_DAYS));
  const newestFirst = (a: Issue, b: Issue) => b.updatedMs - a.updatedMs;

  const NO_EPIC = "\u0000";
  const epicGroups = new Map<string, { key: string; issues: Issue[]; summary: string }>();
  for (const i of recent) {
    const ek = config.jira.epicTypes.includes(i.type) ? i.key : i.epic || NO_EPIC;
    const g = epicGroups.get(ek) ?? { key: ek, issues: [], summary: ek === NO_EPIC ? "" : (issues.get(ek)?.summary ?? i.epicSummary) };
    if (i.key !== ek) g.issues.push(i);
    epicGroups.set(ek, g);
  }
  for (const g of epicGroups.values()) g.issues.sort(newestFirst);
  const catchAll = (summary: string) => config.catchAllEpics?.test(summary) ?? false;

  // ── efforts → fag pages ──────────────────────────────────────────────────
  interface Eff { id: string; name: string; oneLine: string; state: AreasEffort["state"]; aliases: string[]; keys: string[]; links: Map<string, string[]> }
  const wm = input.workMap;
  const efforts: Eff[] = [
    ...wm.efforts.map((e) => ({ id: e.id, name: e.name, oneLine: e.oneLine, state: e.state as AreasEffort["state"], aliases: e.aliases, pageIds: e.pages.map((p) => p.id) })),
    ...(wm.retired ?? []).map((e) => ({ id: e.id, name: e.name, oneLine: "", state: "retired" as const, aliases: [] as string[], pageIds: [] as string[] })),
  ].map((e) => {
    const links = new Map<string, string[]>();
    const add = (rel: string, via: string) => {
      if (!isFag.has(rel)) return;
      const vias = links.get(rel) ?? [];
      if (!vias.includes(via)) vias.push(via);
      links.set(rel, vias);
    };
    const keys = new Set<string>();
    for (const id of e.pageIds) {
      const text = input.workPages.get(id);
      if (text === undefined) continue;
      for (const twin of resolveTwins(text, input.targets)) add(twin.relPath, "sister");
      for (const rel of fagPathsIn(text, input.targets)) add(rel, "path");
      const head = splitFrontmatter(text.replace(/\r\n/g, "\n")).frontmatter ?? "";
      const title = scalar(parseFrontmatter(text), "title") || id.split("/").pop()!;
      for (const k of keysIn(`${head}\n${title}`, keyRe)) keys.add(k);
    }
    for (const k of keys) for (const rel of fagByKey.get(k) ?? []) add(rel, `jira:${k}`);
    return { id: e.id, name: e.name, oneLine: e.oneLine, state: e.state, aliases: e.aliases, keys: [...keys], links };
  });

  // ── log → effort: one owner per entry, by score ──────────────────────────
  const j = config.logJoin;
  const tokensOf = (e: Eff) => {
    const raw = [e.name, ...e.aliases, e.id].flatMap((a) => foldText(a).split(/[\s—–\-()]+/));
    return [...new Set(raw.filter((t) => t.length >= j.minTokenLength && !/^\d+$/.test(t) && !j.stopWords.has(t)))];
  };
  const effTokens = new Map(efforts.map((e) => [e.id, tokensOf(e)]));
  for (const entry of log) {
    const title = foldText(entry.title);
    const titleKeys = keysIn(entry.title, keyRe);
    let best: Eff | null = null;
    let bestScore = 0;
    for (const e of efforts) {
      let score = 0;
      for (const tok of effTokens.get(e.id)!) if (title.includes(tok.slice(0, Math.max(j.minTokenLength, tok.length - j.prefixTrim)))) score += j.tokenScore;
      for (const k of titleKeys) if (e.keys.includes(k)) score += j.titleKeyScore;
      if (entry.jira.filter((k) => e.keys.includes(k)).length >= j.bodyKeysMin) score += j.bodyKeysScore;
      if (score > bestScore) [best, bestScore] = [e, score];
    }
    if (best && bestScore >= j.minScore) {
      entry.effort = best.id;
      for (const rel of entry.pages) if (!best.links.has(rel)) best.links.set(rel, ["log"]);
    }
  }

  // ── areas ────────────────────────────────────────────────────────────────
  const whole = new Set(config.wholeWiki);
  for (const id of config.wholeWiki) {
    if (!efforts.some((e) => e.id === id)) warnings.push(`The «Whole wiki» effort ${id} is in neither efforts nor retired of ${config.workWiki}'s work map.`);
  }
  const effortArea = new Map<string, string | null>();
  for (const e of efforts) {
    if (whole.has(e.id)) continue;
    effortArea.set(e.id, majority([...e.links.keys()].map((r) => pageArea.get(r))) ?? areaOfText(e.name));
  }
  const storedEffort = (e: Eff): AreasEffort => ({
    id: e.id,
    name: e.name,
    oneLine: e.oneLine,
    state: e.state,
    pages: [...e.links].map(([relPath, via]) => ({ relPath, via })),
  });
  const issueArea = new Map<string, string | null>();
  for (const i of recent) {
    issueArea.set(
      i.key,
      majority((fagByKey.get(i.key) ?? []).map((r) => pageArea.get(r))) ??
        areaOfText(i.summary) ??
        (i.epic && !catchAll(i.epicSummary) ? areaOfText(i.epicSummary) : null),
    );
  }
  const epics: (AreasEpic & { area: string | null; newest: number })[] = [];
  for (const g of epicGroups.values()) {
    if (g.key === NO_EPIC || catchAll(g.summary)) continue;
    const keys = [g.key, ...g.issues.map((i) => i.key)];
    const area = majority(keys.flatMap((k) => fagByKey.get(k) ?? []).map((r) => pageArea.get(r))) ?? areaOfText(g.summary);
    const keySet = new Set(keys);
    epics.push({
      key: g.key,
      summary: g.summary,
      status: issues.get(g.key)?.status ?? "",
      // D6: a «Whole wiki» effort is never inside an area, an epic's list included.
      efforts: efforts.filter((e) => !whole.has(e.id) && e.keys.some((k) => keySet.has(k))).map((e) => e.id),
      issues: g.issues.map(storedIssue),
      area,
      newest: g.issues[0]?.updatedMs ?? -Infinity,
    });
  }
  epics.sort((a, b) => b.newest - a.newest);
  const underPlacedEpic = new Set(epics.filter((e) => e.area).flatMap((e) => e.issues.map((i) => i.key)));

  const areas = config.areas.map((a) => {
    const own = recent.filter((i) => issueArea.get(i.key) === a.id).sort(newestFirst);
    const people = [...new Set(own.flatMap((i) => [i.assignee, i.reporter]).filter((n) => n && n !== UNASSIGNED))];
    const entries: AreasLogEntry[] = log
      .filter((l) => !(l.effort && whole.has(l.effort)) && majority(l.pages.map((r) => pageArea.get(r))) === a.id)
      .map((l) => ({ date: l.date, kind: l.kind, title: l.title, pages: l.pages, ...(l.effort ? { effort: l.effort } : {}) }));
    return {
      id: a.id,
      name: a.name,
      pages: fag.filter((p) => pageArea.get(p.relPath) === a.id).map((p) => p.relPath),
      efforts: efforts.filter((e) => effortArea.get(e.id) === a.id).map(storedEffort),
      epics: epics.filter((e) => e.area === a.id).map(({ area: _a, newest: _n, ...e }) => e),
      issues: own.map(storedIssue),
      people,
      log: entries,
    };
  });

  const pageJira: Record<string, AreasIssue[]> = {};
  for (const p of fag) {
    const open = p.jira
      .map((k) => issues.get(k))
      // Every open cited issue whatever its age, an undated one included.
      .filter((i): i is Issue => !!i && i.status !== "" && !config.jira.doneStatuses.has(i.status))
      .map(storedIssue);
    if (open.length) pageJira[p.relPath] = open;
  }

  const map: AreasMap = {
    version: AREAS_MAP_VERSION,
    kind: "areas",
    runAtMs: nowMs,
    windows: { logDays: AREAS_LOG_WINDOW_DAYS, jiraDays: AREAS_JIRA_WINDOW_DAYS },
    workWiki: { name: config.workWiki, runAtMs: wm.runAtMs },
    snapshotAt: Number.isFinite(newest) ? utcStamp(newest) : null,
    areas,
    wholeWiki: efforts.filter((e) => whole.has(e.id)).map(storedEffort),
    // An issue an area draws under one of its epics is not «no area», though its
    // own chain fit none (a catch-all epic is no group, D7, so its children are).
    unplaced: recent.filter((i) => !issueArea.get(i.key) && !underPlacedEpic.has(i.key)).sort(newestFirst).map(storedIssue),
    pageJira,
    warnings,
  };
  return { map, warnings };
}
