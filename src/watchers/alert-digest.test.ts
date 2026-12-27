/**
 * The digest builder on invented rows. Text is asserted on the rendered HTML, because
 * the renderers decide what the cleaning has to survive, and every digest here must
 * read the same in Telegram and in the web chat.
 */
import { describe, expect, test } from "bun:test";
import { formatTelegramHtml, formatTelegramHtmlChunks, stripHtml, visibleLength } from "../bot/telegram-format.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { buildAlertDigest, countPosts, type DigestAlert, type DigestInput } from "./alert-digest.ts";

const SLOT = Date.UTC(2026, 0, 15, 12, 0); // 13:00 in Oslo
let nextId = 1;

function row(over: Partial<DigestAlert> = {}): DigestAlert {
  const id = nextId++;
  return {
    id, claimedAt: SLOT, watcherType: "email", watcherName: "Harbour mail", sender: null, subject: null,
    headline: null, url: null, score: null, urgency: "low", body: `**Fra:** Harbour Office — berth ${id}`,
    queuedAt: SLOT - 3_600_000 + id, ...over,
  };
}

const post = (n: number, over: Partial<DigestAlert> = {}) =>
  row({ watcherType: "x", watcherName: "Boat posts", headline: `Post ${n}`, url: `https://example.com/p/${n}`, body: "block", ...over });

/** Builds, and checks what holds for every digest: one message, short lines, one placement per row, one reading. */
function digest(rows: DigestAlert[], over: Partial<DigestInput> = {}) {
  const { markdown, placed } = buildAlertDigest({ rows, listedUrls: new Set(), slotAt: SLOT, timeZone: "Europe/Oslo", ...over });
  expect(placed.map((p) => [p.id, p.claimedAt])).toEqual(rows.map((r) => [r.id, r.claimedAt]));
  const count = { line: 0, more: 0, repeat: 0 };
  for (const p of placed) count[p.placement]++;
  expect(count.line + count.more + count.repeat).toBe(rows.length);
  const chunks = markdown === null ? [] : formatTelegramHtmlChunks(markdown);
  expect(chunks.length).toBe(markdown === null ? 0 : 1);
  const html = chunks[0] ?? "";
  expect(Math.max(...html.split("\n").map(visibleLength))).toBeLessThanOrEqual(240);
  expect(stripHtml(formatWebHtml(markdown ?? ""))).toBe(stripHtml(html));
  for (const out of [html, formatWebHtml(markdown ?? "")]) {
    for (const line of out.split("\n").filter((l) => /^(?:•|🔴|🟡)/u.test(l))) expect(line.replace(/<\/?a\b[^<>]*>/g, "")).not.toMatch(/<[a-z/]/);
  }
  return { markdown, html, lines: html.split("\n"), count, placements: placed.map((p) => p.placement) };
}

describe("buildAlertDigest: size and groups", () => {
  test("short rows past every cap: the caps hold, in group order, with the rest counted", () => {
    const rows = [
      ...Array.from({ length: 6 }, (_, k) => row({ watcherType: "wiki-linter", body: `Lint report ${k}` })),
      ...Array.from({ length: 6 }, (_, k) => post(k, { watcherType: "anthropic", url: `https://example.com/a/${k}` })),
      ...Array.from({ length: 7 }, (_, k) => post(k)),
      ...Array.from({ length: 11 }, () => row()),
    ];
    const { html, count } = digest(rows);
    const groups = html.split("\n\n");
    expect(groups.map((g) => g.split("\n")[0])).toEqual(["<b>Alerts 13:00</b>", "📨 <b>Mail</b>", "𝕏 <b>X</b>", "🧠 <b>Anthropic</b>", "🔔 <b>Other</b>"]);
    expect(groups.slice(1).map((g) => g.split("\n").length - 2)).toEqual([8, 5, 4, 4]);
    expect(groups.slice(1).map((g) => g.split("\n").at(-1))).toEqual(["+3 more", "+2 more", "+2 more", "+2 more"]);
    expect(count).toEqual({ line: 21, more: 9, repeat: 0 });
  });

  test("long lines at every cap: one message, lines of at most 240 visible characters, later groups give way", () => {
    const long = "quay & crane ".repeat(40);
    const rows = [
      ...Array.from({ length: 10 }, () => row({ body: `**From:** Port — ${long}` })),
      ...Array.from({ length: 8 }, (_, k) => post(k, { headline: `${k} ${long}` })),
      ...Array.from({ length: 8 }, (_, k) => post(k, { watcherType: "anthropic", headline: `${k} ${long}`, url: `https://example.com/a/${k}` })),
      ...Array.from({ length: 8 }, () => row({ watcherType: "news", body: long })),
    ];
    const { html, lines, count } = digest(rows);
    expect(visibleLength(html)).toBeLessThanOrEqual(4096);
    expect(visibleLength(html)).toBeGreaterThan(4096 - 241); // another line would not have fitted
    const lengths = lines.map(visibleLength);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(240);
    expect(lengths.filter((n) => n > 230).length).toBe(count.line);
    expect(lines.at(-1)).toBe(`+${8 - (count.line - 8 - 5 - 3)} more`);
  });

  test("X goes by score, rows without one last in the order given; mail goes by the time it was queued", () => {
    const { lines } = digest([
      post(1), post(2, { score: 0.5 }), post(3), post(4, { score: 0.9 }), post(5, { score: 0 }),
      row({ body: "Fra: B — later", queuedAt: SLOT - 1 }), row({ body: "Fra: A — earlier", queuedAt: SLOT - 2 }),
    ]);
    expect(lines.filter((l) => l.startsWith("•")).map((l) => l.replace(/<[^>]*>/g, ""))).toEqual([
      "• A — earlier", "• B — later", "• Post 4", "• Post 2", "• Post 5", "• Post 1", "• Post 3",
    ]);
  });

  test("an empty input has nothing to send", () => {
    expect(digest([]).markdown).toBeNull();
  });
});

