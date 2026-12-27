/**
 * The run over the rest without the run (`earlier-rest.ts`): which pages it
 * asks about, what the model is shown of each, and each rule the answer is
 * held to. Pages and efforts are invented.
 */
import { describe, expect, test } from "bun:test";
import { DAY, effort, indexOf, MAP, mapOf, NOW, page, PAGES, previewOf, RUN, type Page } from "../../test/rest-garden.ts";
import { EFFORT_RULE, WORK_MAP_SYSTEM_PROMPT } from "./digest.ts";
import { emptyEarlierList, type EarlierList } from "./earlier.ts";
import { previewAdditions } from "./earlier-preview.ts";
import { additionsLine, additionTables, buildRestPrompt, excerptOf, HOLDS_NUMBER, leftoverTables, nothingToAdd, parseRestAnswer, previewFromAnswer, REST_SYSTEM_PROMPT, restPromptChars, selectRest, type ShownIds, withheldLine } from "./earlier-rest.ts";
import type { WorkMap } from "./schema.ts";

// Every identity number in this file is synthetic: right check digits, and six
// first digits that are no date.
const NUMBER = "00000000191";
const rels = (pages: readonly { relPath: string }[]) => pages.map((p) => p.relPath);

describe("selectRest", () => {
  test("work pages nothing holds, by path; a newer and a declaring one are left out with the reason", () => {
    const pages = [
      page("plans/z.md"), page("Archive/b.md"), page("blogs/held.md"), page("projects/guide.md"), page("plans/index.md"), page("plans/gone.md", { culled: true }),
      page("plans/z-figure.html", { parent: "plans/z.md" }), page("plans/today.md", { gitTouchedMs: RUN + 1 }), page("plans/edited.md", { gitDirty: true }),
      page("plans/says.md", { effort: "nobody-knows" }), page("plans/says-today.md", { effort: "nobody-knows", gitDirty: true }), page("plans/bad-key.md", { effort: "Not An Id" }),
    ];
    const { ask, leftOut } = selectRest(pages, new Map([["blogs/held.md", { id: "shed" }]]), RUN, NOW);
    expect(rels(ask)).toEqual(["Archive/b.md", "plans/bad-key.md", "plans/z.md"]);
    expect(leftOut.map((l) => [l.page, l.reason.split(":")[0]])).toEqual([
      ["plans/edited.md", "newer than the map"], ["plans/says-today.md", "newer than the map"], ["plans/says.md", "declares the effort nobody-knows"], ["plans/today.md", "newer than the map"],
    ]);
  });
});

describe("what a page without a description says", () => {
  const md = (raw: string, over: Partial<Page> = {}) => excerptOf(page("plans/x.md", over), raw);
  const LONG = "The pond was dug by hand, and the water came a week later.";

  test("its H1 when the title does not say it, then the index's desc", () => {
    expect(md(`---\ntitle: x\n---\n# Digging **the** pond\n\n${LONG}\n`, { title: "x", desc: LONG }).text).toBe(`Digging the pond · ${LONG}`);
    expect(md(`# Digging the pond\n\n${LONG}\n`, { title: "2026: Digging the pond!", desc: LONG }).text).toBe(LONG);
  });

  test("a desc that is only a date, or none: the first headings and the first paragraph that says something", () => {
    const raw = `# X\n\n2026-10-01\n\n## Why\n\n- a bullet\n\n\`\`\`sh\n# no heading\n\`\`\`\n\nThe pond was dug by hand,\nand the [[water|clear water]] came a week later.\n\n## How\n### Then\n## Four\n## Five\n`;
    const said = "Why · How · Then · Four · The pond was dug by hand, and the clear water came a week later.";
    expect(md(raw, { title: "X", desc: "2026-10-01" }).text).toBe(said);
    expect(md(raw, { title: "X", desc: undefined }).text).toBe(said);
    expect(md("# X\n\n2026-10-01\n", { title: "X", desc: "2026-10-01" }).text).toBe("2026-10-01");
    expect(md("", { title: "X" })).toEqual({ text: "" });
  });

  test("at most 300 characters, on one line, with no control character", () => {
    expect(md(`# H\u0000one\n\n${"word ".repeat(200)}`).text).toHaveLength(300);
    expect(md(`# H\u0000one\r\n\r\nA\tb`).text).toBe("H one · A b");
  });

  test("an .html page: script, style, nav and header are dropped, then h1, h2 and the first p", () => {
    const html = `<html><head><title>t</title><style>p { color: red }</style></head><body><nav><h2>Menu</h2><p>Home</p></nav><HEADER><h1>Site</h1></HEADER>
      <script>document.write("<h1>Script</h1>")</script><!-- <h2>Old</h2> --><h1 class="a">The <em>pond</em></h1><h2>Why &amp; how</h2><pre>x</pre><path d="M0"/><p class="lead">It was dug by hand in the spring,\n and filled in the fall.</p><p>Second.</p></body></html>`;
    expect(excerptOf(page("blogs/x.html", { title: "X" }), html).text).toBe("The pond · Why & how · It was dug by hand in the spring, and filled in the fall.");
  });

  test("one that holds an identity number is left out whole, also when the cut would have split the number", () => {
    expect(md(`# Case\n\nThe case of ${NUMBER} was closed in the spring by the team.`)).toEqual({ text: "", withheld: true });
    const html = (before: number) => excerptOf(page("blogs/x.html", { title: "X" }), `<h1>X</h1><p>${"a".repeat(before)} 000000&#32;00191 end</p>`);
    expect(html(10)).toEqual({ text: "", withheld: true });
    expect(html(292)).toEqual({ text: "", withheld: true });
    // As it is sent, so after the white space is collapsed, and after the cut: a
    // longer run of digits the cut ends at eleven reads as one.
    expect(md("# Case\n\nThe case of 000000  00191 was closed in the spring by the team.")).toEqual({ text: "", withheld: true });
    expect(md(`# X\n\n${"a".repeat(288)} ${NUMBER}234 end`, { title: "X" })).toEqual({ text: "", withheld: true });
    for (const split of ["000000&nbsp;00191", "**000000** `00191`", "000000\\\n00191"]) expect([split, md(`# Case\n\nThe case of ${split} was closed in the spring by the team.`)]).toEqual([split, { text: "", withheld: true }]);
    expect(md(`# Case\n\nThe commit 12345678901 was reverted in the spring by the team.`).withheld).toBeUndefined();
  });
});

