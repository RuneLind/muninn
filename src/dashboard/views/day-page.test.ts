/** The day as HTML: what each part says, what is left out, and that nothing in it is read as markup. */
import { describe, expect, test } from "bun:test";
import type { Day, DayAlerts, DaySave, DayStory } from "../../today/day.ts";
import { DASHBOARD_SECTIONS } from "./components/section-tabs.ts";
import { renderDayPage, type DayPlace } from "./day-page.ts";

const YEAR = 2026;
const empty = { fresh: [], told: [], anthropic: [], compared: true };
const PLACE: DayPlace = { wiki: "harbour", owner: "quaybot" };
const quiet: DayAlerts = { urgent: [], mails: [], failedRuns: 0, others: [], unlisted: 0, heldUnread: false, sentUnread: false };
const alerts = (over: Partial<DayAlerts>) => ({ alerts: { ...quiet, ...over } });
const day = (over: Partial<Day> = {}): Day => ({
  day: `${YEAR}-06-09`, now: `${YEAR}-06-10`, today: false, previous: `${YEAR}-06-08`, next: { day: `${YEAR}-06-10`, today: true }, timeZone: "Europe/Oslo",
  saves: { lead: null, also: [] }, news: empty, newsKeptDays: null, alerts: quiet, drafts: [], failedRuns: 0, lateWatchers: 0, ...over,
});
const drafts = (...names: string[]) => names.map((name) => ({ name, drafts: 1 }));
const save = (title: string, over: Partial<DaySave> = {}): DaySave => ({
  title, text: "", relPath: `sources/${title}.md`, noPage: null, url: "https://www.youtube.com/watch?v=harbour_-01", savedAt: Date.parse(`${YEAR}-06-09T10:05:00Z`), slide: null, ...over,
});
const story = (headline: string, over: Partial<DayStory> = {}): DayStory => ({ headline, url: "https://x.com/ann/status/1", posts: 1, accounts: ["ann"], ...over });

const html = (over: Partial<Day>, place = PLACE) => /<main[^]*<\/main>/.exec(renderDayPage(day(over), place))![0];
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
    const mail = { sender: "Ann", text: "Berth 4" };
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
  const waits = (over: Partial<Day>) => [...(/<ul class="day-waits">([^]*?)<\/ul>/.exec(html(over))?.[1] ?? "").matchAll(/<li>([^]*?)<\/li>/g)].map((m) => m[1]!.replace(/<\/?bdi>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ (?=[.)])/g, "").trim());

  test("the urgent mails first, then the drafts, the other mails, other watchers and the failed test runs", () => {
    expect(waits({
      drafts: drafts("Page"),
      ...alerts({ urgent: [{ sender: "Harbour Office", text: "Storm" }], mails: [{ sender: "Ann", text: "Berth 4" }, { sender: "", text: "No name" }], others: [{ from: "Page check", text: "Two pages have no links." }], failedRuns: 3 }),
    })).toEqual(["Urgent. Harbour Office. Storm", "1 wiki draft to say yes or no to. «Page». Open the drafts", "Ann. Berth 4", "No name", "Page check. Two pages have no links.", "3 mails about failed test runs."]);
  });
  test("at most eight drafts by name, a name that stands twice once, and a link to the bot's own", () => {
    const many = [{ name: "Twice", drafts: 2 }, ...drafts(...Array.from({ length: 9 }, (_, i) => `Page ${i}`))];
    expect(waits({ drafts: many })).toEqual(["11 wiki drafts to say yes or no to. «Twice» (2 drafts), «Page 0», «Page 1», «Page 2», «Page 3», «Page 4», «Page 5», «Page 6» and 2 other pages. Open the drafts"]);
    expect(html({ drafts: many })).toContain('<br><a href="/wiki/gardener?bot=quaybot">Open the drafts</a>');
    expect(html({ drafts: many }, { ...PLACE, owner: "Quay & co" })).toContain('href="/wiki/gardener?bot=Quay%20%26%20co"');
  });
  test("a sender, a text and a draft's name each keep to themselves, whichever way they are written", () => {
    const rtl = "Quay \u202e4\u202c";
    const h = html({ drafts: [{ name: rtl, drafts: 2 }], ...alerts({ urgent: [{ sender: rtl, text: "Storm" }], mails: [{ sender: "Ann", text: rtl }, { sender: "", text: rtl }], others: [{ from: rtl, text: "Two pages" }] }) });
    expect(h).toContain(`<b class="day-urgent">Urgent.</b> <b><bdi>${rtl}</bdi>.</b> <bdi>Storm</bdi></li>`);
    expect(h).toContain(`<li><b><bdi>Ann</bdi>.</b> <bdi>${rtl}</bdi></li><li><bdi>${rtl}</bdi></li><li><b><bdi>${rtl}</bdi>.</b> <bdi>Two pages</bdi></li>`);
    expect(h).toContain(`«<bdi>${rtl}</bdi>» (2 drafts).`);
  });
  test("what could not be read is said, and the rest stands", () => {
    expect(waits({ drafts: null, ...alerts({ failedRuns: 1 }) })).toEqual(["The drafts that wait could not be read.", "1 mail about failed test runs."]);
    expect(waits(alerts({ heldUnread: true, urgent: [{ sender: "Ann", text: "Storm" }] }))).toEqual(["Some of the mails of this day could not be read.", "Urgent. Ann. Storm"]);
    expect(waits(alerts({ sentUnread: true }))).toEqual(["Some of the mails of this day could not be read."]);
    expect(waits(alerts({ heldUnread: true, sentUnread: true }))).toEqual(["The mails of this day could not be read."]);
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
  const h = html({
    saves: { lead: save(bad, { text: bad, url, slide }), also: [save(bad, { text: bad, slide })] },
    news: { fresh: [story(bad, { accounts: [bad], url })], told: [story(bad)], anthropic: [{ headline: bad, url: null }], compared: true },
    drafts: drafts(bad),
    ...alerts({ urgent: [{ sender: bad, text: bad }], mails: [{ sender: bad, text: bad }], others: [{ from: bad, text: bad }] }),
  }, { wiki: bad, owner: bad, bot: bad });
  expect(h).not.toContain("<script");
  expect(h.match(/<img[^>]*>/g)!.every((i) => /^<img src="[^"<]*" alt="[^"<]*"(?: loading="lazy")?>$/.test(i))).toBe(true);
  expect(hrefs(h).every((x) => !/[<>]/.test(x))).toBe(true);
});

test("an old bookmark to a section of the status page is sent on, any other is not", () => {
  const script = /<script>([^]*?)<\/script>/.exec(renderDayPage(day(), PLACE))![1]!;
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
