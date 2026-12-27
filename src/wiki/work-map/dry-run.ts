/**
 * The run deps behind `scripts/work-map-dry-run.ts` and
 * `scripts/areas-dry-run.ts`: the real organize run on one wiki, any kind,
 * with every side effect but the model call redirected. Its own run config
 * (no `WORK_MAP_WIKIS` entry needed), an in-memory state store (never
 * `~/.muninn/work-map/`), the previous map from a file of the caller's
 * choosing instead of the wiki root, the map written to `out` and nothing
 * committed. The model call keeps its trace and `/agents` row; an `areas` run
 * makes none.
 */

import { lstatSync, readlinkSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MuninnProfile, WorkMapEffort } from "../../config.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { readFileState } from "./earlier.ts";
import { realWarmInputDeps, type WarmInputDeps } from "./inputs.ts";
import { workMapKindFromReaderText } from "./kind.ts";
import { readMapFile } from "./map-file.ts";
import { WIKI_READER_FILE, type ModelReply, type ModelRequest, type WorkMapRunDeps } from "./run.ts";
import type { WorkMapAttempt, WorkMapState, WorkMapStateStore } from "./state.ts";
import { WORK_MAP_FILE } from "./write.ts";

export interface DryRunOptions {
  entry: WikiRegistryEntry;
  model: string;
  effort?: WorkMapEffort;
  profile: MuninnProfile;
  /** Where the map goes. Refused inside the wiki root. */
  out: string;
  /** The previous map's file; absent ⇒ no previous map. */
  previous?: string;
  /** Replay this saved answer (`--answer`) instead of calling the model: the
   *  run's clock is the saved one, and a digest that differs from the saved
   *  prompt refuses the replay (the wiki changed, so short ids moved). */
  answer?: SavedAnswer;
  /** Save the answer, its prompt and the run's clock here. */
  saveAnswer?: string;
  callModel: (req: ModelRequest) => Promise<ModelReply>;
  /** The whole registry, in `buildWikiRegistry` order: an `areas` run finds
   *  its work wiki here and builds its cross-wiki targets from all of it.
   *  `entry` replaces its namesake, or is appended. Absent ⇒ `entry` alone. */
  registry?: readonly WikiRegistryEntry[];
  /** `WIKI_JIRA_SNAPSHOT_DIR` for an `areas` run. */
  jiraSnapshotDir?: string | null;
  /** A `.wiki-reader.json` read in place of the wiki's own (a wiki whose
   *  block is not written yet), its `rootAliases` included. */
  readerConfig?: string;
  inputs?: WarmInputDeps;
  now?: () => number;
}

/** What `--save-answer` writes and `--answer` replays. */
export interface SavedAnswer {
  nowMs: number;
  prompt: string;
  text: string;
  model?: string;
}

/** Parse a `--save-answer` file; throws on another shape. */
export function parseSavedAnswer(text: string): SavedAnswer {
  const raw = JSON.parse(text) as Partial<SavedAnswer>;
  if (typeof raw.nowMs !== "number" || typeof raw.prompt !== "string" || typeof raw.text !== "string") {
    throw new Error("not a --save-answer file (needs nowMs, prompt and text)");
  }
  return { nowMs: raw.nowMs, prompt: raw.prompt, text: raw.text, ...(typeof raw.model === "string" ? { model: raw.model } : {}) };
}

/** An in-memory attempt store. */
export function memoryStateStore(): WorkMapStateStore {
  const states = new Map<string, WorkMapState>();
  return {
    async read(wiki) {
      return states.get(wiki.toLowerCase()) ?? null;
    },
    async record(wiki, a: WorkMapAttempt) {
      const prev = states.get(wiki.toLowerCase());
      const next: WorkMapState = {
        wiki,
        attempts: [a, ...(prev?.attempts ?? [])],
        ...(a.outcome === "ok" ? { lastSuccessAt: a.at } : prev?.lastSuccessAt !== undefined ? { lastSuccessAt: prev.lastSuccessAt } : {}),
      };
      states.set(wiki.toLowerCase(), next);
      return next;
    },
  };
}

/** Symlinks `canonical` follows before it gives up (the kernel's own bound). */
const SYMLINK_HOPS_MAX = 40;

/**
 * `file` with every symlink resolved, component by component, the last one
 * included: a link is read (`lstat` + `readlink`) whether or not its target
 * exists, so a dangling link is followed to where a write through it would
 * land. The first component that does not exist ends the walk, and the rest is
 * appended as written (nothing below it can be a link). Throws on any other
 * error, or past `SYMLINK_HOPS_MAX` links.
 */
function canonical(file: string): string {
  const parts = (p: string) => p.split(path.sep).filter((x) => x !== "" && x !== ".");
  let todo = parts(path.isAbsolute(file) ? file : path.join(process.cwd(), file));
  let cur = path.parse(path.resolve(file)).root;
  let hops = 0;
  while (todo.length > 0) {
    const part = todo.shift()!;
    if (part === "..") {
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, part);
    let st;
    try {
      st = lstatSync(next);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return path.join(next, ...todo);
      throw err;
    }
    if (!st.isSymbolicLink()) {
      cur = next;
      continue;
    }
    if (++hops > SYMLINK_HOPS_MAX) throw new Error(`more than ${SYMLINK_HOPS_MAX} symlinks in ${file}`);
    const target = readlinkSync(next);
    if (path.isAbsolute(target)) cur = path.parse(target).root;
    todo = [...parts(target), ...todo];
  }
  return cur;
}

