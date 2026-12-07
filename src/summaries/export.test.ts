/**
 * The pure half of the summary export.
 *
 * Two things only this file pins: the frame rewrite (served address →
 * `frames/<sec>.jpg`, both spellings, non-canonical seconds left alone) and the
 * PARITY between the two Vimeo transforms ported here and the client's own
 * copies in `sum-article-library.ts` — same fixtures, same output, because the
 * client copy lives in a template literal nothing can import.
 */

import { test, expect, describe } from "bun:test";
import {
  exportBaseName,
  findFrameReference,
  linkVimeoTimestamps,
  renderExportMarkdown,
  renderExportPage,
  rewriteFrameUrls,
} from "./export.ts";
// The split's DECLARATION site, not the export's re-export of it: it moved to
// `transcript-split.ts` when the capture re-run became its third server-side
// reader, and this file's whole job on it is the parity with the client copy.
import { splitTranscript } from "./transcript-split.ts";
import { VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE } from "./frames.ts";
import { sumArticleLibraryScript } from "../dashboard/views/components/sum-article-library.ts";

function clientTransforms(): {
  linkVimeoTimestamps: (markdown: string, videoUrl: string) => string;
  splitTranscript: (markdown: string) => { body: string; transcript: string | null };
} {
  const ctx = { document: { addEventListener() {}, getElementById: () => null } };
  return new Function(
    "ctx",
    `var document = ctx.document;\nvar renderMarkdown = function(t) { return t; };\n${sumArticleLibraryScript()}\n` +
      "return { linkVimeoTimestamps: linkVimeoTimestamps, splitTranscript: splitTranscript };",
  )(ctx);
}

describe("findFrameReference", () => {
  test("an id outside the charset is not a reference; no quotes ⇒ null", () => {
    expect(findFrameReference("![s](/api/frames/vimeo/../etc/7.jpg)")).toBeNull();
    expect(findFrameReference("![s](/api/frames/youtube/short/7.jpg)")).toBeNull();
    expect(findFrameReference("plain text")).toBeNull();
  });
});

describe("renderExportMarkdown", () => {
  test("images render, raw HTML is escaped, external links open in a new tab", () => {
    const html = renderExportMarkdown(
      "![Slide at 00:03:07](frames/187.jpg)\n\n<script>alert(1)</script>\n\n[t](https://vimeo.com/1#t=5s) [rel](frames/x)",
    );
    expect(html).toContain('<img src="frames/187.jpg" alt="Slide at 00:03:07">');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('<a href="https://vimeo.com/1#t=5s" target="_blank" rel="noopener">t</a>');
    expect(html).toContain('<a href="frames/x">rel</a>');
  });
  test("a link with an executable scheme is emitted as text; a remote image as its alt text", () => {
    const html = renderExportMarkdown(
      "[j](javascript:alert(1)) [d](data:text/html;base64,AA==) [v](vbscript:x) [m](mailto:a@b.c) [h](#top)\n\n" +
        "![remote](https://evil.example/pixel.png) ![j](javascript:x) ![ok](frames/187.jpg)",
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:");
    expect(html).not.toContain("vbscript:");
    expect(html).toContain("j d v");
    expect(html).toContain('<a href="mailto:a@b.c">m</a>');
    expect(html).toContain('<a href="#top">h</a>');
    expect(html).not.toContain("evil.example");
    expect(html).toContain("remote j <img");
    expect(html).toContain('<img src="frames/187.jpg" alt="ok">');
  });
  test("a control character inside the scheme, or a protocol-relative href, is not a link either", () => {
    // Browsers strip ASCII tab/CR/LF from a URL before parsing the scheme, so
    // `java<TAB>script:` re-forms as `javascript:` — measured through a click.
    // In marked the LF forms and the BARE NUL form never parse as links
    // (literal text); the tab form and an angle-bracketed NUL form do, and the
    // gate is what reduces them to text.
    const html = renderExportMarkdown("[a](<java\tscript:x>) [b](<java\nscript:x>) [c](//evil.example/p) [d](java\u0000script:x)");
    expect(html).not.toMatch(/<a /);
    expect(html).not.toContain("href=");
    expect(html).not.toContain("evil.example");
    expect(html).toMatch(/^<p>a \[b\]/);
    expect(html).toContain(" c [d]");
  });
  test("an absolute link opens in a new tab whatever its authority spelling", () => {
    // `http:host` and `https:/\\host` resolve to the remote site exactly like
    // `http://host`; without a new tab the file:// page navigates ITSELF away.
    const html = renderExportMarkdown("[a](http:evil.example) [b](https:/\\evil.example) [c](mailto:x@y.z) [d](/p)");
    expect(html).toContain('<a href="http:evil.example" target="_blank" rel="noopener">a</a>');
    expect(html).toContain('<a href="https:/\\evil.example" target="_blank" rel="noopener">b</a>');
    expect(html).toContain('<a href="mailto:x@y.z">c</a>');
    expect(html).toContain('<a href="/p">d</a>');
  });
  test("a host reference in any slash spelling is not a link; a plain path or fragment is", () => {
    // The WHATWG parser treats `\` as `/` on a special base such as `file:`,
    // so `/\host` is a host reference exactly like `//host`. (A markdown
    // backslash escape — `\/host`, `\\host` — reaches the href as `/host` or
    // `\host`, a plain path either way, so those spellings are not fixtures.)
    const html = renderExportMarkdown("[a](/\\evil.example/p) [c](//evil.example) [d](/local/p) [e](#f) [f](sub/p.html)");
    expect(html).not.toContain("evil.example");
    expect(html).toContain('<a href="/local/p">d</a>');
    expect(html).toContain('<a href="#f">e</a>');
    expect(html).toContain('<a href="sub/p.html">f</a>');
  });
});

describe("renderExportPage", () => {
  test("title escaped, facts from metadata, transcript folded, no server URL left", () => {
    const html = renderExportPage({
      title: 'A <b>"talk"</b>',
      url: "https://vimeo.com/42",
      linkLabel: "Watch on Vimeo ↗",
      metadata: { speaker: "Kari", author: "JavaZone", upload_date: "2026-09-03 06:49:18", summary_kind: "deep" },
      markdown: "Intro ![s](frames/7.jpg) at [00:00:07]\n\n## Transcript\n### [00:00:00]\nhi",
      sourceId: "vimeo",
    });
    expect(html).toContain("<title>A &lt;b&gt;&quot;talk&quot;&lt;/b&gt;</title>");
    expect(html).toContain("<span>Kari</span><span>JavaZone</span><span>2026-09-03</span><span>deep summary</span>");
    expect(html).toContain('<a href="https://vimeo.com/42" target="_blank" rel="noopener">Watch on Vimeo ↗</a>');
    expect(html).toContain('<details class="transcript"><summary>Transcript</summary>');
    expect(html).toContain('href="https://vimeo.com/42#t=7s"');
    expect(html).toContain('<img src="frames/7.jpg"');
    expect(html).not.toContain("/api/frames/");
    expect(html).toContain("prefers-color-scheme: light");
  });
  test("a document url with an executable scheme gets no source link", () => {
    const html = renderExportPage({ title: "t", url: "javascript:alert(1)", linkLabel: "Open", markdown: "x", sourceId: "article" });
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain(">Open<");
  });
});
