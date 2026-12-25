/**
 * The `startPage` block of a bot's `config.json`: a box on a wiki's first page
 * that finds pages while you type, or sends the question to this bot.
 * A new field is a line in {@link StartPageConfig} and one in {@link FIELDS}.
 */

export interface StartPageConfig {
  /** The wiki whose first page gets the box, by the name muninn serves it under. */
  wiki: string;
  /** The folders searched, from the wiki's root. */
  folders: string[];
  /** The line above the box. */
  heading: string;
  /** The line under the box. */
  note?: string;
  /** Example questions, also shown in the bot's empty chat. */
  examples: string[];
  /** The plain words of a note that waits for the experts («Not settled»): the `fag` group sees the pages that have one. */
  openNote?: string;
}

export const START_EXAMPLES_MAX = 4;
/** The most characters the box, the search and an example take. */
export const START_QUESTION_MAX = 300;
const OPEN_NOTE_MIN = 3;
const OPEN_NOTE_MAX = 100;

/** Where the box leaves the question for the chat: session storage, never the address. */
export const START_QUESTION_KEY = "muninn.startQuestion";
export interface StartQuestion {
  bot: string;
  q: string;
  /** When it was asked: the chat sends no old one. */
  at: number;
}

const REFUSED = Symbol("refused");
type Read = (value: unknown) => unknown;
type Shown = (text: string) => string;

const text: Read = (v) => (typeof v === "string" && v.trim() ? v.trim() : REFUSED);
const list = (item: Read, min: number, max = Infinity): Read => (v) => {
  if (!Array.isArray(v) || v.length < min || v.length > max) return REFUSED;
  const items = v.map(item);
  return items.includes(REFUSED) ? REFUSED : [...new Set(items)];
};
const folder: Read = (v) => {
  if (typeof v !== "string" || v.trim().startsWith("/")) return REFUSED;
  const parts = v.trim().split("/").filter((p) => p && p !== ".");
  return parts.length === 0 || parts.includes("..") ? REFUSED : parts.join("/");
};
const example: Read = (v) => {
  const read = text(v);
  return typeof read === "string" && [...read].length > START_QUESTION_MAX ? REFUSED : read;
};
/** Markup is taken away before a note is searched, so words that have any would never be found. */
const plainWords = (v: unknown, shown: Shown): unknown => {
  const read = typeof v === "string" ? v.normalize("NFC").trim().replace(/\s+/g, " ") : "";
  const { length } = [...read];
  return length >= OPEN_NOTE_MIN && length <= OPEN_NOTE_MAX && /[\p{L}\p{N}]/u.test(read) && shown(read) === read ? read : REFUSED;
};

const FIELDS: { [K in keyof Required<StartPageConfig>]: { read: (value: unknown, shown: Shown) => unknown; must: string; absent?: StartPageConfig[K] | null } } = {
  wiki: { read: text, must: "be the name of a wiki" },
  folders: { read: list(folder, 1), must: "be a list of folders inside the wiki" },
  heading: { read: text, must: "be a text" },
  note: { read: text, must: "be a text", absent: null },
  examples: {
    read: list(example, 0, START_EXAMPLES_MAX),
    must: `be a list of at most ${START_EXAMPLES_MAX} questions of at most ${START_QUESTION_MAX} characters`,
    absent: [],
  },
  openNote: { read: plainWords, must: `be plain words, ${OPEN_NOTE_MIN} to ${OPEN_NOTE_MAX} characters`, absent: null },
};

/** The block, or what is wrong with it: one wrong field refuses all of it. `shown` is a line without
 *  its markup (`shownLine` in `src/wiki/open-notes.ts`), handed in because the browser loads this file. */
export function parseStartPage(raw: unknown, shown: Shown): { startPage?: StartPageConfig; problems: string[]; unknown: string[] } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { problems: ['"startPage" must be an object'], unknown: [] };
  const block = raw as Record<string, unknown>;
  const problems: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(FIELDS)) {
    if (block[name] === undefined && field.absent !== undefined) {
      if (field.absent !== null) out[name] = field.absent;
      continue;
    }
    const value = field.read(block[name], shown);
    if (value === REFUSED) problems.push(`"startPage.${name}" must ${field.must}`);
    else out[name] = value;
  }
  const unknown = Object.keys(block).filter((k) => !(k in FIELDS));
  return problems.length ? { problems, unknown } : { startPage: out as unknown as StartPageConfig, problems, unknown };
}
