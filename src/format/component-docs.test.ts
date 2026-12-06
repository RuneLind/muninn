import { describe, expect, test } from "bun:test";
import { COMPONENT_DOCS, attrAliasFor, attrTeach, hintFor, suggestFor, type ComponentDoc } from "./component-docs.ts";
import { COMPONENT_ATTRS, COMPONENT_NAMES, COMPONENT_SPEC, type AttrSpec, type ComponentName } from "./component-spec.ts";
import { COMPONENT_VOCABULARY_RULES } from "../research/answer.ts";
import { ATTR_RE, COMPONENT_OPEN_RE } from "./markdown-ast.ts";
import { stepCheck } from "./check-tag.ts";

const docs = COMPONENT_DOCS as Record<ComponentName, ComponentDoc>;
const attrSpec = (name: ComponentName, attr: string) => (COMPONENT_SPEC[name].attrs as Record<string, AttrSpec>)[attr]!;

type ShownAttr = { name: string; attr: string; value: string };

/** Every component tag a hand-written prompt shows. The scan skips over quoted
 *  values, so `title="a > b"` does not end the tag. */
const promptTags = (text: string) => [...text.matchAll(/<([A-Z][A-Za-z]*)((?:[^>"]|"[^"]*")*)>/g)];

/**
 * Every `attr="value"` a hand-written prompt shows on a component tag, read
 * with the parser's own `ATTR_RE`, whose `[\w-]*` name reads `aria-label=` whole.
 */
function shownAttrs(text: string): ShownAttr[] {
  const out: ShownAttr[] = [];
  for (const tag of promptTags(text)) {
    for (const a of tag[2]!.matchAll(ATTR_RE)) out.push({ name: tag[1]!, attr: a[1]!, value: a[2]! });
  }
  return out;
}

/** Each prompt tag the parser's `COMPONENT_OPEN_RE` rejects, so it would render
 *  as visible text: a single-quoted or spaced `=` value, or no space between two. */
const malformedTags = (text: string) => promptTags(text).map((t) => t[0]).filter((t) => !COMPONENT_OPEN_RE.test(t));

/** Each shown value that is no spec attribute or falls back, as a labelled row. */
function valueProblems(text: string): (ShownAttr & { problem: string })[] {
  const problems: (ShownAttr & { problem: string })[] = [];
  for (const { name, attr, value } of shownAttrs(text)) {
    const attrs = (COMPONENT_NAMES as readonly string[]).includes(name) ? (COMPONENT_SPEC[name as ComponentName].attrs as Record<string, AttrSpec>) : {};
    if (!Object.hasOwn(attrs, attr)) {
      problems.push({ name, attr, value, problem: "not a spec attribute" });
      continue;
    }
    for (const v of value.split("|")) if (attrs[attr]!.parse(v).fellBack) problems.push({ name, attr, value: v, problem: "falls back" });
  }
  return problems;
}

const runtimeImports = async (file: string) =>
  new Bun.Transpiler({ loader: "ts" }).scanImports(await Bun.file(`${import.meta.dir}/${file}`).text()).map((i) => i.path).sort();

describe("hints", () => {

  test("a raw value that names an Object.prototype member finds nothing", () => {
    expect(suggestFor("Callout", "tone", "caution")).toBe("warn");
    expect(hintFor("Verdict", "value", "maybe")).toContain("warn Callout");
    expect(attrAliasFor("Callout", "type")).toBe("tone");
    for (const raw of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect({ raw, at: suggestFor("Callout", "tone", raw) }).toEqual({ raw, at: undefined });
      expect({ raw, at: hintFor("Verdict", "value", raw) }).toEqual({ raw, at: undefined });
      expect({ raw, at: attrAliasFor("Callout", raw) }).toEqual({ raw, at: undefined });
    }
  });
});
