import { describe, expect, test } from "bun:test";
import { buildSummaryFactcheckBlock, insertSummaryFactcheckBlock } from "../factcheck-block.ts";
import { MAX_POINT_CHARS, MIN_POINT_CHARS, pointsOf } from "./points.ts";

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
