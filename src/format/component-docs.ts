/**
 * What the component vocabulary means to a writer: a one-line description per
 * component and attribute, where each is taught (`wiki` — the wiki-authoring
 * reference; `chat` — `COMPONENT_VOCABULARY_RULES` in `src/research/answer.ts`),
 * and hints that map an off-vocabulary value to an accepted one.
 *
 * Kept out of `component-spec.ts` so none of these strings reach the browser
 * bundle: only the wiki linter and `scripts/component-reference.ts` import
 * this file.
 */

import { COMPONENT_SPEC, type ComponentAttrName, type ComponentName } from "./component-spec.ts";

export type TeachTarget = "wiki" | "chat";

export interface AttrDoc {
  doc?: string;
  /** Where this attribute is taught; absent means where its component is. */
  teach?: readonly TeachTarget[];
  /** An off-vocabulary value → the accepted value it most likely meant. */
  suggest?: Readonly<Record<string, string>>;
  /** An off-vocabulary value with no accepted counterpart → what to write instead. */
  hint?: Readonly<Record<string, string>>;
  /** The accepted values in words, for an attribute with no `enum`. */
  accepts?: string;
  /** Values accepted beside the `enum` (Fact `v`'s glyphs), read off the spec's
   *  `aliases` so the two lists cannot drift. */
  alsoAccepts?: readonly string[];
  /** What a rejected value does, after `Name attr="value"`; `{default}` is the
   *  spec's default. Absent ⇒ `renders as <the value a missing attribute takes>`. */
  onFallback?: string;
  /** The phrasing instead of `onFallback` when `attr` holds an accepted value. */
  onFallbackWhen?: { attr: string; message: string };
  /** The type the reference prints for an attribute the spec leaves unchecked
   *  (D9), in place of `string`. Display only: the linter never reads it.
   *  `scripts/component-reference.test.ts` pins each value to the renderer. */
  printType?: string;
  /** Print the attribute as required though the spec does not mark it so,
   *  because a missing value fails visibly instead of raising a lint finding. */
  printRequired?: true;
  /** Lane `kind` only: the phrasing for a lane that is not a direct lane of a
   *  `NextMoves` block, whose label the kind decides. */
  onFallbackStray?: string;
}

export interface ComponentDoc<A extends string = string> {
  doc: string;
  teach: readonly TeachTarget[];
  attrs?: { readonly [K in A]?: AttrDoc };
  /** A wrong attribute name → the attribute it most likely meant. */
  attrAliases?: Readonly<Record<string, A>>;
  /** What the component renders as when a `required` attribute is missing or
   *  rejected: `<Name> has no <attr>; <this>`. Its other attributes then render
   *  nothing, so they are not judged. */
  onMissingRequired?: string;
}

const WIKI = ["wiki"] as const;
const BOTH = ["wiki", "chat"] as const;

