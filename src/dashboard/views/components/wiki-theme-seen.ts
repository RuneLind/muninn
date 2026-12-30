/**
 * Which sources this browser has shown of a theme. A list and not a day: a page
 * can come into the map days after its own date. As for a page's own marks
 * (`tabBaseline`, `wiki-new-since.ts`), what was read when the theme was first
 * opened in this tab counts for the tab, so a reload keeps the marks.
 */
type Store = Pick<Storage, "getItem" | "setItem">;

export const THEME_SOURCES_KEY = "muninn.wiki.themeSources.v1";
export const THEME_SOURCES_TAB_KEY = "muninn.wiki.themeSourcesBefore.v1";

export interface ThemeOpened {
  wiki: string;
  theme: string;
  sources: readonly string[];
}

/** Of each wiki, the themes opened last. */
const THEMES_KEPT = 100;
/** Of each theme, besides the sources it has now. */
const GONE_KEPT = 200;

/** Where storage does not work. */
const inMemory = new Map<string, readonly string[]>();

const isList = (value: unknown): value is string[] => Array.isArray(value) && value.every((s) => typeof s === "string");

function read(storage: Store | undefined, key: string): unknown {
  try {
    return JSON.parse(storage?.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function write(storage: Store | undefined, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Full or blocked. The marks still hold for this page.
  }
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/**
 * For each time the reader opens a theme, and never for a repaint: returns the
 * sources that are not new, all of them the first time, and adds today's to what
 * is stored. A tab can stand on an older map, so nothing stored is taken away
 * because this map does not have it.
 */
export function openedSources({ wiki, theme, sources }: ThemeOpened, storage: Store | undefined, session: Store | undefined): ReadonlySet<string> {
  const all = record(read(storage, THEME_SOURCES_KEY));
  const lists = new Map(Object.entries(record(new Map(Object.entries(all)).get(wiki))).filter((entry): entry is [string, string[]] => isList(entry[1])));
  const stored = lists.get(theme);

  const tabKey = `${THEME_SOURCES_TAB_KEY}\n${wiki}\n${theme}`;
  const ofTab = read(session, tabKey);
  let before = isList(ofTab) ? ofTab : inMemory.get(tabKey);
  if (!before) {
    before = stored ?? sources;
    inMemory.set(tabKey, before);
    write(session, tabKey, before);
  }

  const has = new Set(sources);
  lists.delete(theme); // last in the order again
  lists.set(theme, [...sources, ...(stored ?? []).filter((source) => !has.has(source)).slice(0, GONE_KEPT)]);
  write(storage, THEME_SOURCES_KEY, { ...all, [wiki]: Object.fromEntries([...lists].slice(-THEMES_KEPT)) });
  return new Set(before);
}
