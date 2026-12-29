/** An answer with every box of `COMPONENT_NAMES`, made up, and a small mark in small text: in a table and a note. No spec of its own. */
const box = (name: string, inside: string, attrs = "") => `<${name}${attrs && ` ${attrs}`}>\n\n${inside}\n\n</${name}>`;
const fence = (code: string, lang = "ts") => `\`\`\`${lang}\n${code}\n\`\`\``;
const table = (...rows: string[]) => [rows[0]!, rows[0]!.replace(/[^|]+/g, " --- "), ...rows.slice(1)].map((r) => `|${r}|`).join("\n");
const cranes = table("Crane|Tons", "North|12", "South|9");
const small = `<Pill tone="warn">down</Pill>`;

export const ANSWER = [
  "# The harbour\n\nPlain words, `code` and a [link](https://example.org/tide).\n\n- one\n- two\n\n> Said by the ferry.",
  "### Three deep\n\n#### Four deep, `code`\n\n##### Five deep, `code`\n\n###### Six deep, `code`",
  box("Callout", "Two cranes are down.", 'tone="warn" title="Mind the tide"'),
  `<Verdict value="yes">it holds</Verdict>`, `<Verdict value="no" />`, `<Pill tone="rec">recommended</Pill>`, `<Pill>plain</Pill>`,
  box("Figure", `${cranes}\n\n${small}`, `caption="Low tide"`),
  `<FileRef path="src/harbour/tide.ts" />`,
  box("ComparisonTable", table("Option|State", `One|${small}`)),
  `<Meter value="3" max="5">Wind</Meter>`,
  box("Diff", fence("- const tide = 1;\n+ const tide = 2;", "diff")),
  box("FileTree", fence("quay/\n  crane.ts  # lifts", "")),
  box("Checklist", "- [x] Look at the tide\n- [ ] Lift"),
  box("AnnotatedCode", `${fence("const tide = 1; // (1)")}\n\n1. The first one.\n\n${small}`, 'file="tide.ts" lang="ts"'),
  box("CodeTabs", ["Quay", "Mole"].map((t) => box("Tab", fence("const a = 1;"), `label="${t}"`)).join("\n")),
  box("Tab", fence("const b = 2;"), 'label="On its own"'),
  `High at noon. <Fact v="ok" id="1">The tide turned.</Fact> <Fact v="bad" id="2">It rained.</Fact>`,
  box("FactCheck", "- **[1]** Right.\n- **[2]** Wrong.", 'date="2026-01-02" ok="1" warn="1" bad="1" unknown="1"'),
  `<Embed src="harbour.html" height="200" title="The harbour" />`,
  box("Fold", box("Tldr", "Short, in a fold."), 'title="Older" summary="What was before"'),
  box("Historic", "What it was.", 'since="2026-01-02" note="Kept"'),
  box("NextMoves", box("Lane", `- **Look** at the crane <Check env="TIDE" on="laptop" />`, 'who="you" kind="you"')),
  box("Query", `Both by the quay.\n\n${fence("crane,tons\nnorth,12", "csv")}\n\n${fence("SELECT 1;", "sql")}`, 'id="Q-1" question="How many cranes?" answer="Two" run="2026-01-02" uses="D1"'),
  `<CaseBoard src="cranes.yaml" />`, `<Diagram src="harbour.yaml" />`, `<Steps src="steps.yaml" />`,
  box("DeltaTable", table("Measure|Before|After", "Wait|12|7", "Tons|7|12"), 'better="lower"'),
  box("Tldr", `The short answer.\n\n${box("More", "More words.")}`),
  box("Timeline", "- 2026-01-02: First crane\n- 2026-02-03: Second crane"),
  box("DecisionLog", "- **D1** (2026-01-02) Take the north crane\n- **D2** Leave the south one"),
  box("RunChecklist", "- [ ] **R1** Look at the tide\n- [x] **R2** Lift", 'id="r"'),
  box("Question", "Which crane?\n\n- **A:** North\n- **B:** South", 'id="D1" choices="A,B" to="the harbour"'),
  box("StatusRows", "- **Merged:** one of two\n- **Open:** the north crane"),
  box("Chart", cranes, 'kind="bars" value="Tons" caption="What they lift"'),
  box("RuleTree", "- Is the wind over 12?\n  - Yes: wait\n  - No: lift", 'title="When to lift"'),
  box("PageChain", "- [North](north.md) (2026-01-02)\n- [South](south.md) (2026-02-03)", 'title="The cranes"'),
  box("Glossary", "- **Neap:** the lowest tide"),
  box("SystemMap", table("From|To|Protocol|Status", "Quay|Mole|rope|ok"), 'caption="The harbour"'),
  box("Story", `${table("Step|Who|What happens", "Lift|North|It lifts", "Set|North|It sets down")}\n\n${table("Case|Path|In short", "Salt|Lift → Set|Done")}`, 'title="Follow one crane"'),
  box("TryRule", `${table("Name|Rule", "Wind|0–20", "**Tons**|12")}\n\n${table("Example|Tons", "Calm|12")}`, 'title="What a crane may lift"'),
].join("\n\n");
