/** How a model's answer ended. `unknown`: the backend gave no reason, or one that is neither (a refusal). */
export type AnswerStop = "end" | "cut" | "unknown";

// Anthropic's words, which the CLI passes on, and OpenAI's, which Vertex and Copilot use.
const STOPS: Record<string, AnswerStop> = {
  end_turn: "end",
  stop_sequence: "end",
  stop: "end",
  max_tokens: "cut",
  model_context_window_exceeded: "cut",
  length: "cut",
};

export function answerStop(reason: unknown): AnswerStop {
  return typeof reason === "string" && Object.hasOwn(STOPS, reason) ? STOPS[reason]! : "unknown";
}
