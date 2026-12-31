/**
 * Which sources, and which turns of its story, this browser has shown of a theme. A list and not a day: a page
 * can come into the map days after its own date. As for a page's own marks
 * (`tabBaseline`, `wiki-new-since.ts`), what was read when the theme was first
 * opened in this tab counts for the tab, so a reload keeps the marks.
 */
type Store = Pick<Storage, "getItem" | "setItem">;

export const THEME_SOURCES_KEY = "muninn.wiki.themeSources.v1";
export const THEME_SOURCES_TAB_KEY = "muninn.wiki.themeSourcesBefore.v1";
export const THEME_TURNS_KEY = "muninn.wiki.themeTurns.v1";
const THEME_TURNS_TAB_KEY = "muninn.wiki.themeTurnsBefore.v1";

export interface ThemeOpened {
  wiki: string;
  theme: string;
  sources: readonly string[];
}

/** The same for the theme's story: the first time is the first time it had one. */
export const openedTurns = ({ wiki, theme, turns }: { wiki: string; theme: string; turns: readonly string[] }, storage: Store | undefined, session: Store | undefined): ReadonlySet<string> =>
  opened({ wiki, theme, shown: turns }, THEME_TURNS_KEY, THEME_TURNS_TAB_KEY, storage, session);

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
export const openedSources = ({ wiki, theme, sources }: ThemeOpened, storage: Store | undefined, session: Store | undefined): ReadonlySet<string> =>
  opened({ wiki, theme, shown: sources }, THEME_SOURCES_KEY, THEME_SOURCES_TAB_KEY, storage, session);

function opened({ wiki, theme, shown }: { wiki: string; theme: string; shown: readonly string[] }, key: string, ofTabs: string, storage: Store | undefined, session: Store | undefined): ReadonlySet<string> {
  const all = record(read(storage, key));
  const lists = new Map(Object.entries(record(new Map(Object.entries(all)).get(wiki))).filter((entry): entry is [string, string[]] => isList(entry[1])));
  const stored = lists.get(theme);

  const tabKey = `${ofTabs}\n${wiki}\n${theme}`;
  const ofTab = read(session, tabKey);
  let before = isList(ofTab) ? ofTab : inMemory.get(tabKey);
  if (!before) {
    before = stored ?? shown;
    inMemory.set(tabKey, before);
    write(session, tabKey, before);
  }

  const has = new Set(shown);
  lists.delete(theme); // last in the order again
  lists.set(theme, [...shown, ...(stored ?? []).filter((one) => !has.has(one)).slice(0, GONE_KEPT)]);
  write(storage, key, { ...all, [wiki]: Object.fromEntries([...lists].slice(-THEMES_KEPT)) });
  return new Set(before);
}
