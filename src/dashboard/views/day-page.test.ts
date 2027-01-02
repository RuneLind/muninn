/** The day as HTML: what each part says, what is left out, and that nothing in it is read as markup. */
import { describe, expect, test } from "bun:test";
import type { CameToday, Day, DayAlerts, DaySave, DayShelf, DayStory } from "../../today/day.ts";
import { DASHBOARD_SECTIONS } from "./components/section-tabs.ts";
import { renderDayPage, type DayPlace } from "./day-page.ts";

const YEAR = 2026;
const empty = { fresh: [], told: [], anthropic: [], compared: true };
const PLACE: DayPlace = { wiki: "harbour", owner: "quaybot" };
const quiet: DayAlerts = { urgent: [], mails: [], failedRuns: 0, others: [], unlisted: 0, heldUnread: false, sentUnread: false, doneUnread: false };
const alerts = (over: Partial<DayAlerts>) => ({ alerts: { ...quiet, ...over } });
const day = (over: Partial<Day> = {}): Day => ({
  day: `${YEAR}-06-09`, now: `${YEAR}-06-10`, today: false, previous: `${YEAR}-06-08`, next: { day: `${YEAR}-06-10`, today: true }, timeZone: "Europe/Oslo",
  saves: { lead: null, also: [] }, news: empty, newsKeptDays: null, alerts: quiet, cameToday: null, drafts: [], failedRuns: 0, lateWatchers: 0, follows: null, needs: [], quiet: false, shelf: Promise.resolve(null), ...over,
});
const drafts = (...names: string[]) => names.map((name) => ({ name, drafts: 1 }));
const save = (title: string, over: Partial<DaySave> = {}): DaySave => ({
  title, text: "", relPath: `sources/${title}.md`, noPage: null, url: "https://www.youtube.com/watch?v=harbour_-01", savedAt: Date.parse(`${YEAR}-06-09T10:05:00Z`), slide: null, ...over,
});
const story = (headline: string, over: Partial<DayStory> = {}): DayStory => ({ headline, url: "https://x.com/ann/status/1", posts: 1, accounts: ["ann"], ...over });

const whole = (over: Partial<Day> = {}, place = PLACE, shelf: DayShelf | null = null) => {
  const { first, rest } = renderDayPage(day(over), place);
  return first + rest(shelf);
};
const html = (over: Partial<Day>, place = PLACE, shelf: DayShelf | null = null) => /<main[^]*<\/main>/.exec(whole(over, place, shelf))![0];
const text = (over: Partial<Day>) => html(over).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const hrefs = (h: string) => [...h.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);

test("the heading counts, and leaves out what is zero", () => {
  const sum = (over: Partial<Day>) => /<p class="day-sum">(.*)<\/p>/.exec(html(over))?.[1];
  const stories = (n: number) => Array.from({ length: n }, (_, i) => story(`s${i}`));
  expect(sum({ saves: { lead: save("a"), also: [save("b")] }, news: { ...empty, fresh: stories(12), told: stories(4) }, drafts: [{ name: "x", drafts: 2 }] }))
    .toBe("You saved two things. X gave 12 new stories and 4 from earlier days. Two drafts wait for you.");
  expect(sum({ saves: { lead: null, also: [save("b")] }, news: { ...empty, told: stories(1) }, drafts: drafts("x") })).toBe("You saved one thing. X gave 1 story from earlier days. One draft waits for you.");
  expect(sum({ news: { ...empty, fresh: stories(1) } })).toBe("X gave 1 new story.");
  expect(sum({})).toBeUndefined();
});

test("the day in words, and the days beside it, which keep the bot", () => {
  const h = html({}, { ...PLACE, bot: "quay" });
  const name = (d: number) => new Date(Date.UTC(YEAR, 5, d)).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }) + ` ${d} June`;
  expect(h).toContain(`<h1>${name(9)}</h1>`);
  expect(h).toContain(`<a rel="prev" href="/?day=${YEAR}-06-08&amp;bot=quay">← ${name(8)}</a>`);
  expect(h).toContain(`<a rel="next" href="/?day=${YEAR}-06-10&amp;bot=quay">Today so far →</a>`);
  const odd = html({}, { ...PLACE, bot: "Quay & co" });
  for (const d of ["08", "10"]) expect(odd).toContain(`href="/?day=${YEAR}-06-${d}&amp;bot=Quay%20%26%20co"`);
  expect(h).toContain('<nav class="day-links" aria-label="Other days">');
  const today = html({ today: true, next: null });
  expect(today).toContain(`<h1>${name(9)}, so far</h1>`);
  expect(today).not.toContain('rel="next"');
  // The year is told when it is not the owner's now, whatever this machine's clock says.
  const turn = html({ day: "2024-12-31", previous: "2024-12-30", next: { day: "2025-01-01", today: false }, now: "2025-01-01" });
  expect(turn).toContain("<h1>Tuesday 31 December 2024</h1>");
  expect(turn).toContain("← Monday 30 December 2024</a>");
  expect(turn).toContain(">Wednesday 1 January →</a>");
});

