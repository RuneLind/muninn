/** Signs that nobody sees and that text pasted from a document can hold: a soft
 *  hyphen, a zero-width space, a word joiner and a byte order mark. */
export const UNSEEN = /[\u00AD\u200B\u2060\uFEFF]/g;
