import { test, expect } from "bun:test";
import { renderModelsPage } from "./models-page.ts";
import { VERTEX_NOTE_TEXT } from "../models-overview.ts";

/**
 * `/models` renders its client half as JavaScript inside a TypeScript TEMPLATE
 * LITERAL, which `tsc` does not parse — so a quoting mistake in that string is
 * invisible to the typecheck AND to every unit test that only greps the output.
 *
 * That is not hypothetical. A note added on this page read
 * `'… a bot\\'s wikiDir'`: inside a template literal `\\'` is an escape FOR the
 * apostrophe, so the emitted JS was `'… a bot's wikiDir'` — an unterminated
 * string that took the WHOLE fourth script block with it. Every renderer in it
 * (Machine card, roles, wiki synthesis, pipeline rows, the poll) was dead in the
 * browser while the server happily returned 200 and the suite stayed green.
 *
 * So: parse every inline block. `new Function` compiles without executing, which
 * is exactly the check the browser performs before running any of it.
 */
test("every inline script on /models parses as JavaScript", async () => {
  const html = await renderModelsPage();
  const blocks = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1] as string,
  );
  // A guard on the guard: a regex that matched nothing would pass forever.
  expect(blocks.length).toBeGreaterThanOrEqual(3);
  expect(blocks.join("").length).toBeGreaterThan(10_000);
  const failures: string[] = [];
  blocks.forEach((body, i) => {
    try {
      new Function(body);
    } catch (err) {
      failures.push(`block ${i}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  expect(failures).toEqual([]);
});


/**
 * The rendered page must USE the shared note map, not a copy of it.
 *
 * Without this, deleting the `${JSON.stringify(VERTEX_NOTE_TEXT)}` interpolation
 * and hand-writing the object literal back into the view — with a sentence
 * wrong — was measured fully GREEN, tsc included: the map kept passing its own
 * tests in `models-overview.test.ts` while the card rendered something else.
 * That is the "fix inert where it matters, tests stay green" shape exactly, and
 * inlining to drop an import is a plausible future edit.
 */
test("/models renders the shared Vertex note sentences, not a copy", async () => {
  const html = await renderModelsPage();
  for (const sentence of Object.values(VERTEX_NOTE_TEXT)) {
    expect(html).toContain(sentence);
  }
});

/**
 * The Machine card's read-only rows, run from the page's own inline script with a
 * stub DOM: a `WIKI_MODEL_ROOTS` root gets its own row with the allowed form, and
 * is never listed under "never sent to a model".
 */
async function renderMachineCard(machine: Record<string, unknown>): Promise<string> {
  const html = await renderModelsPage();
  const block = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] as string)
    .find((b) => b.includes("function renderMachine("))!;
  const from = block.indexOf("function machineRow(");
  const to = block.indexOf("function renderWiki(");
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const body = { innerHTML: "" };
  const run = new Function(
    "document",
    "esc",
    "data",
    block.slice(from, to) + "\nrenderMachine(data);",
  );
  const esc = (v: unknown) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  run({ getElementById: () => body }, esc, { machine: { hostname: "h", schedulerEnabled: true, wikiWriteOwner: true, bots: [], wikis: [], wikisKnown: true, readonlyRootsUnmatched: [], ...machine } });
  return body.innerHTML;
}

test("Machine card: a model root is listed with the allowed form, an unlisted read-only root keeps the old", async () => {
  const both = await renderMachineCard({ readonlyRoots: ["/w/fag", "/w/memory"], modelRoots: ["/w/fag"], readonlyRootsClosed: ["/w/memory"], modelRootsRefused: [] });
  const closedRow = both.slice(both.indexOf("Read-only wikis"), both.indexOf("model-allowed"));
  expect(closedRow).toContain("never sent to a model");
  expect(closedRow).toContain("/w/memory");
  expect(closedRow).not.toContain("/w/fag");
  const modelRow = both.slice(both.indexOf("Read-only, model-allowed wikis"));
  expect(modelRow).toContain("the bot's search tool may send their pages to the model");
  expect(modelRow).toContain("/w/fag");
  expect(modelRow).not.toContain("never sent");

  const onlyModel = await renderMachineCard({ readonlyRoots: ["/w/fag"], modelRoots: ["/w/fag"], readonlyRootsClosed: [], modelRootsRefused: [] });
  expect(onlyModel).not.toContain("never sent");
  expect(onlyModel).not.toContain("none matched");

  const old = await renderMachineCard({ readonlyRoots: ["/w/memory"], modelRoots: [], readonlyRootsClosed: ["/w/memory"], modelRootsRefused: [] });
  expect(old).toContain("WIKI_READONLY_ROOTS — never written, never sent to a model or the web");
  expect(old).not.toContain("model-allowed");

  const refused = await renderMachineCard({ readonlyRoots: [], modelRoots: [], readonlyRootsClosed: [], modelRootsRefused: [{ root: "~/rw", reason: "starts with ~, which the bot's tool does not expand" }] });
  expect(refused).toContain("Model roots refused");
  expect(refused).toContain("~/rw");
  expect(refused).toContain("<code>~/rw</code> (starts with ~, which the bot's tool does not expand)");
});

test("Machine card: the rows follow the server's served-root split, and an unmatched model entry gets a warn row", async () => {
  // WIKI_EXTRA serves /w/fag through a symlink: the reader shows the closed
  // texts, so the card must list it as closed, and the model entry as unmatched.
  const drift = await renderMachineCard({ readonlyRoots: ["/w/fag"], modelRoots: [], readonlyRootsClosed: ["/w/fag"], modelRootsUnmatched: ["/w/fag"], modelRootsRefused: [] });
  expect(drift).toContain("WIKI_READONLY_ROOTS — never written, never sent to a model or the web: <code>/w/fag</code>");
  expect(drift).not.toContain("Read-only, model-allowed wikis");
  const unmatchedRow = drift.slice(drift.indexOf("Model roots unmatched"));
  expect(drift).toContain("Model roots unmatched");
  expect(unmatchedRow).toContain("/w/fag");
  expect(unmatchedRow).toContain('<div class="lc-note warn">WIKI_MODEL_ROOTS entry no registered wiki is served at');
  expect(unmatchedRow).toContain('<span class="lc-val warn">1</span>');

  // One root serving a model-allowed and a closed wiki is on both rows.
  const mixed = await renderMachineCard({ readonlyRoots: ["/w/fag"], modelRoots: ["/w/fag"], readonlyRootsClosed: ["/w/fag"], modelRootsUnmatched: [], modelRootsRefused: [] });
  expect(mixed).toContain("never sent to a model or the web: <code>/w/fag</code>");
  expect(mixed).toContain("Read-only, model-allowed wikis");
  expect(mixed).not.toContain("Model roots unmatched");
});
