import { themeInitScript, themeToggleHtml, themeToggleScript } from "./components/theme.ts";
import { themeLabStubScript } from "./components/theme-lab.ts";
import { paletteTokenStyles } from "./components/palettes.ts";
import { resolveServingProfile, type MuninnProfile } from "../../config.ts";
import { servesWikiReadSliceOnly } from "../route-groups.ts";
import { findBoxServed, ownPages, SITE_NAV_STYLES, siteHeaderHtml, siteNavScript, type NavPage } from "./components/site-nav.ts";
import { findBoxHtml } from "./components/find-box.ts";
import { MODAL_SELECTOR, modalOpen, navMenuOpen } from "./components/wiki-panes.ts";
import type { AuthRole } from "../../auth/role.ts";

/** Dark palette — the default, and the forced value under html[data-theme="dark"]. */
const DARK_TOKENS = `
      /* Backgrounds */
      --bg-page: #0a0a0f;
      --bg-panel: #12121a;
      --bg-surface: #1a1a2e;
      --bg-deep: #0f0f17;
      --bg-inset: #0d0d14;
      --bg-gradient-end: #16162a;
      --bg-card: #1a1a2e;
      --bg-hover: rgba(255, 255, 255, 0.04);
      /* /graph's force-graph canvas (set from JS): dark in both bases, since
         its node and link colours are tuned for a dark field. */
      --graph-canvas: #0a0a0f;

      /* Borders */
      --border-primary: #1e1e2e;
      --border-secondary: #2a2a3e;
      --border-subtle: #1a1a28;
      --scrollbar-thumb: #2a2a3a;

      /* Text */
      --text-primary: #fff;
      --text-secondary: #e0e0e0;
      --text-tertiary: #ccc;
      --text-soft: #aaa;
      --text-muted: #9d9da7;
      --text-dim: #90909a;
      --text-faint: #85858d;
      --text-disabled: #6d6d78;

      /* Accent (brand purple) */
      --accent: #6c63ff;
      --accent-hover: #5a52e0;
      --accent-light: #a5a0ff;
      /* Text drawn on an --accent / --accent-hover fill; --on-accent-primary
         is the same ink for the controls that name it. */
      --on-accent: #fff;
      --on-accent-primary: var(--text-primary);

      /* Status colors */
      --status-success: #4ade80;
      --status-error: #f87171;
      --status-warning: #fbbf24;
      --status-info: #60a5fa;
      --status-tool: #f59e0b;
      --status-cyan: #22d3ee;
      --status-magenta: #c084fc;
      /* Letters in a status colour. --status-* is for marks: dots, bars, borders, fills. */
      --ink-success: var(--status-success);
      --ink-error: var(--status-error);
      --ink-warning: var(--status-warning);
      --ink-info: var(--status-info);
      --ink-tool: var(--status-tool);
      --ink-cyan: var(--status-cyan);
      --ink-magenta: var(--status-magenta);
      /* A mark's letters on a ground of the accent: --accent-light is under 4.5:1 there in the light themes when the row has such a ground too. */
      --ink-accent: color-mix(in srgb, var(--accent-light) 85%, var(--text-primary));

      /* D35, see LIGHT_TOKENS. */
      --tone-good: var(--status-success);
      --tone-warn: var(--status-warning);
      --tone-info: var(--status-info);
      --tone-err: var(--status-error);
      /* Text on a --status-warning fill (the viewer's waiting-lane mark). */
      --on-warning: #14151a;

      /* /wiki dates: the day an agent session wrote the page, and a change after
         that session with no ledger row. */
      --worked-ink: var(--ink-cyan);
      --changed-ink: var(--ink-warning);

      /* Tinted backgrounds (for badges, events) */
      --tint-success: #1a3a2a;
      --tint-error: #3a1a1a;
      --tint-warning: #2a2a1a;
      --tint-info: #1e3a5f;
      --tint-purple: #1e1e3e;
      --tint-magenta: #2a1a3a;
      --tint-cyan: #1a2e3a;
      --tint-neutral: #1a1a1a;

      /* The skeleton shimmer's highlight, dark in both bases. A palette may warm it. */
      --skeleton-shine: #22222e;

      /* Accent text variants */
      --accent-muted: #8b8bcd;

      /* Chat bubbles */
      --chat-user-bg: #1e3a5f;
      --chat-user-text: #c8ddf5;
      --chat-assistant-bg: #1a1d25;
      --chat-assistant-text: #d8d8dc;

      /* Syntax highlighting (src/format/highlight.ts emits .tok-*).
         Deliberately the --status-* ramp rather than a new hue set: those six
         colors are already tuned for both themes, so a code fence reads as the
         same design system as the rest of the page. Every value clears 4.5:1
         against --bg-inset (measured 2026-08-30 — comments are 40% of a
         typical query here, so the dimmest one is the one that matters). */
      --tok-com: #7d8798;
      --tok-str: #4ade80;
      --tok-kw: #c084fc;
      --tok-num: #fbbf24;
      --tok-fn: #60a5fa;
      --tok-typ: #22d3ee;
      --tok-pun: #8e8e9c;

      /* Code-block chrome. --bg-inset is the WRONG fill for a code block on
         dark: it sits ~2 L* BELOW --bg-panel, so the block has no visible edge
         at all (measured from the reported screenshot — contrast ratio is
         useless there, it reads 1.04 either way). Dark separates by going
         LIGHTER than the page, light keeps its well; one token, each theme in
         its own direction. */
      --bg-code: #1a1a2e;
      --bg-code-bar: #22223c;

      /* Bold and inline code in prose. Dark measured 2026-10-26 in the wiki
         article: strong shared the body's #e0e0e0 (bold lead 1.00x), and the
         inline chip on --bg-inset sat 1.9 L* from its #12121a panel. Bold now
         moves its context's own colour --strong-lift in oklch lightness, away
         from --strong-pivot (body #e0e0e0 -> #fff, lead 1.32x; a link stays
         blue, a muted quote stays muted), and the chip fill steps 5.4 L* and
         its edge 20.0 L*. The pivot sits between --on-warning (L 0.20,
         dark ink on a bright fill, which darkens) and --text-disabled (L 0.54,
         the dimmest text, which lightens). Weight is bolder: a white heading
         has no colour left, so 900 over its 700 carries the bold. */
      --strong-lift: 0.1;
      --strong-pivot: 0.29;
      --strong-weight: bolder;
      --bg-code-inline: #1c1c2e;
      --code-inline-border: rgba(255, 255, 255, 0.14);
`;

