import { test, expect, describe } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import { makeMessage } from "../test/fixtures.ts";
import { saveMessage, getRecentMessages, getRecentAlerts, listAlertsSentAtOnce, getSimMessages, getSimConversations, getLastResponseMeta, type SaveMessageParams } from "./messages.ts";
import { createThread } from "./threads.ts";
import { ensureUser } from "./users.ts";
import { cleanupOldTraces, saveSpan } from "./traces.ts";

setupTestDb();

test("the last response names its trace only while the trace has spans", async () => {
  const traceId = crypto.randomUUID();
  const messageId = await saveMessage(makeMessage({ userId: "u1", botName: "bot1", role: "assistant", inputTokens: 10, traceId }));
  const read = () => getLastResponseMeta("u1", "bot1");
  // Tracing off: the row has an id, and no span was ever written.
  expect(await read()).toMatchObject({ messageId, inputTokens: 10, traceId: undefined });
  const span = (id: string) => saveSpan({ id: crypto.randomUUID(), traceId: id, name: "web_text", kind: "root", startedAt: new Date() });
  await span(crypto.randomUUID());
  expect((await read())!.traceId).toBeUndefined();
  await span(traceId);
  await span(traceId);
  expect((await read())!.traceId).toBe(traceId);
  await getDb()`UPDATE traces SET created_at = now() - interval '8 days'`;
  await cleanupOldTraces(7);
  expect(await read()).toMatchObject({ inputTokens: 10, traceId: undefined });
});