describe("buildAlertDigest: links listed once", () => {
  test("the same link twice: the first copy in group and line order is the line, the rest repeats outside «+N more»", () => {
    const url = "https://example.com/same";
    const { html, placements } = digest([post(1, { url, score: 0.9, watcherType: "anthropic" }), post(2, { url }), post(3, { url, score: 0.4 })]);
    expect(placements).toEqual(["repeat", "repeat", "line"]);
    expect(html).toContain(`<a href="${url}">Post 3</a>`);
    expect(html).not.toContain("more");
    expect(html).not.toContain("Anthropic");
  });

  test("a row past its cap keeps its later copy a repeat", () => {
    const rows = Array.from({ length: 6 }, (_, k) => post(k));
    const { placements, lines } = digest([...rows, post(9, { url: rows[5]!.url, watcherType: "anthropic" })]);
    expect(placements).toEqual(["line", "line", "line", "line", "line", "more", "repeat"]);
    expect(lines.at(-1)).toBe("+1 more");
  });

  test("links are compared by what they point at, in the digest and against earlier ones", () => {
    const { placements } = digest(
      [post(1, { url: "https://www.example.com/a/?utm_source=x" }), post(2, { url: "http://example.com/a" }), post(3, { url: "https://example.com/b#top" })],
      { listedUrls: new Set(["https://example.com/b/?ref=y"]) },
    );
    expect(placements).toEqual(["line", "repeat", "repeat"]);
  });

  test("rows without a link are no repeats of each other", () => {
    const { placements, html } = digest([post(1, { url: null }), post(2, { url: null })]);
    expect(placements).toEqual(["line", "line"]);
    expect(html).toContain("• Post 1\n• Post 2");
  });

  test("a link listed earlier today is a repeat", () => {
    const { html, placements } = digest([post(1), post(2)], { listedUrls: new Set(["https://example.com/p/1"]) });
    expect(placements).toEqual(["repeat", "line"]);
    expect(html).not.toContain("Post 1");
  });

  test("only repeats: nothing to send", () => {
    const { markdown, placements } = digest([post(1), post(1)], { listedUrls: new Set(["https://example.com/p/1"]) });
    expect(markdown).toBeNull();
    expect(placements).toEqual(["repeat", "repeat"]);
  });
});