/**
 * Is `file` inside `root`? Decided by filesystem identity, not by comparing
 * path strings: `file` is resolved (`canonical`), then every existing ancestor
 * of it, itself included, is `stat`ed, and it is inside when one of them is the
 * root directory (same `dev` and `ino`). That holds whatever spelling reaches
 * the root: a case variant on a case-insensitive volume, NFD for NFC, a
 * symlink, `/tmp` for `/private/tmp`. A missing ancestor is skipped; any
 * other error counts as inside (unsure ⇒ refused). Not covered: a `..` after a
 * missing component (`canonical` joins the rest as text) and a hard link.
 */
export const isInsideDir = (root: string, file: string) => {
  try {
    const r = statSync(root);
    let cur = canonical(file);
    for (;;) {
      try {
        const st = statSync(cur);
        if (st.dev === r.dev && st.ino === r.ino) return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      const up = path.dirname(cur);
      if (up === cur) return false;
      cur = up;
    }
  } catch {
    return true;
  }
};

export function dryRunDeps(opts: DryRunOptions): WorkMapRunDeps {
  const root = path.resolve(opts.entry.root);
  for (const [flag, file] of [["--out", opts.out], ["--save-answer", opts.saveAnswer]] as const) {
    if (file && isInsideDir(root, file)) throw new Error(`${flag} ${file} is inside the wiki root (or could not be resolved); the dry run writes nothing there`);
  }
  const mapPath = path.join(root, WORK_MAP_FILE);
  const configPath = path.join(root, WIKI_READER_FILE);
  const self = { ...opts.entry, root };
  const others = opts.registry ?? [];
  const registry = others.some((e) => e.name.toLowerCase() === self.name.toLowerCase())
    ? others.map((e) => (e.name.toLowerCase() === self.name.toLowerCase() ? self : e))
    : [...others, self];
  const readOrNull = async (file: string) => {
    try {
      return await readFile(file, "utf8");
    } catch {
      return null;
    }
  };
  // A given --previous must be a map of this wiki's kind: one that reads as
  // none would turn the run into a first run without saying so.
  const readPrevious = async (file: string) => {
    const text = await readOrNull(file);
    if (text === null) throw new Error(`--previous ${file} could not be read`);
    const stored = readMapFile(text);
    if (!stored) throw new Error(`--previous ${file} is not a work map file`);
    const kind = workMapKindFromReaderText(await readOrNull(opts.readerConfig ?? configPath));
    if (kind.ok && stored.kind !== kind.kind) throw new Error(`--previous ${file} is a ${stored.kind} map, not a ${kind.kind} map`);
    return text;
  };
  let startedAt = 0;
  return {
    config: {
      workMapWikis: [opts.entry.name],
      workMapModel: opts.model,
      ...(opts.effort ? { workMapEffort: opts.effort } : {}),
      schedulerEnabled: true,
      profile: opts.profile,
      ...(opts.jiraSnapshotDir !== undefined ? { jiraSnapshotDir: opts.jiraSnapshotDir } : {}),
    },
    now: () => (startedAt = opts.answer ? opts.answer.nowMs : (opts.now ?? Date.now)()),
    registry: () => registry,
    inputs: opts.inputs ?? realWarmInputDeps(),
    readText: async (abs) => {
      if (path.resolve(abs) === mapPath) return opts.previous ? readPrevious(opts.previous) : null;
      if (opts.readerConfig && path.resolve(abs) === configPath) return readOrNull(opts.readerConfig);
      return readOrNull(abs);
    },
    // With no --previous the map at the root is hidden: it reads as missing in
    // every way, or the run would refuse it as a map it cannot read. The
    // wiki's own earlier list is read and, like the map, never written.
    readStored: async (abs) => {
      if (path.resolve(abs) !== mapPath) return readFileState(abs);
      return opts.previous ? { kind: "text", text: await readPrevious(opts.previous) } : { kind: "missing" };
    },
    exists: async (abs) => (path.resolve(abs) === mapPath ? !!opts.previous : Bun.file(opts.readerConfig && path.resolve(abs) === configPath ? opts.readerConfig : abs).exists()),
    model: async (req) => {
      if (opts.answer) {
        if (opts.answer.prompt !== req.prompt) throw new Error("the digest differs from the saved prompt (the wiki or --previous changed); a replay would misread its short ids");
        return { text: opts.answer.text, model: opts.answer.model ?? req.model };
      }
      const reply = await opts.callModel(req);
      if (opts.saveAnswer) {
        const saved: SavedAnswer = { nowMs: startedAt, prompt: req.prompt, text: reply.text, ...(reply.model ? { model: reply.model } : {}) };
        await mkdir(path.dirname(opts.saveAnswer), { recursive: true });
        await writeFile(opts.saveAnswer, JSON.stringify(saved));
      }
      return reply;
    },
    write: async (w) => {
      await mkdir(path.dirname(opts.out), { recursive: true });
      await writeFile(opts.out, w.content);
      return { outcome: "written" };
    },
    commit: null,
    state: memoryStateStore(),
  };
}