describe("messages", () => {
  test("saveMessage returns an id", async () => {
    const id = await saveMessage(makeMessage());
    expect(id).toBeTruthy();
    expect(typeof id).toBe("string");
  });

  test("saveMessage stores all fields", async () => {
    const id = await saveMessage(makeMessage({
      userId: "u1",
      botName: "bot1",
      username: "alice",
      role: "assistant",
      content: "Hello there",
      costUsd: 0.01,
      durationMs: 500,
      model: "sonnet",
      inputTokens: 100,
      outputTokens: 50,
      source: "watcher:email",
      platform: "telegram",
    }));
    expect(id).toBeTruthy();
  });

  test("getRecentMessages returns messages in chronological order", async () => {
    await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "first" }));
    await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "second" }));
    await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "third" }));

    const messages = await getRecentMessages("u1", 10, "bot1");
    expect(messages).toHaveLength(3);
    expect(messages[0]!.text).toBe("first");
    expect(messages[2]!.text).toBe("third");
  });

  test("getRecentMessages respects limit", async () => {
    for (let i = 0; i < 5; i++) {
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: `msg-${i}` }));
    }

    const messages = await getRecentMessages("u1", 2, "bot1");
    expect(messages).toHaveLength(2);
    // Should get the 2 most recent messages
    expect(messages[0]!.text).toBe("msg-3");
    expect(messages[1]!.text).toBe("msg-4");
  });

  test("getRecentMessages filters by userId", async () => {
    await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "for u1" }));
    await saveMessage(makeMessage({ userId: "u2", botName: "bot1", content: "for u2" }));

    const messages = await getRecentMessages("u1", 10, "bot1");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.text).toBe("for u1");
  });

  test("getRecentMessages filters by botName", async () => {
    await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "bot1 msg" }));
    await saveMessage(makeMessage({ userId: "u1", botName: "bot2", content: "bot2 msg" }));

    const messages = await getRecentMessages("u1", 10, "bot1");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.text).toBe("bot1 msg");
  });

  test("getRecentMessages throws when threadId given but botName missing", async () => {
    await expect(getRecentMessages("u1", 10, undefined, "some-thread-id")).rejects.toThrow(
      /botName is required when threadId is provided/,
    );
  });

  test("getRecentMessages returns all bots when botName not specified", async () => {
    await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "bot1 msg" }));
    await saveMessage(makeMessage({ userId: "u1", botName: "bot2", content: "bot2 msg" }));

    const messages = await getRecentMessages("u1", 10);
    expect(messages).toHaveLength(2);
  });

  test("getRecentMessages maps fields correctly", async () => {
    await saveMessage(makeMessage({
      userId: "u1",
      botName: "bot1",
      username: "alice",
      role: "assistant",
      content: "response",
      costUsd: 0.005,
      durationMs: 1000,
      model: "opus",
    }));

    const [msg] = await getRecentMessages("u1", 1, "bot1");
    expect(msg!.role).toBe("assistant");
    expect(msg!.text).toBe("response");
    expect(msg!.userId).toBe("u1");
    expect(msg!.username).toBe("alice");
    expect(msg!.costUsd).toBe(0.005);
    expect(msg!.durationMs).toBe(1000);
    expect(msg!.model).toBe("opus");
    expect(msg!.timestamp).toBeGreaterThan(0);
  });

  describe("getRecentMessages excludeProactive", () => {
    test("excludes proactive rows (watcher/task/goal) when flag set", async () => {
      await saveMessage(makeMessage({ userId: "px", botName: "bot1", content: "real convo" }));
      await saveMessage(makeMessage({ userId: "px", botName: "bot1", source: "watcher:email", content: "w" }));
      await saveMessage(makeMessage({ userId: "px", botName: "bot1", source: "task:briefing", content: "t" }));
      await saveMessage(makeMessage({ userId: "px", botName: "bot1", source: "goal:reminder", content: "g" }));

      const filtered = await getRecentMessages("px", 10, "bot1", undefined, { excludeProactive: true });
      expect(filtered.map((m) => m.text)).toEqual(["real convo"]);
    });

    test("keeps NULL-source rows (and non-proactive tags) when flag set", async () => {
      await saveMessage(makeMessage({ userId: "pn", botName: "bot1", content: "null source" }));
      // A hypothetical future non-proactive source tag must NOT vanish from history.
      await saveMessage(makeMessage({ userId: "pn", botName: "bot1", source: "import:archive", content: "tagged but not proactive" }));

      const filtered = await getRecentMessages("pn", 10, "bot1", undefined, { excludeProactive: true });
      expect(filtered.map((m) => m.text)).toEqual(["null source", "tagged but not proactive"]);
    });

    test("flag off (default) keeps proactive rows — current behavior", async () => {
      await saveMessage(makeMessage({ userId: "pd", botName: "bot1", content: "convo" }));
      await saveMessage(makeMessage({ userId: "pd", botName: "bot1", source: "watcher:email", content: "watcher" }));

      const defaulted = await getRecentMessages("pd", 10, "bot1");
      expect(defaulted).toHaveLength(2);

      const explicitOff = await getRecentMessages("pd", 10, "bot1", undefined, { excludeProactive: false });
      expect(explicitOff).toHaveLength(2);
    });

    test("applies in the bare-userId branch (no bot, no thread)", async () => {
      await saveMessage(makeMessage({ userId: "pu", botName: "bot1", content: "keep me" }));
      await saveMessage(makeMessage({ userId: "pu", botName: "bot2", source: "watcher:email", content: "drop me" }));

      const filtered = await getRecentMessages("pu", 10, undefined, undefined, { excludeProactive: true });
      expect(filtered.map((m) => m.text)).toEqual(["keep me"]);
    });

    test("applies in the thread-scoped branch", async () => {
      const thread = await createThread("pt", "bot1", "work");
      await saveMessage(makeMessage({ userId: "pt", botName: "bot1", content: "thread convo", threadId: thread.id }));
      await saveMessage(makeMessage({ userId: "pt", botName: "bot1", source: "goal:checkin", content: "thread proactive", threadId: thread.id }));

      const filtered = await getRecentMessages("pt", 10, "bot1", thread.id, { excludeProactive: true });
      expect(filtered.map((m) => m.text)).toEqual(["thread convo"]);
    });
  });

  describe("getSimMessages", () => {
    test("allPlatforms returns messages across all platforms", async () => {
      const thread = await createThread("u1", "bot1", "cross-platform");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", platform: "web", content: "web msg", threadId: thread.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", platform: "slack_assistant", content: "slack msg", threadId: thread.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", platform: "telegram", content: "tg msg", threadId: thread.id }));

      // Without allPlatforms — only web
      const webOnly = await getSimMessages("u1", "bot1", "web", 50, thread.id);
      expect(webOnly).toHaveLength(1);
      expect(webOnly[0]!.content).toBe("web msg");

      // With allPlatforms — all three
      const all = await getSimMessages("u1", "bot1", "web", 50, thread.id, true);
      expect(all).toHaveLength(3);
      expect(all.map((m) => m.content)).toEqual(["web msg", "slack msg", "tg msg"]);
    });

    test("`webAnswer`: the bot's own answer to a web chat turn, and nothing else", async () => {
      const say = (content: string, over: Partial<SaveMessageParams>) => saveMessage(makeMessage({ userId: "u1", botName: "bot1", platform: "web", role: "assistant", content, ...over }));
      await say("answer", {});
      await say("question", { role: "user" });
      await say("alert", { source: "watcher:email" });
      await say("wiki answer", { source: "wiki" });
      await say("telegram answer", { platform: "telegram" });
      await say("slack answer", { platform: "slack_dm" });
      const all = await getSimMessages("u1", "bot1", "web", 50, undefined, true);
      expect(all).toHaveLength(6);
      expect(all.filter((m) => m.webAnswer).map((m) => m.content)).toEqual(["answer"]);
    });

    test("allPlatforms without threadId returns all messages", async () => {
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", platform: "web", content: "w" }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", platform: "telegram", content: "t" }));

      const all = await getSimMessages("u1", "bot1", "web", 50, undefined, true);
      expect(all.length).toBeGreaterThanOrEqual(2);
      const contents = all.map((m) => m.content);
      expect(contents).toContain("w");
      expect(contents).toContain("t");
    });
  });

  describe("getSimConversations", () => {
    test("uses the canonical users.username, not the latest message's label", async () => {
      // The owner's real, canonical name.
      await ensureUser({ id: "vy-1", username: "Vy KI-fagdag", platform: "web" });

      // A human turn (older) followed by a hivemind autorespond assistant turn
      // stamped with the PEER's name — the more recent message. Hydrating from the
      // latest message's username is what used to clobber the owner's name.
      await saveMessage(makeMessage({ userId: "vy-1", botName: "bot1", platform: "web", role: "user", username: "Vy KI-fagdag", content: "hei" }));
      await saveMessage(makeMessage({ userId: "vy-1", botName: "bot1", platform: "web", role: "assistant", username: "claude-hivemind", content: "svar" }));

      const convs = await getSimConversations();
      const conv = convs.find((c) => c.userId === "vy-1" && c.botName === "bot1" && c.platform === "web");
      expect(conv).toBeTruthy();
      expect(conv!.username).toBe("Vy KI-fagdag");
    });

    test("falls back to the message label when no users row exists", async () => {
      await saveMessage(makeMessage({ userId: "orphan-1", botName: "bot1", platform: "web", username: "drifter", content: "hi" }));

      const convs = await getSimConversations();
      const conv = convs.find((c) => c.userId === "orphan-1");
      expect(conv).toBeTruthy();
      expect(conv!.username).toBe("drifter");
    });
  });

  describe("getRecentAlerts", () => {
    test("returns messages with source field", async () => {
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", source: "watcher:email", content: "New email" }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "regular msg" }));

      const alerts = await getRecentAlerts("u1", "bot1");
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.source).toBe("watcher:email");
      expect(alerts[0]!.content).toBe("New email");
    });

    test("returns alerts in chronological order", async () => {
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", source: "watcher:email", content: "alert 1" }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", source: "watcher:email", content: "alert 2" }));

      const alerts = await getRecentAlerts("u1", "bot1");
      expect(alerts[0]!.content).toBe("alert 1");
      expect(alerts[1]!.content).toBe("alert 2");
    });

    test("respects limit", async () => {
      for (let i = 0; i < 5; i++) {
        await saveMessage(makeMessage({ userId: "u1", botName: "bot1", source: "watcher:email", content: `alert-${i}` }));
      }

      const alerts = await getRecentAlerts("u1", "bot1", 24, 2);
      expect(alerts).toHaveLength(2);
    });

    test("photos of the best save stand in their place and do not count towards the limit", async () => {
      const at = async (hoursAgo: number, source: string) => {
        const id = await saveMessage(makeMessage({ userId: "u1", botName: "bot1", source, content: `${source} ${hoursAgo}` }));
        await getDb()`UPDATE messages SET created_at = now() - make_interval(hours => ${hoursAgo}) WHERE id = ${id}`;
      };
      const day: [number, string][] = [
        [23, "watcher:best-save"], [22, "watcher:digest"], [20, "task:briefing"], [14, "watcher:best-save"], [13, "watcher:digest"],
        [9, "watcher:email"], [3, "watcher:best-save"], [2, "watcher:digest"],
      ];
      await at(25, "watcher:best-save");
      for (const [hoursAgo, source] of day) await at(hoursAgo, source);

      const read = async (limit: number) => (await getRecentAlerts("u1", "bot1", 24, limit)).map((a) => a.content);
      expect(await read(5)).toEqual(day.map(([h, source]) => `${source} ${h}`));
      expect(await read(1)).toEqual(["watcher:best-save 23", "watcher:best-save 14", "watcher:best-save 3", "watcher:digest 2"]);
    });

    test("scopes to the three proactive prefixes, not every non-NULL source", async () => {
      await saveMessage(makeMessage({ userId: "ap", botName: "bot1", source: "watcher:email", content: "w" }));
      await saveMessage(makeMessage({ userId: "ap", botName: "bot1", source: "task:briefing", content: "t" }));
      await saveMessage(makeMessage({ userId: "ap", botName: "bot1", source: "goal:reminder", content: "g" }));
      // Non-proactive tagged rows must NOT surface as alerts.
      await saveMessage(makeMessage({ userId: "ap", botName: "bot1", source: "import:archive", content: "not proactive" }));
      await saveMessage(makeMessage({ userId: "ap", botName: "bot1", content: "plain convo" }));

      const alerts = await getRecentAlerts("ap", "bot1");
      expect(alerts.map((a) => a.content).sort()).toEqual(["g", "t", "w"]);
    });
  });
});