export const COMPONENT_DOCS: { readonly [K in ComponentName]: ComponentDoc<ComponentAttrName<K>> } = {
  Callout: {
    doc: "Boxed aside. At most about 3 per section; never the page summary.",
    teach: BOTH,
    attrs: {
      tone: {
        suggest: { success: "good", ok: "good", pass: "good", caution: "warn", warning: "warn", note: "info", tip: "info" },
        onFallbackWhen: { attr: "resolved", message: "is not a tone; this resolved callout renders as a good row and ignores it" },
      },
      title: { doc: "Bold lead line" },
      resolved: {
        teach: WIKI,
        doc: "ISO date; collapses the callout into a ✓ row",
        accepts: "an ISO date, YYYY-MM-DD",
        onFallback: "is not an ISO date; the callout renders open, not resolved",
      },
    },
    attrAliases: { type: "tone" },
  },
  Verdict: {
    doc: "A direct yes/no judgment chip.",
    teach: BOTH,
    attrs: { value: { hint: { maybe: "Verdict has no middle value; use a warn Callout" } } },
  },
  Pill: { doc: "Small status or tag chip.", teach: BOTH },
  Figure: { doc: "A captioned block.", teach: BOTH },
  FileRef: { doc: "A file-path reference.", teach: BOTH },
  ComparisonTable: { doc: "Wraps a pipe table that compares options side by side.", teach: BOTH },
  Meter: {
    doc: "A score bar; the body is its label.",
    teach: WIKI,
    attrs: {
      value: { doc: "Number, clamped into 0..max", accepts: "a number", onFallback: "is not a number; its label renders as plain text" },
      max: { doc: "Positive number", accepts: "a positive number", onFallback: "is not a positive number; the meter renders out of {default}" },
    },
    onMissingRequired: "its label renders as plain text",
  },
  Diff: { doc: "Wraps one fenced unified diff.", teach: WIKI },
  FileTree: { doc: "Wraps one fenced directory tree.", teach: WIKI },
  Checklist: { doc: "Wraps a `- [ ]` / `- [x]` list.", teach: WIKI },
  AnnotatedCode: { doc: "Wraps one fence with numbered notes after it.", teach: WIKI },
  CodeTabs: { doc: "Groups `Tab` blocks into one tabbed code view.", teach: WIKI },
  Tab: { doc: "One tab of a `CodeTabs`.", teach: WIKI },
  Fact: {
    doc: "Fact-check mark on a passage; written by the fact-check pipeline.",
    teach: [],
    attrs: { v: { alsoAccepts: Object.keys(COMPONENT_SPEC.Fact.attrs.v.aliases) } },
  },
  FactCheck: { doc: "Fact-check appendix; written by the fact-check pipeline.", teach: [] },
  Embed: {
    doc: "Embeds a standalone .html explainer beside the page.",
    teach: WIKI,
    // `parseEmbedAttrs` (embed.ts): no src, or a height that is not 1–5 digits, renders "invalid embed".
    attrs: { src: { printRequired: true }, height: { printType: "pixels (1–5 digits)" } },
  },
  Fold: {
    doc: "Collapsible section; `open=\"true\"` starts it expanded; `id` gives it an anchor, slugged (`Kjøre Plan` → `#kjøre-plan`), which a link reaches by either spelling.",
    teach: WIKI,
    // web-format.ts: only `open === "true"` expands; `for` gets a class for FOLD_FOR_CLASSES only.
    attrs: { open: { printType: '"true"' }, for: { printType: '"dev"|"agent"' } },
  },
  Historic: { doc: "Marks sections the page keeps as history.", teach: WIKI },
  NextMoves: { doc: "Who has the next move; holds `Lane` blocks.", teach: WIKI },
  Lane: {
    doc: "One lane of a `NextMoves`; its body is a list of open steps.",
    teach: WIKI,
    attrs: {
      kind: {
        suggest: { next: "waiting" },
        onFallback: "is not a lane kind; the lane renders as a waiting lane",
        onFallbackStray: "is not a lane kind; its label is a waiting lane's",
      },
      since: {
        doc: "ISO or DD.MM.YYYY date; the reader shows its age",
        accepts: "an ISO date, YYYY-MM-DD, or DD.MM.YYYY",
        onFallback: "has no age; shown as written",
      },
    },
  },
  Query: { doc: "One prod query with its SQL, CSV result and answer.", teach: WIKI },
  CaseBoard: {
    doc: 'Tracked cases from a YAML file beside the page; `view="dots"` adds one square per case, by status, above the rows on the wiki reader; `view="limit"` marks each case along an axis, with a line to drag.',
    teach: WIKI,
    attrs: {
      number: { doc: 'With `view="limit"`: the field of each case that holds a number.' },
      limit: { doc: 'With `view="limit"`: where the line stands at first, a number.' },
      unit: { doc: 'With `view="limit"`: the word written after the numbers.' },
    },
  },
  DeltaTable: {
    doc: "Run-to-run numbers with a computed delta column.",
    teach: WIKI,
    // `parseDeltaAttrs` (delta-table.ts): anything else renders a visible warning.
    attrs: { better: { printType: '"lower"|"higher"|"<row>=lower|higher;…"' }, decimal: { printType: '"comma"|"dot"' } },
  },
  Tldr: { doc: "The page's lead box over a short list.", teach: WIKI },
  Timeline: { doc: "A dated list of events.", teach: WIKI },
  DecisionLog: { doc: "A list of decisions, each with an id and status.", teach: WIKI },
  RunChecklist: { doc: "Steps to run, with their checked state; a step led by `**R11 …**` is anchored `#<slugged id>-r11` (`#r11` without `id`); a repeat on the page gets `-2`.", teach: WIKI },
  Question: { doc: "An open question as an answer card. A table in it with one column per answer is drawn as boxes to choose from.", teach: WIKI },
  More: { doc: "The closed rest of a `Tldr`.", teach: WIKI },
  StatusRows: {
    doc: "A list of `**Label:** value` status rows.",
    teach: WIKI,
    attrs: {
      view: { doc: "`tiles`: one tile per row on the wiki reader" },
      tones: { doc: "Tile colour per row label", printType: '"<row>=good|warn|info|muted;…"' },
    },
  },
  Chart: {
    doc: "A chart over the pipe table it wraps; the wiki reader draws it, every other surface prints the table.",
    teach: WIKI,
    attrs: {
      kind: { doc: "Which chart the table is read as", onFallback: "is not a chart kind; it renders as its table" },
      caption: { doc: "A line over the chart" },
      value: {
        doc: "gap: the column of values; funnel: the count column (default: the first after the label that is not Of); bars: the column drawn as one bar per row (a trailing run of bold label rows after at least one ordinary row is the total, printed below a rule with no bar; a log scale when every value is above 0 and the largest is over 100 times the smallest); range: the column of intervals (`$40–80`, `~$40 – $80`, `40–80 USD`; one number is a point; every row in one unit; a trailing run of bold label rows after at least one ordinary row is the total, drawn below a rule)",
        printType: '"<column>"',
      },
      target: { doc: "gap: the column of targets", printType: '"<column>"' },
      gap: { doc: "gap: the column of written gaps", printType: '"<column>"' },
      mark: { doc: "gap: a column drawn as a tick", printType: '"<column>"' },
      x: { doc: "steps: the column of steps", printType: '"<column>"' },
      ref: { doc: "steps: the row the series are measured against", printType: '"<row>"' },
      normalize: { doc: "steps: `ref` plots each series as % of the ref row" },
      bar: { doc: "gate: the column of bars", printType: '"<column>"' },
      pass: { doc: "gate: the column that must reach the bar", printType: '"<column>"' },
      hold: { doc: "gate: the second column that must reach the bar", printType: '"<column>"' },
    },
    onMissingRequired: "it renders as its table",
  },
  RuleTree: {
    doc: "A rule written as a nested list; the wiki reader draws it as a tree with a case picker, every other surface prints the list.",
    teach: WIKI,
    attrs: {
      title: { doc: "The tree's title, also its accessible name" },
      outcomes: {
        doc: "Leaf tone per outcome (the text after a leaf's →, up to its first ( or last —); tone words are lower-case",
        printType: '"<outcome>=good|warn|info|muted|yes|no|fix;…"',
      },
    },
  },
  PageChain: {
    doc: "A hand-written chain of pages in reading order: a list whose every item is one page link (`[[path|label, dd.mm]]` or `[label, dd.mm](path)`), the open page's own entry included; the wiki reader draws it as a path, one dot per page coloured by its `plan_status`, the open page marked, «page K of N · next: …» above it; every other surface prints the list.",
    teach: WIKI,
    attrs: { title: { doc: "The chain's heading" } },
  },
  Glossary: {
    doc: "A «Words on the page» list of `**Term:** definition` items, or a paragraph of sentences each led by an emphasised term (`A *Hold* is …`; a term needs a separator or a following word, and after Det/Den/De a copula); the wiki reader marks each term's first use per section (the text before the first heading, then each `#` and `##` heading; a `###` does not start one) with its definition (case-free unless the term holds a capital past its first letter), every other surface prints the list.",
    teach: WIKI,
  },
  Diagram: {
    doc: "An archify diagram from a `.architecture.json`, `.workflow.json`, `.lifecycle.json`, `.dataflow.json` or `.sequence.json` file beside the page; the wiki reader draws the SVG from its HTML sibling (`x.html`) with the file's views as buttons, every other surface names the file.",
    teach: WIKI,
    attrs: { src: { doc: "The diagram file, relative to the page", printType: '"./<name>.architecture.json"' } },
  },
  Steps: {
    doc: "A numbered list stepping through an archify diagram: each item ends in a code span naming the node ids in focus (`` `opprettet`, `grunnlag` `` or `` `opprettet, grunnlag` ``); self-closed, the steps are the file's views. The wiki reader draws the diagram above the list with Prev, Next, Play and Show all; every other surface prints an authored list and names the file, and a self-closed Steps there prints only the file line.",
    teach: WIKI,
    attrs: { src: { doc: "The diagram file, relative to the page", printType: '"./<name>.lifecycle.json"' } },
  },
  SystemMap: {
    doc: "An edge table (From/Fra, To/Til, Protocol/Protokoll, Status ok|wrong, Evidence/Bevis; a wrong row gives its reason as evidence) drawn as a map of systems; a node name is a repos/ page stem or a name listed in external=. The wiki reader draws the map above the table, every other surface prints the table.",
    teach: WIKI,
    attrs: {
      caption: { doc: "A line naming the map, also its accessible name" },
      external: { doc: "Names with no repos/ page; each links its integrations/ page when one exists", printType: '"<name>;<name>"' },
      groups: { doc: "A node's column (default: repos, or external for an external name)", printType: '"<name>=<group>;…"' },
    },
  },
  Story: {
    doc: "«Follow one case»: two pipe tables, read by the place of their columns: first the steps (name, who does it, one sentence on what happens), then the cases (name, path as `Boil → Steep → Pour`, in short). The wiki reader draws the steps in a row per «who», with a button per case that shows its path strong and numbered; every other surface prints the tables. At most 8 steps, 5 cases and 4 rows (two steps of one «who» at the same point take two), 90 characters in an «in short» and 75 in the case names together, and a word in a step's name at most 16 letters with up to five steps after each other, 13 with six, 10 with seven, 8 with eight; step names within that can still be too wide together, and are then refused as such; two cases never share a name; every step is in a path, no path uses a step twice, and all paths take shared steps in the same order. Outside the limits the reader shows the tables, and the lint says why.",
    teach: WIKI,
    attrs: { title: { doc: "The story's title, also its accessible name" } },
  },
  TryRule: {
    doc: "A rule the reader can try: two pipe tables, first the rule, then examples of it. The rule has two columns, a name and its rule: a number (`$3`, `6,4 %`), one range (`0–20 kg`), which becomes the slider, or a sum over the rows above it, with × / + −, brackets, `the lower of A and B`, `the higher of A and B`, `, at least 0` and `, rounded down` (Norwegian: `det laveste av A og B`, `det høyeste av A og B`, `, minst 0`, `, rundet ned`). A sum as the second part of a choice stands in brackets, `the lower of A and (B + C)`. The answer's name is in bold. An example has a name, a value for the range and the answer, each under that row's name; it can also give another row's value, or its own value for a number in the rule (another year's rate). The rule must give every example, rounded to the decimals the example writes (with none it is exact), and an example must show every number in it but the range's two ends: moved a little, the number changes that example's answer. The wiki reader draws what decides where, with a slider and a button per example; every other surface prints the tables, and Telegram, Slack and email the title above them. At most 30 rows, 100 numbers, 12 examples, 200 characters in a row, 20 brackets or «lower of» inside each other. Numbers of one kind have one unit, a number with no unit may stand beside one with a unit (`Weight + $2`), and an answer of `5 %` can be written `0.05`, with decimals enough to show the rule's numbers; an example's own number has a `%` when the rule's has, and a 0 can do without; `1,500` alone is refused, because it reads in two ways. When it cannot be drawn the reader shows the tables and why, and the lint says it too.",
    teach: WIKI,
    attrs: { title: { doc: "The question the rule answers, also the picture's accessible name" } },
  },
  Check: {
    doc: "The facts a `you` step names: one tag, the last thing on the step's first line, after its sentence (`1. **Add the key.** <Check env=\"KEY\" on=\"laptop\" />`). Give at least one probe attribute, each attribute once. `restart` always reads unknown for now. The wiki reader keeps an empty slot for it; every other surface prints nothing.",
    teach: WIKI,
    attrs: {
      env: { doc: "An env key the instance must hold", printType: '"<ENV_KEY>"' },
      migration: { doc: "A schema_migrations version that must be applied, zero-padded as its file prefix", printType: '"<NNN>"' },
      checkout: { doc: "A repo that must be checked out on the machine", printType: '"<repo>"' },
      pushed: { doc: "A repo whose commits must be pushed", printType: '"<repo>"' },
      restart: { doc: "The muninn port that must have restarted", printType: '"<port>"' },
      on: { doc: "The machines that must hold it (default: the reader's own)", printType: '"<machine>,<machine>"' },
    },
  },
};

