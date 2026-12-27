/** `who-says-what.ts` started as a program, with a stand-in for `claude` and one for huginn's search. No test calls a model. */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../src/test/temp-dir.ts";
import { allYes, claim, doc, listed } from "./who-says-what-fixtures.ts";

interface Start {
  bot?: object;
  args?: string[];
  /** The stand-in answers about a document only when `letGo` is called. */
  hold?: boolean;
  /** Files beside the bot, the collection and `claude`. */
  more?: Record<string, string>;
  /** What the search finds. */
  found?: string[];
}
/** Runs `main` in a process group of its own, as a terminal does. The stand-in notes how it was called. */
function start({ bot = {}, args = [], hold = false, more = {}, found = ["a"] }: Start = {}) {
  const dir = testTempDirSync(path.join(tmpdir(), "who-command-"));
  const put = (name: string, text: string) => (mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }), writeFileSync(path.join(dir, name), text, { mode: 0o755 }));
  mkdirSync(path.join(dir, "seen"));
  put("bots/trial/CLAUDE.md", "A made-up persona.");
  put("bots/trial/config.json", JSON.stringify(bot));
  put("bots/trial/.mcp.json", '{"mcpServers": {"none": {"command": "false"}}}');
  put("collections/youtube-summaries/documents/a.json", JSON.stringify(doc()));
  put("bin/claude", `#!${process.execPath}
    import { existsSync, renameSync, writeFileSync } from "node:fs";
    const prompt = process.argv.at(-1)!, id = crypto.randomUUID();
    // Given its name when it is whole, so that nobody reads half of it.
    writeFileSync("${dir}/" + id, JSON.stringify({ args: process.argv.slice(2, -1), env: process.env }));
    renameSync("${dir}/" + id, "${dir}/seen/" + id);
    const text = prompt.includes("BEGIN CARD") ? ${JSON.stringify(JSON.stringify(allYes))} : prompt.includes("Kites will fly") ? ${JSON.stringify(listed(claim()))} : '{"ways": ["kites"], "words": ["kite"]}';
    while (${hold} && !text.startsWith('{"ways"') && !existsSync("${dir}/go")) await Bun.sleep(10);
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: 0.01, duration_ms: 1, num_turns: 1, session_id: id, usage: { input_tokens: 1, output_tokens: 1 } }));`);
  for (const [name, text] of Object.entries(more)) put(name, text);
  const searches: [string, string][][] = [];
  const huginn = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: (req) => (searches.push([...new URL(req.url).searchParams]), Response.json({ results: found.map((id) => ({ collection: "youtube-summaries", id })) })),
  });
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "who-says-what.ts"), "--bot", "trial", "--question", "When will kites fly?", "--out", path.join(dir, "out"), "--collections", path.join(dir, "collections"), ...args], {
    cwd: dir, detached: true, stdout: "pipe", stderr: "pipe",
    env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, HOME: dir, MUNINN_BOTS_DIR: path.join(dir, "bots"), KNOWLEDGE_API_URL: huginn.url.origin, DATABASE_URL: process.env.DATABASE_URL, TRACING_ENABLED: "false" },
  });
  let said = "";
  const text = new TextDecoder();
  const heard = proc.stdout.pipeTo(new WritableStream({ write: (part) => void (said += text.decode(part, { stream: true })) }));
  const complained = new Response(proc.stderr).text();
  return {
    proc, dir, searches,
    seen: () => readdirSync(path.join(dir, "seen")).map((f) => JSON.parse(readFileSync(path.join(dir, "seen", f), "utf8")) as { args: string[]; env: Record<string, string> }),
    says: async (words: string) => { while (!said.includes(words)) await Bun.sleep(5); },
    letGo: () => put("go", ""),
    end: async () => { const code = await proc.exited; await heard; await huginn.stop(true); return { code, said, complained: await complained, folder: existsSync(path.join(dir, "out")) }; },
  };
}
/** Until the run waits for the answer about its one document. */
const collecting = async (run: ReturnType<typeof start>) => { while (run.seen().length < 2) await Bun.sleep(10); };

