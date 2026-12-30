/**
 * Which sources a theme had the last time this browser opened it. A list and
 * not a day: a page can come into the map days after its own date. As for a
 * page's own marks (`tabBaseline`, `wiki-new-since.ts`), what was read when the
 * theme was first opened in this tab counts for the tab, so a reload keeps the marks.
 */
type Store = Pick<Storage, "getItem" | "setItem">;

export const THEME_SOURCES_KEY = "muninn.wiki.themeSources.v1";
export const THEME_SOURCES_TAB_KEY = "muninn.wiki.themeSourcesBefore.v1";

export interface ThemeOpened {
  wiki: string;
  theme: string;
  sources: readonly string[];
  /** The map's themes: the lists of all others go. */
  themes: ReadonlySet<string>;
}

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

/** The sources that were not there last time, none the first time. Keeps today's list for the next time. */
export function newSources({ wiki, theme, sources, themes }: ThemeOpened, storage: Store | undefined, session: Store | undefined): Set<string> {
  const all = record(read(storage, THEME_SOURCES_KEY));
  const lists = new Map(Object.entries(record(new Map(Object.entries(all)).get(wiki))).filter(([id, list]) => themes.has(id) && isList(list))) as Map<string, string[]>;

  const tabKey = `${THEME_SOURCES_TAB_KEY}\n${wiki}\n${theme}`;
  const ofTab = read(session, tabKey);
  let before = isList(ofTab) ? ofTab : inMemory.get(tabKey);
  if (!before) {
    before = lists.get(theme) ?? sources;
    inMemory.set(tabKey, before);
    write(session, tabKey, before);
  }

  lists.set(theme, [...sources]);
  write(storage, THEME_SOURCES_KEY, { ...all, [wiki]: Object.fromEntries(lists) });
  const known = new Set(before);
  return new Set(sources.filter((source) => !known.has(source)));
}