describe("what was saved", () => {
  const slide = { picture: "/api/frames/youtube/harbour_-01/754.jpg", second: 754, watch: "https://www.youtube.com/watch?v=harbour_-01&t=754s" };
  test("the lead: its slide, its page, where it came from and when", () => {
    const h = html({ saves: { lead: save("Cranes & co", { slide, text: "They lift." }), also: [] } });
    expect(h).toContain('<a class="day-slide" href="https://www.youtube.com/watch?v=harbour_-01&amp;t=754s"><img src="/api/frames/youtube/harbour_-01/754.jpg" alt="Slide at 12:34 from Cranes &amp; co"><span>Slide at 12:34</span></a>');
    expect(h).toContain('<h2><a href="/wiki?wiki=harbour&amp;relPath=sources%2FCranes%20%26%20co.md">Cranes &amp; co</a></h2>');
    expect(h).toContain('YouTube · saved 12:05 · <a href="https://www.youtube.com/watch?v=harbour_-01" aria-label="Source on YouTube">Source</a>');
    expect(h).not.toContain("Also saved");
  });
  test("a card without a page links to the source and says so; without a link it is only a name", () => {
    const h = html({ saves: { lead: save("Lead"), also: [save("Waits", { relPath: null, noPage: "waiting" }), save("Gone", { relPath: null, noPage: "gone", url: null })] } });
    const [, waits, gone] = h.split("<article>");
    expect(waits).toContain('<h3><a href="https://www.youtube.com/watch?v=harbour_-01">Waits</a></h3>');
    expect(waits).toContain("no wiki page yet");
    expect(gone).toContain("<h3>Gone</h3>");
    expect(gone).toContain("its wiki page cannot be read here");
  });
  test("the cards are «Also saved» only below a lead", () => {
    const above = (lead: DaySave | null) => /<h2>([^<]*)<\/h2>\s*<div class="day-cards">/.exec(html({ saves: { lead, also: [save("Tides")] } }))?.[1];
    expect([above(save("Lead")), above(null)]).toEqual(["Also saved", "Saved"]);
  });
  test("a card's slide is loaded when it is near, and has the same words", () => {
    expect(html({ saves: { lead: null, also: [save("Tides", { slide })] } })).toContain('title="Slide at 12:34"><img src="/api/frames/youtube/harbour_-01/754.jpg" alt="Slide at 12:34 from Tides" loading="lazy"></a>');
  });
  test("where it came from, also on a phone's address", () => {
    const from = (url: string) => /(\S+) · saved/.exec(text({ saves: { lead: save("Tides", { url }), also: [] } }))?.[1];
    expect(["https://m.youtube.com/watch?v=harbour_-01", "https://youtu.be/harbour_-01", "https://vimeo.com/1", "https://www.tiktok.com/@ann/video/1", "https://x.com/ann/status/1", "https://www.example.com/a"].map(from))
      .toEqual(["YouTube", "YouTube", "Vimeo", "TikTok", "X", "example.com"]);
  });
});