describe("buildAlertDigest: failed test runs", () => {
  const HARBOUR = "example/harbour";
  let sha = 0xa000000;
  const failed = (title: string, { pr = true, repo = HARBOUR, workflow = "CI", ...over }: Partial<DigestAlert> & { pr?: boolean; repo?: string; workflow?: string } = {}) =>
    row({
      sender: "Kim Dock <notifications@github.com>", urgency: "medium", body: `**Fra:** GitHub — ${title}`,
      subject: `[${repo}] ${pr ? "PR run" : "Run"} failed: ${workflow} - ${title} (${(sha++).toString(16)})`, ...over,
    });
  const times = (n: number, title: string, over?: Parameters<typeof failed>[1]) => Array.from({ length: n }, () => failed(title, over));
  const mailLines = (rows: DigestAlert[]) => digest(rows).lines.slice(3);

  test("share one line, branches first, then by count; every mail is told", () => {
    const { lines, count } = digest([
      ...times(2, "Show the tide table"), ...times(3, "Keep the harbour list short"), failed("Paint the crane"), ...times(2, "main", { pr: false }),
    ]);
    expect(lines.slice(3)).toEqual(["🟡 Tests failed 8 times in harbour: main (2), «Keep the harbour list short» (3), «Show the tide table» (2), «Paint the crane»"]);
    expect(count).toEqual({ line: 8, more: 0, repeat: 0 });
  });

  test("one alone, and the mark of the most urgent", () => {
    expect(mailLines([failed("Show the tide table")])).toEqual(["🟡 Tests failed once in harbour: «Show the tide table»"]);
    expect(mailLines([failed("main", { pr: false, urgency: "low" })])).toEqual(["• Tests failed once in harbour: main"]);
    expect(mailLines([failed("main", { pr: false }), failed("main", { pr: false, urgency: "high" })])).toEqual(["🔴 Tests failed 2 times in harbour: main (2)"]);
  });

  test("nine ordinary mails: seven, then the line, then the rest", () => {
    const { lines, count } = digest([...times(3, "main", { pr: false }), ...Array.from({ length: 9 }, (_, k) => row({ body: `Fra: Berth no ${k}` }))]);
    expect(lines.slice(3)).toEqual([...Array.from({ length: 7 }, (_, k) => `• Berth no ${k}`), "🟡 Tests failed 3 times in harbour: main (3)", "+2 more"]);
    expect(count).toEqual({ line: 10, more: 2, repeat: 0 });
  });

  test("one repository stands in the head; from two, each name has its own; from two owners of one name, the owner too", () => {
    expect(mailLines([failed("main", { pr: false, repo: "example/quay" })])).toEqual(["🟡 Tests failed once in quay: main"]);
    expect(mailLines([failed("main", { pr: false }), failed("main", { pr: false, repo: "example/quay" }), ...times(2, "Paint the crane", { repo: "example/quay" })])).toEqual([
      "🟡 Tests failed 4 times: harbour main, quay main, quay «Paint the crane» (2)",
    ]);
    expect(mailLines([failed("main", { pr: false }), failed("main", { pr: false, repo: "guest/harbour" })])).toEqual([
      "🟡 Tests failed 2 times: example/harbour main, guest/harbour main",
    ]);
  });

  test("what does not fit is counted, and a long name is cut", () => {
    const [line] = mailLines([...times(2, "main", { pr: false }), ...Array.from({ length: 12 }, (_, k) => failed(`${k} ${"quay and crane ".repeat(9)}`))]);
    expect(line).toMatch(/^🟡 Tests failed 14 times in harbour: main \(2\), «0 quay [^»]*…», «1 quay [^»]*…» and 10 more$/);
    const title = "Read the tide table before the crane is moved to the other quay today";
    expect(mailLines([failed(title), failed(`${title}, too`)])).toEqual([`🟡 Tests failed 2 times in harbour: «${title}», «${title}, too»`]);
    // `digest` checks the length: some of these fill the line to its last place.
    for (let n = 20; n < 60; n++) mailLines(Array.from({ length: 9 }, (_, k) => failed(`${k}${"x".repeat(n)}`)));
    const [alone] = mailLines([failed("crane ".repeat(60))]);
    expect(alone).toEndWith("…»");
    expect(alone!.length).toBeGreaterThan(230);
  });

  test("titles that read alike once cut are one name with their sum, never one of them in full", () => {
    const long = `Read the tide table ${"before the crane is moved ".repeat(5)}`; // 150 characters
    const cut = (max: number) => `«${long.slice(0, max - 1).trimEnd()}…»`;
    expect(mailLines([failed(`${long}north`), failed(`${long}south`)])).toEqual([`🟡 Tests failed 2 times in harbour: ${cut(90)} (2)`]);
    expect(mailLines([...times(2, "Paint the crane"), ...times(2, `${long}north`), failed(`${long}south`)])).toEqual([
      `🟡 Tests failed 5 times in harbour: ${cut(60)} (3), «Paint the crane» (2)`,
    ]);
    // Another kind or another repository is another name.
    expect(mailLines([failed(`${long}north`), failed(`${long}south`, { pr: false }), failed("main", { pr: false })])).toEqual([
      `🟡 Tests failed 3 times in harbour: ${cut(60).slice(1, -1)}, main, ${cut(60)}`,
    ]);
    expect(mailLines([failed(`${long}north`), failed(`${long}south`, { repo: "example/quay" }), failed("main", { pr: false })])).toEqual([
      `🟡 Tests failed 3 times: harbour main, harbour ${cut(60)}, quay ${cut(60)}`,
    ]);
    const others = Array.from({ length: 4 }, (_, k) => times(2, `${k} ${long}`)).flat();
    expect(mailLines([...others, ...Array.from({ length: 3 }, (_, k) => failed(`${long}${k}`))])[0]).toMatch(/^🟡 Tests failed 11 times in harbour: «Read [^»]*…» \(3\), «0 [^»]*…» \(2\) and 6 more$/);
  });

  for (const [titles, names] of <[string[], string][]>[
    // Two names that make formatting together: then no name keeps its marks.
    [["*a", "a*"], "«a» (2)"],
    [["Allow *.ts files", "Allow .ts* files"], "«Allow .ts files» (2)"],
    [["*a", "b*"], "«a», «b»"],
    [["_a", "b_", "by_c"], "«a», «b», «by_c»"],
    [["a**b", "c~~d", "e`f", "c**d", "e~~f", "g`h"], "«c d» (2), «e f» (2), «a b», «g h»"],
    [["<Pill>a", "b</Pill>"], "«Pill a», «b /Pill»"],
    [['<Pill tone="a', 'b"/>c'], '«Pill tone="a», «b"/ c»'],
    [['<a href="x', 'y" >z', 'y">z'], '«y" z» (2), «a href="x»'],
    [["see <https://x:tide", "b>c"], "«see https://x:tide», «b c»"],
    // Two that do not: each stays as it is.
    [["*a", "b"], "«*a», «b»"],
    [["by_c", "2*3", "a__b", "c*d", "~5 crates"], "«by_c», «2*3», «a__b», «c*d», «~5 crates»"],
    [["https://example.com/b", "http<b></b>s://example.com/q"], "«example.com», «https://example.com/q»"],
  ]) test(`the text a name is counted by is the text on the line: ${titles.join(" and ")}`, () => {
    const { markdown, html } = digest(titles.map((t) => failed(t)));
    const line = `🟡 Tests failed ${titles.length} times in harbour: ${names}`;
    for (const text of [markdown, stripHtml(html), stripHtml(formatWebHtml(markdown!))]) expect(text).toEndWith(`\n${line}`);
  });

  test("a repository's name is cleaned with the names after it", () => {
    expect(mailLines(["fix_", "fix"].map((t) => failed(t, { pr: false, repo: "example/_harbour" })))).toEqual(["🟡 Tests failed 2 times in harbour: fix (2)"]);
    // Two repositories that then read alike are told apart by their owner.
    expect(mailLines([failed("fix_", { pr: false, repo: "example/_harbour" }), failed("fix", { pr: false, repo: "guest/harbour" })])).toEqual([
      "🟡 Tests failed 2 times: example/harbour fix, guest/harbour fix",
    ]);
  });

  for (const title of [
    "Close </Fold> early", 'Allow <img src="x"/> tag', "2**8 berths", "SELECT * FROM quay", "Berth 5 * 3 metres", "Fix __init__.py import", "Fiks på_land og sjø_vei",
  ]) test(`a title that makes no formatting reads as it was written: ${title}`, () =>
    expect(digest([failed(title)]).markdown).toEndWith(`\n🟡 Tests failed once in harbour: «${title}»`));

  test("two titles share what a repository's name leaves; one alone has all of it", () => {
    const shared = "Read the tide table before the crane is moved to the ";
    const [north, south] = ["north", "south"].map((q) => `${shared}${q} quay ${"and back again ".repeat(15)}`);
    for (const repo of [1, 15, 27, 36, 57, 95]) {
      const over = { repo: `example/${"h".repeat(repo)}` };
      const [line] = mailLines([failed(north!, over), failed(south!, over)]);
      const names = [...line!.matchAll(/«([^»]*)»/g)].map((m) => m[1]!);
      expect(line).not.toContain("more");
      expect(names.length).toBe(2);
      const room = Math.min(90, Math.floor((205 - repo) / 2)); // 35 for the other text on the line
      for (const name of names) expect(name.length).toBeWithin(room - 5, room + 1);
      expect(mailLines([failed(north!, over)])[0]!.length).toBeGreaterThan(235);
    }
  });

  test("two titles are cut to 20 characters, and no shorter, before one is left out", () => {
    const line = (repo: number) => mailLines(["a", "b"].map((c) => failed(c.repeat(30), { repo: `example/${c.repeat(repo)}` })))[0]!;
    expect(line(83)).toEndWith(` «${"a".repeat(19)}…», ${"b".repeat(83)} «${"b".repeat(19)}…»`);
    expect(line(84)).toEndWith(` «${"a".repeat(30)}» and 1 more`);
  });

  test("a cut never leaves half an emoji", () => {
    const ships = (n: number) => `«${"🚢".repeat(n)}…»`;
    expect(mailLines([failed("🚢".repeat(50)), failed("Tide")])[0]).toEndWith(`: ${ships(44)}, «Tide»`);
    expect(mailLines([failed("🚢".repeat(50)), failed("Tide"), failed("Quay")])[0]).toEndWith(`: ${ships(29)}, «Tide», «Quay»`);
  });

  test("three names may fill the line to its last character", () => {
    const [line] = mailLines(["a", "b", "c"].map((c) => failed(c.repeat(60), { repo: `example/${"h".repeat(21)}` })));
    expect(line).toEndWith(`«${"c".repeat(60)}»`);
    expect(line!.length).toBe(240);
  });

  test("a name that does not fit is skipped for one that does", () => {
    const long = "h".repeat(100);
    const over = { repo: `example/${long}` };
    const rows = [...times(3, "crane ".repeat(20), over), ...times(2, "quay ".repeat(20), over), failed("Tide", over)];
    expect(mailLines(rows)).toEqual([`🟡 Tests failed 6 times in ${long}: «${"crane ".repeat(10).slice(0, 59)}…» (3), «Tide» and 2 more`]);
  });

  test("with room for no name it is a whole sentence", () => {
    const over = (owner: string) => ({ repo: `${owner.repeat(39)}/${"h".repeat(100)}` });
    const long = "crane ".repeat(20);
    expect(mailLines([...times(2, long, over("a")), ...times(2, long, over("b"))])).toEqual(["🟡 Tests failed 4 times in 2 repositories"]);
    // Longer than GitHub allows: cut, so one name always has room.
    expect(mailLines([failed("main", { pr: false, repo: `example/${"h".repeat(300)}` })])).toEqual([`🟡 Tests failed once in ${"h".repeat(99)}…: main`]);
  });

  test("a long title is cut by how many titles there are, not runs or kinds", () => {
    const long = "crane ".repeat(60);
    const alone = mailLines(times(3, long))[0]!;
    expect(alone.length).toBeGreaterThan(235);
    expect(alone).toEndWith("…» (3)");
    const cut = `${long.slice(0, 89)}…`;
    expect(mailLines([...times(3, long), failed("Tide")])).toEqual([`🟡 Tests failed 4 times in harbour: «${cut}» (3), «Tide»`]);
    expect(mailLines([failed(long), failed(long, { pr: false })])).toEqual([`🟡 Tests failed 2 times in harbour: ${cut}, «${cut}»`]);
  });

  test("a title keeps its own dashes and brackets, and a workflow its attempt", () => {
    expect(mailLines([failed("Berth 7 - the crane (part 2)", { workflow: "ci, Attempt #2" }), failed("Berth 7 - the crane (part 2)", { workflow: "Nightly tests" })])).toEqual([
      "🟡 Tests failed 2 times in harbour: «Berth 7 - the crane (part 2)» (2)",
    ]);
  });

  test("a title that tries to be formatting is text, alone and together with the next", () => {
    expect(mailLines([failed("[win](https://example.com/a) **big** <b>`x`</b>")])).toEqual(["🟡 Tests failed once in harbour: «(win)(example.com) big x»"]);
    expect(mailLines([failed("*a"), failed("b*"), failed("<b></b>")])).toEqual(["🟡 Tests failed 3 times in harbour: «a», «b», «untitled»"]);
  });

  for (const [name, over] of <[string, Partial<DigestAlert>][]>[
    ["a deploy", { subject: "[example/harbour] Run failed: Deploy - main (a1b2c3d)" }],
    ["a deploy that tests too: Deploy to test", { subject: "[example/harbour] Run failed: Deploy to test - main (a1b2c3d)" }],
    ["a deploy that tests too: Test and deploy", { subject: "[example/harbour] Run failed: Test and deploy - main (a1b2c3d)" }],
    ["a deploy that tests too: Build, test and deploy to prod", { subject: "[example/harbour] Run failed: Build, test and deploy to prod - main (a1b2c3d)" }],
    ["a deploy that tests too: Test deployments", { subject: "[example/harbour] Run failed: Test deployments - main (a1b2c3d)" }],
    ["a workflow that only holds the letters", { subject: "[example/harbour] Run failed: Latest news - main (a1b2c3d)" }],
    ["a deploy whose branch is named for tests", { subject: "[example/harbour] Run failed: Deploy - tests - main (a1b2c3d)" }],
    ["a subject with more after it", { subject: "[example/harbour] Run failed: CI - main (a1b2c3d) again" }],
    ["a reply", { subject: "Re: [example/harbour] Run failed: CI - main (a1b2c3d)" }],
    ["another sender", { sender: "notifications@github.com <kim@example.com>" }],
    ["no sender", { sender: null }],
  ]) test(`stays an ordinary line: ${name}`, () => expect(mailLines([failed("main", { pr: false, body: "Fra: Crane Co", ...over })])).toEqual(["🟡 Crane Co"]));

  test("a test run counts whatever its branch or title says", () => {
    expect(mailLines([failed("main", { pr: false, workflow: "Undeployed tests" })])).toEqual(["🟡 Tests failed once in harbour: main"]);
    expect(mailLines([failed("main", { pr: false, workflow: "x2deploy tests" })])).toEqual(["🟡 Tests failed once in harbour: main"]);
    expect(mailLines([failed("deploy-fix", { pr: false }), failed("Deploy - the crane", { workflow: "Tests" })])).toEqual(["🟡 Tests failed 2 times in harbour: deploy-fix, «Deploy - the crane»"]);
  });

  test("the bare address is GitHub too", () => {
    expect(mailLines([failed("main", { pr: false, sender: "Notifications@GitHub.com" })])).toEqual(["🟡 Tests failed once in harbour: main"]);
  });
});

