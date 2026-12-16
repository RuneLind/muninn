import { describe, expect, test } from "bun:test";
import { DIAGRAM_CHROME_CLASSES, diagramLabelSizes, diagramNodeIds, diagramViewHtml, humanizeId, readDiagram, type DiagramTextSection } from "./diagram-block.ts";
import { DIAGRAM_ID_MARK, type DiagramSvgResult, type PageFiles } from "./query-block.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { PEEK_DIAGRAM_CHROME } from "../dashboard/views/components/wiki-ref-links.ts";
import { diagramEdgeDimmed } from "../dashboard/views/components/wiki-visuals.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";

const M = DIAGRAM_ID_MARK;

/** A synthetic lifecycle: the main lane out of col order, a side lane, a transition. */
const LIFECYCLE = {
  meta: {
    title: "Order",
    views: [
      { id: "rail", label: "Rail", focus: ["new", "paid", "sent"], note: "The happy path." },
      { id: "x", label: "Cancel", focus: ["cancelled"] },
    ],
  },
  lanes: [
    { id: "side", label: "Side" },
    { id: "main", label: "Main" },
  ],
  states: [
    { id: "sent", label: "Sent", lane: "main", col: 3 },
    { id: "new", label: "New", lane: "main", col: 1 },
    { id: "cancelled", label: "Cancelled", lane: "side", col: 2 },
    { id: "paid", label: "Paid", sublabel: "card", lane: "main", col: 2 },
  ],
  transitions: [{ from: "new", to: "cancelled", label: "abort" }],
};

const svgOf = (svg: string): DiagramSvgResult => ({ svg, unknownElements: [], unknownAttrs: [], unknownClasses: [] });
const PICTURE = `<svg viewBox="0 0 1 1"><defs><marker id="${M}arrowhead"/></defs><g id="${M}new" data-node-id="new"/><path marker-end="url(#${M}arrowhead)" data-edge-from="new" data-edge-to="paid"/></svg>`;

/** The narrowest the drawing renders, in CSS px: its `--dgm-floor`; a root
 *  without one (the shape before the floor) drew at its `width` and never
 *  narrower. */
function narrowest(open: string): number {
  const floor = /--dgm-floor:\s*(\d+)px/.exec(open)?.[1];
  return Number(floor ?? /\swidth="([\d.]+)"/.exec(open)?.[1] ?? 0);
}

/**
 * The text form is the drawing's accessible alternative and its no-picture
 * fallback, so it must be complete: over seeded synthetic archify files of all
 * three kinds (known and unknown types, legend overrides, nested and
 * overlapping boundaries and groups, wraps of unknown ids, nodes in no lane or
 * an unknown one), every node is listed exactly once, under its innermost
 * boundary or group, every edge exactly once, and no heading is a raw id.
 */