test("a whole run: how the search is asked, what reaches a call, and two documents that are not read", async () => {
  const run = start({
    found: ["a", "broken", "../outside"],
    // The third is a whole document, but its id leads out of the folder where huginn keeps them.
    more: { "collections/youtube-summaries/documents/broken.json": '{"text": "half', "collections/youtube-summaries/outside.json": JSON.stringify(doc(undefined, {}, "https://e.org/outside")) },
  });
  const { code, said } = await run.end();
  expect(code).toBe(0);
  expect(said).toContain("- Kept: 1\n");
  expect(said).toContain("- Left out because the file is missing or cannot be read: 2\n");
  const how = [["limit", "100"], ["rerank", "false"], ...["youtube", "vimeo", "tiktok"].map((from) => ["collection", `${from}-summaries`]), ["collection", "x-articles"]];
  expect(run.searches as string[][][]).toEqual([[["q", "When will kites fly?"], ...how], [["q", "kites"], ...how]]);
  expect(run.seen()).toHaveLength(4);
  for (const { args, env } of run.seen()) {
    expect(env).toMatchObject({ CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", DISABLE_PROMPT_CACHING: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8000" });
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--mcp-config");
  }
}, 20_000);

test("a bot whose connector gives no price is refused by name", async () => {
  await Promise.all(["copilot-sdk", "openai-compat"].map(async (connector) => {
    const run = start({ bot: { connector } });
    const { code, complained, folder } = await run.end();
    expect(complained).toContain(`The bot trial runs on ${connector}, which gives no price for a call`);
    expect([code, folder, run.seen()]).toEqual([1, false, []]);
  }));
  // This one gets to the first call, which is too dear for the limit, so no model is asked.
  const run = start({ bot: { connector: "claude-sdk" }, args: ["--max-usd", "0.001"] });
  expect(await run.end()).toMatchObject({ code: 1, said: expect.stringContaining("$0.00 of $0.00 is used"), folder: true });
}, 20_000);

test("a dry run takes any bot, says when the folder has a list, and looks for the long words of the question, or for all when none is long", async () => {
  const dry = (question: string, more: Start) => start({ args: ["--dry-run", "--question", question], ...more });
  const listed = dry("Who pays for it?", { bot: { connector: "copilot-sdk" }, more: { "out/documents.json": "{}" } });
  const [first, soups, gpt] = await Promise.all([listed.end(), dry("Who pays for soups?", { bot: { connector: "openai-compat" } }).end(), dry("Who has GPT?", {}).end()]);
  expect(first.code).toBe(0);
  expect(first.said).toStartWith(`${listed.dir}/out holds a list of documents already. What follows is for a new folder.\n`);
  expect(first.said).toMatch(/\n *\d+ characters {2}A talk on kites\n.*"nothingNear":0}, 1 to read\. To collect: at most about \$/);
  expect([soups.code, soups.folder]).toEqual([0, false]);
  expect(soups.said).toContain('"nothingNear":1}, 0 to read. ');
  expect(soups.said).not.toContain("new folder");
  // A capital inside a short word makes it a long one: «Who» stands in the talk, «GPT» does not.
  expect(gpt.said).toContain('"nothingNear":1}, 0 to read. ');
}, 20_000);

test("Ctrl-C says that the calls under way are lost, and they are", async () => {
  const run = start({ hold: true });
  await collecting(run);
  process.kill(-run.proc.pid, "SIGINT");
  const { code, said } = await run.end();
  expect(said).toContain(`To stop it without losing the calls under way: kill ${run.proc.pid}`);
  expect(said).toContain("Ctrl-C ends the calls under way too: their answers are lost, and each counts as the most it could cost.");
  expect(said).not.toContain("Stopping when the calls under way are done.");
  expect(said).toContain("A call failed: ");
  expect([code, said.includes("no known price, counted as the most they were thought to cost: 1")]).toEqual([1, true]);
}, 20_000);

test("`kill` lets the calls under way end, and keeps their answers", async () => {
  const run = start({ hold: true });
  await collecting(run);
  run.proc.kill("SIGTERM");
  await run.says("Stopping when the calls under way are done.");
  run.letGo();
  const { code, said } = await run.end();
  expect([code, run.seen().length, said.includes("- Read, with claims: 1"), said.includes("to cost: 0")]).toEqual([1, 2, true, true]);
}, 20_000);
