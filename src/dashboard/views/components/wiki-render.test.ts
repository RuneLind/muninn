import { test, expect } from "bun:test";
import { renderWikiPage, getWikiAssets } from "../wiki-page.ts";
import ts from "typescript";
import { wikiClientScript } from "./wiki-client.ts";

/**
 * Guards the PR-5 refactor: the /wiki page's client logic moved from a
 * hand-written inline IIFE to a real bundled TS entrypoint. If the Bun.build of
 * `wiki-shell-client.ts` (and the `wiki-browser.ts` it imports) regresses
 * (syntax error, bad import), `renderWikiPage()`
 * rejects and this fails at render time — which is exactly when the route
 * would 500 in prod.
 */

test("wikiClientScript bundles to a non-empty IIFE", async () => {
  const js = await wikiClientScript();
  expect(js.length).toBeGreaterThan(1000);
  // String literals survive minification — a cheap sanity check that the real
  // entrypoint, not an empty stub, got bundled.
  expect(js).toContain("/api/wiki/pages");
  expect(js).toContain("/api/wiki/page?name=");
});

test("wikiClientScript bundles the client-side mermaid enhancer", async () => {
  const js = await wikiClientScript();
  // The enhance logic and the pinned CDN URL are reachable in the wiki client
  // bundle (so a headless-Chromium harness can exercise the render path).
  expect(js).toContain("code.language-mermaid");
  expect(js).toContain("https://cdn.jsdelivr.net/npm/mermaid@11.16.0/dist/mermaid.min.js");
});

test("renderWikiPage links the hashed script and stylesheet and carries the pane skeleton", async () => {
  const html = await renderWikiPage();
  const { js, css } = await getWikiAssets();
  expect(html).toContain("<!DOCTYPE html>");
  // Skeleton DOM ids the client script wires against.
  for (const id of ["wikiSearch", "wikiList", "wikiCount", "articleWrap", "connBody", "wikiSort"]) {
    expect(html).toContain(`id="${id}"`);
  }
  // Both assets are linked at their content-hashed URLs, and neither is inlined.
  expect(js.path).toMatch(/^\/wiki\/assets\/wiki\.[0-9a-f]{16}\.js$/);
  expect(css.path).toMatch(/^\/wiki\/assets\/wiki\.[0-9a-f]{16}\.css$/);
  expect(html).toContain(`<script src="${js.path}"></script>`);
  expect(html).toContain(`<link rel="stylesheet" href="${css.path}">`);
  expect(html).not.toContain(js.body.slice(0, 2000));
  expect(html).not.toContain(js.body.slice(-2000));
  expect(html).not.toContain(css.body.slice(0, 2000));
  // The hash is of the served bytes, and the script is the memoized bundle.
  expect(js.body).toBe(await wikiClientScript());
  expect(js.path).toContain(new Bun.CryptoHasher("sha256").update(js.body).digest("hex").slice(0, 16));
  expect(css.path).toContain(new Bun.CryptoHasher("sha256").update(css.body).digest("hex").slice(0, 16));
  // The stylesheet is the reader's (spot-check two of its rules).
  expect(css.body).toContain(".wiki-layout {");
  expect(css.body).toContain("--wiki-rail-w");
  // A plain script tag after the inline globals: no defer/async, so it runs
  // where the inline bundle did — after `window.__WIKI_*__` is set, before the
  // presence script.
  const at = html.indexOf(`<script src="${js.path}">`);
  expect(html.lastIndexOf("window.__WIKI_FIND_ROWS__", at)).toBeGreaterThan(0);
  expect(html.indexOf("wikiPresence", at)).toBeGreaterThan(at);
  // The old local esc() helper is gone (replaced by the shared escHtml).
  expect(html).not.toContain("function esc(s)");
  // No askBot => no "Answered by" line in the Ask tab.
  expect(html).not.toContain("Answered by");
});

test("renderWikiPage shows the Ask tab's resolved synthesis bot", async () => {
  const owner = await renderWikiPage({
    selected: "jarvis",
    askBot: { bot: "jarvis", connector: "claude-sdk", model: "claude-sonnet-5", origin: "owner" },
  });
  expect(owner).toContain("Answered by <strong>jarvis</strong>");
  expect(owner).toContain("claude-sdk · claude-sonnet-5");
  expect(owner).toContain("this wiki's owner");

  const fallback = await renderWikiPage({
    selected: "mimir",
    askBot: { bot: "melosys", connector: "copilot-sdk", model: "claude-sonnet", origin: "fallback" },
  });
  expect(fallback).toContain("Answered by <strong>melosys</strong>");
  expect(fallback).toContain("research-bot fallback");
});