describe("readDiagram: the text form is complete", () => {
  const EDGE_HEADINGS = new Set(["Connections", "Steps", "Transitions", "Flows", "Views"]);
  const KNOWN_TYPES = ["frontend", "backend", "database", "cloud", "security", "messagebus", "external"];

  /** mulberry32: a small seeded PRNG, so a failure names its seed. */
  function rng(seed: number) {
    let a = seed >>> 0;
    const next = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (n: number) => Math.floor(next() * n);
    const pick = <T,>(xs: readonly T[]): T => xs[int(xs.length)]!;
    const subset = <T,>(xs: readonly T[]): T[] => xs.filter(() => next() < 0.4);
    return { next, int, pick, subset };
  }

  type Doc = Record<string, unknown>;
  interface Case { flavor: "architecture" | "workflow" | "lifecycle" | "dataflow"; doc: Doc; nodes: Doc[]; edges: Doc[]; rawIds: Set<string>; innermost: Map<Doc, string> }

  function makeCase(seed: number): Case {
    const r = rng(seed);
    const flavor = r.pick(["architecture", "workflow", "lifecycle", "dataflow"] as const);
    const n = 1 + r.int(9);
    const ids = Array.from({ length: n }, (_, i) => `n${i}`);
    const rawIds = new Set<string>();
    const nodes: Doc[] = ids.map((id, i) => {
      const node: Doc = { label: `Node ${i}` };
      if (r.next() < 0.9) node.id = id;
      if (r.next() < 0.3) node.sublabel = `sub ${i}`;
      if (r.next() < 0.8) node.col = r.int(4);
      return node;
    });
    const edges: Doc[] = Array.from({ length: r.int(8) }, (_, i) => ({ from: r.pick([...ids, "ghost"]), to: r.pick(ids), label: `e${i}` }));
    const innermost = new Map<Doc, string>();
    let doc: Doc;
    if (flavor === "architecture") {
      const types = [...KNOWN_TYPES, "job-runner", "data_lake", ""];
      for (const node of nodes) {
        const t = r.pick(types);
        if (t || r.next() < 0.5) node.type = t;
        if (t) rawIds.add(t);
      }
      const entries: Doc = {};
      if (r.next() < 0.3) entries.backend = { label: "Our services" };
      const bounds: Doc[] = Array.from({ length: r.int(4) }, (_, i) => {
        const wraps = r.subset([...ids, "ghost"]);
        const kind = r.pick(["region", "security-group"]);
        rawIds.add(kind);
        return { kind, label: r.next() < 0.8 ? `Zone ${i}` : "", wraps };
      });
      // A nested boundary: a strict subset of an earlier one.
      if (bounds.length && r.next() < 0.5) {
        const outer = (bounds[0]!.wraps as string[]).filter((x) => x !== "ghost");
        if (outer.length > 1) bounds.push({ kind: "security-group", label: `Inner`, wraps: outer.slice(0, outer.length - 1) });
      }
      for (const node of nodes) {
        const id = node.id as string | undefined;
        const inside = id ? bounds.filter((b) => (b.wraps as string[]).includes(id)) : [];
        if (inside.length === 0) continue;
        // Innermost: the fewest wraps, the first listed on a tie.
        const best = inside.reduce((a, b) => ((b.wraps as string[]).length < (a.wraps as string[]).length ? b : a));
        const kindName = best.kind === "region" ? "Region" : "Security group";
        innermost.set(node, (best.label as string) || kindName);
      }
      doc = { meta: { legend: { entries } }, components: nodes, boundaries: bounds, connections: edges };
    } else if (flavor === "dataflow") {
      // Stages with and without a label; a node in a stage, past the last one, or in none.
      const stages: Doc[] = Array.from({ length: 2 + r.int(3) }, (_, i) => (r.next() < 0.8 ? { label: `Stage label ${i}` } : {}));
      for (const node of nodes) {
        const stage = r.pick([...stages.keys(), stages.length + 1, -1, null]);
        if (stage !== null) node.stage = stage;
        if (r.next() < 0.8) node.row = r.int(4);
      }
      doc = { stages, nodes, flows: edges };
    } else {
      const laneIds = ["main", "side-lane", "ops_team"].slice(0, 1 + r.int(3));
      const lanes: Doc[] = laneIds.map((id) => (r.next() < 0.7 ? { id, label: `Lane ${id.toUpperCase()}` } : { id }));
      for (const id of laneIds) rawIds.add(id);
      for (const node of nodes) {
        const lane = r.pick([...laneIds, "stray-lane", ""]);
        if (lane) node.lane = lane;
        if (lane) rawIds.add(lane);
      }
      if (flavor === "workflow") {
        const groups: Doc[] = Array.from({ length: r.int(3) }, (_, i) => {
          const from = r.int(3);
          return { id: `g${i}`, label: `Group ${i}`, lane: r.pick(laneIds), fromCol: from, toCol: from + r.int(3) };
        });
        for (const node of nodes) {
          const inside = groups.filter((g) => g.lane === node.lane && typeof node.col === "number" && (g.fromCol as number) <= node.col && node.col <= (g.toCol as number));
          if (inside.length === 0) continue;
          const span = (g: Doc) => (g.toCol as number) - (g.fromCol as number);
          innermost.set(node, inside.reduce((a, b) => (span(b) < span(a) ? b : a)).label as string);
        }
        doc = { lanes, groups, nodes, edges };
      } else {
        doc = { lanes, states: nodes, transitions: edges };
      }
    }
    return { flavor, doc, nodes, edges, rawIds, innermost };
  }

  const nodeText = (node: Doc) => `${node.label}${node.sublabel ? ` — ${node.sublabel}` : ""}`;
  const edgeText = (e: Doc, nodes: Doc[]) => {
    const name = (id: unknown) => (nodes.find((x) => x.id === id)?.label as string | undefined) ?? (id as string);
    return `${name(e.from)} → ${name(e.to)} (${e.label})`;
  };
  const SEEDS = Array.from({ length: 400 }, (_, i) => i + 1);

  test("every node is listed exactly once, and only nodes are listed outside the edge sections", () => {
    for (const seed of SEEDS) {
      const c = makeCase(seed);
      const sections: DiagramTextSection[] = readDiagram(c.flavor, JSON.stringify(c.doc))!.sections;
      const lines = sections.filter((s) => !EDGE_HEADINGS.has(s.heading)).flatMap((s) => s.lines);
      const hits = (node: Doc) => lines.filter((l) => l === nodeText(node) || l.startsWith(`${nodeText(node)} (`)).length;
      expect({ seed, counts: c.nodes.map(hits), lines: lines.length }).toEqual({ seed, counts: c.nodes.map(() => 1), lines: c.nodes.length });
    }
  });

  test("every edge is listed exactly once", () => {
    for (const seed of SEEDS) {
      const c = makeCase(seed);
      const sections = readDiagram(c.flavor, JSON.stringify(c.doc))!.sections;
      const edgeLines = sections.filter((s) => EDGE_HEADINGS.has(s.heading) && s.heading !== "Views").flatMap((s) => s.lines);
      expect({ seed, lines: edgeLines.toSorted() }).toEqual({ seed, lines: c.edges.map((e) => edgeText(e, c.nodes)).toSorted() });
    }
  });

  test("a node inside a boundary or group is listed under its innermost one", () => {
    for (const seed of SEEDS) {
      const c = makeCase(seed);
      const sections = readDiagram(c.flavor, JSON.stringify(c.doc))!.sections;
      for (const node of c.nodes) {
        const section = sections.find((s) => s.lines.some((l) => l === nodeText(node) || l.startsWith(`${nodeText(node)} (`)));
        const last = section?.heading.split(" › ").at(-1)?.replace(/^Inside /, "");
        expect({ seed, node: node.label, last }).toEqual({ seed, node: node.label, last: c.innermost.get(node) ?? last });
        if (!c.innermost.has(node)) expect({ seed, nested: section?.heading.includes(" › ") || section?.heading.startsWith("Inside ") }).toEqual({ seed, nested: false });
      }
    }
  });

  test("no heading, or part of one, is a raw archify id", () => {
    for (const seed of SEEDS) {
      const c = makeCase(seed);
      const parts = readDiagram(c.flavor, JSON.stringify(c.doc))!.sections.flatMap((s) => s.heading.replace(/^Inside /, "").split(" › "));
      for (const part of parts) {
        expect({ seed, part, raw: c.rawIds.has(part) || part === "" }).toEqual({ seed, part, raw: false });
      }
    }
  });
});

