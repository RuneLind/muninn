import type { ScheduledTask } from "../types.ts";
import { toPromptLine } from "../utils/prompt-fence.ts";

type ScheduleFields = Pick<ScheduledTask, "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs">;

/** "daily at 08:00", "Mon, Fri at 08:00" or "every 2h". */
export function describeSchedule(t: ScheduleFields): string {
  if (t.scheduleIntervalMs) {
    const hours = t.scheduleIntervalMs / 3_600_000;
    return hours >= 1 ? `every ${hours}h` : `every ${t.scheduleIntervalMs / 60_000}min`;
  }
  const time = `${String(t.scheduleHour).padStart(2, "0")}:${String(t.scheduleMinute).padStart(2, "0")}`;
  if (t.scheduleDays && t.scheduleDays.length > 0 && t.scheduleDays.length < 7) {
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return `${t.scheduleDays.map((d) => dayNames[d]).join(", ")} at ${time}`;
  }
  return `daily at ${time}`;
}

export interface ScheduleNotice extends ScheduleFields {
  kind: "saved" | "changed";
  title: string;
  timezone: string;
  /** The stored instruction: on a change, only when it is the part that changed. */
  prompt?: string | null;
}

/** The line the user gets in chat when a schedule was saved or changed. Add further sentences here. */
export function scheduleNotice(n: ScheduleNotice): string {
  const zone = n.timezone === "Europe/Oslo" || n.scheduleIntervalMs ? "" : ` (${n.timezone})`;
  const sentences = [`Schedule ${n.kind}: "${toPromptLine(n.title)}", ${n.kind === "changed" ? "now " : ""}${describeSchedule(n)}${zone}.`];
  if (n.prompt) sentences.push(`Instruction: "${toPromptLine(n.prompt)}"`);
  return sentences.join(" ");
}

/** Sent when the user agreed to a schedule only the bot had spelled out: nothing is taken from the bot's answer. */
export const SCHEDULE_NOT_SAVED_NOTICE =
  'No recurring schedule was saved or changed, because it has to be in your own message. Write what and when in one message, for example: "Remind me every weekday at 8 to check my calendar."';
