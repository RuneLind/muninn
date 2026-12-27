import { expect, test } from "bun:test";
import { SHARED_STYLES } from "../shared-styles.ts";
import { JOB_KINDS, statusChipsScript } from "./status-chips.ts";

/** `kindChip` as a page gets it. */
function kindChip(kind?: string): string {
  const window: { kindChip?: (kind?: string) => string } = {};
  new Function("window", statusChipsScript())(window);
  return window.kindChip!(kind);
}
const word = (kind?: string) => />([^<]*)</.exec(kindChip(kind))![1];

test("every kind of job has a name of its own and a colour", () => {
  const names = Object.values(JOB_KINDS).map((k) => k.name);
  expect(new Set(names).size).toBe(names.length);
  for (const [kind, { name, cls }] of Object.entries(JOB_KINDS)) {
    expect(kindChip(kind)).toBe(`<span class="kind-chip ${cls}">${name}</span>`);
    expect(name).toMatch(/^[A-Z][a-z]+( [a-z]+)?$/);
    expect(SHARED_STYLES).toMatch(new RegExp(`\\.${cls}[,\\s][^}]*\\{ background: `));
  }
});

test("a kind nobody has named here is written as a word, with no colour", () => {
  expect(kindChip("night_watch")).toBe('<span class="kind-chip ">Night watch</span>');
  expect(word("constructor")).toBe("Constructor");
  expect(word("<b>")).toBe("&lt;b&gt;");
  expect([word(), word("")]).toEqual(["Chat", "Chat"]);
});