describe("readDiagram: a dataflow", () => {
  const FLOW = {
    meta: { title: "Pipeline", views: [{ id: "in", label: "In", focus: ["src", "load"], note: "Where it starts." }] },
    stages: [{ label: "Ingest" }, { label: "" }, { label: "Serve" }],
    nodes: [
      { id: "load", type: "backend", label: "Loader", stage: 0, row: 2 },
      { id: "src", type: "external", label: "Source", sublabel: "S3", stage: 0, row: 0 },
      { id: "mid", type: "backend", label: "Mid (x)", stage: 1, row: 0 },
      { id: "api", type: "frontend", label: "API", stage: 2, row: 0 },
      { id: "lost", type: "backend", label: "Lost", row: 0 },
    ],
    flows: [
      { from: "src", to: "load", label: "raw" },
      { from: "load", to: "mid", label: "rows", classification: "PII" },
      { from: "mid", to: "api", label: "agg" },
    ],
  };

  test("nodes by stage label in row order, an unlabelled stage numbered, a stageless node last; flows carry their classification", () => {
    expect(readDiagram("dataflow", JSON.stringify(FLOW))!.sections).toEqual([
      { heading: "Ingest", lines: ["Source — S3", "Loader"] },
      { heading: "Stage 2", lines: ["Mid (x)"] },
      { heading: "Serve", lines: ["API"] },
      { heading: "Other", lines: ["Lost"] },
      { heading: "Flows", lines: ["Source → Loader (raw)", "Loader → Mid (x) (rows, PII)", "Mid (x) → API (agg)"] },
      { heading: "Views", lines: ["In: Where it starts."] },
    ]);
  });

  test("a node's yOffset counts toward where it is drawn in its stage, as archify places it (row step 114 px)", () => {
    const shifted = { stages: [{ label: "In" }], nodes: [
      { id: "x", label: "X", stage: 0, row: 0, yOffset: 200 },
      { id: "y", label: "Y", stage: 0, row: 1 },
      { id: "z", label: "Z", stage: 0, row: 1, yOffset: -100 },
    ] };
    // archify draws X at 328, Y at 242, Z at 142: top to bottom Z, Y, X.
    expect(readDiagram("dataflow", JSON.stringify(shifted))!.sections[0]).toEqual({ heading: "In", lines: ["Z", "Y", "X"] });
    // Either side of one step: archify draws Q at 242, P at 128 + 113 = 241, R at 128 + 115 = 243.
    const close = { stages: [{ label: "In" }], nodes: [
      { id: "r", label: "R", stage: 0, row: 0, yOffset: 115 },
      { id: "q", label: "Q", stage: 0, row: 1 },
      { id: "p", label: "P", stage: 0, row: 0, yOffset: 113 },
    ] };
    expect(readDiagram("dataflow", JSON.stringify(close))!.sections[0]!.lines).toEqual(["P", "Q", "R"]);
  });

  test("its node ids are its nodes", () => {
    expect([...diagramNodeIds("dataflow", JSON.stringify(FLOW))!].sort()).toEqual(["api", "load", "lost", "mid", "src"]);
  });
});

