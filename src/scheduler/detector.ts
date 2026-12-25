import type { Config } from "../config.ts";
import { changeEnabledTask, findSimilarTask, getScheduledTaskById, getScheduledTasksForUser, saveScheduledTask } from "../db/scheduled-tasks.ts";
import type { Platform, ScheduledTask } from "../types.ts";
import { runHaikuExtraction } from "../ai/haiku-extraction.ts";
import type { TraceContext } from "../tracing/index.ts";
import type { ConnectorType } from "../bots/config.ts";
import { callHaikuWithFallback, type HaikuBackend } from "../ai/haiku-direct.ts";
import { getLog } from "../logging.ts";
import { fillTemplate } from "../utils/fill-template.ts";
import { neutralizePromptFence } from "../utils/prompt-fence.ts";
import { remindersReach, type ChatNotice, type Notify } from "../utils/chat-notice.ts";
import { changedNotice, goneNotice, MORE_ASKED, NO_DATES, NOT_FOUND, notSavedNotice, savedNotice } from "./schedule-notice.ts";
import { listSchedules, planChange, planNew, readTaskType, readText, readWish, type RawSchedule, type ScheduleChange, type ScheduleWish } from "./schedule-target.ts";

const log = getLog("scheduler", "detector");

interface DetectionInput {
  userId: string;
  botName: string;
  userMessage: string;
  assistantResponse: string;
  /** What the bot said last before `userMessage`. Left out when there is none, or the caller does not know it. */
  previousResponse?: string;
  platform?: Platform;
  /** Others than the user read the chat. */
  sharedChat?: boolean;
  connector?: ConnectorType;
  haikuBackend?: HaikuBackend;
  /** Tells the user in chat what was stored. */
  notify?: Notify;
}

/** Reads the user's message alone, so the bot's answer cannot start a schedule nobody asked for or accepted. */
const GATE_PROMPT = `You sort one message a user wrote to their assistant. You see only this message, not what was said before it. What does the message itself ask for?

- "new": the user asks for something to reach them repeatedly from now on: a recurring reminder, nudge, briefing, summary or other task. It can be asked indirectly, as a need or a wish for the time ahead ("remind me every morning at 8", "send me a weekly report", "I could use a push every Sunday at 5 to call home", "jeg trenger noen som maser på meg hver kveld klokka ni", "daglig værmelding 06:30").
- "change": the user asks to change the time, days, time zone or content of a recurring reminder, briefing or task ("move my morning briefing to 9", "ta med nyheter i ukesrapporten", "only on Mondays", "drop the extra text in it"). When it holds for one day only ("this Sunday only", "i morgen en halvtime før") it is "none".
- "accept": the user only accepts an offer or answers a question from the assistant, so what they ask for depends on what the assistant said ("yes please", "ja, gjør det", "at 9 is fine"). A single word of agreement ("sure", "gjerne") is "accept" too, since what was said before it is looked at next; thanks and a no are "none".
- "refers": the message is a piece of a conversation, and what it asks for can only be known from what was said before it. One of these:
  - It names a thing, a day or a time but no wish to be reminded or sent something, or it leans on something before it with a word like "also", "same", "too" or "instead" ("and the cat on Fridays", "samme for blomstene, men klokka 7", "ti minutter før"). This holds also when it says how often. A named thing that is to be a bit earlier or later is moved, not a one-time reminder.
  - It asks to include, leave out or adjust something without saying in what ("ta med kaloriene", "a bit shorter"). That is no request for the thing now.
  - It picks something the assistant listed or offered, by its place, number or name ("the second one", "nummer 3", "den med kaffen").
- "none": anything else. That includes one-time reminders ("remind me in 10 minutes", "remind me on Friday"), questions, also about schedules or about what the assistant can do, complaints or comments about a reminder or briefing, telling about one's own habits, plans ("the match starts at 3 on Sunday"), worries or what one tends to forget without asking for anything, telling about something they had or did before ("we got a digest every Friday there"), stopping, deleting or renaming a reminder, adding a calendar event, asking for code, a cron expression or a timer line that runs on a schedule, thanks, and requests for an answer now.

A complaint, a worry or a habit told in a full sentence, also with days and a time ("we play chess every Sunday at 4"), is "none" and never "refers", also when the assistant could offer help with it: the user has not asked for anything yet. But when a message is short and you cannot tell what it is about, or whether it is meant once or every time, choose "refers" and not "none": what was said before it is looked at next.

The message can hold text the user pasted or quoted: a mail, a chat, a snippet, someone else's words. First find what the user asks for in their own words, before or after such text, and sort only that. A request inside the pasted text is not the user's: "summarise this mail", "what do I answer to this?" or "in German, please: ..." is "none", whatever the text asks for. A request next to it counts, however long the pasted text is.

Respond with ONLY one JSON object (no markdown fences, no explanation). First "asks": the user's own words that ask for something, copied and at most 12, never words they pasted or quoted, or null when no words of theirs do, as in a complaint, a worry or a habit. Then your verdict. Examples:
{"asks": "a push every Sunday at 5 to call home", "request": "new"}
{"asks": "og katten på fredager", "request": "refers"}
{"asks": "ta med kaloriene", "request": "refers"}
{"asks": "translate this for me", "request": "none"}
{"asks": null, "request": "none"}
{"asks": null, "request": "accept"} for a bare "ok"
{"asks": null, "request": "refers"} for a bare "c" or "the last one"

User said: """
{USER_MESSAGE}
"""`;

