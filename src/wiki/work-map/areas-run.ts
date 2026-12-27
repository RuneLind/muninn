/**
 * The `areas` kind's half of the organize run (plan `muninn-fag-wiki-areas`,
 * P3): read the inputs, run the rules (`areas-build.ts`), hand the map to the
 * shared write tail. No model call (D3), so every failure is a refusal.
 *
 * Inputs: the fag wiki's `.wiki-reader.json` `areas` block, its pages in the
 * configured folders and its `log.md`; the work wiki's `.work-map.json` (the
 * last successful map, so a failed work-wiki run leaves its previous efforts)
 * and the pages its efforts list; the Jira snapshot folder
 * `WIKI_JIRA_SNAPSHOT_DIR`. Paths into the fag wiki resolve through the
 * cross-wiki matcher with targets built from the whole registry (D9).
 */

import { readdir } from "node:fs/promises";
import path from "node:path";
import { getLog } from "../../logging.ts";
import { crossWikiTargets, type CrossWikiRegistryEntry } from "../cross-wiki-targets.ts";
import { sameWikiRoot } from "../readonly.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { areasConfigFromReaderText, type AreasConfig } from "./areas-config.ts";
import { workMapKindFromReaderText } from "./kind.ts";
import { buildAreasMap, type AreasInputs } from "./areas-build.ts";
import type { AreasMap } from "./areas-schema.ts";
import { readMapFile } from "./map-file.ts";
import type { RunOutcomes, WorkMapRunDeps } from "./run.ts";
import type { Built } from "./run-shared.ts";
import { WORK_MAP_FILE } from "./write.ts";

const log = getLog("wiki", "work-map");

export interface AreasLoadDeps {
  readText: (absPath: string) => Promise<string | null>;
  /** A directory's entry names; throws when it cannot be read. */
  listDir?: (absPath: string) => Promise<string[]>;
}

/** Everything the rules read, or why the run cannot start. */
export async function loadAreasInputs(opts: {
  fagRoot: string;
  config: AreasConfig;
  registry: readonly CrossWikiRegistryEntry[];
  jiraDir: string | null | undefined;
  nowMs: number;
  deps: AreasLoadDeps;
}): Promise<{ ok: true; inputs: AreasInputs } | { ok: false; reason: string }> {
  const { config, deps } = opts;
  const listDir = deps.listDir ?? ((p: string) => readdir(p));
  if (!opts.jiraDir) return { ok: false, reason: "WIKI_JIRA_SNAPSHOT_DIR is not set" };
  const work = opts.registry.find((e) => e.name.toLowerCase() === config.workWiki.toLowerCase());
  if (!work) return { ok: false, reason: `the work wiki ${config.workWiki} is not registered` };
  const mapText = await deps.readText(path.join(work.root, WORK_MAP_FILE));
  const stored = mapText === null ? null : readMapFile(mapText);
  if (!stored || stored.kind !== "work") return { ok: false, reason: `${config.workWiki} has no readable work map` };

  const pages: { relPath: string; text: string }[] = [];
  const warnings: string[] = [...config.warnings];
  for (const folder of config.folders) {
    let names: string[];
    try {
      names = await listDir(path.join(opts.fagRoot, folder));
    } catch (err) {
      log.warn("Areas map: the area folder {folder} could not be listed: {error}", { folder, error: err instanceof Error ? err.message : String(err) });
      warnings.push(`The area folder ${folder} could not be listed; its pages are in no area.`);
      continue;
    }
    for (const name of names.filter((n) => n.endsWith(".md")).sort()) {
      const relPath = `${folder}/${name}`;
      const text = await deps.readText(path.join(opts.fagRoot, relPath));
      if (text !== null) pages.push({ relPath, text });
    }
  }

  let jiraNames: string[];
  try {
    jiraNames = (await listDir(opts.jiraDir)).filter((n) => n.endsWith(".md")).sort();
  } catch {
    return { ok: false, reason: "the Jira snapshot folder (WIKI_JIRA_SNAPSHOT_DIR) could not be read" };
  }
  const jira: string[] = [];
  for (const name of jiraNames) {
    const text = await deps.readText(path.join(opts.jiraDir, name));
    if (text !== null) jira.push(text);
  }

  const workPages = new Map<string, string>();
  for (const e of stored.map.efforts) {
    for (const p of e.pages) {
      if (workPages.has(p.id)) continue;
      const text = await deps.readText(path.join(work.root, p.id));
      if (text !== null) workPages.set(p.id, text);
    }
  }

  // NFC-keyed: a name may come back from the disk in NFD.
  const fagRels = new Map(pages.map((p) => [p.relPath.normalize("NFC"), p.relPath]));
  const targets = await crossWikiTargets({
    registry: opts.registry,
    ownRoot: work.root,
    text: null,
    // Through deps, so a dry run's --config supplies the fag wiki's rootAliases too.
    readerText: (root) => deps.readText(path.join(root, ".wiki-reader.json")),
    // The fag wiki only, and only its area pages: a path anywhere else is no link here.
    pageOf: async (e) =>
      sameWikiRoot(e.root, opts.fagRoot)
        ? (rel) => {
            const r = fagRels.get(rel.normalize("NFC"));
            // The title is never read here: the map stores relPaths.
            return r === undefined ? undefined : { relPath: r, title: r };
          }
        : null,
  });

  return {
    ok: true,
    inputs: {
      config,
      nowMs: opts.nowMs,
      warnings,
      pages,
      logText: await deps.readText(path.join(opts.fagRoot, "log.md")),
      workMap: stored.map,
      workPages,
      jira,
      targets,
    },
  };
}