describe("the news", () => {
  test("ten stories, the rest and the told ones in folds", () => {
    const fresh = Array.from({ length: 12 }, (_, i) => story(`new ${i}`));
    const h = html({ news: { ...empty, fresh, told: [story("old", { posts: 3, accounts: ["ann", "bo"] })] } });
    const [open, more, told] = h.split("<details>");
    expect(open!.match(/<li>/g)).toHaveLength(10);
    expect(more).toStartWith("<summary>2 more new stories</summary>");
    expect(more!.match(/<li>/g)).toHaveLength(2);
    expect(told).toStartWith("<summary>1 story from earlier days</summary>");
    expect(told).toContain("<small>3 posts · @ann, @bo</small>");
  });
  test("ten things from Anthropic, and the rest in a fold", () => {
    const anthropic = Array.from({ length: 13 }, (_, i) => ({ headline: `post number ${i}`, url: null }));
    const [open, more] = html({ news: { ...empty, anthropic } }).split("<details>");
    expect(open!.match(/<li>/g)).toHaveLength(10);
    expect(more).toStartWith("<summary>3 more from Anthropic</summary>");
    expect(html({ news: { ...empty, anthropic: anthropic.slice(0, 10) } })).not.toContain("<details>");
  });
  test("it is said when the headlines were not compared", () => {
    expect(text({ news: { ...empty, fresh: [story("new")], compared: false } })).toContain("The headlines were not compared, so a story can stand twice here");
    expect(text({ news: { ...empty, fresh: [story("new")] } })).not.toContain("not compared");
  });
  test("how many alerts are not listed, and «more» only below news that is", () => {
    const line = (over: Partial<Day>) => /\d+ [a-z ]+ went out[^.]*\./.exec(text(over))?.[0];
    const mail = { sender: "Ann", text: "Berth 4", ref: "held:1" as const };
    expect(line(alerts({ unlisted: 14 }))).toBe("14 alerts went out on this day and are not listed here.");
    expect(line(alerts({ unlisted: 1 }))).toBe("1 alert went out on this day and is not listed here.");
    expect(line({})).toBeUndefined();
    for (const news of [{ fresh: [story("new")] }, { told: [story("old")] }, { anthropic: [{ headline: "post", url: null }] }])
      expect(line({ news: { ...empty, ...news }, ...alerts({ unlisted: 14 }) })).toBe("14 more alerts went out on this day and are not listed here.");
    for (const mails of [{ urgent: [mail] }, { mails: [mail] }, { failedRuns: 1 }])
      expect(line(alerts({ unlisted: 1, ...mails }))).toBe("1 alert went out on this day and is not listed here.");
  });
  test("one line when the alerts sent at once could not be read, and none beside news that could not", () => {
    const unread = "Other alerts of this day could not be read.";
    const said = text({ news: { ...empty, fresh: [story("new")] }, ...alerts({ sentUnread: true, unlisted: 2 }) });
    expect(said).toContain(unread);
    expect(said).not.toContain("went out");
    expect(text(alerts({ heldUnread: true }))).not.toContain(unread);
    const neither = text({ news: null, ...alerts({ heldUnread: true, sentUnread: true }) });
    expect(neither).toContain("The news of this day could not be read.");
    expect(neither).not.toContain(unread);
  });
  describe("a short name on a docs page", () => {
    const item = (headline: string, url: string | null) => /<li>(.*?)<\/li>/.exec(html({ news: { ...empty, anthropic: [{ headline, url }] } }))![1]!;
    const named = (path: string, headline = "Overview") => item(headline, `https://docs.example.com/${path}`).replace(/<[^>]+>/g, "");
    test.each([
      ["docs/en/build-with-claude/files.md", "build-with-claude/files"],
      ["docs/en/agents-and-tools/tool-use/overview.md?a=/b#c/d", "tool-use/overview"],
      ["docs/en/agents-and-tools/tool-use/web/files.md", "web/files"],
      ["docs/en/agents-and-tools/tool-use/", "agents-and-tools/tool-use"],
      ["docs/pt-BR/lamps", "lamps"],
      ["docs/EN/lamps.HTML", "lamps"],
      ["docs/files", "files"],
      ["docs/end/overview", "end/overview"],
      ["docs/en/tool-use/index.md", "tool-use"],
      ["docs/quay/INDEX.HTM", "quay"],
      ["docs/quay.md/lamps.mdx", "quay/lamps"],
      ["docs/files/index", "files"],
      ["docs/en//quay///lamps", "quay/lamps"],
      ["docs/quay/b%C3%A5t%20one", "quay/båt one"],
      ["docs/en/b%C3%A5t/%E0%A4%A", "båt/%E0%A4%A"],
      ["docs/quay/cranes/lift%2Flower", "cranes/lift/lower"],
    ])("gets its place: %s", (path, place) => expect(named(path)).toBe(`Docs page «Overview», ${place}`));
    test.each(["docs", "docs/", "docs/en", "docs/en/", "docs/en/index.html", "docs/index", "blog/files/overview", "blog?at=/docs/files", "blog#/docs/files"])("stands alone when nothing is left of it: %s", (path) => expect(named(path)).toBe("Overview"));
    test("stands alone without an address, and so does one of more than two words", () => {
      for (const url of [null, "", "files", "/docs/files", "https://", "https://example.com?at=/docs/files", "ftp://example.com/docs/files", "https://example.com/docs/en"]) expect(item("Overview", url)).toEndWith("<bdi>Overview</bdi>" + (url ? "</a>" : ""));
      expect(named("docs/en/quay/files", "Tool use")).toBe("Docs page «Tool use», quay/files");
      expect(named("docs/en/quay/files", "Files and lamps")).toBe("Files and lamps");
      expect(item("Overview", "http://example.com/docs/files")).toContain("Docs page «");
    });
    test("the name and the place keep to themselves, and are escaped once", () => {
      const rtl = "\u05d2\u05e9\u05e8 &<b>";
      expect(item(rtl, "https://docs.example.com/docs/quay/%E2%80%AE%3Ci%3E"))
        .toBe('<a href="https://docs.example.com/docs/quay/%E2%80%AE%3Ci%3E">Docs page «<bdi>\u05d2\u05e9\u05e8 &amp;&lt;b&gt;</bdi>», <bdi>quay/\u202e&lt;i&gt;</bdi></a>');
    });
  });
});

