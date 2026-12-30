import { beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { slidePictures } from "./slide-picture-html.ts";

const YT = "aaaaaaaaaaa";
let root: string;
beforeAll(async () => {
  root = await testTempDir(join(tmpdir(), "muninn-slide-pictures-"));
  for (const [dir, file] of [[`youtube/${YT}`, "130.jpg"], ["vimeo/77", "5.jpg"]] as const) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, file), "x");
  }
});

const at = (tail: string) => `/api/frames/${tail}`;
const img = (src: string, alt: string) => `<div class="page-slide"><img src="${src}" alt="${alt}" loading="lazy" decoding="async"><div class="page-slide-words" aria-hidden="true">!${alt}</div></div>`;
const named = (name: string) => `<span class="page-slide-words" aria-hidden="true">!</span>${name}`;
/** The page's render, as the reader's route asks for it. */
async function page(markdown: string, from: string | null = root): Promise<string> {
  return renderWikiHtml(markdown, () => undefined, { slidePicture: await slidePictures(markdown, from) }).trim();
}

test("a kept slide is drawn, whatever its name", async () => {
  expect(await page(`![Slide at 00:02:10](${at(`youtube/${YT}/130.jpg`)})`)).toBe(img(at(`youtube/${YT}/130.jpg`), "Slide at 00:02:10"));
  expect(await page(`![Gall's "law" & <b>](${at("vimeo/77/5.jpg")})`)).toContain(`alt="Gall's &quot;law&quot; &amp; &lt;b&gt;"`);
  // Vimeo's address from before the shared route is the same picture.
  expect(await page("![Old](/api/vimeo/frames/77/5.jpg)")).toBe(img(at("vimeo/77/5.jpg"), "Old"));
  expect(await page(`![](${at("vimeo/77/5.jpg")})`)).toBe(img(at("vimeo/77/5.jpg"), "Slide").replace("!Slide", `![](${at("vimeo/77/5.jpg")})`));
});

test("a slide that is not kept here, or that this reader may not fetch, is its name", async () => {
  expect(await page(`A ![Slide at 00:09:00](${at(`youtube/${YT}/540.jpg`)}) b`)).toBe(`A ${named("Slide at 00:09:00")} b`);
  expect(await page(`![Slide at 00:02:10](${at(`youtube/${YT}/130.jpg`)})`, null)).toBe(named("Slide at 00:02:10"));
  expect(await page(`![](${at("vimeo/77/6.jpg")})`)).toBe(`<span class="page-slide-words" aria-hidden="true">![](${at("vimeo/77/6.jpg")})</span><span data-reader-only>Slide</span>`);
});

test("a title after the address is left out", async () => {
  expect(await page(`![Crane](${at("vimeo/77/5.jpg")} "At <dusk> & dawn")`)).toBe(img(at("vimeo/77/5.jpg"), "Crane"));
  expect(await page(`![Crane](${at("vimeo/77/6.jpg")} \t"")`)).toBe(named("Crane"));
});

test("no other address is fetched, and none changes", async () => {
  for (const url of [
    "https://example.com/a.jpg",
    `https://example.com/api/frames/youtube/${YT}/130.jpg`,
    `//example.com/api/frames/youtube/${YT}/130.jpg`,
    at(`youtube/${YT}/0130.jpg`),
    at(`youtube/${YT}/130.png`),
    at("youtube/short/130.jpg"),
    at("tiktok/77/5.jpg"),
    at(`youtube/${YT}/130.jpg?x=1`),
    at(`youtube/${YT}/../../vimeo/77/5.jpg`),
    at("youtube/__proto__/130.jpg"),
    "slide.jpg",
    `slide.jpg "${at("vimeo/77/5.jpg")}"`,
    `${at("vimeo/77/5.jpg")} "`,
    `${at("vimeo/77/5.jpg")} "a" "b"`,
    `${at("vimeo/77/5.jpg")}"a"`,
  ]) {
    const markdown = `![Name](${url})`;
    const html = await page(markdown);
    expect(html).not.toContain("<img");
    expect(html).toBe(renderWikiHtml(markdown, () => undefined).trim());
  }
});

test("a picture in a list, a table, a fold and a link; as text in code", async () => {
  const slide = `![S](${at("vimeo/77/5.jpg")})`;
  const drawn = img(at("vimeo/77/5.jpg"), "S");
  expect(await page(`- one ${slide}`)).toContain(`one ${drawn}`);
  expect(await page(`| a |\n|---|\n| ${slide} |`)).toContain(drawn);
  expect(await page(`<Fold title="T">\n\n${slide}\n\n</Fold>`)).toContain(drawn);
  expect(await page(`[${slide}](https://example.com/v)`)).toBe(`<a href="https://example.com/v" target="_blank" rel="noopener">${drawn}</a>`);
  for (const code of [`\`${slide}\``, `\`\`\`\n${slide}\n\`\`\``]) expect(await page(code)).not.toContain("<img");
});

test("markup in a name stays out of the attribute", async () => {
  const html = await page(`![a \`code\` **b** _c_ <Pill tone="ok">d</Pill>](${at("vimeo/77/5.jpg")})`);
  expect(html).toBe(img(at("vimeo/77/5.jpg"), "a code b c d"));
});

test("the name of a slide that is not drawn is text like any other", async () => {
  const html = await page(`![**B** *i* \`c\` ~~s~~](${at("vimeo/77/6.jpg")})`);
  expect(html).toBe(named("<strong>B</strong> <em>i</em> <code>c</code> <s>s</s>"));
});

test("a wikilink or a fact mark in a name is the words the reader shows", async () => {
  const markdown = `![see [[page|the "crane"]] <Fact status="confirmed" quote="q">twelve</Fact> tons](${at("vimeo/77/5.jpg")})`;
  const html = renderWikiHtml(markdown, () => ({ name: "page", relPath: "page.md", title: "Page" }) as never, { slidePicture: await slidePictures(markdown, root) }).trim();
  expect(html).toBe(img(at("vimeo/77/5.jpg"), "see the &quot;crane&quot; twelve tons"));
});

test("a glossary term in a slide's unseen words takes no mark from the text", async () => {
  for (const slide of [`![The winch at dusk](${at("vimeo/77/5.jpg")})`, `![](${at("vimeo/77/5.jpg")})`, `![](${at("vimeo/77/6.jpg")})`]) {
    const markdown = `<Glossary>\n\n- **winch:** pulls the ropes.\n- **vimeo:** a place for videos.\n\n</Glossary>\n\n## A\n\n${slide}\n\nThe winch from vimeo turns.\n`;
    const html = renderWikiHtml(markdown, () => undefined, { views: true, readerShapes: true, slidePicture: await slidePictures(markdown, root) });
    expect(html.match(/class="gl-term"/g)).toHaveLength(2);
    expect(html.slice(html.lastIndexOf("The ")).match(/class="gl-term"/g)).toHaveLength(2);
  }
});

test("without the option nothing changes, so web chat is as before", () => {
  const markdown = `![Slide at 00:02:10](${at(`youtube/${YT}/130.jpg`)})`;
  expect(renderWikiHtml(markdown, () => undefined).trim()).toBe("!Slide at 00:02:10");
});
