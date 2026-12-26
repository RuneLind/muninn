import { saveMessage } from "../db/messages.ts";
import { getActiveThreadId } from "../db/threads.ts";

/** Store a message the owner was sent unasked, in their thread, so a reaction on it is found. */
export async function saveProactive(botName: string, userId: string, content: string, source: string, telegramMessageId: number): Promise<string> {
  const threadId = await getActiveThreadId(userId, botName);
  return saveMessage({
    userId, botName, role: "assistant", content, source, platform: "telegram", threadId, telegramChatId: userId, telegramMessageId,
  });
}
