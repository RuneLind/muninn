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

/**
 * Field names that hold a person's name or address, compared in lower case with
 * letters only. The nais console is a shared log, so they are left out here, for
 * every log call; `userId` stays. A name under any other field name gets through.
 */
const PERSON_FIELD = /(?:(?<!bot)user|display|full|first|middle|last|given|family|real|sur|nick)name$|email(?:address)?$|^mail$|upn$|principalname$/;
const isPersonField = (key: unknown) => typeof key === "string" && PERSON_FIELD.test(key.toLowerCase().replace(/[^a-z]/g, ""));

/** `formatMessage` with the placeholders that name a person filled with `[person]`. */
function formatMessageWithoutNames(record: LogRecord): string {
  const message = [...record.message];
  if (typeof record.rawMessage === "string") {
    // The values are every second piece, in the order of the placeholders; `{{` is an escaped brace.
    // Nothing is read after the last `}`: from there each `{` would be looked up to the end.
    const text = record.rawMessage.slice(0, record.rawMessage.lastIndexOf("}") + 1);
    const paths = [...text.matchAll(/\{\{|\{([^}]*)\}/g)].flatMap((m) => m[1] ?? []);
    for (const [i, path] of paths.entries()) if (isPersonField(path)) message[2 * i + 1] = "[person]";
  }
  return formatMessage({ ...record, message });
}

/** The most one field may hold: values in all, and characters in one text. */
const MAX_VALUES = 1_000;
const MAX_TEXT = 10_000;
const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}[${s.length - MAX_TEXT} more characters]` : s);

/** A copy `JSON.stringify` cannot fail on. `room` is shared by one field; `parents` is the path to the value, so a shared object is not a loop. */
function jsonSafe(value: unknown, room = { values: MAX_VALUES }, parents: readonly object[] = []): unknown {
  room.values--;
  if (typeof value === "string" || typeof value === "bigint") return clip(String(value));
  if (typeof value !== "object" || value === null) return value;
  if (parents.includes(value)) return "[Circular]";
  const copy = (v: unknown) => jsonSafe(v, room, [...parents, value]);
  const list = (items: readonly unknown[]) => {
    const out: unknown[] = [];
    for (const v of items) {
      if (room.values <= 0) return [...out, `[${items.length - out.length} more]`];
      out.push(copy(v));
    }
    return out;
  };
  try {
    if ("toJSON" in value && typeof value.toJSON === "function") return copy(value.toJSON());
    if (Array.isArray(value)) return list(value);
    if (value instanceof Set) return list([...value]);
    // Pairs, not an object: a key may be anything.
    if (value instanceof Map) return list([...value].filter(([key]) => !isPersonField(key)));
    if (value instanceof RegExp) return clip(String(value));
    const keys = new Set(Object.keys(value));
    // An error's own parts are not enumerable.
    if (value instanceof Error) for (const key of ["name", "message", "stack", "cause", "errors"]) if (key in value) keys.add(key);
    // No prototype: on an ordinary object a key named `__proto__` sets the prototype.
    const out: Record<string, unknown> = Object.create(null);
    let left = keys.size;
    for (const key of keys) {
      if (room.values <= 0) {
        out["[more]"] = left;
        break;
      }
      left--;
      if (isPersonField(key)) continue;
      try {
        out[clip(key)] = copy((value as Record<string, unknown>)[key]);
      } catch {
        out[clip(key)] = "[Unserializable]"; // a getter that throws
      }
    }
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
    message: formatMessageWithoutNames(record),
  };
  for (const [key, value] of Object.entries(record.properties)) {
    if (!isPersonField(key)) obj[JSON_LINE_KEYS.has(key) ? `field_${key}` : key] = jsonSafe(value);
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
      // Each line is written at once: LogTape writes a held line only when a later one comes,
      // so `/logs` lagged, and a killed process lost its last lines.
      bufferSize: 0,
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
