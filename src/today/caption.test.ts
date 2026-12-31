import { describe, expect, test } from "bun:test";
import { formatTelegramHtml, stripHtml, visibleLength } from "../bot/telegram-format.ts";
import { captionVideoKey, firstSentences, saveCaption } from "./caption.ts";
import { savedVideo } from "./saves.ts";

const video = savedVideo("https://youtu.be/harbour_-01")!;
const caption = (body: string, title = "Cranes", second = 754) => saveCaption({ title, body, video }, second);
/** What the owner reads, without the last line. */
const read = (body: string, title?: string) => stripHtml(formatTelegramHtml(caption(body, title))).split("\n\n").slice(0, -1);

test("title, first sentences, link to the second", () => {
  const md = caption("# Cranes\n\nA crane lifts. It turns.\n\n## More\n\nLater.");
  expect(md).toBe("**Cranes**\n\nA crane lifts. It turns.\n\n[Watch from 12:34](https://www.youtube.com/watch?v=harbour_-01&t=754s)");
  expect(formatTelegramHtml(md)).toBe('<b>Cranes</b>\n\nA crane lifts. It turns.\n\n<a href="https://www.youtube.com/watch?v=harbour_-01&amp;t=754s">Watch from 12:34</a>');
});

test.each([[5, "0:05"], [65, "1:05"], [600, "10:00"], [3723, "1:02:03"]])("second %d is %s", (second, shown) => {
  expect(caption("A.", "Cranes", second)).toContain(`[Watch from ${shown}]`);
});

test("Vimeo has its second after a #, and an unlisted video keeps its key", () => {
  const vimeo = savedVideo("https://vimeo.com/123/abcdef12")!;
  const md = saveCaption({ title: "Cranes", body: "", video: vimeo }, 754);
  expect(md).toBe("**Cranes**\n\n[Watch from 12:34](https://vimeo.com/123/abcdef12#t=754s)");
  expect(captionVideoKey(md)).toBe("vimeo/123");
});

test("the video is read back from the caption, also one with marks in its id", () => {
  expect(captionVideoKey(caption("A [link](https://vimeo.com/9)."))).toBe("youtube/harbour_-01");
  const marked = savedVideo("https://youtu.be/_ab_-__cd__")!;
  const md = saveCaption({ title: "Cranes", body: "A.", video: marked }, 5);
  expect(formatTelegramHtml(md)).toContain('href="https://www.youtube.com/watch?v=_ab_-__cd__&amp;t=5s"');
  expect(captionVideoKey(md)).toBe("youtube/_ab_-__cd__");
  expect(captionVideoKey("**Cranes**")).toBeNull();
});

describe("the opening", () => {
  const sentence = (n: number) => `${"ab ".repeat(n / 3 - 1)}ab.`; // n characters
  test("whole sentences, as many as fit in 300", () => {
    expect(sentence(150)).toHaveLength(150);
    expect(read(`${sentence(150)} ${sentence(147)} ${sentence(30)}`)[1]).toBe(`${sentence(150)} ${sentence(147)}`);
    expect(read(`${sentence(150)} ${sentence(153)}`)[1]).toBe(sentence(150));
    expect(read(`${sentence(150)} ${sentence(201)} ${sentence(30)}`)[1]).toBe(sentence(150));
  });
  test("a longer first sentence is cut at a word", () => {
    const text = read(`Harbour ${"crane, ".repeat(80)}end.`)[1]!;
    expect(text).toEndWith("crane…");
    expect(text.length).toBeLessThanOrEqual(300);
    expect(text.length).toBeGreaterThan(280);
  });
  test("one endless word is cut too", () => expect(read("a".repeat(900))[1]).toHaveLength(300));
  test.each<[string, string, string]>([
    ["an initial", "by Nora B.", "Harbour"],
    ["an initial that is not in A–Z", "by Nora Ø.", "Harbour"],
    ["an initial in quotes", "by «Nora B.»", "Harbour"],
    ["capitals with full stops", "in the U.S.", "Congress"],
    ["No. before a number", "with crane No.", "5"],
  ])("%s is no end", (_, name, next) => {
    const rest = `${next} ${"crane ".repeat(60)}end.`;
    expect(read(`The tide turns. A film ${name} ${rest}`)[1]).toBe("The tide turns.");
    const cut = read(`A film ${name} ${rest}`)[1]!;
    expect(cut).toStartWith(`A film ${name} ${next} crane`);
    expect(cut).toEndWith("crane…");
  });
  test("a text of 200 KB takes no longer than its length", () => {
    for (const text of ["The crane lifts it now. ".repeat(9_000), "The tide turns at A. ".repeat(9_000), "Up. ! ! ! ".repeat(20_000)]) {
      const began = performance.now();
      firstSentences(text);
      expect(performance.now() - began).toBeLessThan(1_000);
    }
  });
  test.each(["The crew says No.", "The crane is called NASA.", "It has 5 m.", "This is the model 5B."])("«%s» is an end", (first) => {
    expect(read(`${first} Then ${"crane ".repeat(60)}end.`)[1]).toBe(first);
  });
  test("links, bold and code become their words", () => {
    expect(read("The [[Big Crane|crane]] of [[Oslo]] is **very** `tall`, says [Kari](https://example.com/a).")[1]).toBe("The crane of Oslo is very tall, says Kari.");
  });
  test("what comes before the first words is passed over; a component's own words are not", () => {
    expect(read("# Cranes\n\n```\ncode here\n```\n\n---\n\n<Tldr>\nA crane lifts.\n</Tldr>\n\nNo.")[1]).toBe("A crane lifts.");
  });
  test("a page with no words has none", () => expect(read("# Cranes\n\n## More\n")).toEqual(["Cranes"]));
});

test.each(["Cranes <b> & 5 < 6", "A * B * C", "Cranes*", "_Tide_ & snake_case", "2 ** 3 ** 4", "<script>alert</script>", "~~old~~ `new`"])("the title %p breaks nothing", (title) => {
  const html = formatTelegramHtml(caption("Lifts * more & < 9.", title));
  expect(html.replace(/<\/?b>|<a href="[^"<>]*">|<\/a>/g, "")).not.toMatch(/[<>]/);
  expect(html).toStartWith("<b>");
  expect(html.match(/<b>/g)).toHaveLength(1);
});
test("a mark that would end the title's bold early goes", () => {
  expect(formatTelegramHtml(caption("A.", "Crane**tide"))).toStartWith("<b>Crane tide</b>\n");
});
test("links and code in a title become their words", () => {
  expect(caption("A.", "The [[Big Crane|crane]] is `tall`")).toStartWith("**The crane is tall**\n");
});
test("a title is not cut inside an emoji", () => expect(read("A.", `${"a".repeat(198)}🚢${"b".repeat(9)}`)[0]).toBe(`${"a".repeat(198)}…`));
test("signs in a title are kept", () => expect(read("A.", "Cranes & 5 < 6 * 7")[0]).toBe("Cranes & 5 < 6 * 7"));

test("never more than Telegram's 1,024 characters", () => {
  const html = formatTelegramHtml(caption(`${"& < ".repeat(400)}`, "Crane ".repeat(300)));
  expect(visibleLength(html)).toBeLessThan(560);
});
