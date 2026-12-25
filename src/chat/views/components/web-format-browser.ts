/// <reference lib="dom" />
/**
 * Browser entrypoint for the chat page formatters. Bundled by Bun.build()
 * (see web-format-client.ts) and injected as an IIFE into the chat HTML.
 *
 * `formatWebHtml`, `formatAnswerHtml` and `renderSlackMrkdwn` are re-exported as-is from their
 * canonical modules so the browser uses the SAME functions as the server.
 * `sanitizeHtml` is browser-only because it needs the DOM.
 *
 * All of them are attached to `globalThis` so the surrounding inline script
 * (CHAT_SCRIPT in page.ts) can call them by bare name.
 */

import { formatAnswerHtml } from "../../../web/answer-html.ts";
import { formatWebHtml } from "../../../web/web-format.ts";
import { renderSlackMrkdwn } from "./slack-mrkdwn.ts";
import { enhanceCodeTabs } from "../../../dashboard/views/components/code-tabs.ts";
import {
  enhanceCodeBlocks,
  unwrapCodeBlockChrome,
} from "../../../dashboard/views/components/code-block-chrome.ts";
import { COMPONENT_CLASS_ALLOW } from "./component-class-allow.ts";

const TG_TAGS = ["b", "strong", "i", "em", "u", "s", "del", "code", "pre", "a", "br", "span"];
const WEB_TAGS = [
  ...TG_TAGS,
  "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li",
  "blockquote", "hr",
  "table", "thead", "tbody", "tr", "th", "td",
  "p", "details", "summary",
  // The FactCheck appendix wraps each claim's evidence in a <section>; without
  // it the client re-render flattens the whole appendix to text.
  "section",
  // Component block markup (`web-format.ts`) + any raw component tags an answer
  // might emit before parsing lands them. Without these the sanitizer would
  // flatten components to text on the client re-render.
  "div", "figure", "figcaption",
  "callout", "verdict", "pill", "fileref", "comparisontable",
  // CodeTabs needs its <button> tabs to survive so the enhancer can wire them.
  "button",
];

// The sanitizer's class allowlist. Its own dependency-free module so a unit
// test can read it without importing this ENTRYPOINT, whose last line publishes
// six browser globals — see `component-class-allow.ts`.

/** The only `id` the sanitizer lets through — the fact-check appendix's per-claim
 *  anchor, which the chip's expand-on-click resolves by id. */
const FC_CLAIM_ID_RE = /^fc-claim-\d+$/;

function classIsComponent(value: string): boolean {
  const tokens = value.trim().split(/\s+/);
  return tokens.length > 0 && tokens.every((t) => COMPONENT_CLASS_ALLOW.has(t));
}

function sanitizeHtml(html: string, isWeb: boolean): string {
  const allowedTags = isWeb ? WEB_TAGS : TG_TAGS;
  const tmp = document.createElement("div");
  tmp.innerHTML = html;

  function walk(node: Node) {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      if (!allowedTags.includes(tag)) {
        const text = document.createTextNode(el.textContent || "");
        node.replaceChild(text, el);
        continue;
      }
      const attrs = Array.from(el.attributes);
      for (const attr of attrs) {
        if (tag === "a" && attr.name === "href" && /^https?:\/\//.test(attr.value)) continue;
        if (tag === "a" && (attr.name === "target" || attr.name === "rel")) continue;
        if (tag === "code" && attr.name === "class") continue;
        if (attr.name === "class" && classIsComponent(attr.value)) continue;
        // Fact-check wiring: the chip needs its claim pointer + expanded state,
        // the claim section needs the anchor the chip resolves, and the chip's
        // glyph stays hidden from assistive tech (the label span carries it).
        if (tag === "button" && (attr.name === "data-fact" || attr.name === "aria-expanded")) continue;
        if (tag === "section" && attr.name === "data-claim") continue;
        if (tag === "section" && attr.name === "id" && FC_CLAIM_ID_RE.test(attr.value)) continue;
        if (attr.name === "aria-hidden" && attr.value === "true") continue;
        // A `<Fold open="true">` renders `<details open>`, and the attribute IS
        // the state — stripped, an author's deliberately-expanded section arrives
        // collapsed in chat. Scoped to `details`: `open` on anything else is not
        // ours to keep.
        if (tag === "details" && attr.name === "open") continue;
        // An ordered list's own numbers: `start` on a list that does not begin
        // at 1, `value` on an item that keeps its source number. Digits only.
        if (((tag === "ol" && attr.name === "start") || (tag === "li" && attr.name === "value")) && /^\d{1,9}$/.test(attr.value)) continue;
        el.removeAttribute(attr.name);
      }
      if (tag === "a") {
        // An anchor whose href did not survive (an in-page `#d4`, a DecisionLog
        // chip) goes nowhere here. A chip keeps its allowlisted class on a
        // span, so it keeps its pill; anything else becomes plain text.
        if (!el.hasAttribute("href")) {
          walk(el);
          const cls = el.getAttribute("class");
          if (cls) {
            const span = document.createElement("span");
            span.setAttribute("class", cls);
            span.append(...Array.from(el.childNodes));
            el.replaceWith(span);
          } else el.replaceWith(...Array.from(el.childNodes));
          continue;
        }
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener");
      }
      walk(el);
    }
  }
  walk(tmp);
  return tmp.innerHTML;
}

Object.assign(globalThis, { formatWebHtml, formatAnswerHtml, renderSlackMrkdwn, sanitizeHtml, enhanceCodeTabs, enhanceCodeBlocks, unwrapCodeBlockChrome });
