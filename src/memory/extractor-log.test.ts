/** The memory extractor with an embedding model that fails, through the real `embeddings.ts`:
 *  the error quotes the text it was given, which is the model's summary of the user's message.
 *  Its own `bun test` process: `mock.module` replaces modules for the whole process. */
import { expect, mock, test } from "bun:test";
import { loggedOn } from "../test/logged.ts";

mock.module("@huggingface/transformers", () => ({
  env: {},
  pipeline: async () => async (text: string) => { throw new RangeError(`cannot embed: ${text}`); },
}));
mock.module("../ai/haiku-direct.ts", () => ({
  callHaikuWithFallback: async () => ({ result: JSON.stringify({ worth_remembering: true, summary: "Heter Nordmann", tags: [], scope: "personal" }), inputTokens: 1, outputTokens: 1, model: "haiku" }),
  backendConnector: (b: string) => b,
}));
const saved = mock(async (_memory: { summary: string }) => "mem-1");
mock.module("../db/memories.ts", () => ({ saveMemory: saved }));

const { extractMemoryAsync } = await import("./extractor.ts");
const { waitForPendingExtractions } = await import("../ai/extraction-tracker.ts");

const extracted = (profile: "nais" | "default") => {
  saved.mockClear();
  return loggedOn(profile, async () => {
    extractMemoryAsync({ userId: "u", botName: "b", userMessage: "Jeg heter Nordmann", assistantResponse: "Hei, Nordmann" }, {} as Parameters<typeof extractMemoryAsync>[1]);
    await waitForPendingExtractions(5_000);
  });
};

test("on nais no line or property has a word of the message, and the memory is saved", async () => {
  const log = await extracted("nais");
  expect(log).toMatch(/Embedding generation failed: RangeError src\/memory\/extractor-log\.test\.ts:\d+ /);
  expect(log).toContain("Embedding generation returned null for memory");
  expect(log).toContain('summary: "(14 characters)"');
  expect(log).not.toContain("Nordmann");
  expect(saved.mock.calls[0]![0].summary).toBe("Heter Nordmann");
});

test("elsewhere the lines are as they were", async () => {
  const log = await extracted("default");
  expect(log).toContain("Embedding generation failed: cannot embed: Heter Nordmann ");
  expect(log).toContain('summary: "Heter Nordmann"');
});
