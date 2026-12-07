/**
 * Reads rendered markup the way a browser does (happy-dom's parser, no globals
 * installed), so an escape test sees an attribute break-out as the browser
 * would: a `"` left raw in an attribute ends it, and what follows becomes
 * attributes of its own.
 */
import { Window } from "happy-dom";

export interface ParsedHtml {
  /** Every `on…` attribute in the markup, as `tag[name]=value`. */
  handlers: string[];
  /** Every value of `name` on any element, as the browser reads it. */
  attr: (name: string) => string[];
}

export function parseHtml(html: string): ParsedHtml {
  const doc = new Window().document;
  doc.body.innerHTML = html;
  const els = [...doc.body.querySelectorAll("*")];
  return {
    handlers: els.flatMap((e) =>
      [...e.attributes].filter((a) => /^on/i.test(a.name)).map((a) => `${e.tagName.toLowerCase()}[${a.name}]=${a.value}`),
    ),
    attr: (name) => els.filter((e) => e.hasAttribute(name)).map((e) => e.getAttribute(name)!),
  };
}
