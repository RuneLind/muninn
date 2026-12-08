/**
 * A `<PageChain>` item resolves to the same page in the reader's render, the
 * index graph (`index.outgoing`) and lint `broken-link` (fix round 1 of PR
 * #962): a `[label](path)` item is read relative to the page, as the graph's
 * `resolveMarkdownTargets` reads every markdown link. Driven against a real
 * `buildWikiIndex` over a temp wiki. Synthetic pages.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWikiIndex, type WikiIndex } from "./store.ts";
import { lintWiki } from "./lint.ts";
import { renderWikiHtml } from "./render.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { Window } from "happy-dom";
import { paintPageChains } from "../dashboard/views/components/wiki-page-chain.ts";

// Each case is one chain page in `plans/` holding one item; `want` is the
// relPath all three must agree on, or null for no page.
const CASES: { name: string; item: string; want: string | null }[] = [
  { name: "root-form path", item: "[A](plans/a.mdx)", want: null },
  { name: "sibling", item: "[B](b.mdx)", want: "plans/b.mdx" },
  { name: "dot-dot", item: "[A](../plans/a.mdx)", want: "plans/a.mdx" },
  { name: "dot-slash", item: "[B](./b.mdx)", want: "plans/b.mdx" },
  { name: "sibling with an anchor", item: "[B](b.mdx#steg-2)", want: "plans/b.mdx" },
  { name: "bare anchor", item: "[Her](#anchor)", want: null },
  { name: "wikilink", item: "[[plans/a|A]]", want: "plans/a.mdx" },
  // An empty label reads as the target everywhere in the wiki (`wikiLinkText`):
  // a page link, drawn as a stop and not flagged by lint `page-chain`.
  { name: "wikilink, empty label", item: "[[plans/a|]]", want: "plans/a.mdx" },
  { name: "wikilink, blank label", item: "[[plans/a| ]]", want: "plans/a.mdx" },
  // A link out of the wiki is no page: not broken, flagged by lint `page-chain`
  // as «not one page link», and drawn as a neutral stop that keeps its link.
  { name: "external link", item: "[Spec](https://example.com/spec)", want: null },
  // A page link with text beside it: the link resolves everywhere, lint flags
  // the item, and the painter draws a text stop that keeps the link.
  { name: "page link and text", item: "[[plans/a|A]] og notatet", want: "plans/a.mdx" },
];
const MIXED = "[[plans/a|A]] og notatet";
const EXTERNAL = "[Spec](https://example.com/spec)";
/** An item that names no page and no target in the wiki: never a broken link. */
const notAPath = (item: string) => item === "[Her](#anchor)" || item === EXTERNAL;
const pageOf = (item: string) => ["---", "title: Kjede", "---", "", "# Kjede", "", '<PageChain title="T">', "", `1. ${item}`, "", "</PageChain>", ""].join("\n");
const relOf = (k: number) => `plans/y${k}.mdx`;

let root = "";
let index: WikiIndex;
let broken: Map<string, string[]>;
let chainFlagged: Map<string, string[]>;

beforeAll(async () => {
  root = await testTempDir(path.join(tmpdir(), "wiki-page-chain-parity-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  const page = (title: string) => ["---", `title: ${title}`, "---", "", `# ${title}`, ""].join("\n");
  await writeFile(path.join(root, "plans/a.mdx"), page("A"), "utf8");
  await writeFile(path.join(root, "plans/b.mdx"), page("B"), "utf8");
  for (const [k, c] of CASES.entries()) await writeFile(path.join(root, relOf(k)), pageOf(c.item), "utf8");
  index = await buildWikiIndex(root);
  const report = await lintWiki(index);
  broken = new Map();
  for (const f of report.findings.filter((x) => x.check === "broken-link")) broken.set(f.relPath, [...(broken.get(f.relPath) ?? []), f.message]);
  chainFlagged = new Map();
  for (const f of report.findings.filter((x) => x.check === "page-chain")) chainFlagged.set(f.relPath, [...(chainFlagged.get(f.relPath) ?? []), f.message]);
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("<PageChain> link parity: render, index graph, lint", () => {
  for (const [k, c] of CASES.entries()) {
    test(`${c.name}: ${c.item} → ${c.want ?? "no page"}`, async () => {
      const rel = relOf(k);
      const md = await Bun.file(path.join(root, rel)).text();
      const html = renderWikiHtml(md, index.resolve, { relPath: rel });
      const chain = html.slice(html.indexOf('class="page-chain"'), html.indexOf("</section>", html.indexOf('class="page-chain"')));
      const rendered = /data-relpath="([^"]*)"/.exec(chain)?.[1] ?? null;
      const graph = index.outgoing.get(rel) ?? [];
      const lintBroken = broken.get(rel) ?? [];
      expect({ rendered, graph, lintBroken: lintBroken.length > 0 }).toEqual({
        rendered: c.want,
        graph: c.want ? [c.want] : [],
        // A markdown path that names no page is broken; a bare anchor is no page link at all.
        lintBroken: c.want === null && !notAPath(c.item),
      });
      // Lint `page-chain` and the painter agree one way: an item the painter
      // draws as a page stop is never flagged as «not one page link». (A
      // flagged item may still render a page link, drawn as a text stop.)
      const doc = new Window().document;
      doc.body.innerHTML = `<div>${html}</div>`;
      paintPageChains(doc.body as unknown as HTMLElement, { pages: [], currentRelPath: null, lang: "no" });
      const painted = doc.querySelector(".pc-stop")!;
      if (painted.className === "pc-stop pc-s-none") expect({ item: c.item, flagged: chainFlagged.get(rel) ?? [] }).toEqual({ item: c.item, flagged: [] });
      if (c.item === MIXED) {
        expect(chainFlagged.get(rel) ?? []).toHaveLength(1);
        expect({ cls: painted.className, rels: Array.from(painted.querySelectorAll("a[data-relpath]"), (a) => a.getAttribute("data-relpath")) }).toEqual({
          cls: "pc-stop pc-s-none pc-text",
          rels: ["plans/a.mdx"],
        });
      }
      // The empty label's stop reads as its target, as `wikiLinkText` reads it.
      if (/\|\s*\]\]$/.test(c.item)) expect(chain).toContain('data-relpath="plans/a.mdx">plans/a</a>');
      // A link that names no page renders as the missing-link span, never a plain link.
      if (c.want === null && !notAPath(c.item)) expect(chain).toContain("wiki-link-missing");
      if (c.item === EXTERNAL) {
        // Render keeps the link out (as every external link in the reader), lint
        // says it is no page, and the painter draws it as a linked neutral stop.
        expect(chain).toContain('<a href="https://example.com/spec" target="_blank" rel="noopener">Spec</a>');
        expect(chainFlagged.get(rel) ?? []).toEqual(["<PageChain> item 1 is not one page link: «[Spec](https://example.com/spec)»"]);
        const doc = new Window().document;
        doc.body.innerHTML = `<div>${html}</div>`;
        paintPageChains(doc.body as unknown as HTMLElement, { pages: [], currentRelPath: rel, lang: "no" });
        const stop = doc.querySelector(".pc-stop")!;
        expect({ cls: stop.className, href: stop.querySelector("a.pc-label")?.getAttribute("href") ?? null }).toEqual({
          cls: "pc-stop pc-s-none pc-ext",
          href: "https://example.com/spec",
        });
      }
    });
  }
});
