import { test, expect, describe } from "bun:test";
import { extractChannelPosts, formatAndSend, handleChannelPosts } from "./response-handler.ts";
import { loggedOn } from "../test/logged.ts";
import type { Tracer } from "../tracing/index.ts";

describe("extractChannelPosts", () => {
  test("extracts a complete tag and strips it from the reply", () => {
    const { cleanText, posts } = extractChannelPosts(
      'Done!\n<slack-post channel="#general">Hello team</slack-post>',
    );
    expect(posts).toEqual([{ channel: "#general", message: "Hello team" }]);
    expect(cleanText).toBe("Done!");
  });

  test("second pass extracts an incomplete tag at the start of a line", () => {
    const { cleanText, posts } = extractChannelPosts(
      'Posting now:\n<slack-post channel="#general">the rest of this is the message',
    );
    expect(posts).toEqual([
      { channel: "#general", message: "the rest of this is the message" },
    ]);
    expect(cleanText).toBe("Posting now:");
  });

  test("extracts an incomplete tag left after a complete tag is stripped before it", () => {
    // Pass 1 removes the complete #a tag, leaving a leading space before #b.
    const { posts } = extractChannelPosts(
      '<slack-post channel="#a">one</slack-post> <slack-post channel="#b">unclosed two',
    );
    expect(posts).toEqual([
      { channel: "#a", message: "one" },
      { channel: "#b", message: "unclosed two" },
    ]);
  });

  test("does NOT treat a mid-line prose mention of an unclosed tag as a directive", () => {
    // Regression: the second pass used to grab any `<slack-post …>` anywhere in
    // the text. A sentence describing the feature must stay in the reply.
    const text =
      'You can use the <slack-post channel="#x"> directive to post to a channel.';
    const { cleanText, posts } = extractChannelPosts(text);
    expect(posts).toEqual([]);
    expect(cleanText).toBe(text);
  });
});

// Architecture review 2026-12-07, F21: the chat reply path cut rendered HTML with the
// tag-blind splitMessage, so a long fence left `<pre>` open in one message.
describe("formatAndSend on Telegram", () => {
  const tracer = { formatTelegram: () => "1.2s · 100 tokens" } as unknown as Tracer;
  const send = async (responseText: string) => {
    const sent: string[] = [];
    await formatAndSend({ responseText, platform: "telegram", say: async (m) => void sent.push(m), tracer });
    return sent;
  };
  const opens = (c: string, t: string) => c.match(new RegExp(`<${t}[\\s>]`, "g"))?.length ?? 0;
  const closes = (c: string, t: string) => c.match(new RegExp(`</${t}>`, "g"))?.length ?? 0;

  test("a reply with a 120-line fence splits between whole tags, footer on the last message", async () => {
    const md = "Here is the file:\n```ts\n" + Array.from({ length: 120 }, (_, i) => `const value${i} = a < b && c > d; // line ${i}`).join("\n") + "\n```\nDone.";
    const sent = await send(md);
    expect(sent.length).toBeGreaterThan(1);
    for (const c of sent) {
      for (const t of ["pre", "code", "i", "b"]) expect(opens(c, t)).toBe(closes(c, t));
    }
    expect(sent.at(-1)).toContain("1.2s · 100 tokens");
    expect(sent.filter((c) => c.includes("1.2s"))).toHaveLength(1);
  });

  test("a short reply is one message with the footer", async () => {
    const sent = await send("**hi** there");
    expect(sent).toEqual(["<b>hi</b> there\n\n<i>\u23F1 1.2s · 100 tokens</i>"]);
  });
});

describe("a channel post that fails", () => {
  const post = (profile: "nais" | "default") => {
    let reply = "";
    const postToChannel = async (_channel: string, text: string) => { throw Object.assign(new Error(`no channel for: ${text}`), { code: "slack_webapi_platform_error" }); };
    return loggedOn(profile, async () => {
      reply = await handleChannelPosts('Ferdig.\n<slack-post channel="#team">Hei Nordmann</slack-post>', { postToChannel, botName: "b", userId: "u", username: "n" } as Parameters<typeof handleChannelPosts>[1]);
    }).then((log) => ({ log, reply }));
  };

  test("on nais the log says what kind of error it was, with no word of the post", async () => {
    const { log, reply } = await post("nais");
    expect(log).toMatch(/Failed to post to \(5 characters\): Error slack_webapi_platform_error src\/core\/response-handler\.test\.ts:\d+ /);
    expect(log).toContain('Posting to channel (5 characters): "(12 characters)"');
    expect(log).not.toContain("#team");
    expect(log).not.toContain("Nordmann");
    expect(reply).toContain("no channel for: Hei Nordmann");
  });

  test("elsewhere the lines are as they were", async () => {
    const { log } = await post("default");
    expect(log).toContain('Posting to channel #team: "Hei Nordmann"');
    expect(log).toContain("Failed to post to #team: no channel for: Hei Nordmann ");
  });
});