// A size pin, so growth of the bundle every /wiki load fetches is a decision
// rather than drift. Measured 1,089,983 bytes (272,938 gzipped) on 2026-10-20;
// raise the bound in the PR that needs it. 2026-10-30: the effort page (work map
// P3) took it from 1,281,098 to 1,301,295 bytes (322,578 → 327,890 gzipped).
// 2026-10-31: the theme page (theme map P3) took it from 1,342,993 to
// 1,356,382 bytes (337,896 → 339,876 gzipped). 2026-11-03: the GitHub check's
// re-ask and «not refreshed» (your-work board P2) took it to 1,400,548 bytes.
// 2026-11-03: the board (your-work board P3) took it to 1,404,017 bytes.
// 2026-11-04: the card waiting on a selection (O5 gap 1) took it to 1,405,468 bytes.
// 2026-11-04: a Settled block on a page with no lane took it to 1,406,807 bytes.
// 2026-11-06: the decision inbox on the Your work card took it to 1,417,581 bytes,
// and its load-failure line and per-card sending state to 1,418,173, and its held repaints to 1,418,858.
// 2026-11-07: closing a card from the inbox (P3b: preview, Close, Still open) took it to 1,422,452,
// and its fix round (ruling hash, preview warnings, a validated kept-open store) to 1,423,473.
// 2026-11-07: wrapping the load-time code in `boot()` (wiki-browser split C1) took
// it from 1,423,508 to 1,426,483 bytes (357,829 → 358,552 gzipped); the readable
// decision inbox then took it to 1,428,716.
// 2026-11-07: the left pane in its own module behind a port (wiki-browser split C2)
// took it from 1,428,731 to 1,433,009 bytes (359,172 → 360,612 gzipped); the triage
// status line and its Details table (visibility PR 2) took it to 1,436,421.
// 2026-11-07: Run now on that line (visibility PR 3) took it to 1,438,444 bytes (361,992 gzipped).
// 2026-11-07: the STALE tab, the effort page and the ⋯ menus behind ports (wiki-browser
// split C3), merged onto that, took it to 1,440,459 bytes (363,876 gzipped).
// 2026-11-07: served as a hashed asset and built with `minify: true` (arch review
// 2026-11 B3): 1,436,421 -> 806,603 bytes (361,526 -> 271,805 gzipped). Every
// line above counts the unminified bundle; this pin and later ones the minified.
// 2026-11-08: merged with Run now, B2's moves and C3 (above): 809,410 bytes (273,708 gzipped).
// C4 (Ask to wiki-ask-controller.ts): 809,714 bytes, under the same pin.
// 2026-11-08, C5 (the article tools, right pane and series editor behind
// ports): 811,207 bytes (275,384 gzipped); the port reads (`deps.x()`) cost the bytes.
// 2026-11-08, render-richer PR 2 (reader shapes: number columns, verdict cells, the
// label grid, in the bundled formatWebHtml): 814,851 bytes (276,668 gzipped); its
// fix round 1 (id and date headers, traffic lights, the nowrap number span): 816,448 (277,205).
// 2026-11-08: mermaid in the reader's palette, readable size and the ⤢ view
// (wiki-mermaid.ts + mermaid-theme.ts): 819,709 bytes (278,693 gzipped); its fix
// round's categorical colours for every other diagram type: 824,039 (280,294 gzipped);
// its batch 2 (measured smallest text, the gantt redraw, the header search): 825,630;
// its batch 3 (dialog sizing, DOM id rescope, redrawn peek and card copies): 829,016 (281,928 gzipped).
// Merged with render-richer PR 2 (both sides above): 834,461 bytes (283,849 gzipped).
// Its fix round 2 (quadrant colours, the `;` classDef scanner, four dead theme
// variables removed): 835,319 bytes (284,202 gzipped).
// 2026-11-08, render-richer PR 3 (before → after chips in the bundled
// formatWebHtml, the section bar controller): 823,635 bytes (279,617 gzipped);
// its fix round 1 batch 2 (chip rules, quoted-title unchip): 825,675 (280,463);
// batch 3 (sliding reading line, reveal pin, title rule): 826,252 (280,699).
// Merged with the mermaid PR (#833, both sides above): 844,882 bytes (287,616 gzipped).
// PR 3's fix round 1 batch 4 (the chip's punctuation class): 845,061 (287,697).
// Fix round 2 batch 2 (opening-bracket class, day.month, unchip scope): 845,569.
// 2026-11-09, issue #623 (the Pages button and the rail panel's open, close and
// Escape in wiki-pane-toggle.ts): 846,217 bytes (288,039 gzipped).
// Its fix round 1 batch 1 (focus into and out of the panel, the menu's Escape): 846,591 (288,093).
// Batch 2 (closing on Back, on an effort link and on leaving the narrow width): 846,727 (288,154).
// Fix round 2 batch 1 (an Escape a menu already took, closing on the way to the start view): 846,684 (288,157).
// 2026-11-10, step Done (wiki-step-done.ts: the button, the preview panel, the write): 851,669 (289,849).
// Its fix round 1 batch 3 (pairing rows by source order and text, the reload guard, the panel's place): 853,205 (290,401).
// Batch 4 (Reload and the retry rule on a refusal, Escape and focus, each Done's name, the notice): 854,354 (290,712).
// Fix round 2 (pairing by lane order, aria-disabled, Reload after an answer that is not the route's): 854,712 (290,833).
// 2026-11-10, first-screen-claims P3 (the status date line beside the stale pill,
// `wiki-status-date.ts`): 857,625 bytes (291,880 gzipped), from 854,712.
// Its fix round 1 batch 1 (the line waits for the report, focus kept on the pill): 857,703 (291,903).
// Batch 2 (wording): 857,779 (291,963). Batch 3 (a merge that lost a field): 857,936 (292,034).
// Fix round 2 batch 1 (the line in a slot of its own, the focus code gone): 858,008 (292,035).
// Batch 2 (hover wording, one guard around the line's html): 858,042 (292,040).
// 2026-11-11: the find palette's query log (one POST per palette event) took it to 859,149.
// 2026-11-12, the <Check> tag (the trailing-tag strip in the list walker, the reader slot hook, the
// spec entry and the renderers' empty cases): 859,942 bytes (292,745 gzipped), from 859,282.
// Its fix round 1 (Check back in the tag sources, the lead sentence's code-span keep, the paired
// form's body): 860,073 (292,789). Fix round 2 (the lead sentence reads a line with no <Check> outside
// code with main's tag set): 860,258 (292,866).
// 2026-11-12, owner-step chips (enhanceStepChecks, checkChip and its glyph table): 861,690 bytes (293,395 gzipped), from 860,258.
// Its fix round 1 batch 3 (the chip after Done, a button with its reasons, no part of a copy): 862,338 (293,607).
// Its fix round 2 batch 3 (a one-glyph chip in a fixed box, the reasons as a placed popover): 863,930 (294,038).
// 2026-11-12, its class check (the native popover; the hand-written close rules gone, a frame watch, the
// Escape guard and the no-popover fallback added): 864,039 (294,161), so the pin moves to 865,000.
// 2026-11-12, the popover removed (the chip one glyph with its name and title): 861,919 (293,484),
// so the pin moves down to 862,000.
// 2026-11-13, «Remove N checked» (the lane button, its list preview, the shared write): 861,919 (293,484)
// -> 865,897 (294,423), so the pin moves to 866,000.
// 2026-11-13, its fix round 1 batch 2 (Escape on the lane button closes its panel): 866,050 (294,463),
// so the pin moves to 866,200.
// 2026-11-14, What's new batch mode (the collapsed «N pages changed» list per sync): 866,187 -> 866,440
// (294,614 gzipped), so the pin moves to 866,600.
// 2026-11-14, cross-page ids (wiki-cross-refs.ts: the run matcher, the endpoint step, the hover card,
// and core/cross-ref.ts): 866,440 -> 873,139 (296,789 gzipped), so the pin moves to 873,400.
// Its fix round 1 batch 2 (one peek card for both kinds; the copied card and its listeners gone):
// 873,251 -> 871,770 (296,543 gzipped), so the pin moves down to 872,000.
// 2026-11-14, live chips (wiki-live-facts.ts and core/live-facts-chip.ts): 871,770 -> 874,661
// (297,665 gzipped), so the pin moves to 875,000.
// 2026-11-15, the boot line on the Your work card (wiki-boot-line.ts): 875,926 bytes (298,074 gzipped),
// so the pin moves to 876,200.
// Its fix round (an unchanged line left in place, asks only while the card shows, an abort bound):
// 876,593 (298,292 gzipped), so the pin moves to 876,800.
// 2026-11-15, the boot line's peer rows (one row per machine in the block): 877,813 (298,680 gzipped),
// so the pin moves to 878,000.
// Its fix round 1 batch 2 (a reason-only change sets the row's title in place): 878,104 (298,801 gzipped),
// so the pin moves to 878,300.
// 2026-11-18, Discuss P1's «Ask Claude Code» (wiki-discuss-handoff.ts, wiki-discuss-text.ts and the
// shared locate-key.ts and discuss-bounds.ts): 887,956 bytes (302,393 by Bun.gzipSync), so the pin moves to 888,200.
// Its fix round 1 batch 4 (no context in a peek card, off when the page is left): 888,272 (302,447 gzipped),
// so the pin moves to 888,400.
// Its fix round 2 batch 2 (the selection read on activation, a cheap check on each settle): 888,519
// (302,574 gzipped), so the pin moves to 888,600.
// 2026-11-19, Discuss P1b (the reader's labels out of the context; an untitled fold's «Details» still its
// ref title): 888,713 (302,638 gzipped), so the pin moves to 888,900.
// Its fix round 1 batch 1 (a body-less Verdict, a resolved Callout's row, an AnnotatedCode's file name
// skipped): 889,003 (302,696 gzipped), so the pin moves to 889,200.
// 2026-11-19, Discuss P3's tab (wiki-discuss-tab.ts, wiki-discuss-state.ts, «Ask here» in the panel):
// 901,059 (306,466 gzipped), so the pin moves to 901,200.
// Its fix round 1 batch 2 (the chip reveals the passage's own range, the copy the reader selected,
// a DecisionLog selection by its rendered text): 903,750 (307,511 gzipped), so the pin moves to 903,900.
// Its fix round 1 batch 3 (the box kept until the turn is accepted, finished turns left alone while one
// streams, no follow-scroll while a press is held in the tab): 904,965 (307,983 gzipped), so the pin
// moves to 905,100.
// Its fix round 1 batch 4 (a paint keeps the read-only placeholder, the two rules-file refusals' words):
// 905,430 (308,160 gzipped), so the pin moves to 905,600.
// Its fix round 2 batch 1 (the chip's reveal event from an element at the passage, every scroller
// on both axes brought to it): 906,477 (308,465 gzipped), so the pin moves to 906,600.
// Its fix round 2 batch 2 (copies scored on the context's own reading, the kept selection held weakly,
// a streaming turn patched part by part): 907,204 (308,700 gzipped), so the pin moves to 907,400.
// Its fix round 2 batch 3 (following resumes after a press that began at the bottom; a press ended by a
// context menu or a blur): 907,528 (308,790 gzipped), so the pin moves to 907,700.
// Its fix round 3 (the copies scored on one reading of the article, sliced per copy): 908,038
// (308,995 gzipped), so the pin moves to 908,200.
// 2026-11-20, Discuss P4 (the proposed edit's diff card, Apply, «Change the wording», Discard and the
// block mark): 914,963 (310,964 gzipped), so the pin moves to 915,100.
// Its fix round 1 batch 4 (the tab kept after Apply, the applied note focused, retry after a refusal,
// a lost Apply answer checked): 917,836 (311,838 gzipped), so the pin moves to 918,000.
// Its fix round 1 batch 5 (the replaced text painted as a CSS highlight, the copy picked by context, a
// closed Fold opened; «Change the wording» keeps the draft): 919,006 (312,292 gzipped), so the pin moves to 919,100.
// Its fix round 2 batch 1 (`markdownMarkup` added to markdown-ast.ts, which the client bundles): 919,198
// (312,340 gzipped), so the pin moves to 919,300.
// Its fix round 2 batch 4 (the reveal after Apply found by the new text's words and the edit's context):
// 919,203 -> 919,300 (312,373 gzipped), so the pin moves to 919,400.
// Its fix round 2 batch 5 (markdownWords reads code spans, autolinks and fences; a mark broken by a
// later text-node replacement is found again): 920,001 (312,613 gzipped), so the pin moves to 920,100.
// 2026-11-22, architecture review B1 (F7: the inbox's Close warns when the commit failed): 920,198,
// so the pin moves to 920,300.
// 2026-11-22, architecture review A3 (F70: the article head's url gated with isSafeLinkHref): 920,458,
// so the pin moves to 920,600.
// 2026-11-22, architecture review A1 (F26/F57: the one anchor resolver and the HTML tokenizer the
// glossary pass uses): 921,852, so the pin moves to 922,000.
// 2026-11-22, architecture review B4 (F49: inbox answers carry a questionHash; the note survives a
// 409): 923,349, so the pin moves to 923,500.
// 2026-11-22, architecture review A4 (F30: one linear wikilink matcher, linear code-span closers),
// rebased on B4 and B6: 926,663, so the pin moves to 926,800.
// 2026-11-22, architecture review A2 (F29/F53/F54/F71: distinct sentinel delimiters, the parked link
// tag, and the formatter and the Ask confidence pass skipping rendered code): 923,243 (316,290 gzipped), so the pin moves to 923,400.
// A2 fix round 1 (a parked link tag read as a tag by the chip pass, U+0001 dropped with NUL from
// untrusted text): 923,617 (316,439 gzipped), so the pin moves to 923,618.
// A2 fix round 1 batch 2 (the Ask stream drops NUL and U+0001, an angle-bracket link with a parked
// code span stays as written): 923,689 (316,466 gzipped), so the pin moves to 923,690.
// A2 rebased on A4 (#893): 928,661, so the pin moves to 928,800.
// 2026-11-22, architecture review B5 (F11: the unavailable stale-count state on every surface), rebased on A2: 929,616,
// so the pin moves to 929,800.
// 2026-11-25, Discuss v2 PR 4 (the pane on the page's thread: the thread read, the bar, the user
// picker, «Earlier discussions»): 938,812 (318,825 gzipped), so the pin moves to 939,000.
// PR 4 fix round 1 batch 1 (the thread read's generation guard, the «Earlier discussions»
// left-out hints): 939,350 (318,989 gzipped), so the pin moves to 939,500.
// PR 4 fix round 1 batch 2 (the wiki's bot kept from a refusal, a failed Start over or Delete kept
// apart from the read's error): 939,536 (319,026 gzipped), so the pin moves to 939,600.
// PR 4 fix round 1 batch 3 («Earlier discussions» replaces the stored edit marker): 939,725
// (319,086 gzipped), so the pin moves to 939,800.
// PR 4 fix round 2 (an old one-shot turn's edit block found as the server finds it, which
// brings `extractJson` and the fence reader into the bundle): 941,764 (319,985 gzipped),
// so the pin moves to 941,800.
// 2026-11-25, Discuss v2 PR 5 (the selection menu: its bar and right-click menu, the inline cards
// for Explain, Where else and History, and the key chips, which bring `parseKeyKinds`' grammar check
// and `classifyKey` into the bundle): 961,034 (326,737 gzipped), so the pin moves to 961,100.
// PR 5 fix round 1 batch 1 (Enter's owners, the selection's end node, the read slice's hidden
// actions left out of the bar): 962,255 (327,162 gzipped), so the pin moves to 962,300.
// PR 5 fix round 1 batch 2 (an inline card's Apply and «Change the wording» show the Discuss tab, the
// card let through the DecisionLog fold): 962,365 (327,251 gzipped), so the pin moves to 962,400.
// PR 5 fix round 1 batch 3 (the classic Explain streamed into an inline card where the thread cannot
// take the turn, the mentions answers' freshness window): 964,800 (328,019 gzipped), so the pin moves to 964,900.
// PR 5 fix round 1 batch 4 (a card put back after a render of its page, the keyboard's menu and its
// arrows, the bar hidden off-screen and the menu closed on a scroll): 967,485 (328,936 gzipped), so the
// pin moves to 967,600.
// PR 5 fix round 2 batch 1 (Enter's owners narrowed to real controls, the menu kept open on a scroll
// beside the selection, no-agent Explain in the inline card, the Ask-view Explain removed): 968,164
// (329,123 gzipped), so the pin moves to 968,300.
// PR 5 fix round 2 batch 2 (an inline Apply's outcome on the tab once its card is gone, the strict
// re-attach finder, the free-phrase texts): 969,237 (329,479 gzipped), so the pin moves to 969,400.
// PR 5 class check (the held passage read in DOM order, a new inline turn held off while an Apply
// is unsettled, a card shown with its text, the scroll check on the whole selection): 971,454
// (330,241 gzipped), so the pin moves to 971,500.
// RunChecklist steps as in-page ref targets (the peek's step branch): 972,225 (330,506 gzipped), so the
// pin moves to 972,300. Its fix round 1 batch 2 (block anchors reserve authored ids): 972,317
// (330,491 gzipped), so the pin moves to 972,400.
// 2026-11-26, Discuss v2 PR 6 (the key peek and the Trace card: `wiki-key-trace.ts`, its model and the
// mentions fetch, the only modules it adds): 986,426 (334,765 gzipped), so the pin moves to 986,500.
// Its fix round 2 batch 4 (the Trace card's poll read again after a failure, ended on a gone thread
// or a refusal, its read aborted with the card): 988,101 (335,407 gzipped), so the pin moves to 988,200.
// Its class check C (reads stopped by a send, the read's reason classified, a no-range card dropped by
// a render): 988,870 (335,629 gzipped), so the pin moves to 988,900.
// Its class-check sweep B (the before → after rule reads a chip's sentinel as nothing): 988,985
// (335,694 gzipped), so the pin moves to 989,000.
// 2026-11-27, Discuss pane room PR 1 (the right pane's drag handle `wiki-pane-resize.ts` and its width
// rules, the Trace box's «Send» sync, the pane answer's breakable paths): 991,743 (336,305 gzipped),
// so the pin moves to 991,800.
// 2026-11-27, the mentions phase's words, shared with the Trace card (`discussPhaseWords`): 991,866
// (336,328 gzipped), so the pin moves to 991,900.
// 2026-11-27, the Discuss tool group, model line and «as <name> ▾» (`src/wiki/discuss-tool-line.ts`
// joins the bundle): 998,618 (338,579 gzipped), so the pin moves to 998,700. Its fix round 1 batch 1
// (a page re-read for a user picked elsewhere, the card's owner kept, the two pickers apart): 998,873
// (338,667 gzipped), so the pin moves to 999,000. Batch 2 (a cut path keeps its head, top-level keys
// only): 999,171 as the test measures it, so the pin moves to 999,300.
// Fix round 2 batch 1 (a send names the user of its thread's read, only a pick keeps a user, a page
// follows a pick when shown): 999,339 as the test measures it, so the pin moves to 999,400.
// Round 2's state-table rebuild (R1–R6 in wiki-discuss-tab.ts) and the server-made tool lines:
// 1,000,407 as the test measures it, so the pin moves to 1,000,500.
// 2026-11-27, a Discuss send's «still waiting» line (`whenSlow`, `DISCUSS_WAITING_*`): +633 bytes
// measured from a script (1,000,301 → 1,000,934), so the pin moves by that, to 1,001,133.
// 2026-11-28, Discuss v3 P1 who answers (the bar's tooltip, the who box, the light read, the posted-id rule): 1,012,727 (343,004 gzipped), so the pin moves to 1,012,800.
// 2026-11-28, Discuss v3 P2 follow-up (the card's turns, box, Collapse, Copy answer, Continue, held passage): +5,338 bytes to 1,018,065 (344,637 gzipped), so the pin moves to 1,018,200.
// 2026-11-28, P2 fix round 1 (a stored follow-up takes its origin's context): +211 bytes to 1,018,276 (344,703 gzipped), so the pin moves to 1,018,400.
// 2026-11-28, P2 fix round 1 batch 2 (Continue on the newest answered turn, the card's own prompt box, a closed card's refused turn off the tab): +256 bytes to 1,018,532 (344,832 gzipped), so the pin moves to 1,018,700.
// 2026-11-28, P2 fix round 1 batch 3 (the card's Send waits, with its reason, on any running turn or Apply): +457 bytes to 1,018,989 (344,914 gzipped), so the pin moves to 1,019,100.
// 2026-11-28, Discuss v3 P3 (Put this in the page, the edit kept on the card, the overtaken edit, the card re-placed at the applied text): +3,277 bytes to 1,022,301 (345,872 gzipped), so the pin moves to 1,022,400.
// 2026-11-28, P3 fix round 1 batch 1 (an applied edit's words read as one markdown line, a copy not told apart declines, a folded card unfolds on its Apply's render): +845 bytes to 1,023,146 (346,116 gzipped), so the pin moves to 1,023,300.
// 2026-11-28, P3 fix round 1 batch 2 (the reword mark goes with its prompt, an unsettled Apply keeps its controls and holds every send when a newer turn arrives): +329 bytes to 1,023,475 (346,241 gzipped), so the pin moves to 1,023,600.
// 2026-11-29, P3 class check (round 3: markdownWords's line rules read the mark-free line, marks put back by offset): +270 bytes from dd66c475 (1,023,552) to 1,023,822 (346,469 gzipped), so the pin moves to 1,023,900.
// 2026-11-29, Discuss v3 P5 Explained (the tab, the ✨ marks, the placing bar, a card opened again, links in, «On other pages»): +12,014 bytes from 70902131 (1,023,822) to 1,035,836 at 9cc57dba (350,573 gzipped), so the pin moves to 1,036,000.
// 2026-11-29, P5 fix round 1 batch 1 (the full read outranks the light read, a card shown previews its edit): +827 bytes to 1,036,663 (350,841 gzipped), so the pin moves to 1,036,800.
// 2026-11-29, P5 fix round 2 (the light read writes display data only; light turns settled against the thread a send posts to): +181 bytes to 1,036,844, so the pin moves to 1,037,000.
// 2026-11-29, P5 fix round 1 batch 2 (one reopen policy: a link, the memo and an Apply's end never replace an open card; the memo is a reload's only): +1,682 bytes from 3fe31b5f (1,036,844) to 1,038,526 (351,508 gzipped), so the pin moves to 1,038,700.
// 2026-11-29, P5 fix round 1 batch 2 correction (an Apply's end replaces an idle card, never a draft or a running turn; graph mode and a streaming classic card read): +379 bytes from 8e1b7117 (1,038,526) to 1,038,905 (351,641 gzipped), so the pin moves to 1,039,100.
// 2026-11-29, P5 fix round 1 batch 3 («current» is the newest passage group everywhere; the Explained tab's loading and unread lines; a link to a whole-page turn ends on the Discuss tab): +789 bytes from 6227d924 (1,038,905) to 1,039,694 (351,882 gzipped), so the pin moves to 1,039,900.
// 2026-11-29, P5 fix round 1 batch 4 (an applied edit's side cut at a zone, the mark with the card right after an Apply, a mark that keeps the chips' anchors, the crumb compared by text): +795 bytes from c919b041 (1,039,694) to 1,040,489 (352,190 gzipped), so the pin moves to 1,040,600.
// 2026-11-29, P5 fix round 1 batch 4 correction (the placing bar stays two-sided for an applied edit; the zone-cut relaxation removed): -147 bytes from b7f42e86 (1,040,489) to 1,040,342 (352,113 gzipped), so the pin moves to 1,040,500.
// 2026-11-29, P5 fix round 2 batch 2 (an Apply's reopened card only where its passage shows; the load's page is the first page rendered; a re-read with no read turns says loading): +258 bytes from 365e0276 (1,040,321) to 1,040,579 (352,175 gzipped), so the pin moves to 1,040,700.
// 2026-12-03, the quiet header (status line, «Om siden», «Mer» and its popover, `wiki-quiet-header.ts`): 1,044,212 bytes at dd584088, and its fix round 1 batch 1 (focus leaving «Mer» closes it, Escape only its own) 1,044,498 (353,245 gzipped), and «Mer» rebuilt as a disclosure (its popover's focus machinery gone) 1,043,351 (352,942 gzipped), and fix round 1 batch 3 (the date from `updated` only, the stale pill's moves keep focus and a press, graph mode holds «Om siden» open) 1,044,321 (353,302 gzipped), and fix round 1 batch 4 (the lens switch on every article page with its key named, the 78ch measure on top-level and fold prose only) 1,044,668 (353,564 gzipped), and fix round 1 batch 7 («Mer» before the tools, a same-lens re-apply leaves it open, late bar items before the legend row) 1,044,843 (353,641 gzipped), and fix round 1 batch 8 (focus placed once on a lens change, «Mer»'s title per lens) 1,045,211 (353,749 gzipped), and fix round 2 batch 1 (the stale pill's press deferral and the body's reading-width rules removed) 1,045,094 (353,681 gzipped), so the pin moves to 1,045,200.
// 2026-12-04, reader calm PR 2 (answer first: the viewer's lanes opened once and carried over an in-place reload, the status rows' «Vis alle N radene», the folds' counts): 1,047,812 bytes (354,547 gzipped), so the pin moves to 1,048,000.
// 2026-12-04, reader calm PR 2 fix round 1 batch 3 (Done and the check chips pair blocks by their source index, `data-nm-src`): +506 bytes from 36d5f866 (1,047,891) to 1,048,397 (354,768 gzipped), so the pin moves to 1,048,500.
// 2026-12-04, reader calm PR 2 fix round 1 batch 4 (a reveal into a folded status row shows its block, an in-place reload keeps the expanded blocks, the cut folds the prose and lists after it): +1,143 bytes from 24cd6469 (1,048,397) to 1,049,540 (355,245 gzipped), so the pin moves to 1,049,700.
// 2026-12-04, reader calm PR 2 fix round 1 batch 5 (Discuss reads the moved «Oppfølging» block at its source place; Back/Forward's place keeps the lanes' and status rows' state): +1,609 bytes from a2be55a5 (1,049,540) to 1,051,149 (355,823 gzipped), so the pin moves to 1,051,300.
// 2026-12-04, reader calm PR 2 fix round 2 batch 1 (a range reveal fires from both ends; a chip's offset skips comment siblings): +171 bytes from a2e7736a (1,051,149) to 1,051,320 (355,875 gzipped), so the pin moves to 1,051,500.
// 2026-12-05, effort headings PR 1 with its fix rounds (the heading painter, the ⓘ popover with its close and refill rules, the derived-from tree): +7,869 bytes from 91fc0128 (1,051,320) to 1,059,189 at 1a3f3c43 (358,660 gzipped), so the pin moves to 1,059,300.
// Its class check (one focus rule for every popover close, a document scroll follows): +323 bytes to 1,059,512 at f5389141, so the pin moves to 1,059,600.
// 2026-12-05, effort headings PR 2 (the rail follows the lens: Overview rows, the heading's summary line, the Overview/All switch and «?» on Activity, the lens seam): +4,806 bytes from 6c74d93b (1,059,512) to 1,064,318 (360,492 gzipped), so the pin moves to 1,064,400.
// 2026-12-05, «Earlier work» shelf PR 1 with fix rounds 1–2 (the shelf row, its labels, an open end as a heading, a finished series as one line; the shelf's key stored explicitly and uncapped): +5,931 bytes from a8f36776 (1,064,283 measured there; the pin line above recorded 1,064,318) to 1,070,214 (362,188 gzipped), so the pin moves to 1,070,300.
// 2026-12-05, «Earlier work» PR 2 (a series one effort fold holds 40% of drawn at that fold's foot; the shelf's census line names the folds): +2,261 bytes from f8500eac (1,070,214) to 1,072,475 (362,950 gzipped), so the pin moves to 1,072,600.
// 2026-12-06, WIKI_MODEL_ROOTS (PR 938: a listed root's own blocked-click toast and "Asking here is off" placeholder, and the `__WIKI_MODEL_ALLOWED__` flag reader): +342 bytes from 1,072,475 to 1,072,817 at 16efef52 (363,130 gzipped), so the pin moves to 1,072,900.
// 2026-12-06, page header PR 1 (one two-row header in both lenses, Overview's one bar date, `m` for «Mer» and the `?` keys sheet, `wiki-bar-dates.ts` and `wiki-key-sheet.ts`): +3,898 bytes from 829da60d (1,072,817) to 1,076,715 (364,459 gzipped), so the pin moves to 1,076,800.
// Its fix round 1 batch 1 (the keys sheet opaque, closed on a page change, a drag out of it no outside click): +167 bytes to 1,076,882 (364,502 gzipped), so the pin moves to 1,076,900.
// Its fix round 1 batch 3 (the keys sheet names Ctrl K off a Mac): +96 bytes to 1,076,978 (364,554 gzipped), so the pin moves to 1,077,000.
// Its fix rounds (to the Explained crumb's removal from the bar): 1,076,112 bytes (364,275 gzipped), so the pin moves to 1,076,200.
// 2026-12-06, page header PR 2 («On this page» in «Mer», the status line's age and reason, Overview's trail leaf on scroll, the section bar's ticks, the chips row's dedup, `wiki-page-marks.ts` and `wiki-meta-chips.ts`): +7,397 bytes from 8831a1a5 (1,076,112) to 1,083,509 (366,893 gzipped), so the pin moves to 1,083,600.
// Its fix round 1 batch 1 (the row's repaint compares what it wrote, a failed load empties it, an explainer mounts it): +344 bytes to 1,083,853 (366,958 gzipped), so the pin moves to 1,084,000.
// Its fix round 1 batches 2–5 (the chips' words from the status line and countPillLabel, the legend's mark lines, the chip's age under a late line, a peek's clone counted nowhere): +273 bytes to 1,084,126, so the pin moves to 1,084,300.
// 2026-12-06, page header PR 3 (the effort card and the series card in place of the timeline, `wiki-head-card.ts`): +3,045 bytes from 0b2fde3f (1,084,298) to 1,087,343, so the pin moves to 1,087,500.
// Its fix round 1 batches 1–2 (headCardMap, state words, the bar's spoken label, the tie rule): 1,087,664, so 1,087,800.
// Its fix round 1 batch 3 (the card strip's div head, `runTimeLabel`): 1,087,832, so 1,088,000.
// Its fix round 1 batch 4 (focus kept across the card's repaint, `aria-current`): 1,088,058, so 1,088,200.
// Fix round 2 batch 1 (the run on the Oslo clock, `refocusSelector`): 1,088,450, so 1,088,600.
// The class check at fix round 3 (focus found again by kind, key and occurrence, `focusSpotOf`): 1,088,620, so 1,088,800.
// Focus occurrence counted per prose section (`FOCUS_SECTIONS`): 1,089,102, so 1,089,300.
// A modified click on a page link left to its href (`leavesToHref`), on top of #943: 1,089,488, so 1,089,600.
// The header follow-up (dates on row 1, «Mer» remembered per lens, the leaf back to the top), on top of #944: 1,090,798; PR 947 fix round 1 batch 1 (placeBarRow1 measures row 1): 1,091,909; batch 2 (the bar's words in the wiki's language): 1,092,179, so 1,092,400.
const WIKI_CLIENT_MAX_BYTES = 1_092_400;

