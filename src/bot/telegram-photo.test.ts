/** The photo call through grammY itself, against a stand-in for Telegram's server. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { Api } from "grammy";
import { sendTelegramPhoto } from "./telegram-send.ts";

const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const photo = { name: "754.jpg", bytes: picture };

interface Call { method: string; fields: Record<string, string>; files: Uint8Array[]; names: string[] }
let calls: Call[] = [];
let answers: (() => Response | Promise<Response>)[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const form = await req.formData();
    const call: Call = { method: new URL(req.url).pathname.split("/").at(-1)!, fields: {}, files: [], names: [] };
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") call.fields[key] = value;
      else {
        call.files.push(new Uint8Array(await (value as File).arrayBuffer()));
        call.names.push((value as File).name);
      }
    }
    calls.push(call);
    return answers.shift()?.() ?? Response.json({ ok: true, result: { message_id: 71 } });
  },
});
afterAll(() => void server.stop(true)); // the unanswered call would hold it
beforeEach(() => void ([calls, answers] = [[], []]));

const api = new Api("1:made-up", { apiRoot: server.url.origin });
const ctx = { botName: "harbourbot", name: "best save" };
const refuse = (description: string) => () => Response.json({ ok: false, error_code: 400, description }, { status: 400 });

test("one file with a caption, without sound", async () => {
  expect(await sendTelegramPhoto(api, "4242", photo, "**Cranes & tides**", ctx, { silent: true })).toBe(71);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ method: "sendPhoto", names: ["754.jpg"], fields: { chat_id: "4242", caption: "<b>Cranes &amp; tides</b>", parse_mode: "HTML", disable_notification: "true" } });
  expect(calls[0]!.files).toEqual([picture]);
});

test("a caption Telegram cannot parse goes as plain text, with the file, still without sound", async () => {
  answers = [refuse("Bad Request: can't parse entities: Unclosed start tag")];
  expect(await sendTelegramPhoto(api, "4242", photo, "**Cranes & tides**", ctx, { silent: true })).toBe(71);
  expect(calls[1]!.fields).toMatchObject({ caption: "Cranes & tides", disable_notification: "true" });
  expect(calls[1]!.fields.parse_mode).toBeUndefined();
  expect(calls[1]!.files).toEqual([picture]);
});

test("any other refusal is thrown, and nothing is sent again", async () => {
  answers = [refuse("Bad Request: chat not found")];
  await expect(sendTelegramPhoto(api, "4242", photo, "Cranes", ctx)).rejects.toThrow("chat not found");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.fields).not.toHaveProperty("disable_notification"); // silent only when asked
});

test("the signal ends a call that has no answer", async () => {
  answers = [() => new Promise(() => {})];
  const giveUp = new AbortController();
  const sending = sendTelegramPhoto(api, "4242", photo, "Cranes", ctx, { signal: giveUp.signal });
  setTimeout(() => giveUp.abort(), 50);
  await expect(sending).rejects.toThrow();
});