describe("readDiagram: a sequence", () => {
  const SEQ = {
    meta: { title: "Call", views: [{ id: "v", label: "Validate", focus: ["ui", "api"] }] },
    participants: [
      { id: "ui", type: "frontend", label: "Browser", sublabel: "user" },
      { id: "api", type: "backend", label: "API" },
      { id: "db", type: "database", label: "DB" },
    ],
    segments: [
      { from: 150, to: 250, label: "Validate" },
      { from: 300, to: 400, label: "Store" },
      { from: 300, to: 500, label: "Overlap" },
    ],
    messages: [
      { from: "api", to: "db", y: 320, label: "insert", note: "one transaction" },
      { from: "ui", to: "api", y: 170, label: "POST" },
      { from: "api", to: "ui", y: 200, label: "400", variant: "dashed" },
      { from: "db", to: "api", y: 450, label: "ok" },
      { from: "api", to: "ui", y: 600, label: "200" },
      { from: "api", to: "ghost", y: 170, label: "log" },
    ],
  };

  test("participants in file order, then messages top to bottom under the segments that hold each", () => {
    expect(readDiagram("sequence", JSON.stringify(SEQ))!.sections).toEqual([
      { heading: "Participants", lines: ["Browser — user", "API", "DB"] },
      { heading: "Validate", lines: ["Browser → API (POST)", "API → ghost (log)", "API → Browser (400)"] },
      { heading: "Overlap › Store", lines: ["API → DB (insert) — one transaction"] },
      { heading: "Overlap", lines: ["DB → API (ok)"] },
      { heading: "Messages", lines: ["API → Browser (200)"] },
    ]);
  });

  test("a message between two runs of one segment starts a new section, and no segment means one Messages section", () => {
    const split = { ...SEQ, segments: [{ from: 100, to: 300, label: "A" }], messages: [
      { from: "ui", to: "api", y: 170, label: "one" },
      { from: "ui", to: "api", y: 400, label: "out" },
      { from: "ui", to: "api", y: 200, label: "two" },
    ] };
    expect(readDiagram("sequence", JSON.stringify(split))!.sections.map((s) => [s.heading, s.lines.length])).toEqual([
      ["Participants", 3], ["A", 2], ["Messages", 1],
    ]);
    const none = { ...SEQ, segments: undefined };
    expect(readDiagram("sequence", JSON.stringify(none))!.sections.map((s) => s.heading)).toEqual(["Participants", "Messages"]);
  });

  test("every message is listed exactly once over seeded files, in y order", () => {
    for (let seed = 1; seed <= 200; seed++) {
      let a = seed;
      const next = () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648);
      const ids = ["p0", "p1", "p2"];
      const segments = Array.from({ length: Math.floor(next() * 4) }, (_, i) => {
        const from = 150 + Math.floor(next() * 400);
        return { from, to: from + Math.floor(next() * 200), label: `S${i}` };
      });
      const messages = Array.from({ length: 1 + Math.floor(next() * 12) }, (_, i) => ({
        from: ids[Math.floor(next() * 3)]!, to: ids[Math.floor(next() * 3)]!, y: 160 + Math.floor(next() * 600), label: `m${i}`,
      }));
      const doc = { participants: ids.map((id) => ({ id, label: id.toUpperCase() })), segments, messages };
      const lines = readDiagram("sequence", JSON.stringify(doc))!.sections.filter((s) => s.heading !== "Participants").flatMap((s) => s.lines);
      const want = messages
        .map((m, i) => ({ m, i }))
        .sort((x, y) => x.m.y - y.m.y || x.i - y.i)
        .map(({ m }) => `${m.from.toUpperCase()} → ${m.to.toUpperCase()} (${m.label})`);
      expect({ seed, lines }).toEqual({ seed, lines: want });
    }
  });

  test("a message inside nested segments goes under its innermost one, named with the segments around it", () => {
    const nested = { ...SEQ, segments: [
      { from: 170, to: 420, label: "Whole call" },
      { from: 230, to: 320, label: "Auth" },
    ], messages: [
      { from: "ui", to: "api", y: 200, label: "start" },
      { from: "api", to: "db", y: 270, label: "check" },
      { from: "api", to: "ui", y: 380, label: "done" },
    ] };
    expect(readDiagram("sequence", JSON.stringify(nested))!.sections.slice(1)).toEqual([
      { heading: "Whole call", lines: ["Browser → API (start)"] },
      { heading: "Whole call › Auth", lines: ["API → DB (check)"] },
      { heading: "Whole call", lines: ["API → Browser (done)"] },
    ]);
  });

  test("partly overlapping or equal segments are all named, joined with + since neither is drawn inside the other", () => {
    const at = (segments: object[]) =>
      readDiagram("sequence", JSON.stringify({ ...SEQ, segments, messages: [{ from: "ui", to: "api", y: 300, label: "m" }] }))!.sections[1]!.heading;
    expect(at([{ from: 160, to: 320, label: "Check" }, { from: 280, to: 440, label: "Tail" }])).toBe("Check + Tail");
    expect(at([{ from: 160, to: 440, label: "Outer" }, { from: 160, to: 440, label: "Twin" }])).toBe("Outer + Twin");
    expect(at([{ from: 100, to: 500, label: "All" }, { from: 160, to: 320, label: "Check" }, { from: 280, to: 440, label: "Tail" }])).toBe("All + Check + Tail");
    // A strict chain only: A holds B, but C runs past A's frame.
    expect(at([{ from: 100, to: 310, label: "A" }, { from: 150, to: 305, label: "B" }, { from: 250, to: 350, label: "C" }])).toBe("A + B + C");
    expect(at([{ from: 100, to: 500, label: "A" }, { from: 150, to: 400, label: "B" }, { from: 250, to: 350, label: "C" }])).toBe("A › B › C");
  });

  test("every segment that holds a message heads a section, over seeded files", () => {
    for (let seed = 1; seed <= 300; seed++) {
      let a = seed;
      const next = () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648);
      const segments = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, i) => {
        const from = 150 + Math.floor(next() * 4) * 50;
        return { from, to: from + 50 + Math.floor(next() * 4) * 50, label: `S${i}` };
      });
      const messages = Array.from({ length: 1 + Math.floor(next() * 10) }, (_, i) => ({ from: "ui", to: "api", y: 160 + Math.floor(next() * 400), label: `m${i}` }));
      const headings = readDiagram("sequence", JSON.stringify({ ...SEQ, segments, messages }))!.sections.map((x) => x.heading);
      const named = new Set(headings.flatMap((h) => h.split(/ › | \+ /)));
      const holding = segments.filter((g) => messages.some((m) => g.from <= m.y && m.y <= g.to)).map((g) => g.label);
      expect({ seed, missing: holding.filter((l) => !named.has(l)) }).toEqual({ seed, missing: [] });
      // › only when every segment in the heading strictly contains every later one.
      for (const h of headings.filter((x) => x.includes(" › "))) {
        expect({ seed, h, plus: h.includes(" + ") }).toEqual({ seed, h, plus: false });
        const chain = h.split(" › ").map((l) => segments.find((g) => g.label === l)!);
        chain.slice(1).forEach((inner, k) => chain.slice(0, k + 1).forEach((outer) => {
          const strict = outer.from <= inner.from && inner.to <= outer.to && (outer.from !== inner.from || outer.to !== inner.to);
          expect({ seed, h, outer: outer.label, inner: inner.label, strict }).toEqual({ seed, h, outer: outer.label, inner: inner.label, strict: true });
        }));
      }
    }
  });

  test("its node ids are its participants", () => {
    expect([...diagramNodeIds("sequence", JSON.stringify(SEQ))!].sort()).toEqual(["api", "db", "ui"]);
  });

  test("the reader draws it as figure.dgm-sequence with its views as buttons", () => {
    const f: PageFiles = new Map([["./c.sequence.json", { ok: true, text: JSON.stringify(SEQ), svg: svgOf(PICTURE) }]]);
    const html = renderWikiHtml('<Diagram src="./c.sequence.json" />\n', () => undefined, { files: f, views: true });
    expect(html).toContain('class="dgm dgm-sequence dgm-has-svg"');
    expect(html).toContain('data-dgm-view="v" data-dgm-focus="ui api"');
    expect(html).toContain('<p class="dgm-text-h">Participants</p>');
    expect(html).toContain("<svg");
  });
});

