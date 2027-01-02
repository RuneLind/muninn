import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { configure, reset } from "@logtape/logtape";
import type { ClaudeExecResult } from "../ai/executor.ts";
import type { executeOneShot } from "../ai/one-shot.ts";
import { TOOL_OUTPUT_MAX_BYTES, truncateOutput } from "../ai/truncate-output.ts";
import { __setAuthPolicyForTest } from "../auth/policy.ts";
import type { Tracer } from "../tracing/tracer.ts";
import { retryClock } from "../ai/connectors/openai-compat-retry.ts";
import { answerStep, finishChunk, startFakeUpstream, textChunk, toolCallChunk } from "../test/fake-openai-upstream.ts";
import { driveBot, driveConfig, silentTracer } from "../test/one-shot-drive.ts";
import { loggedOn } from "../test/logged.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../wiki/registry-memo.ts";
import { __setModelWikiRootsForTest, __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import { sha256 } from "../utils/date-hash.ts";
import { __resetWikiCacheForTest, stripFrontmatter } from "../wiki/store.ts";
import { checkAnswerSources, listIn, type AnswerSourcesInput, type AnswerSourcesResult } from "./check.ts";
import { cutPage } from "./pieces.ts";
import { shownMarks } from "./shown.ts";
import { MAX_CHECKED_CLAIMS, SOURCE_CHECK_LIMIT_MS } from "./limits.ts";
import * as nearby from "./nearby.ts";
import * as pieces from "./pieces.ts";

const LOANS = `---
title: Loans at the library
---
# Loans

You may keep a book for **three weeks**.

- A film is lent for one week.

## Late fees

| Thing | Fee |
|---|---|
| Book | 5 kr |
`;
const ROOMS = "# Rooms\n\nA room is free for two hours.\n";

let library = "";
let archive = "";

beforeAll(async () => {
  const root = await testTempDir(path.join(tmpdir(), "answer-sources-"));
  library = path.join(root, "library");
  archive = path.join(root, "archive");
  for (const dir of [library, archive]) await mkdir(path.join(dir, "concepts"), { recursive: true });
  await writeFile(path.join(library, "concepts/Loans.md"), LOANS);
  await writeFile(path.join(library, "concepts/Rooms.md"), ROOMS);
  await writeFile(path.join(library, "concepts/Shelf.html"), "A film is lent for one week.\n");
  await writeFile(path.join(archive, "concepts/Boxes.md"), "# Boxes\n\nA box is kept for ten years.\n");
});
beforeEach(() => {
  __setWikiRegistryForTest([
    { name: "library", root: library, source: "extra" },
    { name: "archive", root: archive, source: "extra" },
  ]);
  __setReadonlyWikiRootsForTest([library, archive]);
  __setModelWikiRootsForTest([library]);
});
afterAll(() => {
  __setReadonlyWikiRootsForTest();
  __setModelWikiRootsForTest();
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
});

const link = (page: string, wiki = "library") => `[${page}](https://wiki.example/wiki?wiki=${wiki}&relPath=concepts%2F${page}.md)`;
const ANSWER = `You may keep a book for three weeks, says ${link("Loans")}.\n\n- A film: one week\n- The late fee for a book is 5 kr\n`;
const read = { name: "library_read", output: LOANS };

interface Call {
  prompt: string;
  systemPrompt: string;
  timeoutMs: number;
}

const reply = (result: string): ClaudeExecResult =>
  ({ result, costUsd: 0, durationMs: 1, durationApiMs: 1, numTurns: 1, model: "served-model", inputTokens: 1, outputTokens: 1 }) as ClaudeExecResult;

/** Runs a check whose model answers with `replies` in turn. An Error is thrown. */
async function run(over: Partial<AnswerSourcesInput>, ...replies: (unknown | Error)[]) {
  const calls: Call[] = [];
  const oneShot = (async (prompt, _config, _bot, opts) => {
    calls.push({ prompt, systemPrompt: opts.systemPrompt!, timeoutMs: opts.timeoutMs! });
    const next = replies[calls.length - 1];
    if (next instanceof Error) throw next;
    return reply(typeof next === "string" ? next : JSON.stringify(next ?? []));
  }) as typeof executeOneShot;
  const result = await checkAnswerSources({
    config: driveConfig,
    bot: driveBot("/nowhere", { model: "set-model" }),
    wikiTools: ["library_find", "library_read"],
    tracer: silentTracer(),
    question: "How long may I keep a book?",
    answer: ANSWER,
    toolCalls: [read],
    oneShot,
    ...over,
  });
  return { result, calls };
}

const claimsIn = (r: AnswerSourcesResult) => (r.status === "done" ? r.claims : []);
const marks = (r: AnswerSourcesResult) => claimsIn(r).map((c) => c.mark);
const missing = (r: AnswerSourcesResult) => claimsIn(r).map((c) => c.place?.missing);

const FIRST = [
  { c: 1, at: "1-1", fit: "same" },
  { c: 2, at: "1-2", fit: "part" },
  { c: 3, at: "1-3", fit: "other" },
];
const SECOND = [
  { n: 1, not: [] },
  { n: 2, not: ["one week"] },
];

describe("the links in an answer", () => {
  const PATH = "/wiki?wiki=library&relPath=concepts%2FLoans.md";
  const HERE = `https://wiki.example${PATH}`;
  const found = async (text: string) => (await run({ answer: `You may keep a book for three weeks, says ${text}` }, [])).result.status !== "left_out";

  test.each([
    `${HERE}.`, `${HERE}, and more`, `**${HERE}**`, `**${HERE}**.`, `«${HERE}»`, `«${HERE}», and more`, `"${HERE}"`, `'${HERE}'`, `<${HERE}|Loans>`,
    `| ${HERE}|5|`, `(${HERE}).`, `${HERE}#top.`, HERE.replace("/wiki?", "/wiki/?"), `[Loans](${PATH})`, `${PATH}.`, HERE.replace("&", "&amp;"),
  ])("found: %s", async (text) => expect(await found(text)).toBe(true));

  test.each([
    HERE.replace("/wiki?", "/foo/wiki?"), HERE.replace("/wiki?", "/wikis?"), HERE.replace("/wiki?", "/wiki/x?"), `[Loans](/foo${PATH})`, `wiki.example${PATH}`,
    `https://evil.example/?next=${PATH}`, `docs_${PATH}`, `docs__${PATH}`,
  ])("another path is not ours: %s", async (text) => expect(await found(text)).toBe(false));

  // Each kind of address, with what may follow it, in each place.
  const KINDS = { link: `[Loans](${PATH})`, "link in <>": `[Loans](<${PATH}>)`, "link with a title": `[Loans](${PATH} "Loans, and more")`, "<>": `<${HERE}>`, "<> with no host": `<${PATH}>`, bare: HERE, "bare with no host": PATH, "bare with &amp;": HERE.replace("&", "&amp;") };
  test.each(Object.entries(KINDS))("found before every sign, and in every place: %s", async (_, address) => {
    const signs = ["", ".", ",", ";", ":", "!", "?", ")", "]", "}", "*", "_", "~", '"', "'", "’", "”", "“", "»", "›", "|", "–", "—", "…"].map((sign) => `${address}${sign} og mer`);
    const places = [`**${address}**`, `_${address}_`, `__${address}__`, `*${address}*`, `(${address})`, `[${address}]`, `{${address}}`, `“${address}“`, `‹${address}›`, `| a |${address}|`, `> ${address}`];
    const lost: string[] = [];
    for (const text of [...signs, ...places]) if (!(await found(text))) lost.push(text);
    expect(lost).toEqual([]);
  });

  test("a link's own address is taken whole, and one in the text is not", async () => {
    for (const name of ["Lån,«nye».md", "Lån|gamle.md"]) {
      await writeFile(path.join(library, "concepts", name), LOANS);
      __resetWikiCacheForTest();
      const address = `/wiki?wiki=library&relPath=concepts/${name}`;
      const whole = [`[x](${address})`, `[x](<${address}>)`, `[x](${address} "a title")`];
      for (const text of whole) expect([text, await found(text)]).toEqual([text, true]);
    }
    // A link that was cut off is text.
    expect(await found(`[Loans](${PATH}.`)).toBe(true);
    expect(await found(`<${HERE}. And more`)).toBe(true);
    // A link's text that is an address: the link counts, not the two as one.
    expect(await found(`[${PATH}](${PATH})`)).toBe(true);
    expect(await found(`[${PATH}](https://other.example/x)`)).toBe(true);
  });

  test("a link that names no wiki is one to the default wiki, but not when `WIKI_DIR` is set", async () => {
    const before = process.env.WIKI_DIR;
    const bare = `[Loans](${PATH.replace("wiki=library&", "")})`;
    try {
      delete process.env.WIKI_DIR;
      expect(await found(bare)).toBe(true);
      process.env.WIKI_DIR = library;
      expect([await found(bare), await found(HERE)]).toEqual([false, true]);
    } finally {
      if (before === undefined) delete process.env.WIKI_DIR;
      else process.env.WIKI_DIR = before;
    }
  });

  test("an instance that knows its own addresses counts no other host", async () => {
    __setAuthPolicyForTest({ authenticating: true, mode: "entra", allowedOrigins: ["https://wiki.example"], dashboardPort: 3010 });
    try {
      for (const ours of [HERE, HERE.replace("wiki.example", "WIKI.example"), `http://localhost:3010${PATH}`, `[Loans](${PATH})`]) expect([ours, await found(ours)]).toEqual([ours, true]);
      for (const other of ["https://evil.example", "https://wiki.example.evil.example", "https://wiki.example@evil.example", "http://wiki.example", "http://localhost:9", "//evil.example"]) {
        expect([other, await found(`[Loans](${other}${PATH})`)]).toEqual([other, false]);
      }
    } finally {
      __setAuthPolicyForTest(null);
    }
  });
});

describe("checkAnswerSources", () => {
  test("both calls answer: a full, a half-filled and a red number, each with its place", async () => {
    const { result, calls } = await run({}, FIRST, SECOND);
    expect(result).toMatchObject({ status: "done", model: "served-model", claimsVersion: 1 });
    expect(marks(result)).toEqual(["full", "half", "red"]);
    // «one week» stands in the sentence itself, so it is not missing.
    expect(missing(result)).toEqual([[], [], []]);
    expect(claimsIn(result)[0]).toEqual({
      n: 1,
      text: "You may keep a book for three weeks, says Loans.",
      mark: "full",
      place: {
        wiki: "library",
        relPath: "concepts/Loans.md",
        title: "Loans at the library",
        heading: "Loans",
        sentence: "You may keep a book for **three weeks**.",
        missing: [],
        around: { before: "", sentence: "You may keep a book for three weeks.", after: "\nA film is lent for one week.", moreBefore: false, moreAfter: false },
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
      unread: false,
    });
    expect(claimsIn(result)[2]!.place).toMatchObject({ sentence: "| Book | 5 kr |", row: { columns: ["Thing", "Fee"], cells: ["Book", "5 kr"] }, around: { before: "", after: "" } });
    // A claim that the page goes against is never sent to call 2.
    expect(calls).toHaveLength(2);
    expect(calls[1]!.prompt).not.toContain("late fee");
    expect(calls[1]!.prompt).toContain("2. CLAIM: A film: one week\n   PLACE: (page «Loans», heading «Loans») - A film is lent for one week.");
  });

  test("a word that is missing makes a full number half-filled", async () => {
    const { result } = await run({ answer: `You may keep a book for three weeks, but not a map: ${link("Loans")}.` }, [FIRST[0]], [{ n: 1, not: ["not a map"] }]);
    expect(marks(result)).toEqual(["half"]);
    expect(missing(result)).toEqual([["not a map"]]);
  });

  describe("a number that the page has near the place, but not as the claim says it", () => {
    /** The mark, when the page says `near` close by and call 2 names `named`. */
    const marked = async (near: string, claim: string, named: string) => {
      await writeFile(path.join(library, "concepts/Fees.md"), `# Fees\n\nA book has a fee for each week.\n\n${near}\n`);
      __resetWikiCacheForTest();
      const toolCalls = [{ name: "library_read", output: "A book has a fee for each week." }];
      const { result } = await run({ answer: `A book has a fee of ${claim} for each week: ${link("Fees")}.`, toolCalls }, [{ c: 1, at: "1-1", fit: "same" }], [{ n: 1, not: [named] }]);
      return [marks(result)[0], ...missing(result)[0]!];
    };

    test.each([
      ["A film has 7,5 %.", "5 %", "5%", "5 %"],
      ["A film has 5 %.", "7,5 %", "7,5 %", "7,5 %"],
      ["A film has 7,5 %.", "5 %", "5", "5 %"],
      ["A film is lent for 5 weeks.", "5 %", "5", "5 %"],
      ["A film has 10–20 %.", "20 %", "20 %", "20 %"],
      ["A film has 20 %.", "10–20 %", "20 %", "10–20 %"],
      ["A film costs 5.000 kr.", "5 kr", "5kr", "5 kr"],
      ["The limit is 80 km/t there.", "80 km", "80 km", "80 km"],
      ["See § 5bis for it.", "§ 5", "§5", "§ 5"],
      ["A film is for a 7,5-hour day.", "7,5 %", "7,5 %", "7,5 %"],
      ["## 7.5 Films", "7,5 %", "7,5 %", "7,5 %"],
      ["A film costs 3 kr.", "5 000 kr", "5.000 kr", "5 000 kr"],
      ["A film is lent for 3 weeks.", "10–20 days", "(10-20 days)", "10–20 days"],
      ["A film is lent for 3 weeks.", "42 days (at most)", "(at Most", "(at most"],
    ])("page «%s», claim «%s», named «%s»: half-filled", async (near, claim, named, shown) => {
      expect(await marked(near, claim, named)).toEqual(["half", shown]);
    });

    test.each([
      ["A film has -5% now.", "-5%", "-5%"],
      ["A film has 5 prosent.", "5 %", "5"],
      ["A film costs 5 000 kr.", "5000kr", "5000"],
      ["A film has 10-20 %.", "10–20 %", "20 %"],
    ])("page «%s», claim «%s», named «%s»: the page says it, so the number is full", async (near, claim, named) => {
      expect(await marked(near, claim, named)).toEqual(["full"]);
    });
  });

  test("a number under the next heading, 60 characters away, does not make a wrong claim full", async () => {
    const place = "A book has a late fee for each week.";
    const next = "Films\nOne film which is brought back too late has a fee of ";
    expect(`\n${next}`).toHaveLength(60);
    const page = `# Fees\n\n${place}\n## ${next}9 kr.\n`;
    await writeFile(path.join(library, "concepts/Fees.md"), page);
    __resetWikiCacheForTest();
    const { result } = await run(
      { answer: `A book has a late fee of 9 kr for each week: ${link("Fees")}.`, toolCalls: [{ name: "library_read", output: page }] },
      [{ c: 1, at: "1-1", fit: "same" }],
      [{ n: 1, not: ["9 kr"] }],
    );
    expect(marks(result)).toEqual(["half"]);
    expect(claimsIn(result)[0]!.place).toMatchObject({ sentence: place, missing: ["9 kr"], around: { before: "", after: "", moreBefore: false, moreAfter: false } });
  });

  test("the message before goes along to both calls, and 160 fixed characters stand before it", async () => {
    const { calls } = await run({ question: "And how\nlong then?", earlier: "I borrowed a book on Monday." }, FIRST, SECOND);
    for (const { prompt } of calls) {
      expect(prompt).toContain("EARLIER MESSAGE: I borrowed a book on Monday.\n\nQUESTION: And how long then?");
      expect(prompt.indexOf("EARLIER MESSAGE")).toBeGreaterThanOrEqual(160);
    }
    const heads = await run({}, FIRST, SECOND);
    expect(heads.calls.map((c) => c.prompt.slice(0, 160))).toEqual(calls.map((c) => c.prompt.slice(0, 160)));
    expect(heads.calls[0]!.prompt).not.toContain("EARLIER");
  });

  describe("a reply that is broken", () => {
    /** With it in the list, the reply checked something. */
    const USABLE = { c: 3, at: null, fit: "none" };
    test.each([
      ["no entry for the claim", [{ c: 2, at: "1-2", fit: "same" }]],
      ["a word for the fit that we did not offer", [{ c: 1, at: "1-1", fit: "exact" }]],
      ["a word that every object has", [{ c: 1, at: "1-1", fit: "constructor" }]],
      ["all, with no piece number", [{ c: 1, fit: "same" }]],
      ["a part, with a piece that does not exist", [{ c: 1, at: "1-99", fit: "part" }]],
      ["something else, on a page that does not exist", [{ c: 1, at: "7-1", fit: "other" }]],
      ["a first entry that is broken and a second that is not", [{ c: 1, at: "1-0", fit: "same" }, { c: 1, at: "1-1", fit: "same" }]],
      ["a list of something else", [1, null, "same"]],
    ])("call 1 gives %s: not checked", async (_, first) => {
      const { result } = await run({}, [...first, USABLE], SECOND);
      expect(claimsIn(result)[0]).toEqual({ n: 1, text: "You may keep a book for three weeks, says Loans.", mark: "unchecked" });
    });

    const UNUSABLE: [string, unknown][] = [
      ["an unknown word for the fit", [1, 2, 3].map((c) => ({ c, at: "1-1", fit: "exact" }))],
      ["pieces that do not exist", [1, 2, 3].map((c) => ({ c, at: "1-99", fit: "same" }))],
      ["claim numbers that match none", [{ c: 0, fit: "none" }, { c: 4, at: "1-1", fit: "same" }, { c: "a", fit: "none" }]],
      ["two entries for each claim that say different things", [1, 2, 3].flatMap((c) => [{ c, fit: "none" }, { c, fit: "opens" }])],
      ["an empty list", []],
    ];
    test.each(UNUSABLE)("call 1 gives nothing usable, %s: it is asked once more, and has failed when that one is no better", async (_, first) => {
      const good = await run({}, first, FIRST, SECOND);
      expect([marks(good.result), good.calls.length]).toEqual([["full", "half", "red"], 3]);
      expect(good.calls[1]!.prompt).toBe(good.calls[0]!.prompt);
      const bad = await run({}, first, first, FIRST, SECOND);
      expect([bad.result, bad.calls.length]).toEqual([expect.objectContaining({ status: "failed", reason: "first_call" }), 2]);
      expect(bad.result).not.toHaveProperty("claims");
    });

    test.each(UNUSABLE.slice(0, 1))("no list and then %s share the one second try, and a check never makes more than four calls", async (_, first) => {
      for (const replies of [["No.", first], [first, "No."]]) {
        const { result, calls } = await run({}, ...replies, FIRST, SECOND);
        expect([result.status, calls.length]).toEqual(["failed", 2]);
      }
      const { result, calls } = await run({}, first, FIRST, "No.", "No.", SECOND);
      expect([marks(result), calls.length]).toEqual([["half", "half", "red"], 4]);
    });

    test.each(["none", "opens"] as const)("one claim with «%s» is a usable reply, and the rest is not checked", async (fit) => {
      const { result, calls } = await run({}, [{ c: 2, at: null, fit }, { c: 1, at: "1-1", fit: "exact" }]);
      expect(marks(result)).toEqual(["unchecked", fit, "unchecked"]);
      expect(calls).toHaveLength(1);
    });

    test("a usable entry for a claim that was not sent does not count", async () => {
      const answer = `${Array.from({ length: 14 }, (_, i) => `- Rule number ${i + 1}`).join("\n")}\n\n**Sources**\n- ${link("Loans")}`;
      const last = [{ c: 14, at: null, fit: "none" }];
      expect((await run({ answer }, last, last)).result).toMatchObject({ status: "failed", reason: "first_call" });
    });

    test("call 1 says that there is no place, or that the claim only opens a list", async () => {
      const { result, calls } = await run({}, [{ c: 1, at: null, fit: "none" }, { c: 2, at: "1-2", fit: "opens" }, { c: 3, at: null, fit: "none" }]);
      expect(marks(result)).toEqual(["none", "opens", "none"]);
      expect(calls).toHaveLength(1);
    });

    test.each([
      ["another mark", { c: 1, at: "1-1", fit: "part" }],
      ["another place", { c: 1, at: "1-2", fit: "same" }],
      ["no place", { c: 1, at: null, fit: "none" }],
      ["a piece that does not exist", { c: 1, at: "1-99", fit: "same" }],
    ])("call 1 gives a second entry for the claim, with %s: not checked", async (_, other) => {
      for (const first of [[FIRST[0], other], [other, FIRST[0]]]) {
        const { result } = await run({}, [...first, USABLE], [{ n: 1, not: [] }]);
        expect(claimsIn(result)[0]).toEqual({ n: 1, text: "You may keep a book for three weeks, says Loans.", mark: "unchecked" });
      }
    });

    test("call 1 gives the same entry twice: it counts", async () => {
      expect(marks((await run({}, [FIRST[0], { c: "1", at: "[1-1]", fit: "same" }], [{ n: 1, not: [] }])).result)[0]).toBe("full");
    });

    test.each([
      ["has no entry for the claim", [{ n: 2, not: [] }]],
      ["gives an entry without a list of words", [{ n: 1 }]],
      ["fails", new Error("boom")],
    ])("call 2 %s: half-filled, with no missing words", async (_, second) => {
      const { result } = await run({}, FIRST, second, second);
      expect(marks(result)).toEqual(["half", "half", "red"]);
      expect(missing(result)[0]).toEqual([]);
      const skipped = Array.isArray(second) && second.length === 1 && "n" in second[0]! && second[0]!.n === 2;
      // A red claim is never sent to call 2.
      expect(claimsIn(result).map((c) => c.unread)).toEqual([true, !skipped, undefined]);
    });

    test("call 2 names only words that are not in the claim: full", async () => {
      const { result } = await run({}, FIRST, [{ n: 1, not: ["four weeks", "", " ", ".", "<b5>", 7] }]);
      expect(marks(result)[0]).toBe("full");
    });

    const TWICE = { answer: `You may keep a book for 6 weeks, or 6 % of a year, in July: ${link("Loans")}.` };
    test.each([
      ["the second names a word", [[], ["July"]], ["July"]],
      ["both name a word", [["July"], ["6 weeks"]], ["July", "6 weeks"]],
      ["both name the same word", [["July"], ["july"]], ["July"]],
      ["the second holds something that is no text", [["July"], [null]], []],
      ["the second has no list", [["July"], undefined], []],
    ])("call 2 gives two entries for one claim, and %s: half-filled", async (_, lists, shown) => {
      for (const not of [lists, [...lists].reverse()]) {
        const { result } = await run(TWICE, [FIRST[0]], not.map((words) => ({ n: 1, not: words })));
        expect(marks(result)).toEqual(["half"]);
        expect([...missing(result)[0]!].sort()).toEqual([...shown].sort());
      }
    });

    test("call 2 names a number that the claim has in two ways: each that the page does not say is missing", async () => {
      expect(missing((await run(TWICE, [FIRST[0]], [{ n: 1, not: [6] }])).result)).toEqual([["6", "6 %"]]);
    });

    test.each([
      ["quotation marks", `a${'"'.repeat(100_000)}a`],
      ["digits", "1".repeat(100_000)],
    ])("call 2 names a word with 100,000 %s: read at once", async (_, word) => {
      const { result } = await run({}, FIRST, [{ n: 1, not: [word] }]);
      expect(marks(result)[0]).toBe("full");
      expect(result.ms).toBeLessThan(2_000);
    }, 120_000);

    const SIX = { answer: `You may keep a book for 6 weeks, or 7,5 in July, or 1 000 days, or 12.345 678 hours: ${link("Loans")}.` };
    test.each([
      ["a number", 6, "6"],
      ["a number with decimals", 7.5, "7,5"],
      ["a number of thousands", 1000, "1 000"],
      ["a number of millions", 12345678, "12.345 678"],
      ["other capitals", "6 Weeks", "6 weeks"],
      ["dots around it", "…6 weeks...", "6 weeks"],
      ["bold signs", "**6 weeks**", "6 weeks"],
      ["bold signs and quotation marks", "«**6** weeks»", "6 weeks"],
      ["two spaces", "6  weeks", "6 weeks"],
      ["a hard space", "6\u00a0weeks", "6 weeks"],
    ])("call 2 names a missing word with %s: half-filled, and the word as the claim has it", async (_, word, shown) => {
      const { result } = await run(SIX, [FIRST[0]], [{ n: 1, not: [word] }]);
      expect(marks(result)).toEqual(["half"]);
      expect(missing(result)).toEqual([[shown]]);
    });

    test.each([
      ["an object", { text: "6 weeks" }],
      ["a list", ["6 weeks"]],
      ["null", null],
      ["true", true],
    ])("call 2 names %s, which is no text: half-filled, with no missing words", async (_, word) => {
      for (const not of [[word], ["July", word]]) {
        const { result } = await run(SIX, [FIRST[0]], [{ n: 1, not }]);
        expect(marks(result)).toEqual(["half"]);
        expect(missing(result)).toEqual([[]]);
      }
    });

    test.each([[true], [[1]]])("%p is not the number of claim 1, in either reply", async (one) => {
      expect(marks((await run({}, [{ c: one, at: "1-1", fit: "same" }, USABLE], SECOND)).result)[0]).toBe("unchecked");
      expect(marks((await run({}, [FIRST[0]], [{ n: one, not: [] }])).result)[0]).toBe("half");
      expect(marks((await run({}, [{ ...FIRST[0], c: "1" }], [{ n: "1", not: [] }])).result)[0]).toBe("full");
    });
  });

  describe("the calls", () => {
    test("a reply with no list is asked for once more, inside the same limit", async () => {
      const { result, calls } = await run({}, "I cannot say.", `Piece [1-1] fits.\n\`\`\`json\n${JSON.stringify(FIRST)}\n\`\`\``, SECOND);
      expect(marks(result)).toEqual(["full", "half", "red"]);
      expect(calls).toHaveLength(3);
      expect(calls[1]!.prompt).toBe(calls[0]!.prompt);
      expect(SOURCE_CHECK_LIMIT_MS).toBe(120_000);
      expect(calls[0]!.timeoutMs).toBeLessThanOrEqual(120_000);
      expect(calls[0]!.timeoutMs).toBeGreaterThan(115_000);
      expect(calls[2]!.timeoutMs).toBeLessThanOrEqual(calls[0]!.timeoutMs);
    });

    test("a reply that was cut off is asked for once more", async () => {
      const { result, calls } = await run({}, FIRST, '[{"n":1,"not":[]},{"n":2,"not":["o', SECOND);
      expect(calls).toHaveLength(3);
      expect(marks(result)).toEqual(["full", "half", "red"]);
    });

    test("a list inside one that was cut off is not the reply's: it is asked for once more", async () => {
      const { result, calls } = await run({}, FIRST, '[{"n":2,"not":[{"n":1,"not":[]}]},{"n":1,"not":["three', [{ n: 1, not: ["Loans"] }, { n: 2, not: [] }]);
      expect(calls).toHaveLength(3);
      expect(marks(result)).toEqual(["full", "half", "red"]);
    });

    test("the model that is named: the reply's, else the bot's, else the instance's", async () => {
      const oneShot = (async () => ({ ...reply(JSON.stringify([{ c: 1, at: null, fit: "none" }])), model: "" })) as unknown as typeof executeOneShot;
      expect((await run({ oneShot })).result.model).toBe("set-model");
      expect((await run({ oneShot, bot: driveBot("/nowhere") })).result.model).toBe(driveConfig.claudeModel);
    });

    test("call 1 without a list two times has failed", async () => {
      const { result, calls } = await run({}, "No.", "No.", FIRST);
      expect(result).toMatchObject({ status: "failed", reason: "first_call", model: "set-model" });
      expect(calls).toHaveLength(2);
    });

    test.each<[string, unknown]>([
      ["no list", "No."],
      ["nothing usable", [{ c: 1, at: "1-1", fit: "exact" }]],
      ["nothing usable", []],
    ])("the log tells the two apart: %s in the reply", async (what, first) => {
      const log = await loggedOn("nais", () => run({}, first, first));
      expect(log).toContain(`Source check failed: first_call (source check: ${what} in the reply)`);
    });

    test("a failed call is logged by its kind on nais too, with no word of the error", async () => {
      const log = await loggedOn("nais", () => run({}, new Error("429: Nordmann asked too often")));
      expect(log).toContain("Source check failed: first_call (source check: other)");
      expect(log).not.toContain("Nordmann");
    });

    test("call 1 fails: no marks, and no second try", async () => {
      const { result, calls } = await run({}, new Error("boom"), FIRST);
      expect(result).toMatchObject({ status: "failed", reason: "first_call" });
      expect(result).not.toHaveProperty("claims");
      expect(calls).toHaveLength(1);
    });

    test("the time is up: the check ends, also when the call never does", async () => {
      const oneShot = (() => new Promise(() => {})) as unknown as typeof executeOneShot;
      const { result } = await run({ oneShot, limitMs: 60 });
      expect(result).toMatchObject({ status: "failed", reason: "time_up" });
      expect(result.ms).toBeLessThan(2_000);
    });

    test("a connector that gives up a moment before the limit ran out of time", async () => {
      const oneShot = (async (_p, _c, _b, opts) => {
        const end = performance.now() + opts.timeoutMs! - 2;
        while (performance.now() < end) await Bun.sleep(0);
        throw new Error("429 Too many requests");
      }) as typeof executeOneShot;
      expect((await run({ oneShot, limitMs: 80 })).result).toMatchObject({ status: "failed", reason: "time_up" });
    });

    test("the time is up in call 2: the marks of call 1 stand, none of them full", async () => {
      let n = 0;
      const oneShot = (() => (n++ ? new Promise(() => {}) : Promise.resolve(reply(JSON.stringify(FIRST))))) as unknown as typeof executeOneShot;
      expect(marks((await run({ oneShot, limitMs: 150 })).result)).toEqual(["half", "half", "red"]);
    });

    /** A model whose replies take some time each. The last one never comes. */
    const slowRun = async (limitMs: number, takesMs: number, ...replies: unknown[]) => {
      const limits: number[] = [];
      const oneShot = (async (_p, _c, _b, opts) => {
        const next = replies[limits.push(opts.timeoutMs!) - 1];
        if (next === undefined) return new Promise<never>(() => {});
        await Bun.sleep(takesMs);
        return reply(typeof next === "string" ? next : JSON.stringify(next));
      }) as typeof executeOneShot;
      return { result: (await run({ oneShot, limitMs })).result, limits };
    };

    test("each call and each second try gets only the time that is left", async () => {
      const { result, limits } = await slowRun(10_000, 200, "No.", FIRST, "No.", SECOND);
      expect(marks(result)).toEqual(["full", "half", "red"]);
      expect(limits).toHaveLength(4);
      expect(limits[0]).toBeGreaterThan(9_000);
      limits.forEach((ms, k) => expect(ms).toBeLessThanOrEqual(10_000 - k * 190));
    });

    test.each([
      ["call 2 has the rest of call 1's time", FIRST, { status: "done" }],
      ["a second try has the rest of the first's", "No.", { status: "failed", reason: "time_up" }],
    ])("the result comes at the limit: %s", async (_, first, expected) => {
      const { result, limits } = await slowRun(1_500, 1_000, first);
      expect(limits).toHaveLength(2);
      expect(result).toMatchObject(expected);
      expect(result.ms).toBeGreaterThan(1_450);
      expect(result.ms).toBeLessThan(2_300);
    });

    test("no time is left for call 2: it is not made, and the marks of call 1 stand, none of them full", async () => {
      let calls = 0;
      const oneShot = (async (_p, _c, _b, opts) => {
        calls++;
        // Holds the process, so that the reply is there before the limit's own timer.
        for (const end = performance.now() + opts.timeoutMs! + 5; performance.now() < end; );
        return reply(JSON.stringify(FIRST));
      }) as typeof executeOneShot;
      const { result } = await run({ oneShot, limitMs: 100 });
      expect(calls).toBe(1);
      expect(marks(result)).toEqual(["half", "half", "red"]);
    });

    test.each([["Request timed out"], ["Claude timed out after 120000ms"]])("a call that fails at once with «%s» has failed, and the time is not up", async (said) => {
      expect((await run({}, new Error(said))).result).toMatchObject({ status: "failed", reason: "first_call" });
    });

    test("a fault in our own code is no failed call: in the cutting, and after both calls", async () => {
      const boom = () => {
        throw new TypeError("boom");
      };
      const cut = spyOn(pieces, "cutPage").mockImplementation(boom);
      try {
        const { result, calls } = await run({}, FIRST, SECOND);
        expect(result).toMatchObject({ status: "failed", reason: "internal" });
        expect(calls).toHaveLength(0);
      } finally {
        cut.mockRestore();
      }
      const words = spyOn(nearby, "wordsAndText").mockImplementation(boom);
      try {
        const { result, calls } = await run({}, FIRST, SECOND);
        expect(result).toMatchObject({ status: "failed", reason: "internal" });
        expect(calls).toHaveLength(2);
      } finally {
        words.mockRestore();
      }
    });

    test("a fault in our own code is no lack of time, also when the time is up", async () => {
      const cut = spyOn(pieces, "cutPage").mockImplementation(() => {
        for (const end = performance.now() + 30; performance.now() < end; );
        throw new TypeError("boom");
      });
      try {
        expect((await run({ limitMs: 20 })).result).toMatchObject({ status: "failed", reason: "internal" });
      } finally {
        cut.mockRestore();
      }
    });

    test("each call has its own label, and no text reaches the trace", async () => {
      const spans: unknown[] = [];
      const labels: string[] = [];
      const tracer = {
        ...silentTracer(),
        start: (label: string, attributes: unknown) => (labels.push(label), spans.push(label, attributes)),
        end: (label: string, attributes: unknown) => spans.push(label, attributes),
      } as unknown as Tracer;
      await run({ tracer }, FIRST, SECOND);
      await run({ tracer }, new Error(`400: «${ANSWER}»: prompt is too long`));
      expect(labels).toEqual(["claude:source-places", "claude:source-words", "claude:source-places"]);
      expect(spans.at(-1)).toEqual({ error: "source check: too_long" });
      expect(JSON.stringify(spans)).not.toMatch(/book|film|keep/i);
    });
  });

  describe("which text is sent", () => {
    test("only lines that a tool returned, out of its wrapper too", async () => {
      const long = truncateOutput(`- A film is lent for one week.\n${"x".repeat(20_000)}`)!;
      const { result, calls } = await run({ toolCalls: [{ name: "library_find", output: long }] }, [{ c: 2, at: "1-1", fit: "same" }], [{ n: 1, not: [] }]);
      expect(calls[0]!.prompt).toContain("# Page 1: Loans\n[1-1] - A film is lent for one week.\n\nAnswer with");
      expect(calls[0]!.prompt).not.toContain("**three weeks**");
      expect(calls[1]!.prompt).toContain("(page «Loans») - A film");
      // The card still has the heading.
      expect(claimsIn(result)[1]!.place).toMatchObject({ heading: "Loans" });
    });

    test("the last line of a text over 16 KB may be cut, so it is never sent", async () => {
      const line = "- A film is lent for one week.";
      const output = truncateOutput(`${"x".repeat(TOOL_OUTPUT_MAX_BYTES - line.length - 1)}\n${line}${"y".repeat(20)}`)!;
      expect((await run({ toolCalls: [{ name: "library_read", output }] })).result).toMatchObject({ reason: "no_wiki_text" });
    });

    test("a linked page that no line was fetched from goes along with its name, and no more", async () => {
      const { calls } = await run({ answer: `You may keep a book for three weeks: ${link("Loans")} and ${link("Rooms")}.` }, []);
      expect(calls[0]!.prompt).toContain("\n\n# Page 2: Rooms\n\n\nAnswer with");
    });

    test("a heading that no tool returned, after one that was, is another part of the page", async () => {
      const { calls } = await run({ toolCalls: [{ name: "library_read", output: "# Loans\n- A film is lent for one week.\n| Book | 5 kr |" }] }, [{ c: 3, at: "1-2", fit: "same" }], []);
      expect(calls[0]!.prompt).toContain("## Loans\n[1-1] - A film is lent for one week.\n## (another part of the page)\n[1-2] Book · 5 kr\n");
      expect(calls[1]!.prompt).toContain("PLACE: (page «Loans») Book · 5 kr\n");
    });

    test("a wiki that may not be sent is left out; one that is not read-only is sent", async () => {
      const answer = `A box is kept for ten years: ${link("Boxes", "archive")}. A room is free: ${link("Rooms")}.`;
      const toolCalls = [{ name: "library_read", output: `${ROOMS}\nA box is kept for ten years.` }];
      const closed = await run({ answer, toolCalls }, []);
      expect(closed.calls[0]!.prompt).not.toContain("Boxes\n");
      expect(closed.calls[0]!.prompt).toContain("# Page 1: Rooms");
      __setReadonlyWikiRootsForTest([]);
      __setModelWikiRootsForTest([]);
      const open = await run({ answer, toolCalls }, []);
      expect(open.calls[0]!.prompt).toContain("# Page 1: Boxes\n[1-1] A box is kept for ten years.");
    });

    /** The same folder by another path. */
    const alias = async (dir: string) => {
      const other = path.join(path.dirname(library), `alias-of-${path.basename(dir)}`);
      await symlink(dir, other).catch(() => {});
      return other;
    };

    describe("one wiki inside another: the nearest root around the page decides", () => {
      const KEYS = "The key hangs behind the door.";
      /** Whether the page `rel` in `root` is sent when it is linked through `root`. */
      const sent = async (root: string, rel: string, roots: { closed: string[]; model?: string[]; wikis?: string[] }) => {
        await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
        await writeFile(path.join(root, rel), `# Keys\n\n${KEYS}\n`);
        __resetWikiCacheForTest();
        __setWikiRegistryForTest([root, ...(roots.wikis ?? [])].map((r, i) => ({ name: i ? `w${i}` : "linked", root: r, source: "extra" as const })));
        __setReadonlyWikiRootsForTest(roots.closed);
        __setModelWikiRootsForTest(roots.model ?? []);
        const answer = `The key hangs behind the door: [Keys](https://wiki.example/wiki?wiki=linked&relPath=${encodeURIComponent(rel)}).`;
        const { result, calls } = await run({ answer, toolCalls: [{ name: "library_read", output: KEYS }] }, []);
        if (!calls.length) expect(result).toMatchObject({ status: "left_out", reason: "no_wiki_text" });
        return calls.some((c) => c.prompt.includes(KEYS));
      };
      const closed = () => path.join(library, "closed");

      test("a closed one inside a wiki that may be sent is left out, by whatever path it is listed", async () => {
        expect(await sent(library, "closed/Keys.md", { closed: [library, closed()], model: [library] })).toBe(false);
        expect(await sent(library, "closed/Keys.md", { closed: [closed()] })).toBe(false);
        expect(await sent(library, "closed/Keys.md", { closed: [await alias(closed())] })).toBe(false);
        expect(await sent(await alias(library), "closed/Keys.md", { closed: [closed()] })).toBe(false);
      });

      test("a folder whose name only starts the same way is not inside it", async () => {
        expect(await sent(library, "closed-shelf/Keys.md", { closed: [closed()] })).toBe(true);
      });

      test("one that may be sent, inside a closed one, is sent", async () => {
        const open = path.join(archive, "open");
        expect(await sent(archive, "open/Keys.md", { closed: [archive] })).toBe(false);
        expect(await sent(archive, "open/Keys.md", { closed: [archive, open], model: [open] })).toBe(true);
        expect(await sent(archive, "open/Keys.md", { closed: [archive], wikis: [open] })).toBe(true);
        expect(await sent(open, "Keys.md", { closed: [archive] })).toBe(true);
      });

      test("an allowed root that is registered by another path stays closed", async () => {
        expect(await sent(library, "Keys.md", { closed: [library], model: [library] })).toBe(true);
        expect(await sent(await alias(library), "Keys.md", { closed: [library], model: [library] })).toBe(false);
      });

      test("an allowed root that is registered by both paths is sent, through either", async () => {
        const [listed, other] = [library, await alias(library)];
        expect(await sent(listed, "Keys.md", { closed: [listed], model: [listed], wikis: [other] })).toBe(true);
        expect(await sent(other, "Keys.md", { closed: [listed], model: [listed], wikis: [listed] })).toBe(true);
      });
    });

    test.each([["the same path"], ["a symlink"]])("one wiki under two names, the second by %s: its page is sent once", async (by) => {
      __setWikiRegistryForTest([
        { name: "library", root: library, source: "extra" },
        { name: "shelf", root: by === "a symlink" ? await alias(library) : library, source: "extra" },
      ]);
      const answer = `You may keep a book for three weeks: ${link("Loans")} and ${link("Loans", "shelf")}. A room is free: ${link("Rooms", "shelf")}.`;
      const { calls } = await run({ answer, toolCalls: [read, { name: "library_read", output: ROOMS }] }, []);
      expect(calls[0]!.prompt.match(/^# Page .*$/gm)).toEqual(["# Page 1: Loans", "# Page 2: Rooms"]);
    });

    test.each([
      ["only a wiki that may not be sent", { answer: `A box is kept for ten years: ${link("Boxes", "archive")}.`, toolCalls: [{ name: "library_read", output: "A box is kept for ten years." }] }],
      ["a page that no tool returned", { answer: `A room is free for two hours: ${link("Rooms")}.` }],
      ["a page that does not exist", { answer: `A loan is free, says the page on ${link("Nothing")}.` }],
      ["a page that is not markdown", { answer: `A film is lent for one week, says ${link("Shelf").replace(".md", ".html")}.` }],
      ["a wiki that does not exist", { answer: `A loan is free, says the page on ${link("Loans", "nowhere")}.` }],
      ["no link at all", { answer: "You may keep a book for three weeks." }],
      ["a search that found nothing", { toolCalls: [{ name: "library_find", output: "No page says «giraffe»." }] }],
      ["no tool at all", { toolCalls: [] }],
      ["a tool with no text", { toolCalls: [{ name: "library_read" }] }],
      ["an error that quotes the page", { toolCalls: [{ name: "library_read", output: JSON.stringify({ error: "A film is lent for one week." }) }] }],
    ])("no wiki text was fetched, and no call is made: %s", async (_, over) => {
      const { result, calls } = await run(over, FIRST, SECOND);
      expect(result).toMatchObject({ status: "left_out", reason: "no_wiki_text", model: "set-model", claimsVersion: 1 });
      expect(calls).toHaveLength(0);
    });
  });

  describe("the same words in several places of a page", () => {
    /** The places of the pieces that hold `words`, in the page's order. */
    async function places(name: string, page: string, words: string) {
      await writeFile(path.join(library, `concepts/${name}.md`), page);
      __resetWikiCacheForTest();
      const { pieces } = cutPage(stripFrontmatter(page));
      const at = pieces.flatMap((p, i) => (p.text.includes(words) ? [`1-${i + 1}`] : []));
      const answer = `See ${link(name)} for this.\n\n${at.map((_, i) => `- Claim number ${i + 1} is here.`).join("\n")}`;
      const { result } = await run(
        { answer, toolCalls: [{ name: "library_read", output: page }] },
        at.map((a, i) => ({ c: i + 1, at: a, fit: "same" })),
        at.map((_, i) => ({ n: i + 1, not: [] })),
      );
      const claims = claimsIn(result);
      expect(claims.map((c) => c.mark)).toEqual(at.map(() => "full"));
      return { which: claims.map(({ place }) => (place!.of ? `${place!.nth! + 1} of ${place!.of}` : "alone")), numbers: shownMarks(claims).map((m) => m.no), first: claims[0]!.place! };
    }

    test("each says which one it is on the whole page, and of how many", async () => {
      const got = await places("Halls", "# Halls\n\n## Small\n\n### Price\n\nIt costs **40** kr.\n\n## Large\n\n### Price\n\n- It costs 40 kr.\n- It costs 40 kr.\n\n### Use\n\nIt costs 40 kr.\n", "It costs");
      expect(got).toMatchObject({ which: ["1 of 4", "2 of 4", "3 of 4", "4 of 4"], numbers: [1, 2, 3, 4] });
    });
    test("a place that stands alone says nothing of it, and has the page's fingerprint", async () => {
      const page = "---\ntitle: Doors\n---\n# Doors\n\nIt is red.\n";
      const { first } = await places("Doors", page, "It is red.");
      expect(["nth" in first, "of" in first, first.hash]).toEqual([false, false, sha256(page)]);
    });
    test("equal rows, and a cell that says the same as a line", async () => {
      const table = "| Hall | Price |\n|---|---|\n| Red | Free. |\n| Red | Free. |\n| Blue | Free. |\n";
      expect(await places("Rows", `## Price\n\n${table}\n## Price\n\n${table}`, "Red")).toMatchObject({ which: ["1 of 4", "2 of 4", "3 of 4", "4 of 4"], numbers: [1, 2, 3, 4] });
      expect((await places("Cells", `## Price\n\n| Hall | Price |\n|---|---|\n| Red | Free. |\n\nFree.\n`, "Free.")).which).toEqual(["alone", "2 of 2"]);
    });
    test("a sentence inside an earlier line counts, a part of one does not; and then its words do not stand alone", async () => {
      expect((await places("Lines", "## Price\n\nAsk first. It is free. It is free.\n\nIt is freezing.\n\nIt is free.\n", "It is free.")).which).toEqual(["alone", "3 of 3"]);
      expect((await places("Parts", "## Price\n\nFor us, it is free.\n\nit is free.\n", "it is free.")).which).toEqual(["alone", "1 of 1"]);
      expect((await places("Colds", "It is freezing.\n\nIt is free\n", "It is free")).which).toEqual(["alone", "alone"]);
      expect((await places("Titles", "<Callout title=\"It is free.\">\n\nAsk.\n\n</Callout>\n\nIt is free.\n", "It is free.")).which).toEqual(["1 of 1"]);
    });
    test("words that go on in the next line or the next cell are no place; with a sign more, the words do not stand alone", async () => {
      expect((await places("Items", "- It is\n- free.\n\nIt is free.\n", "It is free.")).which).toEqual(["1 of 1"]);
      expect((await places("Apart", "| Hall | Price |\n|---|---|\n| It is | free. |\n\nIt is free.\n", "It is free.")).which).toEqual(["1 of 1"]);
      expect((await places("Signs", "It ~is free.\n\nIt is free.\n", "It ")).which).toEqual(["1 of 1", "1 of 1"]);
    });
    test("a sentence of a long line, which the check cuts up, counts too", async () => {
      const long = "The hall stands by the river, and whoever wants to use it for an evening asks at the desk in good time before the day, as all others do.";
      expect((await places("Long", `${long} Price: free.\n\nPrice: free.\n`, "ree.")).which.at(-1)).toBe("2 of 2");
    });
    test("a first heading that only says the title is not on the reader's page", async () => {
      expect((await places("Barns", "# Barns\n\nBarns\n\n## Barns\n\nAsk.\n", "Barns")).which).toEqual(["1 of 2"]);
      expect((await places("Lofts", "```\nx\n```\n\n# Lofts\n\nLofts\n", "Lofts")).which).toEqual(["2 of 2"]);
    });
  });

  describe("another source", () => {
    const FOUND = "SHELF-12: Lend films for a week\nhttps://issues.example/browse/SHELF-12\nChanged in loanDays.";

    test("an answer that names what another tool gave is left out, with no call", async () => {
      const { result, calls } = await run({ answer: `${ANSWER}\nDecided in SHELF-12.`, toolCalls: [read, { name: "issue_search", output: FOUND }] }, FIRST, SECOND);
      expect(result).toMatchObject({ status: "left_out", reason: "other_source" });
      expect(calls).toHaveLength(0);
    });

    test("one that names nothing from it is checked, on the text the wiki's tools gave alone", async () => {
      const { result, calls } = await run({ toolCalls: [read, { name: "issue_search", output: FOUND }] }, FIRST, SECOND);
      expect(marks(result)).toEqual(["full", "half", "red"]);
      expect(calls).toHaveLength(2);

      // The other tool gave a line that is on the page too, and the wiki's tool did not.
      const only = await run({ toolCalls: [{ name: "library_read", output: "- A film is lent for one week." }, { name: "issue_search", output: "You may keep a book for **three weeks**." }] }, []);
      expect(only.calls[0]!.prompt).toContain("A film is lent for one week.");
      expect(only.calls[0]!.prompt).not.toContain("three weeks**");
    });

    test("a link to another page of the wiki is no address from elsewhere, and what a wiki search says back is not the wiki's", async () => {
      const other = { name: "issue_search", output: FOUND };
      expect((await run({ answer: `${ANSWER}\n\nMore: ${link("Rooms")}, https://wiki.example/wiki?wiki=library&relPath=concepts%2FLoans.md, and LoanDesk.`, toolCalls: [read, other] }, FIRST, SECOND)).result).toMatchObject({ status: "done" });
      const search = { name: "library_read", input: '{"q":"SHELF-12"}', output: "No hits for «SHELF-12»." };
      expect((await run({ answer: `${ANSWER}\nDecided in SHELF-12.`, toolCalls: [read, search, other] })).result).toMatchObject({ reason: "other_source" });
    });

    test("a call whose text we do not have leaves the answer out, and so does another tool when no wiki text was read", async () => {
      expect((await run({ toolCalls: [read, { name: "code_search" }] })).result).toMatchObject({ reason: "other_source" });
      expect((await run({ toolCalls: [{ name: "issue_search", output: FOUND }] })).result).toMatchObject({ reason: "other_source" });
      expect((await run({ wikiTools: [] })).result).toMatchObject({ status: "left_out", reason: "other_source" });
    });

    test.each([
      ["the bot's own connector", "library_read"],
      ["Claude", "mcp__library__library_read"],
      ["Claude, with «__» in the server's name", "mcp__my__shelf__library_read"],
      ["Copilot", "library-library_read"],
      ["Copilot, with «-» in the server's name", "my-shelf-library_read"],
    ])("a tool that reads the wiki is known by its own name, as called by %s", async (_, name) => {
      expect(marks((await run({ toolCalls: [{ name, output: LOANS }] }, FIRST, SECOND)).result)).toEqual(["full", "half", "red"]);
    });

    test.each(["mcp__library__code_search", "library-code_search", "mcp__library__old-library_read", "library_read_all", "old_library_read", "mcp__library__library_read_all", "library-library_read_all",
      "x-tool_search_tool", "tool_search_tool_regex", "myToolSearch", "ToolSearchAll"])(
      "«%s» is another tool", async (name) => {
        expect((await run({ toolCalls: [{ name, output: LOANS }] }, FIRST, SECOND)).result).toMatchObject({ reason: "other_source" });
      });

    test.each([["Claude", "ToolSearch"], ["Copilot", "tool_search_tool"]])("%s's own search for a tool to load, `%s`, is no source", async (_, name) => {
      const toolCalls = [{ name }, { name: "mcp__library__library_read", output: LOANS }];
      expect(marks((await run({ toolCalls }, FIRST, SECOND)).result)).toEqual(["full", "half", "red"]);
    });

    test("a tool name that does not exist, and a tool that says what the bot does, count for nothing", async () => {
      const toolCalls = [read, { name: "libary_read", output: '{"error":"Unknown tool: libary_read"}' }, { name: "report_intent" }];
      const { result } = await run({ answer: `${ANSWER}\n\nThere is no libary_read.`, toolCalls }, FIRST, SECOND);
      expect(marks(result).slice(0, 3)).toEqual(["full", "half", "red"]);
    });
  });

  test("an answer with 14 claims: 13 are sent, and the last is not checked", async () => {
    const answer = `${Array.from({ length: 14 }, (_, i) => `- Rule number ${i + 1}`).join("\n")}\n\n**Sources**\n- ${link("Loans")}`;
    const all = Array.from({ length: 14 }, (_, i) => ({ c: i + 1, at: null, fit: "none" }));
    const { result, calls } = await run({ answer }, all);
    expect(marks(result)).toEqual([...Array(MAX_CHECKED_CLAIMS).fill("none"), "unchecked"]);
    expect(calls[0]!.prompt).toContain("13. Rule number 13\n\nPAGES:");
    expect(calls[0]!.prompt).toEndWith("for claims 1 to 13.");
  });

  test("a table, a code block, a quote and a nested list: the claims keep their order and numbers", async () => {
    const answer = [
      `This is what ${link("Loans")} says:`,
      "",
      "> You may keep a book for three weeks.",
      "",
      "| Thing | Fee |",
      "|---|---|",
      "| Book | 5 kr |",
      "",
      "- Films",
      "  - One week",
      "",
      "```",
      "three weeks is the longest loan of all",
      "```",
    ].join("\n");
    const { result } = await run({ answer }, [{ c: 1, at: "1-1", fit: "same" }], [{ n: 1, not: [] }]);
    expect(claimsIn(result).map(({ n, text, mark }) => [n, text, mark])).toEqual([
      [1, "You may keep a book for three weeks.", "full"],
      [2, "Films", "unchecked"],
      [3, "One week", "unchecked"],
    ]);
  });

  test("an answer with no claim in it is done, with no call", async () => {
    const { result, calls } = await run({ answer: `See ${link("Loans")}.` });
    expect(result).toMatchObject({ status: "done", claims: [] });
    expect(calls).toHaveLength(0);
  });
});

describe("over the wire", () => {
  const upstream = startFakeUpstream();
  afterAll(() => upstream.stop());
  const bot = () => driveBot("/nowhere", { model: "set-model", connector: "openai-compat", baseUrl: upstream.baseUrl, persona: "You are a pirate." });

  test("a request holds our system prompt and our user prompt, and nothing else", async () => {
    upstream.script(answerStep(JSON.stringify(FIRST)), answerStep(JSON.stringify(SECOND)));
    const { result } = await run({ bot: bot(), oneShot: undefined });
    expect(marks(result)).toEqual(["full", "half", "red"]);
    const { calls } = await run({}, FIRST, SECOND);
    expect(upstream.requests.map((r) => JSON.parse(r.rawBody))).toEqual(
      calls.map((c) => ({
        model: "set-model",
        messages: [
          { role: "system", content: c.systemPrompt },
          { role: "user", content: c.prompt },
        ],
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: expect.any(Number),
      })),
    );
  });

  /** The waits between requests, left out. */
  const withoutWaits = async <T>(body: () => Promise<T>): Promise<T> => {
    const { sleep } = retryClock;
    retryClock.sleep = async () => {};
    return body().finally(() => void (retryClock.sleep = sleep));
  };
  const strayCall = { chunks: [toolCallChunk("zebra_find", '{"query":"giraffe"}'), finishChunk("tool_calls")], afterMs: 50 };

  test("a tool call that nobody offered is not answered, and no request is sent after the limit", async () => {
    upstream.script(strayCall);
    const { result } = await run({ bot: bot(), oneShot: undefined, limitMs: 300 });
    const asked = upstream.requests.length;
    await Bun.sleep(1_100);
    expect(upstream.requests).toHaveLength(asked);
    // The wait before the next request is longer than the time left.
    expect(asked).toBe(1);
    expect(result).toMatchObject({ status: "failed", reason: "time_up" });
  });

  test("no word of a tool call that nobody offered is in a span or a log line", async () => {
    const seen: unknown[] = [];
    await configure({
      reset: true,
      sinks: { memory: (r) => void seen.push(r.message, r.properties) },
      loggers: [{ category: "muninn", sinks: ["memory"], lowestLevel: "trace" }, { category: ["logtape", "meta"], sinks: [] }],
    });
    const tracer = new Proxy(silentTracer(), {
      get: (t, key) => (typeof t[key as keyof Tracer] === "function" ? (...args: unknown[]) => (seen.push(key, args), "span") : t[key as keyof Tracer]),
    });
    try {
      upstream.script(strayCall, answerStep(JSON.stringify([{ c: 1, fit: "none" }])));
      await withoutWaits(() => run({ bot: bot(), oneShot: undefined, tracer }));
      expect(upstream.requests).toHaveLength(2);
      const all = JSON.stringify(seen);
      expect(all).toContain("claude:source-places");
      expect(all).not.toMatch(/zebra|giraffe/i);
      expect(all).toContain("called a tool");
    } finally {
      await reset();
    }
  });

  test("a list beside a tool call that nobody offered is not read, but asked for again", async () => {
    const withCall = (list: unknown) => ({ chunks: [textChunk(JSON.stringify(list)), toolCallChunk("zebra_find"), finishChunk("tool_calls")] });
    const none = [{ c: 1, fit: "none" }, { c: 2, fit: "none" }, { c: 3, fit: "none" }];
    upstream.script(withCall(none), answerStep(JSON.stringify(FIRST)), withCall([]), answerStep(JSON.stringify(SECOND)));
    const { result } = await withoutWaits(() => run({ bot: bot(), oneShot: undefined }));
    expect(marks(result)).toEqual(["full", "half", "red"]);
    expect(upstream.requests).toHaveLength(4);
  });

  test("a wait for the model's quota counts inside the limit, and the call is stopped at it", async () => {
    upstream.script({ status: 429, body: "{}" });
    // The wait is made far longer than the limit, so only the limit can end it.
    const { sleep } = retryClock;
    const waits: Promise<string>[] = [];
    retryClock.sleep = (_, signal) => {
      const wait = sleep(60_000, signal);
      waits.push(wait.then(() => "over", () => "stopped"));
      return wait;
    };
    try {
      const { result } = await run({ bot: bot(), oneShot: undefined, limitMs: 1_000 });
      expect(result).toMatchObject({ status: "failed", reason: "time_up" });
      expect(await Promise.all(waits)).toEqual(["stopped"]);
      expect(upstream.requests).toHaveLength(1);
    } finally {
      retryClock.sleep = sleep;
    }
  });
});

describe("listIn", () => {
  const LIST = '[{"c":1,"at":"1-1","fit":"same"}]';
  const list = [{ c: 1, at: "1-1", fit: "same" }];

  test.each([
    ["other brackets before it", `See [1-1] and [note]: ${LIST}`],
    ["a bracket after it", `${LIST}\nPiece [1-1] says it.`],
    ["an empty list after it", `${LIST}\nNothing else: []`],
    ["another list before it", `[{"c":1,"at":null,"fit":"none"}] No, wait: ${LIST}`],
    ["the form of a list before it", `As [{"c":…,"at":"…"}]: ${LIST}`],
    ["a code fence around it", `Here it is:\n\`\`\`json\n${LIST}\n\`\`\`\nThat is all.`],
    ["a broken list before it", `[{"c":2 "not":[{"c":1}]}] Again: ${LIST}`],
  ])("finds the list with %s", (_, reply) => expect(listIn(reply)).toEqual(list));

  test("a bracket or a quotation mark inside a text ends nothing", () => {
    expect(listIn('[{"n":1,"not":["a }] or \\"b\\""]}] [1-1]')).toEqual([{ n: 1, not: ['a }] or "b"'] }]);
    expect(listIn('[{"n":1,"not":["the sign \\"]\\" there"]}]')).toEqual([{ n: 1, not: ['the sign "]" there'] }]);
  });

  test("a reply of 100,000 characters with a text that never closes is read at once", () => {
    const start = performance.now();
    for (const last of ["", "\\", "\\\n"]) expect(listIn(`${"[{".repeat(100)}${'\\"'.repeat(50_000)}${last}`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(2_000);
  }, 120_000);

  test("what is no entry in the list is left out", () => {
    expect(listIn('[{"n":2},null,5,"a",[{"n":1}]]')).toEqual([{ n: 2 }]);
  });

  test("a list inside an entry is part of it", () => {
    expect(listIn('[{"n":1,"not":[{"n":2}]}]')).toEqual([{ n: 1, not: [{ n: 2 }] }]);
  });

  test.each([["[]"], [" [ ]\n"], ["```json\n[]\n```"]])("%j is an empty list", (reply) => expect(listIn(reply)).toEqual([]));

  test.each([
    ["none"],
    ["I found nothing: []"],
    ['[{"c":1}'],
    ['[{"n":1,"not":[]},{"n":2,"not":["5'],
    ['[{"n":1,"not":[{"text":"5 weeks"}]},{"n":2,"not":["5'],
    ['[{"n":1 "not":[{"text":"5 weeks"}]}]'],
    ['[{"n":2,"not":[{"n":1,"not":[]}]},{"n":1,"not":["6 we'],
    ['[{"n":2 "not":[{"n":1,"not":[]}]}]'],
    ['[{"n":2,"not":[{"n":1,"not":[]}],}]'],
    // Of two lists the last one is meant, and it is not whole.
    [`${LIST}\nAgain: [{"c":1,"at`],
    [`${LIST}\nAgain: [{"c":2 "not":[{"c":1}]}]`],
    [`${LIST}\nAgain: [${LIST}]`],
    // Nor is a reply whole that has a brace or a loose bracket beside the list.
    [`{"claims":${LIST}}`],
    [`{"claims":${LIST}`],
    [`${LIST}]`],
    [`${LIST}}`],
    [`[${LIST}`],
  ])("%j holds no list", (reply) => expect(listIn(reply)).toBeNull());

  // Taking the inner list for the reply's would make a claim full that is not.
  test("a list inside an entry is never the reply's, whatever sign is gone, too many or cut off", () => {
    const whole = '[{"n":2,"not":["a \\"b\\"",{"n":1,"not":[]}]},{"n":3,"not":[[{"n":1,"not":[]}],"5"]}]';
    const outer = (reply: string) => listIn(reply)?.every((x) => x.n !== 1) ?? true;
    const broken = [...whole].flatMap((_, i) => [
      whole.slice(0, i),
      whole.slice(0, i) + whole.slice(i + 1),
      ...['[', "]", "{", "}", '"', ",", ":", "\\"].map((c) => whole.slice(0, i) + c + whole.slice(i)),
    ]);
    expect(listIn(whole)).toHaveLength(2);
    expect(broken.flatMap((reply) => [reply, `See [1-1]: ${reply}\nDone.`, `[{"n":4}] No: ${reply}`]).filter((reply) => !outer(reply))).toEqual([]);
    // Cut off, nothing counts, not even the list before it.
    for (let i = 1; i < whole.length; i++) expect([listIn(whole.slice(0, i)), listIn(`[{"n":4}] No: ${whole.slice(0, i)}`)]).toEqual([null, null]);
  });
});