describe("what waits", () => {
  /** Its lines, and the small label between them as «# …». */
  const waits = (over: Partial<Day>, place = PLACE) => [...(/<h2>Waits for you<\/h2>([^]*?)<\/section>/.exec(html(over, place))?.[1] ?? "").matchAll(/<(li|h3)[^>]*>([^]*?)<\/\1>/g)].map((m) => (m[1] === "h3" ? "# " : "") + m[2]!.replace(/<button[^]*?<\/button>/, "").replace(/<\/?bdi>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ (?=[.,)])/g, "").trim());

  test("the urgent mails first, then the drafts, the other mails, other watchers and the failed test runs", () => {
    expect(waits({
      drafts: drafts("Page"),
      ...alerts({ urgent: [{ sender: "Harbour Office", text: "Storm", ref: "held:1" }], mails: [{ sender: "Ann", text: "Berth 4", ref: "held:1" }, { sender: "", text: "No name", ref: "held:1" }], others: [{ from: "Page check", text: "Two pages have no links.", ref: "held:1" }], failedRuns: 3 }),
    })).toEqual(["Urgent. Harbour Office. Storm", "1 wiki draft to say yes or no to. «Page». Open the drafts", "Ann. Berth 4", "No name", "Page check. Two pages have no links.", "3 mails about failed test runs."]);
  });
  describe("yesterday's page tells what waits from today", () => {
    const came = (over: Partial<CameToday>) => ({ cameToday: { urgent: 0, mails: 0, others: 0, ...over } });
    const ann = { sender: "Ann", text: "Storm", ref: "held:1" as const };
    const yesterday = { urgent: [ann], mails: [{ ...ann, text: "Berth 4" }], others: [{ from: "Page check", text: "Two pages.", ref: "held:2" as const }], failedRuns: 2 };
    const [urgent, mail, other, runs] = ["Urgent. Ann. Storm", "Ann. Berth 4", "Page check. Two pages.", "2 mails about failed test runs."];
    const draft = "1 wiki draft to say yes or no to. «Page». Open the drafts";
    const marks = "What you have marked as done could not be read, so it stands here too.";
    test.each<[string, Partial<CameToday>]>([
      ["2 urgent mails, 2 other mails and 1 alert from today.", { urgent: 2, mails: 2, others: 1 }],
      ["1 urgent mail and 1 other mail from today.", { urgent: 1, mails: 1 }],
      ["1 urgent mail and 2 alerts from today.", { urgent: 1, others: 2 }],
      ["1 urgent mail from today.", { urgent: 1 }],
      ["1 mail from today.", { mails: 1 }],
      ["3 mails and 1 alert from today.", { mails: 3, others: 1 }],
      ["1 alert from today.", { others: 1 }],
    ])("%s", (said, over) => expect(waits(came(over))).toEqual([said]));
    test("the whole line leads to today's page and keeps the bot, and only the urgent ones are marked", () => {
      expect(html(came({ urgent: 2, mails: 3 }), { ...PLACE, bot: "Quay & co" })).toContain(`<li><a href="/?day=${YEAR}-06-10&amp;bot=Quay%20%26%20co"><b class="day-urgent">2 urgent mails</b> and 3 other mails from today.</a></li>`);
      expect(html(came({ mails: 1 }))).toContain(`<li><a href="/?day=${YEAR}-06-10">1 mail from today.</a></li>`);
    });
    test("today's line and the drafts stand first, and what is of yesterday under its own label", () => {
      const today = came({ urgent: 1 });
      expect(waits({ ...today, drafts: drafts("Page"), ...alerts(yesterday) })).toEqual(["1 urgent mail from today.", draft, "# From yesterday", urgent, mail, other, runs]);
      expect(waits({ ...today, drafts: null, ...alerts({ failedRuns: 2 }) })).toEqual(["1 urgent mail from today.", "The drafts that wait could not be read.", "# From yesterday", runs]);
      expect(waits({ ...today, drafts: drafts("Page") })).toEqual(["1 urgent mail from today.", draft]);
    });
    test("nothing waits from today: the page as it is for a day asked for, and no section when nothing else waits", () => {
      for (const over of [{ drafts: drafts("Page"), ...alerts(yesterday) }, { drafts: null, ...alerts({ ...yesterday, doneUnread: true }) }]) expect(html({ ...over, ...came({}) })).toBe(html(over));
      for (const over of [came({}), { ...came({}), ...alerts({ doneUnread: true }) }]) expect(html(over)).not.toContain("Waits for you");
    });
    test("what could not be read is said once for both days", () => {
      const [some, all] = ["Some of the mails of yesterday and today could not be read.", "The mails of yesterday and today could not be read."];
      const both = { heldUnread: true, sentUnread: true, doneUnread: true };
      expect(waits({ ...came({ urgent: 1 }), ...alerts({ ...yesterday, sentUnread: true, doneUnread: true }) })).toEqual(["1 urgent mail from today.", some, marks, "# From yesterday", urgent, mail, other, runs]);
      expect(waits({ ...came({ mails: 2 }), ...alerts({ doneUnread: true }) })).toEqual(["2 mails from today.", marks]);
      expect(waits({ ...came({}), drafts: drafts("Page"), ...alerts({ heldUnread: true, urgent: [ann] }) })).toEqual([some, draft, "# From yesterday", urgent]);
      expect(waits({ ...came({}), ...alerts(both) })).toEqual([all]);
      // A bot with no default user: no line about today could stand.
      expect(waits({ cameToday: null, ...alerts(both) })).toEqual(["The mails of this day could not be read."]);
    });
  });
  test("at most eight drafts by name, a name that stands twice once, and a link to the bot's own", () => {
    const many = [{ name: "Twice", drafts: 2 }, ...drafts(...Array.from({ length: 9 }, (_, i) => `Page ${i}`))];
    expect(waits({ drafts: many })).toEqual(["11 wiki drafts to say yes or no to. «Twice» (2 drafts), «Page 0», «Page 1», «Page 2», «Page 3», «Page 4», «Page 5», «Page 6» and 2 other pages. Open the drafts"]);
    expect(html({ drafts: many })).toContain('<br><a href="/wiki/gardener?bot=quaybot">Open the drafts</a>');
    expect(html({ drafts: many }, { ...PLACE, owner: "Quay & co" })).toContain('href="/wiki/gardener?bot=Quay%20%26%20co"');
  });
  test("a sender, a text and a draft's name each keep to themselves, whichever way they are written", () => {
    const rtl = "Quay \u202e4\u202c";
    const h = html({ drafts: [{ name: rtl, drafts: 2 }], ...alerts({ urgent: [{ sender: rtl, text: "Storm", ref: "held:1" }], mails: [{ sender: "Ann", text: rtl, ref: "held:1" }, { sender: "", text: rtl, ref: "held:1" }], others: [{ from: rtl, text: "Two pages", ref: "held:1" }] }) });
    expect(h).toContain(`<b class="day-urgent">Urgent.</b> <b><bdi>${rtl}</bdi>.</b> <bdi>Storm</bdi></span>`);
    for (const row of [`<b><bdi>Ann</bdi>.</b> <bdi>${rtl}</bdi>`, `<bdi>${rtl}</bdi>`, `<b><bdi>${rtl}</bdi>.</b> <bdi>Two pages</bdi>`]) expect(h).toContain(`<span id="held:1">${row}</span>`);
    expect(h).toContain(`«<bdi>${rtl}</bdi>» (2\u00a0drafts).`);
  });
  test("each mail and alert has its own Done, named by its text; the drafts, the counts and what could not be read have none", () => {
    const h = html({
      drafts: drafts("Page"),
      ...alerts({ sentUnread: true, failedRuns: 1, urgent: [{ sender: "Ann", text: "Storm", ref: "sent:m1:0" }], mails: [{ sender: "Bo", text: "Berth 4", ref: "held:7" }], others: [{ from: "Page check", text: "Two pages", ref: "held:8" }] }),
    });
    expect([...h.matchAll(/<span id="([^"]+)">[^]*?<button type="button" class="day-done" data-ref="([^"]+)" aria-describedby="([^"]+)">Done<\/button>/g)].map((m) => m.slice(1))).toEqual(["sent:m1:0", "held:7", "held:8"].map((r) => [r, r, r]));
    expect(h.match(/<button/g)).toHaveLength(3);
  });
  test("what could not be read is said, and the rest stands", () => {
    expect(waits({ drafts: null, ...alerts({ failedRuns: 1 }) })).toEqual(["The drafts that wait could not be read.", "1 mail about failed test runs."]);
    expect(waits(alerts({ heldUnread: true, urgent: [{ sender: "Ann", text: "Storm", ref: "held:1" }] }))).toEqual(["Some of the mails of this day could not be read.", "Urgent. Ann. Storm"]);
    expect(waits(alerts({ sentUnread: true }))).toEqual(["Some of the mails of this day could not be read."]);
    expect(waits(alerts({ heldUnread: true, sentUnread: true }))).toEqual(["The mails of this day could not be read."]);
    // Only where a mail or an alert stands that could have been marked.
    expect(waits(alerts({ doneUnread: true, mails: [{ sender: "Ann", text: "Berth 4", ref: "held:1" }] }))).toEqual(["What you have marked as done could not be read, so it stands here too.", "Ann. Berth 4"]);
    const one = { sender: "Ann", text: "Berth 4", ref: "held:1" as const };
    for (const only of [{ urgent: [one] }, { others: [{ ...one, from: "Page check" }] }]) expect(waits(alerts({ doneUnread: true, ...only }))).toHaveLength(2);
    expect(waits(alerts({ doneUnread: true, failedRuns: 1 }))).toEqual(["1 mail about failed test runs."]);
  });
});

