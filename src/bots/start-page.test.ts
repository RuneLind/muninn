import { afterEach, describe, expect, test } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { discoverAllBots } from "./config.ts";
import { openNoteTopics, shownLine } from "../wiki/open-notes.ts";
import { startPageFor, startPagesOf } from "./start-page-lookup.ts";
import { parseStartPage as parse, type StartPageConfig } from "./start-page.ts";

const GOOD = { wiki: "library", folders: ["concepts"], heading: "What do you want to know?" };

const parseStartPage = (raw: unknown) => parse(raw, shownLine);

describe("parseStartPage", () => {
  test("the smallest block, and a full one tidied", () => {
    expect(parseStartPage(GOOD)).toEqual({ startPage: { ...GOOD, examples: [] }, problems: [], unknown: [] });
    const full = { ...GOOD, folders: ["concepts/", "./entities", "concepts"], note: " No names ", openNote: " Not settled ", examples: ["Due date?", " Late fee? "] };
    expect(parseStartPage(full).startPage).toEqual({ ...GOOD, folders: ["concepts", "entities"], note: "No names", openNote: "Not settled", examples: ["Due date?", "Late fee?"] });
  });

  test.each([
    ["wiki", 3], ["wiki", " "], ["wiki", undefined],
    ["folders", "concepts"], ["folders", []], ["folders", ["../other"]], ["folders", ["/etc"]], ["folders", ["."]], ["folders", [1]],
    ["heading", undefined], ["heading", ["x"]],
    ["note", 1], ["note", null],
    ["openNote", ""], ["openNote", ["Not settled"]],
    ["examples", ["a", "b", "c", "d", "e"]], ["examples", "a"], ["examples", ["x".repeat(301)]], ["examples", [""]],
  ])("a wrong %s (%j) refuses the block and is named", (field, value) => {
    const { startPage, problems } = parseStartPage({ ...GOOD, [field]: value });
    expect(startPage).toBeUndefined();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith(`"startPage.${field}" must `);
  });

  test.each([
    ["one letter", "a"], ["two", "ab"], ["two, one an emoji", "🙂a"], ["over 100", "x".repeat(101)], ["no word", "..."], ["5,000 characters", "not settled ".repeat(400)],
    ["bold", "**Not settled**"], ["code", "`Not settled`"], ["struck out", "~~Not settled~~"], ["a link", "[Not settled](#a)"], ["a wikilink", "[[Not settled]]"],
    ["a heading", "# Not settled"], ["a bullet", "- Not settled"],
  ])("openNote takes plain words only, 3 to 100 characters: %s is refused", (_what, openNote) => {
    expect(parseStartPage({ ...GOOD, openNote })).toEqual({ problems: ['"startPage.openNote" must be plain words, 3 to 100 characters'], unknown: [] });
  });

  test.each([["abc", "abc"], ["x".repeat(100), "x".repeat(100)], ["🙂ab", "🙂ab"], [`🙂${"x".repeat(99)}`, `🙂${"x".repeat(99)}`], ["2026", "2026"], ["Ikke avklart — spør (fag)?", "Ikke avklart — spør (fag)?"], ["R&D: price < 3", "R&D: price < 3"], [" Not  settled\n", "Not settled"], ["Pa\u030a vent", "På vent"]])("openNote %j is taken as %j, and finds its notes", (openNote, kept) => {
    expect(parseStartPage({ ...GOOD, openNote })).toMatchObject({ startPage: { openNote: kept }, problems: [] });
    expect(openNoteTopics(`> [!note] Rye\n> ${openNote.trim()}`, kept)).toEqual(["Rye"]);
  });

  test.each([[null], [true], ["library"], [[GOOD]]])("%j is no block", (raw) => {
    expect(parseStartPage(raw)).toEqual({ problems: ['"startPage" must be an object'], unknown: [] });
  });

  test("a field nobody knows is told of, and the rest stands", () => {
    expect(parseStartPage({ ...GOOD, exmaples: ["a"] })).toMatchObject({ startPage: GOOD, unknown: ["exmaples"] });
    // A name every object has is no field of the block.
    expect(parseStartPage({ ...GOOD, toString: "x" })).toMatchObject({ startPage: GOOD, unknown: ["toString"] });
  });
});

describe("the bots' blocks", () => {
  const dirs: string[] = [];
  const before = process.env.MUNINN_BOTS_DIR;
  afterEach(async () => {
    await reset();
    if (before === undefined) delete process.env.MUNINN_BOTS_DIR;
    else process.env.MUNINN_BOTS_DIR = before;
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const write = (root: string, name: string, startPage: unknown) => {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "CLAUDE.md"), "x");
    writeFileSync(join(root, name, "config.json"), JSON.stringify({ model: "kept", startPage }));
  };

  /** The warnings from here on, as they are read. */
  const warnings = async () => {
    const lines: string[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => void (r.level === "warning" && lines.push(r.message.join(""))) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    return lines;
  };

  test("the log names the bot and each wrong or unknown field", async () => {
    const root = testTempDirSync(join(tmpdir(), "start-page-"));
    dirs.push(root);
    process.env.MUNINN_BOTS_DIR = root;
    const lines = await warnings();
    write(root, "ola", GOOD);
    discoverAllBots();
    expect(lines).toEqual([]);
    write(root, "ola", { ...GOOD, folders: "concepts", heading: 1, exmaples: ["a"] });
    discoverAllBots();
    expect(lines).toEqual([
      'Bot "ola" config.json "startPage" has unknown keys: exmaples (possible typo?)',
      'Bot "ola" config.json: "startPage.folders" must be a list of folders inside the wiki; "startPage.heading" must be a text. The block is not used',
    ]);
  });

  test("a wrong block never stops the bot, and an edit shows on the next look", () => {
    const root = testTempDirSync(join(tmpdir(), "start-page-"));
    dirs.push(root);
    process.env.MUNINN_BOTS_DIR = root;
    write(root, "ola", { ...GOOD, folders: "concepts" });
    expect(discoverAllBots().map((b) => [b.name, b.model, b.startPage])).toEqual([["ola", "kept", undefined]]);
    expect(startPageFor("library")).toBeUndefined();
    write(root, "ola", { ...GOOD, openNote: "**Not settled**" });
    expect(startPageFor("library")).toBeUndefined();
    write(root, "ola", GOOD);
    expect(startPageFor("Library")).toEqual({ bot: "ola", page: { ...GOOD, examples: [] } });
    expect(startPageFor("harbour")).toBeUndefined();
    expect(startPageFor(undefined)).toBeUndefined();
  });

  test("of two bots that name one wiki the first wins, and the log says so", async () => {
    const lines = await warnings();
    const page = { ...GOOD, examples: [] } as StartPageConfig;
    const bots = [{ name: "none" }, { name: "first", startPage: page }, { name: "second", startPage: { ...page, wiki: "LIBRARY" } }];
    expect([...startPagesOf(bots)].map(([wiki, hit]) => [wiki, hit.bot])).toEqual([["library", "first"]]);
    expect(lines).toEqual(['Bots "first" and "second" both have a startPage for wiki "LIBRARY": "first" is used']);
  });
});
