import { test, expect } from "bun:test";
import { formatTelegramHtml, formatTelegramHtmlChunks, stripHtml, TELEGRAM_MAX_MESSAGE } from "./telegram-format.ts";

test("converts markdown links", () => {
  expect(formatTelegramHtml("[click](https://example.com)")).toBe(
    '<a href="https://example.com">click</a>',
  );
});

test("preserves code blocks and escapes HTML inside them", () => {
  const input = "```ts\nconst x = 1 < 2;\n```";
  expect(formatTelegramHtml(input)).toBe(
    '<pre><code class="language-ts">const x = 1 &lt; 2;</code></pre>',
  );
});

test("preserves inline code and escapes HTML inside", () => {
  expect(formatTelegramHtml("use `<div>` here")).toBe(
    "use <code>&lt;div&gt;</code> here",
  );
});

test("escapes ampersands in regular text", () => {
  expect(formatTelegramHtml("A & B")).toBe("A &amp; B");
});

test("does not double-escape existing HTML entities", () => {
  expect(formatTelegramHtml("&amp; &lt;")).toBe("&amp; &lt;");
});

test("italic does not overlap with links (prevents Telegram parse error)", () => {
  // This pattern caused: "expected </a>, found </i>" in Telegram
  const input = "Check *[this link](https://example.com) for details*";
  const result = formatTelegramHtml(input);
  // Link should be protected — italic wraps around the placeholder, not inside the <a> tag
  expect(result).toContain('<a href="https://example.com">this link</a>');
  expect(result).not.toMatch(/<a[^>]*>.*<i>.*<\/a>/); // no <i> starting inside <a> and closing outside
});

test("component: Callout title with angle brackets is escaped", () => {
  const out = formatTelegramHtml("<Callout title=\"a<b\">\nx\n</Callout>");
  expect(out).toContain("a&lt;b");
  expect(out).not.toContain("<b>a<b</b>");
});

test("inline component injection through inner text cannot emit a live tag", () => {
  const out = formatTelegramHtml("tag <Pill tone=\"rec\"><img src=x onerror=alert(1)></Pill> here");
  expect(out).not.toContain("<img");
  expect(out).toContain("&lt;img");
});

test("Embed fallback line echoes only a gated src", () => {
  expect(formatTelegramHtml('<Embed src="./arch.html" />')).toContain("Embedded page: ./arch.html");
  const bad = formatTelegramHtml('<Embed src="javascript:alert(1)" />');
  expect(bad).toContain("Embedded page: invalid embed");
  expect(bad).not.toContain("javascript:");
});

test("F29: a marker word between a link and a code span forges no placeholder", () => {
  expect(formatTelegramHtml("[l](https://x.com)INLINE0`c`")).toBe('<a href="https://x.com">l</a>INLINE0<code>c</code>');
});

/** Text Telegram counts: tags removed, entities as one char. */
const visible = (html: string) =>
  html.replace(/<\/?(b|i|u|s|code|pre|a|tg-spoiler|blockquote)\b[^>]*>/gi, "").replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, "x");
const tagsBalanced = (html: string) =>
  ["b", "i", "s", "u", "code", "pre", "a", "blockquote"].every(
    (t) => (html.match(new RegExp(`<${t}[\\s>]`, "g"))?.length ?? 0) === (html.match(new RegExp(`</${t}>`, "g"))?.length ?? 0),
  );
const words = (s: string) => s.replace(/\s+/g, " ").trim();

// A weekly X digest (over 4096 chars of visible text) was refused whole by Telegram
// with 400 "message is too long" (2026-11-24); the watcher runner now sends chunks.
const digestBullet = (i: number) =>
  `- [@author${i}](https://x.com/author${i}/status/${1_000_000_000 + i}) — a sentence about item ${i} long enough to matter.`;
const longDigest = `𝕏 **X Weekly Digest**\n**Themes of the Week**\n${Array.from({ length: 80 }, (_, i) => digestBullet(i)).join("\n")}`;

