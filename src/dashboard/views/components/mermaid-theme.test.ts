import { describe, expect, test } from "bun:test";
import {
  FLIP_MAX_HEIGHT_PX,
  MERMAID_TEXT_MIN_PX,
  buildMermaidPalette,
  chooseLayout,
  dialogBox,
  dialogFit,
  dialogHostWidth,
  flipToTopDown,
  hostWidthFor,
  injectClassDefs,
  mix,
  needsFlipCandidate,
  parseCssColor,
  parseViewBox,
  renderedTextPx,
  pickDialogDrawing,
  rescopeSvgIds,
  toHex,
  widenedWidth,
} from "./mermaid-theme.ts";

const LIGHT_TOKENS = {
  panel: "rgb(255, 255, 255)",
  text: "rgb(20, 21, 26)",
  soft: "rgb(90, 94, 104)",
  accent: "rgb(99, 87, 240)",
  border: "rgb(226, 228, 234)",
  inset: "rgb(236, 238, 243)",
  good: "rgb(22, 163, 74)",
  warn: "rgb(217, 119, 6)",
  bad: "rgb(220, 38, 38)",
};

// ── Categorical colours for the non-flowchart diagrams ──────────────────
// Helpers kept here, not imported, so the assertions do not lean on the code
// under test.
const DARK_TOKENS = {
  panel: "rgb(18, 18, 26)", text: "rgb(255, 255, 255)", soft: "rgb(170, 170, 170)", accent: "rgb(108, 99, 255)",
  border: "rgb(30, 30, 46)", inset: "rgb(13, 13, 20)", good: "rgb(74, 222, 128)", warn: "rgb(251, 191, 36)", bad: "rgb(248, 113, 113)",
};
const READING_TOKENS = { ...DARK_TOKENS, panel: "#191513", inset: "#14100e", border: "#28201d", text: "#fdfcfb", soft: "#aca5a2", accent: "#c8875a" };
const PAPER_TOKENS = {
  ...LIGHT_TOKENS, panel: "#fcfaf6", inset: "#ebe6dc", border: "#e7dfd0", text: "#1a1814", soft: "#5f5a4e", accent: "#925427",
  good: "#149544", warn: "#c66d05", bad: "#c72222",
};
const SETS = [
  { name: "light", tokens: LIGHT_TOKENS, dark: false },
  { name: "paper-light", tokens: PAPER_TOKENS, dark: false },
  { name: "dark", tokens: DARK_TOKENS, dark: true },
  { name: "reading", tokens: READING_TOKENS, dark: true },
];