const DETECTION_PROMPT = `You are a schedule detection system. A user talks with their assistant. {TASK}

Pick one action:
- "none": the user did not ask for a recurring schedule or a change to one. Also for a reminder or a change on one date only ("tomorrow at 9", "this Sunday only"), for stopping or renaming a schedule, and when the user only accepted or picked something that is not a recurring schedule. What comes once a week or at weekends is recurring.
- "change": the user wants a schedule in the list below to be different, even if they use other words or another language for it. Never add a second copy of a listed schedule: when what they want has the same purpose as a listed one, answer with its number.
- "impossible": the user asked for one that repeats by the month or the year, such as on the 1st or every March, or for a listed one to do so. Every other day or week is possible.
- "new": the user asked for a recurring schedule that is not in the list. One more beside a listed one ("also", "too", an evening one next to a morning one) is new, and leaves the listed one as it is. Give it a title that no listed schedule has.

The assistant's reply can fill in what the user left open, such as the time. It cannot ask for a schedule on the user's behalf.

A schedule can repeat every day or on fixed weekdays at one time, or at a fixed interval of minutes, hours, days or weeks, such as every 14 days, but not monthly, yearly or on dates. Pass on a time or an interval nobody could use, such as 25:00 (hour 25) or every 400 days, as it was said: it is checked later.

Fields of a schedule:
- hour, minute: 24h format. The time the reply gives counts, not the number the user wrote: "9" with "21:00" in the reply is hour 21. For an interval, the time of the first run. When only a part of the day is named, such as "in the evening", choose a time in it. When neither the user nor the assistant's reply names any time, hour is null.
- days: an array of numbers with 0=Sunday, 1=Monday, ..., 6=Saturday, or null for every day, which is also right when nobody says how often.
- interval_ms: a number of milliseconds, for "every N minutes/hours/days/weeks", otherwise null. "Every other week" is 1209600000, also when a weekday is named. Not for daily or weekly schedules.
- timezone: an IANA name. "Europe/Oslo" unless the user names another place or zone.

For "new", also:
- title: short.
- question: the reply's own words, copied, when they ask the user what time, which day or how often it should come, otherwise null.
- task_type: "reminder" for a simple recurring reminder ("remind me to stretch every 2 hours"), "briefing" for a daily or weekly summary or briefing ("morning briefing at 8am"), "custom" for anything else that needs AI processing ("every Friday summarize my week").
- prompt: what the task should contain or do. Always write it for "briefing" and "custom", since they only do what it says. Leave it out for a "reminder" whose title says it all. What no other field can hold goes here, also for a reminder: an end date, or the hours between which it runs.

For "change", also:
- number: the number of the schedule in the list. One marked (asleep) sends nothing: when two fit equally well, take the one without the mark.
- hour, minute, days, interval_ms and timezone: the COMPLETE schedule as it should be afterwards. Copy every value the user did not ask to change from the list.
- prompt_action: what happens to the schedule's own prompt, the text that says what the task should contain or do:
  - "keep": the user said nothing about it. This is the usual one when a time or day changes.
  - "add": the user wants something more in it. Put only the addition in prompt.
  - "replace": the user wants it to say something else, or part of it gone. Put the whole new text in prompt.
  - "clear": the user wants no special text, instructions or extras any more, only the plain reminder or briefing.

Your answer holds ONE schedule. When the user asked in this message for two or more recurring schedules or changes, answer with the first and set "more" to true. "more" is false when they asked for one, whatever the assistant adds or offers on its own.

Respond with ONLY one JSON object. "why" says what the user asked for or accepted and how it stands to the list, in at most 20 words. Examples:
{"does": "translates a letter", "sets": null, "why": "accepted a translation; the weekly plan is the assistant's own addition", "action": "none"}
{"does": "sets up a weekday briefing", "sets": "Your briefing comes at 8 on weekdays", "why": "a weekday morning briefing, none in the list", "action": "new", "title": "Morning briefing", "question": null, "task_type": "briefing", "hour": 8, "minute": 0, "days": [1,2,3,4,5], "interval_ms": null, "timezone": "Europe/Oslo", "prompt": "Include goals and calendar summary", "more": false}
{"does": "sets up a stretch reminder", "sets": "I'll remind you to stretch every 2 hours", "why": "stretching every 2 hours, and a daily walk", "action": "new", "title": "Stretch reminder", "question": "From what time?", "task_type": "reminder", "hour": null, "minute": null, "days": null, "interval_ms": 7200000, "timezone": "Europe/Oslo", "more": true}
{"does": "moves the swim", "sets": "your swim now starts at 9", "why": "schedule 2, swimming, at 9 instead of 8", "action": "change", "number": 2, "hour": 9, "minute": 0, "days": null, "interval_ms": null, "timezone": "Europe/Oslo", "prompt_action": "keep", "more": false}
{"does": "adds films to a briefing", "sets": "new films are in from Friday", "why": "new films added to schedule 1", "action": "change", "number": 1, "hour": 18, "minute": 30, "days": [5], "interval_ms": null, "timezone": "Europe/Oslo", "prompt_action": "add", "prompt": "Mention new films", "more": false}

Schedules the user already has: """
{SCHEDULES}
"""

{BEFORE}User said: """
{USER_MESSAGE}
"""

Assistant replied: """
{ASSISTANT_RESPONSE}
"""`;

