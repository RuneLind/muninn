import { test, expect, describe } from "bun:test";
import { renderedCodeRegions, inRenderedCode } from "./rendered-code.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { COMPONENT_NAMES } from "./markdown-ast.ts";

describe("renderedCodeRegions / inRenderedCode", () => {
  /** Offset of `needle` in `html`, so a case names what it probes. */
  const at = (html: string, needle: string) => html.indexOf(needle);

  test("a <code> the PAGE wrote is escaped, so it opens no phantom region", () => {
    // The non-nesting property this module relies on is the renderer's, not an
    // assumption: prose, a fence body and a component attribute all arrive
    // escaped, so a literal `<code` in the output is always one the renderer
    // emitted.
    for (const src of [
      "I wrote <code>x</code> in prose",
      '<Callout tone="info" title="<code>t</code>">\n\nbody\n\n</Callout>',
    ]) {
      expect(renderedCodeRegions(formatWebHtml(src))).toEqual([]);
    }
    // …and one quoted INSIDE a fence does not close its own region early.
    const fenced = formatWebHtml("```html\n<code>x</code>\n```");
    const r = renderedCodeRegions(fenced);
    expect(r).toHaveLength(1);
    expect(fenced.slice(r[0]!.start, r[0]!.end)).toBe("&lt;code&gt;x&lt;/code&gt;");
  });
});
