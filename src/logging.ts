import { configure, getLogger, type LogRecord, type Sink } from "@logtape/logtape";
import { getTimeRotatingFileSink } from "@logtape/file";

/**
 * Create a logger for a subsystem.
 *
 *   const log = getLog("ai", "executor");  // category: ["muninn", "ai", "executor"]
 *
 * Unconfigured loggers (e.g. in tests) are silent no-ops — no setupLogging() needed.
 */
export function getLog(...path: string[]) {
  return getLogger(["muninn", ...path]);
}

// ── ANSI colors ──────────────────────────────────────────────────────────────

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";

const LEVEL_STYLES: Record<string, { label: string; color: string }> = {
  debug: { label: "DEBUG", color: "\x1b[36m" },    // cyan
  info:  { label: "INFO ", color: "\x1b[32m" },    // green
  warning: { label: "WARN ", color: "\x1b[33m" },  // yellow
  error: { label: "ERROR", color: "\x1b[31m" },    // red
  fatal: { label: "FATAL", color: "\x1b[35m" },    // magenta
};

// ── Console sink ─────────────────────────────────────────────────────────────

function formatMessage(record: LogRecord): string {
  const parts: string[] = [];
  for (const piece of record.message) {
    parts.push(String(piece));
  }
  return parts.join("");
}

function consoleSink(record: LogRecord): void {
  const style = LEVEL_STYLES[record.level] ?? { label: record.level.toUpperCase().padEnd(5), color: "" };

  // Category path: skip "muninn" prefix, join rest with "/"
  const cat = record.category.slice(1); // drop "muninn"
  const catStr = cat.length > 0 ? cat.join("/") : "root";

  // If botName is in properties, prepend as [jarvis]
  const botName = record.properties.botName as string | undefined;
  const botPrefix = botName ? `${DIM}[${botName}]${RESET} ` : "";

  const msg = formatMessage(record);

  const line = `${style.color}${style.label}${RESET} ${botPrefix}${BOLD}[${catStr}]${RESET} ${msg}`;

  if (record.level === "error" || record.level === "fatal") {
    console.error(line);
  } else if (record.level === "warning") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

// ── JSON console sink (the nais profile) ─────────────────────────────────────
// Not LogTape's `getJsonLinesFormatter`: it throws on a circular field, quotes
// the strings inside a message, and its `flatten` lets a field named `message`
// replace the message. Kept in this file: the Docker build runs it alone.

/** The line's own keys; a field with one of these names is written as `field_<name>`. */
const JSON_LINE_KEYS = new Set(["@timestamp", "level", "category", "message"]);

/** A copy `JSON.stringify` cannot fail on. `parents` is the path to the value, so a shared object is not a loop. */
function jsonSafe(value: unknown, parents: readonly object[] = []): unknown {
  if (typeof value === "bigint" || typeof value === "symbol" || typeof value === "function") return String(value);
  if (typeof value !== "object" || value === null) return value;
  if (parents.includes(value)) return "[Circular]";
  const path = [...parents, value];
  try {
    if ("toJSON" in value && typeof value.toJSON === "function") return jsonSafe(value.toJSON(), path);
    if (Array.isArray(value)) return value.map((v) => jsonSafe(v, path));
    const out: Record<string, unknown> = {};
    if (value instanceof Error) {
      // Own but not enumerable, so `Object.entries` below misses them.
      out.name = value.name;
      out.message = value.message;
      out.stack = value.stack;
      if (value.cause !== undefined) out.cause = jsonSafe(value.cause, path);
    }
    for (const [key, v] of Object.entries(value)) out[key] = jsonSafe(v, path);
    return out;
  } catch {
    return "[Unserializable]";
  }
}

function jsonConsoleSink(record: LogRecord): void {
  const obj: Record<string, unknown> = {
    "@timestamp": new Date(record.timestamp).toISOString(),
    // The level names nais recommends (doc.nais.io, Logging).
    level: record.level === "warning" ? "WARN" : record.level.toUpperCase(),
    category: record.category.slice(record.category[0] === "muninn" ? 1 : 0).join("/") || "root",
    message: formatMessage(record),
  };
  for (const [key, value] of Object.entries(record.properties)) {
    obj[JSON_LINE_KEYS.has(key) ? `field_${key}` : key] = jsonSafe(value);
  }
  // JSON leaves these three line separators unescaped, and some readers split on them.
  const line = JSON.stringify(obj).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  // Never `console.error`: with FORCE_COLOR, Bun 1.3.10 wraps its line in colour
  // codes, which no JSON reader takes. `console.warn` is stderr too, and plain.
  if (record.level === "warning" || record.level === "error" || record.level === "fatal") console.warn(line);
  else console.log(line);
}

// ── JSONL file sink ──────────────────────────────────────────────────────────

function jsonlFormatter(record: LogRecord): string {
  const obj: Record<string, unknown> = {
    ts: new Date(record.timestamp).toISOString(),
    level: record.level,
    category: record.category.slice(1).join("/"),
    message: formatMessage(record),
  };

  // Spread all structured properties (botName, userId, etc.)
  for (const [key, value] of Object.entries(record.properties)) {
    if (value !== undefined) {
      obj[key] = value;
    }
  }

  return JSON.stringify(obj) + "\n";
}

// ── Setup ────────────────────────────────────────────────────────────────────

let configured = false;

/** `jsonConsole`: one JSON object per console line instead of coloured text. */
export async function setupLogging(logDir: string = "./logs", opts: { jsonConsole?: boolean } = {}): Promise<void> {
  if (configured) return;
  configured = true;

  const sinks: Record<string, Sink> = {
    console: opts.jsonConsole ? jsonConsoleSink : consoleSink,
  };

  // File sink — skip in test environments or when LOG_DIR is explicitly "none"
  if (logDir !== "none") {
    sinks.file = getTimeRotatingFileSink({
      directory: logDir,
      interval: "daily",
      maxAgeMs: 7 * 24 * 3600_000, // 7-day retention
      formatter: jsonlFormatter,
    });
  }

  await configure({
    sinks,
    loggers: [
      {
        category: ["muninn"],
        sinks: Object.keys(sinks),
        lowestLevel: "info",
      },
      {
        category: ["logtape"],
        sinks: ["console"],
        lowestLevel: "warning",
      },
    ],
  });
}