test("formatTelegramHtmlChunks: an over-cap digest splits under the cap without cutting a tag", () => {
  expect(visible(formatTelegramHtml(longDigest)).length).toBeGreaterThan(TELEGRAM_MAX_MESSAGE);
  const chunks = formatTelegramHtmlChunks(longDigest);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) {
    expect(visible(c).length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE);
    expect(c.match(/<a /g)?.length ?? 0).toBe(c.match(/<\/a>/g)?.length ?? 0);
  }
  // Every bullet survives, in order, exactly once.
  const joined = chunks.join("\n");
  for (let i = 0; i < 80; i++) expect(joined.split(`>@author${i}</a>`).length).toBe(2);
  expect(joined.indexOf(">@author0<")).toBeLessThan(joined.indexOf(">@author79<"));
});

test("formatTelegramHtmlChunks: a fence cut across parts is closed and reopened, code stays escaped", () => {
  const md = "Intro\n```html\n" + Array.from({ length: 30 }, (_, i) => `<b>bold ${i} <i>open`).join("\n") + "\n```\nOutro";
  const chunks = formatTelegramHtmlChunks(md, 300);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) {
    expect(visible(c).length).toBeLessThanOrEqual(300);
    expect(c).not.toContain("```");
    expect(c).toContain("<pre>");
    expect(c.match(/<pre>/g)!.length).toBe(c.match(/<\/pre>/g)?.length ?? 0);
    expect(c).not.toMatch(/<b>|<i>/); // the code's tags stay &lt;-escaped
  }
  for (let i = 0; i < 30; i++) expect(chunks.join("\n").split(`bold ${i} `).length).toBe(2);
});

test("formatTelegramHtmlChunks: one over-budget line never cuts a link or bold span", () => {
  const md = Array.from({ length: 40 }, (_, i) => `**bold ${i} words** [link label ${i}](https://x.com/a/${i})`).join(" ");
  const chunks = formatTelegramHtmlChunks(md, 300);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) {
    expect(c).not.toMatch(/\]\(|\[link|\*\*/);
    expect(c.match(/<a /g)?.length ?? 0).toBe(c.match(/<\/a>/g)?.length ?? 0);
  }
  for (let i = 0; i < 40; i++) expect(chunks.join(" ")).toContain(`<a href="https://x.com/a/${i}">link label ${i}</a>`);
});

test("formatTelegramHtmlChunks: HTML over the cap but visible text under it stays one message", () => {
  // Telegram's 4096 counts text after entity parsing; hrefs do not count.
  const md = Array.from({ length: 30 }, (_, i) => `- [@a${i}](https://x.com/some/long/path/status/${10 ** 15 + i}) — note ${i}`).join("\n");
  const html = formatTelegramHtml(md);
  expect(html.length).toBeGreaterThan(1000);
  expect(visible(html).length).toBeLessThan(1000);
  expect(formatTelegramHtmlChunks(md, 1000)).toEqual([html]);
});

test("formatTelegramHtmlChunks: italic, underscore and strike spans on one long line are never cut", () => {
  const md = Array.from({ length: 30 }, (_, i) => `*italic ${i} words here* _under ${i} words_ ~~strike ${i} words~~ **bold *mixed ${i}* run** plain`).join(" ");
  const chunks = formatTelegramHtmlChunks(md, 300);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) {
    expect(c).not.toMatch(/\*|~~|(^|\s)_/);
    expect(tagsBalanced(c)).toBe(true);
  }
});

test("formatTelegramHtmlChunks: chunks carry exactly the whole render's text, within the cap, tags balanced", () => {
  const code = (n: number) => Array.from({ length: n }, (_, i) => `const v${i} = a < b && c;`).join("\n");
  const cases = [
    "~~~py\n" + code(30) + "\n~~~\nafter", // tilde fence: prose to this renderer
    "```foo``` is inline code\n" + Array.from({ length: 30 }, (_, i) => `line ${i} of prose here`).join("\n"),
    "    ```\n" + code(30) + "\n    ```", // 4-space indent: not a fence here
    "```ts\n" + code(10) + "\n```js\n" + code(10) + "\n```\ntail", // a closer with an info string
    "```" + "x".repeat(400) + "\nabc def\n```", // an opener longer than the cap
    "Intro\n```html\n" + Array.from({ length: 30 }, (_, i) => `<b>bold ${i} <i>open`).join("\n") + "\n```\nOutro",
  ];
  for (const md of cases) {
    const chunks = formatTelegramHtmlChunks(md, 300);
    for (const c of chunks) {
      expect(visible(c).length).toBeLessThanOrEqual(300);
      expect(tagsBalanced(c)).toBe(true);
    }
    expect(words(visible(chunks.join("\n")))).toBe(words(visible(formatTelegramHtml(md))));
  }
});