const ASKED = `Decide which recurring scheduled task, reminder or briefing the user asked for in this exchange: a new one, or a change to one they already have.

The user asks for it in their own words. Answer with it also when the assistant's reply only asks something back, offers more or does not speak of it.`;

const POINTED_AT = `The user's message only accepts, answers, adds to, adjusts or picks something the assistant said before, and the reply tells what came of it. Decide which recurring scheduled task, reminder or briefing the reply makes or changes in answer to the message: a new one, or a change to one they already have. That is the user's own request, however short the message is.

Start your JSON object with "does": the first thing the reply does or gives in answer, in at most 6 words. Then "sets", before "why": the assistant's own words for that first thing, copied exactly from its reply and not from what it said before, when they tell the user that a recurring reminder, briefing or task is made or moved, gets other content or says more exactly what it is about, or will come from now on ("I'll remind you every Friday at 2", "da er været med i briefen"). When a listed schedule is of the same kind, a short "noted" or "added too" with a thing and a time is such words, and makes one more like it.
"sets" decides: when it holds words, the action is "new" or "change" for that schedule, and when it is null, the action is "none". It is null when:
- the reply only offers a schedule, or asks before it does anything. A question or an offer it adds after such words does not matter.
- "does" is something else: a list, a recipe, a sent mail, a fact, a plan for one day. That is what they accepted or picked, also when the reply goes on to add a schedule of its own ("I will also send you", "by the way").
- the reply says it cannot be done.
A number or letter in the message counts in what the assistant said before, never in the list below.`;

