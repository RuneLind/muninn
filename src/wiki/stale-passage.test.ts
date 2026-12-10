/**
 * The STALE tab's passages as the reader draws them (fix round 2 batch 1),
 * end to end on a temp git wiki: the page report (`stalePageReport`) drawn by
 * the tab (`staleBodyHtml`). The marks are pinned against independent
 * oracles on the FULL source line: the claim rule's dates and the backlink
 * graph's links, resolved through the real index. Synthetic text only.
 */
import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { maskLineCodeSpans } from "../format/code-spans.ts";
import { dateSpans } from "./date-dm.ts";
import { normalizeRelPath } from "./rel-path.ts";
import { hitWindow, stalePageReport } from "./stale.ts";
import type { PassageSegment } from "./stale-passage.ts";
import { buildWikiIndex, extractMarkdownLinks, resolveMarkdownTargets, type WikiIndex } from "./store.ts";
import { extractWikilinks } from "./wikilinks.ts";
import { staleBodyHtml, type StaleReportView } from "../dashboard/views/components/wiki-stale-tab.ts";

async function git(cwd: string, ...args: string[]): Promise<void> {
  const proc = Bun.spawn(["git", "-C", cwd, "-c", "user.email=f@example.com", "-c", "user.name=f", "-c", "commit.gpgsign=false", ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
}

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`;
const HUB = "plans/foo.md";
const asOfMs = Date.parse("2026-06-20T23:59:59.999Z");

/** A seeded PRNG (mulberry32): the generated passages are the same every run. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => "ord ".repeat(Math.ceil(n / 4)).slice(0, n);

// ── The named repros ───────────────────────────────────────────────────────

const LONG_WL = "[[plans/2026-10-13-melosys-8351-dagsrapport-for-skarp-kjoring|rapporten]]";
const LONG_MD = "[rapporten](../plans/2026-10-13-melosys-8351-dagsrapport-for-skarp-kjoring.md)";
/** Finding 1: the link to this page more than 360 chars before the claim, with
 *  another link where the left piece stops. */
const gapLine = (mid: string) => `Se [[plans/foo|samlesiden]] ${pad(150)} ${mid} ${pad(300)} gjenstår, 28.10. Mer tekst.`;
/** Finding 2: a line whose right piece starts inside `link`, after its
 *  opening and before `inner` (a date in its label). */
function rightCutLine(link: string, inner: string, open: string): string {
  for (let k = 0; k < 200; k++) {
    const line = `Se [[plans/foo|samlesiden]] ${pad(400)} ${link} ${pad(k)} til gjenstår, 28.10. ${pad(10)}`;
    const ls = line.indexOf("[[plans/foo"), le = line.indexOf("]]", ls) + 2, cs = line.indexOf("28.10");
    const right = hitWindow(line, ls, le, cs, cs + 5).split(" … ")[1] ?? "";
    if (right.includes(inner) && !right.includes(open)) return line;
  }
  throw new Error("no right-cut line");
}
const RIGHT_CUT = rightCutLine("[[plans/2026-09-22-inspeksjon|første simulering 03.07]]", "03.07]]", "[[");
// A markdown label holding a date would itself be the claim, so this one's date is in its target.
const RIGHT_CUT_MD = rightCutLine("[første simulering](2026-09-22-inspeksjon-03.07.md)", "ring](", "[første");
const PAREN = "[x](https://en.wikipedia.org/wiki/A_(b)_2026-10-13) etter [[plans/foo]].";
const CODE_LABEL = "Se [[plans/foo|the `Foo` plan]] og [kilden](foo.md), sendt 07.12.";

// ── Generated passages for the parity sweep ────────────────────────────────

const TOKENS: (() => string)[] = [
  () => "[[foo|samlesiden]]",
  () => "[[plans/foo]]",
  () => "[[The Foo Page]]",
  () => "[kilden](foo.md)",
  () => "[ikke denne](foo.mdx)",
  () => "[kilden 07.12](./foo.md#del)",
  () => "[[archive/foo|arkivet 03.07]]",
  () => "[[plans/2026-09-22-inspeksjon|første simulering 03.07]]",
  () => "[annen](../archive/foo.md)",
  () => "[w](https://en.wikipedia.org/wiki/A_(b)_2026-10-13)",
  () => "[docs](https://example.com/foo.md)",
  () => "`kode 23.10`",
  () => "28.10",
  () => "4.11.2026",
  () => "2026-10-23",
  () => "Opus 4.6",
  () => "section 4.2",
  () => LONG_WL,
  () => LONG_MD,
];
function generated(n: number): string[] {
  const r = rng(975);
  const out: string[] = [];
  while (out.length < n) {
    const parts: string[] = [];
    const k = 3 + Math.floor(r() * 7);
    for (let i = 0; i < k; i++) parts.push(r() < 0.45 ? pad(10 + Math.floor(r() * 240)) : TOKENS[Math.floor(r() * TOKENS.length)]!());
    // Every line links to this page and makes a date claim, at random places.
    parts.splice(Math.floor(r() * (parts.length + 1)), 0, "[[plans/foo|samlesiden]]");
    parts.splice(Math.floor(r() * (parts.length + 1)), 0, "gjenstår, 28.10");
    out.push(`Linje ${out.length}: ${parts.join(" ")}.`);
  }
  return out;
}
const GENERATED = [...generated(300), gapLine(LONG_WL), gapLine(LONG_MD), RIGHT_CUT, RIGHT_CUT_MD];

// ── Oracles, on the full line ──────────────────────────────────────────────

/** The claim rule's masks, its own regexes: code spans, whole wikilinks, `](target)`. */
const claimMasked = (t: string) => {
  const fill = (x: string) => "·".repeat(x.length);
  return maskLineCodeSpans(t).replace(/\[\[[^\]\n]*\]\]/g, fill).replace(/\]\([^)\n]*\)/g, fill);
};
/** The backlink graph's link grammar (`WIKILINK_RE`, `MD_LINK_RE`). */
const GRAPH_LINKS = /!?\[\[[^\]|\n]+?(?:\|[^\]\n]*?)?\]\]|!?\[[^\]]*\]\([^)]+\)/g;

/** The window's pieces on the line: the passage text's pieces, found in order. */
function piecesOf(line: string, text: string): [number, number][] {
  const body = text.replace(/^…/, "").replace(/…$/, "");
  const out: [number, number][] = [];
  let from = 0;
  for (const piece of body.split(" … ")) {
    const at = line.indexOf(piece, from);
    if (at < 0) throw new Error(`piece not verbatim: ${piece}`);
    out.push([at, at + piece.length]);
    from = at + piece.length;
  }
  return out;
}

function oracle(line: string, text: string, from: string, index: WikiIndex) {
  const pieces = piecesOf(line, text);
  const inPiece = (s: number, e: number) => pieces.some(([a, b]) => s >= a && e <= b);
  const links = [...line.matchAll(GRAPH_LINKS)].map((m) => ({ s: m.index!, e: m.index! + m[0].length, raw: m[0] }));
  const self = links.filter((l) => {
    if (!inPiece(l.s, l.e)) return false;
    if (l.raw.includes("[[")) return extractWikilinks(l.raw).some((t) => normalizeRelPath(index.resolve(t)?.relPath ?? "") === HUB);
    return !l.raw.startsWith("!") && resolveMarkdownTargets(from, extractMarkdownLinks(l.raw)).includes(HUB);
  }).length;
  const dates = dateSpans(claimMasked(line))
    .filter(([s, e]) => inPiece(s, e) && !links.some((l) => s < l.e && e > l.s && !inPiece(l.s, l.e)))
    .map(([s, e]) => line.slice(s, e));
  return { self, dates };
}

/** One drawn passage line's marks, read off the tab's HTML. */
const unesc = (h: string) => h.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
function drawn(html: string) {
  return {
    self: (html.match(/data-stale-self/g) ?? []).length,
    dates: [...html.matchAll(/data-stale-date>([^<]*)</g)].map((m) => unesc(m[1]!)),
    visible: unesc(html.replace(/<[^>]+>/g, "")),
  };
}

describe("STALE passages drawn from the page report", () => {
  let root = "";
  let index: WikiIndex;
  /** The tab's passage lines per linking page: line number → HTML. */
  let lines: Map<string, Map<number, string>>;
  let texts: Map<string, Map<number, string>>;
  const write = async (rel: string, text: string) => {
    await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  };
  const FIXTURES: [string, string][] = [
    ["plans/gap-wl.md", gapLine(LONG_WL)],
    ["plans/gap-md.md", gapLine(LONG_MD)],
    ["plans/right-cut.md", RIGHT_CUT],
    ["plans/paren.md", PAREN],
    ["plans/code-label.md", CODE_LABEL],
    ["plans/gen.md", GENERATED.join("\n\n")],
  ];

  test("setup", async () => {
    root = await testTempDir(path.join(tmpdir(), "wiki-stale-passage-"));
    await git(root, "init", "-q", "-b", "main");
    await write(HUB, page("The Foo Page", "Body."));
    await write("archive/foo.md", page("Arkiv", "Body."));
    await write("plans/2026-09-22-inspeksjon.md", page("Inspeksjon", "Body."));
    await write("plans/2026-10-13-melosys-8351-dagsrapport-for-skarp-kjoring.md", page("Dagsrapport", "Body."));
    for (const [rel, body] of FIXTURES) await write(rel, page(path.basename(rel), body));
    await git(root, "add", "-A");
    await git(root, "commit", "-q", "--date", "2026-05-01T10:00:00Z", "-m", "seed");
    await write(HUB, page("The Foo Page", "Body two."));
    await git(root, "add", "-A");
    await git(root, "commit", "-q", "--date", "2026-06-18T10:00:00Z", "-m", "hub");
    index = await buildWikiIndex(root);
    const report = await stalePageReport(index, index.resolveRelPath(HUB)!, { asOfMs });
    const html = staleBodyHtml(report as unknown as StaleReportView);
    lines = new Map();
    texts = new Map();
    for (const card of html.split('<div class="wiki-stale-item').slice(1)) {
      const rel = /data-stale-linking="([^"]+)"/.exec(card)![1]!;
      const m = new Map<number, string>();
      for (const x of card.matchAll(/<div class="wiki-stale-line"><span class="wiki-stale-ln">L(\d+)<\/span> (.*?)<\/div>/g)) m.set(Number(x[1]), x[2]!);
      lines.set(rel, m);
    }
    for (const l of report.buckets!.linking) texts.set(l.relPath, new Map(l.passages.map((p) => [p.line, p.text])));
  }, 30_000);

  /** The one passage of a one-line fixture: its HTML and window text. */
  const only = (rel: string) => {
    const m = lines.get(rel);
    expect([rel, m?.size]).toEqual([rel, 1]);
    const [line, html] = [...m!.entries()][0]!;
    return { html: html!, text: texts.get(rel)!.get(line)! };
  };

  test("finding 1: a link cut where the left piece stops is a chip, and the claim's own date is marked", () => {
    for (const rel of ["plans/gap-wl.md", "plans/gap-md.md"]) {
      const { html, text } = only(rel);
      expect([rel, text.includes(" … ")]).toEqual([rel, true]);
      const d = drawn(html);
      expect([rel, d.dates]).toEqual([rel, ["28.10"]]);
      expect([rel, d.self]).toEqual([rel, 1]);
      expect([rel, /\[\[|\]\]|\]\(/.test(d.visible)]).toEqual([rel, false]);
      expect([rel, html.includes('wiki-stale-cut">')]).toEqual([rel, true]);
      expect([rel, html.includes('<span class="wiki-stale-gap"> … </span>')]).toEqual([rel, true]);
    }
  });

  test("finding 2: a link cut where the right piece starts shows no `]]` and no date from inside it", () => {
    const { html } = only("plans/right-cut.md");
    const d = drawn(html);
    expect(d.dates).toEqual(["28.10"]);
    expect(d.visible).not.toContain("]]");
    expect(d.visible).toContain("03.07");
  });

  test("finding 3: a target ends at its first `)`, as the graph and the claim rule read it", () => {
    const d = drawn(only("plans/paren.md").html);
    expect(d.dates).toEqual(["2026-10-13"]);
    expect(d.self).toBe(1);
  });

  test("a link whose label holds a code span is still the link to this page", () => {
    const { html } = only("plans/code-label.md");
    const d = drawn(html);
    expect(d.self).toBe(2);
    expect(html).toContain('<span class="wiki-stale-self" data-stale-self>→ the <code class="wiki-stale-code">Foo</code> plan</span>');
    expect(d.dates).toEqual(["07.12"]);
    expect(d.visible).not.toContain("[[");
  });

  test("self is the graph's resolution from the linking page's folder; code, labels and dates as the claim rule reads them", async () => {
    // Imported here, so the end-to-end tests above also run on a tree without the module.
    const { passageSegments } = await import("./stale-passage.ts");
    const whole = (line: string, from = "plans/gen.md"): PassageSegment[] => passageSegments(line, { pieces: [[0, line.length]], head: false, tail: false }, from, HUB, index);
    const selfs = (line: string, from?: string) => whole(line, from).filter((g) => g.kind === "self").length;
    for (const t of ["[docs](https://example.com/foo)", "[docs](//example.com/foo.md)", "[x](../archive/foo.md)", "[x](foo.html)", "[[archive/foo]]", "[x](/plans/foo.md)", "[x](mailto:/../foo.md)", "![bilde](foo.md)", "`[[plans/foo]]`"]) {
      expect([t, selfs(t)]).toEqual([t, 0]);
    }
    for (const t of ["[y](foo.md)", "[y](./foo.md#part)", "[y](../plans/foo.md)", "[y](foo%2Emd)", "[[plans/foo]]", "[[plans/foo#del|y]]", "[[The Foo Page]]"]) {
      expect([t, selfs(t)]).toEqual([t, 1]);
    }
    // From another folder the same text is another page.
    expect(selfs("[y](foo.md)", "archive/bar.md")).toBe(0);
    expect(selfs("[y](../plans/foo.md)", "archive/bar.md")).toBe(1);
    // A bare title link shows the page's title; a code span is code with nothing marked in it.
    expect(whole("[[The Foo Page]] og `[[plans/foo]] 23.10` 24.10")).toEqual([
      { kind: "self", text: "The Foo Page" },
      { kind: "text", text: " og " },
      { kind: "code", text: "[[plans/foo]] 23.10" },
      { kind: "text", text: " " },
      { kind: "date", text: "24.10" },
    ]);
    // A markdown label's date is marked inside the link; a wikilink's and a target's are not.
    expect(whole("[sendt 07.12](foo.md) [[archive/foo|arkiv 03.07]] [x](2026-10-13.md)")).toEqual([
      { kind: "self", text: "sendt 07.12", parts: [{ kind: "text", text: "sendt " }, { kind: "date", text: "07.12" }] },
      { kind: "text", text: " " },
      { kind: "link", text: "arkiv 03.07" },
      { kind: "text", text: " " },
      { kind: "link", text: "x" },
    ]);
  });

  test("parity over generated passages: dates are the claim rule's, self marks the graph's, no raw link syntax", () => {
    const m = lines.get("plans/gen.md")!;
    const t = texts.get("plans/gen.md")!;
    // The lines, a blank between each: line L of the body is source line 5 + 2·i.
    expect(m.size).toBe(GENERATED.length);
    let twoPiece = 0;
    let cuts = 0;
    const gapShapes = new Set<string>();
    for (const [n, html] of m) {
      const line = GENERATED[(n - 5) / 2]!;
      const text = t.get(n)!;
      if (text.includes(" … ")) {
        twoPiece++;
        // Which link, if any, the middle gap cuts on each side.
        const [[, leftEnd], [rightStart]] = piecesOf(line, text) as [[number, number], [number, number]];
        for (const m of line.matchAll(GRAPH_LINKS)) {
          const kind = m[0].includes("[[") ? "wikilink" : "markdown";
          if (m.index! < leftEnd && leftEnd < m.index! + m[0].length) gapShapes.add(`left:${kind}`);
          if (m.index! < rightStart && rightStart < m.index! + m[0].length) gapShapes.add(`right:${kind}`);
        }
      }
      if (html.includes("wiki-stale-cut")) cuts++;
      const want = oracle(line, text, "plans/gen.md", index);
      const got = drawn(html);
      expect([n, got.dates]).toEqual([n, want.dates]);
      expect([n, got.self]).toEqual([n, want.self]);
      expect([n, /\[\[|\]\]|\]\(/.test(got.visible)]).toEqual([n, false]);
      // Each piece's plain head and tail (before its first and after its last
      // bracket or backtick) is drawn as it stands: the segments cut where the text does.
      // (A piece edge inside a link draws as a cut chip instead.)
      const cutAt = (i: number) => [...line.matchAll(GRAPH_LINKS)].some((m) => m.index! < i && i < m.index! + m[0].length);
      for (const [a, b] of piecesOf(line, text)) {
        const parts = line.slice(a, b).split(/[[\]()`]/);
        if (!cutAt(a)) expect([n, "head", got.visible.includes(parts[0]!)]).toEqual([n, "head", true]);
        if (!cutAt(b)) expect([n, "tail", got.visible.includes(parts.pop()!)]).toEqual([n, "tail", true]);
      }
    }
    // The sweep reaches the middle gap and cut links, not only one-piece windows.
    expect([twoPiece > 25, cuts > 10]).toEqual([true, true]);
    expect([...gapShapes].sort()).toEqual(["left:markdown", "left:wikilink", "right:markdown", "right:wikilink"]);
  });
});