// --- fix round 2 batch 1 ---

test("formatTelegramHtmlChunks: one 120k-char tag-dense line chunks in linear time", () => {
  const md = "**a** ".repeat(20_000);
  const t0 = performance.now();
  const chunks = formatTelegramHtmlChunks(md);
  expect(performance.now() - t0).toBeLessThan(1500); // was 12.7 s: every cut re-measured from offset 0
  for (const c of chunks) expect(visible(c).length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE);
});

test("formatTelegramHtmlChunks: a plain-text hard cut never splits a surrogate pair", () => {
  const chunks = formatTelegramHtmlChunks("a" + "😀".repeat(3000));
  expect(chunks.length).toBeGreaterThan(1);
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const c of chunks) expect(c).not.toMatch(lone);
});

test("formatTelegramHtmlChunks: a long line with no space outside a tag goes as capped plain text", () => {
  const md = "**" + "word ".repeat(2000).trim() + "**"; // every space sits inside <b>
  const chunks = formatTelegramHtmlChunks(md, 300);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) expect(visible(c).length).toBeLessThanOrEqual(300);
  expect(words(visible(chunks.join(" ")))).toBe(words(visible(formatTelegramHtml(md))));
});

test("formatTelegramHtmlChunks: a code line longer than the cap is cut and stays in <pre>", () => {
  const chunks = formatTelegramHtmlChunks("```\n" + "x".repeat(700) + "\n```", 300);
  expect(chunks.length).toBeGreaterThan(2);
  for (const c of chunks) {
    expect(visible(c).length).toBeLessThanOrEqual(300);
    expect(c.startsWith("<pre>")).toBe(true);
  }
});

test("formatTelegramHtmlChunks: no chunk is blank or starts or ends with whitespace", () => {
  const md = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} has a few words in it.\n\n\n`).join("");
  const chunks = formatTelegramHtmlChunks(md, 200);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) {
    expect(c.length).toBeGreaterThan(0);
    expect(c).toBe(c.trim());
  }
});

// --- architecture review 2026-12-07, F20 + F22 ---

test("F20: a stray < before an inline tag is escaped and leaves the tag whole", () => {
  expect(formatTelegramHtml("if x<y then call `foo()` now")).toBe("if x&lt;y then call <code>foo()</code> now");
  // A stray `<b ` is not an allowed tag because a `<` comes before its `>`.
  expect(formatTelegramHtml("a <b then `x` done")).toBe("a &lt;b then <code>x</code> done");
});

test("F20: a bare < with no later > is escaped", () => {
  expect(formatTelegramHtml("a < b")).toBe("a &lt; b");
});

test("F20 guard: allowed tags pass byte-identically and a tag-shaped run stays escaped", () => {
  expect(formatTelegramHtml("1 < 2 > 0")).toBe("1 &lt; 2 &gt; 0");
  expect(formatTelegramHtml("<b>x</b> <i>y</i> <u>z</u> <s>w</s>")).toBe("<b>x</b> <i>y</i> <u>z</u> <s>w</s>");
});

// Fix round 1 of #949: a name-prefix test kept comparison prose as an open `<b …>` or `<a …>`.
test("F20: comparison prose that starts like an allowed tag is escaped", () => {
  expect(formatTelegramHtml("if a<b and c>d")).toBe("if a&lt;b and c&gt;d");
  expect(formatTelegramHtml("x<a and y>b")).toBe("x&lt;a and y&gt;b");
  expect(formatTelegramHtml("if a<b and c>d then call `f()`")).toBe("if a&lt;b and c&gt;d then call <code>f()</code>");
});

// The inline tags reach the raw-tag filter; code blocks bypass it but do reach the
// whole-render balance pass, including the `language-c#` class the filter would refuse.
test("F20 guard: the renderer's inline tags and code blocks, and the raw extras, pass byte-identically", () => {
  expect(formatTelegramHtml("see [docs](https://x.test/a?b=1&c=\"q\") and **bold**")).toBe(
    'see <a href="https://x.test/a?b=1&amp;c=&quot;q&quot;">docs</a> and <b>bold</b>',
  );
  expect(formatTelegramHtml("```ts\nconst a = 1;\n```")).toBe('<pre><code class="language-ts">const a = 1;</code></pre>');
  expect(formatTelegramHtml("```c#\nint a;\n```")).toBe('<pre><code class="language-c#">int a;</code></pre>');
  const raw = '<tg-spoiler>s</tg-spoiler> <tg-emoji emoji-id="5368324170671202286">👍</tg-emoji> <blockquote expandable>q</blockquote> <pre>p</pre> <code class="language-c++">c</code>';
  expect(formatTelegramHtml(raw)).toBe(raw);
});

test("F20: a later bold span survives its chunk after a comparison line", () => {
  const md = ["- if a<b and c>d we win", ...Array.from({ length: 12 }, (_, i) => `- line ${i} with **Later${i}** words in it`)].join("\n");
  const chunks = formatTelegramHtmlChunks(md, 120);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.at(-1)).toContain("<b>Later11</b>");
  expect(chunks.join("\n")).toContain("if a&lt;b and c&gt;d we win");
});