// The quiet header's «Mer» is a disclosure toggled by its own button (PR 930):
// the popover it replaced guessed through document listeners and timers when a
// tool's surface closed, and every fix round of that machinery shipped a defect.
test("wiki-quiet-header.ts adds no document or window listener and starts no timer («Mer»'s popover machinery, PR 930)", async () => {
  const src = await Bun.file(new URL("./wiki-quiet-header.ts", import.meta.url)).text();
  expect(src).not.toMatch(/document\s*\.\s*addEventListener/);
  expect(src).not.toMatch(/window\s*\.\s*addEventListener/);
  expect(src).not.toMatch(/\bset(Timeout|Interval)\s*\(/);
});

test("wikiClientScript stays under its size pin", async () => {
  const js = await wikiClientScript();
  expect(Buffer.byteLength(js)).toBeLessThan(WIKI_CLIENT_MAX_BYTES);
});

// Ratchets on the reader shell while it is split into controllers (mimir plan
// muninn-wiki-browser-split): each number may only FALL. Raise one only in the
// PR that needs it, with a dated line saying why, like the size pin above.
// Lines: the line breaks TypeScript sees (its 0-based index of the last line),
// which for a file ending in a newline is every physical line, comments and
// blanks included, so adding any line moves it.
// Lets: `let` statements directly at the top level of the module.
// Vars: any `var` whose function scope is the module fails outright, however
// deeply it sits in top-level blocks (if, try, for, plain braces), because it
// hoists to module scope and would otherwise dodge the `let` count. A `var`
// inside a function, method, arrow, class body or namespace is not module state.
// 2026-11-07, C1 baseline: 10,703 lines; 119 module-level `let`s (104 before C1,
// plus the 14 effectful consts that became `let x!: T` and `booted`).
// 2026-11-07, C2 (the left pane to `wiki-rail-controller.ts`, shared state to
// `wiki-shell-state.ts`): 8,850 lines; 103 module-level `let`s. Its fix round
// (the Group menu's focus helpers to the rail, the shared pills to a leaf): 8,773.
// 2026-11-07, C3 (the STALE tab, the effort page and the ⋯ menus to their own
// controllers, the toolbar's boot code to the rail): 7,384 lines; 71 lets.
// 2026-11-08, C4 (the Ask tab to `wiki-ask-controller.ts`): 4,994 lines; 62 lets.
// 2026-11-08, C5 (the article tools and right pane to `wiki-article-controller.ts`,
// the series editor to `wiki-series-controller.ts`): 3,458 lines; 51 lets.
// 2026-11-08, follow-up (the work-map cache to `wiki-work-map-cache.ts`, four
// `RailDeps` relays gone): 3,450 lines; 51 lets.
// 2026-11-08, render-richer PR 3: the section bar's import and its one mount
// call after each page render (the bar lives in `wiki-section-bar.ts`): 3,452.
// 2026-11-09, issue #623: `closeRailPanel()` in `loadPageByRelPath`, where a
// rail row's click lands, and in `goToStart`, where its footer link does: 3,454.
// 2026-11-10, step Done: its import and one call beside the 🧭 buttons (the
// control lives in `wiki-step-done.ts`): 3,456. Its fix round 1 batch 3: the
// page view the write's reload is guarded by: 3,458.
// 2026-11-22, architecture review B6 (F22: the six view entries' teardown in one
// `leaveView` behind `enterView`, `pageViewSeq`/`pageFetchSeq` gone): 3,409; 49 lets.
// Its fix round 2: 3,411, the two comment lines saying which view stays live.
// 2026-12-03, the quiet header: the bar's tools container and «Mer», the status
// line and «Om siden» in the head, their imports (the parts live in
// `wiki-quiet-header.ts`, the lens rule in its `applyHeaderLens`), and its fix
// round 1 batch 3 (graph mode holds «Om siden» open, `g`'s comment): 3,415.
// 2026-12-04, reader calm PR 2: an in-place reload carries the lanes' open
// state to `enhanceReportBlocks` (the state lives in `wiki-report-blocks.ts`): 3,417.
// Its fix round 1 batch 4: the status blocks' expanded state carried the same
// way (its import and the option; the state lives in `wiki-lens.ts`): 3,419.
// 2026-12-05, effort headings PR 2: the rail's lens — one import, the listing
// adoption's call and the page render's re-resolve (the state lives in
// `wiki-rail-lens.ts`), and `chooseReaderLens` in `RailDeps`: 3,423.
// 2026-12-06, page header PR 1: the bar's date slots moved to
// `wiki-bar-dates.ts`, the `m`/`?` keys live in `wiki-key-sheet.ts`: 3,391.
// Its fix round 1 batch 1: the keys sheet closes on a page render and on the start view: 3,393.
// 2026-12-06, page header PR 2: the chips row's badge and tags moved to
// `wiki-meta-chips.ts`, «On this page» and the title watch mount in two lines: 3,382.
// Its fix round 1 batch 1: an explainer mounts «On this page» too: 3,383.
// 2026-12-06, page header PR 3: the series timeline moved out to `wiki-head-card.ts`: 3,289.
// Its fix round 1 batch 1: every head render asks for the map (`headCardMap`): 3,290.
const WIKI_BROWSER_MAX_LINES = 3_290;
const WIKI_BROWSER_MAX_MODULE_LETS = 49;

function moduleScopeDeclarations(src: string): { lines: number; lets: number; vars: string[] } {
  const sf = ts.createSourceFile("module.ts", src, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  let lets = 0;
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st) && st.declarationList.flags & ts.NodeFlags.Let) lets += st.declarationList.declarations.length;
  }
  const vars: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isModuleDeclaration(node)) return;
    // BlockScoped is Let | Const | Using (AwaitUsing is Const | Using), so `using` is not a var.
    if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
      vars.push(...node.declarations.map((d) => d.name.getText(sf)));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { lines: sf.getLineAndCharacterOfPosition(sf.getEnd()).line, lets, vars };
}