describe("buildAlertDigest: stories", () => {
  const tail = "Left out: 1 story you have had before";

  test("several posts are one line: the first one's, with their number; the others are repeats", () => {
    const [a, b, c, d] = [post(1, { score: 0.2 }), post(2, { score: 0.9 }), post(3, { score: 0.5 }), post(4, { score: 0.7 })];
    const { html, placements } = digest([a, b, c, d], { stories: [{ posts: [b, a, c], told: false }, { posts: [d], told: false }] });
    expect(html).toEndWith('<b>X</b>\n• <a href="https://example.com/p/2">Post 2</a> (3 posts)\n• <a href="https://example.com/p/4">Post 4</a>');
    expect(placements).toEqual(["repeat", "line", "repeat", "line"]);
  });

  test("a post that two watchers found is one post, however its link is written", () => {
    const [a, again, b] = [post(1, { score: 0.9 }), post(1, { headline: "In other words", url: "http://www.example.com/p/1/?utm_source=x" }), post(2)];
    expect(digest([a, again], { stories: [{ posts: [a, again], told: false }] }).html).toEndWith('<b>X</b>\n• <a href="https://example.com/p/1">Post 1</a>');
    expect(digest([a, again, b], { stories: [{ posts: [a, again, b], told: false }] }).html).toEndWith('Post 1</a> (2 posts)');
    expect(countPosts([post(3, { url: null }), post(4, { url: null })])).toBe(2);
  });

  test("a story told before is left out and counted once, on the last line", () => {
    const [a, b, c, d] = [post(1), post(2), post(3), post(4)];
    const stories = [{ posts: [a, b], told: true }, { posts: [c], told: false }, { posts: [d], told: true }];
    const { html, placements } = digest([a, b, c, d, row({ watcherType: "news", body: "Tide" })], { stories });
    expect(html).toEndWith("• Tide\n\nLeft out: 2 stories you have had before");
    expect(placements).toEqual(["repeat", "repeat", "line", "repeat", "line"]);
    expect(digest([a, c], { stories: [{ posts: [a], told: true }, stories[1]!] }).html).toEndWith(`\n\n${tail}`);
  });

  test("a link listed earlier today, in any group, is a story told before", () => {
    const [a, b] = [post(1), post(2)];
    const { html, placements } = digest([a, b], { listedUrls: new Set([a.url!]), stories: [{ posts: [a], told: false }, { posts: [b], told: false }] });
    expect(placements).toEqual(["repeat", "line"]);
    expect(html).toEndWith(tail);
  });

  for (const told of [false, true]) {
    test(`a link of any post of a story ${told ? "left out" : "told now"} is no line again in X or after it`, () => {
      const [a, b, c] = [post(1, { score: 0.9 }), post(2, { url: "https://example.com/p/2?utm_source=quay" }), post(3, { headline: null })];
      const again = [post(2, { headline: null, url: "https://www.example.com/p/2" }), post(2, { watcherType: "anthropic" })];
      const { html, placements } = digest([a, b, c, ...again], { stories: [{ posts: [a, b], told }] });
      expect(placements).toEqual([told ? "repeat" : "line", "repeat", "line", "repeat", "repeat"]);
      expect(html).not.toContain("Anthropic");
    });
  }

  test("a post without a headline takes no link from a story, and the lines keep their order", () => {
    const [bare, other, a, b] = [post(1, { headline: null, score: 0.9 }), post(3, { headline: null, score: 0.8 }), post(1, { score: 0.5 }), post(2)];
    const { html, placements } = digest([bare, other, a, b], { stories: [{ posts: [a, b], told: false }] });
    expect(placements).toEqual(["repeat", "line", "line", "repeat"]);
    expect(html).toMatch(/Boat posts, queued.*\n• <a href="https:\/\/example.com\/p\/1">Post 1<\/a> \(2 posts\)$/);
  });

  test("mail comes first: it keeps its line, and takes a story only by the best post's link", () => {
    const [a, b, c, d] = [post(1, { score: 0.9 }), post(2), post(3, { score: 0.8 }), post(4)];
    const mails = [row({ url: b.url, body: "Fra: Crane Co" }), row({ url: c.url, body: "Fra: Tide Co" })];
    const { html, placements } = digest([a, b, c, d, ...mails], { stories: [{ posts: [a, b], told: false }, { posts: [c, d], told: false }] });
    expect(placements).toEqual(["line", "repeat", "repeat", "repeat", "line", "line"]);
    expect(html).toContain("Crane Co");
    expect(digest([a, b, mails[0]!], { stories: [{ posts: [a, b], told: true }] }).placements).toEqual(["repeat", "repeat", "line"]);
  });

  test("«+N more» counts stories", () => {
    const posts = Array.from({ length: 14 }, (_, k) => post(k, { score: -k }));
    const stories = Array.from({ length: 7 }, (_, k) => ({ posts: [posts[k]!, posts[k + 7]!], told: false }));
    const { lines, count } = digest(posts, { stories });
    expect(lines.at(-1)).toBe("+2 more");
    expect(count).toEqual({ line: 5, more: 2, repeat: 7 });
  });

  test("only stories told before: nothing to send, and it says how many", () => {
    const [a, b] = [post(1), post(2)];
    const built = buildAlertDigest({ rows: [a, b], stories: [{ posts: [a, b], told: true }], listedUrls: new Set(), slotAt: SLOT, timeZone: "Europe/Oslo" });
    expect([built.markdown, built.toldBefore, built.placed.map((p) => p.placement)]).toEqual([null, 1, ["repeat", "repeat"]]);
  });

  test("a full message has room for the last line, and a story's number stays within its line", () => {
    const long = (k: number) => `${k} ${"quay and crane ".repeat(30)}`;
    let withTail = 0;
    for (let pad = 0; pad < 240; pad += 7) {
      const xs = Array.from({ length: 8 }, (_, k) => post(k, { headline: long(k) }));
      const { html, lines } = digest(
        [
          ...Array.from({ length: 9 }, () => row({ body: long(1) })), ...xs, row({ watcherType: "news", body: "a".repeat(pad) }),
          ...Array.from({ length: 6 }, (_, k) => post(k, { watcherType: "anthropic", url: `https://example.com/a/${k}`, headline: long(k) })),
        ],
        { stories: [{ posts: [xs[0]!], told: true }, { posts: xs.slice(1, 3), told: false }, ...xs.slice(3).map((x) => ({ posts: [x], told: false }))] },
      );
      expect(lines.some((l) => l.endsWith("…</a> (2 posts)"))).toBe(true);
      withTail += Number(html.endsWith(tail));
    }
    expect(withTail).toBe(35);
  });

  test("without stories, posts about one thing each keep their line, as before", () => {
    const { html } = digest([post(1, { headline: "The crane is up" }), post(2, { headline: "The crane is up!" })]);
    expect(html).toBe('<b>Alerts 13:00</b>\n\n𝕏 <b>X</b>\n• <a href="https://example.com/p/1">The crane is up</a>\n• <a href="https://example.com/p/2">The crane is up!</a>');
  });
});

