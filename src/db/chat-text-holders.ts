/**
 * The chat state's in-memory messages, so a delete of the rows can clear them.
 * `src/chat/state.ts` sits in a layer `src/db/` and the scheduler may not
 * import, so it registers itself here when its module loads. The activity feed
 * does not: a thread delete clears it directly, the sweep leaves it.
 */
export interface ChatTextHolder {
  /** Drop a deleted thread's messages. `threadId` is the database's lower-case id. */
  forgetThread(threadId: string): void;
  /** Drop messages written before `cutoffMs` (epoch ms). */
  forgetBefore(cutoffMs: number): void;
}

const holders = new Set<ChatTextHolder>();

export function registerChatTextHolder(holder: ChatTextHolder): void {
  holders.add(holder);
}

export function forgetThreadText(threadId: string): void {
  for (const h of holders) h.forgetThread(threadId);
}

export function forgetTextBefore(cutoffMs: number): void {
  for (const h of holders) h.forgetBefore(cutoffMs);
}
