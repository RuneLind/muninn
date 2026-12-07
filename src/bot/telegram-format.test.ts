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
  // Both pairs close, crossed: repaired, the empty reopened `<i>` dropped (class check).
  expect(formatTelegramHtml("<b><i>x</b></i>")).toBe("<b><i>x</i></b>");
  expect(formatTelegramHtml("<blockquote>\none\ntwo\n</blockquote>")).toBe("<blockquote>\none\ntwo\n</blockquote>");
});

test("round 2: a tag with another attribute or name is escaped whole, with its close", () => {
  expect(formatTelegramHtml('<a href="x" target="y">t</a>')).toBe('&lt;a href="x" target="y"&gt;t&lt;/a&gt;');
  expect(formatTelegramHtml("<foo b>x</b>")).toBe("&lt;foo b&gt;x&lt;/b&gt;");
  expect(formatTelegramHtml('<span a href="x">t</a>')).toBe('&lt;span a href="x"&gt;t&lt;/a&gt;');
});

// --- Class check of #949: the whole state space of tag balance ---
//
// Every ordered combination of the renderer's inline constructs and a raw-tag
// alphabet up to depth 3, each stray raw tag or comparison prose at every position
// of the depth ≤ 2 ones, alone and as bullets of 50-bullet briefings cut into chunks.
// Each output holds P1 (valid Telegram HTML), P2 (no tag the renderer emitted is
// escaped) and P3 (every word shown, no tag text the source did not write).
// The renderer has no `||spoiler||` construct, so the alphabet has none.

/** A paired construct: markdown the renderer turns into tags, or a raw tag pair. */
const PAIRED: [open: string, close: string][] = [
  ["**", "**"],
  ["*", "*"],
  ["_", "_"],
  ["~~", "~~"],
  ["`", "`"],
  ["[", "](u)"],
  ["***", "***"],
  ["<b>", "</b>"],
  ["<i>", "</i>"],
  ["<a href='u'>", "</a>"],
  ["<code>", "</code>"],
];

/** Unpaired raw tags and comparison prose, inserted at every position. */
const SINGLES = ["<b>", "</b>", "<i>", "</i>", "<a href='u'>", "</a>", "<code>", "</code>", "a<b and c>d", "1 < 2 > 0"];

type Event = { item: number; open: boolean } | { single: string };

/** Every order of k items' open and close events with each open before its close. */
function interleavings(k: number): number[][] {
  const out: number[][] = [];
  const walk = (seq: number[], opened: number, closed: Set<number>) => {
    if (seq.length === 2 * k) return void out.push([...seq]);
    if (opened < k) walk([...seq, opened], opened + 1, closed);
    for (let i = 0; i < opened; i++) {
      if (closed.has(i)) continue;
      closed.add(i);
      walk([...seq, ~i], opened, closed);
      closed.delete(i);
    }
  };
  walk([], 0, new Set());
  return out;
}

function render(events: Event[], types: number[]): string {
  let s = "w0";
  let n = 0;
  for (const e of events) {
    if ("single" in e) s += ` ${e.single} w${++n}`;
    else if (e.open) s += ` ${PAIRED[types[e.item]!]![0]}w${++n}`;
    else s += `${PAIRED[types[e.item]!]![1]} w${++n}`;
  }
  return s;
}

/** Every k-tuple of PAIRED indexes. */
function typeTuples(k: number): number[][] {
  let tuples: number[][] = [[]];
  for (let d = 0; d < k; d++) tuples = tuples.flatMap((t) => PAIRED.map((_, i) => [...t, i]));
  return tuples;
}

/** Every generated markdown input. */
function generatedCases(): string[] {
  const cases: string[] = [];
  for (const k of [1, 2, 3]) {
    const orders = interleavings(k);
    for (const types of typeTuples(k)) {
      for (const order of orders) {
        const events: Event[] = order.map((x) => (x >= 0 ? { item: x, open: true } : { item: ~x, open: false }));
        cases.push(render(events, types));
        if (k === 3) continue;
        for (let at = 0; at <= events.length; at++)
          for (const single of SINGLES) cases.push(render([...events.slice(0, at), { single }, ...events.slice(at)], types));
      }
    }
  }
  for (const single of SINGLES) cases.push(render([{ single }], []));
  return cases;
}

const TG_NAMES = "b|i|u|s|a|code|pre|tg-spoiler|tg-emoji|blockquote";
const TG_OPEN = new RegExp(
  `^<(?:(b|i|u|s|code|pre|tg-spoiler|blockquote)|(a) href="[^"<>]*"|(code) class="language-[^"<>\\s]+"|(tg-emoji) emoji-id="\\d+"|(blockquote) expandable)>`,
);
const TG_CLOSE = new RegExp(`^</(${TG_NAMES})>`);

