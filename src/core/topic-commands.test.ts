import { test, expect, describe } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import {
  handleTopicCommand,
  handleTopicsCommand,
  handleDelTopicCommand,
  formatThreadList,
  formatTimeAgo,
} from "./topic-commands.ts";
import { switchThread, listThreads, getOrCreateWikiThread, getThreadById } from "../db/threads.ts";
import { saveMessage } from "../db/messages.ts";
import { saveMemory, getRecentMemories } from "../db/memories.ts";
import { cleanupOldMessages } from "../db/chat-text-retention.ts";
import { getDb } from "../db/client.ts";
import { makeMessage } from "../test/fixtures.ts";

setupTestDb();

function mockReply() {
  const messages: string[] = [];
  const reply = async (msg: string) => { messages.push(msg); };
  return { reply, messages };
}

describe("core/topic-commands", () => {
  describe("handleTopicCommand", () => {

    test("shows current topic when threads exist", async () => {
      await switchThread("u1", "bot1", "work");
      const { reply, messages } = mockReply();
      await handleTopicCommand("u1", "bot1", "", reply);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Current topic: *work*");
    });

    test("switches to a new topic", async () => {
      const { reply, messages } = mockReply();
      await handleTopicCommand("u1", "bot1", "work", reply);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Created and switched to topic: *work*");
    });

    test("switches to an existing topic with message count", async () => {
      const thread = await switchThread("u1", "bot1", "work");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "msg1", threadId: thread.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "msg2", threadId: thread.id }));

      // Switch away then back
      await switchThread("u1", "bot1", "other");
      const { reply, messages } = mockReply();
      await handleTopicCommand("u1", "bot1", "work", reply);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Switched to topic: *work*");
      expect(messages[0]).toContain("2 messages");
    });
  });

  describe("a wiki page's Discuss thread (kind 'wiki')", () => {
    test("is left out of /topic and /topics, refused by /topic <name>, and skipped by /deltopic", async () => {
      await switchThread("u1", "bot1", "work");
      const wiki = await getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", () => "wiki: ferry timetable");
      const list = mockReply();
      await handleTopicCommand("u1", "bot1", "", list.reply);
      await handleTopicsCommand("u1", "bot1", list.reply);
      for (const m of list.messages) {
        expect(m).toContain("work");
        expect(m).not.toContain("ferry");
      }
      const sw = mockReply();
      await handleTopicCommand("u1", "bot1", "wiki: ferry timetable", sw.reply);
      expect(sw.messages[0]).toContain("wiki page's Discuss thread");
      expect((await getThreadById(wiki.id))!.isActive).toBe(false);
      const del = mockReply();
      await handleDelTopicCommand("u1", "bot1", "wiki: ferry timetable", del.reply);
      expect(del.messages[0]).toContain("Topic not found");
      expect(await getThreadById(wiki.id)).not.toBeNull();
    });
  });

  describe("handleTopicsCommand", () => {

    test("lists all threads", async () => {
      await switchThread("u1", "bot1", "work");
      await switchThread("u1", "bot1", "play");
      const { reply, messages } = mockReply();
      await handleTopicsCommand("u1", "bot1", reply);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("*work*");
      expect(messages[0]).toContain("*play*");
    });
  });

  describe("handleDelTopicCommand", () => {

    test("refuses to delete main", async () => {
      const { reply, messages } = mockReply();
      await handleDelTopicCommand("u1", "bot1", "main", reply);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Cannot delete");
    });

    test("deletes an existing topic", async () => {
      await switchThread("u1", "bot1", "work");
      const { reply, messages } = mockReply();
      await handleDelTopicCommand("u1", "bot1", "work", reply);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Deleted topic: *work*");

      const threads = await listThreads("u1", "bot1");
      expect(threads.find((t) => t.name === "work")).toBeUndefined();
    });

    test("claims only what went: a memory the retention sweep unlinked outlives its topic", async () => {
      const work = await switchThread("u1", "bot1", "work");
      for (const [content, age] of [["old", 91], ["new", 1]] as const) {
        const id = await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content, threadId: work.id }));
        await saveMemory({ userId: "u1", botName: "bot1", content: `from ${content}`, summary: content, tags: [], sourceMessageId: id });
        await getDb()`UPDATE messages SET created_at = NOW() - make_interval(days => ${age}) WHERE id = ${id}`;
      }
      await cleanupOldMessages(90);
      const { reply, messages } = mockReply();
      await handleDelTopicCommand("u1", "bot1", "WORK", reply);
      expect((await getRecentMemories(10, "bot1")).map((m) => m.content)).toEqual(["from old"]);
      expect(messages).toEqual(["Deleted topic: *WORK* (its messages, and the memories still linked to them).\nSwitched back to *main*."]);
    });

    test("says it switched to main only when the deleted topic was the active one", async () => {
      await switchThread("u1", "bot1", "work");
      await switchThread("u1", "bot1", "play");
      const { reply, messages } = mockReply();
      await handleDelTopicCommand("u1", "bot1", "Work", reply);
      expect(messages).toEqual(["Deleted topic: *Work* (its messages, and the memories still linked to them)."]);
      expect((await listThreads("u1", "bot1")).find((t) => t.isActive)?.name).toBe("play");
    });

    test("names the unsaved Jira drafts for the bot that writes them", async () => {
      await switchThread("u1", "Melosys", "work");
      const { reply, messages } = mockReply();
      await handleDelTopicCommand("u1", "Melosys", "work", reply);
      expect(messages).toEqual([
        "Deleted topic: *work* (its messages, the memories still linked to them, and any Jira drafts in it that were not saved).\nSwitched back to *main*.",
      ]);
    });

    test("reports not found for non-existent topic", async () => {
      const { reply, messages } = mockReply();
      await handleDelTopicCommand("u1", "bot1", "nope", reply);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Topic not found");
    });
  });
});
