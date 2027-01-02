import { test, expect, describe, beforeEach } from "bun:test";
import type { BotConfig } from "../bots/config.ts";
import { ChatState, MAX_CONVERSATIONS, type ChatEvent, type ChatMessage, type ConversationType } from "./state.ts";

describe("ChatState", () => {
  let state: ChatState;

  beforeEach(() => {
    state = new ChatState();
  });

  test("sourceCheckHook: only a web conversation of a bot with the setting gets one", () => {
    const bot = { name: "b", answerSources: { tools: ["library_read"] } } as BotConfig;
    const types: ConversationType[] = ["web", "telegram_dm", "slack_dm", "slack_channel", "slack_assistant"];
    const ids = types.map((type) => state.createConversation({ type, botName: "b", userId: "u1", username: "n" }).id);
    expect(ids.map((id) => state.sourceCheckHook(bot, id)?.bot.name)).toEqual(["b", undefined, undefined, undefined, undefined]);
    expect(state.sourceCheckHook(bot, "no-such-id")).toBeUndefined();
    expect(state.sourceCheckHook({ name: "b" } as BotConfig, ids[0]!)).toBeUndefined();
  });

  describe("conversationOwner", () => {
    test("answers the owner, and undefined for an unknown id", () => {
      const conv = state.createConversation({ type: "web", botName: "b", userId: "u1", username: "n" });
      expect(state.conversationOwner(conv.id)).toBe("u1");
      expect(state.conversationOwner("no-such-id")).toBeUndefined();
    });

    test("does NOT touch the LRU — which is the whole reason it exists", () => {
      // `getConversation` re-inserts at the tail. Its two PR D callers are the
      // WebSocket fan-out (once per EVENT per open socket) and the resource
      // guard (on a request that may be DENIED), so using it here would let a
      // caller reorder the trim queue for conversations it never legitimately
      // reaches. The mutation `conversationOwner = getConversation(id)?.userId`
      // is otherwise indistinguishable.
      const first = state.createConversation({ type: "web", botName: "b", userId: "u1", username: "n" });
      const second = state.createConversation({ type: "web", botName: "b", userId: "u2", username: "n" });
      const before = state.getConversations().map((c) => c.id);
      expect(before).toEqual([first.id, second.id]);

      state.conversationOwner(first.id);
      expect(state.getConversations().map((c) => c.id), "conversationOwner reordered the LRU")
        .toEqual([first.id, second.id]);

      // The contrast: the touching reader DOES move it.
      state.getConversation(first.id);
      expect(state.getConversations().map((c) => c.id)).toEqual([second.id, first.id]);
    });
  });

  describe("createConversation", () => {

    test("keeps every shell resolvable past MAX_CONVERSATIONS", () => {
      const ids: string[] = [];
      for (let i = 0; i < MAX_CONVERSATIONS + 5; i++) {
        const conv = state.createConversation({
          type: "telegram_dm",
          botName: "jarvis",
          userId: String(i),
          username: `user${i}`,
        });
        ids.push(conv.id);
      }

      // Shells are no longer evicted: dropping one was a permanent 404 for its
      // owner (and a silent write loss, below), because nothing can reconstruct
      // it. What the cap bounds now is message payloads.
      expect(state.getConversations().length).toBe(MAX_CONVERSATIONS + 5);
      expect(state.getConversation(ids[0]!)).toBeDefined();
      expect(state.getConversation(ids[4]!)).toBeDefined();
      expect(state.getConversation(ids[ids.length - 1]!)).toBeDefined();
    });
  });

  /**
   * PR A acceptance 3 — "an evicted conversation is not lost".
   *
   * The old cap deleted the least-recently-used SHELL. For its owner that was a
   * permanent 404 on `GET /chat/conversations/:id` and, worse, a silent write
   * loss: `addMessage` returns early on a missing shell, so a reply to the
   * evicted conversation disappeared with no error on any surface. The cap now
   * reclaims the message ARRAYS instead, which is where the memory actually is.
   */
  describe("LRU message trimming", () => {
    function fillToCapacityWithMessages(): string[] {
      const ids: string[] = [];
      for (let i = 0; i < MAX_CONVERSATIONS; i++) {
        const id = state.createConversation({
          type: "telegram_dm", botName: "jarvis", userId: String(i), username: `user${i}`,
        }).id;
        state.addMessage(id, { id: `m-${i}`, timestamp: Date.now(), sender: "user", text: "hi" });
        ids.push(id);
      }
      return ids;
    }

    /** One more conversation carrying a message — the event that breaches the
     *  cap. Creating an EMPTY shell does not, which is the whole point. */
    function hydrateOneMore(): string {
      const id = state.createConversation({
        type: "telegram_dm", botName: "jarvis", userId: "new", username: "new",
      }).id;
      state.addMessage(id, { id: "m-new", timestamp: Date.now(), sender: "user", text: "hi" });
      return id;
    }

    test("an over-cap conversation still resolves and still accepts messages", () => {
      const ids = fillToCapacityWithMessages();
      const victim = ids[0]!; // least-recently-used, so first to be trimmed

      hydrateOneMore();

      const conv = state.getConversation(victim);
      expect(conv).toBeDefined();               // no permanent 404
      expect(conv!.messages).toHaveLength(0);   // its payload was what got reclaimed

      // ...and the write path still lands, rather than returning early into
      // nothing. This is the silent-write-loss half.
      const events: ChatEvent[] = [];
      const unsub = state.subscribe((e) => events.push(e));
      state.addMessage(victim, { id: "later", timestamp: Date.now(), sender: "bot", text: "still here" });
      unsub();

      expect(state.getConversation(victim)!.messages.map((m) => m.id)).toEqual(["later"]);
      // ...and it reached subscribers, which is what a socket renders.
      expect(events).toEqual([
        { type: "message", conversationId: victim, message: expect.objectContaining({ id: "later" }) },
      ]);
    });

    test("a recently-accessed conversation keeps its messages over an idle one", () => {
      const ids = fillToCapacityWithMessages();
      const first = ids[0]!;
      const second = ids[1]!;

      // Touch `first` so it becomes most-recently-used; `second` stays idle.
      expect(state.getConversation(first)).toBeDefined();

      hydrateOneMore();

      expect(state.getConversation(first)!.messages).toHaveLength(1);
      expect(state.getConversation(second)!.messages).toHaveLength(0);
    });

    test("trims only down to the cap, not the whole map", () => {
      fillToCapacityWithMessages();
      const extra = state.createConversation({ type: "telegram_dm", botName: "jarvis", userId: "new", username: "new" }).id;
      state.addMessage(extra, { id: "m-new", timestamp: Date.now(), sender: "user", text: "hi" });

      const hydrated = state.getConversations().filter((c) => c.messages.length > 0);
      expect(hydrated).toHaveLength(MAX_CONVERSATIONS);
    });

    test("the cap holds when conversations are created FIRST and hydrated later", () => {
      // The shape of a long-running instance: web conversations are per user+bot
      // and stop being created after the first turn, so every later hydration is
      // an `addMessage` on an existing shell. Trimming only on creation left the
      // count growing unbounded here — measured at 70 hydrated under a cap of 50.
      const ids: string[] = [];
      for (let i = 0; i < MAX_CONVERSATIONS + 20; i++) {
        ids.push(state.createConversation({
          type: "telegram_dm", botName: "jarvis", userId: String(i), username: `user${i}`,
        }).id);
      }
      for (const id of ids) {
        state.addMessage(id, { id: `m-${id}`, timestamp: Date.now(), sender: "user", text: "hi" });
      }

      expect(state.getConversations().filter((c) => c.messages.length > 0)).toHaveLength(MAX_CONVERSATIONS);
      // ...and not one shell was lost along the way.
      expect(state.getConversations()).toHaveLength(MAX_CONVERSATIONS + 20);
    });
  });

  describe("findOrCreateBotConversation", () => {
    test("refreshes a placeholder username on an existing conversation", async () => {
      const a = await state.findOrCreateBotConversation({ botName: "melosys", userId: "Rune-4" });
      expect(a.username).toBe("chat-user");

      const b = await state.findOrCreateBotConversation({ botName: "melosys", userId: "Rune-4", username: "rune-tester-4" });
      expect(b.id).toBe(a.id);
      expect(b.username).toBe("rune-tester-4");
    });

    test("never downgrades a real username back to the placeholder", async () => {
      await state.findOrCreateBotConversation({ botName: "melosys", userId: "Rune-4", username: "rune-tester-4" });
      const again = await state.findOrCreateBotConversation({ botName: "melosys", userId: "Rune-4", username: "chat-user" });
      expect(again.username).toBe("rune-tester-4");
    });
  });

  describe("addMessage", () => {
    test("adds message to conversation", () => {
      const conv = state.createConversation({
        type: "telegram_dm",
        botName: "jarvis",
        userId: "123",
        username: "testuser",
      });

      const msg: ChatMessage = {
        id: "msg-1",
        timestamp: Date.now(),
        sender: "user",
        text: "hello",
      };
      state.addMessage(conv.id, msg);

      expect(conv.messages).toHaveLength(1);
      expect(conv.messages[0]!.text).toBe("hello");
    });

    test("ignores message for non-existent conversation", () => {
      const msg: ChatMessage = {
        id: "msg-1",
        timestamp: Date.now(),
        sender: "user",
        text: "hello",
      };
      // Should not throw
      state.addMessage("nonexistent-id", msg);
    });
  });

  test("a deleted thread takes no more messages, whatever the case of the id; other threads do", () => {
    const conv = state.createConversation({ type: "web", botName: "b", userId: "u", username: "n" });
    const add = (threadId: string | null) => state.addMessage(conv.id, { id: "m", timestamp: 1, sender: "user", text: "t", threadId });
    const events: string[] = [];
    state.forgetThread("aa-1");
    state.subscribe((e) => events.push(e.type));
    for (const id of ["aa-1", "AA-1", "bb-2", null]) add(id);
    expect(conv.messages.map((m) => m.threadId)).toEqual(["bb-2", null]);
    expect(events).toEqual(["stream_clear", "transient_error", "stream_clear", "transient_error", "message", "message"]);
    events.length = 0;
    for (const id of ["AA-1", "bb-2", undefined]) state.publishNotice(conv.id, "Schedule saved.", id, "m-1");
    expect(events).toEqual(["notice", "notice"]);
    expect(conv.messages).toHaveLength(2);
  });

  test("a thread that is dropped and still there loses what is live, whatever the case of the id, and takes new messages", () => {
    const conv = state.createConversation({ type: "web", botName: "b", userId: "u", username: "n" });
    const add = (threadId: string) => state.addMessage(conv.id, { id: "m", timestamp: 1, sender: "user", text: "t", threadId });
    const live = () => [conv.messages.map((m) => m.threadId), Object.keys(conv.threadStatus ?? {}), Object.keys(conv.turnText ?? {})];
    for (const id of ["AA-1", "bb-2"]) {
      add(id);
      state.setStatus(conv.id, "Thinking...", id, "q");
      state.publishTextDelta(conv.id, "Hi", id, "q");
    }
    state.dropThread("aa-1");
    expect(live()).toEqual([["bb-2"], ["bb-2"], ["bb-2"]]);
    add("aa-1");
    state.setStatus(conv.id, "Thinking...", "aa-1", "q2");
    state.publishTextDelta(conv.id, "Hi", "aa-1", "q2");
    expect(live()).toEqual([["bb-2", "aa-1"], ["bb-2", "aa-1"], ["bb-2", "aa-1"]]);
  });

  test("a status is a turn's: the event names thread and turn, the snapshot keeps the running ones, and a deleted thread takes none", () => {
    const conv = state.createConversation({ type: "web", botName: "b", userId: "u", username: "n" });
    const events: unknown[] = [];
    state.subscribe((e) => events.push(e));
    state.setStatus(conv.id, "Thinking...", "t1", "q1");
    state.setStatus(conv.id, "Reading", "t2", "q2");
    state.setStatus(conv.id, "Thinking...");
    expect(events).toEqual([
      { type: "status", conversationId: conv.id, status: "Thinking...", threadId: "t1", turnId: "q1" },
      { type: "status", conversationId: conv.id, status: "Reading", threadId: "t2", turnId: "q2" },
      { type: "status", conversationId: conv.id, status: "Thinking...", threadId: null },
    ]);
    // The first of two turns to end leaves the other's.
    state.setStatus(conv.id, "Thinking...", "t1", "q3");
    state.setStatus(conv.id, "Writing", "t1", "q1");
    const running = () => state.getConversations()[0]!.threadStatus!;
    expect(Object.entries(running().t1!)).toEqual([["q3", "Thinking..."], ["q1", "Writing"]]);
    state.setStatus(conv.id, "", "t1", "q1");
    expect(running().t1).toEqual({ q3: "Thinking..." });
    state.setStatus(conv.id, "", "t1", "q3");
    expect(running()).toEqual({ t2: { q2: "Reading" }, "": { "": "Thinking..." } });

    events.length = 0;
    state.forgetThread("T2");
    expect(running()).toEqual({ "": { "": "Thinking..." } });
    // Its turn still runs.
    state.setStatus(conv.id, "Writing", "t2", "q2");
    expect(events).toEqual([]);
    expect(running()).toEqual({ "": { "": "Thinking..." } });
    // The web client's own case of an id is the key.
    state.setStatus(conv.id, "Writing", "T3", "q4");
    state.forgetThread("t3");
    expect(running()).toEqual({ "": { "": "Thinking..." } });
  });

  describe("the text of a running turn", () => {
    const make = () => {
      const conv = state.createConversation({ type: "web", botName: "b", userId: "u", username: "n" });
      return { conv, kept: () => conv.turnText ?? {}, say: (text: string, thread: string | null, turn?: string) => state.publishTextDelta(conv.id, text, thread, turn) };
    };

    test("is all of it since the last tool call, by thread and turn", () => {
      const { conv, kept, say } = make();
      say("One ", "t1", "q1");
      say("Else ", "t1", "q2");
      say("two", "t1", "q1");
      say("Other", "t2", "q3");
      say("None", null);
      expect(kept()).toEqual({ t1: { q1: "One two", q2: "Else " }, t2: { q3: "Other" }, "": { "": "None" } });
      state.publishStreamClear(conv.id, "t1", "q1");
      expect(kept().t1).toEqual({ q2: "Else " });
      say("Three", "t1", "q1");
      expect(kept().t1).toEqual({ q2: "Else ", q1: "Three" });
    });

    const ENDS: [string, (id: string) => void][] = [
      ["its answer", (id) => state.appendBotMessage(id, "a", "t1", { turnId: "q1" })],
      ["its failure", (id) => state.appendBotMessage(id, "a", "t1", { turnId: "q1", failure: true })],
      ["its status, with no answer", (id) => state.setStatus(id, "", "t1", "q1")],
    ];
    test.each(ENDS)("goes with %s, and another turn's stays", (_, end) => {
      const { conv, kept, say } = make();
      say("One", "t1", "q1");
      say("Two", "t1", "q2");
      state.addMessage(conv.id, { id: "m", timestamp: 1, sender: "user", text: "?", threadId: "t1", turnId: "q1" });
      state.setStatus(conv.id, "Writing", "t1", "q1");
      expect(kept()).toEqual({ t1: { q1: "One", q2: "Two" } });
      end(conv.id);
      expect(kept()).toEqual({ t1: { q2: "Two" } });
      state.setStatus(conv.id, "", "t1", "q2");
      expect(kept()).toEqual({});
    });

    test("goes with its thread, and a turn that writes on in a deleted thread leaves none", () => {
      const { kept, say } = make();
      say("One", "AA-1", "q1");
      say("Two", "bb-2", "q2");
      state.forgetThread("aa-1");
      const events: string[] = [];
      state.subscribe((e) => events.push(e.type));
      for (const id of ["AA-1", "aa-1"]) say("more", id, "q1");
      expect(kept()).toEqual({ "bb-2": { q2: "Two" } });
      // An open page still gets the part, and its end takes it away there.
      expect(events).toEqual(["text_delta", "text_delta"]);
    });
  });

  test("the end of a turn whose question was never stored says so", () => {
    const conv = state.createConversation({ type: "web", botName: "b", userId: "u", username: "n" });
    const events: unknown[] = [];
    state.subscribe((e) => events.push(e));
    state.setStatus(conv.id, "", "t1", "q1", true);
    expect(events).toEqual([{ type: "status", conversationId: conv.id, status: "", threadId: "t1", turnId: "q1", questionUnstored: true }]);
  });

  test("an answer to a deleted thread clears its own turn's text only", () => {
    const conv = state.createConversation({ type: "web", botName: "b", userId: "u", username: "n" });
    state.forgetThread("t1");
    const events: unknown[] = [];
    state.subscribe((e) => events.push(e));
    state.appendBotMessage(conv.id, "a", "t1", { turnId: "q1" });
    expect(events[0]).toEqual({ type: "stream_clear", conversationId: conv.id, threadId: "t1", turnId: "q1" });
  });

  test("a bot bubble carries the stored row's id, and an id of its own when nothing was stored", () => {
    const conv = state.createConversation({ type: "web", botName: "b", userId: "u", username: "n" });
    expect(state.appendBotMessage(conv.id, "a", "t1", { messageId: "row-1" })).toBe("row-1");
    const own = state.appendBotMessage(conv.id, "b", "t1", { failure: true });
    expect(conv.messages.map((m) => [m.id, m.failure, m.unstored])).toEqual([["row-1", undefined, undefined], [own, true, true]]);
    expect(own).not.toBe("row-1");
  });

  describe("subscribe/publish", () => {
    test("subscriber receives events", () => {
      const events: ChatEvent[] = [];
      state.subscribe((event) => events.push(event));

      state.createConversation({
        type: "telegram_dm",
        botName: "jarvis",
        userId: "123",
        username: "testuser",
      });

      expect(events).toHaveLength(1);
      expect(events[0]!.type).toBe("conversation_created");
    });

    test("unsubscribe stops events", () => {
      const events: ChatEvent[] = [];
      const unsub = state.subscribe((event) => events.push(event));

      state.createConversation({
        type: "telegram_dm",
        botName: "jarvis",
        userId: "1",
        username: "user1",
      });

      unsub();

      state.createConversation({
        type: "telegram_dm",
        botName: "jarvis",
        userId: "2",
        username: "user2",
      });

      expect(events).toHaveLength(1);
    });

    test("response_meta carries the DB messageId (feedback anchor)", () => {
      const events: ChatEvent[] = [];
      state.subscribe((event) => events.push(event));

      state.publishResponseMeta("conv-1", {
        threadId: null,
        messageId: "db-msg-99",
        inputTokens: 10,
        outputTokens: 5,
        durationMs: 100,
        costUsd: 0,
        model: "sonnet",
        numTurns: 1,
      });

      expect(events).toHaveLength(1);
      const evt = events[0]!;
      expect(evt.type).toBe("response_meta");
      expect(evt.type === "response_meta" && evt.messageId).toBe("db-msg-99");
    });

    test("subscriber error does not affect other subscribers", () => {
      const events: ChatEvent[] = [];

      // Bad subscriber that throws
      state.subscribe(() => {
        throw new Error("boom");
      });

      // Good subscriber
      state.subscribe((event) => events.push(event));

      state.createConversation({
        type: "telegram_dm",
        botName: "jarvis",
        userId: "123",
        username: "testuser",
      });

      expect(events).toHaveLength(1);
    });
  });

  describe("findOrCreateChannel", () => {

    test("returns the person's own channel conversation, and makes one for another person", () => {
      const first = state.findOrCreateChannel("jarvis", "#general", "123", "testuser");
      const other = state.findOrCreateChannel("jarvis", "#general", "456", "other");
      expect([other.userId, other.username, other.channelName]).toEqual(["456", "other", "#general"]);
      expect(other.id).not.toBe(first.id);
      expect(state.findOrCreateChannel("jarvis", "#general", "123", "testuser").id).toBe(first.id);
      expect(state.findOrCreateChannel("jarvis", "#general", "456", "other").id).toBe(other.id);
    });
  });

  describe("deleteConversation", () => {
    test("removes conversation", () => {
      const conv = state.createConversation({
        type: "telegram_dm",
        botName: "jarvis",
        userId: "123",
        username: "testuser",
      });

      expect(state.deleteConversation(conv.id)).toBe(true);
      expect(state.getConversation(conv.id)).toBeUndefined();
    });
  });

  describe("publishTextDelta", () => {
    test("broadcasts text_delta to subscribers without mutating state", () => {
      const conv = state.createConversation({
        type: "web",
        botName: "jarvis",
        userId: "123",
        username: "testuser",
      });

      const events: ChatEvent[] = [];
      state.subscribe((event) => events.push(event));

      state.publishTextDelta(conv.id, "Hello ", "thread-1");

      expect(events).toHaveLength(1);
      expect(events[0]!.type).toBe("text_delta");
      const delta = events[0] as Extract<ChatEvent, { type: "text_delta" }>;
      expect(delta.conversationId).toBe(conv.id);
      expect(delta.delta).toBe("Hello ");
      expect(delta.threadId).toBe("thread-1");

      // No state mutation — messages unchanged
      expect(conv.messages).toHaveLength(0);
    });
  });

  describe("publishStreamClear", () => {

    test("broadcasts stream_clear with threadId", () => {
      const conv = state.createConversation({
        type: "web",
        botName: "jarvis",
        userId: "123",
        username: "testuser",
      });

      const events: ChatEvent[] = [];
      state.subscribe((event) => events.push(event));

      state.publishStreamClear(conv.id, "thread-42");

      expect(events).toHaveLength(1);
      const event = events[0] as Extract<ChatEvent, { type: "stream_clear" }>;
      expect(event.conversationId).toBe(conv.id);
      expect(event.threadId).toBe("thread-42");
    });
  });

  describe("botConversationId", () => {
    test("is deterministic and matches findOrCreateBotConversation's id", async () => {
      const a = await state.botConversationId("Rune-4", "melosys");
      const b = await state.botConversationId("Rune-4", "melosys");
      expect(a).toBe(b);
      // Same derivation as the conversation factory → broadcasters address the
      // right conversation even before a shell exists.
      const conv = await state.findOrCreateBotConversation({ botName: "melosys", userId: "Rune-4" });
      expect(conv.id).toBe(a);
    });

    test("differs by user and by bot", async () => {
      const u1 = await state.botConversationId("u1", "jarvis");
      const u2 = await state.botConversationId("u2", "jarvis");
      const b2 = await state.botConversationId("u1", "melosys");
      expect(u1).not.toBe(u2);
      expect(u1).not.toBe(b2);
    });
  });
});
