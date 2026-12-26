/**
 * Signs that nobody sees and that pasted text can hold: a soft hyphen, a
 * zero-width space, the marks for left-to-right and right-to-left, a word joiner
 * and a byte order mark.
 */
const UNSEEN = /[\u00AD\u200B\u200E\u200F\u2060\uFEFF]/g;

/** `text` without them, and the spaces they stood between as one. The joiners U+200C and U+200D change how two signs
 *  print (the people of a family emoji), so between two that are seen one stays; at an edge or beside a space it joins nothing. */
export const withoutUnseen = (text: string): string =>
  text
    .replace(UNSEEN, "")
    .replace(/([\u200C\u200D])[\u200C\u200D]+/g, "$1")
    .replace(/(?<!\S)[\u200C\u200D]|[\u200C\u200D](?!\S)/g, "")
    .replace(/\s+/g, " ")
    .normalize("NFC");

/** A cell as the reader sees it, `text` the reader's own way to print it: names that differ only in what nobody sees are one.
 *  `text` takes U+FEFF for a space, as JavaScript does: a word joiner stands in for it. */
export const asSeen = (raw: string, text: (raw: string) => string): string => withoutUnseen(text(raw.replaceAll("\uFEFF", "\u2060"))).trim();
