import { backendConnector, callHaikuWithFallback, type HaikuBackend } from "./haiku-direct.ts";
import { extractJson } from "../utils/json-extract.ts";
import { runTrackedExtraction } from "./extraction-tracker.ts";
import { agentStatus } from "../observability/agent-status.ts";
import { Tracer, type TraceContext } from "../tracing/index.ts";
import type { Logger } from "@logtape/logtape";
import type { ConnectorType } from "../bots/config.ts";

interface HaikuExtractionOptions<T> {
  /** Span name for tracing (e.g. "memory_extraction") */
  spanName: string;
  /** Source label for the Haiku call (e.g. "memory") */
  source: string;
  /** Entrypoint label for the Haiku call (e.g. "jarvis-memory") */
  entrypoint: string;
  /** The bot name */
  botName: string;
  /** The user ID */
  userId: string;
  /** The prompt to send to Haiku, or what makes it once the extraction has its slot. */
  prompt: string | (() => Promise<string>);
  /** Bot's main connector — fed into `resolveBackend()` for the connector-derived default. */
  connector?: ConnectorType;
  /** Per-bot override from `BotConfig.haikuBackend`. */
  haikuBackend?: HaikuBackend;
  /** Logger instance for error reporting */
  log: Logger;
  /** Optional trace context for parent span linking */
  traceContext?: TraceContext;
  /** Reads the raw reply in place of `extractJson`. A throw is a parse failure, and then neither the log
   *  nor the span holds the reply, which can repeat what the user wrote. */
  parse?: (raw: string) => T;
  /** Called with parsed result; return tracer finish attributes or void */
  onResult: (result: T, tracer?: Tracer) => Promise<void>;
}

/**
 * Shared fire-and-forget Haiku extraction pattern.
 * Handles: async wrapper with error logging, tracer setup,
 * callHaikuWithFallback + extractJson parsing, and error/parse-failure handling.
 *
 * Runs through {@link runTrackedExtraction} so the work is concurrency-bounded
 * and drained on shutdown. The per-extraction `.catch` here preserves the
 * span-specific error log; the tracker's own catch is a final safety net.
 * The promise settles when it is over, however it went, or was dropped.
 */
export function runHaikuExtraction<T>(opts: HaikuExtractionOptions<T>): Promise<void> {
  return new Promise((over) => {
    const taken = runTrackedExtraction(() =>
      doExtract(opts).catch((err) => {
        opts.log.error(`${opts.spanName} failed: {error}`, {
          botName: opts.botName,
          error: err instanceof Error ? err.message : String(err),
        });
      }).finally(over),
    );
    if (!taken) over();
  });
}

async function doExtract<T>(opts: HaikuExtractionOptions<T>): Promise<void> {
  // AgentRun registry mirror (/agents dashboard). Registered on entry, completed
  // in the `finally` wrapping the WHOLE body — doExtract has three exits (success
  // via onResult, the JSON parse-failure early `return`, and an onResult throw);
  // only a finally completes on all three, so the run never leaks (auto-clear only
  // fires on completeRequest). No meta is readable here (the tracer is a local and
  // only exists when traceContext is set) — extractor Recent comes from haiku_usage.
  const reqId = agentStatus.startRequest(opts.botName, "calling_claude", undefined, {
    kind: "extractor",
    name: `Extractor: ${opts.source}`,
  });
  try {
    let tracer: Tracer | undefined;
    if (opts.traceContext) {
      tracer = new Tracer(opts.spanName, {
        botName: opts.botName,
        userId: opts.userId,
        traceId: opts.traceContext.traceId,
        parentId: opts.traceContext.parentId,
      });
    }

    const haiku = await callHaikuWithFallback(typeof opts.prompt === "string" ? opts.prompt : await opts.prompt(), {
      source: opts.source,
      entrypoint: opts.entrypoint,
      // No botDir, no system: these are self-contained JSON format contracts that
      // call no tools. They used to run in `bots/<name>/` (persona + repo CLAUDE.md
      // by cwd) on the CLI backend only — the anthropic/copilot backends have always
      // run them persona-less, so dropping it makes the three backends agree.
      botName: opts.botName,
      connector: opts.connector,
      haikuBackend: opts.haikuBackend,
      // (a) The join: hand the tracer to the router so its trackUsage call ties
      // the haiku_usage row back to this extraction's trace (NULL without it —
      // the ~89% of rows the anthropic/copilot backends wrote before this fix).
      tracer,
    });

    // (b) Span attributes: callHaikuDirect / callHaikuViaCopilot return usage but
    // never write it onto a span, so this extractor's (childless) root span would
    // still carry no model/tokens after (a). Mirror the watcher runner's
    // onUsage → finish stamping: fold the call's usage into whatever attributes
    // the finish writes — onResult's success finish, the parse-failure finish, or
    // the onResult-throw error finish below — so a read off the root span's own
    // attributes surfaces the model + tokens.
    if (tracer) {
      const usageAttrs = {
        model: haiku.model,
        inputTokens: haiku.inputTokens,
        outputTokens: haiku.outputTokens,
        // The ACTUAL Haiku backend (cli/anthropic/copilot) as a `connector` attr,
        // so this extractor span stops rendering a model-only, blank-backend row
        // in the waterfall. Mapped through `backendConnector` into the connector
        // vocabulary (cli→"claude-cli") so it reads identically to a bot's own
        // `claude`/watcher spans — the traces-list `connectorLabel()` and the
        // waterfall `aiSpanLabel()` (via `backendDisplay`) both render
        // claude-cli→"Claude Code", anthropic→"Anthropic API", copilot→"Copilot SDK".
        //
        // SAFE against the /traces walk's connector collapse: these extractor
        // spans (memory_extraction/goal_detection/schedule_gate/schedule_detection) only ever
        // run as DIRECT children of a chat root (runExtractionPipelines is called
        // solely from message-processor with the chat tracer's context), sibling
        // to the chat's own `claude` span. That root is served by getRecentTraces'
        // `c` fast path (direct `claude` child wins), so a distinct extractor
        // connector can't flip the chat row to 'mixed'. Absent only if a fallback
        // path somehow left backend unset — then the span stays blank-backend, as
        // before, never fabricated.
        ...(haiku.backend ? { connector: backendConnector(haiku.backend) } : {}),
      };
      const baseFinish = tracer.finish.bind(tracer);
      tracer.finish = (status: "ok" | "error" = "ok", attributes?: Record<string, unknown>): void =>
        baseFinish(status, { ...usageAttrs, ...attributes });
    }

    let result: T;
    try {
      result = opts.parse ? opts.parse(haiku.result) : extractJson<T>(haiku.result);
    } catch {
      const raw = opts.parse ? `${haiku.result.length} characters` : haiku.result.slice(0, 300);
      opts.log.error(`${opts.spanName}: failed to parse result: {raw}`, { botName: opts.botName, raw });
      tracer?.finish("error", { error: "parse_failed", rawResult: raw });
      return;
    }

    try {
      await opts.onResult(result, tracer);
    } catch (err) {
      tracer?.finish("error", {
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  } finally {
    agentStatus.completeRequest(reqId, {});
  }
}