test("moduleScopeDeclarations flags every module-scoped var and nothing else", () => {
  expect(moduleScopeDeclarations("var a = 1;\n").vars).toEqual(["a"]);
  expect(moduleScopeDeclarations("if (true) { var b = 1; }\n").vars).toEqual(["b"]);
  expect(moduleScopeDeclarations("try { var c = 1; } catch {}\n").vars).toEqual(["c"]);
  expect(moduleScopeDeclarations("for (var i = 0; i < 1; i++) {}\n").vars).toEqual(["i"]);
  expect(moduleScopeDeclarations("function f() { var d = 1; }\nconst g = () => { var e = 1; };\nclass K { m() { var h = 1; } static { var k = 1; } }\n").vars).toEqual([]);
  expect(moduleScopeDeclarations("let x = 1;\nconst y = 2;\n")).toEqual({ lines: 2, lets: 1, vars: [] });
  expect(moduleScopeDeclarations("using u = null;\nawait using w = null;\n").vars).toEqual([]);
  expect(moduleScopeDeclarations("if (true) { let z = 1; }\n").lets).toBe(0);
});

test("wiki-browser.ts does not grow: line count and module-level lets", async () => {
  const src = await Bun.file(new URL("./wiki-browser.ts", import.meta.url)).text();
  const { lines, lets, vars } = moduleScopeDeclarations(src);
  expect(lines).toBeLessThanOrEqual(WIKI_BROWSER_MAX_LINES);
  expect(lets).toBeLessThanOrEqual(WIKI_BROWSER_MAX_MODULE_LETS);
  expect(vars).toEqual([]);
});

