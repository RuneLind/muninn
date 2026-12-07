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
