import { expect, test } from "bun:test";
import { answerStop } from "./answer-stop.ts";

test("both vocabularies, and what is neither an end nor a cut", () => {
  expect(["end_turn", "stop_sequence", "stop"].map(answerStop)).toEqual(["end", "end", "end"]);
  expect(["max_tokens", "length", "model_context_window_exceeded"].map(answerStop)).toEqual(["cut", "cut", "cut"]);
  expect(["refusal", "content_filter", "tool_use", "", "toString", null, undefined, 3].map(answerStop)).toEqual(Array(8).fill("unknown"));
});
