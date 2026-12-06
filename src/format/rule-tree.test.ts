import { describe, expect, test } from "bun:test";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { visibleText } from "./report-top.ts";
import { RULE_TREE_CASE_ID_RE, readRuleTree, ruleTreeNodes, type RuleNode } from "./rule-tree.ts";

/** Read the first `<RuleTree>` in `md`, the way the lint reads it. */
function read(md: string, boardIds?: ReadonlySet<string>) {
  const [block] = componentBlocks(parseBlocks(md), "RuleTree");
  if (!block) throw new Error("no RuleTree block");
  return readRuleTree(block.children, block.attrs, { text: visibleText, ...(boardIds ? { boardIds } : {}) });
}

const tree = (outcomes: string, body: string, title = "Can the book be renewed?") =>
  `<RuleTree title="${title}" outcomes="${outcomes}">\n\n${body}\n\n</RuleTree>\n`;

const leaves = (nodes: readonly RuleNode[]) => ruleTreeNodes(nodes).filter((n) => n.leaf);

describe("readRuleTree — the tree", () => {
  test("reads edge labels, leaves, outcomes, tones and cases", () => {
    const r = read(
      tree(
        "Renew=good;Return=muted;Ask staff=warn",
        [
          "- Is the book reserved by someone else?",
          "  - *Yes:* → Return (D2) — LIB-101, LIB-102",
          "  - _No_ Has it been renewed three times?",
          "    - *Yes:* → Ask staff — LIB-103",
          "    - *No:* → Renew — LIB-104",
        ].join("\n"),
      ),
    );
    expect(r.findings).toEqual([]);
    expect(r.nodes).toHaveLength(1);
    const [root] = r.nodes;
    expect(root?.lead).toBeNull();
    expect(root?.leaf).toBeNull();
    const ls = leaves(r.nodes);
    expect(ls.map((n) => n.lead?.label)).toEqual(["Yes", "Yes", "No"]);
    expect(ls.map((n) => n.leaf?.outcome)).toEqual(["Return", "Ask staff", "Renew"]);
    expect(ls.map((n) => n.leaf?.tone)).toEqual(["muted", "warn", "good"]);
    expect(ls.map((n) => n.leaf?.cases)).toEqual([["LIB-101", "LIB-102"], ["LIB-103"], ["LIB-104"]]);
    // The decision ref stays in the leaf text before the dash.
    expect(ls[0]?.leaf?.caseSplit?.body).toBe(" → Return (D2)");
    expect(r.cases).toEqual(["LIB-101", "LIB-102", "LIB-103", "LIB-104"]);
    const inner = root?.under[0];
    expect(inner?.kind === "list" && inner.nodes[1]?.lead?.label).toBe("No");
  });
});

// The rule, enumerated: leaves A and B share LIB-1, each three levels deep
// (grandparent, parent, leaf), every node carrying an edge label. A year sits in
// up to two places on each path; the title may hold one too. The oracle below
// states the rule on its own: a leaf names the years of the deepest edge label on
// its path that names any, and two leaves sharing a case warn unless both name
// years and none of A's is one of B's.
describe("a case on two leaves, every year placement", () => {
  const PLACES = ["leafEdge", "leafProse", "parentEdge", "parentProse", "gpEdge", "gpProse"] as const;
  type Place = (typeof PLACES)[number];
  type Spec = Partial<Record<Place, string>>;
  const YEARS = ["2024", "2025"];

  const specs: Spec[] = [{}];
  for (const p of PLACES) for (const y of YEARS) specs.push({ [p]: y });
  for (let i = 0; i < PLACES.length; i++) {
    for (let j = i + 1; j < PLACES.length; j++) {
      for (const y of YEARS) for (const z of YEARS) specs.push({ [PLACES[i] as Place]: y, [PLACES[j] as Place]: z });
    }
  }

  const edge = (name: string, y: string | undefined) => `*${name}${y ? ` ${y}` : ""}:*`;
  const gp = (s: Spec, name: string) => `- ${edge(name, s.gpEdge)} Is it a loan${s.gpProse ? ` since ${s.gpProse}` : ""}?`;
  const parent = (s: Spec, name: string) => `  - ${edge(name, s.parentEdge)} Is it reserved${s.parentProse ? ` since ${s.parentProse}` : ""}?`;
  const leaf = (s: Spec, name: string, outcome: string) =>
    `    - ${edge(name, s.leafEdge)} → ${outcome}${s.leafProse ? ` (rule since ${s.leafProse})` : ""} — LIB-1`;

  type Topology = "apart" | "shared grandparent" | "shared parent";
  const same = (a: Spec, b: Spec, ps: readonly Place[]) => ps.every((p) => a[p] === b[p]);
  function build(t: Topology, a: Spec, b: Spec): string[] | null {
    if (t === "apart") return [gp(a, "GA"), parent(a, "PA"), leaf(a, "LA", "Renew"), gp(b, "GB"), parent(b, "PB"), leaf(b, "LB", "Return")];
    if (!same(a, b, ["gpEdge", "gpProse"])) return null;
    if (t === "shared grandparent") return [gp(a, "G"), parent(a, "PA"), leaf(a, "LA", "Renew"), parent(b, "PB"), leaf(b, "LB", "Return")];
    if (!same(a, b, ["parentEdge", "parentProse"])) return null;
    return [gp(a, "G"), parent(a, "P"), leaf(a, "LA", "Renew"), leaf(b, "LB", "Return")];
  }

  // The oracle: THE RULE in a few lines, sharing nothing with the reader.
  const named = (s: Spec) => s.leafEdge ?? s.parentEdge ?? s.gpEdge;
  const oracleWarns = (a: Spec, b: Spec) => {
    const ya = named(a);
    const yb = named(b);
    return !(ya && yb && ya !== yb);
  };

  const caseFindingsOf = (r: ReturnType<typeof read>) => r.findings.filter((f) => f.message.startsWith("case "));
  // 73 specs a leaf; two titles. Apart: 2·73². Shared: only pairs that agree on the shared nodes.
  const TABLE_SIZE: Record<Topology, number> = { apart: 10658, "shared grandparent": 2834, "shared parent": 610 };

  const describeSpec = (s: Spec) => PLACES.filter((p) => s[p]).map((p) => `${p}=${s[p]}`).join("+") || "none";

  test.each(["apart", "shared grandparent", "shared parent"] as Topology[])("%s", (t) => {
    const wrong: string[] = [];
    let n = 0;
    for (const title of ["Can the book be renewed?", "Renewals in 2024"]) {
      for (const a of specs) {
        for (const b of specs) {
          const lines = build(t, a, b);
          if (!lines) continue;
          n++;
          const got = caseFindingsOf(read(tree("Renew=good;Return=muted", lines.join("\n"), title))).length > 0;
          const want = oracleWarns(a, b);
          if (got !== want) wrong.push(`A ${describeSpec(a)} | B ${describeSpec(b)} | title ${title.includes("2024") ? "2024" : "none"}: want ${want ? "warn" : "none"}`);
        }
      }
    }
    expect({ wrong: wrong.slice(0, 40), wrongCount: wrong.length }).toEqual({ wrong: [], wrongCount: 0 });
    expect(n).toBe(TABLE_SIZE[t]);
  });
});
