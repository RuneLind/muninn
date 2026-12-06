import { test, expect, describe } from "bun:test";
import { getRestrictedToolsForUser, buildToolRestrictionPrompt } from "./tool-restrictions.ts";
import type { RestrictedTools } from "../bots/config.ts";

const SAMPLE_RESTRICTIONS: RestrictedTools = {
  "Gmail": {
    description: "Email access via Gmail MCP",
    allowedUsers: ["user-1", "user-2"],
  },
  "Calendar": {
    description: "Calendar access via Google Calendar",
    allowedUsers: ["user-1"],
  },
  "Notion": {
    description: "Notion workspace access",
    allowedUsers: ["user-3"],
  },
};

describe("getRestrictedToolsForUser", () => {
  test("returns empty array when no restrictions defined", () => {
    const result = getRestrictedToolsForUser("user-1");
    expect(result).toEqual([]);
  });

  test("returns denied groups for user without access", () => {
    const result = getRestrictedToolsForUser("user-99", SAMPLE_RESTRICTIONS);
    expect(result).toHaveLength(3);
    expect(result.map((g) => g.name).sort()).toEqual(["Calendar", "Gmail", "Notion"]);
  });

  test("returns only denied groups (user has partial access)", () => {
    const result = getRestrictedToolsForUser("user-2", SAMPLE_RESTRICTIONS);
    expect(result).toHaveLength(2);
    const names = result.map((g) => g.name).sort();
    expect(names).toEqual(["Calendar", "Notion"]);
  });
});

describe("buildToolRestrictionPrompt", () => {
  test("returns empty string for no denied groups", () => {
    expect(buildToolRestrictionPrompt([])).toBe("");
  });
});
