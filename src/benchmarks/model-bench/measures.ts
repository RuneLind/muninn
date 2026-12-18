/**
 * The counts of one benchmark run, and the per-arm table over many: the
 * measures of the 2026-12-07 Pro-vs-Flash report, computed the same way for
 * every connector. Pure apart from reading pages from the staging copy.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { BENCH_KINDS, type BenchKind } from "./spec.ts";

export const FAGWIKI_NAME = "melosys-fagwiki";
/** The wiki's index: reading it is navigation, so it is counted apart from pages (Copilot models read it every run, Flash never). */
export const INDEX_PAGE = "index.md";

export interface CapturedToolCall {
  /** The name as the connector reported it: `fagwiki_les` on openai-compat, `wiki-sok-fagwiki_les` on Copilot. */
  name: string;
  /** The abbreviated JSON input (`abbreviateInput`, at most 500 characters). */
  input?: string;
  /** The tool's output as the trace keeps it (`TRACING_CAPTURE_TOOL_OUTPUTS`, which the runner turns on). */
  output?: string;
  durationMs: number;
}

export interface RunMeasures {
  toolCalls: number;
  toolCallsByName: Record<string, number>;
  /** Content pages read this turn; the index is in `indexReads`. */
  pagesRead: string[];
  pagesFound: string[];
  indexReads: number;
  links: string[];
  linksReadThisTurn: number;
  linksResolving: number;
  /** Links to a page neither read this turn nor linked in the input text. */
  linksNotRead: number;
  noPageRead: boolean;
  /** MELOSYS-<n> keys in the answer that are neither in the question nor in a page read this turn. */
  unsourcedMelosysKeys: string[];
}

/** One tool name for both connectors: the part after the server prefix (`wiki-sok-`, `mcp__wiki-sok__`). */
export function normaliseToolName(name: string): string {
  return name.replace(/^mcp__.+?__/, "").replace(/^wiki-sok-/, "");
}

/**
 * The page a `fagwiki_les` call read, from wiki-sok's own header
 * (`<relPath> (linje 1–15 av 15)`), or `null` when the read was refused or
 * failed: a refusal (P3's «Fagwikien er ikke tilgjengelig», a path outside the
 * wiki) has no header, and the requested path is not a page read.
 */
