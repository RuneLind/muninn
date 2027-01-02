import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { KnowledgeApiError } from "../src/ai/knowledge-api-client.ts";
import { EmbedRouteMissing, type Embed } from "../src/summaries/compare/embed-client.ts";
import { readAll } from "./fill-summary-points.ts";

const LIMITS = { documentMs: 30, waitMs: 300, pauseMs: 1 };
const docs = ["a", "slow", "b"].map((docId) => ({ collection: "c", docId }));
const late = () => new KnowledgeApiError("Knowledge API unreachable", 503, undefined, undefined, "late");

let errors: string[];
let silence: { mockRestore(): void }[];
beforeEach(() => {
  errors = [];
  silence = [
    spyOn(console, "error").mockImplementation((line: string) => void errors.push(line)),
    spyOn(console, "log").mockImplementation(() => {}),
  ];
});
afterEach(() => silence.forEach((s) => s.mockRestore()));

/** Reads `docs`, failing at «slow» as told. `calls` is what huginn was asked, in order. */
async function run(slow: (signal: AbortSignal) => Promise<unknown>, answer: (signal?: AbortSignal) => Promise<void> = async () => {}) {
  const calls: string[] = [];
  const embed: Embed = async (texts, signal) => {
    calls.push("small call");
    await answer(signal);
    return texts.map(() => new Float32Array());
  };
  const read = async ({ docId }: { docId: string }, signal: AbortSignal) => {
    calls.push(docId);
    if (docId === "slow") await slow(signal);
  };
  const { done, failed } = await readAll(docs, read, embed, LIMITS);
  return { calls, done, failed };
}

/** Never answers; over when `signal` is, with the error a fetch gives then, which says nothing of a limit. */
const untilAborted = (signal?: AbortSignal) =>
  new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(new KnowledgeApiError("Knowledge API unreachable", 503))));

describe("readAll", () => {
  for (const [name, slow] of [
    ["a call past its own limit", () => Promise.reject(late())],
    ["a document past the script's limit", untilAborted],
  ] as const) {
    test(`${name}: the next one waits until huginn answers, and is read`, async () => {
      let refused = 2;
      const r = await run(slow, async () => {
        if (refused-- > 0) throw late();
      });
      expect(r).toEqual({ calls: ["a", "slow", "small call", "small call", "small call", "b"], done: 2, failed: ["c/slow"] });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^c\/slow: huginn was too slow .*waits/);
    });
  }

  test("a huginn that stays silent ends it, and says so", async () => {
    const r = await run(() => Promise.reject(late()), untilAborted);
    expect(r).toEqual({ calls: ["a", "slow", "small call"], done: 1, failed: ["c/slow"] });
    expect(errors[1]).toContain("stopped");
  });

  test("another failure is told as it is, and nothing waits", async () => {
    const r = await run(() => Promise.reject(new Error("broken file")));
    expect(r).toEqual({ calls: ["a", "slow", "b"], done: 2, failed: ["c/slow"] });
    expect(errors).toEqual(["c/slow: broken file"]);
  });

  test("a huginn without the route ends it at once", async () => {
    const r = await run(() => Promise.reject(new EmbedRouteMissing("no route")));
    expect(r).toEqual({ calls: ["a", "slow"], done: 1, failed: ["c/slow"] });
  });
});
