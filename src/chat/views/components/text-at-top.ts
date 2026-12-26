/// <reference lib="dom" />
/**
 * What the chat holds still when something changes under the reader: the first
 * letter of a message below the top edge of what they see. Never one of the
 * parts that come, go and change by themselves: the card under a paragraph and
 * the line about the check.
 */
const PASSING = ".is-inline, .msg-source-note";

/** Tells how far down that letter is, now and after a change. Undefined when there is none, or it is gone. */
export function textAtTop(chat: HTMLElement): () => number | undefined {
  const top = chat.getBoundingClientRect().top;
  const range = document.createRange();
  const isBelow = () => range.getBoundingClientRect().bottom > top;
  const find = (message: Element): boolean => {
    const texts = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
      range.selectNodeContents(node);
      if (!isBelow() || node.parentElement!.closest(PASSING)) continue;
      const at = (i: number) => (range.setStart(node!, i), range.setEnd(node!, i + 1));
      let [from, to] = [0, node.length - 1];
      while (from < to) {
        const middle = (from + to) >> 1;
        at(middle);
        if (isBelow()) to = middle;
        else from = middle + 1;
      }
      // A line break has no place of its own.
      while (from < node.length && !node.data[from]!.trim()) from++;
      if (from === node.length) continue;
      at(from);
      if (isBelow()) return true;
    }
    return false;
  };
  const found = [...chat.children].some((n) => (n as HTMLElement).dataset.msgId && n.getBoundingClientRect().bottom > top && find(n));
  // The range follows its letter when the text around it is cut or joined, and is empty when the letter is taken away.
  return () => (found && !range.collapsed && range.startContainer.isConnected ? range.getBoundingClientRect().top : undefined);
}
