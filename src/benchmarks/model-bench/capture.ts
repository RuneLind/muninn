/**
 * What the runner reads from one `processMessage` turn, in memory: the tool
 * spans `attachToolSpans` adds (name, input, output), the connector call's
 * start and end, and, on Copilot, when the session was ready to send.
 *
 * Reading the trace rows back instead would tie the runner to the traces
 * table and to the span write landing in time; the Tracer passed to
 * `processMessage` sees every span as it is made.
 */

import type { CopilotClient, CopilotSession } from "@github/copilot-sdk";
import { Tracer } from "../../tracing/index.ts";
import type { CapturedToolCall } from "./measures.ts";

/** The span label `processMessage` wraps the connector call in. */
const CONNECTOR_SPAN = "claude";

export class SpanCapture {
  readonly toolCalls: CapturedToolCall[] = [];
  connectorStart: number | null = null;
  connectorEnd: number | null = null;
  sessionReady: number | null = null;

  onStart(label: string, now = performance.now()): void {
    if (label === CONNECTOR_SPAN) this.connectorStart = now;
  }

  onEnd(label: string, now = performance.now()): void {
    if (label === CONNECTOR_SPAN) this.connectorEnd = now;
  }

  onChildSpan(parentLabel: string, durationMs: number, attributes: Record<string, unknown> | undefined): void {
    if (parentLabel !== CONNECTOR_SPAN || typeof attributes?.toolName !== "string") return;
    this.toolCalls.push({
      name: attributes.toolName,
      ...(typeof attributes.input === "string" ? { input: attributes.input } : {}),
      ...(typeof attributes.output === "string" ? { output: attributes.output } : {}),
      durationMs,
    });
  }

  /**
   * Setup is request start to session ready (Copilot: model check, MCP
   * preflight, session creation and read-back); model time is the rest. On
   * openai-compat no session is made, so setup is 0 and all of it is model time.
   */
  timings(): { totalMs: number; setupMs: number; modelMs: number } {
    if (this.connectorStart === null || this.connectorEnd === null) return { totalMs: 0, setupMs: 0, modelMs: 0 };
    const totalMs = this.connectorEnd - this.connectorStart;
    const ready = this.sessionReady !== null && this.sessionReady >= this.connectorStart ? this.sessionReady : this.connectorStart;
    const setupMs = Math.min(totalMs, ready - this.connectorStart);
    return { totalMs, setupMs, modelMs: totalMs - setupMs };
  }
}

/** A Tracer that also hands every span to a {@link SpanCapture}; the trace is written as usual. */
export class CaptureTracer extends Tracer {
  constructor(
    readonly capture: SpanCapture,
    name: string,
    opts: ConstructorParameters<typeof Tracer>[1],
  ) {
    super(name, opts);
  }

  override start(label: string, attributes?: Record<string, unknown>): string {
    this.capture.onStart(label);
    return super.start(label, attributes);
  }

  override end(label: string, attributes?: Record<string, unknown>, status: "ok" | "error" = "ok"): number {
    this.capture.onEnd(label);
    return super.end(label, attributes, status);
  }

  override addChildSpan(
    parentLabel: string,
    name: string,
    durationMs: number,
    attributes?: Record<string, unknown>,
    startOffsetMs?: number,
  ): string {
    this.capture.onChildSpan(parentLabel, durationMs, attributes);
    return super.addChildSpan(parentLabel, name, durationMs, attributes, startOffsetMs);
  }
}

const INSTRUMENTED = Symbol("model-bench-instrumented");

/**
 * Mark the moment each Copilot session is ready to send: wraps the shared
 * client's `createSession` so the session it returns calls `onReady` when
 * `sendAndWait` starts, which is after `createCopilotSession`'s tool
 * read-back. The benchmark is its own process, so wrapping the singleton
 * touches nothing else. Idempotent.
 */
export function instrumentCopilotClient(client: CopilotClient, onReady: () => void): void {
  const c = client as CopilotClient & { [INSTRUMENTED]?: boolean };
  if (c[INSTRUMENTED]) return;
  c[INSTRUMENTED] = true;
  const create = client.createSession.bind(client);
  client.createSession = async (...args: Parameters<CopilotClient["createSession"]>): Promise<CopilotSession> => {
    const session = await create(...args);
    const send = session.sendAndWait.bind(session) as (...a: unknown[]) => ReturnType<CopilotSession["sendAndWait"]>;
    session.sendAndWait = ((...sendArgs: unknown[]) => {
      onReady();
      return send(...sendArgs);
    }) as CopilotSession["sendAndWait"];
    return session;
  };
}
