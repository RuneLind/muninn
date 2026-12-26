/// <reference lib="dom" />
/**
 * What the chat holds still when something changes under the reader: the first
 * letter below the top edge that they can read, in a message or in what a
 * running turn has written.
 */
const MESSAGE = ".msg, .msg-streaming";
/** What comes, goes and changes by itself in one: the card under a paragraph and the line about the check. */
const PASSING = ".is-inline, .msg-source-note";
/** Pixels of a line that show below the top edge before it counts: fewer are only what hangs below its letters. */
const SHOWS = 4;

/**
 * Tells, after a change, how far down what the reader sees has moved. Without
 * a readable letter of a message on the screen that is the first other one, as
 * in a card that fills it, and when the letter held is gone, the message at
 * the top edge. Undefined when that is gone too.
 */
export function textAtTop(chat: HTMLElement): () => number | undefined {
  const { top, bottom } = chat.getBoundingClientRect();
  const isBelow = (n: Element | Range) => n.getBoundingClientRect().bottom > top + SHOWS;
  const find = (of: string, but: string): Range | undefined => {
    const range = document.createRange();
    for (const child of chat.children) {
      if (!child.matches(of) || !isBelow(child)) continue;
      const texts = document.createTreeWalker(child, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
        n instanceof Text ? NodeFilter.FILTER_ACCEPT : (n as Element).matches(but) || !isBelow(n as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
      for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
        range.selectNodeContents(node);
        if (!isBelow(range)) continue;
        const at = (i: number) => (range.setStart(node!, i), range.setEnd(node!, i + 1));
        let [from, to] = [0, node.length - 1];
        while (from < to) {
          const middle = (from + to) >> 1;
          at(middle);
          if (isBelow(range)) to = middle;
          else from = middle + 1;
        }
        // A line break has no place of its own.
        while (from < node.length && !node.data[from]!.trim()) from++;
        if (from === node.length) continue;
        at(from);
        if (isBelow(range)) return range.getBoundingClientRect().bottom <= bottom ? range : undefined;
      }
    }
  };
  const letter = find(MESSAGE, PASSING) ?? find("*", ":not(*)");
  const message = [...chat.children].find((n) => (n as HTMLElement).dataset.msgId && isBelow(n));
  // The range follows its letter when the text is cut or joined, and is empty when that is taken away.
  // Cut just before the letter it holds what was put there too, so the last box is the letter's.
  const places = () => [letter?.collapsed ? undefined : letter, message].map((n) => n && [...n.getClientRects()].pop()?.top);
  const was = places();
  return () => places().map((is, i) => (is === undefined || was[i] === undefined ? undefined : is - was[i]!)).find((by) => by !== undefined);
}
