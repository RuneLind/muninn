import type { StreamProgressCallback } from "../ai/stream-parser.ts";

/** Reasoning a model wrote as text, which some servers send in pieces no parser sees whole. */
const LEADING_THINK_RE = /^\s*<think>[\s\S]*?(?:<\/think>|$)/;

/**
 * The text a turn has shown, for a turn that fails: every connector's progress
 * events pass here. Each tool call starts a new part, as it starts a new bubble
 * in the web chat. No reasoning, tool lines or intents. A turn that succeeds
 * stores its last part only, which is the connector's result.
 */
export class ShownText {
  #parts = [""];

  /** Reads the events on their way to `next`. */
  follow(next: StreamProgressCallback): StreamProgressCallback {
    const reader: StreamProgressCallback = (event) => {
      if (event.type === "text_delta" && !event.reasoning) this.#parts[this.#parts.length - 1] += event.text;
      else if (event.type === "tool_start") this.#parts.push("");
      else if (event.type === "text_resent") this.#drop(event.chars);
      next(event);
    };
    return Object.assign(reader, { textUnseen: next.textUnseen });
  }

  /** A tool call inside the broken message may have started a new part. */
  #drop(chars: number): void {
    for (let i = this.#parts.length - 1; i >= 0; i--) {
      const part = this.#parts[i]!;
      this.#parts[i] = part.slice(0, Math.max(0, part.length - chars));
      chars -= part.length;
    }
  }

  text(): string {
    return this.#parts.map((p) => p.replace(LEADING_THINK_RE, "").trim()).filter(Boolean).join("\n\n");
  }
}
