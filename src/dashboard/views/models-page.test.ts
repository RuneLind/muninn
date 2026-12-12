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

/**
 * The Sources card's re-read loop, run from the page's own inline script with a fake clock
 * and a `/api/wiki/sources/overview` that never answers: the read is aborted at the table's
 * 30 s bound as a failed one, and the card reads again on row 6's 15 s.
 */
test("/models' Sources card aborts a read that never answers and reads again", async () => {
  const html = await renderModelsPage();
  const block = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] as string)
    .find((b) => b.includes("function loadSources("))!;
  const from = block.indexOf("var decideSourcesRefresh");
  const to = block.indexOf("var SOURCE_RUN_PATH");
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  let now = 1_000_000;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  /** When each read was sent, and when it was aborted (null: not, or sent without a signal). */
  const reads: { sentAt: number; abortedAt: number | null }[] = [];
  const fakeFetch = (_url: string, init?: { signal?: AbortSignal }) => {
    const read = { sentAt: now, abortedAt: null as number | null };
    reads.push(read);
    return new Promise((_r, reject) =>
      init?.signal?.addEventListener("abort", () => {
        read.abortedAt = now;
        reject(new Error("aborted"));
      }),
    );
  };
  const run = new Function(
    "document",
    "esc",
    "fetch",
    "setTimeout",
    "clearTimeout",
    "Date",
    block.slice(from, to) + "\nreturn refreshSourcesCard;",
  );
  const refresh = run(
    { visibilityState: "visible", getElementById: () => null },
    (v: unknown) => String(v),
    fakeFetch,
    (fn: () => void, ms: number) => (timers.push({ at: now + ms, fn, id: nextId }), nextId++),
    (id: number) => (timers = timers.filter((t) => t.id !== id)),
    { now: () => now },
  ) as (trigger: string) => void;
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await settle();
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      timers = timers.filter((t) => t !== due);
      due.fn();
    }
    now = end;
    await settle();
  };
  refresh("mount");
  await advance(0);
  const start = now;
  await advance(44_999);
  expect(reads.length).toBe(1); // aborted at 30 s and counted failed: row 6's 15 s, not the 60 s idle read
  await advance(1);
  expect(reads.length).toBe(2);
  expect(reads[0]!.abortedAt).toBe(start + 30_000); // not at 29.999 s
  expect(reads[1]!.abortedAt).toBeNull();
  refresh("reload"); // a forced read replaces the one in flight, and aborts it
  await advance(0);
  expect(reads.length).toBe(3);
  expect(reads[1]!.abortedAt).toBe(now);
});
