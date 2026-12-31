/// <reference lib="dom" />
/**
 * The browser half of the count of openings (`src/utils/opened-log.ts`): one
 * POST per opening of a page. It leaves out a tab that asked not to be counted
 * with `?count=off`, and a browser that shows that a program drives it: a
 * Playwright spec, or `playwright-cli` without a window. A program in a browser
 * with a window (`playwright-cli --headed`, an extension in someone's own Chrome)
 * looks like a person, so it has to say `?count=off`.
 */

import { sessionStore } from "./wiki-local-store.ts";

const OFF_KEY = "muninn.count.off";

/** `playwright-cli` hides `webdriver`, but its user agent says `HeadlessChrome`. */
const drivenByProgram = (nav: Pick<Navigator, "webdriver" | "userAgent">) => nav.webdriver === true || nav.userAgent.includes("Headless");

/**
 * Whether this opening counts. Call it before the page writes its own address:
 * `count=off` is read from there, and then remembered for the tab. A browser that
 * refuses storage forgets it at the next load, and nothing else.
 */
export function openingCounts(
  search: string = location.search,
  nav: Pick<Navigator, "webdriver" | "userAgent"> = navigator,
  store: Pick<Storage, "getItem" | "setItem"> | undefined = sessionStore(),
): boolean {
  let off = new URLSearchParams(search).get("count") === "off";
  try {
    if (off) store?.setItem(OFF_KEY, "1");
    else off = store?.getItem(OFF_KEY) === "1";
  } catch {
    /* storage refused */
  }
  return !off && !drivenByProgram(nav);
}

/** Send one opening. A failure is nobody's concern on the page: it is dropped. */
export function sendOpening(url: string, page: string): void {
  try {
    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ page }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* a fetch that throws at once */
  }
}
