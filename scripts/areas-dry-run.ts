#!/usr/bin/env bun
/**
 * Build an `areas` work map (plan `muninn-fag-wiki-areas`, P3) without the
 * writer: the real organize run through `dryRunDeps` (`src/wiki/work-map/dry-run.ts`),
 * the map written to `--out` (refused inside the wiki root) and per-area counts
 * printed. Nothing is committed, no state file is touched, no model is called.
 * Needs no `.env` and no registry of its own: the registry is the arguments.
 * `scripts/work-map-dry-run.ts --wiki <name>` runs the same kind from this
 * checkout's registry and `WIKI_JIRA_SNAPSHOT_DIR`.
 *
 *   bun --no-env-file scripts/areas-dry-run.ts --wiki <name> --jira <dir> --out <file>
 *     [--config <file>]   a `.wiki-reader.json` to read the areas block and `rootAliases`
 *                         from, in place of the wiki's own (for a wiki that has none yet)
 *     [--now <ms>]        the map's stored `runAtMs` (the run's own time); default: the
 *                         work wiki's map's `runAtMs`. The windows (and `jira30`) count
 *                         Europe/Oslo calendar days back from the work map's `runAtMs`
 *                         (no upper end), as in the run
 *     <name>=<root> ...   the registry, every entry in `buildWikiRegistry` order (bot
 *                         wikis, then WIKI_EXTRA): a root's tail depends on all of them
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { inAreasWindow } from "../src/wiki/work-map/areas-build.ts";
import { areasConfigFromReaderText } from "../src/wiki/work-map/areas-config.ts";
import { parseAreasMap } from "../src/wiki/work-map/areas-schema.ts";
import { dryRunDeps } from "../src/wiki/work-map/dry-run.ts";
import { workMapKindFromReaderText } from "../src/wiki/work-map/kind.ts";
import { readMapFile } from "../src/wiki/work-map/map-file.ts";
import { startWorkMapRun, WIKI_READER_FILE } from "../src/wiki/work-map/run.ts";
import { WORK_MAP_FILE } from "../src/wiki/work-map/write.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { wiki: { type: "string" }, jira: { type: "string" }, out: { type: "string" }, config: { type: "string" }, now: { type: "string" } },
});
const registry = positionals.map((a) => {
  const eq = a.indexOf("=");
  if (eq <= 0) throw new Error(`expected <name>=<root>, got "${a}"`);
  return { name: a.slice(0, eq), root: path.resolve(a.slice(eq + 1)), source: "extra" as const };
});
const entry = registry.find((e) => e.name.toLowerCase() === values.wiki?.toLowerCase());
if (!entry || !values.jira || !values.out) {
  console.error("usage: bun --no-env-file scripts/areas-dry-run.ts --wiki <name> --jira <dir> --out <file> [--config <file>] [--now <ms>] <name>=<root> ...");
  process.exit(2);
}

const readText = async (abs: string) => {
  try {
    return await readFile(abs, "utf8");
  } catch {
    return null;
  }
};
const configFile = values.config ? path.resolve(values.config) : path.join(entry.root, WIKI_READER_FILE);
const configText = await readText(configFile);
const kind = workMapKindFromReaderText(configText);
if (!kind.ok || kind.kind !== "areas") {
  console.error(`${configFile} does not declare workMap {"kind": "areas"}${kind.ok ? "" : `: ${kind.reason}`}`);
  process.exit(2);
}
// The clock: --now, else the work map's own runAtMs, read as the run reads it.
// A work map that does not read leaves Date.now(), and the run refuses on it.
let nowMs = values.now ? Number(values.now) : NaN;
if (!Number.isFinite(nowMs)) {
  const parsed = areasConfigFromReaderText(configText);
  const work = parsed.ok ? registry.find((e) => e.name.toLowerCase() === parsed.config.workWiki.toLowerCase()) : undefined;
  const text = work ? await readText(path.join(work.root, WORK_MAP_FILE)) : null;
  const stored = text === null ? null : readMapFile(text);
  nowMs = stored?.kind === "work" ? stored.map.runAtMs : Date.now();
}

const out = path.resolve(values.out);
let deps;
try {
  deps = dryRunDeps({
    entry,
    registry,
    jiraSnapshotDir: path.resolve(values.jira),
    ...(values.config ? { readerConfig: configFile } : {}),
    model: "none",
    profile: "default",
    out,
    now: () => nowMs,
    callModel: async () => {
      throw new Error("an areas run makes no model call");
    },
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
const res = await startWorkMapRun(entry.name, deps).promise;
if (res.outcome !== "ok") {
  console.error(`${res.outcome}${"reason" in res ? `: ${res.reason}` : ""}`);
  process.exit(1);
}
const map = parseAreasMap(await readFile(out, "utf8"));
if (!map) throw new Error(`the run wrote no areas map to ${out}`);

// Calendar days in Europe/Oslo, by the build's own window rule (D14).
const in30 = (updated: string | undefined) => updated !== undefined && inAreasWindow(updated, map.workWiki.runAtMs, 30);
console.log(`runAt ${new Date(nowMs).toISOString()} · snapshot ${map.snapshotAt} · work map ${new Date(map.workWiki.runAtMs).toISOString()}`);
console.log("area      pages efforts epics jira30 jira60 people60 people30 log");
for (const a of map.areas) {
  const i30 = a.issues.filter((i) => in30(i.updated));
  const p30 = new Set(i30.flatMap((i) => [i.assignee, i.reporter]).filter(Boolean));
  console.log(
    [a.id.padEnd(9), a.pages.length, a.efforts.length, a.epics.length, i30.length, a.issues.length, a.people.length, p30.size, a.log.length]
      .map((v, k) => (k === 0 ? v : String(v).padStart(6)))
      .join(" "),
  );
  console.log(`  efforts: ${a.efforts.map((e) => e.id).join(",")}`);
  console.log(`  epics:   ${a.epics.map((e) => e.key).join(",")}`);
}
console.log(`whole wiki: ${map.wholeWiki.map((e) => e.id).join(",")}`);
const unplaced = map.unplaced ?? [];
console.log(`no area: jira30 ${unplaced.filter((i) => in30(i.updated)).length} jira60 ${unplaced.length}`);
console.log(`pageJira pages: ${Object.keys(map.pageJira).length}`);
for (const w of map.warnings) console.log(`warning: ${w}`);