test("muninn itself: the failed runs, and a line only when a watcher is late; each can be unread alone", () => {
  const itself = (over: Partial<Day>) => text(over).split("muninn itself ")[1]!.replace(" </main>", "").trim();
  expect(itself({})).toBe("No run failed in the last 24 hours. Open the traces");
  expect(itself({ failedRuns: 1 })).toBe("1 run failed in the last 24 hours. Open the traces");
  expect(itself({ failedRuns: 3, lateWatchers: 1 })).toBe("3 runs failed in the last 24 hours. Open the traces One watcher is late. Open the watchers");
  expect(itself({ lateWatchers: 2 })).toContain("Two watchers are late.");
  expect(itself({ failedRuns: null, lateWatchers: 2 })).toBe("The failed runs could not be counted. Open the traces Two watchers are late. Open the watchers");
  expect(itself({ failedRuns: 3, lateWatchers: null })).toBe("3 runs failed in the last 24 hours. Open the traces Whether a watcher is late could not be read.");
  expect(hrefs(html({ lateWatchers: 1 }))).toEqual(expect.arrayContaining(["/traces", "/status#schedules-watchers"]));
});

describe("beside the day", () => {
  const older = (over: Partial<DayShelf> = {}): DayShelf => ({ title: "Cranes", text: "They lift.", relPath: "sources/Cranes.md", saved: `${YEAR}-02-12`, slide: null, because: null, ...over });
  const slide = { picture: "/api/frames/youtube/harbour_-01/754.jpg", second: 754, watch: "https://www.youtube.com/watch?v=harbour_-01&t=754s" };
  const theme = { id: "tides", name: "Tides", week: 4, normal: 2, isNew: false };
  const upTo = (day: string, ...themes: (typeof theme)[]) => ({ follows: { upTo: day, themes } });
  const follows = (...themes: (typeof theme)[]) => upTo(`${YEAR}-06-08`, ...themes);
  const lead = { lead: save("Lead"), also: [save("Tides")] };
  const withAll: Partial<Day> = {
    saves: lead, news: { ...empty, fresh: [story("new")] }, ...alerts({ urgent: [{ sender: "Ann", text: "Storm", ref: "held:1" }] }),
    ...follows(theme), needs: [{ title: "Tides differ", to: { theme: "tides" }, sources: 4 }],
  };
  const headings = (h: string) => [...h.matchAll(/<h2>([^]*?)<\/h2>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));

  test("the parts in order: the day in the main column, the rest beside it", () => {
    const [main, beside] = html(withAll, PLACE, older()).split('<aside class="day-beside">');
    expect(headings(main!)).toEqual(["Lead", "Also saved", "From X"]);
    expect(headings(beside!)).toEqual(["Waits for you", "What you follow", "From the shelf", "Where the wiki needs you", "muninn itself"]);
  });
  test("nothing waits for the shelf but what stands below it", () => {
    const { first, rest } = renderDayPage(day(withAll), PLACE);
    expect(headings(first)).toEqual(["Lead", "Also saved", "From X", "Waits for you", "What you follow"]);
    expect(headings(rest(null))).toEqual(["Where the wiki needs you", "muninn itself"]);
  });
  test("the script for the arrow keys stands right after the links it presses, before anything waits", () => {
    for (const quiet of [false, true]) {
      const { first, rest } = renderDayPage(day({ quiet }), PLACE);
      expect(first).toMatch(/rel="next"[^]*?<\/nav>\s*<\/div>\s*<script>[^<]*ArrowLeft/);
      expect(first.match(/ArrowLeft/g)).toHaveLength(1);
      expect(rest(older())).not.toContain("<script");
    }
  });
  test("on a quiet day the shelf leads: only the heading goes before it, and nothing is said twice", () => {
    const { first, rest } = renderDayPage(day({ quiet: true, news: { ...empty, fresh: [story("new")] } }), PLACE);
    expect(first).toContain("<h1>");
    expect(first).not.toContain("<h2>");
    const led = rest(older({ because: "Cranes & co", slide }));
    expect(headings(led)).toEqual(["Cranes", "From X", "muninn itself"]);
    expect(led).toContain('<h2><a href="/wiki?wiki=harbour&amp;relPath=sources%2FCranes.md">Cranes</a></h2>');
    expect(led).toContain("Picked because of this day's news: <bdi>Cranes &amp; co</bdi></p>");
    expect(led).not.toContain("Nothing was saved");
    expect(rest(null)).toContain("Nothing was saved on this day.");
    expect(rest(null)).not.toContain("quiet day");
    const waits = html({ quiet: true, saves: { lead: null, also: [save("Waits", { relPath: null, noPage: "waiting" })] } }, PLACE, older({ because: "new" }));
    expect(headings(waits)).toEqual(["Cranes", "Saved", "muninn itself"]);
  });
  describe("why a page from the shelf leads", () => {
    const waiting = { lead: null, also: [save("Waits", { relPath: null, noPage: "waiting" })] };
    const none = { lead: null, also: [] };
    const said = (over: Partial<Day>, shelf: Partial<DayShelf>) =>
      /<section class="day-lead[^]*?<\/section>/.exec(html({ quiet: true, ...over }, PLACE, older(shelf)))![0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const quietDay = "A quiet day, so one from the shelf · saved 12 February Cranes They lift.";
    const saved = "One from the shelf · saved 12 February Cranes They lift.";
    test.each<[string, Partial<Day>, Partial<DayShelf>, string]>([
      ["nothing saved", { saves: none }, { because: "Fog & co" }, `${quietDay} Picked because of this day's news: Fog &amp; co`],
      ["nothing saved, with a slide", { saves: none }, { because: "Fog", slide }, `Slide at 12:34 ${quietDay} Picked because of this day's news: Fog`],
      ["nothing saved today", { saves: none, today: true, next: null }, { because: "Fog" }, `${quietDay} Picked because of today's news: Fog`],
      ["nothing saved, and no headline", { saves: none }, {}, quietDay],
      ["every save waits for its page", { saves: waiting }, { because: "Fog" }, `${saved} Picked because of this day's news: Fog`],
      ["every save waits, with a slide", { saves: waiting }, { because: "Fog", slide }, `Slide at 12:34 ${saved} Picked because of this day's news: Fog`],
      ["every save of today waits", { saves: waiting, today: true, next: null }, { because: "Fog" }, `${saved} Picked because of today's news: Fog`],
      ["every save waits, and no headline", { saves: waiting }, {}, saved],
    ])("%s", (_, over, shelf, words) => expect(said(over, shelf)).toBe(words));
  });
  test("the shelf: when it was saved, with the year when it is another, its slide, its title and its first sentences", () => {
    const said = (shelf: DayShelf, over: Partial<Day> = {}) => /<h2>From the shelf<\/h2>([^]*?)<\/section>/.exec(html({ saves: lead, ...over }, PLACE, shelf))![1]!;
    expect(said(older({ slide }))).toContain('<img src="/api/frames/youtube/harbour_-01/754.jpg" alt="Slide at 12:34 from Cranes" loading="lazy">');
    expect(said(older())).toContain('<h3><a href="/wiki?wiki=harbour&amp;relPath=sources%2FCranes.md">Cranes</a></h3>');
    expect(said(older())).toContain("<p>They lift.</p>");
    expect(said(older({ saved: `${YEAR - 1}-12-01` }))).toContain(`Saved 1 December ${YEAR - 1}.`);
    // The same on every day, with a slide and without.
    for (const over of [{}, { today: true, next: null }])
      for (const shelf of [older(), older({ slide })]) expect(said(shelf, over)).toContain('<p class="day-meta">Saved 12 February. An older page close to the one at the top.</p>');
    expect(html({ saves: lead })).not.toContain("From the shelf");
  });
  test("what the owner follows: the number, and a bar with a mark at a normal week", () => {
    const h = html(follows(theme, { id: "lamps", name: "Lamps", week: 1, normal: 5, isNew: false }, { id: "a b", name: "New", week: 2, normal: 0, isNew: true }, { id: "nets", name: "Nets", week: 1, normal: 0, isNew: false }));
    const rows = [.../<ul class="day-follows">([^]*?)<\/ul>/.exec(h)![1]!.matchAll(/<li>([^]*?)<\/li>/g)].map((m) => m[1]!);
    expect(rows.map((x) => x.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())).toEqual(["Tides 4", "Lamps 1", "New (new) 2", "Nets 1"]);
    expect(rows.map((x) => [/<i style="width: ([^"]*)"/.exec(x)?.[1], /<u style="left: ([^"]*)"/.exec(x)?.[1], /aria-label="([^"]*)"/.exec(x)?.[1]])).toEqual([
      ["80.0%", "40.0%", "A normal week has 2 new pages."], ["20.0%", "100.0%", "A normal week has 5 new pages."], ["40.0%", undefined, "There is no normal week to compare with."], ["20.0%", undefined, "There is no normal week to compare with."],
    ]);
    expect(rows[2]).toContain('<a href="/wiki?wiki=harbour&amp;effort=a%20b">New</a> (new)');
    expect(html(follows({ ...theme, week: 0, normal: 0.25 }))).toContain('width: 0.0%"></i><u style="left: 25.0%"');
    for (const [normal, words] of [[2.345, "2.3 new pages"], [1.04, "1 new page"]] as const) expect(html(follows({ ...theme, normal }))).toContain(`aria-label="A normal week has ${words}."`);
  });
  test("the last day of the week by its name on every day, with the year when it is not the owner's now", () => {
    const said = (over: Partial<Day>) => /<h2>What you follow<\/h2>\s*<p class="day-meta">([^<]*)<\/p>/.exec(html(over))?.[1];
    const line = (day: string) => `New pages in the 7 days up to ${day}. The mark is a normal week for that theme.`;
    expect(said(follows(theme))).toBe(line("8 June"));
    expect(said({ today: true, next: null, ...follows(theme) })).toBe(line("8 June"));
    expect(said({ now: `${YEAR + 1}-01-01`, ...upTo(`${YEAR}-12-31`, theme) })).toBe(line(`31 December ${YEAR}`));
  });
  test("where the wiki needs the owner: a link to the theme, or else to a page, and how many sources", () => {
    const needs = [{ title: "Tides differ", to: { theme: "a b" }, sources: 4 }, { title: "No page for lamps", to: { relPath: "sources/Lamps.md" }, sources: 1 }, { title: "Old", to: { relPath: "a.md" }, sources: 0 }];
    const h = html({ needs, ...follows({ ...theme, id: "a b" }) });
    expect(/needs you<\/h2>\s*<ul>([^]*?)<\/ul>/.exec(h)![1]).toBe('<li><a href="/wiki?wiki=harbour&amp;effort=a%20b">Tides differ</a> · 4\u00a0sources</li><li><a href="/wiki?wiki=harbour&amp;relPath=sources%2FLamps.md">No page for lamps</a> · 1\u00a0source</li><li><a href="/wiki?wiki=harbour&amp;relPath=a.md">Old</a></li>');
    // The same address as in «What you follow».
    expect(hrefs(h).filter((x) => x.includes("effort="))).toEqual(Array(2).fill("/wiki?wiki=harbour&amp;effort=a%20b"));
    expect(html({})).not.toContain("needs you");
    expect(html({})).not.toContain("What you follow");
  });
});