describe("an identity number in a page's title, path or facts", () => {
  test("leaves the page out with its own reason, and the table shows no digit of it", () => {
    const pages = [
      page(`plans/sak-${NUMBER}.md`, { title: "Case" }), page("plans/b.md", { title: "Case 000000 00191" }), page("plans/c.md", { displayTitle: `${"x".repeat(129)}${NUMBER}22` }),
      page("plans/d.md", { project: NUMBER as never }), page("plans/d2.md", { type: "sak 000000 00191" as never }), page("plans/d3.md", { title: "Case **000000** 00191" }), page("plans/000000_00191.md"), page("plans/e.md"), page(`plans/today-${NUMBER}.md`, { gitDirty: true }), page("plans/says.md", { effort: `sak-${NUMBER}` }),
    ];
    const { ask, leftOut } = selectRest(pages, new Map(), RUN, NOW);
    expect(rels(ask)).toEqual(["plans/e.md"]);
    const why = "its title, path or facts hold an identity number";
    expect(leftOut.map((l) => [l.page, l.reason.split(":")[0]])).toEqual([
      ["plans/######_#####.md", why], ["plans/b.md", why], ["plans/c.md", why], ["plans/d.md", why], ["plans/d2.md", why], ["plans/d3.md", why], ["plans/sak-###########.md", why], ["plans/says.md", "declares the effort sak-###########"], ["plans/today-###########.md", "newer than the map"],
    ]);
  });
});

const LIST: EarlierList = {
  version: 1, placed: "2026-10-01",
  entries: [
    { id: "shed", name: "The shed", state: "active", oneLine: "", pages: [{ id: "plans/rake.md", role: "plan", source: "map" }] },
    { id: "pond", name: "The pond", state: "quiet", oneLine: "Grew from ⟦plans/shed.md⟧.", pages: [{ id: "plans/pond.md", role: "plan", source: "map" }, { id: "plans/fish.md", role: "report", source: "map" }] },
  ],
  edges: [{ id: "pond", from: [["plans/fish.md", "plans/pond.md"]] }],
};
const HELD = new Map([["plans/shed.md", { id: "shed" }], ["plans/rake.md", { id: "shed" }], ["plans/pond.md", { id: "pond" }], ["plans/fish.md", { id: "pond" }]]);

