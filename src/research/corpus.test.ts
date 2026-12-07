import { test, expect } from "bun:test";
import {
  RESEARCH_PROFILES,
  RESEARCH_CORPUS,
  RESEARCH_COLLECTIONS,
  DEFAULT_PROFILE,
  resolveProfile,
  getResearchCollection,
  badgeForCollection,
} from "./corpus.ts";

test("resolveProfile: unknown / empty / null falls back to the default profile", () => {
  expect(resolveProfile("bogus")).toBe(RESEARCH_PROFILES.ai!);
  expect(resolveProfile("")).toBe(RESEARCH_PROFILES.ai!);
  expect(resolveProfile(null)).toBe(RESEARCH_PROFILES.ai!);
  expect(resolveProfile(undefined)).toBe(RESEARCH_PROFILES.ai!);
});
