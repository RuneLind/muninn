import { describe, expect, test } from "bun:test";
import {
  crossWikiHref,
  linkCrossWikiPaths,
  normalizeSpelling,
  readSisters,
  resolveCrossWikiPath,
  resolveCrossWikiSpan,
  resolveTwins,
  rootTails,
  splitPathSpan,
  type CrossWikiTarget,
} from "./cross-wiki.ts";
import { renderWikiHtml } from "./render.ts";

/** A target over a fixed page list, keyed the way the index keys: lower case. */
function target(wiki: string, spellings: string[], pages: Record<string, string>): CrossWikiTarget {
  const byKey = new Map(Object.entries(pages).map(([rel, title]) => [rel.toLowerCase(), { relPath: rel, title }]));
  return { wiki, spellings, page: (rel) => byKey.get(rel.toLowerCase()) };
}

const fag = target("melosys", ["huginn-nav/wiki"], {
  "concepts/Årsavregning.md": "Årsavregning",
  "concepts/SED A008.md": "SED A008",
  "concepts/CDM.md": "CDM",
});
const kode = target("melosys-kode-wiki", ["melosys-kode-wiki"], { "concepts/arsavregning.md": "Årsavregning i koden" });
const targets = [fag, kode];

describe("rootTails", () => {
  test("takes as few trailing segments as tell the roots apart", () => {
    const tails = rootTails([
      { name: "melosys", root: "/Users/x/huginn/huginn-nav/wiki" },
      { name: "jarvis", root: "/Users/x/huginn/huginn-jarvis/data/wiki/" },
      { name: "mimir", root: "/Users/x/mimir" },
    ]);
    expect(tails.get("melosys")).toBe("huginn-nav/wiki");
    expect(tails.get("jarvis")).toBe("data/wiki");
    expect(tails.get("mimir")).toBe("mimir");
  });

  test("a lone wiki keeps its last segment", () => {
    expect(rootTails([{ name: "a", root: "/srv/wikis/melosys" }]).get("a")).toBe("melosys");
  });

  test("two entries on one root both keep the whole path", () => {
    const tails = rootTails([
      { name: "a", root: "/srv/w" },
      { name: "b", root: "/srv/w" },
    ]);
    expect(tails.get("a")).toBe("srv/w");
    expect(tails.get("b")).toBe("srv/w");
  });
});

describe("normalizeSpelling", () => {
  test("strips edge slashes, folds backslashes and doubled slashes, composes to NFC", () => {
    expect(normalizeSpelling("/huginn-nav//wiki/")).toBe("huginn-nav/wiki");
    expect(normalizeSpelling("a\\b")).toBe("a/b");
    expect(normalizeSpelling("Års")).toBe("Års");
  });
});

describe("splitPathSpan", () => {
  test("a bare page path", () => {
    expect(splitPathSpan(" huginn-nav/wiki/concepts/CDM.md ")).toEqual({ path: "huginn-nav/wiki/concepts/CDM.md" });
  });
  test("a § tail is the anchor", () => {
    expect(splitPathSpan("huginn-nav/wiki/concepts/CDM.md § A001 — Telework")).toEqual({
      path: "huginn-nav/wiki/concepts/CDM.md",
      anchor: "A001 — Telework",
    });
  });
  test("a line tail is dropped", () => {
    expect(splitPathSpan("huginn-nav/wiki/concepts/CDM.md:69")).toEqual({ path: "huginn-nav/wiki/concepts/CDM.md" });
    expect(splitPathSpan("a/b.mdx:12-14, 20")).toEqual({ path: "a/b.mdx" });
  });
  test("anything else is not a path span", () => {
    expect(splitPathSpan("huginn-nav/wiki/")).toBeNull();
    expect(splitPathSpan("huginn-nav/wiki/concepts/CDM.md (trygdeavgift)")).toBeNull();
    expect(splitPathSpan("File.kt:12")).toBeNull();
  });
});

