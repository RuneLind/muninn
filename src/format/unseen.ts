/**
 * Signs that nobody sees and that pasted text can hold: a soft hyphen, a
 * zero-width space, a left-to-right mark, a word joiner, a byte order mark, and
 * the two joiners U+200C and U+200D. Between two signs that are seen a joiner
 * changes how they print (the people of a family emoji), so there it stays.
 */
export const UNSEEN = /[\u00AD\u200B\u200E\u2060\uFEFF]|(?<![^\s\u00AD\u200B-\u200E\u2060])[\u200C\u200D]|[\u200C\u200D](?![^\s\u00AD\u200B-\u200E\u2060])/g;