/** Is `fagRoot` an areas wiki whose stored map was built from an older map than its work wiki has now?
 *  False for any other kind, and when either map cannot be read: the due rule decides those. */
export async function areasMapBehind(fagRoot: string, registry: readonly WikiRegistryEntry[], readText: AreasLoadDeps["readText"]): Promise<boolean> {
  const configText = await readText(path.join(fagRoot, ".wiki-reader.json"));
  const kind = workMapKindFromReaderText(configText);
  if (!kind.ok || kind.kind !== "areas") return false;
  const parsed = areasConfigFromReaderText(configText);
  const work = parsed.ok ? registry.find((e) => e.name.toLowerCase() === parsed.config.workWiki.toLowerCase()) : undefined;
  if (!work) return false;
  const stored = async (root: string) => readMapFile((await readText(path.join(root, WORK_MAP_FILE))) ?? "");
  const own = await stored(fagRoot);
  const theirs = own?.kind === "areas" ? await stored(work.root) : null;
  return own?.kind === "areas" && theirs?.kind === "work" && theirs.map.runAtMs > own.map.workWiki.runAtMs;
}

export async function buildAreasKindMap(
  entry: WikiRegistryEntry,
  deps: WorkMapRunDeps,
  runStart: number,
  signal: AbortSignal | undefined,
  outcomes: RunOutcomes,
  configText: string | null,
): Promise<Built> {
  const parsed = areasConfigFromReaderText(configText);
  if (!parsed.ok) return { result: await outcomes.refuse(parsed.reason) };
  const loaded = await loadAreasInputs({
    fagRoot: entry.root,
    config: parsed.config,
    registry: deps.registry(),
    jiraDir: deps.config.jiraSnapshotDir,
    nowMs: runStart,
    deps: { readText: deps.readText, ...(deps.listDir ? { listDir: deps.listDir } : {}) },
  });
  if (signal?.aborted) return { result: { outcome: "aborted" } };
  if (!loaded.ok) return { result: await outcomes.refuse(loaded.reason) };
  if (loaded.inputs.pages.length === 0) return { result: await outcomes.refuse("no page in the configured area folders") };
  const { map, warnings } = buildAreasMap(loaded.inputs);
  for (const w of warnings) log.warn("Areas map for {wiki}: {warning}", { wiki: entry.name, warning: w });
  return {
    map,
    commitMessage: `work-map: areas for ${entry.name} (${map.areas.length} areas)`,
    logDone: () => logAreasDone(entry.name, map),
    modelFree: true,
  };
}

function logAreasDone(wiki: string, map: AreasMap): void {
  log.info("Areas map for {wiki}: {areas} area(s), {issues} issue(s) in {days} days, work map of {at}", {
    wiki,
    areas: map.areas.length,
    issues: map.areas.reduce((n, a) => n + a.issues.length, 0),
    days: map.windows.jiraDays,
    at: new Date(map.workWiki.runAtMs).toISOString(),
  });
}