test("F20: stripHtml drops only real tags, so text after a stray < survives", () => {
  expect(stripHtml("a <y then <code>foo()</code> now")).toBe("a <y then foo() now");
});

test("F22: stripHtml decodes each entity once, so a literal &lt; stays &lt;", () => {
  expect(stripHtml("<code>&amp;lt; &amp;amp;</code>")).toBe("&lt; &amp;");
});

test("F22: an over-long code line keeps a literal &lt; as text", () => {
  const chunks = formatTelegramHtmlChunks("```\n" + "x".repeat(200) + " &lt; " + "y".repeat(200) + "\n```", 300);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.join("")).toContain("&amp;lt;");
});

// --- Fix round 2 of #949: raw tags balanced by construction ---

/** Telegram's parse: only allowed tags, every `<` opens one, closes match the open on top. */
function balancedTelegramHtml(html: string): boolean {
  const stack: string[] = [];
  for (let i = html.indexOf("<"); i >= 0; i = html.indexOf("<", i + 1)) {
    const m = /^<(\/?)(b|i|u|s|code|pre|a|tg-spoiler|tg-emoji|blockquote)(?:\s[^<>]*)?>/.exec(html.slice(i));
    if (!m) return false;
    if (!m[1]) stack.push(m[2]!);
    else if (stack.pop() !== m[2]) return false;
  }
  return stack.length === 0;
}
/** Every word appears in `plain`, in order. */
function keepsWords(plain: string, words: string[]): boolean {
  let at = 0;
  for (const w of words) {
    const k = plain.indexOf(w, at);
    if (k < 0) return false;
    at = k + w.length;
  }
  return true;
}

test("round 2: an escaped-open shape no longer leaves its close as an orphan; the link is kept", () => {
  const md = "**Morning briefing**\n\n- See <a href='https://x.test'>the doc</a> for **details** and `code`";
  const html = formatTelegramHtml(md);
  expect(html).toBe('<b>Morning briefing</b>\n\n- See <a href="https://x.test">the doc</a> for <b>details</b> and <code>code</code>');
  expect(balancedTelegramHtml(html)).toBe(true);
});

