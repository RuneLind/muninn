#!/usr/bin/env bun
/**
 * Sweep of the cross-wiki paths between the wikis given, read-only:
 *
 *   bun --no-env-file scripts/cross-wiki-sweep.ts <name>=<root> <name>=<root> [...] [--list]
 *
 * For every page of each wiki, against the others (`src/wiki/cross-wiki.ts`):
 *
 * - `written`: inline code spans in the page source that are a path into
 *   another wiki, read with the same matcher the renderer uses;
 * - `linked`: the links the reader's render of the page holds;
 * - `dead`: written paths that name no page there (always listed);
 * - `twins`: the page's `sister:` entries, and how many lead to a page.
 *
 * `written - dead - linked` is what the render left as code: a span in a
 * fence, in a link of the author's, or in a place the pass does not reach.
 * `--list` prints those pages too. `--lint` also runs `lintWiki` with the
 * same registry and prints its checks 31 and 32 (`cross-wiki-dead-path`,
 * `sister-one-way`), to hold against the dead lists above. Prints to stdout;
 * writes nothing.
 */

import {
  CROSS_WIKI_LINK_CLASS,
  readSisters,
  resolveCrossWikiPath,
  resolveCrossWikiSpan,
} from "../src/wiki/cross-wiki.ts";
import { crossWikiTargets, type CrossWikiRegistryEntry } from "../src/wiki/cross-wiki-targets.ts";
import { splitFrontmatter } from "../src/wiki/page-text.ts";
import { lintWiki } from "../src/wiki/lint.ts";
import { renderWikiHtml } from "../src/wiki/render.ts";
import { getWikiIndex, readWikiPage } from "../src/wiki/store.ts";

const args = process.argv.slice(2);
const list = args.includes("--list");
const lint = args.includes("--lint");
const registry: CrossWikiRegistryEntry[] = args
  .filter((a) => !a.startsWith("--"))
  .map((a) => {
    const eq = a.indexOf("=");
    if (eq <= 0) throw new Error(`expected <name>=<root>, got "${a}"`);
    return { name: a.slice(0, eq), root: a.slice(eq + 1) };
  });
if (registry.length < 2) {
  console.error("usage: bun --no-env-file scripts/cross-wiki-sweep.ts <name>=<root> <name>=<root> [...] [--list] [--lint]");
  process.exit(2);
}

const LINK_RE = new RegExp(`<a class="${CROSS_WIKI_LINK_CLASS}"[^>]* data-xwiki="([^"]*)"`, "g");
// Inline code in the source, single backticks, outside fences: a count to hold
// the render against, not the reader's own tokenizer.
const FENCE_RE = /^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[^\n]*$/gm;
const SPAN_RE = /`([^`\n]+)`/g;

for (const own of registry) {
  const index = await getWikiIndex({ root: own.root });
  if (!index) {
    console.log(`=== ${own.name}: no wiki at ${own.root}`);
    continue;
  }
  const targets = await crossWikiTargets({ registry, ownRoot: own.root, text: null });
  const per = new Map<string, { written: number; linked: number; dead: string[]; sisters: number; twins: number; deadTwins: string[] }>();
  const row = (wiki: string) => {
    let r = per.get(wiki);
    if (!r) per.set(wiki, (r = { written: 0, linked: 0, dead: [], sisters: 0, twins: 0, deadTwins: [] }));
    return r;
  };
  const gaps: string[] = [];
  let pages = 0;
  let pagesWithPaths = 0;
  for (const meta of index.pages) {
    const markdown = await readWikiPage(index, meta);
    if (markdown === null) continue;
    pages++;
    const body = splitFrontmatter(markdown).body.replace(FENCE_RE, "");
    let written = 0;
    for (const m of body.matchAll(SPAN_RE)) {
      const hit = resolveCrossWikiSpan(m[1]!, targets);
      if (!hit) continue;
      written++;
      row(hit.wiki).written++;
      if (hit.kind === "dead") row(hit.wiki).dead.push(`${meta.relPath}: ${m[1]}`);
    }
    for (const entry of readSisters(markdown)) {
      const hit = resolveCrossWikiPath(entry, targets);
      if (!hit) continue;
      row(hit.wiki).sisters++;
      if (hit.kind === "page") row(hit.wiki).twins++;
      else row(hit.wiki).deadTwins.push(`${meta.relPath}: ${entry}`);
    }
    if (written === 0) continue;
    pagesWithPaths++;
    const html = renderWikiHtml(markdown, index.resolve, { stripTitle: meta.title, relPath: meta.relPath, crossWiki: targets });
    let linked = 0;
    for (const m of html.matchAll(LINK_RE)) {
      linked++;
      row(m[1]!).linked++;
    }
    const dead = [...body.matchAll(SPAN_RE)].filter((m) => resolveCrossWikiSpan(m[1]!, targets)?.kind === "dead").length;
    if (linked !== written - dead) gaps.push(`${meta.relPath}: written ${written}, dead ${dead}, linked ${linked}`);
  }
  console.log(`=== ${own.name} (${pages} pages, ${pagesWithPaths} with a path to another wiki)`);
  for (const [wiki, r] of per) {
    console.log(
      `  -> ${wiki}: written ${r.written}, linked ${r.linked}, dead ${r.dead.length} · sister entries ${r.sisters}, twins ${r.twins}, dead ${r.deadTwins.length}`,
    );
    for (const d of r.dead) console.log(`     dead path  ${d}`);
    for (const d of r.deadTwins) console.log(`     dead twin  ${d}`);
  }
  if (gaps.length) {
    console.log(`  ${gaps.length} page(s) where the render links fewer than written${list ? ":" : " (--list shows them)"}`);
    if (list) for (const g of gaps) console.log(`     ${g}`);
  }
  if (lint) {
    const { findings } = await lintWiki(index, { crossWiki: { registry } });
    const mine = findings.filter((f) => f.check === "cross-wiki-dead-path" || f.check === "sister-one-way");
    const dead = mine.filter((f) => f.check === "cross-wiki-dead-path").length;
    console.log(`  lint: cross-wiki-dead-path ${dead}, sister-one-way ${mine.length - dead}`);
    for (const f of mine) console.log(`     lint ${f.check}  ${f.relPath}${f.line ? `:${f.line}` : ""}: ${f.message}`);
  }
}
