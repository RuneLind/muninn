/**
 * The pure half of `wiki-export-html.ts`: everything after the reader has rendered
 * the page. The browser half captures the article, the dark-theme mermaid SVGs and
 * the stylesheet's rule tree; this file cleans the article for life outside the
 * reader, keeps the CSS rules the page can use, and writes one standalone file.
 *
 * Split so the decisions are unit-tested without a browser: happy-dom parses the
 * captured HTML here through a private `Window` (no globals installed).
 */
import type { Browser } from "@playwright/test";
import { Window } from "happy-dom";
import { SYSTEM_PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { caseLimitState } from "../src/format/case-limit.ts";
import { installCasePictures } from "../src/dashboard/views/components/wiki-case-picture.ts";
import { NO_ANSWER } from "../src/format/question-package.ts";
import { parseQuestionLanguage } from "../src/format/question-labels.ts";
import { paintPackage, readPackage, wireVisits } from "../src/dashboard/views/components/wiki-package-picture.ts";
import { COMPACT_WORDS, DL_COMPACT_SHOWN, LENS_LABELS, MORE_WORDS } from "../src/format/reader-lens.ts";
import { formatNumber, tryRuleReader, wireTryRules } from "../src/format/try-rule-paint.ts";
import { unDropHeadDates } from "../src/dashboard/views/components/wiki-head-dates.ts";

/** A stylesheet rule as the browser half serializes it. */
export type RuleNode =
  | { k: "style"; sel: string; css: string }
  | { k: "keep"; css: string }
  | { k: "group"; head: string; kids: RuleNode[] };

/** Reader chrome that means nothing outside muninn: staleness pills, the provenance (session cost) strip and lists only a reader sees. */
export const CHROME_SELECTORS = [
  "#wikiStalePill",
  "#wikiStatusDate",
  ".wiki-stale-pill-slot",
  ".wiki-prov-strip",
  "[data-walkthrough-btn]",
  // The Agent lens swaps the article for the reader's agent pane, which the export does not carry.
  '.wiki-lens-switch [data-lens="agent"]',
  // "Open interactive ↗" on a diagram or embed opens a reader asset the file does not carry.
  "a.dgm-open",
  "a.embed-open",
  ".fact-btn",
  ".wiki-discuss-btn",
  // The effort card and the series card (D11, D12 in mimir plans/muninn-wiki-page-header-more):
  // they paint from the work map after load and link back into the reader.
  ".wiki-effort-card",
  ".wiki-series-head",
  // The twins slot: pages in other wikis the page's `sister:` names, each a reader link.
  ".wiki-sl-twins",
  // An areas wiki's page line and, a sibling of it, its hidden work list: both painted from the work map, not the page.
  ".wiki-sl-areas",
  ".wiki-sl-work-list",
  // An answer's earlier versions, in their closed fold; the current answer stays.
  "details.q-log",
  // The row of a video's slides: its pictures and its viewer are the reader's, and the page's file has neither.
  ".page-slides",
  // An Explained mark: says the passage was discussed and opens a reader card.
  "[data-explained-mark]",
  // «Click a box to choose that answer»: the boxes are off in the file.
  ".qt-hint",
];

/** Controls the exported page wires up itself; every other button or field is disabled. */
export const WIRED_CONTROLS = [
  ".wiki-lens-switch [data-lens]",
  ".wiki-status-line > .wiki-about-btn",
  ".wiki-count-pill-decisions",
  "section.vc button[data-vc-mode]",
  "section.st button[data-st-pick]",
  "section.try input.try-slider",
  "section.try :is(button[data-try-example], button[data-try-own])",
  ".cbl button",
  "input.cbl-range",
  "button.dl-more",
  "section.decision-log > button.dl-all",
  "section.status-rows > button.sr-all",
  "button.diagram-expand",
];

const DISABLED_TITLE = "Works in the muninn reader";

/**
 * A selector with the parts that depend on state the export cannot reproduce at
 * capture time removed: the theme and palette attributes on `html`, and dynamic
 * pseudo-classes and pseudo-elements. A rule is kept when either form matches.
 */
export function normalizeSelector(sel: string): string {
  return sel
    .replace(/(html|:root)\[data-(theme|palette)(="[^"]*")?\]/g, "$1")
    .replace(/:not\(\[data-(theme|palette)(="[^"]*")?\]\)/g, "")
    // The capture's scripts have run: a rule for a page without them (`:root:not(.try-js)`) matches nothing there.
    .replace(/:not\(\.[a-z]+-js\)/g, "")
    .replace(
      /::?(hover|focus-visible|focus-within|focus|active|visited|target|before|after|marker|placeholder|selection|first-letter|first-line|backdrop|-webkit-[a-z-]+|-moz-[a-z-]+)(\([^)]*\))?/g,
      "",
    )
    .trim();
}

/** Every selector the browser half must test, each style rule's own and its normalized form. */
export function selectorCandidates(tree: readonly RuleNode[]): string[] {
  const out = new Set<string>();
  const walk = (nodes: readonly RuleNode[]) => {
    for (const n of nodes) {
      if (n.k === "style") {
        out.add(n.sel);
        const norm = normalizeSelector(n.sel);
        if (norm) out.add(norm);
      } else if (n.k === "group") walk(n.kids);
    }
  };
  walk(tree);
  return [...out];
}

/** The CSS text of the rules whose selector (or its normalized form) matched; a group survives only with a kept child. */
export function assembleCss(tree: readonly RuleNode[], matched: ReadonlySet<string>): string {
  const keep = (n: RuleNode): string => {
    if (n.k === "keep") return n.css;
    if (n.k === "style") return matched.has(n.sel) || matched.has(normalizeSelector(n.sel)) ? n.css : "";
    const inner = n.kids.map(keep).filter(Boolean).join("\n");
    return inner ? `${n.head}{\n${inner}\n}` : "";
  };
  return tree.map(keep).filter(Boolean).join("\n");
}

/** At-rules whose block holds more rules, parsed into groups; any other block at-rule (keyframes, font-face, …) is kept whole. */
const GROUP_AT_RULES = new Set(["media", "supports", "container", "layer", "scope", "document", "starting-style"]);

/**
 * The stylesheet's rules, cut from its source text. The source and not the CSSOM:
 * Chrome serializes a `var()` shorthand that a later longhand in the same rule
 * overrides as empty longhands (`border-left-color: ;`), which a re-parse drops,
 * so the export lost the Tldr's border and the glossary underline. Handles
 * comments, quoted strings and nested grouping at-rules; statement at-rules
 * (`@charset`, `@import`) are dropped. Assumes no CSS nesting, which the reader
 * CSS does not use.
 */
export function parseCss(src: string): RuleNode[] {
  let i = 0;
  const n = src.length;
  const skipString = () => {
    const q = src[i];
    i++;
    while (i < n && src[i] !== q) i += src[i] === "\\" ? 2 : 1;
    i++;
  };
  const skipComment = () => {
    const end = src.indexOf("*/", i + 2);
    i = end < 0 ? n : end + 2;
  };
  const skipSpace = () => {
    for (;;) {
      while (i < n && /\s/.test(src[i] ?? "")) i++;
      if (src.startsWith("/*", i)) skipComment();
      else return;
    }
  };
  /** Advance to the next top-level `{`, `;` or `}` and return which it was. */
  const readPrelude = (): string => {
    while (i < n) {
      const c = src[i];
      if (c === '"' || c === "'") skipString();
      else if (src.startsWith("/*", i)) skipComment();
      else if (c === "{" || c === ";" || c === "}") return c;
      else i++;
    }
    return "";
  };
  /** From just after a `{`, advance past its matching `}`. */
  const skipBlock = () => {
    let depth = 1;
    while (i < n && depth > 0) {
      const c = src[i];
      if (c === '"' || c === "'") skipString();
      else if (src.startsWith("/*", i)) skipComment();
      else {
        if (c === "{") depth++;
        else if (c === "}") depth--;
        i++;
      }
    }
  };
  const parseList = (inBlock: boolean): RuleNode[] => {
    const out: RuleNode[] = [];
    while (i < n) {
      skipSpace();
      if (i >= n) break;
      if (src[i] === "}") {
        i++;
        if (inBlock) return out;
        continue;
      }
      const start = i;
      const end = readPrelude();
      if (end !== "{") {
        if (end === ";") i++;
        continue;
      }
      const brace = i;
      i++;
      const prelude = src.slice(start, brace).replace(/\/\*[\s\S]*?\*\//g, "").trim();
      const at = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase();
      if (at && GROUP_AT_RULES.has(at)) {
        const kids = parseList(true);
        if (kids.length) out.push({ k: "group", head: src.slice(start, brace), kids });
      } else {
        skipBlock();
        out.push(at ? { k: "keep", css: src.slice(start, i) } : { k: "style", sel: prelude, css: src.slice(start, i) });
      }
    }
    return out;
  };
  return parseList(false);
}

/** A stylesheet as the browser half sees it: `document.styleSheets` entries. */
export interface SheetLike {
  href: string | null;
  ownerNode: { textContent: string | null; closest?: (sel: string) => unknown } | null;
}

/**
 * Each stylesheet's source text: a linked sheet through `fetchText`, an inline one
 * read from its node. A linked sheet that fails to load (blocked, cross-origin) reads
 * as empty, so it costs its own rules and not the export. A `<style>` inside an
 * `<svg>`, anywhere in the document, reads as empty too: a diagram's own style
 * travels inside the article already, and one in mermaid's off-screen render host
 * (a body child) is a draw still in flight; both hold page-derived text. Every other
 * sheet is kept, a blog's accent block in `#articleWrap` included. Runs in the page
 * (`page.evaluate` of its source), so it is self-contained.
 */
export async function sheetSources(sheets: ArrayLike<SheetLike>, fetchText: (href: string) => Promise<string>): Promise<string[]> {
  return Promise.all(
    Array.from(sheets, (sheet) => {
      if (sheet.href) return fetchText(sheet.href).catch(() => "");
      const node = sheet.ownerNode;
      if (!node || (typeof node.closest === "function" && node.closest("svg"))) return Promise.resolve("");
      return Promise.resolve(node.textContent ?? "");
    }),
  );
}

export interface Captured {
  /** `.wiki-article-head` outerHTML. */
  headHtml: string;
  /** `.wiki-article` outerHTML, every `<details>` open and carrying `data-export-was-open`. */
  articleHtml: string;
  /** The mermaid SVGs rendered in the dark theme, in document order. */
  darkSvgs: string[];
  /** The wiki's reader language, for the lens switch's labels. Default `en`. */
  lang?: ExportLang;
  /** The origin of the reader the page was captured from; every link to it goes dead ({@link isReaderUrl}). */
  readerOrigin: string;
}

/** The file's lens switch, Overview and All in the reader's words (the reader
 *  mounts its own in the top bar, which the export does not capture). */
export function lensSwitchHtml(lang: ExportLang): string {
  const l = LENS_LABELS[lang];
  return (
    `<div class="export-bar"><div class="wiki-lens-switch" role="group" aria-label="${lang === "no" ? "Visning" : "Lens"}">` +
    `<button type="button" data-lens="overview">${escapeHtml(l.overview)}</button>` +
    `<button type="button" data-lens="all">${escapeHtml(l.all)}</button></div></div>`
  );
}

type El = ReturnType<typeof parse>;

/** Put the head and article in `lens`'s state, the reader's rule: the
 *  article's lens class, the pressed switch button, «Om siden» closed in
 *  Overview and open in All. */
function setExportLens(box: El, lens: "overview" | "all"): void {
  const art = box.querySelector(".wiki-article");
  // An article with no lens class (none the reader draws) is left as it is.
  if (art && /\blens-[a-z]+\b/.test(art.className)) art.className = `${art.className.replace(/\blens-[a-z]+\b/g, "").replace(/\s+/g, " ").trim()} lens-${lens}`;
  box.querySelectorAll(".wiki-lens-switch [data-lens]").forEach((b) => {
    const on = b.getAttribute("data-lens") === lens;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const about = box.querySelector("#wikiAboutPage");
  if (lens === "overview") about?.setAttribute("hidden", "");
  else about?.removeAttribute("hidden");
  box.querySelector(".wiki-status-line > .wiki-about-btn")?.setAttribute("aria-expanded", String(lens !== "overview"));
}

function parse(html: string) {
  const doc = new Window().document;
  const box = doc.createElement("div");
  box.innerHTML = html;
  return box;
}

/** Rename an SVG id and every id it prefixes (`wm-1_flowchart-…`) but not a longer id (`wm-10`). */
export function renameSvgIds(svg: string, id: string, suffix: string): string {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return svg.replace(new RegExp(`${esc}(?!\\d)`, "g"), `${id}${suffix}`);
}

/**
 * Every outermost SVG set aside before happy-dom parses the article, each replaced
 * by an empty placeholder span. happy-dom (21.0.4) drops everything after a
 * `<style>` inside an `<svg>` (any CSS, even an empty one, also in a nested SVG or
 * a foreignObject), and every mermaid SVG carries one, so parsing the article
 * whole would cut it short. The cleanup's edits inside an SVG are made on the
 * markup: its links ({@link cleanSvgLinks}) and a dark copy's ids ({@link renameSvgIds}).
 */
export function stashMermaid(html: string): { html: string; svgs: string[] } {
  const svgs: string[] = [];
  let out = "";
  let pos = 0;
  const start = /<svg\b/g;
  for (let m = start.exec(html); m; m = start.exec(html)) {
    let depth = 0;
    let end = -1;
    const tag = /<svg\b|<\/svg>/g;
    tag.lastIndex = m.index;
    for (let t = tag.exec(html); t; t = tag.exec(html)) {
      depth += t[0] === "</svg>" ? -1 : 1;
      if (depth === 0) {
        end = t.index + t[0].length;
        break;
      }
    }
    if (end < 0) break;
    out += html.slice(pos, m.index) + `<span data-export-svg="${svgs.length}"></span>`;
    svgs.push(html.slice(m.index, end));
    pos = end;
    start.lastIndex = end;
  }
  return { html: out + html.slice(pos), svgs };
}

/** Put stashed SVGs back, each through `render` (index, svg) → markup. */
export function restoreMermaid(html: string, svgs: readonly string[], render: (i: number, svg: string) => string = (_i, s) => s): string {
  return html.replace(/<span data-export-svg="(\d+)"><\/span>/g, (whole, n) => {
    const svg = svgs[Number(n)];
    return svg === undefined ? whole : render(Number(n), svg);
  });
}

/**
 * Whether an absolute http(s) URL points at the reader the export was taken from
 * or at a machine the receiver cannot reach. True for:
 *  - any URL on `readerOrigin`'s host (whatever the path, port or scheme), so every
 *    reader route goes, however its path is spelled; an origin that does not parse
 *    makes every URL true (fail closed);
 *  - a loopback, unspecified, private, link-local, CGNAT (Tailscale), 198.18/15,
 *    multicast (224/4) or reserved (240/4, broadcast included) IPv4 address; in
 *    IPv6 `::/96` (unspecified, loopback, IPv4-compatible), ULA (fc00::/7),
 *    link-local (fe80::/10) and site-local (fec0::/10), and an address whose
 *    embedded IPv4 is one of the above: IPv4-mapped (`::ffff:0:0/96`),
 *    IPv4-translated (`::ffff:0:0:0/96`), NAT64 (`64:ff9b::/96`), local-use NAT64
 *    (`64:ff9b:1::/48`, read at each RFC 6052 position it allows: /48 to /96)
 *    and 6to4 (`2002::/16`, bits 16-47);
 *  - `localhost`, any dotless name, and `.local`, `.localdomain`, `.lan`,
 *    `.internal`, `.intranet`, `.corp`, `.home`, `.home.arpa`, `.test` and
 *    `.ts.net` names, trailing dots stripped.
 * A reader path on another public host (a team's deployed reader) is false: whoever
 * receives the file may open it. A public name that DNS resolves to a private or
 * loopback address (`*.nip.io` and the like) is out of scope: it would take a
 * lookup to see. False for a non-http value. Shared by {@link linkFate} and
 * {@link selfCheck}; runs in the page as its source too, so it is self-contained.
 */
export function isReaderUrl(href: string, readerOrigin: string): boolean {
  if (!/^https?:\/\//i.test(href)) return false;
  const hostOf = (s: string) => new URL(s).hostname.toLowerCase().replace(/\.+$/, "");
  let host: string;
  let readerHost: string;
  try {
    host = hostOf(href);
    readerHost = hostOf(readerOrigin);
  } catch {
    return true;
  }
  if (!host || host === readerHost) return true;
  // First two octets of an IPv4 address: private, loopback, unspecified or otherwise unreachable.
  const privateV4 = (a: number, b: number) =>
    a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  if (host.startsWith("[")) {
    // The URL parser serializes IPv6 compressed, lower case, with an embedded IPv4 as two hextets.
    const [left = "", right] = host.slice(1, -1).split("::");
    const l = left ? left.split(":") : [];
    const r = right === undefined ? [] : right ? right.split(":") : [];
    const h = (right === undefined ? l : [...l, ...Array<string>(8 - l.length - r.length).fill("0"), ...r]).map((x) => parseInt(x, 16));
    if (h.length !== 8 || h.some((x) => !(x >= 0 && x <= 0xffff))) return true;
    const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0] = h;
    const embedded = () => privateV4(h6 >> 8, h6 & 0xff);
    if (!h0 && !h1 && !h2 && !h3 && !h4 && !h5) return true;
    if (!h0 && !h1 && !h2 && !h3 && !h4 && h5 === 0xffff) return embedded();
    if (!h0 && !h1 && !h2 && !h3 && h4 === 0xffff && !h5) return embedded();
    if (h0 === 0x64 && h1 === 0xff9b && !h2 && !h3 && !h4 && !h5) return embedded();
    // Local-use NAT64 may embed at any RFC 6052 prefix length the operator picked,
    // which the address does not carry: dead if the IPv4 read at any position is
    // private. /48, /56, /64 and /96 (the u octet, bits 64-71, skipped); /32 and /40
    // would read the 64:ff9b:1 prefix itself. Zero padding reads as 0/8, so dead too.
    if (h0 === 0x64 && h1 === 0xff9b && h2 === 1)
      return [[h3 >> 8, h3 & 0xff], [h3 & 0xff, h4 & 0xff], [h4 & 0xff, h5 >> 8], [h6 >> 8, h6 & 0xff]].some(([a = 0, b = 0]) => privateV4(a, b));
    if (h0 === 0x2002) return privateV4(h1 >> 8, h1 & 0xff);
    return (h0 & 0xfe00) === 0xfc00 || (h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0;
  }
  if (!host.includes(".")) return true;
  if (/(^|\.)localhost$|\.(local|localdomain|lan|internal|intranet|corp|home|home\.arpa|test|ts\.net)$/.test(host)) return true;
  // The URL parser has already turned 127.1, 0x7f.1 and 2130706433 into dotted quads.
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  return !!v4 && privateV4(Number(v4[1]), Number(v4[2]));
}

/** What the export does with a link: keep it (in-page), open it in a new tab (external), or turn it to text (relative, or a reader or private host, {@link isReaderUrl}). */
export function linkFate(href: string, readerOrigin: string): "keep" | "external" | "dead" {
  if (href.startsWith("#")) return "keep";
  if (/^https?:\/\//i.test(href) && !isReaderUrl(href, readerOrigin)) return "external";
  return "dead";
}

/**
 * {@link linkFate} applied to the `<a>` tags of an SVG's markup, which happy-dom
 * cannot parse (see {@link stashMermaid}): a SystemMap node links to its page.
 */
export function cleanSvgLinks(svg: string, readerOrigin: string): string {
  return svg.replace(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (tag, attrs: string) => {
    const href = /\s(?:xlink:)?href="([^"]*)"/.exec(attrs)?.[1];
    if (href === undefined) return tag;
    const fate = linkFate(href, readerOrigin);
    if (fate === "keep") return tag;
    const rest = attrs.replace(/\s+(?:xlink:href|href|target|rel)="[^"]*"/g, (m) => (fate === "external" && /^\s+(?:xlink:)?href=/.test(m) ? m : ""));
    return fate === "external" ? `<a${rest} target="_blank" rel="noopener">` : `<a${rest} data-export-dead="">`;
  });
}

/**
 * The article made fit for life outside the reader: chrome removed, links into the
 * local reader turned to text, each mermaid diagram paired with its dark render,
 * folds back to their authored state, and controls nothing drives disabled.
 */
export function cleanExport(c: Captured): { headHtml: string; articleHtml: string } {
  const stashed = stashMermaid(c.headHtml + c.articleHtml);
  const svgs = stashed.svgs.map((s) => cleanSvgLinks(s, c.readerOrigin));
  const box = parse(stashed.html);
  for (const sel of CHROME_SELECTORS) box.querySelectorAll(sel).forEach((e) => e.remove());
  // The file has no bar, so the head's «upd» it dropped beside a worked date shows again (D9, F3).
  unDropHeadDates(box);

  // The file's own lens switch, above the title. It starts in the lens the
  // capture ran in (Overview stays Overview; All, Agent or none give All).
  box.querySelectorAll(".wiki-lens-switch").forEach((e) => e.remove());
  box.querySelector(".wiki-article-head")?.insertAdjacentHTML("afterbegin", lensSwitchHtml(c.lang ?? "en"));
  setExportLens(box, box.querySelector(".wiki-article")?.classList.contains("lens-overview") ? "overview" : "all");

  box.querySelectorAll("a[href]").forEach((a) => {
    const fate = linkFate(a.getAttribute("href") ?? "", c.readerOrigin);
    if (fate === "keep") return;
    if (fate === "external") {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener");
    } else {
      a.removeAttribute("href");
      a.removeAttribute("target");
      a.removeAttribute("rel");
      a.setAttribute("data-export-dead", "");
    }
  });

  // A path into another wiki was code before the reader linked it: dead, it goes
  // back to that code, so neither its ` ⇄` marker nor its accent reads as a link.
  box.querySelectorAll("a.wiki-xlink[data-export-dead]").forEach((a) => a.replaceWith(...a.childNodes));

  // A slide's picture is served by the dashboard too: its name stands for it.
  box.querySelectorAll(".page-slide").forEach((slide) => slide.replaceChildren(slide.querySelector("img")?.getAttribute("alt") ?? ""));

  // An embedded reader page is served by the dashboard; the file cannot carry it.
  box.querySelectorAll("iframe[src]").forEach((f) => {
    if (linkFate(f.getAttribute("src") ?? "", c.readerOrigin) !== "dead") return;
    const note = f.ownerDocument.createElement("p");
    note.className = "export-embed-note";
    const title = f.getAttribute("title");
    note.textContent = `Embedded page${title ? ` “${title}”` : ""}: open it in the muninn reader.`;
    f.replaceWith(note);
  });

  // The capture shows the answer of the one who exports. In the file «Choose a
  // package» is as the server draws it, with the recommended rows ticked.
  box.querySelectorAll("section.qp").forEach((picture) => {
    const pkg = readPackage(picture as unknown as Element);
    if (!pkg) return;
    const { language } = parseQuestionLanguage(picture.closest("section.question")?.getAttribute("data-question-lang") ?? undefined);
    paintPackage(picture as unknown as Element, pkg, NO_ANSWER, false, language);
    picture.querySelectorAll(".qt-answer").forEach((b) => b.classList.remove("qt-chosen"));
    picture.querySelectorAll(".qt-pick").forEach((b) => b.setAttribute("aria-pressed", "false"));
  });

  box.querySelectorAll("details[data-export-was-open]").forEach((d) => {
    if (d.getAttribute("data-export-was-open") === "1") d.setAttribute("open", "");
    else d.removeAttribute("open");
    d.removeAttribute("data-export-was-open");
  });

  // The reader paints each Steps bar an opaque fill computed for the theme it was
  // drawn in (`paintStepsBar`); without it the reader's CSS fallback, the pane's fill, applies in both themes.
  box.querySelectorAll("section.stp > .stp-ctrl").forEach((bar) => {
    // happy-dom drops the emptied style attribute itself.
    (bar as unknown as HTMLElement).style.removeProperty("background-color");
  });

  // The page scrolls, not the article pane as in the reader, so the shell clips
  // sideways overflow (a scroll container would unstick the Steps bar) and each
  // bare table scrolls in its own box instead.
  box.querySelectorAll("table").forEach((t) => {
    const parent = t.parentElement;
    if (!parent || parent.matches(".tablewrap, .dt-wrap, .query-table-wrap, .table-box") || parent.closest("table")) return;
    const scroll = t.ownerDocument.createElement("div");
    scroll.className = "export-scroll";
    parent.insertBefore(scroll, t);
    scroll.append(t);
  });

  const wired = WIRED_CONTROLS.join(", ");
  box.querySelectorAll("button, input, textarea, select").forEach((el) => {
    if (el.matches(wired)) return;
    el.setAttribute("disabled", "");
    if (!el.getAttribute("title")) el.setAttribute("title", DISABLED_TITLE);
  });

  // Each mermaid diagram beside its dark render (the k-th `wm-` SVG of each pass). The
  // dark copy is renamed by its OWN id: the passes number diagrams from a per-draw
  // counter that can skip, so the two copies of one diagram need not share an id.
  const isMermaid = (svg: string) => /^<svg\b[^>]*\bid="wm-/.test(svg);
  const mermaidOrdinal = new Map<number, number>();
  svgs.forEach((svg, i) => {
    if (isMermaid(svg)) mermaidOrdinal.set(i, mermaidOrdinal.size);
  });
  const pair = (i: number, light: string) => {
    const k = mermaidOrdinal.get(i);
    const dark = k === undefined ? undefined : cleanSvgLinks(c.darkSvgs[k] ?? "", c.readerOrigin);
    if (!dark) return light;
    const darkId = /^<svg\b[^>]*\bid="([^"]+)"/.exec(dark)?.[1] ?? "";
    return `<div class="export-mm"><div class="export-mm-light">${light}</div><div class="export-mm-dark">${renameSvgIds(dark, darkId, "-dark")}</div></div>`;
  };
  const head = box.querySelector(".wiki-article-head");
  const article = box.querySelector(".wiki-article");
  return {
    headHtml: restoreMermaid(head?.outerHTML ?? "", svgs, pair),
    articleHtml: restoreMermaid(article?.outerHTML ?? "", svgs, pair),
  };
}

/**
 * Copies of the article in each state the exported page's script can switch to, so
 * the CSS for those states survives pruning: charts in table mode, decisions
 * expanded, every decision shown, folds flipped, every case of a story, every set of numbers of a rule to try, a visit pointed at, and the Overview and All lenses.
 */
export function stateVariants(articleHtml: string): string[] {
  const stashed = stashMermaid(articleHtml);
  articleHtml = stashed.html;
  const states = parse(articleHtml);
  states.querySelectorAll("section.vc").forEach((e) => e.classList.add("vc-mode-table"));
  states.querySelectorAll(".dl-item").forEach((e) => e.classList.add("dl-expanded"));
  states.querySelectorAll("section.decision-log").forEach((e) => e.classList.add("lens-show-all"));
  states.querySelectorAll("details").forEach((d) => (d.hasAttribute("open") ? d.removeAttribute("open") : d.setAttribute("open", "")));
  // A mark that is pressed, in a case board's limit view.
  states.querySelectorAll(".cbl button.cb-dot").forEach((e) => e.setAttribute("aria-pressed", "true"));
  // The room its script puts under the text, which print hides.
  if (states.querySelector(".cbl")) states.querySelector(".wiki-article")?.insertAdjacentHTML("beforeend", '<div class="cbl-room"></div>');
  states.querySelectorAll(".qp [data-qv-rows], .qp:has(.qv) .qp-row").forEach((e) => e.classList.add("qv-lit"));
  const lens = (l: string) => {
    const b = parse(articleHtml);
    const art = b.querySelector(".wiki-article");
    if (art) art.className = `${art.className.replace(/\blens-[a-z]+\b/g, "").trim()} lens-${l}`;
    return b.innerHTML;
  };
  // Each case of a story past the first, which the file opens on.
  const picks = Math.max(0, ...Array.from(states.querySelectorAll("[data-st-pick]"), (b) => Number(b.getAttribute("data-st-pick"))));
  const cases = Array.from({ length: picks }, (_, i) => {
    const b = parse(articleHtml);
    b.querySelectorAll("section.st").forEach((s) => s.setAttribute("data-st-case", String(i + 1)));
    return b.innerHTML;
  });
  // A rule to try with every set's picture shown, and the line for changed numbers.
  states.querySelectorAll("section.try [hidden]").forEach((e) => e.removeAttribute("hidden"));
  // Both lenses: a capture from Overview needs All's hide rules (D7's view) too.
  return [states.innerHTML, ...cases, lens("overview"), lens("all")].map((h) => restoreMermaid(h, stashed.svgs));
}

/** Copies of the head in the other lens's state, so the CSS for «Om siden»
 *  open or closed and the other pressed switch button survives pruning. */
export function headVariants(headHtml: string): string[] {
  const box = parse(headHtml);
  const lens = box.querySelector('.wiki-lens-switch [data-lens="overview"].on') ? "all" : "overview";
  box.insertAdjacentHTML("beforeend", `<div class="wiki-article lens-${lens}"></div>`);
  setExportLens(box, lens);
  return [box.querySelector(".wiki-article-head")?.outerHTML ?? ""];
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type ExportLang = keyof typeof MORE_WORDS;
export interface ExportLabels {
  more: string;
  less: string;
  showNewest: string;
  /** "Show all N decisions" around N: the script counts each log's decisions. */
  showAll: [before: string, after: string];
}

/** The labels the exported script writes, from the reader's own word tables. */
export function exportLabels(lang: ExportLang): ExportLabels {
  const n = 987654321;
  const [before = "", after = ""] = COMPACT_WORDS[lang].showAll(n).split(String(n));
  return { more: MORE_WORDS[lang].more, less: MORE_WORDS[lang].less, showNewest: COMPACT_WORDS[lang].showNewest(DL_COMPACT_SHOWN), showAll: [before, after] };
}

export interface StandaloneInput {
  title: string;
  description: string;
  css: string;
  headHtml: string;
  articleHtml: string;
  /** `<wiki>/<relPath>`, for the generator meta and the footer. */
  source: string;
  /** ISO date of the export. */
  date: string;
  /** The wiki's reader language; labels and `<html lang>` follow it. Default `en`. */
  lang?: ExportLang;
}

/** The theme button's cycle. The reader's warm palettes ride on `data-palette`; "Auto" clears both attributes so the OS media query picks them. */
export const THEME_MODES: ReadonlyArray<readonly [theme: string, palette: string, label: string]> = [
  ["", "", "◐ Auto"],
  ["light", SYSTEM_PALETTES.light, "☀ Light"],
  ["dark", SYSTEM_PALETTES.dark, "☾ Dark"],
];

/** Marks the exporter's own script, the one inline script {@link selfCheck} passes. */
export const EXPORT_SCRIPT_ATTR = "data-export-script";

/** CSS made safe for the head `<style>`: a closing style tag in it, any case, is
 *  escaped (`<\/style`), so no text in the CSS can end the element. */
export function escapeStyleText(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

/** The standalone document: pruned reader CSS, a centered card, the theme button and the controls' script. */
export function buildStandaloneHtml(o: StandaloneInput): string {
  const lang = o.lang ?? "en";
  const script = exportScript(exportLabels(lang));

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(o.title)}</title>
<meta name="description" content="${escapeHtml(o.description)}">
<meta name="generator" content="muninn scripts/wiki-export-html.ts from ${escapeHtml(o.source)}">
<style>
${escapeStyleText(o.css)}
/* --- standalone shell --- */
html, body { margin: 0; }
body { background: var(--bg-page); }
.export-shell { max-width: 1000px; margin: 24px auto 64px; background: var(--bg-panel);
  border: 1px solid var(--border, rgba(127,127,127,.25)); border-radius: 10px; }
.export-shell > .wiki-article-wrap { overflow-x: clip; height: auto; padding: 24px 32px; container: reading / inline-size; }
/* The table's own 12px margin (reader rule .wiki-article table) moves to its scroll box. */
.export-scroll { overflow-x: auto; margin: 12px 0; }
/* The reader slides these in Overview alone; in All its pane slides, and here nothing would. */
.table-box { overflow-x: auto; }
.export-scroll > table { margin: 0 !important; }
.diagram:fullscreen { background: var(--bg-panel); overflow: auto; padding: 24px; }
@media (max-width: 720px) {
  .export-shell { margin: 0; border-radius: 0; border: 0; }
  .export-shell > .wiki-article-wrap { padding: 16px; }
}
.export-shell a[data-export-dead] { color: inherit !important; text-decoration: none !important; border-bottom: 0 !important; pointer-events: none; }
.export-embed-note { margin: 0; padding: 12px 16px; border: 1px dashed var(--border, rgba(127,127,127,.35)); border-radius: 8px; opacity: .8; }
.export-mm-dark { display: none; }
html[data-theme="dark"] .export-mm-light { display: none; }
html[data-theme="dark"] .export-mm-dark { display: block; }
@media (prefers-color-scheme: dark) {
  html:not([data-theme="light"]) .export-mm-light { display: none; }
  html:not([data-theme="light"]) .export-mm-dark { display: block; }
}
.export-bar { margin: 0 0 14px; }
.export-theme { position: fixed; bottom: 16px; right: 16px; z-index: 10; font: inherit; font-size: 13px;
  padding: 4px 10px; border-radius: 999px; cursor: pointer; color: inherit;
  background: var(--bg-panel); border: 1px solid var(--border, rgba(127,127,127,.35)); }
.export-foot { max-width: 1000px; margin: -48px auto 32px; padding: 0 16px; font-size: 12px; opacity: .65; }
</style>
</head>
<body>
<button class="export-theme" type="button" title="Theme: follow system, light, dark">◐ Auto</button>
<div class="export-shell"><div class="wiki-article-wrap">
${o.headHtml}
${o.articleHtml}
</div></div>
<p class="export-foot">Exported ${escapeHtml(o.date)} from ${escapeHtml(o.source)}.</p>
<script ${EXPORT_SCRIPT_ATTR}>
${script}
</script>
</body>
</html>
`;
}



/** The exported page's script: theme cycle, lens switch and «Om siden», chart mode, a story's case, a rule to try, a case board's line, decision expand and show-all, in-page links, diagram full-window. */
export function exportScript(labels: ExportLabels): string {
  return `(() => {
  const root = document.documentElement;
  const btn = document.querySelector(".export-theme");
  const modes = ${JSON.stringify(THEME_MODES)};
  let i = 0;
  btn?.addEventListener("click", () => {
    i = (i + 1) % modes.length;
    const [theme, palette, label] = modes[i];
    if (theme) { root.setAttribute("data-theme", theme); root.setAttribute("data-palette", palette); }
    else { root.removeAttribute("data-theme"); root.removeAttribute("data-palette"); }
    btn.textContent = label;
  });
  const openTo = (el) => { for (let e = el; e; e = e.parentElement) if (e.tagName === "DETAILS") e.open = true; };
  const art = document.querySelector(".wiki-article");
  // «Om siden»: its button flips it; the lens sets it, closed in Overview, open in All (the reader's setAboutForLens).
  const about = document.getElementById("wikiAboutPage");
  const aboutBtn = document.querySelector(".wiki-status-line > .wiki-about-btn");
  const setAbout = (open) => {
    if (about) about.hidden = !open;
    aboutBtn?.setAttribute("aria-expanded", String(open));
  };
  aboutBtn?.addEventListener("click", () => setAbout(aboutBtn.getAttribute("aria-expanded") !== "true"));
  document.querySelectorAll(".wiki-lens-switch [data-lens]").forEach((b) => b.addEventListener("click", () => {
    art.className = art.className.replace(/\\blens-[a-z]+\\b/g, "").trim() + " lens-" + b.dataset.lens;
    document.querySelectorAll(".wiki-lens-switch [data-lens]").forEach((o) => {
      const on = o === b; o.classList.toggle("on", on); o.setAttribute("aria-pressed", String(on));
    });
    setAbout(b.dataset.lens !== "overview");
  }));
  document.querySelectorAll("section.vc button[data-vc-mode]").forEach((b) => b.addEventListener("click", () => {
    b.closest("section.vc").classList.toggle("vc-mode-table", b.dataset.vcMode === "table");
    b.closest(".vc-group")?.querySelectorAll("button").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
  }));
  // The reader's applyStoryCase (wiki-visuals.ts); its class on the root shows the buttons.
  root.classList.add("st-js");
  document.querySelectorAll("section.st button[data-st-pick]").forEach((b) => b.addEventListener("click", () => {
    const story = b.closest("section.st");
    story.dataset.stCase = b.dataset.stPick;
    story.querySelectorAll("button[data-st-pick]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
  }));
  // The reader's own code for a rule to try, by its source: it needs nothing around it.
  (${wireTryRules.toString()})(document, ${tryRuleReader.toString()}, ${formatNumber.toString()});
  // A case board's limit view: the reader's own code, by its source.
  (${installCasePictures.toString()})(document, ${caseLimitState.toString()});
  // The reader's own code for a card's visit, by its source: it needs nothing around it.
  (${wireVisits.toString()})(document);
  const labels = ${JSON.stringify(labels)};
  // The reader's setExpanded and setAllShown (wiki-lens.ts), both labels from its word tables.
  const setExpanded = (item, on) => {
    item.classList.toggle("dl-expanded", on);
    const b = item.querySelector(":scope > .dl-text > .dl-more");
    if (!b) return;
    b.textContent = on ? labels.less : labels.more;
    b.setAttribute("aria-expanded", String(on));
  };
  const setAllShown = (section, on) => {
    section.classList.toggle("lens-show-all", on);
    const b = section.querySelector(":scope > .dl-all");
    if (!b) return;
    const n = section.querySelectorAll(".dl-item.dl-decision").length;
    b.textContent = on ? labels.showNewest : labels.showAll[0] + n + labels.showAll[1];
    b.setAttribute("aria-expanded", String(on));
  };
  document.querySelectorAll("button.dl-more").forEach((b) => b.addEventListener("click", () => {
    const item = b.closest(".dl-item");
    setExpanded(item, !item.classList.contains("dl-expanded"));
  }));
  document.querySelectorAll("section.decision-log > button.dl-all").forEach((b) => b.addEventListener("click", () => {
    setAllShown(b.parentElement, !b.parentElement.classList.contains("lens-show-all"));
  }));
  // The status rows' «Vis alle N radene» (wiki-lens.ts's setRowsShown): both labels ride the button.
  const setRowsShown = (section, on) => {
    section.classList.toggle("lens-show-all", on);
    const b = section.querySelector(":scope > button.sr-all");
    if (!b) return;
    b.textContent = on ? b.dataset.less : b.dataset.more;
    b.setAttribute("aria-expanded", String(on));
  };
  document.querySelectorAll("section.status-rows > button.sr-all").forEach((b) => b.addEventListener("click", () => {
    setRowsShown(b.parentElement, !b.parentElement.classList.contains("lens-show-all"));
  }));
  document.querySelectorAll("button.diagram-expand").forEach((b) => b.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen(); else b.closest(".diagram")?.requestFullscreen?.();
  }));
  const pill = document.querySelector(".wiki-count-pill-decisions");
  const log = document.querySelector(".decision-log");
  if (pill && log) pill.addEventListener("click", () => { openTo(log); log.scrollIntoView({ behavior: "smooth", block: "start" }); });
  document.querySelectorAll('a[href^="#"]').forEach((a) => a.addEventListener("click", () => {
    const t = document.getElementById(decodeURIComponent(a.getAttribute("href").slice(1)));
    if (!t) return;
    openTo(t);
    // As the reader's reveal: a decision, or anything in its rest, shows the whole
    // item, and an older decision shows its whole log.
    const item = t.closest(".dl-item[id]");
    if (item?.querySelector(":scope > .dl-text > .dl-more")) setExpanded(item, true);
    const section = t.closest(".dl-older")?.closest("section.decision-log");
    if (section) setAllShown(section, true);
    // And a case row its group folds away is shown; the group's own button does nothing in the file.
    const group = t.closest(".cb-folded")?.closest(".cb-group");
    if (group) { group.classList.add("lens-show-all"); group.querySelectorAll(":scope > button").forEach((b) => { b.hidden = true; }); }
    // And anything past a status block's cut shows the block.
    const rows = t.closest(".sr-folded")?.closest("section.status-rows");
    if (rows) setRowsShown(rows, true);
  }));
})();`;
}


/**
 * The attributes whose value a browser may load or navigate to, checked by
 * {@link selfCheck}; no other attribute is read as a URL. A name is checked on every
 * element, whichever elements the standards give it to: over-approximating the
 * element costs nothing, since the reader emits none of these on the wrong element.
 *  - `whole`: the value is one URL. HTML Living Standard's attribute index (every
 *    URL-valued attribute: `action`, `cite`, `data`, `formaction`, `href`, `itemid`,
 *    `itemtype`, `manifest`, `ping`, `poster`, `src`), its obsolete features
 *    (`archive`, `background`, `classid`, `codebase`, `dynsrc`, `icon`, `longdesc`,
 *    `lowsrc`, `profile`, `datasrc`, `pluginspage`, `pluginurl`), SVG 2 (`href` and
 *    `xlink:href` on `a`, `image`, `use`, `feImage`, `script`, `pattern`,
 *    `textPath`, `mpath`, the gradients and `filter`), XML's `xml:base`, MathML's
 *    `href`, and Chromium's `attributionsrc`;
 *  - `srcset`: a candidate list (`srcset`, `imagesrcset`), each URL checked;
 *  - `css`: CSS whose `url()`, `image-set()` and `@import` targets load: `style`,
 *    the SVG 2 presentation attributes that take a `<url>` or an `<image>`, and the
 *    SMIL value attributes (`from`, `to`, `by`, `values`) that can set them.
 * `wiki-export-html.browser.test.ts` puts a loopback URL into 270 attribute names
 * on 55 elements, opens the file in Chromium from `file://`, loads and clicks it,
 * and fails if any attribute that sent a request is missing here.
 */
export const URL_ATTRIBUTES = {
  whole: [
    "href", "xlink:href", "src", "action", "formaction", "cite", "data", "poster", "manifest", "itemid", "itemtype", "ping",
    "archive", "background", "classid", "codebase", "dynsrc", "icon", "longdesc", "lowsrc", "profile", "datasrc", "pluginspage", "pluginurl",
    "xml:base", "attributionsrc",
  ],
  srcset: ["srcset", "imagesrcset"],
  css: ["style", "fill", "stroke", "filter", "clip-path", "mask", "marker-start", "marker-mid", "marker-end", "cursor", "from", "to", "by", "values"],
} as const;

/**
 * What in the written file would not work from disk or could load, navigate or run
 * something. Elements and the attributes on {@link URL_ATTRIBUTES}, not text and
 * not free-text attributes (`title`, `alt`, `aria-*`, `data-*`, `content` on
 * `meta[name]`, `placeholder`, `value`, `label`, a made-up name), which no browser
 * loads, so prose that quotes a URL never counts. Each problem as
 * `<tag attr="value">`, `<tag attr>` or `<tag>`.
 *
 * A URL is fine when it is in-page (`#…`), `mailto:`, `tel:`, an http(s) URL with
 * {@link isReaderUrl} false, or a png, jpeg, gif or webp `data:` image on
 * `img`/`source`. Reported:
 *  - the whole value of a `whole` attribute that is not fine, relative paths
 *    included, read as the URL parser does (outer spaces and control characters
 *    trimmed, tabs and newlines dropped), and any `<link>` or `<script>` with one;
 *  - each `srcset`/`imagesrcset` candidate that is not fine, split as Chromium does
 *    (a trailing comma ends the URL; one in-parens state, not a depth);
 *  - each `url()`, `src()`, `image-set()` string and `@import` target in a `css`
 *    attribute that is not fine, after CSS escapes are decoded and whitespace and
 *    tabs and newlines stripped;
 *  - any inline `<script>` but the exporter's own (`data-export-script`, the body's
 *    last element), and any `on*` event-handler attribute;
 *  - `iframe`, `object`, `embed`, `noscript`, `base`, `meta[http-equiv]`, a
 *    declarative shadow root (`template[shadowrootmode]`), an SVG `set`/`animate`
 *    that targets `href`, and the `srcdoc`, `ping`, `attributionsrc`, `background`
 *    and `codebase` attributes, whatever their value. The reader's article emits
 *    none of these (an embedded reader page becomes a note);
 *  - a reader-only list {@link CHROME_SELECTORS} should have removed, found by a
 *    marker other than the class it goes by, so renaming that class fails the file.
 * Not covered: CSS text inside a kept `<style>` element.
 * `isReader` is {@link isReaderUrl} and `attrs` is {@link URL_ATTRIBUTES}, passed in
 * because this runs in the page (`page.evaluate` of its source) and must be
 * self-contained.
 */
export function selfCheck(
  doc: Document,
  isReader: (href: string, readerOrigin: string) => boolean,
  readerOrigin: string,
  attrs: { readonly whole: readonly string[]; readonly srcset: readonly string[]; readonly css: readonly string[] },
): string[] {
  const FLAG_ATTRS = ["srcdoc", "ping", "attributionsrc", "background", "codebase"];
  // `frame` is unreachable today: the parser drops it outside a frameset, and an
  // export always has a body. Kept in case the file is ever parsed another way.
  const FLAG_TAGS = ["iframe", "frame", "object", "embed", "noscript", "base"];
  const READER_ONLY = ["[data-page-areas]", "[data-page-work-list]", ".q-log-item"];
  const fine = (v: string, tag: string) =>
    /^(#|mailto:|tel:)/i.test(v) ||
    (/^data:image\/(png|jpe?g|gif|webp)[;,]/i.test(v) && (tag === "img" || tag === "source")) ||
    (/^https?:\/\//i.test(v) && !isReader(v, readerOrigin));
  // As the URL parser reads a value: outer C0 controls and spaces go, tabs and newlines anywhere.
  const asUrl = (v: string) => v.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "").replace(/[\t\n\r]/g, "");
  // The URLs a CSS value loads: url(), src(), the strings of image-set() and @import.
  const cssTargets = (raw: string) => {
    const s = raw.replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?|\\([^\n])/gi, (_m, hex: string | undefined, ch: string | undefined) =>
      hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)) : (ch ?? ""),
    );
    const found: string[] = [];
    for (const m of s.matchAll(/(?<![\w-])(?:url|src)\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))/gi)) found.push(m[1] ?? m[2] ?? m[3] ?? "");
    for (const m of s.matchAll(/image-set\(/gi)) {
      let depth = 1;
      let i = (m.index ?? 0) + m[0].length;
      const from = i;
      for (; i < s.length && depth > 0; i++) depth += s.charAt(i) === "(" ? 1 : s.charAt(i) === ")" ? -1 : 0;
      for (const q of s.slice(from, i).matchAll(/"([^"]*)"|'([^']*)'/g)) found.push(q[1] ?? q[2] ?? "");
    }
    for (const m of s.matchAll(/@import\s*(?:"([^"]*)"|'([^']*)')/gi)) found.push(m[1] ?? m[2] ?? "");
    return found.map((t) => t.replace(/[\t\n\r\f]/g, "").trim());
  };
  // A srcset's URLs as Chromium splits them (HTML's "parse a srcset attribute"): a
  // URL is a whitespace-free run, and trailing commas end it with no descriptors;
  // otherwise descriptors run to a comma outside parentheses, where "outside" is one
  // in-parens state that any ")" leaves, not a depth.
  const srcsetUrls = (v: string) => {
    const urls: string[] = [];
    let i = 0;
    while (i < v.length) {
      while (i < v.length && /[\s,]/.test(v.charAt(i))) i++;
      if (i >= v.length) break;
      let j = i;
      while (j < v.length && !/\s/.test(v.charAt(j))) j++;
      const raw = v.slice(i, j);
      i = j;
      const url = raw.replace(/,+$/, "");
      if (url === raw) {
        let inParens = false;
        for (; i < v.length; i++) {
          const c = v.charAt(i);
          if (c === "(") inParens = true;
          else if (c === ")") inParens = false;
          else if (c === "," && !inParens) break;
        }
      }
      urls.push(url);
    }
    return urls;
  };
  const out: string[] = [];
  doc.querySelectorAll("*").forEach((el) => {
    const tag = el.tagName.toLowerCase();
    if (FLAG_TAGS.includes(tag)) out.push(`<${tag}>`);
    if (tag === "meta" && el.hasAttribute("http-equiv")) out.push(`<meta http-equiv="${el.getAttribute("http-equiv")}">`);
    // The legacy `shadowroot` attribute is unreachable today: Chromium no longer
    // reads it as a shadow root, so the template stays inert. Kept as cheap insurance.
    if (tag === "template" && (el.hasAttribute("shadowrootmode") || el.hasAttribute("shadowroot"))) out.push("<template shadowrootmode>");
    // Unreachable today: DOMParser never attaches a declarative shadow root (the
    // template above stays a template). Kept in case the check ever runs on a live page.
    if (el.shadowRoot) out.push(`<${tag}> (shadow root)`);
    // `animatemotion` is unreachable today: it moves an element and never sets `href`,
    // whatever its attributeName says. Kept so the list reads as SVG's animation set.
    if (["set", "animate", "animatemotion"].includes(tag) && /^(xlink:)?href$/i.test((el.getAttribute("attributeName") ?? "").trim())) out.push(`<${tag} attributeName="${el.getAttribute("attributeName")}">`);
    for (const name of FLAG_ATTRS) if (el.hasAttribute(name)) out.push(`<${tag} ${name}>`);
    for (const sel of READER_ONLY) if (el.matches(sel)) out.push(`<${tag}> (reader-only: ${sel})`);
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      if (/^on/.test(name)) out.push(`<${tag} ${a.name}>`);
      const bad = new Set<string>();
      if (attrs.whole.includes(name)) {
        const v = asUrl(a.value);
        if (tag === "link" || tag === "script" || !fine(v, tag)) bad.add(v);
      }
      if (attrs.srcset.includes(name)) for (const u of srcsetUrls(a.value)) if (!fine(asUrl(u), tag)) bad.add(u);
      if (attrs.css.includes(name)) for (const t of cssTargets(a.value)) if (!fine(t, tag)) bad.add(t);
      for (const b of bad) out.push(`<${tag} ${a.name}="${b}">`);
    }
    if (tag === "script" && !el.hasAttribute("src") && !(el.hasAttribute("data-export-script") && el === doc.body?.lastElementChild)) out.push("<script> (inline, not the exporter's)");
  });
  return out;
}

/**
 * {@link selfCheck} on `html` as Chromium's HTML parser reads it, before anything is
 * written. The page is a blank stub with scripts off and every other request
 * refused; the file is parsed there with `DOMParser`, never loaded as the page, so
 * nothing in it runs, loads or navigates during the check (a `meta` refresh would
 * replace a loaded page under the check), and a declarative shadow root stays a
 * visible `<template>` instead of being attached, closed and out of sight.
 */
export async function checkExport(browser: Browser, html: string, readerOrigin: string): Promise<string[]> {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await ctx.newPage();
    const url = "http://export-check.invalid/";
    await page.route("**/*", (r) => (r.request().url() === url ? r.fulfill({ body: "<!DOCTYPE html><title>check</title>", contentType: "text/html; charset=utf-8" }) : r.abort()));
    await page.goto(url);
    return await page.evaluate<string[]>(
      `(${selfCheck.toString()})(new DOMParser().parseFromString(${JSON.stringify(html)}, "text/html"), ${isReaderUrl.toString()}, ${JSON.stringify(readerOrigin)}, ${JSON.stringify(URL_ATTRIBUTES)})`,
    );
  } finally {
    await ctx.close();
  }
}

export interface CliArgs {
  wiki: string;
  relPath: string;
  out: string;
  base: string;
  /** The lens the reader opens the page in for the capture; none leaves the reader's default. */
  lens?: "overview" | "all";
}

/** `<wiki> <relPath> <out.html>` with `--base <url>` and `--lens overview|all` anywhere; null on a missing, bad or extra argument. */
export function parseCliArgs(argv: readonly string[]): CliArgs | null {
  const args = [...argv];
  let base = "http://localhost:3010";
  const at = args.indexOf("--base");
  if (at >= 0) {
    const value = args[at + 1];
    if (!value || value.startsWith("--")) return null;
    base = value.replace(/\/+$/, "");
    args.splice(at, 2);
  }
  let lens: CliArgs["lens"];
  const li = args.indexOf("--lens");
  if (li >= 0) {
    const value = args[li + 1];
    if (value !== "overview" && value !== "all") return null;
    lens = value;
    args.splice(li, 2);
  }
  const [wiki, relPath, out] = args;
  if (args.length !== 3 || !wiki || !relPath || !out) return null;
  return lens ? { wiki, relPath, out, base, lens } : { wiki, relPath, out, base };
}
