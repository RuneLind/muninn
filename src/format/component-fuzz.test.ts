import { test, expect, describe } from "bun:test";
import { parseBlocks, scanInlineComponents } from "./markdown-ast.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { stripTokenSpans } from "../test/highlighted-code.ts";

/**
 * Hostile-input fuzz set for component blocks. The contract: the parser never
 * throws or hangs, and no platform renderer ever emits an executable `<script>`
 * from attacker-controlled attrs or bodies.
 */

const format = (md: string) => {
  const out = {
    web: formatWebHtml(md),
    telegram: formatTelegramHtml(md),
    slack: formatSlackMrkdwn(md),
  };
  // Battery-wide invariant (PR #307 review): a placeholder NUL sentinel must
  // never leak into served output on any platform, for any fuzz case. Runs on
  // every `format()` call in this file.
  expect(out.web).not.toContain("\x00");
  expect(out.telegram).not.toContain("\x00");
  expect(out.slack).not.toContain("\x00");
  return out;
};

describe("component fuzz — never throws, never injects", () => {
  test("unclosed tags degrade to text on every platform", () => {
    const md = "<Callout tone=\"info\">\nleft open forever\nmore lines";
    const out = format(md);
    // Web escapes the raw tag rather than opening a callout div.
    expect(out.web).toContain("&lt;Callout");
    expect(out.web).not.toContain('<div class="callout');
    expect(() => format(md)).not.toThrow();
  });

  test("attr injection cannot escape into markup", () => {
    const md = '<Callout title=""><script>alert(1)</script>">\nbody\n</Callout>';
    const out = format(md);
    expect(out.web).not.toContain("<script>");
    expect(out.telegram).not.toContain("<script>");
    // Slack has no HTML surface, but must not carry a live tag either.
    expect(out.slack).not.toContain("<script>");
  });

  test("attr value with quote-and-tag injection is neutralized", () => {
    const md = '<Pill tone="rec\"><img src=x onerror=alert(1)>">payload</Pill>';
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    // The payload survives only as inert escaped text — no live tag reaches the DOM.
    expect(out.web).not.toContain("<img");
    expect(out.web).toContain("&lt;img");
  });

  test("10k inline-closed tag bomb parses in a single pass without hanging", () => {
    const md = Array.from({ length: 10_000 }, () => "<Pill>x</Pill>").join("\n");
    const start = Date.now();
    const blocks = parseBlocks(md);
    expect(blocks).toHaveLength(10_000);
    expect(blocks.every((b) => b.type === "component")).toBe(true);
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  test("10k unclosed-tag bomb terminates and degrades to text", () => {
    const md = Array.from({ length: 10_000 }, () => "<Callout>").join("\n");
    const start = Date.now();
    const blocks = parseBlocks(md);
    // All unclosed → every line falls through to a single text block.
    expect(blocks).toEqual([{ type: "text", lines: Array(10_000).fill("<Callout>") }]);
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  test("5k unclosed-open bomb parses linearly (no O(n²) EOF re-scan)", () => {
    // Regression guard: before opens and closes were paired in one pass, each bare `<Callout>` open
    // re-scanned the whole tail looking for a close that never comes — O(n²),
    // ~3.3s at 10k, and re-run on every streaming delta. The one pass is
    // linear. Assert generously (< 2s) to avoid CI flake; locally this is tens
    // of ms.
    const md = Array.from({ length: 5_000 }, () => "<Callout>").join("\n");
    const start = Date.now();
    const blocks = parseBlocks(md);
    // Semantics unchanged: all unclosed → one text block of every raw line.
    expect(blocks).toEqual([{ type: "text", lines: Array(5_000).fill("<Callout>") }]);
    expect(Date.now() - start).toBeLessThan(2_000);
  });

  test("code fence inside a Callout is preserved verbatim, no premature close", () => {
    const md = "<Callout tone=\"info\">\n```ts\n// </Callout> inside a fence must not close\nconst x = 1;\n```\n</Callout>";
    const blocks = parseBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: "component", name: "Callout" });
    const kids = (blocks[0] as any).children;
    expect(kids).toHaveLength(1);
    expect(kids[0]).toMatchObject({ type: "code_block", lang: "ts" });
    expect(kids[0].code).toContain("</Callout> inside a fence");
    // Web output escapes the fence body and keeps the callout wrapper intact.
    const web = formatWebHtml(md);
    expect(web).toContain('<div class="callout callout-info">');
    expect(web).toContain("&lt;/Callout&gt; inside a fence");
  });

  test("Meter attr injection through value/tone cannot escape into markup", () => {
    const md = '<Meter value="4\"><script>alert(1)</script>" tone="good\"><img src=x onerror=alert(1)>">Autonomy</Meter>';
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(out.web).not.toContain("<script>");
    expect(out.web).not.toContain("<img");
    expect(out.telegram).not.toContain("<script>");
    expect(out.slack).not.toContain("<script>");
  });

  test("10k inline-closed Meter bomb parses in a single pass without hanging", () => {
    const md = Array.from({ length: 10_000 }, () => "<Meter value=\"4\" max=\"5\">L</Meter>").join("\n");
    const start = Date.now();
    const blocks = parseBlocks(md);
    expect(blocks).toHaveLength(10_000);
    expect(blocks.every((b) => b.type === "component")).toBe(true);
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  test("10k unclosed Meter bomb terminates and degrades to text", () => {
    const md = Array.from({ length: 10_000 }, () => "<Meter value=\"4\">").join("\n");
    const start = Date.now();
    const blocks = parseBlocks(md);
    // Meter is not self-closing, so a bare open never closes → one text block.
    expect(blocks).toEqual([{ type: "text", lines: Array(10_000).fill("<Meter value=\"4\">") }]);
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  test("Diff fence injection cannot escape into markup on any platform", () => {
    const md = "<Diff>\n```diff\n+<img src=x onerror=alert(1)>\n```\n</Diff>";
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(out.web).not.toContain("<img");
    expect(out.web).toContain("&lt;img");
    expect(out.telegram).not.toContain("<img");
    // Slack has no HTML surface; the payload is inert text inside a code fence.
    expect(out.slack.startsWith("```")).toBe(true);
  });

  test("FileTree fence content cannot inject markup on web/telegram", () => {
    const md = "<FileTree>\n```\n<img src=x onerror=alert(1)>\n```\n</FileTree>";
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(out.web).not.toContain("<img");
    expect(out.web).toContain("&lt;img");
    expect(out.telegram).not.toContain("<img");
  });

  test("Checklist item injection cannot escape into markup", () => {
    const md = "<Checklist>\n- [x] <img src=x onerror=alert(1)>\n</Checklist>";
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(out.web).not.toContain("<img");
    expect(out.web).toContain("&lt;img");
    expect(out.telegram).not.toContain("<img");
    expect(out.slack).not.toContain("<img");
  });

  test("AnnotatedCode file attr + fence injection cannot escape into markup", () => {
    const md =
      '<AnnotatedCode file="x\"><script>alert(1)</script>" lang="ts">\n```ts\n<img src=x onerror=alert(1)>\n```\n</AnnotatedCode>';
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    // The fence body is a token stream now, so BOTH halves run on the stripped
    // text: a leaked `<img` would otherwise be split across spans
    // (`<span class="tok-pun"><</span><span class="tok-fn">img</span>`) and the
    // negative canary — the half that names the vulnerability — would pass.
    expect(stripTokenSpans(out.web)).not.toContain("<script>");
    expect(stripTokenSpans(out.web)).not.toContain("<img");
    expect(stripTokenSpans(out.web)).toContain("&lt;img");
    expect(out.telegram).not.toContain("<script>");
  });

  test("CodeTabs/Tab label + body injection cannot escape into markup", () => {
    const md =
      '<CodeTabs>\n<Tab label="x\"><script>alert(1)</script>">\n```ts\n<img src=x onerror=alert(1)>\n```\n</Tab>\n</CodeTabs>';
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(stripTokenSpans(out.web)).not.toContain("<script>");
    expect(stripTokenSpans(out.web)).not.toContain("<img");
    expect(stripTokenSpans(out.web)).toContain("&lt;img");
    expect(out.telegram).not.toContain("<script>");
  });

  test("a Fold title cannot inject markup on any platform", () => {
    // The title must actually REACH a renderer for this to say anything: an
    // earlier fixture carried trailing junk after the tag's `>`, so it never
    // parsed as a component at all (parseBlocks → text) and every assertion here
    // was about escaped source text. This one parses, and the markup is in the
    // ATTRIBUTE, which is where a title's markup would come from.
    const md = '<Fold title="a <b>x</b> &amp; y">\n\nbody\n\n</Fold>';
    expect(parseBlocks(md)[0]?.type).toBe("component");
    const out = format(md);
    // Web: the summary carries the title as ESCAPED TEXT, tags and entity alike.
    expect(out.web).toContain("<summary>a &lt;b&gt;x&lt;/b&gt; &amp;amp; y</summary>");
    expect(out.web).not.toContain("<b>x");
    // Telegram: escaped inside the run-in bold it renders the title as.
    expect(out.telegram).toContain("a &lt;b&gt;x&lt;/b&gt; &amp;amp; y");
    expect(out.telegram).not.toContain("<b>x");
    // Slack is mrkdwn, not HTML: `renderInline` converts the tags away rather
    // than escaping them, so no HTML tag survives to be injected anywhere.
    expect(out.slack).not.toContain("<b>");
    expect(out.slack).toContain("y");
    for (const s of [out.web, out.telegram, out.slack]) expect(s).not.toContain("<script>");
  });

  test("deeply nested same-name tags do not blow the stack or mis-nest", () => {
    const depth = 50;
    const md = `${"<Callout>\n".repeat(depth)}core${"\n</Callout>".repeat(depth)}`;
    expect(() => parseBlocks(md)).not.toThrow();
    const blocks = parseBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: "component", name: "Callout" });
  });
});

describe("inline component fuzz — never throws, never injects", () => {
  test("attr injection through an inline Verdict/Pill cannot escape into markup", () => {
    const md =
      'mid <Pill tone="rec"><img src=x onerror=alert(1)></Pill> and <Verdict value="yes"><script>alert(1)</script></Verdict> end';
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(out.web).not.toContain("<img");
    expect(out.web).not.toContain("<script>");
    expect(out.web).toContain("&lt;img");
    expect(out.web).toContain("&lt;script&gt;");
    expect(out.telegram).not.toContain("<img");
    expect(out.telegram).not.toContain("<script>");
    expect(out.slack).not.toContain("<img");
    expect(out.slack).not.toContain("<script>");
  });

  test("10k inline-component bomb scans in a single linear pass", () => {
    const md = Array.from({ length: 10_000 }, () => "<Pill>x</Pill>").join(" ");
    const start = Date.now();
    const segs = scanInlineComponents(md);
    expect(segs.filter((s) => s.kind === "component")).toHaveLength(10_000);
    expect(Date.now() - start).toBeLessThan(2_000);
    // And the full web render of the bomb terminates well under the same budget.
    const renderStart = Date.now();
    expect(() => formatWebHtml(md)).not.toThrow();
    expect(Date.now() - renderStart).toBeLessThan(5_000);
  });

  test("Fact n/v attr injection cannot escape into markup", () => {
    const md =
      '<Fact n="4\"><script>alert(1)</script>" v="bad\"><img src=x onerror=alert(1)>">payload</Fact>';
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(out.web).not.toContain("<script>");
    expect(out.web).not.toContain("<img");
    expect(out.telegram).not.toContain("<script>");
    expect(out.slack).not.toContain("<script>");
  });

  test("FactCheck date/count attr injection cannot escape into markup", () => {
    const md =
      '<FactCheck date="2026-07-29\"><script>alert(1)</script>" ok="1\"><img src=x onerror=alert(1)>">\nbody\n</FactCheck>';
    expect(() => format(md)).not.toThrow();
    const out = format(md);
    expect(out.web).not.toContain("<script>");
    expect(out.web).not.toContain("<img");
    expect(out.telegram).not.toContain("<script>");
    expect(out.slack).not.toContain("<script>");
  });
});
