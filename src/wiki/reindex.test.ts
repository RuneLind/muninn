import { test, expect, describe } from "bun:test";
import {
  reindexStateFromOutcome,
  statusResultFromOutcome,
  buildReindexResponse,
  buildReindexStatusResponse,
  type PostOutcome,
  type StatusOutcome,
} from "./reindex.ts";

describe("statusResultFromOutcome", () => {
  test("a failed status fetch degrades to unknown + error", () => {
    expect(statusResultFromOutcome("wiki", { kind: "error", error: "unreachable" })).toEqual({
      name: "wiki",
      status: "unknown",
      error: "unreachable",
    });
  });
});

describe("buildReindexResponse", () => {
  test("multi-collection fan-out: mixed started / already-running / error", async () => {
    const outcomes: Record<string, PostOutcome> = {
      wiki: { kind: "ok" },
      "wiki-life": { kind: "conflict" },
      "wiki-broken": { kind: "error", error: "unreachable" },
    };
    const res = await buildReindexResponse(
      ["wiki", "wiki-life", "wiki-broken"],
      async (c) => outcomes[c]!,
    );
    expect(res.collections).toEqual([
      { name: "wiki", state: "started" },
      { name: "wiki-life", state: "already-running" },
      { name: "wiki-broken", state: "error", error: "unreachable" },
    ]);
  });

  test("unreachable huginn → per-collection error entries (never throws)", async () => {
    const res = await buildReindexResponse(["wiki", "wiki-life"], async (c) => ({
      kind: "error",
      error: "Knowledge API unreachable",
    }));
    expect(res.collections).toEqual([
      { name: "wiki", state: "error", error: "Knowledge API unreachable" },
      { name: "wiki-life", state: "error", error: "Knowledge API unreachable" },
    ]);
  });
});

describe("buildReindexStatusResponse", () => {
  test("multi-collection fan-out incl. an unknown (failed fetch) entry", async () => {
    const outcomes: Record<string, StatusOutcome> = {
      wiki: { kind: "ok", status: "running" },
      "wiki-life": { kind: "ok", status: "succeeded" },
      "wiki-broken": { kind: "error", error: "timeout" },
    };
    const res = await buildReindexStatusResponse(
      ["wiki", "wiki-life", "wiki-broken"],
      async (c) => outcomes[c]!,
    );
    expect(res.collections).toEqual([
      { name: "wiki", status: "running" },
      { name: "wiki-life", status: "succeeded" },
      { name: "wiki-broken", status: "unknown", error: "timeout" },
    ]);
  });
});
