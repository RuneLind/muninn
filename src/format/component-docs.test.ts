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

// component-spec.ts is bundled for the browser and imported by markdown-ast.ts,
// so a runtime import back into the renderer would be a cycle. Type-only
// imports are erased and `scanImports` leaves them out.
test("component-spec.ts imports only calendar-day.ts at runtime", async () => {
  expect(await runtimeImports("component-spec.ts")).toEqual(["./calendar-day.ts"]);
  expect(await runtimeImports("calendar-day.ts")).toEqual([]);
});

test("component-docs.ts imports nothing at runtime but component-spec.ts", async () => {
  for (const path of await runtimeImports("component-docs.ts")) expect(path).toBe("./component-spec.ts");
});

test("wiki teach set is every component but Fact and FactCheck", () => {
  const wiki = COMPONENT_NAMES.filter((n) => docs[n].teach.includes("wiki"));
  expect(wiki).toEqual(COMPONENT_NAMES.filter((n) => n !== "Fact" && n !== "FactCheck"));
});

test("chat teach set is exactly what COMPONENT_VOCABULARY_RULES names", () => {
  const taughtNames = new Set([...COMPONENT_VOCABULARY_RULES.matchAll(/<([A-Z][A-Za-z]*)/g)].map((m) => m[1]!));
  const chat = COMPONENT_NAMES.filter((n) => docs[n].teach.includes("chat"));
  expect((chat as string[]).sort()).toEqual([...taughtNames].sort());
  // Attributes: every `attr="` the rules show on a tag, per component.
  const taughtAttrs = new Set(shownAttrs(COMPONENT_VOCABULARY_RULES).map((a) => `${a.name}.${a.attr}`));
  const chatAttrs = chat.flatMap((n) => COMPONENT_ATTRS[n].filter((a) => attrTeach(n, a).includes("chat")).map((a) => `${n}.${a}`));
  expect(chatAttrs.sort()).toEqual([...taughtAttrs].sort());
});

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
