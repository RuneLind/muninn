import { describe, expect, test } from "bun:test";
import { buildSummaryFactcheckBlock, insertSummaryFactcheckBlock } from "../factcheck-block.ts";
import { MAX_LINE_CHARS, MAX_POINT_CHARS, MIN_POINT_CHARS, pointsOf } from "./points.ts";

const LONG = "The harbour pump needs a new seal before the winter comes";
const OTHER = "A second sentence about boats that is long enough to count";
const texts = (md: string) => pointsOf(md).map((p) => p.text);

describe("pointsOf", () => {
  test("bullets, numbered lines and paragraphs are points, numbered from 0, under the heading above them", () => {
    const md = `${LONG} first\n\n## **Pumps** and \`seals\`\n\n- ${LONG}\n2. ${OTHER}\n   * ${LONG} nested\n\n### Boats\n${OTHER}`;
    expect(pointsOf(md)).toEqual([
      { n: 0, heading: "", text: `${LONG} first` },
      { n: 1, heading: "Pumps and seals", text: LONG },
      { n: 2, heading: "Pumps and seals", text: OTHER },
      { n: 3, heading: "Pumps and seals", text: `${LONG} nested` },
      { n: 4, heading: "Boats", text: OTHER },
    ]);
  });

  test("markers, links, pictures and emoji are cleaned away, and the words kept", () => {
    expect(texts(`- 🚤 **The harbour pump** needs [a new seal](https://example.com/seal) before \`winter\` comes`)).toEqual([
      "The harbour pump needs a new seal before winter comes",
    ]);
  });

  test("the length that counts is the cleaned one, in characters", () => {
    const short = "x".repeat(MIN_POINT_CHARS - 1);
    expect(texts(`- **${short}**\n- ${short}y`)).toEqual([`${short}y`]);
    expect(texts(`- 𝒳${"x".repeat(MIN_POINT_CHARS - 2)}`)).toEqual([]);
  });

  test("a long text is cut at the limit, never inside a character", () => {
    const [text] = texts("𝒳".repeat(MAX_POINT_CHARS + 5));
    expect(text).toBe("𝒳".repeat(MAX_POINT_CHARS));
  });

  for (const unit of ["-", "[", "![", "[a]("]) {
    test(`200,000 characters of ${unit} in one line hold nothing up`, () => {
      const start = performance.now();
      expect(texts(`${LONG} ${unit.repeat(200_000 / unit.length)} x\n${OTHER}`).at(-1)).toBe(OTHER);
      expect(performance.now() - start).toBeLessThan(1000);
    });
  }

  test("a line is cut before it is cleaned, and never inside a character", () => {
    expect(texts(`- ${LONG}${"*".repeat(MAX_LINE_CHARS)} and more`)).toEqual([LONG]);
    const upTo = (n: number) => `${LONG}${"*".repeat(n - LONG.length)}`;
    expect(texts(`${upTo(MAX_LINE_CHARS - 1)}𝒳y`)).toEqual([`${LONG}𝒳`]);
    expect(texts(`${upTo(MAX_LINE_CHARS - 1)}y`)).toEqual([`${LONG}y`]);
  });

  const ADDRESS = "https://example.com/a-long-way-to-the-page-about-the-pump";
  /** `before`, and `construct` with the line's cut after its first `inside` characters, and a tail. */
  const across = (before: string, construct: string, inside: number) =>
    `${before}${"*".repeat(MAX_LINE_CHARS - before.length - inside)}${construct} and the rest${"*".repeat(20)}`;

  for (const [name, construct, kept] of [
    ["a link", `[a seal](${ADDRESS})`, "a seal"],
    ["a picture", `![a seal](${ADDRESS})`, ""],
    ["a linked picture", `[![a seal](${ADDRESS})](${ADDRESS})`, ""],
  ] as const) {
    test(`${name} that the cut goes through, at any place, leaves no markup and no address in a point or a heading`, () => {
      for (let inside = 0; inside < construct.length; inside++) {
        const [first, second] = pointsOf(`## ${across("Pumps ", construct, inside)}\n- ${across(`${LONG} `, construct, inside)}\n\n${OTHER}`);
        expect(`${LONG} ${kept}`).toStartWith(first!.text);
        expect(`Pumps ${kept}`).toStartWith(first!.heading);
        expect(second!.text).toBe(OTHER);
      }
    });

    test(`${name} that the cut goes through makes no point of a bullet that is too short`, () => {
      for (let inside = 0; inside < construct.length; inside++) expect(texts(`- ${across("Too short ", construct, inside)}`)).toEqual([]);
    });
  }

  test("a cut line keeps the words of a link it only reaches into, and brackets before it", () => {
    expect(texts(across(`${LONG} [1] `, "[a new seal before winter](/seal)", 11))).toEqual([`${LONG} [1] a new seal`]);
    expect(texts(across(`${LONG} `, `[a paper [PDF]](${ADDRESS})`, 25))).toEqual([`${LONG} a paper [PDF`]);
    expect(texts(`- ${LONG} [and no end`)).toEqual([`${LONG} [and no end`]);
  });

  test("a NUL is taken out, also before a heading and inside a fence", () => {
    expect(pointsOf(`\0## Pu\0mps\n\n- ${LONG}\0\n\`\`\`\n\0${OTHER}\n\`\`\``)).toEqual([{ n: 0, heading: "Pumps", text: LONG }]);
  });

  for (const line of [`| ${LONG} | ${OTHER} |`, `> ${LONG}`, `![${LONG}](/a.jpg) ${OTHER}`, `<div>${LONG}</div>`, `[00:12:10] ${LONG}`]) {
    test(`no point: a line that starts with ${line[0]}`, () => expect(texts(`${line}\n${OTHER}`)).toEqual([OTHER]));
  }

  for (const fence of ["```", "~~~"]) {
    test(`lines inside a ${fence} fence are no points, and a # in it is no heading`, () => {
      expect(pointsOf(`## Real\n${fence}sh\n# ${LONG}\n${LONG}\n${fence}\n${OTHER}`)).toEqual([{ n: 0, heading: "Real", text: OTHER }]);
    });
  }

  test("the summary ends at its Links section and at its transcript", () => {
    expect(texts(`${LONG}\n\n## Links\n\n- 📄 Plain words about a page that is linked from here\n\n## Transcript\n\n${OTHER}`)).toEqual([LONG]);
    expect(texts(`${LONG}\n\n## Transcript\n\n${OTHER}`)).toEqual([LONG]);
    expect(texts(`${LONG}\n\n## Transcripts compared\n\n${OTHER}`)).toEqual([LONG, OTHER]);
    expect(texts(`${LONG}\n\n\`\`\`\n## Transcript\n\`\`\`\n${OTHER}`)).toEqual([LONG, OTHER]);
  });

  test("muninn's own fact-check block changes no point and no heading", () => {
    const body = `## Pumps\n\n${LONG}\n\n${OTHER}`;
    const block = buildSummaryFactcheckBlock(`### 1. ${LONG}\n${OTHER}`, "2026-10-02");
    expect(pointsOf(insertSummaryFactcheckBlock(body, block))).toEqual(pointsOf(body));
    // A line of text between the sentinels goes with the block.
    expect(texts(`${LONG}\n\n${block.replace("\n\n", `\n\n${OTHER}\n\n`)}`)).toEqual([LONG]);
  });

  test("an empty summary has no points", () => expect(pointsOf("")).toEqual([]));
});
