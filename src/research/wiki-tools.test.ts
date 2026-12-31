/**
 * The wiki read tools over the research MCP server's HTTP endpoint
 * (`/mcp/<bot>`): `tools/list` and `tools/call` for a bot with two wikis, an
 * unknown wiki, a wiki that turned read-only after registration, a bot with
 * no wiki, and an authenticating instance. Real temp git repos, invented content.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { __setAuthPolicyForTest } from "../auth/policy.ts";
import { realGit, type GitRun } from "../wiki/decision-triage/git.ts";
import { __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import { botWikis, type WikiRegistryEntry } from "../wiki/registry.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { ResearchMcpServer } from "./mcp-server.ts";
import { resolveToolWiki, wikiGrepTool, wikiHistoryTool, wikiReadTool } from "./wiki-tools.ts";

let base = "";
let one = "";
let two = "";
const server = new ResearchMcpServer(0);

async function makeWiki(root: string, files: Record<string, string>) {
  await mkdir(root, { recursive: true });
  const git = (...a: string[]) => realGit(root, ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a]);
  await git("init", "-q", "-b", "main");
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  }
  await git("add", "-A");
  const res = await git("commit", "-q", "-m", "add CASE-7");
  if (!res.ok) throw new Error(res.stderr);
}

async function connect(bot: string) {
  const client = new Client({ name: "wiki-tools-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp/${bot}`)));
  return client;
}

const textOf = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text);

beforeAll(async () => {
  base = await realpath(await testTempDir(path.join(tmpdir(), "muninn-wiki-tools-")));
  one = path.join(base, "one");
  two = path.join(base, "two");
  await makeWiki(one, { "plans/ferry.md": "# Ferry\n\nCASE-7 is the ferry case.\n", "log.md": "- CASE-7 logged\n" });
  await makeWiki(two, { "notes/kai — ære.md": "Kai\nCASE-7 at the quay\n" });
  await writeFile(path.join(one, "draft.md"), "CASE-7 untracked\n");
  // The registry as `index.ts` reads it: the bot's own wiki, an extra pinned to it, one pinned elsewhere.
  const registry: WikiRegistryEntry[] = [
    { name: "harbour", root: one, source: "bot" },
    { name: "Quay-Wiki", root: two, source: "extra", synthesisBot: "HARBOUR" },
    { name: "other", root: one, source: "extra", synthesisBot: "someone" },
  ];
  server.registerBot({ botName: "harbour", knowledgeApiUrl: "http://127.0.0.1:1", wikis: botWikis(registry, "harbour", () => false) });
  server.registerBot({ botName: "solo", knowledgeApiUrl: "http://127.0.0.1:1", wikis: [{ name: "quay", root: two }] });
  server.registerBot({ botName: "plain", knowledgeApiUrl: "http://127.0.0.1:1", wikis: botWikis(registry, "plain", () => false) });
  server.start();
});

afterEach(() => {
  __setReadonlyWikiRootsForTest();
  __setAuthPolicyForTest(null);
});

afterAll(async () => {
  await server.stop();
  await rm(base, { recursive: true, force: true });
});

describe("botWikis", () => {
  test("the bot's own wiki and the extras pinned to it, ignoring case; a read-only root left out", () => {
    const registry: WikiRegistryEntry[] = [
      { name: "harbour", root: "/w/one", source: "bot" },
      { name: "Quay", root: "/w/two", source: "extra", synthesisBot: "Harbour" },
      { name: "other", root: "/w/three", source: "extra" },
      { name: "pier", root: "/w/four", source: "bot", synthesisBot: "harbour" },
    ];
    expect(botWikis(registry, "HARBOUR", () => false)).toEqual([
      { name: "harbour", root: "/w/one" },
      { name: "Quay", root: "/w/two" },
    ]);
    expect(botWikis(registry, "harbour", (r) => r === "/w/two")).toEqual([{ name: "harbour", root: "/w/one" }]);
    expect(botWikis(registry, "nobody", () => false)).toEqual([]);
  });
});

describe("ResearchMcpServer.servesWikiTools", () => {
  test("true only while running, with MUNINN_AUTH=off and a live wiki registered for that bot", async () => {
    expect(server.servesWikiTools("harbour")).toBe(true);
    expect(server.servesWikiTools("HARBOUR")).toBe(false); // the URL's bot name is exact
    expect(server.servesWikiTools("plain")).toBe(false);
    expect(server.servesWikiTools("nobody")).toBe(false);
    __setReadonlyWikiRootsForTest([two]);
    expect(server.servesWikiTools("solo")).toBe(false);
    __setReadonlyWikiRootsForTest();
    __setAuthPolicyForTest({ mode: "entra", authenticating: true });
    expect(server.servesWikiTools("harbour")).toBe(false);
    __setAuthPolicyForTest(null);
    const idle = new ResearchMcpServer(0);
    idle.registerBot({ botName: "harbour", knowledgeApiUrl: "http://127.0.0.1:1", wikis: [{ name: "harbour", root: one }] });
    expect(idle.servesWikiTools("harbour")).toBe(false);
  });
});

describe("a word that stands only in the page map", () => {
  const NOTE = (how: string) => `\n(.page-map.json, each page's title and place on the map, was left out of this search. Pass ${how} ".page-map.json" to look there.)`;
  const wiki = async (name: string, files: Record<string, string>) => {
    await makeWiki(path.join(base, name), files);
    return [{ name, root: path.join(base, name) }];
  };
  const MAP = { ".page-map.json": '{"title":"Lantern"}\n', "a.md": "Kai\n" };

  test("wiki_grep over the whole wiki says that the file was left out, with a hit and without", async () => {
    const w = await wiki("mapped-grep", MAP);
    for (const glob of [undefined, "", ".", "./"]) {
      const scope = glob ? ` (files matching ${glob})` : "";
      expect(textOf(await wikiGrepTool(w, { pattern: "Lantern", glob }))).toBe(`No tracked file in "mapped-grep"${scope} has a line matching "Lantern".${NOTE("glob")}`);
      expect(textOf(await wikiGrepTool(w, { pattern: "Kai", glob }))).toBe(`1 matching line(s) in 1 file(s) of "mapped-grep"${scope}:\na.md:1: Kai${NOTE("glob")}`);
    }
    // The way it names does reach the file, and nothing was left out then.
    expect(textOf(await wikiGrepTool(w, { pattern: "Lantern", glob: ".page-map.json" }))).toBe('1 matching line(s) in 1 file(s) of "mapped-grep" (files matching .page-map.json):\n.page-map.json:1: {"title":"Lantern"}');
    expect(textOf(await wikiGrepTool(w, { pattern: "Lantern", glob: "a.md" }))).toBe('No tracked file in "mapped-grep" (files matching a.md) has a line matching "Lantern".');
  });

  test("wiki_history without a path says it too", async () => {
    const w = await wiki("mapped-history", MAP);
    expect(textOf(await wikiHistoryTool(w, { term: "Lantern" }))).toBe(`No commit in "mapped-history" added or removed "Lantern".${NOTE("path")}`);
    expect(textOf(await wikiHistoryTool(w, { term: "Kai" }))).toEndWith(`\n  files: a.md${NOTE("path")}`);
    const there = textOf(await wikiHistoryTool(w, { term: "Lantern", path: ".page-map.json" }));
    expect(there).toEndWith("\n  files: .page-map.json");
    expect(textOf(await wikiHistoryTool(w, { term: "Lantern", path: "a.md" }))).toBe('No commit in "mapped-history" added or removed "Lantern".');
    // Cut before one whole commit: an error, and the file was left out of that search as well.
    const git: GitRun = async (cwd, args, opts) => (args.includes("log") ? { ok: true, stdout: "", capped: true } : realGit(cwd, args, opts));
    expect(textOf(await wikiHistoryTool(w, { term: "Kai" }, { git }))).toEndWith(NOTE("path"));
  });

  test("a wiki with no such file at its root, or one git does not track, gets the words it got before", async () => {
    const nested = await wiki("mapped-nested", { "sub/.page-map.json": '{"title":"Lantern"}\n' });
    expect(textOf(await wikiGrepTool(nested, { pattern: "Lantern" }))).toBe('1 matching line(s) in 1 file(s) of "mapped-nested":\nsub/.page-map.json:1: {"title":"Lantern"}');
    const untracked = await wiki("mapped-untracked", { "a.md": "Kai\n" });
    await writeFile(path.join(base, "mapped-untracked", ".page-map.json"), MAP[".page-map.json"]);
    expect(textOf(await wikiGrepTool(untracked, { pattern: "Lantern" }))).toBe('No tracked file in "mapped-untracked" has a line matching "Lantern".');
    expect(textOf(await wikiHistoryTool(untracked, { term: "Lantern" }))).toBe('No commit in "mapped-untracked" added or removed "Lantern".');
  });

  test("when git does not say whether the file is tracked, the line is there", async () => {
    const git: GitRun = async (cwd, args, opts) => (args.includes("ls-files") ? { ok: false, stdout: "", timedOut: true } : realGit(cwd, args, opts));
    expect(textOf(await wikiGrepTool([{ name: "quay", root: two }], { pattern: "Lantern" }, { git }))).toEndWith(NOTE("glob"));
  });

  test("the descriptions say it", async () => {
    const client = await connect("harbour");
    try {
      const { tools } = await client.listTools();
      for (const name of ["wiki_grep", "wiki_history"]) expect(tools.find((t) => t.name === name)?.description).toContain(".page-map.json");
    } finally {
      await client.close();
    }
  });
});

describe("over HTTP on /mcp/<bot>", () => {
  test("wiki_grep, then wiki_read on a returned non-ASCII path, then wiki_history", async () => {
    const client = await connect("harbour");
    try {
      const grep = textOf(await client.callTool({ name: "wiki_grep", arguments: { wiki: "quay-wiki", pattern: "CASE-7" } }));
      expect(grep).toBe('1 matching line(s) in 1 file(s) of "Quay-Wiki":\nnotes/kai — ære.md:2: CASE-7 at the quay');
      const read = textOf(await client.callTool({ name: "wiki_read", arguments: { wiki: "Quay-Wiki", path: "notes/kai — ære.md" } }));
      expect(read).toBe('notes/kai — ære.md (wiki "Quay-Wiki"), lines 1–2 of 2:\n1: Kai\n2: CASE-7 at the quay');
      const own = textOf(await client.callTool({ name: "wiki_grep", arguments: { wiki: "harbour", pattern: "CASE-7", maxResults: 1 } }));
      // draft.md is untracked: not found. The cap's line counts what is past it.
      expect(own).toBe('2 matching line(s) in 2 file(s) of "harbour":\nlog.md:1: - CASE-7 logged\n… 1 more line(s) past the cap of 1, and 1 more file(s) with no line shown. Narrow with glob or a longer pattern, or raise maxResults.');
      const hist = textOf(await client.callTool({ name: "wiki_history", arguments: { wiki: "harbour", term: "CASE-7" } }));
      expect(hist).toContain("1 commit(s) in \"harbour\"");
      expect(hist).toContain("files: log.md, plans/ferry.md");
    } finally {
      await client.close();
    }
  });
  test("a wiki whose root turned read-only after registration is refused on the call", async () => {
    const client = await connect("harbour");
    try {
      __setReadonlyWikiRootsForTest([two]);
      const res = await client.callTool({ name: "wiki_grep", arguments: { wiki: "Quay-Wiki", pattern: "CASE-7" } });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toBe('unknown wiki "Quay-Wiki". Allowed: "harbour".');
    } finally {
      await client.close();
    }
  });
  test("a bot whose only wiki is read-only at session start gets no wiki tools", async () => {
    __setReadonlyWikiRootsForTest([two]);
    const client = await connect("solo");
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["research_knowledge"]);
    } finally {
      await client.close();
    }
  });
  test("an authenticating instance registers no wiki tools", async () => {
    __setAuthPolicyForTest({ mode: "entra", authenticating: true });
    const client = await connect("harbour");
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["research_knowledge"]);
    } finally {
      await client.close();
    }
  });
});