describe("<Diagram> through the reader render", () => {
  const files = (svg: string): PageFiles => ({
    get: (r) => (r === "./a.lifecycle.json" || r === "./b.lifecycle.json" ? { ok: true, text: JSON.stringify(LIFECYCLE), svg: svgOf(svg) } : undefined),
  });
  const page = '<Diagram src="./a.lifecycle.json" />\n\n<Diagram src="./b.lifecycle.json" />\n';

  test("two diagrams on one page get distinct id prefixes", () => {
    const html = renderWikiHtml(page, () => undefined, { files: files(PICTURE), views: true });
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toContain("dgm1-arrowhead");
    expect(ids).toContain("dgm2-arrowhead");
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of html.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(m[1]);
  });

  test("a picture with blank lines between its tags gets no <br> inside the svg", () => {
    // archify writes indented, blank-line-separated markup; the web formatter turns
    // blank lines into <br>, which the HTML parser reads as leaving the <svg>.
    const spaced = PICTURE.replace("</defs>", "</defs>\n\n        \n").replace("<path", "\n  <path");
    const html = renderWikiHtml('<Diagram src="./a.lifecycle.json" />\n', () => undefined, { files: files(spaced), views: true });
    const svg = /<svg[\s\S]*?<\/svg>/.exec(html)![0];
    expect(svg).not.toContain("<br");
    expect(svg).toContain('marker-end="url(#dgm1-arrowhead)"');
  });
});