/**
 * Light palette — applied under `@media (prefers-color-scheme: light)` (system
 * follow) and forced under `html[data-theme="light"]`. Status colors are darkened
 * vs the dark ramp so they stay legible on light backgrounds; tints flip to pale
 * fills. Mirrors the chat page's light theme so the two surfaces match.
 */
const LIGHT_TOKENS = `
      /* Backgrounds */
      --bg-page: #f3f4f7;
      --bg-panel: #ffffff;
      --bg-surface: #f1f2f6;
      --bg-deep: #eceef3;
      --bg-inset: #eceef3;
      --bg-gradient-end: #e8eaf2;
      --bg-card: #f1f2f6;
      --bg-hover: rgba(0, 0, 0, 0.04);
      --graph-canvas: #0a0a0f;

      /* Borders */
      --border-primary: #e2e4ea;
      --border-secondary: #d2d5de;
      --border-subtle: #edeef2;
      --scrollbar-thumb: #cfd2db;

      /* Text */
      --text-primary: #14151a;
      --text-secondary: #3a3d47;
      --text-tertiary: #4a4d57;
      --text-soft: #51555e;
      --text-muted: #585c68;
      --text-dim: #60646e;
      --text-faint: #676b76;
      --text-disabled: #858993;

      /* Accent (brand purple) */
      --accent: #6357f0;
      --accent-hover: #5247d8;
      --accent-light: #5247d8;
      --on-accent: #fff;
      --on-accent-primary: #fff;

      /* Status colors */
      --status-success: #16a34a;
      --status-error: #dc2626;
      --status-warning: #d97706;
      --status-info: #2563eb;
      --status-tool: #c2620a;
      --status-cyan: #0891b2;
      --status-magenta: #9333ea;
      --ink-success: #006d2d;
      --ink-error: #b3000f;
      --ink-warning: #885100;
      --ink-info: #114dd4;
      --ink-tool: #a03c00;
      --ink-cyan: #00657e;
      --ink-magenta: #8113d5;

      /* A state pill's text on its tint (D35): the status colour itself in
         dark, the 60 % mix toward --text-primary here in light. */
      --tone-good: color-mix(in srgb, var(--status-success) 60%, var(--text-primary));
      --tone-warn: color-mix(in srgb, var(--status-warning) 60%, var(--text-primary));
      --tone-info: color-mix(in srgb, var(--status-info) 60%, var(--text-primary));
      --tone-err: color-mix(in srgb, var(--status-error) 60%, var(--text-primary));
      /* Text on a --status-warning fill (the viewer's waiting-lane mark). */
      --on-warning: #14151a;

      --worked-ink: var(--ink-cyan);
      --changed-ink: var(--ink-warning);

      /* Tinted backgrounds (for badges, events) */
      --tint-success: #dcfce7;
      --tint-error: #fee2e2;
      --tint-warning: #fef3c7;
      --tint-info: #dbeafe;
      --tint-purple: #e7e7fb;
      --tint-magenta: #f3e8ff;
      --tint-cyan: #cffafe;
      --tint-neutral: #eceef3;
      --skeleton-shine: #22222e;

      /* Accent text variants */
      --accent-muted: #6b6f9a;

      /* Chat bubbles */
      --chat-user-bg: #dbeafe;
      --chat-user-text: #1e3a5f;
      --chat-assistant-bg: #f1f2f6;
      --chat-assistant-text: #3a3d47;

      /* Syntax highlighting — the light half of the ramp above. Darkened past
         the plain --status-* values, which sit at 4.2–4.4:1 on --bg-inset:
         close enough to read as "fine" and measurably under AA. */
      --tok-com: #5e6270;
      --tok-str: #0f6e39;
      --tok-kw: #8b2fd0;
      --tok-num: #9c4a07;
      --tok-fn: #1d4ed8;
      --tok-typ: #0e7490;
      --tok-pun: #5e6270;

      /* The light theme already separated correctly — this is --bg-inset's
         value, kept under the new name so both themes read one token. */
      --bg-code: #eceef3;
      --bg-code-bar: #e2e4ea;

      /* Light: bold darkens its context (body lead 1.43x); 0.1 leaves bold
         --text-soft (L 0.35) about as dark as body text (0.36). The pivot sits between
         --text-disabled (L 0.63, the palest text) and white, so white ink on
         an accent chip stays white instead of darkening (RuleTree pick:
         6.46:1 would drop to 4.80:1). The chip keeps light's look. */
      --strong-lift: 0.1;
      --strong-pivot: 0.9;
      --strong-weight: bolder;
      --bg-code-inline: #eceef3;
      --code-inline-border: transparent;
`;