const RAW_TAG_TABLE: { md: string; words: string[] }[] = [
  { md: "<a href='https://x.test'>the doc</a>", words: ["the", "doc"] },
  { md: '<a href="x" >the doc</a>', words: ["the", "doc"] },
  { md: '<a  href="x">the doc</a>', words: ["the", "doc"] },
  { md: '<a href="x" target="_blank">the doc</a>', words: ["the", "doc"] },
  { md: "<b >bold</b> rest", words: ["bold", "rest"] },
  { md: "<tg-emoji emoji-id='5368'>👍</tg-emoji> ok", words: ["👍", "ok"] },
  { md: '<blockquote expandable="true">quoted</blockquote>', words: ["quoted"] },
  { md: "<b>unclosed text", words: ["unclosed", "text"] },
  { md: "<i>mis</b> nested", words: ["mis", "nested"] },
  { md: "<b><i>crossed</b></i> tags", words: ["crossed", "tags"] },
  { md: "**a <i>b** c</i> d", words: ["a", "b", "c", "d"] },
  { md: "<i>x **y</i> z** w", words: ["x", "y", "z", "w"] },
  { md: "[see <b>this](https://x.test) then</b> more", words: ["see", "this", "then", "more"] },
  { md: '<a href="x<y">t</a> after', words: ["t", "after"] },
  { md: "</b> stray close", words: ["stray", "close"] },
  { md: "<blockquote>\nline one\nline two\n</blockquote>", words: ["line", "one", "line", "two"] },
  { md: "<b>open on one line\nclosed on the next</b>", words: ["open", "next"] },
];

test("round 2: every raw-tag variant renders, and chunks, as balanced Telegram HTML whose plain fallback keeps every word", () => {
  for (const { md, words } of RAW_TAG_TABLE) {
    const html = formatTelegramHtml(md);
    expect({ md, html, balanced: balancedTelegramHtml(html) }).toEqual({ md, html, balanced: true });
    expect({ md, kept: keepsWords(stripHtml(html), words) }).toEqual({ md, kept: true });
    // Inside a long message cut into several chunks: each chunk balanced on its own.
    const long = [...Array.from({ length: 6 }, (_, i) => `filler line ${i} with enough words to fill`), md, "tail line with **bold** end"].join("\n");
    const chunks = formatTelegramHtmlChunks(long, 80);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect({ md, c, balanced: balancedTelegramHtml(c) }).toEqual({ md, c, balanced: true });
    expect({ md, kept: keepsWords(chunks.map(stripHtml).join("\n"), [...words, "tail", "bold", "end"]) }).toEqual({ md, kept: true });
  }
});

test("round 2: common attribute variants are kept in the canonical form", () => {
  expect(formatTelegramHtml("<a href='x\"y' >t</a>")).toBe('<a href="x&quot;y">t</a>');
  expect(formatTelegramHtml('<A HREF = "x">t</A>')).toBe('<a href="x">t</a>');
  expect(formatTelegramHtml("<b >x</b >")).toBe("<b>x</b>");
  expect(formatTelegramHtml("<tg-emoji emoji-id='5368'>👍</tg-emoji>")).toBe('<tg-emoji emoji-id="5368">👍</tg-emoji>');
  expect(formatTelegramHtml("<blockquote expandable='true'>q</blockquote>")).toBe("<blockquote expandable>q</blockquote>");
  expect(formatTelegramHtml("<blockquote expandable=true>q</blockquote>")).toBe("<blockquote expandable>q</blockquote>");
  expect(formatTelegramHtml("<code class='language-ts'>c</code>")).toBe('<code class="language-ts">c</code>');
  expect(formatTelegramHtml("<B>x</B>")).toBe("<b>x</b>");
});

test("round 2: unbalanced raw tags are escaped, well-nested multi-line ones are kept", () => {
  expect(formatTelegramHtml("<b>unclosed")).toBe("&lt;b&gt;unclosed");
  expect(formatTelegramHtml("<i>a</b>")).toBe("&lt;i&gt;a&lt;/b&gt;");
  // `</b>` does not close the `<i>` on top, so it goes; `</i>` closes; `<b>` is left open.
  expect(formatTelegramHtml("<b><i>x</b></i>")).toBe("&lt;b&gt;<i>x&lt;/b&gt;</i>");
  expect(formatTelegramHtml("<blockquote>\none\ntwo\n</blockquote>")).toBe("<blockquote>\none\ntwo\n</blockquote>");
});

test("round 2: a tag with another attribute or name is escaped whole, with its close", () => {
  expect(formatTelegramHtml('<a href="x" target="y">t</a>')).toBe('&lt;a href="x" target="y"&gt;t&lt;/a&gt;');
  expect(formatTelegramHtml("<foo b>x</b>")).toBe("&lt;foo b&gt;x&lt;/b&gt;");
  expect(formatTelegramHtml('<span a href="x">t</a>')).toBe('&lt;span a href="x"&gt;t&lt;/a&gt;');
});