describe("buildAlertDigest: line text", () => {
  const lineOf = (over: Partial<DigestAlert>) => digest([row(over)]).lines.at(-1)!;
  /** A text of the Other group, as it reads once rendered. */
  const read = (body: string) => stripHtml(lineOf({ watcherType: "news", body })).slice(2);

  for (const text of ["@dock_crew", "@_dock", "DOCK_WIKI", "a_b@example.com", "~5 %", "<3 min", "*.example.com", "/wiki/gardener?wiki=my_wiki", "a <b and c> d", "**", "R&D", "2*3"]) {
    test(`stays as written: ${text}`, () => {
      expect(read(`Berth ${text}`)).toBe(`Berth ${text}`);
      if (!text.startsWith("*")) expect(read(`${text} and ${text} too`)).toBe(`${text} and ${text} too`); // two stars are a pair
    });
  }

  for (const [raw, shown] of [
    ["see https://example.com/a_b for more", "see example.com for more"],
    ["[https://example.com/a](https://example.org/a)", "(example.com)(example.org)"],
    ["(https://example.com/a)(https://example.org/a).", "(example.com)(example.org)."],
    ["https://example.com/a,https://example.org/b|c", "example.com,example.org|c"],
    ["**https://example.com/_a_/b*c*d_**, HTTPS://Example.org/x", "example.com, example.org"],
    ["_see https://example.com/a_, ~~https://example.org/b~~", "see example.com, example.org"],
    ["at https://example.com/a_(b)_[c](d)/(e!", "at example.com!"],
    ["https://web.example.com/2020/https://example.org/a", "web.example.com"],
    ["https://, then http:// alone", "https://, then http:// alone"],
    ["one\r\ntwo\u2028three\x00four\uE000five", "one two three four five"],
    ["[moved] Port <crew@example.com>", "(moved) Port (crew@example.com)"],
    ["**Berth** _7_ *now* ~~old~~ ***both*** `a_b` ``c ` d``", "Berth 7 now old both a_b c ` d"],
    ["<*Pill*>one</Pill> <~~Verdict~~ value=\"yes\"/>two", "one two"],
    ["<ht**tps**://example.org/a>", "https://example.org/a"], // an address the web chat would link
    ["<b>big</b> <I>it</I> </code> <Pill>ok</Pill> <b>alone", "big it  ok <b>alone"],
    ["Fish &amp; chips &lt;3", "Fish & chips <3"],
  ] as const) {
    test(`reads: ${JSON.stringify(raw)}`, () => expect(read(raw)).toBe(shown));
  }

  test("a tag opened in one row does not reach the next", () => {
    const { html } = digest([row({ watcherType: "news", body: "a <b>b" }), row({ watcherType: "news", body: "c</b> d" })]);
    expect(html).toEndWith("• a &lt;b&gt;b\n• c d");
  });

  test("a mail is its summary without the leading mark, or its sender and subject", () => {
    expect(lineOf({ urgency: "high", body: "**Fra:** Harbour Office — **Berth** [moved]" })).toBe("🔴 Harbour Office — Berth (moved)");
    expect(lineOf({ urgency: "medium", body: "**From**: Crane Co — quote" })).toBe("🟡 Crane Co — quote");
    expect(lineOf({ body: "Fra: Crane Co" })).toBe("• Crane Co");
    expect(lineOf({ body: "Fragments: from the hold" })).toBe("• Fragments: from the hold");
    expect(lineOf({ body: "**Fra:** ", sender: "Crane <c@example.com>", subject: "Quote" })).toBe("• Crane (c@example.com) — Quote");
    expect(lineOf({ body: "", sender: null, subject: "Quote" })).toBe("• Quote");
  });

  test("a headline is the link's label, with no formatting in either renderer", () => {
    const over = { watcherType: "news", headline: "[New] **crane** _model_ `v2` https://example.org/x", url: "https://example.com/a_b_c?x=1&y=_2_" };
    expect(lineOf(over)).toBe('• <a href="https://example.com/a_b_c?x=1&amp;y=_2_">(New) crane model v2 example.org</a>');
    expect(formatWebHtml(digest([row(over)]).markdown!)).toContain('rel="noopener">(New) crane model v2 example.org</a>');
  });

  test("a link's target keeps its end: brackets, spaces and control characters are percent-encoded", () => {
    expect(lineOf({ watcherType: "x", headline: "Crane", url: "https://example.com/Crane_(ship) a\u2028b\x01`c`<d>[e]å" })).toBe(
      '• <a href="https://example.com/Crane_%28ship%29%20a%E2%80%A8b%01%60c%60%3Cd%3E[e]å">Crane</a>',
    );
  });

  test("an X or Anthropic row without a headline and link names its watcher and the time it was queued", () => {
    const over = { body: "**Today's posts**\n1. one\n2. two", queuedAt: Date.UTC(2026, 0, 15, 8, 5) };
    expect(lineOf({ watcherType: "x", watcherName: "Boat_posts", ...over })).toBe("• Boat_posts, queued 09:05");
    expect(lineOf({ watcherType: "anthropic", watcherName: "Lab **news**", ...over })).toBe("• Lab news, queued 09:05");
    expect(lineOf({ watcherType: "x", watcherName: "Boats", url: "https://example.com/p", ...over })).toBe('• <a href="https://example.com/p">Boats, queued 09:05</a>');
  });

  test("an unknown type is listed under Other, by its headline or its text", () => {
    expect(digest([row({ watcherType: "tide-gauge", body: "**High** water\r\nat [pier]\u2028> 3" })]).lines.slice(-2)).toEqual(["🔔 <b>Other</b>", "• High water at (pier) > 3"]);
    expect(lineOf({ watcherType: "tide-gauge", headline: "High", url: "https://example.com/t" })).toBe('• <a href="https://example.com/t">High</a>');
  });

  test("a row with no text left falls back to the watcher and the time", () => {
    for (const body of ["", " ** ", "\u200b", "<b></b>", "[]"]) expect(read(body)).toBe("Harbour mail, queued 12:00");
    expect(lineOf({ body: "", sender: " ", subject: "" })).toEndWith(", queued 12:00");
  });

  test("a cut never splits a surrogate pair, and makes no formatting", () => {
    for (const pad of [236, 237, 238]) {
      const line = read("a".repeat(pad) + "\u{1F6A2}".repeat(9));
      expect(line.isWellFormed()).toBe(true);
      expect(line).toMatch(/^a+(?:\u{1F6A2})*…$/u);
      expect(line.length).toBeGreaterThanOrEqual(237);
    }
    expect(read(`*${"a".repeat(235)}*bcd`)).toBe(`${"a".repeat(235)}…`);
    expect(read("a".repeat(238))).toBe("a".repeat(238));
    expect(read(`https://example.com/${"a".repeat(5000)} b`)).toBe("example.com…");
  });

  test.each([
    ["Docs: https://example.com/a—worth reading", "Docs: example.com—worth reading"],
    ["See https://example.com—worth reading", "See example.com—worth reading"],
    ["See https://example.com/a…more", "See example.com…more"],
    ["See https://example.com→next", "See example.com→next"],
    ...[..."–―−·•⇒»"].map((c) => [`See https://example.com${c}next`, `See example.com${c}next`] as const),
    ["See https://bücher.example:8080?q=1 now", "See xn--bcher-kva.example now"],
    ["See https://example.com/1939–1945 now", "See example.com now"],
    ["See https://example.com**bold** text", "See example.combold text"],
  ])("text joined to an address stays: %s", (raw, shown) => expect(read(raw)).toBe(shown));

  test("crafted text in every row does not hold up the process", () => {
    for (const body of [`&${"amp;".repeat(250)}lt;${"<b>".repeat(330)}`, `&${"amp;".repeat(250)}lt;${"<".repeat(990)}`, `${"</</".repeat(200)}${"b>b>".repeat(200)}`]) {
      const rows = ["email", "x", "anthropic", "news"].flatMap((watcherType) => Array.from({ length: 8 }, () => row({ watcherType, headline: body, body })));
      const started = performance.now();
      digest(rows);
      expect(performance.now() - started).toBeLessThan(500); // 1,600 ms before the cap, under 100 with it
    }
  });

  test("a long address does not cost the text after it", () => {
    expect(read(`Order https://example.com/${"a".repeat(650)} ships tomorrow`)).toBe("Order example.com ships tomorrow");
    expect(read(`Order https://example.com/${"a".repeat(1900)} ships tomorrow`)).toBe("Order example.com ships tomorrow");
  });

  test("a text cut only for its cost still ends in dots", () => {
    expect(read(`${"* ".repeat(290)}berth ${"* ".repeat(20)}`)).toEndWith("…");
  });

  test("a long run of punctuation takes no time", () => {
    const started = performance.now();
    for (const c of [".", "_", "(", "[", "]", "*_", "`", "<", "@", "~~", "<b>", "</b>", "https://a]"]) read(`see https://example.com/${c.repeat(100_000)}`);
    read(`see https://example.com/${".".repeat(100_000)}`);
    expect((performance.now() - started) / 14).toBeLessThan(200);
  });
});

