/**
 * The find box outside the reader, but for the small piece every page has
 * (`find-box.ts`): the reader's own palette, with the names from the server.
 * Served at `FIND_BOX_PATH` and loaded at the first press.
 */
import type { FindBoxShared } from "./find-box.ts";
import { ownPagesOn } from "./wiki-find.ts";
import { closeFind, isFindOpen, openFind, setFindPort } from "./wiki-find-palette.ts";
import { everywhereHref, findRowStyles } from "./wiki-find-view.ts";
import { LAST_WIKI_KEY } from "./wiki-home.ts";

const shared: FindBoxShared = window.__find!;

/** The wiki this browser opened last, or "". */
function lastWiki(): string {
  try {
    return localStorage.getItem(LAST_WIKI_KEY) ?? "";
  } catch {
    return "";
  }
}

/** The page one is on. Not where the header has an unmarked link to this path: on another wiki's map, «Map» is a page to go to. */
const here = (): string => (document.querySelector(`body > header a[href="${location.pathname}"]:not([aria-current])`) ? "" : location.pathname);

const style = document.createElement("style");
style.textContent = findRowStyles();
document.head.appendChild(style);

setFindPort({
  names: { from: "server" },
  hrefFor: everywhereHref,
  onOpen: () => {},
  selfWiki: lastWiki,
  everywhere: () => true,
  ownPages: () => ownPagesOn(shared.own, here(), lastWiki()),
});
shared.code = {
  open: () => openFind(),
  close: () => {
    if (isFindOpen()) closeFind(false);
  },
};
const handed = shared.handOver?.();
if (handed) openFind(handed);