/** P1: null when `html` is valid Telegram HTML — only allowed tags in their allowed
 *  forms, properly nested and balanced, every `&` an entity — else the first error. */
function telegramHtmlError(html: string): string | null {
  const stack: string[] = [];
  for (let i = 0; i < html.length; i++) {
    const c = html[i];
    if (c === "&") {
      if (!/^&(?:amp|lt|gt|quot|#\d+|#x[\da-f]+);/i.test(html.slice(i, i + 12))) return `raw & at ${i}`;
    } else if (c === "<") {
      // A bare `>` is text Telegram accepts: the renderer's own blockquote prefix is one.
      const rest = html.slice(i, i + 4000);
      const close = TG_CLOSE.exec(rest);
      if (close) {
        if (stack.pop() !== close[1]) return `misnested ${close[0]} at ${i}`;
        i += close[0].length - 1;
        continue;
      }
      const open = TG_OPEN.exec(rest);
      if (!open) return `not a Telegram tag at ${i}: ${rest.slice(0, 20)}`;
      stack.push(open.slice(1).find(Boolean)!);
      i += open[0].length - 1;
    }
  }
  return stack.length ? `unclosed ${stack.join(",")}` : null;
}

/** What Telegram shows for valid HTML: tags dropped, entities decoded once. */
function visibleText(html: string): string {
  const ent: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
  return html.replace(/<[^<>]*>/g, "").replace(/&(amp|lt|gt|quot);/g, (_m, e: string) => ent[e]!);
}

function countAll(text: string, re: RegExp): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(re)) {
    const key = `${m[1]}${m[2]!.toLowerCase()}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** A generated content word, wherever the markdown around it sits (`_w1_`). */
const WORD = /w\d+/g;

/** Tag text per `/name` key: in the source, in the visible text, and escaped in the html. */
const SOURCE_TAG_TEXT = new RegExp(`<(/?)(${TG_NAMES})(?![\\w-])`, "gi");
const ESCAPED_TAG = new RegExp(`&lt;(/?)(${TG_NAMES})(?![\\w-])`, "gi");

/**
 * P1–P3 for one source and its outputs (one html, or the chunks of one message):
 * P1 each part valid; P2 no allowed tag escaped more often than the source wrote
 * its text; P3 the visible text shows every `w<n>` word of the source once, in order,
 * and no tag text the source did not contain. Null when all hold, else the first error.
 */
function propertyError(source: string, parts: string[]): string | null {
  for (const p of parts) {
    const err = telegramHtmlError(p);
    if (err) return `P1 ${err}`;
  }
  const html = parts.join("\n");
  const inSource = countAll(source, SOURCE_TAG_TEXT);
  for (const [key, n] of countAll(html, ESCAPED_TAG)) if (n > (inSource.get(key) ?? 0)) return `P2 escaped <${key}> ×${n}`;
  const shown = parts.map(visibleText).join("\n");
  for (const [key, n] of countAll(shown, SOURCE_TAG_TEXT)) if (n > (inSource.get(key) ?? 0)) return `P3 shows <${key}> ×${n}`;
  const want = source.match(WORD) ?? [];
  const got = shown.match(WORD) ?? [];
  if (want.join(" ") !== got.join(" ")) return `P3 words ${got.join(" ")}`;
  // Where it shows tag text, it shows it where the source wrote it: an escaped renderer
  // `<b>` in front of `w1` in `**w1 <b> w2**` passes the counts above but fails here.
  const sourceTokens = (source.match(ORDERED) ?? []).map((t) => t.toLowerCase());
  let at = 0;
  for (const t of (shown.match(ORDERED) ?? []).map((x) => x.toLowerCase())) {
    while (at < sourceTokens.length && sourceTokens[at] !== t) at++;
    if (at++ >= sourceTokens.length) return `P3 shows ${t} out of place`;
  }
  return null;
}

const ORDERED = new RegExp(`w\\d+|</?(?:${TG_NAMES})(?![\\w-])`, "gi");

test("class check: every generated case, alone and chunked inside a 50-bullet briefing, holds P1–P3", () => {
  const cases = generatedCases();
  expect(cases.length).toBe(38_829);
  const failures: string[] = [];
  for (const md of cases) {
    const err = propertyError(md, [formatTelegramHtml(md)]);
    if (err) failures.push(`${md} → ${err}`);
  }
  for (let i = 0; i < cases.length; i += 50) {
    const md = cases.slice(i, i + 50).map((c) => `- ${c}`).join("\n");
    const chunks = formatTelegramHtmlChunks(md, 300);
    const err = propertyError(md, chunks);
    if (err) failures.push(`briefing ${i / 50} → ${err}`);
  }
  expect({ failing: failures.length, first: failures.slice(0, 5) }).toEqual({ failing: 0, first: [] });
});

test("class check: the renderer's crossed emphasis is repaired, never escaped", () => {
  expect(formatTelegramHtml("This is ***important***")).toBe("This is <b><i>important</i></b>");
  expect(formatTelegramHtml("**A *b** c*")).toBe("<b>A <i>b</i></b><i> c</i>");
  expect(formatTelegramHtml("*a **b* c**")).toBe("<i>a <b>b</b></i><b> c</b>");
  expect(formatTelegramHtml("**a _b** c_")).toBe("<b>a <i>b</i></b><i> c</i>");
  expect(formatTelegramHtml("**a <i>b** c</i> d")).toBe("<b>a <i>b</i></b><i> c</i> d");
  expect(formatTelegramHtml("[see <b>this](https://x.test) then</b>")).toBe('<a href="https://x.test">see <b>this</b></a><b> then</b>');
  // A raw open inside markdown with no close is text; the markdown bold stays.
  expect(formatTelegramHtml("**Note <i> something**")).toBe("<b>Note &lt;i&gt; something</b>");
  // Also with the bold's own name: the markdown `**` pair, not the raw `<b>`, owns the close.
  expect(formatTelegramHtml("**Note <b> something**")).toBe("<b>Note &lt;b&gt; something</b>");
});

test("class check: output main already sent as valid nesting stays byte-identical", () => {
  for (const [md, html] of [
    ["**a <b>b** c</b>", "<b>a <b>b</b> c</b>"],
    ["*see **this** now* and ~~gone~~", "<i>see <b>this</b> now</i> and <s>gone</s>"],
    ["<b>one\ntwo</b> `<i>` **x**", "<b>one\ntwo</b> <code>&lt;i&gt;</code> <b>x</b>"],
  ]) expect(formatTelegramHtml(md!)).toBe(html!);
});

test("class check: each leftover raw open is escaped, not only the first", () => {
  expect(formatTelegramHtml("<b><i>x")).toBe("&lt;b&gt;&lt;i&gt;x");
});

test("class check: raw tags outside Telegram's forms are escaped with their close", () => {
  expect(formatTelegramHtml('<tg-emoji emoji-id="abc">x</tg-emoji>')).toBe('&lt;tg-emoji emoji-id="abc"&gt;x&lt;/tg-emoji&gt;');
  expect(formatTelegramHtml('<code class="language-c#">x</code>')).toBe('&lt;code class="language-c#"&gt;x&lt;/code&gt;');
  expect(formatTelegramHtml('<ahref="x">t</a>')).toBe('&lt;ahref="x"&gt;t&lt;/a&gt;');
  expect(formatTelegramHtml("<a>t</a>")).toBe("&lt;a&gt;t&lt;/a&gt;");
});

test("class check: a raw tag is named in full, so <blockquote> is never a <b>", () => {
  expect(formatTelegramHtml("<b><blockquote>x</b></blockquote>")).toBe("<b><blockquote>x</blockquote></b>");
});

test("class check: a repair that would cost N² escapes the raw tags instead, in linear output", () => {
  const n = 2000;
  const md = "<b>".repeat(n) + "<i>".repeat(n) + "x" + "</b>".repeat(n) + "</i>".repeat(n);
  const html = formatTelegramHtml(md);
  expect(telegramHtmlError(html)).toBeNull();
  expect(html.length).toBeLessThan(3 * md.length);
  expect(html.startsWith("&lt;b&gt;&lt;b&gt;")).toBe(true);
});

test("class check: the raw-tag marks in the source are text, never a tag", () => {
  expect(formatTelegramHtml("\uE000b\uE001x\uE000/b\uE001")).toBe("\uFFFDb\uFFFDx\uFFFD/b\uFFFD");
});

test("class check: a tag shape holding a parked code span or emphasis is text", () => {
  for (const md of ['<a href="`x`">t</a> after', '<a href="*y*">t</a> after']) {
    const html = formatTelegramHtml(md);
    expect({ md, err: telegramHtmlError(html) }).toEqual({ md, err: null });
    expect(stripHtml(html)).toContain("after");
  }
});