test("listAlertsSentAtOnce: what watchers sent the owner in that time, not the digests, muninn's own health or a save", async () => {
  const at = (h: number) => Date.UTC(2026, 5, 9, h);
  const add = async (content: string, source: string | null, time: number, over: Partial<SaveMessageParams> = {}) => {
    const id = await saveMessage(makeMessage({ userId: "u1", botName: "bot1", role: "assistant", content, source: source ?? undefined, ...over }));
    await getDb()`UPDATE messages SET created_at = ${new Date(time)} WHERE id = ${id}`;
    return id;
  };
  const last = await add("last", "watcher:email", at(24) - 1);
  const first = await add("first", "watcher:x", at(0));
  await add("early", "watcher:x", at(0) - 1);
  await add("late", "watcher:x", at(24));
  await add("theirs", "watcher:x", at(5), { userId: "u2" });
  await add("elsewhere", "watcher:x", at(5), { botName: "bot2" });
  await add("asked by the owner", "watcher:x", at(5), { role: "user" });
  for (const source of ["watcher:digest", "watcher:health", "watcher:best-save", "task:briefing", null]) await add("another kind", source, at(5));
  expect(await listAlertsSentAtOnce("bot1", "u1", at(0), at(24))).toEqual([
    { id: first, watcherType: "x", content: "first", createdAt: at(0) }, { id: last, watcherType: "email", content: "last", createdAt: at(24) - 1 },
  ]);
});