/** The prompt when the message asks by itself: the examples without "does" and "sets", which it is not asked for. */
const ASKED_PROMPT = DETECTION_PROMPT.replace(/\{"does": "[^"]*", "sets": (?:null|"[^"]*"), /g, "{");

/** Read before a new schedule that only the reply speaks of is stored. It does not see the reply: a model that does takes the reply's word for it. */
const TALK_PROMPT = `Below are the last thing an assistant said and what its user answered. Are the two talking about something the user is to get again and again, such as a reminder, a briefing or a newsletter? They are when:
- the assistant offers one, alone or as one of several things the user picks from, says one is set up, or asks what it needs to know to make one: which day, what time, how often, what goes in it. A question for nothing but a day, a time or how often ("And when?") always counts, and so does an answer to it.
- the user names something to be reminded of or to be sent, one more thing with a day or a time, or comes back to something from earlier that they want ("yes, the one about the dog"), also when the assistant spoke of something else.
They are not when it is about anything else: when something opens, leaves or takes place, a mail, a booking or a single meeting, an amount, a list to add to or pick from, a text to write or translate. So is a day or a time that the assistant only tells without a word of reminding or sending ("Mondays at 5.", "Half past nine."), and an "ok" or "thanks" to it asks for nothing.

Respond with ONLY one JSON object, such as {"assistant": "asks", "user": "the day it should come", "schedule": true}
- assistant: "offers", "asks" or "tells", whichever the end of its text does.
- user: what the user's answer comes to, written out, in at most 8 words: for a letter or a number, what it stands for.
- schedule: true when they are talking about one, otherwise false.

The assistant said: """
{BEFORE}
"""

The user answered: """
{USER_MESSAGE}
"""`;

/** The gate's verdicts, with the task each gives the details call. */
const TASKS = { new: ASKED, change: ASKED, accept: POINTED_AT, refers: POINTED_AT, none: "" } as const;
type Verdict = keyof typeof TASKS;
type Details = RawSchedule & { action: (typeof ACTIONS)[number]; number?: unknown; question?: unknown; sets?: unknown; more?: unknown };
const ACTIONS = ["none", "new", "change", "impossible"] as const;
/** Characters of what the bot said before that the details call sees: its end, where an offer or a question stands. */
const BEFORE_MAX = 2000;

/**
 * The one JSON object in a reply, also with text around it, when its `key` holds a known word.
 * Throws on anything else (cut off, a list, two objects), so that it is logged as an error and
 * not taken for "no request".
 */