describe("resolveCrossWikiPath", () => {
  test("the short spelling", () => {
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/CDM.md", targets)).toEqual({
      kind: "page",
      wiki: "melosys",
      page: { relPath: "concepts/CDM.md", title: "CDM" },
    });
  });

  test("an absolute and a home-relative prefix", () => {
    for (const prefix of ["/Users/rune/source/private/huginn/", "~/source/private/huginn/"]) {
      const hit = resolveCrossWikiPath(`${prefix}huginn-nav/wiki/concepts/CDM.md`, targets);
      expect(hit?.kind).toBe("page");
    }
  });

  test("a path with a space and Norwegian letters", () => {
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/SED A008.md", targets)?.kind).toBe("page");
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/Årsavregning.md", targets)?.kind).toBe("page");
  });

  test("an NFD path finds an NFC page, and an NFC path an NFD page", () => {
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/Årsavregning.md", targets)?.kind).toBe("page");
    const nfd = target("w", ["w"], { ["concepts/År.md"]: "År" });
    expect(resolveCrossWikiPath("w/concepts/År.md", [nfd])?.kind).toBe("page");
  });

  test("a spelling counts only at a segment boundary", () => {
    expect(resolveCrossWikiPath("xhuginn-nav/wiki/concepts/CDM.md", targets)).toBeNull();
    expect(resolveCrossWikiPath("docs/CDM.md", targets)).toBeNull();
  });

  test("no page there is dead, and names the wiki", () => {
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/Borte.md", targets)).toEqual({
      kind: "dead",
      wiki: "melosys",
      rel: "concepts/Borte.md",
    });
  });

  test("a path that climbs or is not a page is not read", () => {
    expect(resolveCrossWikiPath("huginn-nav/wiki/../secrets.md", targets)).toBeNull();
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/", targets)).toBeNull();
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/CDM.txt", targets)).toBeNull();
  });

  test("the longer spelling wins, and a later occurrence before an earlier one", () => {
    const short = target("short", ["wiki"], { "concepts/CDM.md": "wrong" });
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/CDM.md", [short, fag])).toMatchObject({ wiki: "melosys" });
    const nested = target("n", ["w"], { "a.md": "A", "w/a.md": "nested" });
    expect(resolveCrossWikiPath("w/w/a.md", [nested])).toMatchObject({ page: { relPath: "a.md" } });
  });

  test("with a page in a second candidate, that one is taken over a dead first", () => {
    const first = target("first", ["huginn-nav/wiki"], {});
    expect(resolveCrossWikiPath("huginn-nav/wiki/concepts/CDM.md", [first, fag])).toMatchObject({ kind: "page", wiki: "melosys" });
  });
});

describe("resolveCrossWikiSpan", () => {
  test("carries the § anchor onto a page hit only", () => {
    expect(resolveCrossWikiSpan("huginn-nav/wiki/concepts/CDM.md § A001", targets)).toMatchObject({ kind: "page", anchor: "A001" });
    expect(resolveCrossWikiSpan("huginn-nav/wiki/concepts/Borte.md § A001", targets)).toEqual({
      kind: "dead",
      wiki: "melosys",
      rel: "concepts/Borte.md",
    });
  });
});

describe("readSisters", () => {
  const page = (fm: string) => `---\ntitle: x\n${fm}\ntags: [a]\n---\n\nbody\n`;
  test("a scalar, quoted or bare", () => {
    expect(readSisters(page("sister: /a/huginn-nav/wiki/concepts/SED A008.md"))).toEqual(["/a/huginn-nav/wiki/concepts/SED A008.md"]);
    expect(readSisters(page('sister: "/a/b.md"'))).toEqual(["/a/b.md"]);
  });
  test("a block list", () => {
    expect(readSisters(page("sister:\n  - /a/one.md\n  - /a/two.md"))).toEqual(["/a/one.md", "/a/two.md"]);
  });
  test("an inline list", () => {
    expect(readSisters(page('sister: [/a/one.md, "/a/two.md"]'))).toEqual(["/a/one.md", "/a/two.md"]);
  });
  test("none, and no frontmatter", () => {
    expect(readSisters(page("series: x"))).toEqual([]);
    expect(readSisters("sister: /a/b.md\n")).toEqual([]);
  });
  test("a block list ends at the next key", () => {
    expect(readSisters(page("sister:\n  - /a/one.md\nseries: s\n  - /a/not.md"))).toEqual(["/a/one.md"]);
  });
  // Fix round 1, finding 3: YAML shapes the hand parser dropped or misread.
  test("a block list at zero indent", () => {
    expect(readSisters(page("sister:\n- /a/x/wiki/p.md\n- /a/x/wiki/q.md"))).toEqual(["/a/x/wiki/p.md", "/a/x/wiki/q.md"]);
  });
  test("a CRLF file with an indented block list", () => {
    expect(readSisters("---\r\ntitle: x\r\nsister:\r\n  - /a/x/wiki/p.md\r\n  - /a/x/wiki/q.md\r\n---\r\n\r\nbody\r\n")).toEqual(["/a/x/wiki/p.md", "/a/x/wiki/q.md"]);
  });
  test("a trailing comment after a scalar and after an inline list", () => {
    expect(readSisters(page("sister: /a/x/wiki/p.md # twin"))).toEqual(["/a/x/wiki/p.md"]);
    expect(readSisters(page("sister: [/a/x/wiki/p.md] # c"))).toEqual(["/a/x/wiki/p.md"]);
  });
  test("a comment line inside a block list does not end it", () => {
    expect(readSisters(page("sister:\n  # first\n  - /a/one.md\n  # second\n  - /a/two.md"))).toEqual(["/a/one.md", "/a/two.md"]);
  });
  test("a flow list over several lines", () => {
    expect(readSisters(page("sister: [\n    /a/one.md,\n    \"/a/two.md\"\n  ]"))).toEqual(["/a/one.md", "/a/two.md"]);
  });
  test("quoted values keep a # and spaces; a value that is not a string is ignored", () => {
    expect(readSisters(page(`sister: "/a/x/wiki/C# notes.md"`))).toEqual(["/a/x/wiki/C# notes.md"]);
    expect(readSisters(page(`sister:\n  - '/a/x/wiki/SED A008.md'\n  - 42\n  - {a: b}`))).toEqual(["/a/x/wiki/SED A008.md"]);
  });
  test("frontmatter YAML cannot parse elsewhere: the sister entry is read alone", () => {
    expect(readSisters(page("broken: [unclosed\nsister:\n- /a/one.md"))).toEqual(["/a/one.md"]);
  });
});