/**
 * The palette alone — the four token blocks (dark default, light on system
 * preference, and the two `html[data-theme]` overrides) with none of the
 * dashboard chrome. What a page rendered OUTSIDE the dashboard (the summary
 * export's standalone HTML) inlines so it reads in the same colours.
 */
export function themeTokenStyles(): string {
  return `    :root {${DARK_TOKENS}    }

    /* System follow: honor the OS preference when no explicit override is set. */
    @media (prefers-color-scheme: light) {
      :root {${LIGHT_TOKENS}      }
    }

    /* Explicit overrides (set by the theme toggle). html[data-theme] has higher
       specificity than the media-query :root, so it wins regardless of OS setting. */
    html[data-theme="dark"] {${DARK_TOKENS}    }
    html[data-theme="light"] {${LIGHT_TOKENS}    }`;
}

/** Every custom property a base block declares (dark and light declare the same set). */
export function baseTokenNames(): string[] {
  const names = new Set<string>();
  for (const block of [DARK_TOKENS, LIGHT_TOKENS]) {
    for (const m of block.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)) names.add(m[1]!);
  }
  return [...names];
}

/**
 * The shape of a mark: a small coloured word that says what a row is, its state
 * or where it is from. The own rule of each class starts with it and adds a
 * size, a display and its colours; one with no colour of its own stays grey.
 * That grey is see-through, so it shows on a panel and on an inset row alike.
 * Not a rule in SHARED_STYLES: the wiki, the chat and the benchmark have classes
 * with the same names.
 */
export const MARK = `padding: 1px 8px; border-radius: 4px; font-weight: 500; line-height: 1.5; letter-spacing: 0; text-transform: none; white-space: nowrap; background: color-mix(in srgb, var(--text-muted) 12%, transparent); color: var(--text-muted);`;

/**
 * What an error adds to it, and `fatal` in the log: the only solid marks. A browser prints without
 * grounds, and in a light theme the word is as pale as paper. The other marks are printed best as
 * the browser does it, which darkens pale words.
 */
export const MARK_ERROR = `background: var(--status-error); color: var(--bg-panel); print-color-adjust: exact;`;

/** The title of a page; its size is smaller on a phone (`--page-title` below). */
export const PAGE_TITLE = `font-size: var(--page-title); font-weight: 650; letter-spacing: -0.015em; line-height: 1.2; color: var(--text-primary); overflow-wrap: break-word;`;

/** The title of a card or a section. */
export const SECTION_TITLE = `font-size: 14px; font-weight: 600; color: var(--text-primary);`;

