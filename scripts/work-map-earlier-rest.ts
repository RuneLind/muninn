#!/usr/bin/env bun
/**
 * Ask the organizer's model once about the pages no effort holds, and put the
 * answer into the wiki's earlier list after a person has read it (plan
 * `muninn-wiki-rail-tabs`, PR 4).
 *
 *   bun scripts/work-map-earlier-rest.ts --wiki <name or root>
 *       free: the pages it would ask about, as the model would see them, the
 *       ones it leaves out, and the prompt's size. Writes nothing.
 *   … --run [--replace] [--answer <file>]
 *       PAID: one model call. The raw answer is saved in
 *       ~/.muninn/work-map/rest/, then written as `.work-map-preview.json` in
 *       the wiki, which the rail's Earlier tab shows. `--answer` works through
 *       a saved answer instead, with no model call; `--replace` writes over a
 *       preview that exists. An answer that adds nothing writes none, and then
 *       `--replace` deletes the old one.
 *   … --apply
 *       free: writes the preview into `.work-map-earlier.json` and deletes it.
 *
 * All three need the mark the series script sets
 * (`scripts/work-map-earlier-series.ts --apply`). `--run` needs this checkout's
 * `.env`: the wiki in `WORK_MAP_WIKIS` and in the registry, and, for the paid
 * call, the database for its trace. Name `.work-map-preview.json` in the wiki's
 * `.gitignore` before the first one.
 */

import { statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.ts";
import { railEarlierOf } from "../src/dashboard/views/components/wiki-effort-rail.ts";
import { closeDb, initDb } from "../src/db/client.ts";
import { sameWikiRoot } from "../src/wiki/readonly.ts";
import { getWikiRegistry } from "../src/wiki/registry-memo.ts";
import { EARLIER_PREVIEW_FILE, readPreview } from "../src/wiki/work-map/earlier-preview.ts";
import { additionsLine, additionTables, HOLDS_NUMBER, leftoverTables, leftOutTable, REST_PROMPT_MAX, restPromptChars } from "../src/wiki/work-map/earlier-rest.ts";
import { gatherRest, parseSavedRest, REST_TIMEOUT_MS, runRest, type HeldBy, type SavedRest } from "../src/wiki/work-map/earlier-rest-run.ts";
import { realWarmInputDeps } from "../src/wiki/work-map/inputs.ts";
import { realWorkMapModel } from "../src/wiki/work-map/run.ts";
import { applyPreviewFile } from "../src/wiki/work-map/write.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    wiki: { type: "string" },
    run: { type: "boolean", default: false },
    apply: { type: "boolean", default: false },
    replace: { type: "boolean", default: false },
    answer: { type: "string" },
  },
});
const wiki = values.wiki?.trim();
if (!wiki || (values.run && values.apply) || (!values.run && (values.replace || values.answer !== undefined))) {
  fail("usage: bun scripts/work-map-earlier-rest.ts --wiki <name or root> [--run [--replace] [--answer <file>] | --apply]");
}

const isDir = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const byRoot = wiki.includes(path.sep);
const entry = getWikiRegistry().find((e) => (byRoot ? sameWikiRoot(e.root, path.resolve(wiki)) : e.name.toLowerCase() === wiki.toLowerCase()));
const root = entry?.root ?? (byRoot ? path.resolve(wiki) : fail(`${wiki} is not a registered wiki here; pass its root`));
if (!isDir(root)) fail(`${root} is not a directory`);

/** The rail's own rule, so the list is the one behind «Not in an effort». */
const heldBy: HeldBy = ({ map, list, pages, now }) => {
  const rail = railEarlierOf(map, pages, now, list);
  return new Map([...rail.efforts, ...rail.within, ...rail.earlier]);
};

