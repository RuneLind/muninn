/**
 * The streams of the river picture: `plans/streams.yaml` in the wiki, and which
 * stream each plan is in. The file is written by hand, so what cannot be used is
 * left out with a warning, and nothing here throws.
 *
 * ```yaml
 * - name: The wiki reader
 *   color: blue
 *   plans: [reader, page-look]
 * ```
 *
 * `plans` holds the first letters of plan names. The longest match wins, so a
 * full name moves one plan. Capital letters count, as they do in a file name.
 */

import path from "node:path";
import { parseDocument } from "yaml";
import { UNKNOWN_FAMILY } from "./board-client-pure.ts";
import { PLANS_DIR } from "./constants.ts";
import { RIVER_COLORS, type RiverColor, type RiverStream } from "./river-types.ts";

export const STREAMS_REL_PATH = `${PLANS_DIR}/streams.yaml`;

/** Where a plan goes that no stream in the file asks for. */
export const REST_NAME = "The rest";

export interface StreamRule extends RiverStream {
  /** First letters of plan names. */
  plans: string[];
}

export interface StreamFile {
  /** In the order of the file. Empty: the board's families are the streams. */
  rules: StreamRule[];
  /** Whole sentences. */
  warnings: string[];
}

const FAMILIES_INSTEAD = "The streams are the repos instead.";

/** Safe in an HTML attribute: `[a-z0-9-]+`, and not in `taken`. */
function streamKey(name: string, taken: ReadonlySet<string>): string {
  const base = name.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "stream";
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
  return key;
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

export function parseStreams(yaml: string): StreamFile {
  let doc: unknown;
  try {
    const parsed = parseDocument(yaml);
    if (parsed.errors.length > 0) throw parsed.errors[0]!;
    doc = parsed.toJS();
  } catch (err) {
    // The first line only: the rest is a drawing of the place in the file.
    const why = (err instanceof Error ? err.message : String(err)).split("\n")[0]!.replace(/[:.]$/, "");
    return { rules: [], warnings: [`${STREAMS_REL_PATH} is not readable as YAML (${why}). ${FAMILIES_INSTEAD}`] };
  }
  if (doc == null) return { rules: [], warnings: [] };
  if (!Array.isArray(doc)) return { rules: [], warnings: [`${STREAMS_REL_PATH} is not a list of streams. ${FAMILIES_INSTEAD}`] };

  const warnings: string[] = [];
  const rules: StreamRule[] = [];
  const claimed = new Map<string, string>();
  for (const [i, entry] of doc.entries()) {
    const { name: rawName, color, plans } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const name = text(rawName);
    if (!name) {
      warnings.push(`${STREAMS_REL_PATH}: entry ${i + 1} has no name, so it is left out.`);
      continue;
    }
    if (!Array.isArray(plans) || !plans.every((p) => typeof p === "string" && p.trim() !== "")) {
      warnings.push(`${STREAMS_REL_PATH}: the plans of «${name}» are not a list of names, so the entry is left out.`);
      continue;
    }
    let rule = rules.find((r) => r.name === name);
    if (rule) {
      warnings.push(`${STREAMS_REL_PATH}: «${name}» is there twice, and the two are read as one.`);
    } else {
      const known = (RIVER_COLORS as readonly unknown[]).includes(color);
      if (!known) {
        const what = color == null ? "has no color" : `has a color the picture does not have${typeof color === "string" ? ` ("${color}")` : ""}`;
        warnings.push(`${STREAMS_REL_PATH}: «${name}» ${what}, so it is grey.`);
      }
      rule = { key: streamKey(name, new Set(rules.map((r) => r.key))), name, color: known ? (color as RiverColor) : "grey", plans: [] };
      rules.push(rule);
    }
    for (const start of plans.map((p: string) => p.trim())) {
      const other = claimed.get(start);
      if (other === undefined) {
        claimed.set(start, name);
        rule.plans.push(start);
      } else if (other !== name) {
        warnings.push(`${STREAMS_REL_PATH}: "${start}" is in both «${other}» and «${name}». «${other}» has it.`);
      }
    }
  }
  return { rules, warnings };
}

/** No file is no warning: the picture then has the repos as streams. */
export async function loadStreams(root: string | null): Promise<StreamFile> {
  if (!root) return { rules: [], warnings: [] };
  let yaml: string;
  try {
    yaml = await Bun.file(path.join(root, STREAMS_REL_PATH)).text();
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return { rules: [], warnings: [] };
    const why = err instanceof Error ? err.message : String(err);
    return { rules: [], warnings: [`${STREAMS_REL_PATH} could not be read (${why}). ${FAMILIES_INSTEAD}`] };
  }
  return parseStreams(yaml);
}

export interface PlacedPlans {
  /** Only streams that hold a plan, in the order they are drawn. */
  streams: RiverStream[];
  /** Slug → the key of its stream. */
  streamOf: Map<string, string>;
}

export function placePlans(plans: ReadonlyArray<{ slug: string; family: string }>, rules: readonly StreamRule[]): PlacedPlans {
  return rules.length > 0 ? byRules(plans, rules) : byFamily(plans);
}

function byRules(plans: ReadonlyArray<{ slug: string }>, rules: readonly StreamRule[]): PlacedPlans {
  // A file that names its own «The rest» gets the plans nothing asks for there.
  const rest = rules.find((r) => r.name === REST_NAME)
    ?? { key: streamKey(REST_NAME, new Set(rules.map((r) => r.key))), name: REST_NAME, color: "grey" as const };
  const streamOf = new Map<string, string>();
  for (const { slug } of plans) {
    let best = { key: rest.key, length: 0 };
    for (const rule of rules) {
      for (const start of rule.plans) {
        if (start.length > best.length && slug.startsWith(start)) best = { key: rule.key, length: start.length };
      }
    }
    streamOf.set(slug, best.key);
  }
  const used = new Set(streamOf.values());
  const all = rules.some((r) => r.key === rest.key) ? rules : [...rules, rest];
  return {
    streams: all.filter((r) => used.has(r.key)).map(({ key, name, color }) => ({ key, name, color })),
    streamOf,
  };
}

function byFamily(plans: ReadonlyArray<{ slug: string; family: string }>): PlacedPlans {
  const sizes = new Map<string, number>();
  for (const p of plans) sizes.set(p.family, (sizes.get(p.family) ?? 0) + 1);
  const streams: RiverStream[] = [];
  const keyOf = new Map<string, string>();
  const last = (family: string) => Number(family === UNKNOWN_FAMILY);
  for (const [family] of [...sizes].sort((a, b) => last(a[0]) - last(b[0]) || b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) {
    const name = last(family) ? REST_NAME : family, key = streamKey(name, new Set(keyOf.values()));
    keyOf.set(family, key);
    streams.push({ key, name, color: (last(family) ? null : RIVER_COLORS[streams.length]) ?? "grey" });
  }
  return { streams, streamOf: new Map(plans.map((p) => [p.slug, keyOf.get(p.family)!])) };
}