function rgbOf(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/.exec(hex);
  if (!m) throw new Error(`not #rrggbb: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as [number, number, number];
}
function lum(hex: string): number {
  const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = rgbOf(hex).map(lin) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
function lab(hex: string): [number, number, number] {
  const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = rgbOf(hex).map(lin) as [number, number, number];
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const X = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const Y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const Z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}
function deltaE(a: string, b: string): number {
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
/** Smallest ΔE76 between any two colours of the list. */
function minPairDeltaE(list: string[]): number {
  let min = Infinity;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) min = Math.min(min, deltaE(list[i]!, list[j]!));
  return min;
}

describe("injectClassDefs", () => {
  const defs = ["classDef good fill:#000", "classDef bad fill:#111"];
  test("right after a flowchart / graph header", () => {
    expect(injectClassDefs("flowchart LR\n  A --> B", defs)).toBe(
      "flowchart LR\n  classDef good fill:#000\n  classDef bad fill:#111\n  A --> B",
    );
    expect(injectClassDefs("graph TD;A-->B", defs).split("\n")[1]).toBe("  classDef good fill:#000");
  });
  test("skips leading %% comments / directives, blank lines and front matter", () => {
    const src = "%%{init: {}}%%\n%% note\n\ngraph TD\n  A --> B";
    expect(injectClassDefs(src, defs).split("\n").slice(3, 6)).toEqual(["graph TD", "  classDef good fill:#000", "  classDef bad fill:#111"]);
    const fm = "---\ntitle: x\n---\nflowchart TB\n  A";
    expect(injectClassDefs(fm, defs).split("\n")[4]).toBe("  classDef good fill:#000");
  });
  test("leaves any other diagram type alone", () => {
    for (const src of ["sequenceDiagram\n  A->>B: hi", "%% c\nstateDiagram-v2\n  [*] --> A", "pie\n  \"a\": 1", ""]) {
      expect(injectClassDefs(src, defs)).toBe(src);
    }
  });
  test("a class the page defines itself is not injected, so a partial page classDef is not merged with ours", () => {
    // mermaid merges two classDefs of one name property by property: a page's
    // `stroke` alone would keep our fill. The page's class must stand alone.
    const out = injectClassDefs("graph TD\n  classDef good stroke:#f00\n  A:::good", defs);
    expect(out).not.toContain("classDef good fill:#000");
    expect(out).toContain("classDef bad fill:#111");
    expect(out).toContain("classDef good stroke:#f00");
  });
  test("a comma list in the page's classDef counts for every name in it", () => {
    const out = injectClassDefs("flowchart LR\n  A --> B\n  classDef good,bad color:#fff", defs);
    expect(out).toBe("flowchart LR\n  A --> B\n  classDef good,bad color:#fff");
  });
  test("a page classDef after a `;` separator counts, on one line or after a newline", () => {
    // mermaid's flowchart grammar ends a statement at `;` as at a newline (a
    // classDef's own styles run to the line's end, so it comes last on it).
    const one = injectClassDefs("flowchart LR; A-->B; class A good; classDef good fill:#f00", defs);
    expect(one).not.toContain("classDef good fill:#000");
    expect(one).toContain("classDef bad fill:#111");
    expect(injectClassDefs("graph TD\n  A-->B ;classDef good,bad stroke:#f00", defs)).toBe("graph TD\n  A-->B ;classDef good,bad stroke:#f00");
    // A `>` inside a label (`<br>`) opens no asymmetric-node label.
    expect(injectClassDefs("flowchart LR; A[one<br>two] --> B; classDef good fill:#f00", defs)).not.toContain("classDef good fill:#000");
  });
  test("the text `classDef good` inside a label or an edge label is not a page classDef", () => {
    for (const src of [
      'flowchart LR\n  A["a ] b; classDef good now"] --> B',
      "flowchart LR\n  A[x; classDef good now] --> B",
      "flowchart LR\n  A(x; classDef good now) --> B",
      "flowchart LR\n  A>x; classDef good now] --> B",
      "flowchart LR\n  A -->|x; classDef good now| B",
      "flowchart LR\n  %% x; classDef good now\n  A --> B",
    ]) {
      expect(injectClassDefs(src, defs), src).toContain("classDef good fill:#000");
    }
  });
  // Each expected value below is mermaid 11.16's own reading, checked by
  // rendering the source in headless chromium (a page `classDef good
  // fill:#ff0000` either turns its node red or does not).
  const pageDefines = (src: string) => !injectClassDefs(src, defs).includes("classDef good fill:#000");
  test("a newline inside a quoted label starts no statement", () => {
    expect(pageDefines('flowchart LR\n  A["x\nclassDef good fill:#ff0000"] --> B\n  class A good')).toBe(false);
  });
  test("a newline ends an unclosed bracket or edge-label pipe count, and a comment", () => {
    // `<br>` in a pipe label raises the depth, so the second `|` cannot close it.
    expect(pageDefines("flowchart LR\n  A -->|a<br>b| B\n  B --> C; classDef good fill:#ff0000\n  class C good")).toBe(true);
    expect(pageDefines("flowchart LR\n  %% a note\n  A --> B; classDef good fill:#ff0000\n  class A good")).toBe(true);
  });
  test("`%%` inside a bracket label opens no comment", () => {
    expect(pageDefines("flowchart LR\n  A[50%% done] --> B; classDef good fill:#ff0000\n  class B good")).toBe(true);
  });
});

describe("the header search skips every block mermaid allows before the header", () => {
  const defs = ["classDef good fill:#000"];
  const multiInit = '%%{\n  init: {\n    "theme": "base"\n  }\n}%%\nflowchart LR\n  A --> B';
  const fmConfig = "---\nconfig:\n  theme: base\n  flowchart:\n    curve: basis\n---\nflowchart LR\n  A --> B";
  const blankThenFm = "\n\n---\ntitle: x\n---\ngraph RL\n  A --> B";
  test("a %%{ … }%% directive across several lines", () => {
    expect(flipToTopDown(multiInit)).toBe(multiInit.replace("flowchart LR", "flowchart TD"));
    expect(injectClassDefs(multiInit, defs).split("\n")[6]).toBe("  classDef good fill:#000");
  });
  test("a --- config front-matter block", () => {
    expect(flipToTopDown(fmConfig)).toBe(fmConfig.replace("flowchart LR", "flowchart TD"));
    expect(injectClassDefs(fmConfig, defs).split("\n")[7]).toBe("  classDef good fill:#000");
  });
  test("blank lines before the front matter", () => {
    expect(flipToTopDown(blankThenFm)).toBe(blankThenFm.replace("graph RL", "graph TD"));
    expect(injectClassDefs(blankThenFm, defs).split("\n")[6]).toBe("  classDef good fill:#000");
  });
  test("a directive and front matter together; an unclosed directive finds no header", () => {
    const both = "---\ntitle: t\n---\n%%{init:\n {}}%%\nflowchart LR\n  A";
    expect(flipToTopDown(both)).toBe(both.replace("flowchart LR", "flowchart TD"));
    expect(flipToTopDown("%%{init:\nflowchart LR\n  A")).toBeNull();
  });
});