async function showInput(): Promise<void> {
  const gathered = await gatherRest(entry?.name ?? path.basename(root), root, { now: Date.now(), inputs: realWarmInputDeps(), heldBy });
  if (!gathered.ok) fail(gathered.reason);
  const { input } = gathered;
  const { titleOnly, withheld, withheldEfforts } = input.ask;
  const whole = input.leftOut.filter((l) => l.reason === HOLDS_NUMBER).length;
  const chars = restPromptChars(input.ask);
  console.log(
    [
      `# The pages in no effort in ${path.basename(root)}`,
      "",
      `${input.asked} pages to ask about, ${input.leftOut.length} left out. ${titleOnly.length} of the lines hold only a title.`,
      `An identity number kept back the text of ${withheld.length} ${withheld.length === 1 ? "page" : "pages"} and of ${withheldEfforts} ${withheldEfforts === 1 ? "effort" : "efforts"}, and ${whole} ${whole === 1 ? "page" : "pages"} whole.`,
      `The prompt is ${chars} characters, the instructions included. --run refuses one over ${REST_PROMPT_MAX}${chars > REST_PROMPT_MAX ? ", so it would refuse this" : ""}.`,
      ...(input.worked ? [] : ["claude-usage gave no worked times, so «newer than the map» reads git alone. --run refuses without them."]),
      ...((await readPreview(root)).kind === "none" ? [] : [`${EARLIER_PREVIEW_FILE} exists: --run refuses while it does, unless --replace is passed.`]),
      "",
      "## What the model would be sent",
      "",
      input.ask.text,
      "",
      ...leftOutTable(input.leftOut),
      "Nothing was sent or written. Pass --run to ask the model (paid).",
    ].join("\n"),
  );
}

async function run(): Promise<void> {
  let answer: { file: string; saved: SavedRest } | undefined;
  if (values.answer !== undefined) {
    try {
      answer = { file: path.resolve(values.answer), saved: parseSavedRest(await Bun.file(values.answer).text()) };
    } catch (err) {
      fail(`--answer ${values.answer}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!entry) fail(`${root} is not a registered wiki here, so --run cannot tell whether this machine may organize it`);
  const config = loadConfig();
  if (!answer) initDb(config);
  try {
    const out = await runRest(
      entry.name,
      { config, registry: getWikiRegistry, now: Date.now, inputs: realWarmInputDeps(), heldBy, model: realWorkMapModel(config, {}, REST_TIMEOUT_MS) },
      { replace: values.replace, ...(answer ? { answer } : {}) },
    );
    if (!out.ok) {
      console.error(`Stopped: ${out.reason}`);
      if (out.answerFile) console.error(`The answer is in ${out.answerFile}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      [
        `# The run over the rest of ${entry.name}`,
        "",
        `${additionsLine(out.additions)}. ${out.costUsd !== undefined ? `It cost $${out.costUsd.toFixed(2)}. ` : ""}The raw answer is in ${out.answerFile}.`,
        "",
        ...additionTables(out.additions),
        ...leftoverTables(out.left, out.input.leftOut),
        out.written ? `${EARLIER_PREVIEW_FILE} is written. Read it in the rail's Earlier tab, then run this with --apply.` : `It adds nothing, since ${out.nothing}. No preview was written${out.removed ? `, and the old ${EARLIER_PREVIEW_FILE} is gone` : ""}.`,
      ].join("\n"),
    );
  } finally {
    if (!answer) await closeDb();
  }
}

async function apply(): Promise<void> {
  const { wrote, additions, left } = await applyPreviewFile({ wikiDir: root, commitMessage: "work-map: put the rest into efforts" });
  if ("reason" in wrote) {
    console.error(`${wrote.outcome}: ${wrote.reason}`);
    process.exitCode = 1;
    return;
  }
  if (additions) console.log([`${additionsLine(additions)}.`, "", ...additionTables(additions)].join("\n"));
  console.log(wrote.outcome === "written" ? "Written." : "The list holds it all already.");
  console.log(left === undefined ? `${EARLIER_PREVIEW_FILE} is gone.` : `${EARLIER_PREVIEW_FILE} could not be taken away (${left}). Take it away by hand.`);
}

await (values.apply ? apply() : values.run ? run() : showInput());
