/** `plans/streams.yaml`: what is read, what is left out and said, and where a plan goes. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { loadStreams, parseStreams, placePlans, REST_NAME } from "./streams.ts";
import { RIVER_COLORS } from "./river-types.ts";

const plan = (slug: string, family = "boats") => ({ slug, family });

describe("parseStreams", () => {
  test("reads the list in its order", () => {
    expect(parseStreams("- name: Sails & ropes\n  color: blue\n  plans: [sail, rope]\n- name: Hull\n  color: red\n  plans:\n    - hull\n")).toEqual({
      rules: [
        { key: "sails-ropes", name: "Sails & ropes", color: "blue", plans: ["sail", "rope"] },
        { key: "hull", name: "Hull", color: "red", plans: ["hull"] },
      ],
      warnings: [],
    });
  });

  test("a color that is unknown or missing is grey, and it says which stream", () => {
    const got = parseStreams("- { name: A, color: mauve, plans: [a] }\n- { name: B, plans: [b] }");
    expect(got.rules.map((r) => r.color)).toEqual(["grey", "grey"]);
    expect(got.warnings).toHaveLength(2);
    expect(got.warnings[0]).toContain("«A»");
    expect(got.warnings[0]).toContain("mauve");
    expect(got.warnings[1]).toContain("«B»");
  });

  test("entries that cannot be used are left out, each with a warning, and the others stay", () => {
    const got = parseStreams([
      "- { color: red, plans: [a] }",
      "- just words",
      "- { name: Text, color: red, plans: sail }",
      "- { name: Number, color: red, plans: [1] }",
      '- { name: Blank, color: red, plans: [""] }',
      "- { name: None, color: red }",
      "- { name: Good, color: red, plans: [good] }",
    ].join("\n"));
    expect(got.rules.map((r) => r.name)).toEqual(["Good"]);
    expect(got.warnings).toHaveLength(6);
    expect(got.warnings[0]).toContain("entry 1");
    expect(got.warnings[2]).toContain("«Text»");
  });

  test("the same name twice is one stream, with the first color", () => {
    const got = parseStreams("- { name: A, color: red, plans: [a] }\n- { name: A, color: blue, plans: [b] }");
    expect(got.rules).toEqual([{ key: "a", name: "A", color: "red", plans: ["a", "b"] }]);
    expect(got.warnings).toHaveLength(1);
    expect(got.warnings[0]).toContain("twice");
  });

  test("the same letters in two streams stay with the first, and it says so", () => {
    const got = parseStreams("- { name: A, color: red, plans: [x] }\n- { name: B, color: blue, plans: [x, y] }");
    expect(got.rules.map((r) => r.plans)).toEqual([["x"], ["y"]]);
    expect(got.warnings[0]).toContain("both «A» and «B»");
  });

  test("a key is unique and safe in an attribute, whatever the name is", () => {
    const names = ["A b", "a-b", "Ærlig «sak»", '"><script>', "船"];
    const keys = parseStreams(JSON.stringify(names.map((name, i) => ({ name, color: "red", plans: [`p${i}`] })))).rules.map((r) => r.key);
    expect(new Set(keys).size).toBe(names.length);
    for (const key of keys) expect(key).toMatch(/^[a-z0-9-]+$/);
  });

  test("text that is not YAML, or not a list, is no streams and one warning that names the file", () => {
    for (const bad of ["- [unclosed", "name: A", "- &a [*b]"]) {
      const got = parseStreams(bad);
      expect(got.rules).toEqual([]);
      expect(got.warnings).toHaveLength(1);
      expect(got.warnings[0]).toMatch(/^plans\/streams\.yaml is not .*The streams are the repos instead\.$/);
      expect(got.warnings[0]).not.toContain("\n");
    }
  });

  test("an empty list is as no file", () => {
    for (const empty of ["", "[]", "# nothing yet\n"]) expect(parseStreams(empty)).toEqual({ rules: [], warnings: [] });
  });
});

describe("placePlans", () => {
  const { rules } = parseStreams("- { name: Sails, color: blue, plans: [sail] }\n- { name: Loft, color: red, plans: [sail-loft, sail-old] }\n- { name: Empty, color: teal, plans: [zzz] }");

  test("the longest match wins, what matches nothing goes last, and an empty stream is not there", () => {
    const got = placePlans([plan("sail-new"), plan("sail-loft-2"), plan("sail-old"), plan("anchor")], rules);
    expect(Object.fromEntries(got.streamOf)).toEqual({ "sail-new": "sails", "sail-loft-2": "loft", "sail-old": "loft", anchor: "the-rest" });
    expect(got.streams).toEqual([
      { key: "sails", name: "Sails", color: "blue" },
      { key: "loft", name: "Loft", color: "red" },
      { key: "the-rest", name: REST_NAME, color: "grey" },
    ]);
  });

  test("the longest match wins also when the shorter one comes later", () => {
    expect(placePlans([plan("sail-loft")], [...rules].reverse()).streamOf.get("sail-loft")).toBe("loft");
  });

  test("a file with its own «The rest» does not get two of them", () => {
    const own = parseStreams(`- { name: ${REST_NAME}, color: pink, plans: [misc] }\n- { name: Sails, color: blue, plans: [sail] }`).rules;
    const got = placePlans([plan("misc-1"), plan("anchor"), plan("sail-1")], own);
    expect(got.streams.map((s) => [s.name, s.color])).toEqual([[REST_NAME, "pink"], ["Sails", "blue"]]);
    expect(got.streamOf.get("anchor")).toBe("the-rest");
  });

  test("with no file the families are the streams, the biggest first, and grey when the colors run out", () => {
    const small = Array.from({ length: 12 }, (_, i) => plan(`p${i}`, `f-${String(i).padStart(2, "0")}`));
    const got = placePlans([...small, plan("x", "sails-*"), plan("y", "sails-*")], []);
    expect(got.streams[0]).toEqual({ key: "sails", name: "sails-*", color: RIVER_COLORS[0] });
    expect(got.streams.map((s) => s.color)).toEqual([...RIVER_COLORS, "grey", "grey"]);
    expect(got.streamOf.get("y")).toBe("sails");
    expect(got.streamOf.get("p3")).toBe("f-03");
  });
  test("with no file, the plans of no known repo are «The rest»: grey and last, however many", () => {
    const got = placePlans([plan("a", "unknown"), plan("b", "unknown"), plan("c", "sails-*")], []);
    expect(got.streams).toEqual([{ key: "sails", name: "sails-*", color: RIVER_COLORS[0] }, { key: "the-rest", name: REST_NAME, color: "grey" }]);
    expect(got.streamOf.get("a")).toBe("the-rest");
  });
});

describe("loadStreams", () => {
  const made: string[] = [];
  afterAll(() => Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))));
  async function wiki(): Promise<string> {
    const dir = await testTempDir(path.join(tmpdir(), "streams-"));
    made.push(dir);
    await mkdir(path.join(dir, "plans"));
    return dir;
  }

  test("reads the file in the wiki, and no file is no warning", async () => {
    const root = await wiki();
    expect(await loadStreams(root)).toEqual({ rules: [], warnings: [] });
    expect(await loadStreams(null)).toEqual({ rules: [], warnings: [] });
    await Bun.write(path.join(root, "plans/streams.yaml"), "- { name: A, color: red, plans: [a] }");
    expect((await loadStreams(root)).rules.map((r) => r.name)).toEqual(["A"]);
  });

  test("a file that is there and cannot be read is a warning that names it", async () => {
    const root = await wiki();
    await mkdir(path.join(root, "plans/streams.yaml"));
    const got = await loadStreams(root);
    expect(got.rules).toEqual([]);
    expect(got.warnings).toHaveLength(1);
    expect(got.warnings[0]).toContain("plans/streams.yaml could not be read");
  });
});
