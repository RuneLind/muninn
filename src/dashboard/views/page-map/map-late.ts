/** What the server knows of the open page: asked for once, and no longer than the card is open. No DOM. */
import type { PageMapCard } from "../../../wiki/work-map/page-map-types.ts";
import { askWhileReading, within } from "./map-ask.ts";
import type { MapPage } from "./map-model.ts";

/** The answer, that none came, or that it is asked for again. */
export type Late = PageMapCard | "failed" | "again";

/** A card waits this long for its first lines, also while the wiki is read. */
export const CARD_MS = 15_000;
/** A failure is told so much later. Safari stops the open question when one goes to another page, and who goes should not see that as a failure. */
export const TELL_MS = 1_000;

const isCard = (answer: PageMapCard | null): answer is PageMapCard => typeof answer?.first === "string";

/** `tell` hears of the open page only. */
export function askForCards(ask: (page: MapPage, stop: AbortSignal) => Promise<Response>, tell: (what: Late) => void, limitMs = CARD_MS, tellMs = TELL_MS) {
  const known = new Map<MapPage, PageMapCard>();
  let open: MapPage | null = null, asking: AbortController | null = null;
  async function begin(page: MapPage): Promise<void> {
    const mine = (asking = new AbortController()), once = () => ask(page, mine.signal);
    const answer = await within(askWhileReading<PageMapCard>(once(), once, { stop: mine.signal }), limitMs).catch(() => null);
    mine.abort();
    if (isCard(answer)) known.set(page, answer);
    else await new Promise((told) => setTimeout(told, tellMs));
    if (asking !== mine) return;
    asking = null;
    tell(isCard(answer) ? answer : "failed");
  }
  return {
    /** The open page, or null when none is. */
    open(page: MapPage | null): void {
      if (page === open) return;
      asking?.abort();
      [open, asking] = [page, null];
      const has = page && known.get(page);
      if (has) tell(has);
      else if (page) void begin(page);
    },
    again(): void {
      if (!open || asking) return;
      tell("again");
      void begin(open);
    },
  };
}