/** A row of a list where a screen is narrow: two lines. What has `order: 1` goes on the second. */
export const twoLineRow = (row: string) => `${row} { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 10px; padding: 10px 8px; }
      ${row}::after { content: ""; flex-basis: 100%; }`;

/** Texts that have one line on a wide screen, or a few, and are whole on a phone. After their own rule. */
export const wholeOnPhone = (texts: string) => `@media (max-width: 700px) { ${texts} { white-space: normal; overflow-wrap: anywhere; -webkit-line-clamp: none; } }`;

/** Out of sight and still read aloud, and not in a text one copies: a list's column names and empty cells, where a row is two lines.
 * No test holds two of them: `nowrap`, for a screen reader that runs words together when each wraps to a line of its own,
 * and `-webkit-user-select`, for Safari, which knows no other. */
export const UNSEEN = `position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; -webkit-user-select: none; user-select: none;`;

/** Shared CSS for all dashboard pages — base reset, header, and nav */
export const SHARED_STYLES = `
${themeTokenStyles()}

    /* Palettes (components/palettes.ts): layers over a base, set as
       html[data-palette] beside html[data-theme]. Same specificity as the
       data-theme blocks above, so they win on source order. */
${paletteTokenStyles()}

${SITE_NAV_STYLES}
    /* Theme toggle button (right in the header, on every page) */
    .theme-toggle {
      width: 32px;
      height: 32px;
      display: grid;
      place-items: center;
      cursor: pointer;
      background: none;
      border: 0;
      border-radius: 8px;
      color: var(--text-muted);
      font-size: 14px;
      line-height: 1;
      font-family: inherit;
      transition: color 0.15s, background 0.15s;
    }
    .theme-toggle:hover { color: var(--text-primary); background: var(--bg-hover); }
    .theme-picker { position: relative; }
    .theme-menu {
      position: absolute; right: 0; top: calc(100% + 6px); z-index: 1200;
      min-width: 160px; padding: 4px;
      display: flex; flex-direction: column; gap: 2px;
      background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    }
    .theme-menu[hidden] { display: none; }
    .theme-menu-item {
      display: flex; align-items: center; gap: 8px; width: 100%;
      padding: 6px 10px; border: 0; border-radius: 6px; background: transparent;
      color: var(--text-secondary); font: inherit; font-size: 13px; text-align: left; cursor: pointer;
    }
    .theme-menu-item:hover, .theme-menu-item:focus-visible { background: var(--bg-hover); color: var(--text-primary); outline: none; }
    .theme-menu-item:focus-visible { box-shadow: inset 0 0 0 1px var(--accent); }
    .theme-menu-item[aria-checked="true"] { color: var(--accent-light); }
    .theme-menu-glyph { width: 16px; text-align: center; }
    .theme-menu-sep { height: 1px; margin: 3px 6px; background: var(--border-primary); }

    :root { --page-title: 24px; }
    @media (max-width: 600px) { :root { --page-title: 20px; } }
    @media (max-width: 700px) {
      /* A phone's side margin, the header's own. A page reads it with its own as the fallback. */
      :root { --phone-side: 16px; }
      /* An iPhone enlarges the page at a tap on a field with smaller letters, so this goes before a page's own size. */
      input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select { font-size: 16px !important; }
      /* As wide as its longest choice, unless it is told. */
      select { max-width: 100%; }
      /* A word or an address wider than its place breaks there. */
      body { overflow-wrap: break-word; }
    }

    * { margin: 0; padding: 0; box-sizing: border-box; }
    /* The browser's own grey is under 4.5:1. */
    ::placeholder { color: var(--text-dim); opacity: 1; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
      background: var(--bg-page);
      color: var(--text-secondary);
      min-height: 100vh;
    }

    .error-banner {
      display: none;
      margin: 0 var(--phone-side, 24px) 12px;
      padding: 12px 16px;
      background: color-mix(in srgb, var(--status-error) 10%, transparent);
      border: 1px solid color-mix(in srgb, var(--status-error) 30%, transparent);
      border-radius: 8px;
      color: var(--ink-error);
      font-size: 13px;
    }
    .error-banner.visible { display: block; }
    .error-banner code { background: rgba(255,255,255,0.1); padding: 2px 6px; border-radius: 4px; font-size: 12px; }

    /* --- Live-activity animation primitives (shared) ------------------------
       Promoted out of /agents so the chat + gardener live strips can adopt the
       same pulse-ring dot and shimmer bar later. Consumers set the color via the
       element's own background; the pulse can be stopped via --pulse-anim: none.
       Keyframes are global. */
    @keyframes pulse-ring {
      0%   { transform: scale(0.6); opacity: 0.6; }
      100% { transform: scale(2.2); opacity: 0; }
    }
    @keyframes shimmer { 0% { left: -35%; } 100% { left: 100%; } }

    /* A small live dot with an expanding ring. Color follows its own background
       (override per-kind); a done/paused variant sets --pulse-anim: none. */
    .pulse-dot {
      width: 9px; height: 9px; border-radius: 50%;
      background: var(--status-success);
      position: relative; flex-shrink: 0;
    }
    .pulse-dot::after {
      content: ''; position: absolute; inset: -4px; border-radius: 50%;
      background: inherit; opacity: 0.5;
      animation: pulse-ring 1.6s ease-out infinite;
      animation-name: var(--pulse-anim, pulse-ring);
    }

    /* Indeterminate shimmer sweep — drop inside a clipped, positioned track. */
    .shimmer-bar {
      position: absolute; top: 0; left: 0; height: 100%; width: 35%; border-radius: 3px;
      background: linear-gradient(90deg, transparent, var(--accent), transparent);
      animation: shimmer 1.4s linear infinite;
    }

    /* --- Syntax highlighting -------------------------------------------------
       Deliberately UNSCOPED. The .tok-* classes are emitted by exactly one
       module (src/format/highlight.ts) and every page that renders markdown
       through formatWebHtml wants them: /wiki, /jira, the gardener preview,
       /research. Scoping them to .wiki-article was the version of this that
       shipped colored code on one page and gray code on four. */
    .tok-com { color: var(--tok-com); font-style: italic; }
    .tok-str { color: var(--tok-str); }
    .tok-kw  { color: var(--tok-kw); }
    .tok-num { color: var(--tok-num); }
    .tok-fn  { color: var(--tok-fn); }
    .tok-typ { color: var(--tok-typ); }
    .tok-pun { color: var(--tok-pun); }

    /* --- Code-block chrome (header bar + copy) ------------------------------
       Built by the enhanceCodeBlocks CLIENT enhancer, never server-rendered:
       the chat sanitizer drops a div at the fence level, so a server-emitted
       wrapper flattens code blocks to plain text in chat. See that module.

       ⚠️ The element-qualified selectors are load-bearing, not style. Page
       sheets are injected AFTER these (wiki-page.ts defines .wiki-article
       pre, chat defines .web-content pre code), and at equal specificity the
       later rule wins — so .fence pre would lose to the very fill this
       replaces. div.fence > pre outranks it by one element selector. */
    .fence {
      margin: 14px 0;
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      overflow: hidden;
      background: var(--bg-code);
    }
    .fence-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      background: var(--bg-code-bar);
      border-bottom: 1px solid var(--border-secondary);
      padding: 5px 8px 5px 12px;
      min-height: 30px;
    }
    .fence-lang {
      font: 500 11px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
      letter-spacing: 0.08em; text-transform: uppercase; color: var(--text-dim);
    }
    div.fence > pre {
      margin: 0; background: transparent; border: 0; border-radius: 0;
      padding: 12px 14px 14px; overflow-x: auto;
    }
    div.fence > pre > code {
      background: none; padding: 0; border-radius: 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    /* Copy: hidden until the block is hovered or holds focus — zero resting
       noise on a page of fences. :focus-within is what keeps it reachable by
       keyboard, and the hover: none block is what keeps it usable at all on a
       touch device, where the hover state never arrives. */
    .fence-copy {
      display: inline-flex; align-items: center; gap: 5px;
      font: 500 11px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
      color: var(--text-muted); background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      padding: 4px 9px; border-radius: 6px; cursor: pointer;
      opacity: 0; transition: opacity 0.13s, color 0.13s, border-color 0.13s;
    }
    .fence:hover .fence-copy,
    .fence:focus-within .fence-copy { opacity: 1; }
    @media (hover: none) { .fence-copy { opacity: 1; } }
    .fence-copy:hover { color: var(--text-primary); border-color: var(--text-dim); }
    .fence-copy:focus-visible { opacity: 1; outline: 2px solid var(--accent); outline-offset: 1px; }
    .fence-copy.is-done { color: var(--ink-success); border-color: var(--status-success); }
    .fence-copy.is-failed { color: var(--ink-error); border-color: var(--status-error); }
    .fence-copy svg { width: 12px; height: 12px; flex: none; }
    .fence-copy.is-done svg { stroke: var(--status-success); }

    /* ========================================================================
       Shared dashboard-redesign primitives (PR 1). Consumed by /agents,
       /models and /indexing in PRs 2–4. Every tint is expressed through
       color-mix on a status/accent variable so the LIGHT palette works — the
       design prototypes hardcode the dark rgba values of these same tokens.
       ======================================================================== */

    /* --- The number strip (summary-tiles.ts) ---------------------------------
       One box; the lines between the numbers are its ground, seen through the
       gaps. It breaks into rows by itself. A tone means "needs attention". */
    .summary-tiles {
      display: flex; flex-wrap: wrap; gap: 1px; width: fit-content; max-width: 100%; margin: 16px 0 20px;
      background: var(--border-primary); border: 1px solid var(--border-primary); border-radius: 12px; overflow: hidden;
      print-color-adjust: exact; /* a browser prints without grounds, and the lines are one */
    }
    .summary-tiles:empty { border: 0; } /* until the page has its numbers */
    .s-tile {
      flex: 1 0 auto; min-width: 132px; max-width: 100%; padding: 12px 20px 12px 16px;
      display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
      font: inherit; text-align: left; background: var(--bg-panel); border: 0;
    }
    button.s-tile { cursor: pointer; }
    button.s-tile:hover { background: var(--bg-surface); }
    button.s-tile:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; } /* the strip cuts what is outside it */
    .s-tile-label { font-size: 12px; color: var(--text-muted); }
    .s-tile-value { font-size: 20px; font-weight: 600; line-height: 1.25; letter-spacing: -0.01em; color: var(--text-primary); }
    .s-tile-sub { font-size: 12px; color: var(--text-dim); }
    .s-tile-sub:empty { display: none; }
    .s-tile-label, .s-tile-value, .s-tile-sub { max-width: 100%; overflow-wrap: break-word; }
    .s-tile-error, .s-tile-warning, .s-tile-success, .s-tile-info { box-shadow: inset 0 2px 0 var(--tone); }
    .s-tile-error   { --tone: var(--status-error); }
    .s-tile-warning { --tone: var(--status-warning); }
    .s-tile-success { --tone: var(--status-success); }
    .s-tile-info    { --tone: var(--status-info); }
    .s-tile-error .s-tile-label   { color: var(--ink-error); }
    .s-tile-warning .s-tile-label { color: var(--ink-warning); }
    .s-tile-success .s-tile-label { color: var(--ink-success); }
    .s-tile-info .s-tile-label    { color: var(--ink-info); }
    .s-tile-error .s-tile-label::before, .s-tile-warning .s-tile-label::before {
      content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%;
      background: var(--tone); vertical-align: 1px;
    }
    /* Forced colours (the contrast themes of Windows) take every ground and shadow away: draw the lines and the tone again. */
    @media (forced-colors: active) {
      .summary-tiles { forced-color-adjust: none; background: CanvasText; border-color: CanvasText; }
      .s-tile { forced-color-adjust: auto; }
      .s-tile-error, .s-tile-warning, .s-tile-success, .s-tile-info { border-top: 3px solid; padding-top: 9px; }
      .s-tile-error .s-tile-label::before, .s-tile-warning .s-tile-label::before { border: 4px solid; box-sizing: border-box; }
    }
    /* Two columns. A number too long for half the strip takes a row of its own. */
    @media (max-width: 600px) {
      .summary-tiles { width: auto; }
      .s-tile { flex: 1 1 calc(50% - 1px); min-width: auto; }
    }

    /* --- Marks (status-chips.ts) ---------------------------------------------
       Attention, origin/routing (full 11-value Origin union) and job kind. */
    .dchip {
      ${MARK} font-size: 11px;
      display: inline-flex; align-items: center; gap: 4px; vertical-align: middle;
    }
    /* Attention chip — shown ONLY when something is wrong. */
    .dchip-attn     { background: color-mix(in srgb, var(--status-warning) 16%, transparent); color: var(--ink-warning); }
    /* Origin / routing chips (config env override default derived legacy fixed none pinned owner fallback). */
    .dchip-config,
    .dchip-pinned   { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--ink-accent); }
    .dchip-override,
    .dchip-owner    { background: color-mix(in srgb, var(--status-success) 14%, transparent); color: var(--ink-success); }
    .dchip-env      { background: color-mix(in srgb, var(--status-info) 16%, transparent); color: var(--ink-info); }
    /* derived, default and none have no rule: the mark's own grey. */
    .dchip-fallback,
    .dchip-legacy   { background: color-mix(in srgb, var(--status-warning) 16%, transparent); color: var(--ink-warning); }
    .dchip-fixed    { background: color-mix(in srgb, var(--status-magenta) 16%, transparent); color: var(--ink-magenta); }

    /* The kind of a job. One width, so that the names after them line up; a kind
       nobody has named may be wider. */
    .kind-chip {
      ${MARK} font-size: 12px;
      display: inline-flex; align-items: center; justify-content: center; min-width: 84px; flex-shrink: 0;
    }
    .kind-watcher { background: color-mix(in srgb, var(--status-info) 14%, transparent); color: var(--ink-info); }
    .kind-task    { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--ink-accent); }
    .kind-capture { background: color-mix(in srgb, var(--status-magenta) 16%, transparent); color: var(--ink-magenta); }
    .kind-digest  { background: color-mix(in srgb, var(--status-cyan) 13%, transparent); color: var(--ink-cyan); }
    /* Chat, research, factcheck and profile have no rule: the mark's own grey. No
       kind is red, which is for a run that failed. */
    .kind-gardener  { background: color-mix(in srgb, var(--status-success) 16%, transparent); color: var(--ink-success); }
    .kind-extractor { background: color-mix(in srgb, var(--status-warning) 16%, transparent); color: var(--ink-warning); }

    /* Run status — 7px colored dot + lowercase text (not a mark).
       Failure/staleness also tints the text. */
    .run-status { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-soft); white-space: nowrap; }
    .run-status .run-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: var(--text-disabled); }
    .run-success .run-dot { background: var(--status-success); }
    .run-warning .run-dot { background: var(--status-warning); }
    .run-error   .run-dot { background: var(--status-error); }
    .run-info    .run-dot { background: var(--status-info); }
    .run-magenta .run-dot { background: var(--status-magenta); }
    .run-warning { color: var(--ink-warning); }
    .run-error   { color: var(--ink-error); }
    .run-info    { color: var(--ink-info); }
    .run-magenta { color: var(--ink-magenta); }
    /* running → pulsing dot (reuses the shared pulse-ring idiom; --pulse-anim: none stops it). */
    .run-info .run-dot { position: relative; }
    .run-info .run-dot::after {
      content: ''; position: absolute; inset: -3px; border-radius: 50%;
      background: inherit; opacity: 0.5;
      animation: pulse-ring 1.6s ease-out infinite;
      animation-name: var(--pulse-anim, pulse-ring);
    }

    /* Aging / stale relative-time text (design's #d0a94a) — a muted warning that
       works in both themes. */
    .text-aging { color: color-mix(in srgb, var(--ink-warning) 65%, var(--text-muted)); }

    /* Expand caret — rotates 90° on open (shared by the PR 2–4 expandable rows). */
    .caret { display: inline-block; transition: transform 0.12s ease; color: var(--text-dim); font-size: 9px; }
    .caret.open { transform: rotate(90deg); }

    /* Row hover wash (accent 5%). */
    .hover-wash:hover { background: color-mix(in srgb, var(--accent) 5%, transparent); }
`;

