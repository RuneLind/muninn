import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { CROSS_WIKI_LINK_CLASS, resolveCrossWikiSpan, type CrossWikiTarget } from "./cross-wiki.ts";
import { clearCrossWikiAliasMemo, crossWikiTargets } from "./cross-wiki-targets.ts";
import { lintWiki, type LintFinding } from "./lint.ts";
import { renderWikiHtml } from "./render.ts";
import { splitFrontmatter } from "./page-text.ts";
import { buildWikiIndex, readWikiPage } from "./store.ts";

// Three wikis: `kode` (no alias, tail `kode-root`), `fag` (alias
// `huginn-nav/wiki`, tail `b/wiki`) and `mim` (tail `mim`).
let base = "";
let kode = "";
let fag = "";
let mim = "";

function page(root: string, rel: string, text: string): void {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const registry = () => [
  { name: "kode", root: kode },
  { name: "fag", root: fag },
  { name: "mim", root: mim },
];
const getIndex = (root: string) => buildWikiIndex(root);

async function lint(root: string, reg = registry()): Promise<LintFinding[]> {
  const { findings } = await lintWiki(await buildWikiIndex(root), { crossWiki: { registry: reg, getIndex } });
  return findings.filter((f) => f.check === "cross-wiki-dead-path" || f.check === "sister-one-way");
}

beforeAll(() => {
  base = realpathSync(testTempDirSync(path.join(tmpdir(), "muninn-xw-lint-")));
  kode = path.join(base, "a", "kode-root");
  fag = path.join(base, "b", "wiki");
  mim = path.join(base, "c", "mim");
  for (const r of [kode, fag, mim]) mkdirSync(r, { recursive: true });
  writeFileSync(path.join(fag, ".wiki-reader.json"), JSON.stringify({ rootAliases: ["huginn-nav/wiki"] }));

  page(fag, "concepts/Lovvalg.md", `---\ntitle: Lovvalg\nsister: ${kode}/concepts/lovvalg.md\n---\n# Lovvalg\n`);
  page(fag, "concepts/Avgift.md", "---\ntitle: Avgift\n---\n# Avgift\n");
  page(fag, "concepts/Feil.md", `---\ntitle: Feil\nsister: ${kode}/concepts/annen.md\n---\n# Feil\n`);
  page(mim, "notes/n.md", "---\ntitle: N\n---\n# N\n");

  // Two-way: kode names fag by alias, fag names kode by absolute path.
  page(kode, "concepts/lovvalg.md", "---\ntitle: lovvalg\nsister: huginn-nav/wiki/concepts/Lovvalg.md\n---\n# lovvalg\n");
  // One-way: Avgift's sister: is empty.
  page(kode, "concepts/avgift.md", "---\ntitle: avgift\nsister:\n  - /x/huginn-nav/wiki/concepts/Avgift.md\n---\n# avgift\n");
  // One-way, and the twin names another page of kode instead.
  page(kode, "concepts/feil.md", "---\ntitle: feil\nsister: huginn-nav/wiki/concepts/Feil.md\n---\n# feil\n");
  page(kode, "concepts/annen.md", "---\ntitle: annen\n---\n# annen\n");
  // A dead sister: entry.
  page(kode, "concepts/borte.md", "---\ntitle: borte\nsister: huginn-nav/wiki/concepts/Borte.md\n---\n# borte\n");
  // Spans: one live, one dead, one dead in a fence, one dead inside the author's link.
  page(
    kode,
    "plans/p.md",
    [
      "---",
      "title: p",
      "---",
      "# p",
      "",
      "Se `huginn-nav/wiki/concepts/Lovvalg.md` og `huginn-nav/wiki/concepts/Mangler.md`.",
      "",
      "```",
      "huginn-nav/wiki/concepts/IFence.md",
      "```",
      "",
      "```",
      "`huginn-nav/wiki/concepts/IFence2.md`",
      "```",
      "",
      "[`huginn-nav/wiki/concepts/ILenke.md`](https://example.com)",
      "",
      "- `c/mim/notes/n.md` and `c/mim/notes/borte.md § Del`",
      "",
    ].join("\n"),
  );
});
beforeEach(() => clearCrossWikiAliasMemo());

describe("cross-wiki-dead-path", () => {
  test("a dead code-span path is a finding on its line; a live one is not", async () => {
    const dead = (await lint(kode)).filter((f) => f.check === "cross-wiki-dead-path" && f.detail === "span");
    expect(dead.map((f) => [f.relPath, f.line, f.message])).toEqual([
      ["plans/p.md", 6, "`huginn-nav/wiki/concepts/Mangler.md` names no page in fag (concepts/Mangler.md)"],
      ["plans/p.md", 18, "`c/mim/notes/borte.md § Del` names no page in mim (notes/borte.md)"],
    ]);
  });

  test("a path in a fence or inside the author's own link is not a finding", async () => {
    const texts = (await lint(kode)).map((f) => f.message).join("\n");
    expect(texts).not.toContain("IFence");
    expect(texts).not.toContain("ILenke");
  });

  test("a dead sister: entry is a finding", async () => {
    const dead = (await lint(kode)).filter((f) => f.check === "cross-wiki-dead-path" && f.detail === "sister");
    expect(dead).toEqual([
      {
        check: "cross-wiki-dead-path",
        relPath: "concepts/borte.md",
        message: "sister: huginn-nav/wiki/concepts/Borte.md names no page in fag (concepts/Borte.md)",
        detail: "sister",
        line: 3,
      },
    ]);
  });
});

describe("sister-one-way", () => {
  test("a twin whose sister: does not name the page back is a finding; one that does, by another spelling, is not", async () => {
    const oneWay = (await lint(kode)).filter((f) => f.check === "sister-one-way");
    expect(oneWay.map((f) => [f.relPath, f.message])).toEqual([
      ["concepts/avgift.md", "sister: names fag: concepts/Avgift.md, whose sister: does not name this page"],
      ["concepts/feil.md", "sister: names fag: concepts/Feil.md, whose sister: does not name this page; it names concepts/annen.md here instead"],
    ]);
  });

  test("the other side: fag's pages name kode pages that name them back, so nothing", async () => {
    // Lovvalg ↔ lovvalg is two-way from fag's side as well; Feil names annen, which has no sister:.
    const oneWay = (await lint(fag)).filter((f) => f.check === "sister-one-way");
    expect(oneWay.map((f) => f.relPath)).toEqual(["concepts/Feil.md"]);
  });

  test("silent when the linted wiki is not in the registry: no wiki can name it", async () => {
    const reg = registry().filter((e) => e.name !== "kode");
    const found = await lint(kode, reg);
    expect(found.filter((f) => f.check === "sister-one-way")).toEqual([]);
    expect(found.some((f) => f.check === "cross-wiki-dead-path")).toBe(true);
  });
});

describe("silent without the other wikis", () => {
  test("no crossWiki dep: no finding", async () => {
    const { findings, counts } = await lintWiki(await buildWikiIndex(kode));
    expect(findings.filter((f) => f.check === "cross-wiki-dead-path" || f.check === "sister-one-way")).toEqual([]);
    expect(counts["cross-wiki-dead-path"]).toBe(0);
    expect(counts["sister-one-way"]).toBe(0);
  });

  test("a registry holding only the linted wiki: no finding", async () => {
    expect(await lint(kode, [{ name: "kode", root: kode }])).toEqual([]);
  });
});

// The renderer and the lint read the same spans (D6). The oracle is the source,
// read as the sweep reads it: inline spans outside fences and outside the
// author's links. Its live spans must be what the renderer linked, and its dead
// spans what the lint reported.
describe("parity with the renderer", () => {
  const FENCE_RE = /^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[^\n]*$/gm;
  const MD_LINK_RE = /\[[^\]\n]*\]\([^)\n]*\)/g;
  const SPAN_RE = /`([^`\n]+)`/g;
  const LINKED_RE = new RegExp(`<a class="${CROSS_WIKI_LINK_CLASS}"[^>]*><code>([^<]*)</code></a>`, "g");
  const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

  test("on every kode page, renderer linked = source live, and lint dead = source dead", async () => {
    const index = await buildWikiIndex(kode);
    const targets: CrossWikiTarget[] = await crossWikiTargets({ registry: registry(), ownRoot: kode, text: null, getIndex });
    const lintDead = (await lint(kode)).filter((f) => f.detail === "span").map((f) => `${f.relPath}\t${/^`(.*)` names/.exec(f.message)![1]}`);
    const linked: string[] = [];
    const live: string[] = [];
    const dead: string[] = [];
    for (const meta of index.pages) {
      const markdown = (await readWikiPage(index, meta))!;
      const html = renderWikiHtml(markdown, index.resolve, { stripTitle: meta.title, crossWiki: targets });
      for (const m of html.matchAll(LINKED_RE)) linked.push(`${meta.relPath}\t${unescape(m[1]!)}`);
      const body = splitFrontmatter(markdown).body.replace(FENCE_RE, "").replace(MD_LINK_RE, "");
      for (const m of body.matchAll(SPAN_RE)) {
        const hit = resolveCrossWikiSpan(m[1]!, targets);
        if (hit?.kind === "page") live.push(`${meta.relPath}\t${m[1]}`);
        if (hit?.kind === "dead") dead.push(`${meta.relPath}\t${m[1]}`);
      }
    }
    expect(live.length).toBeGreaterThan(1);
    expect(dead.length).toBeGreaterThan(1);
    expect(linked.sort()).toEqual(live.sort());
    expect(lintDead.sort()).toEqual(dead.sort());
  });
});

// A finding's line is where THAT occurrence stands: the code span the renderer
// read, or the `sister:` key YAML read. The same path written earlier
// elsewhere (a fence, prose, a comment, the frontmatter, the author's own
// link) is not it.
describe("the line a finding names", () => {
  let lin = "";
  const D = "huginn-nav/wiki/concepts/";
  const linLint = async (rel: string, detail: string) =>
    (await lint(lin, [{ name: "lin", root: lin }, ...registry().filter((e) => e.name !== "kode")]))
      .filter((f) => f.relPath === rel && f.detail === detail)
      .map((f) => [f.line, /^(?:`(.*)`|sister: (\S+)) names/.exec(f.message)!.slice(1).find(Boolean)]);

  beforeAll(() => {
    lin = path.join(base, "d", "lin");
    mkdirSync(lin, { recursive: true });
    page(
      lin,
      "plans/q.md",
      [
        "---", //                                         1
        "title: q",
        `sister: ${D}Dod1.md`, //                          3
        "---",
        "# q", //                                          5
        "",
        `Prose /x/${D}Dod2.md here.`, //                   7
        "",
        `<!-- ${D}Dod1.md -->`, //                         9
        "",
        `Spans: \`${D}Dod1.md\` and \`${D}Dod2.md\`.`, // 11
        "",
        "```", //                                         13
        `\`${D}Dod3.md\``,
        "```", //                                         15
        "",
        `\`${D}Dod3.md\` then [\`${D}Dod4.md\`](https://example.com)`, // 17
        "",
        `Real \`${D}Dod4.md\` and [[Foo|\`${D}Dod5.md\`]]`, // 19
        "",
        `<Fold title="\`${D}Dod7.md\`">`, //              21
        "",
        `Real \`${D}Dod5.md\` and \`${D}Dod6.md\``, //   23
        "",
        "</Fold>", //                                     25
        "",
        `\`${D}Dod7.md\``, //                              27
        "",
        "~~~", //                                         29
        `\`${D}Dod8.md\``,
        "~~~", //                                         31
        "",
        `\`\`${D}Dod9.md\`\` multi and \`${D}Dod1.md\` again.`, // 33
        "",
      ].join("\n"),
    );
    page(
      lin,
      "concepts/s.md",
      [
        "---",
        "title: s",
        `# was: ${D}Dod9.md`, //                    3
        "sister:",
        `  - /x/${D}Dod7.md`, //                    5
        `  - ${D}Dod7.md`,
        `  - ${D}Dod7.md`, //                       7
        `  - "${D}D\\u00e9d.md"`,
        `  - ${D}Dod9.md`, //                       9
        "---",
        "# s",
      ].join("\n"),
    );
    page(lin, "concepts/t.md", ["---", "title: t", `sister: [${D}Dod8.md,`, `  '${D}Dod8.md']`, "---", "# t"].join("\n"));
    page(
      lin,
      "plans/links.md",
      [
        "---",
        "title: links",
        "---",
        "",
        `[\`${D}LX.md\`](other.md) and [\`${D}LY.md\`](./other.md) and ![\`${D}LZ.md\`](x.png)`, // 5
        "",
        `\`${D}LX.md\` \`${D}LY.md\` \`${D}LZ.md\``, // 7
        "",
      ].join("\n"),
    );
    page(
      lin,
      "plans/fold.md",
      [
        "---",
        "title: fold",
        "---",
        "",
        `<Fold title="\`${D}FP.md\`">`, // 5
        "",
        "Inside.",
        "",
        "</Fold>",
        "",
        `<Question id="Q1" choices="\`${D}FQ.md\`|b">`,
        "",
        "Which?",
        "",
        "</Question>",
        "",
        `Body \`${D}FP.md\` and \`${D}FQ.md\`.`, // 17
        "",
      ].join("\n"),
    );
    page(
      lin,
      "plans/once.md",
      [
        "---", //                                       1
        "title: once",
        "summary: a long frontmatter",
        "tags:",
        "  - a", //                                     5
        "  - b",
        "  - c",
        "related:",
        "  - x.md",
        "---", //                                       10
        "",
        "| a | b |",
        "|---|---|",
        `| x | \`${D}OTable.md\` |`, //                14
        "",
        "> [!NOTE]",
        `> See \`${D}OCallout.md\`.`, //              17
        "",
        "~~~",
        "plain",
        "~~~",
        "",
        `After \`${D}OTilde.md\`.`, //                23
        "",
        "<!-- a comment -->",
        "",
        `After \`${D}OComment.md\`.`, //              27
        "",
      ].join("\n"),
    );
    page(lin, "plans/crlf.md", ["---", "title: crlf", `summary: ${D}OCrlf.md`, "---", "", "Intro.", "", `Here \`${D}OCrlf.md\`.`, ""].join("\r\n"));
    page(lin, "plans/fm.md", ["---", "title: fm", `summary: about ${D}OFm.md`, "---", "", "Intro.", "", `Here \`${D}OFm.md\`.`, ""].join("\n"));
    page(lin, "concepts/u.md", ["---", "title: u", `x: &a ${D}Dod10.md`, "sister: *a", "---", "# u"].join("\n"));
    // A comment between the items of a multi-line flow list.
    page(lin, "concepts/fc.md", ["---", "title: fc", `sister: [${D}F1.md, # note`, `  ${D}F2.md]`, "---", "# fc"].join("\n"));
    // A plain scalar on the line after the key.
    page(lin, "concepts/ns.md", ["---", "title: ns", "sister:", `  ${D}N1.md`, "---", "# ns"].join("\n"));
    // Two sister: keys: YAML reads the last.
    page(
      lin,
      "concepts/two.md",
      ["---", "title: two", `sister: ${D}K1.md`, "summary: between", "sister:", `  - ${D}K2.md`, "---", "# two"].join("\n"),
    );
  });

  test("a dead span takes a line only when its text occurs once in the body", async () => {
    // The renderer's span list carries no source offsets, so a line is named
    // only when the text has one occurrence past the frontmatter. Dod1 (9, 11,
    // 33), Dod2 (7, 11), Dod3 (14, 17), Dod4 (17, 19), Dod5 (19, 23) and Dod7
    // (21, 27) occur twice or more: no line. Dod6, Dod8 (in a `~~~` block,
    // which renders) and Dod9 occur once.
    expect(await linLint("plans/q.md", "span")).toEqual([
      [undefined, `${D}Dod1.md`],
      [undefined, `${D}Dod2.md`],
      [undefined, `${D}Dod3.md`],
      [undefined, `${D}Dod4.md`],
      [undefined, `${D}Dod5.md`],
      [23, `${D}Dod6.md`],
      [undefined, `${D}Dod7.md`],
      [30, `${D}Dod8.md`],
      [33, `${D}Dod9.md`],
      [undefined, `${D}Dod1.md`],
    ]);
  });

  test("a span inside a link the renderer drops, written again bare: no line for either", async () => {
    // The renderer keeps a span as plain code when it drops the author's link
    // (a relative page, an image), so both copies may be findings; neither
    // gets the other's line, and no two get the same wrong one.
    const found = await linLint("plans/links.md", "span");
    expect(found.length).toBeGreaterThanOrEqual(3);
    expect(found.every(([line]) => line === undefined)).toBe(true);
    expect(new Set(found.map(([, t]) => t))).toEqual(new Set([`${D}LX.md`, `${D}LY.md`, `${D}LZ.md`]));
  });

  test("a component attribute holding the span's text: two occurrences, no line", async () => {
    expect(await linLint("plans/fold.md", "span")).toEqual([
      [undefined, `${D}FP.md`],
      [undefined, `${D}FQ.md`],
    ]);
  });

  test("a text that occurs once takes its exact line: a table cell, a callout, after a ~~~ block, after a comment, a long frontmatter", async () => {
    expect(await linLint("plans/once.md", "span")).toEqual([
      [14, `${D}OTable.md`],
      [17, `${D}OCallout.md`],
      [23, `${D}OTilde.md`],
      [27, `${D}OComment.md`],
    ]);
  });

  test("a CRLF file: its frontmatter is still not the body, and the line is in the file's own numbering", async () => {
    expect(await linLint("plans/crlf.md", "span")).toEqual([[8, `${D}OCrlf.md`]]);
  });

  test("the frontmatter is not the body: the same text in summary: and once in the body is the body's line", async () => {
    expect(await linLint("plans/fm.md", "span")).toEqual([[8, `${D}OFm.md`]]);
  });

  // Every dead sister: entry is on the line of the sister: key, whatever
  // shape its value takes: the message names the entry.
  test("a dead sister: entry is on the sister: key's line: a block list, a scalar on the key", async () => {
    expect(await linLint("concepts/s.md", "sister")).toEqual([
      [4, `/x/${D}Dod7.md`],
      [4, `${D}Dod7.md`],
      [4, `${D}Dod7.md`],
      [4, `${D}Déd.md`],
      [4, `${D}Dod9.md`],
    ]);
    expect(await linLint("plans/q.md", "sister")).toEqual([[3, `${D}Dod1.md`]]);
  });

  test("an inline list's entries are on the key's line, also across lines", async () => {
    expect(await linLint("concepts/t.md", "sister")).toEqual([
      [3, `${D}Dod8.md`],
      [3, `${D}Dod8.md`],
    ]);
  });

  test("a comment inside a flow list, and a scalar on the next line: the key's line", async () => {
    expect(await linLint("concepts/fc.md", "sister")).toEqual([
      [3, `${D}F1.md`],
      [3, `${D}F2.md`],
    ]);
    expect(await linLint("concepts/ns.md", "sister")).toEqual([[3, `${D}N1.md`]]);
  });

  test("two sister: keys: the entry YAML reads is on the last key's line", async () => {
    expect(await linLint("concepts/two.md", "sister")).toEqual([[5, `${D}K2.md`]]);
  });

  test("an entry not written in the sister: block (a YAML alias) is on the key's line", async () => {
    expect(await linLint("concepts/u.md", "sister")).toEqual([[4, `${D}Dod10.md`]]);
  });
});
