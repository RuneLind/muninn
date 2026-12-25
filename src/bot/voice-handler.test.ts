/**
 * Span status on the Telegram voice path's failure sites (arch review 2026-10
 * finding 54): a failed step's span ends "error", so /traces renders it red
 * instead of green. A download or STT failure also ends the root as error; a
 * TTS or send failure is caught after the text reply went out, so the root
 * finishes ok with one red child.
 *
 * Uses mock.module, so this file runs in its own `bun test` link in every
 * chain (`src/test/mock-isolation.test.ts`).
 */

import { test, expect, mock, spyOn, beforeEach, afterAll } from "bun:test";

type EndCall = { label: string; status: "ok" | "error" };
const ends: EndCall[] = [];
const started: string[] = [];
let root: "ok" | "error" | null = null;
const rootErrors: string[] = [];
const replies: string[] = [];
const groupChats: (boolean | undefined)[] = [];
let withLine = false;
let turnFails: "no result" | "throws" | null = null;
const lineErrors: string[] = [];
const anchored: unknown[][] = [];
const activity: { type: string; text: string }[] = [];
const logged: { level: string; message: string; props: Record<string, unknown> }[] = [];

class FakeTracer {
  constructor(_name: string, _opts?: unknown) {}
  start(label: string) {
    started.push(label);
    return label;
  }
  end(label: string, _attrs?: unknown, status: "ok" | "error" = "ok") {
    ends.push({ label, status });
    return 1;
  }
  // Every mark reads as non-zero, as the real Timing does for an open span.
  summary() {
    return Object.fromEntries(started.map((l) => [l, 5]));
  }
  error(err: unknown) {
    root = "error";
    rootErrors.push(err instanceof Error ? err.message : String(err));
  }
  finish(status: "ok" | "error" = "ok") {
    root = status;
  }
}

let sttImpl: () => Promise<string> = async () => "hello";
let ttsImpl: () => Promise<Uint8Array> = async () => new Uint8Array([1]);

mock.module("../tracing/index.ts", () => ({ Tracer: FakeTracer }));
mock.module("../voice/stt.ts", () => ({ transcribeVoice: () => sttImpl() }));
mock.module("../voice/tts.ts", () => ({ synthesizeVoice: () => ttsImpl() }));
mock.module("../core/message-processor.ts", () => ({
  processMessage: async (p: { groupChat?: boolean; say: (m: string) => Promise<void>; sendNotice: (m: string) => Promise<void> }) => {
    groupChats.push(p.groupChat);
    if (withLine) {
      await p.say("the answer");
      // As in the real one: once the turn is over, not waited for, a failure only logged.
      void Promise.resolve().then(() => p.sendNotice("the line")).catch((err) => lineErrors.push(String(err)));
    }
    if (turnFails === "throws") throw new Error("turn broke");
    if (turnFails) return undefined;
    return { messageId: "m-1", responseText: "reply", inputTokens: 1, outputTokens: 1 };
  },
}));
mock.module("../db/threads.ts", () => ({ getActiveThreadId: async () => null }));
mock.module("../db/messages.ts", () => ({ setTelegramMessageId: async (...args: unknown[]) => { anchored.push(args); } }));
mock.module("../observability/activity-log.ts", () => ({
  activityLog: { push: (type: string, text: string) => activity.push({ type, text }) },
}));
const recorder = (level: string) => (message: string, props: Record<string, unknown> = {}) =>
  logged.push({ level, message, props });
mock.module("../logging.ts", () => ({
  getLog: () => ({ debug: recorder("debug"), info: recorder("info"), warn: recorder("warn"), error: recorder("error") }),
}));

const { createVoiceHandler } = await import("./voice-handler.ts");
const { agentStatus } = await import("../observability/agent-status.ts");
let statusSpy = spyOn(agentStatus, "set");

const realFetch = globalThis.fetch;
let downloadOk = true;
let sendVoiceFails = false;
let downloadThrows: "getFile" | "fetch" | "arrayBuffer" | null = null;

