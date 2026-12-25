/**
 * Two picks of one thread's model in /chat, out at the same time
 * (`src/test/chat-model-overlaps.ts`).
 *
 * Its own process: it mocks the embedding module.
 */
import { mock } from "bun:test";
import { testOverlap } from "../test/chat-model-overlaps.ts";
import { setupChatModels } from "../test/chat-models.ts";
import { setupChatPage } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
setupChatModels();

testOverlap("a pick, and another one after a pick at another bot");
