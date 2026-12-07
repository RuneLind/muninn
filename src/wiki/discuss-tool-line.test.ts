/** `discussToolLine`: a Discuss tool call in a reader's words, for every tool
 *  the surfaces produce, a cut input and garbage. */
import { describe, expect, test } from "bun:test";
import { discussToolLine, discussToolText, toolLineText } from "./discuss-tool-line.ts";

const j = (o: unknown) => JSON.stringify(o);

describe("discussToolLine", () => {
  test("garbage never throws", () => {
    expect(discussToolLine("Read", "not json at all")).toEqual({ label: "Reading", detail: "" });
    expect(discussToolLine("", "")).toEqual({ label: "tool", detail: "" });
    expect(discussToolLine("research-wiki_grep", "[1,2,3]")).toEqual({ label: "Searching the wiki", detail: "" });
    expect(discussToolLine(undefined as unknown as string, null as unknown as string)).toEqual({ label: "tool", detail: "" });
    expect(discussToolLine("x", '{"a":"\\u12')).toEqual({ label: "x", detail: "a: \\u12" });
  });
  // A row stored before #913 carries only the input, cut (300 chars stored,
  // 200 live); the server now ships each call's line made from the full input.
  const cutAt = (s: string, max = 200) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
});