/**
 * `map[key]` when `key` is the map's own key. The keys below come from page
 * text, and a plain index would hand back `Object.prototype` members for
 * `constructor`, `toString` or `__proto__`.
 */
function ownLookup<V>(map: Readonly<Record<string, V>> | undefined, key: string): V | undefined {
  return map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;
}

/** One attribute's doc entry, if it has one. */
export function attrDoc(name: ComponentName, attr: string): AttrDoc | undefined {
  return ownLookup((COMPONENT_DOCS[name] as ComponentDoc).attrs as Record<string, AttrDoc> | undefined, attr);
}

/** Where an attribute is taught: its own `teach`, else its component's. */
export function attrTeach(name: ComponentName, attr: string): readonly TeachTarget[] {
  return attrDoc(name, attr)?.teach ?? COMPONENT_DOCS[name].teach;
}

/** The accepted value an off-vocabulary `raw` most likely meant, if one is known. */
export function suggestFor(name: ComponentName, attr: string, raw: string): string | undefined {
  return ownLookup(attrDoc(name, attr)?.suggest, raw);
}

/** What to write instead of an off-vocabulary `raw` with no accepted counterpart. */
export function hintFor(name: ComponentName, attr: string, raw: string): string | undefined {
  return ownLookup(attrDoc(name, attr)?.hint, raw);
}

/** The attribute a wrong attribute name most likely meant. */
export function attrAliasFor(name: ComponentName, attr: string): string | undefined {
  return ownLookup((COMPONENT_DOCS[name] as ComponentDoc).attrAliases, attr);
}