// The same ratchet on the modules the split creates; each number may only fall.
// 2026-11-07, C2 fix round: the baselines as C2 left them.
// 2026-11-07, C3: three new controllers at their counts. The rail RAISED from
// 2,107 / 13 to 2,309 / 21: it took the toolbar's boot code and its 9 lets (the
// View options checkboxes, Filters, the options pane, the wiki picker,
// `sortTouched`) and `railControlSelector`/`editWorkGroup`, and gave
// `revealOnRender` to the shared state. The shared state went from 57 / 4 to
// 50 / 3: `workMapThemes` and `workFacts` have one writer (the shell) and moved
// back to it, `revealOnRender` (written by the shell and the rail) moved in.
// C3 fix round: the rail 2,301 / 16. Five of those lets (`effortsBox`,
// `retiredBox`, `filtersDetails`, `filtersBtn`, `wikiSel`) were read only in
// `registerRailOptions` and are now its locals.
// 2026-11-08, C4: the Ask controller at its count (the shell's 9 Ask lets and `deps`).
// 2026-11-08, C5: the article and series controllers at their counts (the
// shell's 9 article lets and 2 series lets, plus each one's `deps`).
// 2026-11-08, follow-up: the work-map cache's 5 lets out of the effort
// controller (333 / 8 → 235 / 3) into `wiki-work-map-cache.ts`; the rail 2,298.
// 2026-11-09, issue #623: the effort controller 235 → 237, for `closeRailPanel()`
// in `renderEffort` and its import (an effort opened from the rail panel).
// 2026-11-10, first-screen-claims P3: the stale controller 509 → 522, for the
// status date line it paints in the slot after the pill's (one const, one call,
// the line's own paint). The
// line's request and state are in `wiki-status-date.ts`, so no new let.
// 2026-11-14, living facts PR 3b: the article controller 1,182 → 1,185, for
// the page payload's `facts` field, its import, and the call that hands the
// provenance rows' Jira status to the live chips (`wiki-live-facts.ts`).
// 2026-11-22, architecture review B6 (F21): the Ask controller 2,503 → 2,516, for
// `paneShows` and its guard at each stream paint site that had none. F22 in the
// same PR: 2,498 (the dead `askActive` let gone, `askView` in its place, the
// port's `clearShownPage` gone); the effort controller 237 → 229. Its fix round 1
// batch 2: the Ask controller 2,498 → 2,516, Remember's outcome held on its turn
// and painted only while that turn is shown. Fix round 2: Ask 2,516 → 2,520
// (Remember persisted and repainted at `done`), effort 229 → 230 (a comment).
// 2026-12-03, the quiet header: the stale controller 522 → 525 (`placeHeadFlags`,
// its import and a comment: a flagging pill rises to the status line), the series
// controller 548 → 549 (its strip goes after «Om siden», which holds the meta row).
// Its fix round 1 batch 3: the stale controller 525 → 524 (the pill painted in place, `paintSlot`).
// 2026-12-06, page header PR 3: the work-map cache 124 → 136 (`effortMapFor`, the
// effort card's GET, which shares the rail's and records its failure); the series
// controller 549 → 550 (`repaintHeadCard` repaints whichever card is drawn, its import).
// Its fix round 1 batch 1: the cache 136 → 148 (`headCardMap`, the card's ask for the
// listing's run now, so a run that moved during a GET is fetched in its turn).
// Its fix round 1 batch 4: the series controller 550 → 554 (focus on «edit series» or
// «continue at» moves to the same control in the repainted card). The class check at
// round 3: 554 → 555 (every control kind, found again by `focusSpotOf`/`focusSpotIn`).
const SPLIT_MODULE_CEILINGS: [file: string, maxLines: number, maxLets: number][] = [
  ["wiki-rail-controller.ts", 2_298, 16],
  ["wiki-shell-state.ts", 50, 3],
  ["wiki-status-pills.ts", 29, 0],
  ["wiki-stale-controller.ts", 524, 18],
  ["wiki-effort-controller.ts", 230, 3],
  ["wiki-work-map-cache.ts", 148, 5],
  ["wiki-menus-controller.ts", 638, 2],
  ["wiki-ask-controller.ts", 2_520, 10],
  ["wiki-article-controller.ts", 1_186, 10], // +1: the issue row's plan link gets a reader href.
  ["wiki-series-controller.ts", 555, 3],
];

for (const [file, maxLines, maxLets] of SPLIT_MODULE_CEILINGS) {
  test(`${file} does not grow: line count and module-level lets`, async () => {
    const { lines, lets, vars } = moduleScopeDeclarations(await Bun.file(new URL(`./${file}`, import.meta.url)).text());
    expect(lines).toBeLessThanOrEqual(maxLines);
    expect(lets).toBeLessThanOrEqual(maxLets);
    expect(vars).toEqual([]);
  });
}
