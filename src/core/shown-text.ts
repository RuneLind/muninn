import type { StreamProgressCallback } from "../ai/stream-parser.ts";

/** Reasoning a model wrote as text, which some servers send in pieces no parser sees whole. */
const LEADING_THINK_RE = /^\s*<think>[\s\S]*?(?:<\/think>|$)/;
const visible = (text: string): string => text.replace(LEADING_THINK_RE, "").trim();

/**
 * The text a failed turn keeps: that of every finished round, and that of the
 * last try with any text in the round that failed. A try another one replaced
 * leaves nothing. Every connector's progress events pass here. No reasoning,
 * tool lines, intents or subagents. A turn that succeeds stores its last round only, which
 * is the connector's result.
 */
export class ShownText {
  /** Finished text. Each tool call and each request starts a new part. */
  #parts = [""];
  /** What the current try has brought, and what an earlier one had when it broke. */
  #now = "";
  #broken = "";

  /** Reads the events on their way to `next`. */
  follow(next: StreamProgressCallback): StreamProgressCallback {
    const reader: StreamProgressCallback = (event) => {
      if ("subagent" in event) return next(event);
      if (event.type === "text_delta" && !event.reasoning) this.#now += event.text;
      else if (event.type === "text_whole") this.#finish(event.text);
      else if (event.type === "tool_start") this.#finish(this.#now, true);
      else if (event.type === "text_restart") {
        if (visible(this.#now)) this.#broken = this.#now;
        this.#now = "";
        this.#parts.push("");
      }
      next(event);
    };
    return Object.assign(reader, { textUnseen: next.textUnseen });
  }

  #finish(text: string, newPart = false): void {
    this.#parts[this.#parts.length - 1] += text;
    this.#now = this.#broken = "";
    if (newPart) this.#parts.push("");
  }

  text(): string {
    const last = this.#parts.at(-1)! + (visible(this.#now) ? this.#now : this.#broken);
    return [...this.#parts.slice(0, -1), last].map(visible).filter(Boolean).join("\n\n");
  }
}