describe("resolveTwins", () => {
  test("each page once, in the order written, with its reader URL", () => {
    const md = `---\nsister:\n  - /x/huginn-nav/wiki/concepts/CDM.md\n  - /x/huginn-nav/wiki/concepts/Borte.md\n  - /x/huginn-nav/wiki/concepts/CDM.md\n  - /x/huginn-nav/wiki/concepts/SED A008.md\n---\n`;
    expect(resolveTwins(md, targets)).toEqual([
      { wiki: "melosys", relPath: "concepts/CDM.md", title: "CDM", href: "/wiki?wiki=melosys&relPath=concepts%2FCDM.md" },
      { wiki: "melosys", relPath: "concepts/SED A008.md", title: "SED A008", href: "/wiki?wiki=melosys&relPath=concepts%2FSED%20A008.md" },
    ]);
  });
});

describe("crossWikiHref", () => {
  test("encodes the wiki, the path and the anchor", () => {
    expect(crossWikiHref("a b", "concepts/Å&b.md", "A001 — x")).toBe(
      "/wiki?wiki=a%20b&relPath=concepts%2F%C3%85%26b.md#A001%20%E2%80%94%20x",
    );
  });
});

describe("linkCrossWikiPaths in the reader's render", () => {
  const render = (md: string, t: readonly CrossWikiTarget[] = targets) => renderWikiHtml(md, () => undefined, { crossWiki: t });
  const LINK = '<a class="wiki-xlink" href="/wiki?wiki=melosys&amp;relPath=concepts%2FCDM.md" data-xwiki="melosys" title="melosys · CDM">';

  test("a path span becomes a link around the code", () => {
    expect(render("Se `huginn-nav/wiki/concepts/CDM.md` for reglene.")).toContain(`${LINK}<code>huginn-nav/wiki/concepts/CDM.md</code></a>`);
  });

  test("a § tail rides the fragment", () => {
    expect(render("`huginn-nav/wiki/concepts/CDM.md § A001`")).toContain('relPath=concepts%2FCDM.md#A001"');
  });

  test("a line tail keeps its line-ref chip inside the link", () => {
    const html = render("`huginn-nav/wiki/concepts/CDM.md:69`");
    expect(html).toContain(`${LINK}<code class="code-ref code-ref-long">huginn-nav/wiki/concepts/CDM.md:69</code></a>`);
  });

  test("a dead path, a directory and a plain file name stay code", () => {
    const html = render("`huginn-nav/wiki/concepts/Borte.md` `huginn-nav/wiki/` `README.md`");
    expect(html).not.toContain("wiki-xlink");
  });

  test("a path in a fence stays as written", () => {
    const html = render("```\nhuginn-nav/wiki/concepts/CDM.md\n```\n\n```yaml\nsister: `huginn-nav/wiki/concepts/CDM.md`\n```");
    expect(html).not.toContain("wiki-xlink");
  });

  test("the author's own link around a span wins", () => {
    const html = render("[`huginn-nav/wiki/concepts/CDM.md`](https://example.com/x)");
    expect(html).not.toContain("wiki-xlink");
    expect(html).toContain("https://example.com/x");
  });

  test("a span in a table cell and in a list item links", () => {
    const html = render("| a |\n|---|\n| `huginn-nav/wiki/concepts/CDM.md` |\n\n- `huginn-nav/wiki/concepts/SED A008.md`");
    expect(html.match(/class="wiki-xlink"/g)?.length).toBe(2);
    expect(html).toContain("relPath=concepts%2FSED%20A008.md");
  });

  test("a title is escaped into the attribute", () => {
    const odd = target("w", ["w"], { "a.md": 'A "quoted" <b>' });
    expect(render("`w/a.md`", [odd])).toContain('title="w · A &quot;quoted&quot; &lt;b&gt;"');
  });

  test("a path with a character the renderer escapes still resolves", () => {
    const amp = target("w", ["w"], { "concepts/A&B.md": "A og B" });
    expect(render("`w/concepts/A&B.md`", [amp])).toContain('relPath=concepts%2FA%26B.md" data-xwiki="w" title="w · A og B"><code>w/concepts/A&amp;B.md</code></a>');
  });

  test("with no targets the render is the same as without the option", () => {
    const md = "Se `huginn-nav/wiki/concepts/CDM.md` og `File.kt:12`.";
    expect(render(md, [])).toBe(renderWikiHtml(md, () => undefined));
    expect(linkCrossWikiPaths("<code>huginn-nav/wiki/concepts/CDM.md</code>", [])).toBe("<code>huginn-nav/wiki/concepts/CDM.md</code>");
  });
});