describe("<Diagram> and the glossary pass", () => {
  // Every text the block writes holds «Hold»: the file name, the title, the
  // labels, a view's label and note.
  const HELD = {
    meta: { title: "Hold board", views: [{ id: "h", label: "Hold view", focus: ["a"], note: "Hold the line." }] },
    lanes: [{ id: "main", label: "Hold lane" }],
    states: [
      { id: "a", label: "Hold", lane: "main", col: 1 },
      { id: "b", label: "Hold again", lane: "main", col: 2 },
    ],
    transitions: [{ from: "a", to: "b", label: "Hold on" }],
  };
  const glossary = "\n\n<Glossary>\n\n- **Hold:** a book kept back for one reader\n\n</Glossary>\n";
  const drawn = svgOf(`<svg viewBox="0 0 10 10"><g data-node-id="a"><text font-size="12">Hold</text></g></svg>`);
  const missing: DiagramSvgResult = { ...svgOf(""), svg: null, problem: "missing" };
  const filesOf = (r: PageFiles extends { get: (k: string) => infer R } ? R : never): PageFiles => ({ get: () => r });
  const STATES: [string, string, PageFiles | undefined][] = [
    ["drawn, with views", '<Diagram src="./Hold.lifecycle.json" />', filesOf({ ok: true, text: JSON.stringify(HELD), svg: drawn })],
    ["no picture", '<Diagram src="./Hold.lifecycle.json" />', filesOf({ ok: true, text: JSON.stringify(HELD), svg: missing })],
    ["not a JSON object", '<Diagram src="./Hold.lifecycle.json" />', filesOf({ ok: true, text: "[]", svg: missing })],
    ["file not available", '<Diagram src="./Hold.lifecycle.json" />', filesOf({ ok: false, reason: "unavailable" })],
    ["not loaded", '<Diagram src="./Hold.lifecycle.json" />', undefined],
  ];
  const render = (md: string, files: PageFiles | undefined) => renderWikiHtml(md + glossary, () => undefined, { files, views: true });
  const before = (html: string) => html.slice(0, html.indexOf('class="glossary'));

  test.each(STATES)("%s: nothing in the block is marked", (_name, md, files) => {
    const html = render(md, files);
    expect(before(html)).toContain("Hold");
    expect(before(html)).not.toContain("gl-mark");
  });

  test("the classes the block writes are the ones the glossary pass was decided for", () => {
    // A new class here is a new piece of block text: decide whether the
    // glossary pass may mark it (SKIP_CLASSES in glossary-view.ts), then add it.
    const seen = new Set<string>();
    for (const [, md, files] of STATES) {
      const block = before(render(md, files)).replace(/<svg[\s\S]*?<\/svg>/g, "");
      for (const m of block.matchAll(/\sclass="([^"]*)"/g)) for (const c of m[1]!.split(/\s+/)) seen.add(c);
    }
    expect([...seen].sort()).toEqual(
      [
        "dgm", "dgm-fallback", "dgm-foot", "dgm-has-svg", "dgm-lifecycle", "dgm-missing", "dgm-note", "dgm-open",
        "dgm-svg", "dgm-text", "dgm-text-h", "dgm-unavailable", "dgm-view", "dgm-views",
      ].sort(),
    );
  });
});

test("the peek strips exactly the diagram chrome", () => {
  expect([...PEEK_DIAGRAM_CHROME]).toEqual([...DIAGRAM_CHROME_CLASSES]);
});