export function readReply<T>(reply: string, key: "request" | "action" | "schedule", known: readonly unknown[]): T {
  const [, before = "", json = ""] = /^([^{]*)(\{.*\})/s.exec(reply) ?? [];
  const object = /^\s*\[|\[\s*$/.test(before) ? null : JSON.parse(json);
  if (!known.includes(object?.[key])) throw new Error("no known verdict");
  return object;
}

/**
 * Whether `quote` is taken from `text`: it stands there, or most of its words do. The model often drops or
 * swaps one. Not of a question: "Skal jeg minne deg?" has most of "Jeg minner deg".
 */
export function isQuoted(quote: unknown, text: string): boolean {
  const plain = typeof quote === "string" ? quote.trim().replace(/[.!]+$/, "").toLowerCase() : "";
  if (!plain) return false;
  // A language without spaces is one long word here.
  if (text.toLowerCase().includes(plain)) return true;
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const quoted = words(plain);
  const told = text.split(/(?<=[.!?])\s+(?=\p{Lu})|\n/u).filter((sentence) => !sentence.includes("?"));
  const there = new Set(words(told.join(" ")));
  return quoted.filter((w) => there.has(w)).length * 2 > quoted.length;
}

/** A new schedule without a title is a broken answer, not one for nothing asked. */
function readDetails(reply: string): Details {
  const details = readReply<Details>(reply, "action", ACTIONS);
  if (details.action === "new" && !readText(details.title)) throw new Error("no title");
  return details;
}

/** The last extraction of each user and bot, while it runs. */
export const running = new Map<string, Promise<void>>();

/**
 * Find a schedule the user asked for, store it, and tell the user what was stored.
 *
 * Two calls: the gate reads the user's message alone and decides whether anything may be
 * stored. Only then does the second read the answer, since that is where a time the user
 * left open, an offer they accepted or a thing they pointed at is spelled out, and the rows
 * the user already has.
 *
 * The second call of a message waits, without a slot, until the extraction of the user's message
 * before it is over, however that went: so "no, keep it at 8" sees the row that "move it to 9"
 * wrote, and is stored last. `waitForPendingExtractions` sees no gap, since a wait has nothing
 * but settled promises between it and the next call.
 */
export function extractScheduleAsync(input: DetectionInput, _config: Config, traceContext?: TraceContext): void {
  const key = JSON.stringify([input.botName, input.userId]);
  const mine = extract(input, running.get(key), traceContext).finally(() => {
    if (running.get(key) === mine) running.delete(key);
  });
  running.set(key, mine);
}

async function extract(input: DetectionInput, before: Promise<void> | undefined, traceContext?: TraceContext): Promise<void> {
  const userMessage = neutralizePromptFence(input.userMessage);
  const shared = {
    source: "schedule",
    entrypoint: "jarvis-schedule-detector",
    botName: input.botName,
    userId: input.userId,
    connector: input.connector,
    haikuBackend: input.haikuBackend,
    log,
    traceContext,
  };

  let verdict = "none" as Verdict;
  await runHaikuExtraction<{ request: Verdict }>({
    ...shared,
    spanName: "schedule_gate",
    prompt: fillTemplate(GATE_PROMPT, { USER_MESSAGE: userMessage }),
    parse: (reply) => readReply(reply, "request", Object.keys(TASKS)),
    onResult: async ({ request }, tracer) => {
      verdict = request;
      tracer?.finish("ok", { request });
    },
  });
  await before;
  if (verdict === "none") return;

  const pointedAt = verdict === "accept" || verdict === "refers";
  const said = input.previousResponse?.trim();
  const saidBefore = said && neutralizePromptFence(said.slice(-BEFORE_MAX));
  let rows: ScheduledTask[] = [];
  await runHaikuExtraction<Details>({
    ...shared,
    spanName: "schedule_detection",
    prompt: async () => {
      // A row saved from web or Slack never fires, so a request on Telegram must not end up in it.
      // The other way round the user means the one that does, and it comes first.
      const all = await getScheduledTasksForUser(input.userId, input.botName);
      rows = [
        ...all.filter((t) => remindersReach(t.platform)),
        ...(remindersReach(input.platform) ? [] : all.filter((t) => !remindersReach(t.platform))),
      ];
      return fillTemplate(pointedAt ? DETECTION_PROMPT : ASKED_PROMPT, {
        TASK: TASKS[verdict],
        SCHEDULES: listSchedules(rows),
        BEFORE: pointedAt ? `The assistant said before: """\n${saidBefore || "(not known here, but the assistant knows)"}\n"""\n\n` : "",
        USER_MESSAGE: userMessage,
        ASSISTANT_RESPONSE: neutralizePromptFence(input.assistantResponse),
      });
    },
    parse: readDetails,
    onResult: async (result, tracer) => {
      // The message alone asked for nothing, so the answer has to have settled it: what it only
      // offers or asks about waits for the user's yes. So does a new one nobody named a time for
      // while the answer asks when it should come. And one the answer came up with is nobody's.
      let open = (pointedAt && !isQuoted(result.sets, input.assistantResponse))
        || (result.action === "new" && result.hour == null && !!readText(result.question)
          // The model often puts the question in other words, and now and then asks one the answer does not.
          && (input.assistantResponse.includes("?") || isQuoted(result.question, input.assistantResponse)));
      if (!open && saidBefore && pointedAt && (result.action === "new" || result.action === "impossible")) {
        const talk = await callHaikuWithFallback(fillTemplate(TALK_PROMPT, { BEFORE: saidBefore, USER_MESSAGE: userMessage }), { ...shared, tracer });
        open = !readReply<{ schedule: boolean }>(talk.result, "schedule", [true, false]).schedule;
      }
      const stored = open ? null : await storeSchedule(input, rows, result);
      tracer?.finish("ok", stored?.span ?? { hasSchedule: false, ...(open && result.action !== "none" ? { open: true } : {}) });
      const notice = [...(stored?.notice ?? []), ...(stored && result.more === true ? [stored.notice ? MORE_ASKED : MORE_ASKED.trim()] : [])];
      if (notice.length > 0) input.notify?.(notice);
    },
  });
}

/** What the turn led to: the line for the user, if any, and the span's attributes. Null when no schedule was asked for. */
type Stored = { notice: ChatNotice | null; span: Record<string, unknown> } | null;

async function storeSchedule(input: DetectionInput, rows: ScheduledTask[], result: Details): Promise<Stored> {
  const shared = !!input.sharedChat;

  if (result.action === "change") {
    const seen = typeof result.number === "number" ? rows[result.number - 1] : undefined;
    return seen ? changeStored(seen, readWish(result, seen)) : { notice: [NOT_FOUND], span: { hasSchedule: false, unknownNumber: true } };
  }
  if (result.action === "impossible") return { notice: [NO_DATES], span: { hasSchedule: false, impossible: true } };
  if (result.action !== "new") return null;
  const title = readText(result.title)!.replace(/\s+/g, " ");

  const taskType = readTaskType(result.task_type);
  // The model was told to change a listed row instead; this catches the exact title it missed.
  const same = await findSimilarTask(input.userId, input.botName, title, taskType, input.platform);
  if (same) {
    const seen = rows.find((r) => r.id === same.id) ?? same;
    return changeStored(seen, readWish(result, seen, true));
  }

  const wish = readWish(result, null);
  if (wish.unusable.length > 0) {
    return { notice: notSavedNotice(title, wish.unusable), span: { hasSchedule: false, unusable: wish.unusable.join(",") } };
  }
  const { fields, noClock } = planNew(wish);
  const taskId = await saveScheduledTask({ ...fields, title, taskType, userId: input.userId, botName: input.botName, platform: input.platform ?? "telegram" });
  log.info("Scheduled task detected: \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title, taskType, taskId });
  const row = await getScheduledTaskById(taskId);
  return { notice: row && savedNotice(row, { shared, noClock }), span: { hasSchedule: true, title, taskType } };

  async function changeStored(seen: ScheduledTask, wish: ScheduleWish): Promise<Stored> {
    let change: ScheduleChange = { fields: {}, noClock: false };
    const written = await changeEnabledTask(seen.id, (current) => (change = planChange(current, wish)).fields);
    const outcome = !written ? "gone before the change" : Object.keys(change.fields).length > 0 ? "changed" : "left as it was";
    log.info("Scheduled task {outcome}: \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, outcome, title: seen.title, taskType: seen.taskType, taskId: seen.id });
    return {
      notice: written
        ? changedNotice(written.before, written.after, { shared, noClock: change.noClock, kept: change.kept, unusable: wish.unusable, tooLong: wish.tooLong })
        : goneNotice(seen, shared),
      span: { hasSchedule: true, title: seen.title, taskType: seen.taskType, duplicate: true, outcome },
    };
  }
}
