import { test, expect, describe } from "bun:test";
import { getToolStatus, getToolProgress, parseToolName, urlDetail, rawUrlField } from "./tool-status.ts";

describe("parseToolName", () => {
  test("Claude CLI format: mcp__server__tool", () => {
    expect(parseToolName("mcp__knowledge__search_knowledge")).toEqual({ server: "knowledge", tool: "search_knowledge" });
    expect(parseToolName("mcp__google-calendar__list_events")).toEqual({ server: "google-calendar", tool: "list_events" });
  });

  test("Copilot SDK format with multi-dash server name (unknown, underscore heuristic)", () => {
    expect(parseToolName("serena-api-search_for_pattern")).toEqual({ server: "serena-api", tool: "search_for_pattern" });
    expect(parseToolName("serena-web-find_symbol")).toEqual({ server: "serena-web", tool: "find_symbol" });
    expect(parseToolName("serena-eessi-read_file")).toEqual({ server: "serena-eessi", tool: "read_file" });
  });
});

describe("rawUrlField", () => {
  test("returns the FULL url, not the www-stripped hostname", () => {
    expect(rawUrlField('{"url": "https://www.nature.com/articles/x"}')).toBe(
      "https://www.nature.com/articles/x",
    );
  });

  test("missing url field / no input → undefined", () => {
    expect(rawUrlField('{"query": "no url here"}')).toBeUndefined();
    expect(rawUrlField(undefined)).toBeUndefined();
  });
});

test("getToolStatus in Norwegian: a known tool with what it looks for, any other without its name", () => {
  expect(getToolStatus("mcp__knowledge__search_knowledge", JSON.stringify({ query: "lån av bøker" }), "nb")).toBe("Søker i kildene: lån av bøker");
  expect(getToolStatus("mcp__research__wiki_read", JSON.stringify({ relPath: "a/b.md" }), "nb")).toBe("Leser en side i wikien ...");
  expect(getToolStatus("mcp__gmail__search_emails", JSON.stringify({ query: "x" }), "nb")).toBe("Slår opp ...");
});
