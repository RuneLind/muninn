/**
 * The reader under `MUNINN_PROFILE=nais`, where only the `wiki-read` route
 * group is registered (`src/dashboard/route-groups.ts`).
 *
 * A dropped group takes its HTML surface with it: every control that would
 * reach a route with no handler (Hono 404) is HIDDEN rather than dimmed the way
 * a read-only root does. The one signal is the `<body>` class
 * {@link WIKI_READ_SLICE_CLASS}, stamped by the server. Three layers read it —
 * this is the index of all three:
 *
 *  1. **CSS** — {@link WIKI_READ_SLICE_HIDDEN_SELECTOR}, scoped to the class by
 *     {@link wikiReadSliceStyles}. CSS survives the re-renders that replace the
 *     breadcrumb, the answer pane and the rail.
 *  2. **Client guards** — {@link wikiToolsFlag} reads the same class; the
 *     reader uses it to skip the fetches whose panels are hidden (index
 *     coverage in `wiki-rail-controller.ts`, the start cards in `wiki-browser.ts`,
 *     Similar in `wiki-article-controller.ts`), to leave the Atlas tab out and to
 *     keep the rail on Connections (`switchConnTab`, article controller;
 *     {@link readSliceStartTab}).
 *  3. **Server omissions** — `renderWikiPage({ tools: false })`
 *     (`views/wiki-page.ts`) renders no agent-presence chip, withholds the host
 *     path from `window.__WIKI_ROOT__`, and the `/wiki` route resolves no ask
 *     bot and no gardener badge (`registerWikiReadRoutes`).
 *
 * The slice's paths are GET-only with three exceptions: `POST /api/wiki/answers`,
 * a colleague's answer to a `<Question>` card (answer cards PR 5, route group
 * `wiki-answers`), `POST /api/wiki/quiz/verdict`, a fag quiz verdict (P2,
 * same group), and `POST /api/wiki/start-search`, the search box of a wiki's
 * first page (same group; a read, sent as a POST so no proxy logs the text). The answer controls key on the page payload's `answers` flag,
 * the quiz's on the GET's `groups`, not on this class.
 */
import {
  STALE_COUNT_SURFACES,
  WIKI_READONLY_BLOCKED_SELECTOR,
  WIKI_READONLY_EGRESS_SELECTOR,
} from "./wiki-readonly-client.ts";

/** The `<body>` class the server stamps when the tool surface is absent. */
export const WIKI_READ_SLICE_CLASS = "wiki-read-slice";

/**
 * Every control or panel that reaches a route outside the read slice.
 *
 * The two read-only lists cover the write and egress controls by the same
 * attributes their handlers key on. The rest are the surfaces a read-only ROOT
 * still shows, because on a normal instance their routes exist.
 */
export const WIKI_READ_SLICE_HIDDEN_SELECTOR = [
  WIKI_READONLY_BLOCKED_SELECTOR,
  WIKI_READONLY_EGRESS_SELECTOR,
  // The Ask tab, its collapsed-strip opener and its body: `/api/wiki/ask`.
  '[data-conntab="ask"]',
  '[data-pane-open="ask"]',
  "#askBody",
  // The STALE tab and its body: `/api/wiki/stale` and its check routes are
  // tool-half routes (stale check PR 2a).
  '[data-conntab="stale"]',
  "#staleBody",
  // The Stale check's counts outside the tab (PR 2b): the article pill, the
  // rail badge, the home line and the home's Stale tab.
  ...STALE_COUNT_SURFACES,
  // The issue board (`/wiki/issues`) and the gardener (`/wiki/gardener`).
  "#wikiBoardLink",
  ".wiki-gardener-icon",
  // Discuss P1's «Ask Claude Code» (both controls) and its panel:
  // `POST /api/wiki/discuss/handoff` is in the dropped `wiki` group. The
  // passage control is the selection bar's item since Discuss v3 P1 (its id
  // in the bar, `data-selact` in the bar and the right-click menu alike).
  "#wikiDiscussHandoffBtn",
  '[data-selact="handoff"]',
  "#wikiDiscussHandoffPageBtn",
  "#wikiDiscussHandoffPanel",
  // Discuss v3 P5's Explained tab: its turns are the same thread's.
  '[data-conntab="explained"]',
  '[data-pane-open="explained"]',
  "#explainedBody",
  // P4's Apply and «Change the wording»: `POST /api/wiki/discuss/apply` is in the same group.
  "[data-discuss-apply]",
  "[data-discuss-reword]",
  // Discuss v3 P2: an inline card's «Open in chat ↗» (its follow-up box and
  // «⌘ Continue in Claude Code» are in the egress list above).
  "[data-sel-card-chat]",
  // Stamp on a provenance ghost row: `POST /api/wiki/provenance/stamp`.
  "[data-prov-stamp]",
  // The start view's Your work, What's new (digest) and Index (index-coverage, reindex)
  // cards, the rail's coverage footer and Similar: the client does not fetch
  // them under the read slice, and these stop an empty box from showing.
  "#wikiWhatsNew",
  "#wikiWorkCard",
  "#wikiIndexCard",
  "#wikiCoverageFoot",
  "#wikiSimilar",
].join(",");

/** CSS for the hidden set. `!important` because several of these controls set
 *  `display` inline when a render shows them. */
export function wikiReadSliceStyles(): string {
  const scoped = WIKI_READ_SLICE_HIDDEN_SELECTOR.split(",")
    .map((sel) => `body.${WIKI_READ_SLICE_CLASS} ${sel.trim()}`)
    .join(",\n    ");
  return `
    ${scoped} { display: none !important; }`;
}

/** Is the full wiki tool surface registered? False exactly when `<body>`
 *  carries {@link WIKI_READ_SLICE_CLASS} — the one signal the CSS reads too.
 *  No document (a unit test, the server) is the default instance. */
export function wikiToolsFlag(doc: unknown = (globalThis as { document?: unknown }).document): boolean {
  const body = (doc as { body?: { classList?: { contains(c: string): boolean } } } | undefined)?.body;
  return !body?.classList?.contains(WIKI_READ_SLICE_CLASS);
}

/** The overview tab to show: Atlas fetches `/api/wiki/atlas`, which the read
 *  slice does not register, so a stored or linked `view=atlas` lands on Hubs.
 *  So does `view=stale` where the Stale tab is absent (`stale` false: the read
 *  slice, or a read-only instance, D25). */
export function readSliceStartTab<T extends string>(tab: T, tools: boolean, stale = tools): T | "hubs" {
  if (!tools && tab === "atlas") return "hubs";
  return !(tools && stale) && tab === "stale" ? "hubs" : tab;
}