test("a part that could not be read says so, a day with no save too, and an empty part is left out", () => {
  expect(text({})).toContain("Nothing was saved on this day.");
  expect(html({}).match(/<h2>/g)).toHaveLength(1);
  const unread = text({ saves: null, news: null });
  expect(unread).toMatch(/What was saved on this day could not be read\. .*The news of this day could not be read\./);
  expect(unread).not.toContain("Nothing was");
  const old = text({ newsKeptDays: 90, ...alerts({ unlisted: 2 }) });
  expect(old).toContain("Nothing was saved on this day. News is kept for 90 days. 2 alerts went out");
});

test("every value is text, never markup", () => {
  const bad = `<script>alert("1")</script>'`;
  const url = `https://example.com/"><script>`;
  const slide = { picture: url, second: 1, watch: url };
  const shelf = { title: bad, text: bad, relPath: bad, saved: `${YEAR}-02-12`, slide, because: bad };
  const h = html({
    saves: { lead: save(bad, { text: bad, url, slide }), also: [save(bad, { text: bad, slide })] },
    news: { fresh: [story(bad, { accounts: [bad], url })], told: [story(bad)], anthropic: [{ headline: bad, url: null }], compared: true },
    drafts: drafts(bad),
    ...alerts({ urgent: [{ sender: bad, text: bad, ref: "held:1" }], mails: [{ sender: bad, text: bad, ref: "held:1" }], others: [{ from: bad, text: bad, ref: "held:1" }] }),
    follows: { upTo: `${YEAR}-06-08`, themes: [{ id: bad, name: bad, week: 1, normal: 1, isNew: true }] }, needs: [{ title: bad, to: { theme: bad }, sources: 1 }, { title: bad, to: { relPath: bad }, sources: 1 }],
  }, { wiki: bad, owner: bad, bot: bad }, shelf);
  const quietDay = html({ quiet: true }, { wiki: bad, owner: bad }, shelf);
  // The page's own one, in each of the two.
  expect((h + quietDay).match(/<script/g)).toHaveLength(2);
  expect((h + quietDay).match(/<img[^>]*>/g)!.every((i) => /^<img src="[^"<]*" alt="[^"<]*"(?: loading="lazy")?>$/.test(i))).toBe(true);
  expect(hrefs(h + quietDay).every((x) => !/[<>]/.test(x))).toBe(true);
});

test("an old bookmark to a section of the status page is sent on, any other is not", () => {
  const script = /<script>([^]*?)<\/script>/.exec(whole())![1]!;
  const sentTo = (hash: string) => {
    const to: string[] = [];
    new Function("location", "addEventListener", script)({ hash, replace: (url: string) => to.push(url) }, () => {});
    return to;
  };
  expect(DASHBOARD_SECTIONS).toContain("schedules-watchers");
  for (const name of DASHBOARD_SECTIONS) expect(sentTo(`#${name}`)).toEqual([`/status#${name}`]);
  expect(sentTo("")).toEqual([]);
  expect(sentTo("#harbour")).toEqual([]);
});