beforeEach(() => {
  ends.length = 0;
  started.length = 0;
  root = null;
  rootErrors.length = 0;
  replies.length = 0;
  activity.length = 0;
  logged.length = 0;
  statusSpy.mockClear();
  downloadThrows = null;
  downloadOk = true;
  sendVoiceFails = false;
  withLine = false;
  turnFails = null;
  lineErrors.length = 0;
  sttImpl = async () => "hello";
  ttsImpl = async () => new Uint8Array([1]);
  globalThis.fetch = (async () => {
    if (downloadThrows === "fetch") throw new Error("network down");
    if (downloadThrows === "arrayBuffer") {
      const res = new Response(new Uint8Array([1, 2]));
      res.arrayBuffer = async () => {
        throw new Error("body read failed");
      };
      return res;
    }
    return downloadOk ? new Response(new Uint8Array([1, 2])) : new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  statusSpy.mockRestore();
});

function ctx() {
  return {
    message: { voice: { file_id: "f" } },
    from: { id: 7, first_name: "A" },
    chat: { id: 1 },
    api: {
      getFile: async () => {
        if (downloadThrows === "getFile") throw new Error("getFile failed");
        return { file_path: "voice.ogg" };
      },
    },
    reply: async (text: string) => {
      replies.push(text);
      return { message_id: 2 };
    },
    replyWithChatAction: async () => {},
    replyWithVoice: async () => {
      if (sendVoiceFails) throw new Error("send failed");
      return {};
    },
  };
}

const handler = createVoiceHandler({} as never, { name: "b", telegramBotToken: "t" } as never);
const run = () => handler(ctx() as never);
const statusOf = (label: string) => ends.filter((e) => e.label === label).map((e) => e.status);

const lastPhase = () => statusSpy.mock.calls.at(-1)?.[0];
const errorLogs = () => logged.filter((l) => l.level === "error");

test("a failed download ends voice_download as error", async () => {
  downloadOk = false;
  await run();
  expect(statusOf("voice_download")).toEqual(["error"]);
  expect(replies).toEqual(["Failed to download voice message."]);
  expect(lastPhase()).toBe("idle");
  expect(rootErrors).toEqual(["Failed to download voice message"]);
  // Matches the code before the catch existed: a non-OK response never threw,
  // so it reached no log or activity entry.
  expect(errorLogs()).toEqual([]);
  expect(activity).toEqual([]);
});

for (const step of ["getFile", "fetch", "arrayBuffer"] as const) {
  test(`a throw in ${step} ends voice_download as error and the root as error`, async () => {
    downloadThrows = step;
    await run();
    expect(statusOf("voice_download")).toEqual(["error"]);
    expect(started).not.toContain("stt");
    expect(root).toBe("error");
    const message = { getFile: "getFile failed", fetch: "network down", arrayBuffer: "body read failed" }[step];
    expect(rootErrors).toEqual([message]);
    expect(replies).toEqual(["Failed to download voice message."]);
    expect(lastPhase()).toBe("idle");
    expect(errorLogs()).toHaveLength(1);
    expect(errorLogs()[0]!.props).toMatchObject({ botName: "b", error: message });
    expect(JSON.stringify(logged)).not.toContain("api.telegram.org");
    expect(activity).toEqual([{ type: "error", text: `[Voice] Download failed: ${message}` }]);
  });
}

test.each([["group", true], ["private", false], [undefined, true]])("a voice message in a chat of type %s is read by others: %p", async (type, shared) => {
  groupChats.length = 0;
  await handler({ ...ctx(), chat: { id: 1, type } } as never);
  expect(groupChats).toEqual([shared]);
});

/** What the user gets, in order. The synthesis takes a while, so a line that does not wait comes first. */
async function turnWithLine(replyFails = false) {
  withLine = true;
  const tts = ttsImpl;
  ttsImpl = async () => { await Bun.sleep(20); return tts(); };
  const sent: string[] = [];
  const base = ctx();
  await handler({
    ...base,
    reply: async (text: string) => {
      if (replyFails && text === "the line") throw new Error("refused");
      return { message_id: sent.push(text) };
    },
    replyWithVoice: async () => {
      await base.replyWithVoice();
      sent.push("the voice");
    },
  } as never);
  await Bun.sleep(5);
  return sent;
}

test("a line about a schedule comes after the voice reply, and a reaction is tied to the answer", async () => {
  anchored.length = 0;
  expect(await turnWithLine()).toEqual(["the answer", "the voice", "the line"]);
  expect(anchored).toEqual([["m-1", 1, 1]]);
});

test.each<[string, () => void]>([
  ["the synthesis fails", () => { ttsImpl = async () => { throw new Error("no voice"); }; }],
  ["the voice is not sent", () => { sendVoiceFails = true; }],
  ["the turn has no result", () => { turnFails = "no result"; }],
  ["the turn throws", () => { turnFails = "throws"; }],
  ["a step before the synthesis throws", () => { statusSpy.mockImplementation((phase) => { if (phase === "synthesizing_voice") throw new Error("status broke"); }); }],
])("the line is still sent, once, when %s", async (_name, breakIt) => {
  breakIt();
  try {
    expect(await turnWithLine()).toEqual(["the answer", "the line"]);
  } finally {
    statusSpy.mockRestore();
    statusSpy = spyOn(agentStatus, "set");
  }
});

test("the line does not wait for a synthesis that never ends", async () => {
  const waits: number[] = [];
  const sleep = Bun.sleep;
  const spy = spyOn(Bun, "sleep").mockImplementation((ms) => { waits.push(Number(ms)); return sleep(5); });
  withLine = true;
  ttsImpl = () => new Promise(() => {});
  void run();
  await sleep(40);
  spy.mockRestore();
  expect(replies).toEqual(["the answer", "the line"]);
  expect(waits).toEqual([120_000]);
});

test("a line that is refused leaves the voice reply alone", async () => {
  expect(await turnWithLine(true)).toEqual(["the answer", "the voice"]);
  expect(lineErrors).toEqual(["Error: refused"]);
  expect(root).toBe("ok");
});
