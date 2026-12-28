export { escHtml, escAttr } from "./escape.ts";
export { fmtTokens } from "../../../utils/fmt-tokens.ts";
export {
  TOOL_INPUT_PRIORITY_KEYS,
  TOOL_INPUT_MAX_LENGTH,
  extractToolInputLabel,
  TOOL_NAME_PREFIX_RE,
  normalizeToolName,
} from "./tool-helpers.ts";
export {
  summarizeSearchTrace,
  collectionsFor,
  COLLECTION_PRIORITY,
  sortCollectionsByPriority,
} from "./search-helpers.ts";
export {
  abbreviateCollection,
  deriveSpanLabelHtml,
} from "./span-label.ts";

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** `#` is the number, `h1` and `d1` what one of them is called when it differs, and `dates` the locale of a date. The chat gives its own language's. */
const AGO: { now: string; m: string; h: string; d: string; h1?: string; d1?: string; dates?: string } = { now: "just now", m: "#m ago", h: "#h ago", d: "#d ago" };

export function timeAgo(ts: number, said = AGO): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return said.now;
  if (mins < 60) return said.m.replace("#", String(mins));
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return (hrs === 1 && said.h1 || said.h).replace("#", String(hrs));
  const days = Math.floor(hrs / 24);
  if (days < 30) return (days === 1 && said.d1 || said.d).replace("#", String(days));
  return new Date(ts).toLocaleDateString(said.dates);
}

export function deadlineText(ts: number | null | undefined): string {
  if (!ts) return "";
  const diff = ts - Date.now();
  const days = Math.floor(diff / 86400000);
  if (days < 0) return Math.abs(days) + "d overdue";
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow";
  return "in " + days + "d";
}

export function fmtMs(ms: number): string {
  return ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms";
}

/** The money rule lives in its own leaf module so the /wiki client bundle can
 *  import it without this barrel's trace/span/search helpers. */
export { fmtCost } from "./fmt-cost.ts";

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null) return "-";
  return fmtMs(ms);
}

interface ScheduleLike {
  scheduleIntervalMs?: number | null;
  scheduleHour?: number;
  scheduleMinute?: number;
  scheduleDays?: number[] | null;
}

export function formatSchedule(task: ScheduleLike): string {
  if (task.scheduleIntervalMs) {
    const mins = Math.round(task.scheduleIntervalMs / 60000);
    if (mins < 60) return "Every " + mins + "min";
    return "Every " + (mins / 60).toFixed(1) + "h";
  }
  const h = String(task.scheduleHour ?? 0).padStart(2, "0");
  const m = String(task.scheduleMinute ?? 0).padStart(2, "0");
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  let days = "";
  if (task.scheduleDays && task.scheduleDays.length < 7) {
    days = " on " + task.scheduleDays.map((d) => dayNames[d] ?? String(d)).join(", ");
  }
  return h + ":" + m + days;
}
