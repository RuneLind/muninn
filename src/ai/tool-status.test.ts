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