describe("buildAlertDigest: random text", () => {
  /** What goes in, and what the named substitutions make of it. */
  const pieces: readonly (readonly [raw: string, read: string])[] = [
    ..."* ** *** _ __ ~ ~~ ` `` ( ) < > & # - + | ! . , > 1. <b> </b> <i> </i> <code> </code> <Pill> </Pill> … é 🚢 ax by_c D7".split(" ").map((c) => [c, c] as const),
    [" ", " "], ["\n", " "], ["\r\n", " "], ["\x00", " "], ["[", "("], ["]", ")"], ["&amp;", "&"], ["&lt;", "<"],
    ["<a@b.c>", "(a@b.c)"], [" https://example.com/a_b*c ", " example.com "], ["[https://a.no/x](https://b.no/y_z) ", "(a.no)(b.no) "],
  ];
  const tags = /<\/?(?:b|i|code|pill)>/gi;
  const drop = (t: string, re: RegExp): string => (t.replace(re, "") === t ? t : drop(t.replace(re, ""), re));
  /** What must survive: everything but whitespace, delimiters and tags. */
  const core = (t: string) => drop(t.replace(/[\s*_~`]/g, ""), tags);
  const shown = (md: string, render: (t: string) => string) => stripHtml(render(`• ${md}`)).slice(2);

  test("a line reads as its text, or loses only formatting characters", () => {
    let seed = 20_261_219;
    const next = (n: number) => ((seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0) >>> 8) % n;
    let exact = 0;
    for (let round = 0; round < 1500; round++) {
      const texts = Array.from({ length: 4 }, () => {
        const picked = Array.from({ length: 1 + next(round % 10 === 0 ? 150 : 14) }, () => pieces[next(pieces.length)]!);
        // Two letters first, so no line falls back to its watcher's name.
        return { raw: `ok ${picked.map((p) => p[0]).join("")}`, read: `ok ${picked.map((p) => p[1]).join("")}`.replace(/\s+/g, " ").trim() };
      });
      const { lines } = digest(texts.map((t, k) => row({ watcherType: "news", queuedAt: k, ...(k % 2 ? { headline: t.raw, url: "https://example.com/l" + k } : { body: t.raw }) })));
      for (const [k, t] of texts.entries()) {
        const line = stripHtml(lines[3 + k]!).slice(2);
        const cut = line.length > 200 && line.endsWith("…") && core(line) !== core(t.read);
        if (cut) expect(core(t.read)).toStartWith(core(line.slice(0, -1).replace(/<[^<>]*$/, "")));
        else expect(core(line)).toBe(core(t.read));
        if (t.read.length > 238 || /<\//.test(t.read) || /&(?:amp|lt);/.test(t.read)) continue;
        if (shown(t.read, formatWebHtml) !== t.read || shown(t.read, formatTelegramHtml) !== t.read) continue;
        expect(line).toBe(t.read); // nothing to take out, so nothing is
        exact++;
      }
    }
    expect(exact).toBeGreaterThan(1000);
  });
});