describe("the prompt", () => {
  const build = (pages: Page[], map: WorkMap = MAP, read: (rel: string) => string | null = () => null) => {
    const all = [...PAGES.slice(0, 4), ...pages];
    return buildRestPrompt({ wiki: "garden", map, list: LIST, index: indexOf(all), now: NOW }, pages, HELD, async (rel) => read(rel));
  };

  test("one line per page: the facts with days for dates, links as page and effort ids, and what the page says", async () => {
    const one = page("plans/one.md", {
      title: "One", displayTitle: "plans/One", project: "garden" as never, plan_status: "shipped", gitCreatedMs: Date.UTC(2026, 4, 1, 12), workedMs: Date.UTC(2026, 4, 3, 12), gitTouchedMs: RUN - DAY,
      description: `  About\none. ${"x".repeat(300)}`, status_note: "Done.", links: ["archive/two.md", "plans/fish.md", "plans/shed.md", "plans/rake.md", "plans/one.md", "plans/nowhere.md"],
    });
    const two = page("archive/two.md", { title: "two", type: "archive" as never, gitCreatedMs: undefined, gitTouchedMs: undefined });
    const p = await build([one, two], MAP, (rel) => (rel === "archive/two.md" ? "# Second thoughts\n\nShort." : null));
    expect(p.pageLines).toEqual([
      `p1 "plans/One" | plan | proj=garden | status=shipped | created=2026-05-01 | worked=2026-05-03 | path=plans/one.md | links=p2,pond,shed | desc: ${`About one. ${"x".repeat(300)}`.slice(0, 200)} | note: Done.`,
      `p2 "two" | archive | path=archive/two.md | excerpt: Second thoughts · Short.`,
    ]);
    expect(p.shown).toEqual({ pages: { p1: "plans/one.md", p2: "archive/two.md" }, efforts: ["shed", "pond"] });
    expect(p.titleOnly).toEqual([]);
  });

  test("lines that hold only a title are counted, and so are the withheld among them", async () => {
    const p = await build([page("plans/x.md"), page("plans/y.md"), page("plans/z.md", { description: "Says it." })], MAP, (rel) => (rel === "plans/y.md" ? `# Y\n\nAbout ${NUMBER}.` : null));
    expect([p.titleOnly, p.withheld]).toEqual([["plans/x.md", "plans/y.md"], ["plans/y.md"]]);
    expect(p.text).not.toContain(NUMBER);
  });

  test("a description or a note with an identity number is dropped and counted, and the file is not read for another text", async () => {
    const cut = `${"d".repeat(189)}${NUMBER}`;
    const p = await build([page("plans/x.md", { description: `About ${NUMBER}.`, status_note: "Done." }), page("plans/y.md", { status_note: "Case 000000 \u2013 00191" }), page("plans/z.md", { description: `${cut}2` })], MAP, () => "# Read\n\nRead.");
    expect(p.pageLines.map((l) => l.split(" | ").slice(5))).toEqual([["note: Done."], [], []]);
    expect([p.titleOnly, p.withheld]).toEqual([["plans/y.md", "plans/z.md"], ["plans/x.md", "plans/y.md", "plans/z.md"]]);
  });

  test("an effort line drops the text that holds one, and an effort whose id does is not shown", async () => {
    const map = mapOf([
      effort("shed", ["plans/shed.md"], { name: `Case ${NUMBER}`, oneLine: "Stands here." }),
      effort("barn", ["plans/barn.md"], { name: "The barn", oneLine: `Grew from ⟦plans/sak-${NUMBER}.md⟧.` }),
      // Neither half is one; the line would join them.
      effort("gate", [], { name: "Gate 000000", oneLine: "00191 nails." }),
      // The cut would leave the first half.
      effort("well", [], { name: "Well", oneLine: `${"w".repeat(194)} 00000000191` }),
      effort(`sak-${NUMBER}`, ["plans/pond.md"]),
    ]);
    const held = new Map([["plans/shed.md", { id: "shed" }], ["plans/rake.md", { id: "shed" }], ["plans/pond.md", { id: `sak-${NUMBER}` }]]);
    const pages = [...PAGES.slice(0, 4).map((p) => (p.relPath === "plans/rake.md" ? { ...p, title: `Rake ${NUMBER}` } : p)), page("plans/x.md", { description: "Says it.", links: ["plans/pond.md", "plans/shed.md"] })];
    const p = await buildRestPrompt({ wiki: "garden", map, list: emptyEarlierList(), index: indexOf(pages), now: NOW }, pages.slice(4), held, async () => null);
    expect(p.text.split("\n").slice(-4)).toEqual(["shed — Stands here. (living) | pages: T shed", "barn: The barn (living)", "gate: Gate 000000 (living)", "well: Well (living)"]);
    expect(p.pageLines[0]).toContain(" | links=shed | ");
    expect(p.shown.efforts).toEqual(["shed", "barn", "gate", "well"]);
    expect(p.withheldEfforts).toBe(5);
  });

  test("each way an effort loses a text counts it once, and an effort not shown counts too", async () => {
    const count = async (over: Partial<WorkMap["efforts"][number]>, id = "barn", title = "Rake") => {
      const pages = [page("plans/rake.md", { title })];
      return (await buildRestPrompt({ wiki: "garden", map: mapOf([effort(id, [], over), effort("gate", [])]), list: emptyEarlierList(), index: indexOf(pages), now: NOW }, [], new Map([["plans/rake.md", { id }]]), async () => null)).withheldEfforts;
    };
    expect([await count({}), await count({ name: `Barn ${NUMBER}` }), await count({ oneLine: `Case ${NUMBER}.` }), await count({}, "barn", `Rake ${NUMBER}`), await count({}, `sak-${NUMBER}`)]).toEqual([0, 1, 1, 1, 1]);
    expect(await count({ name: `Barn ${NUMBER}`, oneLine: `Case ${NUMBER}.` }, "barn", `Rake ${NUMBER}`)).toBe(1);
  });

  test("no line of the prompt holds one, wherever the number stands and however it is written", async () => {
    // Read apart from the production check: every separator, invisible sign and
    // piece of markup out, and the footnote mark before NFKC makes it a digit.
    const bare = (s: string) => s.replace(/²|&nbsp;|&#160;|<\/?b>/g, "").normalize("NFKC").replace(/[\s.\p{Pd}\p{Cf}\u2212*`\\_]/gu, "");
    const numbers = [NUMBER, "00000000272", "00000000353", "00000000434"];
    const halves = (sep: string) => (n: string) => `${n.slice(0, 6)}${sep}${n.slice(6)}`;
    const date = (sep: string, gap: string) => (n: string) => `${n.slice(0, 2)}${sep}${n.slice(2, 4)}${sep}${n.slice(4, 6)}${gap}${n.slice(6)}`;
    const shapes = [
      ...["", " ", "  ", " - ", "\u2013", "\u2011", "\u00ad", "\u200b", "&nbsp;", "&#160;", "\\\n", "_", "<b>"].map(halves), date(".", " "), date(" ", " "), date("-", "-"),
      (n: string) => `**${n.slice(0, 6)}** ${n.slice(6)}`, (n: string) => `\`${n.slice(0, 6)}\` **${n.slice(6)}**`, (n: string) => `${n}²`,
    ];
    let seed = 7;
    const below = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const pick = <T>(xs: readonly T[]): T => xs[below(xs.length)]!;
    let placed = 0;
    const text = (clean: string, max: number): string => {
      if (below(3)) return clean;
      placed++;
      const written = pick(shapes)(pick(numbers));
      // At the front, in the middle, or around the cut.
      return `${pick(["", "x ", `${"y".repeat(Math.max(0, max - below(24)))} `])}${written}${pick(["", " z", ", z"])}`;
    };
    const slug = (clean: string) => (below(3) ? clean : `${clean}-${pick(["", "a-"])}${pick([NUMBER, "000000-00191"])}`);
    const file = (clean: string) => (below(5) ? slug(clean) : `${clean}_000000_00191`);
    for (let round = 0; round < 400; round++) {
      const pages = Array.from({ length: 4 }, (_, i) =>
        page(`plans/${file(`p${i}`)}.md`, {
          title: text("Title", 140), ...(below(2) ? { displayTitle: text("Shown", 140) } : {}), ...(below(2) ? { description: text("Says", 200) } : {}), ...(below(2) ? { status_note: text("Note", 180) } : {}),
          ...(below(4) ? {} : { project: text("garden", 10) as never }), ...(below(4) ? {} : { type: text("plan", 10) as never }), ...(below(4) ? {} : { plan_status: text("shipped", 10) as never }), desc: text("Short", 300), links: ["plans/shed.md", "plans/pond.md"],
        }));
      const ids = [slug("shed"), slug("pond")];
      const map = mapOf([effort(ids[0]!, [], { name: text("The shed", 60), oneLine: text("Stands ⟦plans/pond.md⟧.", 200) })]);
      const list: EarlierList = { ...LIST, edges: [], entries: [{ ...LIST.entries[1]!, id: ids[1]!, name: text("The pond", 60), oneLine: text("Filled.", 200) }] };
      const heldPages = PAGES.slice(0, 4).map((p, i) => ({ ...p, title: text("Held", 140), ...(i ? {} : { effort: ids[0]!, effortLabel: text("Label", 60) }) }));
      const held = new Map([["plans/shed.md", { id: ids[0]! }], ["plans/rake.md", { id: ids[0]! }], ["plans/pond.md", { id: ids[1]! }], ["plans/fish.md", { id: ids[1]! }]]);
      const { ask } = selectRest(pages, held, RUN, NOW);
      const body = `# ${text("Head", 280)}\n\n## ${text("Why", 100)}\n\n${text("The body says something long enough to be sent.", 290)}\n`;
      const p = await buildRestPrompt({ wiki: "garden", map, list, index: indexOf([...heldPages, ...pages]), now: NOW }, ask, held, async () => body);
      for (const line of p.text.split("\n")) expect([round, line, numbers.filter((n) => bare(line).includes(n))]).toEqual([round, line, []]);
    }
    expect(placed).toBeGreaterThan(2000);
  });

  test("one line per effort: living or earlier, its one line in plain text, and the titles of its 8 newest pages", async () => {
    const many = Array.from({ length: 10 }, (_, i) => page(`plans/s${i}.md`, { gitTouchedMs: RUN - (50 - i) * DAY }));
    const held = new Map([...HELD, ...many.map((p) => [p.relPath, { id: "shed" }] as const)]);
    const label = page("plans/label.md", { effort: "shed", effortLabel: "Shed, renamed" });
    const p = await buildRestPrompt({ wiki: "garden", map: MAP, list: LIST, index: indexOf([...PAGES.slice(0, 4), ...many, label]), now: NOW }, [], held, async () => null);
    const lines = p.text.split("\n");
    expect(lines).toContain(`shed: Shed, renamed — shed stands here. (living) | pages: ${[9, 8, 7, 6, 5, 4, 3, 2].map((i) => `T s${i}`).join("; ")}`);
    expect(lines).toContain("pond: The pond — Grew from T shed. (earlier) | pages: T pond; T fish");
    expect(lines.filter((l) => l.startsWith("shed: "))).toHaveLength(1);
  });

  test("the instructions use the nightly run's own words for an effort, and count in the size", async () => {
    expect(WORK_MAP_SYSTEM_PROMPT).toContain(`- ${EFFORT_RULE}\n`);
    expect(REST_SYSTEM_PROMPT).toContain(`- ${EFFORT_RULE}\n`);
    const p = await build([page("plans/x.md")]);
    expect(restPromptChars(p)).toBe(REST_SYSTEM_PROMPT.length + p.text.length);
  });
});

// ── The answer ────────────────────────────────────────────────────────────

const ASKED = ["archive/c.md", "archive/d.md", "blogs/e.html", "plans/a.md", "plans/b.md", "plans/f.md"];
const SHOWN: ShownIds = { pages: Object.fromEntries(ASKED.map((p, i) => [`p${i + 1}`, p])), efforts: ["shed", "pond"] };
const [C, D, E, A, B, F] = ["p1", "p2", "p3", "p4", "p5", "p6"];

type Efforts = { id?: unknown; name?: unknown; oneLine?: unknown }[];
function work(efforts: Efforts, pages: [unknown, unknown][], over: { map?: WorkMap; pages?: readonly Page[]; shown?: ShownIds; list?: EarlierList } = {}) {
  const parsed = parseRestAnswer(JSON.stringify({ efforts, pages: pages.map(([id, e]) => ({ id, effort: e })) }));
  if (!parsed.ok) throw new Error(parsed.reason);
  const { preview, left } = previewFromAnswer(parsed.answer, over.shown ?? SHOWN, { map: over.map ?? MAP, list: over.list ?? LIST, index: indexOf(over.pages ?? PAGES), now: NOW }, { runAtMs: NOW, model: "m" });
  return { preview, left, where: Object.fromEntries(preview.entries.map((e) => [e.id, e.pages.map((p) => p.id)])), of: (id: string) => preview.entries.find((e) => e.id === id)! };
}
const moss = { id: "moss", name: "Moss", oneLine: "Grew." };

describe("the answer's ids", () => {
  test("a new effort of two pages, and pages for a living and an earlier one; every page has the source run and its folder's role", () => {
    const { preview, of, left } = work([moss], [[A, "moss"], [B, "moss"], [C, "shed"], [D, "pond"], [E, "pond"], [F, null]]);
    expect(of("moss")).toEqual({
      id: "moss", name: "Moss", state: "shipped", oneLine: "Grew.", new: true,
      pages: [{ id: "plans/a.md", role: "plan", source: "run" }, { id: "plans/b.md", role: "plan", source: "run" }], from: [["plans/b.md", "plans/a.md"]],
    });
    expect(preview.entries.map((e) => [e.id, e.name, !!e.new, e.pages.map((p) => [p.id, p.role])])).toEqual([
      ["moss", "Moss", true, [["plans/a.md", "plan"], ["plans/b.md", "plan"]]],
      ["shed", "The shed", false, [["archive/c.md", "report"]]],
      ["pond", "The pond", false, [["archive/d.md", "report"], ["blogs/e.html", "explainer"]]],
    ]);
    expect(left).toEqual({ none: ["plans/f.md"], unknown: [], single: [], unanswered: [], strangers: [], twins: [] });
  });

  test("an id is slugged and cut to 64 characters, and a page may name it as written or slugged", () => {
    const long = "k".repeat(80);
    const { where } = work([{ id: "Moss Garden_Æ", name: "M" }, { id: long, name: "K" }], [[A, "Moss Garden_Æ"], [B, "moss-garden-ae"], [C, long], [D, "k".repeat(64)]]);
    expect(where).toEqual({ "moss-garden-ae": ["plans/a.md", "plans/b.md"], ["k".repeat(64)]: ["archive/c.md", "archive/d.md"] });
  });

  test("an empty id is made from the name, else it is effort-1 and on; its pages name it by its name", () => {
    const { where } = work([{ id: " ", name: "Moss garden" }, { name: "庭" }, { id: null, name: "池" }], [[A, "Moss garden"], [B, "moss-garden"], [C, "庭"], [D, "庭"], [E, "池"], [F, "池"]]);
    expect(where).toEqual({ "moss-garden": ["plans/a.md", "plans/b.md"], "effort-1": ["archive/c.md", "archive/d.md"], "effort-2": ["blogs/e.html", "plans/f.md"] });
  });

  test("two new efforts with one id: one when the name is the same, else the second gets a suffix", () => {
    expect(work([moss, { ...moss, name: " moss " }], [[A, "moss"], [B, "moss"]]).where).toEqual({ moss: ["plans/a.md", "plans/b.md"] });
    // Written apart, so each page says which it means.
    const apart = work([{ id: "Moss", name: "Big moss" }, { id: "moss", name: "Small moss" }], [[A, "Moss"], [B, "Moss"], [C, "moss"], [D, "moss"]]);
    expect(apart.preview.entries.map((e) => [e.id, e.name, e.pages.length])).toEqual([["moss", "Big moss", 2], ["moss-2", "Small moss", 2]]);
    // Written alike: the pages cannot be told apart, and the report says so.
    const alike = work([moss, { ...moss, name: "Other" }], [[A, "moss"], [B, "moss"]]);
    expect(alike.preview.entries.map((e) => [e.id, e.name])).toEqual([["moss", "Moss"]]);
    expect(alike.left.twins).toEqual([{ id: "moss", kept: "Moss", lost: "Other" }]);
    expect(leftoverTables(alike.left, []).join("\n")).toContain("«Moss» got every page that names it, and «Other» none");
  });

  test("a new id an effort has means that effort; one only the retired list or a page's key has gets a suffix", () => {
    expect(work([{ id: "Pond", name: "Another pond" }, { id: "", name: "Shed" }], [[A, "Pond"], [B, "pond"], [C, "Shed"]]).preview.entries.map((e) => [e.id, e.name, !!e.new, e.pages.length])).toEqual([["shed", "The shed", false, 1], ["pond", "The pond", false, 2]]);
    // An id the slug rule would change is still the one that was shown.
    expect(work([{ id: "a--b", name: "Twice" }], [[A, "a--b"], [B, "a--b"]], { shown: { ...SHOWN, efforts: ["a--b"] } }).preview.entries.map((e) => [e.id, !!e.new])).toEqual([["a--b", false]]);
    const pages = [...PAGES, page("plans/says.md", { effort: "well" })];
    const { where } = work([{ id: "moat", name: "Moat" }, { id: "well", name: "Well" }, { id: "moat-2", name: "Moat two" }], [[A, "moat"], [B, "moat"], [C, "well"], [D, "well"], [E, "moat-2"], [F, "moat-2"]], { pages });
    expect(where).toEqual({ "moat-2": ["plans/a.md", "plans/b.md"], "well-2": ["archive/c.md", "archive/d.md"], "moat-2-2": ["blogs/e.html", "plans/f.md"] });
  });

  test("an unknown effort id counts as none, an unknown page id is ignored, and a page answered twice keeps its first answer", () => {
    const { where, left } = work([moss], [[A, "moss"], [B, "moss"], [C, "nobody"], ["p99", "moss"], ["constructor", "moss"], [D, null], [D, "pond"], [E, "shed"], [E, "pond"]]);
    expect(where).toEqual({ moss: ["plans/a.md", "plans/b.md"], shed: ["blogs/e.html"] });
    expect(left).toMatchObject({ none: ["archive/d.md"], unknown: [{ page: "archive/c.md", effort: "nobody" }], unanswered: ["plans/f.md"], strangers: ["p99", "constructor"] });
  });

  test("a page id in the prose's brackets, or in upper case, is that page; its first answer still counts", () => {
    const { where, left } = work([moss], [["⟨p4⟩", "moss"], ["P5", "moss"], [" ⟨P6⟩ ", "moss"], ["p4", "pond"], ["⟨p99⟩", "moss"]]);
    expect(where).toEqual({ moss: ["plans/a.md", "plans/b.md", "plans/f.md"] });
    expect(left.strangers).toEqual(["⟨p99⟩"]);
    expect(work([moss], [["p4", "pond"], ["⟨p4⟩", "shed"], ["P4", null]])).toMatchObject({ where: { pond: ["plans/a.md"] }, left: { none: [] } });
    expect(work([{ ...moss, oneLine: "From ⟨P4⟩; P95 fell." }], [[A, "moss"], [B, "moss"]]).of("moss").oneLine).toBe("From T a; P95 fell.");
  });

  test("an existing effort answered again with a new name: a page may name it so, and it keeps its own name", () => {
    const { preview, left } = work([{ id: "pond", name: "The big pond" }, { id: "⟨shed⟩", name: "Tool shed" }], [[A, "The big pond"], [B, "Tool shed"], [C, "pond"]]);
    expect(preview.entries.map((e) => [e.id, e.name, !!e.new, e.pages.map((p) => p.id)])).toEqual([["shed", "The shed", false, ["plans/b.md"]], ["pond", "The pond", false, ["plans/a.md", "archive/c.md"]]]);
    expect(left.unknown).toEqual([]);
  });

  // Every way a page can name an effort, and what each gives. Nothing else is tried.
  test("the lookup of an effort, way by way", () => {
    const efforts = [
      { id: "Moss Garden", name: "Mosses" }, { id: "reed", name: "Reeds" },
      { id: "shed", name: "Tool house" }, { id: "Pond!", name: "Big pond" },
      { id: "fern", name: "Twin" }, { id: "ivy", name: "Twin" },
    ];
    const table: [way: string, effort: string, gives: string | null][] = [
      ["an existing id", "shed", "shed"], ["an existing id, spelled another way", "Shed", "shed"],
      ["a new id as the answer wrote it", "Moss Garden", "moss-garden"], ["what that slugs to", "moss-garden", "moss-garden"], ["another spelling of it", "MOSS garden", "moss-garden"],
      ["the answer's name for a new effort", "Reeds", "reed"], ["the same in other letters", "REEDS", null],
      ["the answer's name for an existing effort", "Tool house", "shed"], ["the same for one whose id it spelled another way", "Big pond", "pond"],
      ["a name two new efforts have", "Twin", "fern"],
      ["the name the prompt showed for an existing effort", "The shed", null], ["a new effort's id in prose", "the reed work", null], ["an id nobody gave", "nobody", null],
    ];
    for (const [way, name, gives] of table) {
      // Two pages, so a new effort is kept.
      const { where, left } = work(efforts, [[A, name], [B, name]]);
      expect([way, where]).toEqual([way, gives === null ? {} : { [gives]: ["plans/a.md", "plans/b.md"] }]);
      expect([way, left.unknown.map((u) => u.effort)]).toEqual([way, gives === null ? [name, name] : []]);
    }
  });

  test("a page that names an unknown effort by an existing one's name is listed, and the new effort of that name keeps its pages", () => {
    expect(work([{ id: "pond-two", name: "The pond" }], [[A, "The pond"], [B, "pond-two"]]).where).toEqual({ "pond-two": ["plans/a.md", "plans/b.md"] });
  });

  test("a new effort with one page is dropped and its page is in no effort; an existing one may get a single page", () => {
    const { where, left } = work([moss, { id: "reed", name: "Reeds at ⟨p5⟩" }], [[A, "moss"], [B, "reed"], [C, "pond"]]);
    expect(where).toEqual({ pond: ["archive/c.md"] });
    expect(left.single).toEqual([{ page: "plans/a.md", effort: "Moss" }, { page: "plans/b.md", effort: "Reeds at T b" }]);
  });

  test("odd members are dropped alone; an answer with no pages rejects", () => {
    expect(work([moss, { id: "x", name: "" }, { id: "y" }, 3 as never], [[A, "moss"], [B, "moss"], [7, "moss"], [C, "x"]]).where).toEqual({ moss: ["plans/a.md", "plans/b.md"] });
    for (const bad of ["no json", "{}", '{"pages": []}', '{"pages": {"p1": null}}', '{"pages": [1]}', '{"efforts": [{"id": "moss", "name": "Mo'])
      expect([bad, parseRestAnswer(bad).ok]).toEqual([bad, false]);
    expect(parseRestAnswer('```json\n{"pages": [{"id": "p1"}]}\n```').ok).toBe(true);
  });
});

describe("what the answer says of a new effort", () => {
  test("only ⟨p4⟩ becomes the page's title: a bare p4 or p95 is a word, and a title is never read again", () => {
    const pages = PAGES.map((p) => (p.relPath === "plans/a.md" ? { ...p, title: "Cost $& of ⟨p5⟩" } : p));
    const { of } = work([{ id: "moss", name: "From ⟨p4⟩", oneLine: "The p95 and p4 fell;\n see ⟨p4⟩ and ⟨p99⟩." }], [[A, "moss"], [B, "moss"]], { pages });
    expect(of("moss")).toMatchObject({ name: "From Cost $& of ⟨p5⟩", oneLine: "The p95 and p4 fell; see Cost $& of ⟨p5⟩ and p99." });
  });

  test("its state is read off its pages, as a series' state is", () => {
    const state = (plan_status: string) => work([moss], [[A, "moss"], [B, "moss"]], { pages: PAGES.map((p) => (p.relPath === "plans/a.md" ? ({ ...p, plan_status } as Page) : p)) }).of("moss").state;
    expect([state("shipped"), state("in-flight"), state("blocked")]).toEqual(["shipped", "quiet", "quiet"]);
  });
});

describe("the tree (D29)", () => {
  const edges = (id: string, w: ReturnType<typeof work>) => w.of(id).from;

  test("the first page it links to that is in the entry, had or gets, and is older; never a page of the living map", () => {
    // c links to shed.md, in the map, and then to rake.md, in shed's entry.
    expect(edges("shed", work([], [[C, "shed"]]))).toEqual([["archive/c.md", "plans/rake.md"]]);
    // d links to fish first.
    expect(edges("pond", work([], [[D, "pond"]]))).toEqual([["archive/d.md", "plans/fish.md"]]);
    // A link to a page of another entry gives none.
    expect(edges("pond", work([], [[C, "pond"]]))).toEqual([]);
    const noEntry: EarlierList = { ...LIST, entries: LIST.entries.slice(1) };
    expect(edges("shed", work([], [[C, "shed"]], { list: noEntry }))).toEqual([]);
  });

  test("a link to a newer page gives no edge; two pages that link to each other get one", () => {
    const at = (rel: string, over: Partial<Page>) => PAGES.map((p) => (p.relPath === rel ? { ...p, ...over } : p));
    expect(edges("moss", work([moss], [[A, "moss"], [B, "moss"]], { pages: at("plans/a.md", { gitCreatedMs: RUN - DAY }) }))).toEqual([]);
    expect(edges("moss", work([moss], [[A, "moss"], [B, "moss"]], { pages: at("plans/a.md", { links: ["plans/b.md"] }) }))).toEqual([["plans/b.md", "plans/a.md"]]);
  });
});

describe("a replay on a later day", () => {
  test("the saved ids decide what an answer means, though the map, the list and the pages have moved", () => {
    // Since then: pond is gone from the list, «moss» is a living effort, and the
    // pages have other places in the list of pages.
    const map = mapOf([effort("shed", ["plans/shed.md"]), effort("moss", ["plans/new.md"])]);
    const list: EarlierList = { ...emptyEarlierList(), placed: "2026-10-01" };
    const pages = [page("archive/0-new.md"), ...PAGES.filter((p) => p.relPath !== "plans/b.md")];
    const { preview, where } = work([moss], [[A, "moss"], [B, "moss"], [F, "moss"], [D, "pond"], [C, "shed"]], { map, list, pages });
    expect(where).toEqual({ moss: ["plans/a.md", "plans/b.md", "plans/f.md"], shed: ["archive/c.md"], pond: ["archive/d.md"] });
    // What has moved is the function's to settle.
    const a = previewAdditions(list, map, preview);
    expect(a.efforts.map((e) => [e.id, e.isNew, e.pages.length])).toEqual([["moss-2", true, 3], ["shed", false, 1]]);
    expect(a.skipped.gone).toEqual([{ id: "pond", pages: ["archive/d.md"] }]);
  });
});

test("the tables: what is added, what is skipped, and each page in no effort with its reason", () => {
  const w = work([moss, { id: "reed", name: "Reed" }], [[A, "moss"], [B, "moss"], [C, "shed"], [D, null], [E, "reed"]]);
  const a = previewAdditions(LIST, MAP, w.preview);
  expect(additionsLine(a)).toBe("1 new effort, 1 that gets pages, 3 pages placed");
  expect(additionTables(a).join("\n")).toContain("| moss | Moss | 2 | 1 | Grew. | plans/a.md, plans/b.md |");
  expect(additionTables(a).join("\n")).toContain("| shed | The shed | yes | 1 | 1 | archive/c.md |");
  const left = leftoverTables(w.left, [{ page: "plans/n.md", reason: "newer" }]).join("\n");
  expect(left).toContain("## Pages the answer puts in no effort: 3 (1 answered none, 1 in a new effort of one page, 1 not answered)");
  expect(left).toContain("| blogs/e.html | the only page of the new effort «Reed» |");
  expect(left).toContain("| plans/f.md | not answered |");
  expect(left).toContain("| plans/n.md | newer |");
  const skipped = additionTables(previewAdditions(LIST, MAP, previewOf(...w.preview.entries.map((e) => (e.id === "shed" ? { ...e, id: "gone" } : e)))));
  expect(skipped.join("\n")).toContain("## Skipped, since their effort is gone: 1 page");
});

test("the line about what was kept back counts each of its three apart", () => {
  const prompt = { text: "", shown: SHOWN, pageLines: [], titleOnly: ["a"], withheld: ["a", "b", "c"], withheldEfforts: 2 };
  expect(withheldLine(prompt, [{ page: "x", reason: HOLDS_NUMBER }, { page: "y", reason: "newer" }])).toBe("An identity number kept back the text of 3 pages and of 2 efforts, and 1 page whole.");
});

test("why an answer adds nothing: each thing that emptied it, by count, and several at once", () => {
  const reason = (w: ReturnType<typeof work>, list = LIST, map = MAP) => {
    const a = previewAdditions(list, map, w.preview);
    expect(a.efforts).toEqual([]);
    return nothingToAdd(a, w.left);
  };
  const all = (effortId: unknown) => [A, B, C, D, E, F].map((p): [unknown, unknown] => [p, effortId]);
  const held = mapOf([effort("shed", ["plans/shed.md", "plans/a.md", "plans/b.md"])]);
  const gone = { ...LIST, entries: LIST.entries.slice(0, 1) };
  const only = (pages: string[]): ShownIds => ({ pages: Object.fromEntries(pages.map((p, i) => [`p${i + 1}`, p])), efforts: SHOWN.efforts });
  const two = only(["plans/a.md", "plans/b.md"]);
  expect(reason(work([], all(null)))).toBe("6 pages answered none");
  expect(reason(work([], [["p1", null]], { shown: only(["plans/a.md"]) }))).toBe("1 page answered none");
  expect(reason(work([], all("nobody")))).toBe("6 pages given an effort that does not exist");
  expect(reason(work([], [["page 1", "pond"], ["page 2", "pond"]], { shown: two }))).toBe("2 page ids that were not asked about, 2 pages not answered");
  expect(reason(work([moss], [["p1", "moss"], ["p2", "moss"]], { shown: two, map: held }), LIST, held)).toBe("2 pages an effort holds already");
  expect(reason(work([], [["p1", "pond"], ["p2", "pond"]], { shown: two }), gone)).toBe("2 pages whose effort is gone");
  expect(reason(work([moss], [["p1", "moss"]], { shown: only(["plans/a.md"]) }))).toBe("1 new effort with one page");
  // a is held, so moss has one page left; reed had one from the start.
  const mixed = work([moss, { id: "reed", name: "Reed" }], [[A, "moss"], [C, "moss"], [D, "reed"], [B, null], [E, "nobody"], ["page 6", "pond"]]);
  expect(reason(mixed, LIST, held)).toBe("1 page an effort holds already, 1 page answered none, 1 page id that was not asked about, 1 page given an effort that does not exist, 2 new efforts with one page, 1 page not answered");
});

test("no table or line for a person shows the digits of a number in a name, an id, a one line, a page or an answer", () => {
  const map = mapOf([effort("shed", ["plans/shed.md"], { name: `Case ${NUMBER}` })]);
  const a = previewAdditions(LIST, map, previewOf(
    { id: "moss", name: "Case **000000** 00191", state: "quiet", oneLine: `About ${NUMBER}`, new: true, pages: [A, B].map((p) => ({ id: SHOWN.pages[p as string]!, role: "plan" as const, source: "run" as const })), from: [] },
    { id: "shed", name: "x", state: "quiet", oneLine: "", pages: [{ id: `plans/sak-${NUMBER}.md`, role: "plan", source: "run" }, { id: "plans/2026-c.md", role: "plan", source: "run" }], from: [] },
    { id: `sak-${NUMBER}`, name: "x", state: "quiet", oneLine: "", pages: [{ id: "plans/d.md", role: "plan", source: "run" }], from: [] },
    { id: "reed", name: `Reed ${NUMBER}`, state: "quiet", oneLine: "", new: true, pages: [{ id: "plans/e.md", role: "plan", source: "run" }], from: [] },
  ));
  const left = { none: [], unknown: [{ page: "plans/a.md", effort: `Case ${NUMBER}` }], single: [{ page: "plans/b.md", effort: "Case 000000 00191" }], unanswered: [], strangers: [NUMBER, "page 4"], twins: [{ id: `x-${NUMBER}`, kept: `K ${NUMBER}`, lost: "L 000000-00191" }] };
  const text = [...additionTables(a), ...leftoverTables(left, [])].join("\n");
  expect(text.replace(/[^\d\n]/g, "")).not.toContain("191");
  for (const said of ["| moss | Case **######** ##### | 2 |", "| shed | Case ########### | yes |", "plans/sak-###########.md, plans/2026-c.md |", "| sak-########### | plans/d.md |", "| Reed ########### | plans/e.md |", "answered «Case ###########»", "«Case ###### #####»", "did not have: ###########, page 4.", "with the id x-###########: «K ###########» got every page that names it, and «L ######-#####» none"]) expect(text).toContain(said);
});