/** localStorage key for the header's hidden state, toggled with ⇧M. */
export const HEADER_HIDDEN_KEY = "muninn-header-hidden";
/** The same for role `user` on the wiki read slice. Its own key: that role used
 *  to start hidden and the default stored `1` under {@link HEADER_HIDDEN_KEY},
 *  which would now hide the links nobody chose to hide. */
export const HEADER_HIDDEN_USER_KEY = "muninn-header-hidden-user";
/** The class on `<html>` that hides the header. It also sets `--header-h` to
 *  0, which the pages sized against the header (`calc(100vh -
 *  var(--header-h))`) read, so their content takes the freed height. */
export const HEADER_HIDDEN_CLASS = "header-hidden";
/** The short notice shown when ⇧M hides the header. */
export const HEADER_HINT_CLASS = "header-hint";
export const HEADER_HINT_TEXT = "Header hidden — press ⇧M to show it";

/** Shared header HTML with nav links */
export function renderNav(
  activePage: NavPage,
  options?: {
    headerLeftExtra?: string;
    headerRight?: string;
    profile?: MuninnProfile;
    /** The viewer's role (`sessionRole(c)`); null or absent is auth off. */
    role?: AuthRole | null;
    /** Where the fag quiz is (`quizNavHref`), shown to role `user` only; null
     *  or absent when no served wiki has one. */
    quizHref?: string | null;
    /** The page is the wiki reader: its own palette answers the find box's key and button. The board is under «Wiki» in
     *  the menu too, so the page's name cannot say it. */
    reader?: boolean;
  },
): string {
  // Read at CALL time when the caller does not say, like `isWikiReadonly()`:
  // a view takes no `Config`, and the option exists so a test never has to set
  // a process-wide flag. Same one parse either way.
  const profile = options?.profile ?? resolveServingProfile();
  const { role, quizHref } = options ?? {};
  // ⇧M hides or shows the whole header, remembered per browser (a plain `m` is
  // the wiki reader's «Mer»). Applied to `<html>` before the header is parsed,
  // so a hidden header never flashes. The key needs Shift and is refused while
  // typing, with Ctrl, ⌘ or Alt, on repeat, while the header's
  // menu is open and while a modal or menu is on screen — the reader's own
  // single-key rules (`navMenuOpen`, `modalOpen`). It starts shown for every
  // role: the pod's role `user` finds the chat and the quiz through it.
  const navToggle = `
  <style>
    html.${HEADER_HIDDEN_CLASS} { --header-h: 0px; }
    html.${HEADER_HIDDEN_CLASS} body > header { display: none; }
    .${HEADER_HINT_CLASS} {
      position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 1000;
      padding: 6px 12px; border-radius: 6px; font-size: 13px;
      background: var(--bg-panel); color: var(--text-primary); border: 1px solid var(--border-primary);
      pointer-events: none;
    }
  </style>
  <script>
    (function() {
      var KEY = ${JSON.stringify(role === "user" && servesWikiReadSliceOnly(profile) ? HEADER_HIDDEN_USER_KEY : HEADER_HIDDEN_KEY)};
      var stored = null;
      try { stored = localStorage.getItem(KEY); } catch (e) {}
      if (stored === '1') document.documentElement.classList.add(${JSON.stringify(HEADER_HIDDEN_CLASS)});
      // Hidden is remembered on every page, so the press that hides it says how
      // to undo it.
      function showHint() {
        var old = document.querySelector('.${HEADER_HINT_CLASS}');
        if (old) old.remove();
        var hint = document.createElement('div');
        hint.className = ${JSON.stringify(HEADER_HINT_CLASS)};
        hint.setAttribute('role', 'status');
        hint.textContent = ${JSON.stringify(HEADER_HINT_TEXT)};
        document.body.appendChild(hint);
        setTimeout(function() { hint.remove(); }, 3000);
      }
      if (window.__navToggle) return;
      window.__navToggle = true;
      // The reader's shared key guards (wiki-panes.ts), scoped to this IIFE.
      var MODAL_SELECTOR = ${JSON.stringify(MODAL_SELECTOR)};
      var modalOpen = ${modalOpen.toString()};
      var navMenuOpen = ${navMenuOpen.toString()};
      document.addEventListener('keydown', function(e) {
        // ⇧M only: a plain m is the wiki reader's «Mer» (wiki-key-sheet.ts). With
        // Caps Lock on, Shift+m reads as 'm' with Shift held on Windows and Linux.
        if ((e.key !== 'M' && e.key !== 'm') || !e.shiftKey) return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
        var t = e.target;
        if (t && (['INPUT','TEXTAREA','SELECT'].includes(t.tagName) || t.isContentEditable)) return;
        if (navMenuOpen(document) || modalOpen(document)) return;
        var hidden = document.documentElement.classList.toggle(${JSON.stringify(HEADER_HIDDEN_CLASS)});
        try { localStorage.setItem(KEY, hidden ? '1' : '0'); } catch (e) {}
        if (hidden) showHint();
        else {
          var old = document.querySelector('.${HEADER_HINT_CLASS}');
          if (old) old.remove();
        }
      });
    })();
  </script>`;
  return `
  <script>${themeInitScript()}</script>
  <script>${themeLabStubScript()}</script>${navToggle}${findBoxServed(profile, role) ? findBoxHtml(ownPages(profile), options?.reader === true) : ""}
  <script>
    if (!window.__fullscreenNav) {
      window.__fullscreenNav = true;

      // Toggle fullscreen with 'f' (skip when typing in inputs)
      document.addEventListener('keydown', function(e) {
        if (e.key === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey &&
            !['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName) &&
            !e.target.isContentEditable) {
          if (document.fullscreenElement) {
            document.exitFullscreen();
            sessionStorage.removeItem('fs');
          } else {
            document.documentElement.requestFullscreen();
            sessionStorage.setItem('fs', '1');
          }
        }
      });

      // Track exit via Escape or browser UI
      document.addEventListener('fullscreenchange', function() {
        if (!document.fullscreenElement) sessionStorage.removeItem('fs');
      });

      // Re-enter fullscreen after navigation if it was active
      if (sessionStorage.getItem('fs')) {
        document.documentElement.requestFullscreen().catch(function() {});
      }

${siteNavScript(role, profile)}
    }
  </script>
  ${siteHeaderHtml({ active: activePage, profile, role, quizHref, extra: (options?.headerLeftExtra ?? "") + (options?.headerRight ?? ""), theme: themeToggleHtml() })}
  <script>${themeToggleScript()}</script>`;
}
