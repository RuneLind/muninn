import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { ANSWERS } from "../test/bot-answers.ts";
import { answerClaims, formatAnswerHtml, SOURCE_SLOT_HTML } from "./answer-html.ts";
import { formatWebHtml } from "./web-format.ts";
import { plainSums } from "./plain-sums.ts";

const withSlots = (md: string) => formatAnswerHtml(md, { sourceSlots: true });

test("without the option the twenty answers are what they were, byte for byte", () => {
  for (const md of ANSWERS) {
    const before = formatWebHtml(plainSums(md), { tightHeadings: true });
    expect(formatAnswerHtml(md)).toBe(before);
    expect(formatAnswerHtml(md, {})).toBe(before);
    expect(formatAnswerHtml(md, { sourceSlots: false })).toBe(before);
  }
});

const SAID = "You may keep a book for three weeks";
const BLOCKS: [string, string][] = [
  ["a paragraph", `${SAID}.\nAnd a film for one.\n\nA late book costs 5 kr a day.`],
  ["a paragraph before a heading", `${SAID}.\n### Late\nA late book costs 5 kr a day.`],
  ["a list", `- ${SAID}\n- A film: one\n`],
  ["a numbered list", `1. ${SAID}\n2. Bring it back`],
  ["a list in a list", `- Books\n  - ${SAID}\n  - Late: 5 kr\n- Films`],
  ["a task list", `- [ ] ${SAID}\n- [x] Bring it back`],
  ["a list item over two lines", `- ${SAID}\n  and no longer\n- A film: one`],
  ["a quote", `> ${SAID}.\n> And a film for one.\n\nAfter it comes this line here.`],
  ["a quote in a list", `- The rule:\n  > ${SAID}.\n- A film: one`],
  ["a sum", String.raw`$$3 \times 4 = 12$$`],
  ["a table", `| Thing | Weeks |\n|---|---|\n| Book | 3 |\n\n${SAID}.`],
  ["a code block", `\`\`\`sql\nSELECT 'You may keep a book for three weeks';\n\`\`\`\n${SAID}.`],
  ["a line and one more of the same", `---\n\n${SAID}.\n\n${SAID}.`],
  ["bold, code and a link at the end", `${SAID} **for sure**\n\nThe command to lend is \`lend 3\`\n\nAll of it stands in [the rules](https://example.com/a_b)`],
  ["a component", `<Callout tone="warn" title="Fragile">\nGlass inside, so take care of it.\n</Callout>\n\n${SAID}.`],
  ["a list of sources", `${SAID}.\n\nSources:\n- [Loans](https://example.com/loans)`],
  ["the marker's own text", `${SAID} SRCSLOT0 \x00SRCSLOT0\x00.\n\n${SAID} again.`],
];

describe("with the option an answer has the same HTML, plus one empty span at the end of each claim", () => {
  test.each([...BLOCKS, ...ANSWERS.map((md, i): [string, string] => [`answer ${i + 1}`, md])])("%s", (_what, md) => {
    const html = withSlots(md);
    // A NUL in an answer is dropped with the option on: it could forge a marker.
    expect(html.replaceAll(SOURCE_SLOT_HTML, "")).toBe(formatAnswerHtml(md.replaceAll("\0", "")));

    const claims = answerClaims(md);
    const { document } = new Window();
    document.body.innerHTML = html;
    const slots = [...document.querySelectorAll(".src-slot")];
    expect(slots).toHaveLength(claims.length);
    // The text in front of slot n ends with claim n's last word.
    slots.forEach((slot, i) => {
      const range = document.createRange();
      range.setStart(document.body, 0);
      range.setEndBefore(slot);
      const lastWord = claims[i]!.text.match(/[\p{L}\p{N}]+[^\p{L}\p{N}]*$/u)![0].replace(/\s+/g, "");
      expect(range.toString().replace(/\s+/g, "")).toEndWith(lastWord);
    });
  });

  test("a slot stands inside the block of its claim", () => {
    expect(withSlots(`- ${SAID}\n- Late: 5 kr`)).toBe(`<ul><li>${SAID}${SOURCE_SLOT_HTML}</li><li>Late: 5 kr${SOURCE_SLOT_HTML}</li></ul>`);
    expect(withSlots(`> ${SAID}.`)).toBe(`<blockquote>${SAID}.${SOURCE_SLOT_HTML}</blockquote>`);
    expect(withSlots(`${SAID}.\n\n${SAID}.`)).toBe(`${SAID}.${SOURCE_SLOT_HTML}\n\n${SAID}.${SOURCE_SLOT_HTML}`);
  });
});