/** A minimal element tree: tag, attributes in order, text, children. */
class FakeEl {
  attrs: { name: string; value: string }[];
  constructor(
    readonly tagName: string,
    attrs: Record<string, string> = {},
    public textContent: string | null = null,
    readonly children: FakeEl[] = [],
  ) {
    this.attrs = Object.entries(attrs).map(([name, value]) => ({ name, value }));
  }
  get attributes() {
    return this.attrs;
  }
  setAttribute(name: string, value: string): void {
    const a = this.attrs.find((x) => x.name === name);
    if (a) a.value = value;
    else this.attrs.push({ name, value });
  }
  attr(name: string): string | undefined {
    return this.attrs.find((x) => x.name === name)?.value;
  }
  querySelectorAll(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.querySelectorAll()]);
  }
}

describe("rescopeSvgIds", () => {
  const tree = () => {
    const style = new FakeEl("style", {}, "#wm-1 .node rect{fill:#fff} #wm-12 .x{} .dwm-1{}");
    const marker = new FakeEl("marker", { id: "wm-1_flowchart-v2-pointEnd" });
    const path = new FakeEl("path", { "marker-end": "url(#wm-1_flowchart-v2-pointEnd)", style: "fill:url('#wm-1-grad')" });
    const title = new FakeEl("title", { id: "chart-title-wm-1" });
    const use = new FakeEl("use", { "xlink:href": "#wm-1-sym", href: "https://example.com/wm-1" });
    const other = new FakeEl("g", { id: "wm-12" });
    const longer = new FakeEl("g", { id: "dwm-1", "aria-describedby": "dwm-1 wm-1" });
    const label = new FakeEl("span", { class: "nodeLabel", "data-note": "wm-1" }, "see wm-1 and wm-1x and dwm-1");
    const svg = new FakeEl("svg", { id: "wm-1", "aria-labelledby": "chart-title-wm-1 chart-desc-wm-1" }, null, [
      style, marker, path, title, use, other, longer, label,
    ]);
    return { svg, style, marker, path, title, use, other, longer, label };
  };

  test("renames ids and every id reference, bounded", () => {
    const t = tree();
    rescopeSvgIds(t.svg, "wm-1", "wm-dlg-0");
    expect(t.svg.attr("id")).toBe("wm-dlg-0");
    expect(t.svg.attr("aria-labelledby")).toBe("chart-title-wm-dlg-0 chart-desc-wm-dlg-0");
    expect(t.style.textContent).toBe("#wm-dlg-0 .node rect{fill:#fff} #wm-12 .x{} .dwm-1{}");
    expect(t.marker.attr("id")).toBe("wm-dlg-0_flowchart-v2-pointEnd");
    expect(t.path.attr("marker-end")).toBe("url(#wm-dlg-0_flowchart-v2-pointEnd)");
    expect(t.path.attr("style")).toBe("fill:url('#wm-dlg-0-grad')");
    expect(t.title.attr("id")).toBe("chart-title-wm-dlg-0");
    expect(t.use.attr("xlink:href")).toBe("#wm-dlg-0-sym");
    expect(t.other.attr("id"), "wm-12 is another id").toBe("wm-12");
    expect(t.longer.attr("id"), "dwm-1 is another id").toBe("dwm-1");
    expect(t.longer.attr("aria-describedby")).toBe("dwm-1 wm-dlg-0");
  });

  test("leaves text, a link off the page and plain attributes as written", () => {
    const t = tree();
    rescopeSvgIds(t.svg, "wm-1", "wm-dlg-0");
    expect(t.label.textContent).toBe("see wm-1 and wm-1x and dwm-1");
    expect(t.label.attr("data-note")).toBe("wm-1");
    expect(t.use.attr("href")).toBe("https://example.com/wm-1");
  });
});