export function pageReadInOutput(output: string | undefined): string | null {
  const m = output ? /^(.+?\.md) \(linje \d+/i.exec(output) : null;
  return m ? m[1]! : null;
}

/** The pages a `fagwiki_sok` answer lists: lines shaped `<relPath>.md:<line>: <text>`. */
export function pagesInSearchOutput(output: string | undefined): string[] {
  if (!output) return [];
  const found = new Set<string>();
  for (const m of output.matchAll(/^(.+?\.md):\d+: /gim)) found.add(m[1]!);
  return [...found];
}

/** Every fag wiki page the answer links to, as relPaths, in order of first appearance. */
export function linkedPages(answer: string, wiki = FAGWIKI_NAME): string[] {
  const out = new Set<string>();
  const re = new RegExp(`[?&]wiki=${wiki.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}&(?:amp;)?relPath=([^)\\s>\\]"'&#|]+)`, "g");
  for (const m of answer.matchAll(re)) {
    const path = m[1]!.replace(/[.,;:!?]+$/, ""); // punctuation after a bare link
    try {
      out.add(decodeURIComponent(path));
    } catch {
      out.add(path);
    }
  }
  return [...out];
}

/** A page path that is a file inside `root`, or `null`. */
function pageFile(root: string, relPath: string): string | null {
  if (isAbsolute(relPath)) return null;
  const abs = resolve(root, relPath);
  const rel = relative(resolve(root), abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  try {
    return existsSync(abs) && statSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

const MELOSYS_KEY = /\bMELOSYS-\d+\b/g;

export function measureRun(args: {
  question: string;
  answer: string;
  toolCalls: CapturedToolCall[];
  stagingRoot: string;
}): RunMeasures {
  const byName: Record<string, number> = {};
  const read = new Set<string>();
  const found = new Set<string>();
  /** Every page wiki-sok served this turn, the index included: what links and MELOSYS keys may rest on. */
  const served = new Set<string>();
  let indexReads = 0;
  const isIndex = (rel: string) => rel.toLowerCase() === INDEX_PAGE;
  for (const call of args.toolCalls) {
    const name = normaliseToolName(call.name);
    byName[name] = (byName[name] ?? 0) + 1;
    if (name === "fagwiki_les") {
      const rel = pageReadInOutput(call.output);
      if (rel) served.add(rel);
      if (rel && isIndex(rel)) indexReads++;
      else if (rel) read.add(rel);
    } else if (name === "fagwiki_sok") {
      for (const p of pagesInSearchOutput(call.output)) if (!isIndex(p)) found.add(p);
    }
  }
  const links = linkedPages(args.answer);
  const linksReadThisTurn = links.filter((l) => served.has(l)).length;
  const given = new Set(linkedPages(args.question));
  const linksResolving = links.filter((l) => pageFile(args.stagingRoot, l) !== null).length;

  const sourced = new Set<string>(args.question.match(MELOSYS_KEY) ?? []);
  for (const rel of served) {
    const file = pageFile(args.stagingRoot, rel);
    if (!file) continue;
    for (const key of readFileSync(file, "utf8").match(MELOSYS_KEY) ?? []) sourced.add(key);
  }
  const inAnswer = [...new Set(args.answer.match(MELOSYS_KEY) ?? [])];

  return {
    toolCalls: args.toolCalls.length,
    toolCallsByName: byName,
    pagesRead: [...read],
    pagesFound: [...found],
    indexReads,
    links,
    linksReadThisTurn,
    linksResolving,
    linksNotRead: links.filter((l) => !served.has(l) && !given.has(l)).length,
    noPageRead: read.size === 0,
    unsourcedMelosysKeys: inAnswer.filter((k) => !sourced.has(k)),
  };
}

/** What the table needs from one scored run. */
export interface ScoredRun {
  arm: string;
  questionId: string;
  kind: BenchKind;
  dateDependent: boolean;
  failed: boolean;
  totalMs: number;
  /** Request start to session ready (Copilot); 0 on openai-compat, which reuses a pooled connection. */
  setupMs: number;
  modelMs: number;
  measures: RunMeasures | null;
  cutOff: boolean;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

export interface ArmRow {
  arm: string;
  kind: BenchKind;
  scope: "date-free" | "date-dependent";
  runs: number;
  failed: number;
  medianS: number;
  slowestS: number;
  medianSetupS: number;
  medianModelS: number;
  toolCalls: number;
  pagesRead: number;
  pagesFound: number;
  indexReads: number;
  linksReadThisTurn: number;
  linksResolving: number;
  linksNotRead: number;
  runsNoPageRead: number;
  cutOff: number;
  inputTokens: number;
  outputTokens: number;
  unsourcedMelosysKeys: number;
  costUsd: number | null;
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const s1 = (ms: number) => Math.round(ms / 100) / 10;

/**
 * One row per arm, kind and scope. Seconds and answer counts come from the runs
 * that did not fail, since a failed run has no answer to count. «Cut off»,
 * tokens and cost come from every run: a run stopped at its token cap often
 * fails as an empty answer, and a failed run was still billed.
 */
export function armRows(runs: ScoredRun[]): ArmRow[] {
  const rows: ArmRow[] = [];
  const arms = [...new Set(runs.map((r) => r.arm))];
  for (const arm of arms) {
    for (const [kind, scope] of BENCH_KINDS.flatMap((k) => [[k, "date-free"], [k, "date-dependent"]] as const)) {
      const all = runs.filter((r) => r.arm === arm && r.kind === kind && r.dateDependent === (scope === "date-dependent"));
      if (all.length === 0) continue;
      const ok = all.filter((r) => !r.failed && r.measures);
      const m = ok.map((r) => r.measures!);
      const costs = all.map((r) => r.costUsd);
      rows.push({
        arm,
        kind,
        scope,
        runs: all.length,
        failed: all.length - ok.length,
        medianS: s1(median(ok.map((r) => r.totalMs))),
        slowestS: s1(Math.max(0, ...ok.map((r) => r.totalMs))),
        medianSetupS: s1(median(ok.map((r) => r.setupMs))),
        medianModelS: s1(median(ok.map((r) => r.modelMs))),
        toolCalls: sum(m.map((x) => x.toolCalls)),
        pagesRead: sum(m.map((x) => x.pagesRead.length)),
        pagesFound: sum(m.map((x) => x.pagesFound.length)),
        indexReads: sum(m.map((x) => x.indexReads)),
        linksReadThisTurn: sum(m.map((x) => x.linksReadThisTurn)),
        linksResolving: sum(m.map((x) => x.linksResolving)),
        linksNotRead: sum(m.map((x) => x.linksNotRead)),
        runsNoPageRead: m.filter((x) => x.noPageRead).length,
        cutOff: all.filter((r) => r.cutOff).length,
        inputTokens: sum(all.map((r) => r.inputTokens)),
        outputTokens: sum(all.map((r) => r.outputTokens)),
        unsourcedMelosysKeys: sum(m.map((x) => x.unsourcedMelosysKeys.length)),
        costUsd: costs.every((c) => c !== null) ? sum(costs as number[]) : null,
      });
    }
  }
  return rows;
}

export function armTable(rows: ArmRow[]): string {
  const head = [
    "Arm", "Kind", "Scope", "Runs", "Failed", "Median s", "Slowest s", "Median setup s", "Median model s",
    "Tool calls", "Pages read", "Pages found", "Index reads", "Links read this turn", "Links resolving", "Links not read",
    "Runs with no page read", "Cut off", "Input tokens", "Output tokens", "Unsourced MELOSYS keys", "USD",
  ];
  const lines = [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`];
  for (const r of rows) {
    lines.push(`| ${[
      r.arm, r.kind, r.scope, r.runs, r.failed, r.medianS, r.slowestS, r.medianSetupS, r.medianModelS,
      r.toolCalls, r.pagesRead, r.pagesFound, r.indexReads, r.linksReadThisTurn, r.linksResolving, r.linksNotRead,
      r.runsNoPageRead, r.cutOff, r.inputTokens, r.outputTokens, r.unsourcedMelosysKeys,
      r.costUsd === null ? "—" : r.costUsd.toFixed(2),
    ].join(" | ")} |`);
  }
  return lines.join("\n");
}
