/**
 * The melosys bot on several models over the fag wiki: one round, every
 * question to every arm, through `processMessage` as muninn main runs it.
 * The runner and its rules: `src/benchmarks/model-bench/`.
 *
 *   bun scripts/model-bench.ts prepare --melosys-muninn <checkout> --bench <dir> --wiki-root <staging copy>
 *       [--yggdrasil-url <http://127.0.0.1:…/mcp>]
 *   bun scripts/model-bench.ts run --bench <dir> --questions <file> --arms <file> --out <dir>
 *       [--copilot-login <login>] [--vertex-base-url <…/endpoints/openapi>] [--prod-ref <sha>] [--seed <n>] [--no-warmup]
 *
 * A question is put as typed, or with `"kind": "analysis"` / `"jira-draft"` as
 * the pod builds those turns (`src/benchmarks/model-bench/turn.ts`).
 *
 * Every path but the checkout must be outside every git repo: the questions,
 * the pages and the answers stay on this machine. `run` needs a database
 * (`DATABASE_URL`, a throwaway one) and, in the environment, WIKI_MODEL_ROOTS,
 * WIKI_READONLY_ROOTS and WIKI_EXTRA naming the staging copy, and WIKI_READER_BASE_URL.
 */
import { parseArgs } from "node:util";
import { prepareBenchFolder } from "../src/benchmarks/model-bench/bench-folder.ts";
import { runRound } from "../src/benchmarks/model-bench/run.ts";
import { exitOnInterrupt } from "../src/benchmarks/model-bench/interrupt.ts";

const [command, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    "melosys-muninn": { type: "string" },
    bench: { type: "string" },
    "wiki-root": { type: "string" },
    "yggdrasil-url": { type: "string" },
    questions: { type: "string" },
    arms: { type: "string" },
    out: { type: "string" },
    "copilot-login": { type: "string" },
    "vertex-base-url": { type: "string" },
    "prod-ref": { type: "string" },
    seed: { type: "string" },
    "no-warmup": { type: "boolean" },
  },
});

function need(name: keyof typeof values): string {
  const v = values[name];
  if (typeof v !== "string" || !v) {
    console.error(`--${name} is required`);
    process.exit(2);
  }
  return v;
}

try {
  if (command === "prepare") {
    const source = await prepareBenchFolder({
      melosysMuninnDir: need("melosys-muninn"),
      benchDir: need("bench"),
      wikiRoot: need("wiki-root"),
      muninnRoot: `${import.meta.dir}/..`,
      yggdrasilUrl: values["yggdrasil-url"],
    });
    console.log(`prepared from melosys-muninn ${source.melosysMuninnCommit}${source.melosysMuninnDirty ? " (dirty)" : ""}, content hash ${source.contentHash}`);
    console.log(`code search (yggdrasil): ${source.yggdrasilUrl ?? "none in .mcp.json"}`);
    console.log(`P3 root (keep it out of WIKI_MODEL_ROOTS and WIKI_READONLY_ROOTS): ${source.refusedRoot}`);
  } else if (command === "run") {
    exitOnInterrupt();
    const seed = values.seed === undefined ? undefined : Number(values.seed);
    if (seed !== undefined && !Number.isInteger(seed)) throw new Error("--seed must be an integer");
    const { roundDir } = await runRound({
      benchDir: need("bench"),
      questionsPath: need("questions"),
      armsPath: need("arms"),
      outDir: need("out"),
      copilotLogin: values["copilot-login"],
      vertexBaseUrl: values["vertex-base-url"],
      prodRef: values["prod-ref"],
      seed,
      warmup: !values["no-warmup"],
    });
    console.log(`round written to ${roundDir}`);
  } else {
    console.error("usage: bun scripts/model-bench.ts prepare|run …  (see the header of this file)");
    process.exit(2);
  }
  process.exit(0);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
