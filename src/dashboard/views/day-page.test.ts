/** The day as HTML: what each part says, what is left out, and that nothing in it is read as markup. */
import { describe, expect, test } from "bun:test";
import type { Day, DaySave, DayStory } from "../../today/day.ts";
import { DASHBOARD_SECTIONS } from "./components/section-tabs.ts";
import { renderDayPage, type DayPlace } from "./day-page.ts";

const YEAR = new Date().getFullYear();
const empty = { fresh: [], told: [], anthropic: [], mails: [], failedRuns: 0 };
const day = (over: Partial<Day> = {}): Day => ({
  day: `${YEAR}-06-09`, today: false, recent: true, previous: `${YEAR}-06-08`, next: { day: `${YEAR}-06-10`, today: true }, timeZone: "Europe/Oslo",
  saves: { lead: null, also: [] }, news: empty, newsKeptDays: null, drafts: [], problems: 0, ...over,
});
const save = (title: string, over: Partial<DaySave> = {}): DaySave => ({
  title, text: "", relPath: `sources/${title}.md`, noPage: null, url: "https://www.youtube.com/watch?v=harbour_-01", savedAt: Date.parse(`${YEAR}-06-09T10:05:00Z`), slide: null, ...over,
});
const story = (headline: string, over: Partial<DayStory> = {}): DayStory => ({ headline, url: "https://x.com/ann/status/1", posts: 1, accounts: ["ann"], ...over });

const html = (over: Partial<Day>, place: DayPlace = { wiki: "harbour" }) => /<main[^]*<\/main>/.exec(renderDayPage(day(over), place))![0];
const text = (over: Partial<Day>) => html(over).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const hrefs = (h: string) => [...h.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);

test("the heading counts, and leaves out what is zero", () => {
  const sum = (over: Partial<Day>) => /<p class="day-sum">(.*)<\/p>/.exec(html(over))?.[1];
  const stories = (n: number) => Array.from({ length: n }, (_, i) => story(`s${i}`));
  expect(sum({ saves: { lead: save("a"), also: [save("b")] }, news: { ...empty, fresh: stories(12), told: stories(4) }, drafts: ["x", "y"] }))
    .toBe("You saved two things. X gave 12 new stories and 4 from earlier days. Two drafts wait for you.");
  expect(sum({ saves: { lead: null, also: [save("b")] }, news: { ...empty, told: stories(1) }, drafts: ["x"] })).toBe("You saved one thing. X gave 1 story from earlier days. One draft waits for you.");
  expect(sum({ news: { ...empty, fresh: stories(1) } })).toBe("X gave 1 new story.");
  expect(sum({})).toBeUndefined();
});

test("the day in words, and the days beside it, which keep the bot", () => {
  const h = html({}, { wiki: "harbour", bot: "quay" });
  const name = (d: number) => new Date(Date.UTC(YEAR, 5, d)).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }) + ` ${d} June`;
  expect(h).toContain(`<h1>${name(9)}</h1>`);
  expect(h).toContain(`<a rel="prev" href="/?day=${YEAR}-06-08&amp;bot=quay">← ${name(8)}</a>`);
  expect(h).toContain(`<a rel="next" href="/?day=${YEAR}-06-10&amp;bot=quay">Today so far →</a>`);
  const today = html({ today: true, next: null });
  expect(today).toContain(`<h1>${name(9)}, so far</h1>`);
  expect(today).not.toContain('rel="next"');
  expect(html({ day: "2024-02-29" })).toContain("<h1>Thursday 29 February 2024</h1>");
});

describe("what was saved", () => {
  const slide = { picture: "/api/frames/youtube/harbour_-01/754.jpg", second: 754, watch: "https://www.youtube.com/watch?v=harbour_-01&t=754s", headline: "Lifting plan" };
  test("the lead: its slide, its page, where it came from and when", () => {
    const h = html({ saves: { lead: save("Cranes & co", { slide, text: "They lift." }), also: [] } });
    expect(h).toContain('<a class="day-slide" href="https://www.youtube.com/watch?v=harbour_-01&amp;t=754s"><img src="/api/frames/youtube/harbour_-01/754.jpg" alt="Slide: Lifting plan"><span>Slide at 12:34</span></a>');
    expect(h).toContain('<h2><a href="/wiki?wiki=harbour&amp;relPath=sources%2FCranes%20%26%20co.md">Cranes &amp; co</a></h2>');
    expect(h).toContain('YouTube · saved 12:05 · <a href="https://www.youtube.com/watch?v=harbour_-01" aria-label="Source on YouTube">Source</a>');
    expect(h).not.toContain("Also saved");
  });
  test("a card without a page links to the source and says so; without a link it is only a name", () => {
    const h = html({ saves: { lead: save("Lead"), also: [save("Waits", { relPath: null, noPage: "waiting" }), save("Gone", { relPath: null, noPage: "gone", url: null })] } });
    expect(h).toContain('<h3><a href="https://www.youtube.com/watch?v=harbour_-01">Waits</a></h3>');
    expect(h).toContain("no wiki page yet");
    expect(h).toContain("<h3>Gone</h3>");
    expect(h).toContain("its wiki page cannot be read here");
  });
  test("a slide with no headline is named after the save", () => {
    expect(html({ saves: { lead: null, also: [save("Tides", { slide: { ...slide, headline: "" } })] } })).toContain('alt="Slide from Tides"');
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
  test("a short name on a docs page gets its place", () => {
    const named = (headline: string, url: string) => text({ news: { ...empty, anthropic: [{ headline, url }] } });
    expect(named("Overview", "https://docs.example.com/docs/en/build-with-claude/files/overview.md")).toContain("Docs page «Overview», under build-with-claude/files");
    expect(named("Overview", "https://docs.example.com/docs/en/overview")).not.toContain("Docs page");
    expect(named("Files get an overview", "https://docs.example.com/docs/en/files/overview")).not.toContain("Docs page");
    expect(named("Overview", "https://example.com/blog/files/overview")).not.toContain("Docs page");
  });
});

test("what waits: at most eight drafts by name, the mails, and one line for the failed test runs", () => {
  const drafts = Array.from({ length: 10 }, (_, i) => `Page ${i}`);
  const t = text({ drafts, news: { ...empty, mails: [{ sender: "Harbour Office", subject: "Berth 4" }], failedRuns: 1 } });
  expect(t).toContain("10 wiki drafts to say yes or no to. «Page 0», «Page 1», «Page 2», «Page 3», «Page 4», «Page 5», «Page 6», «Page 7» and 2 more. Open the drafts");
  expect(t).toContain("Harbour Office. Berth 4");
  expect(t).toContain("1 mail about failed test runs.");
  expect(hrefs(html({ drafts }))).toContain("/wiki/gardener");
});

test("muninn itself in one line", () => {
  expect(text({ problems: 0 })).toContain("Everything ran in the last 24 hours. Open the status page");
  expect(text({ problems: 1 })).toContain("1 thing needs a look now.");
  expect(text({ problems: 3 })).toContain("3 things need a look now.");
});

test("a part that could not be read says so, and a day with nothing too; an empty part is left out", () => {
  const nothing = "Nothing was saved or sent on this day.";
  expect(text({})).toContain(nothing);
  expect(html({}).match(/<h2>/g)).toHaveLength(1);
  expect(text({ saves: null, news: null, drafts: null, problems: null })).toMatch(
    /What was saved on this day could not be read\. .*The news and the mails of this day could not be read\. .*The drafts that wait could not be read\. .*The state of muninn could not be read\./,
  );
  expect(text({ news: null })).not.toContain("Nothing was");
  expect(text({ news: { ...empty, failedRuns: 1 } })).not.toContain("Nothing was");
  const old = text({ newsKeptDays: 90 });
  expect(old).toContain("Nothing was saved on this day.");
  expect(old).toContain("News is kept for 90 days.");
});

test("every value is text, never markup", () => {
  const bad = `<script>alert("1")</script>'`;
  const h = html({
    saves: { lead: save(bad, { text: bad, url: `https://example.com/"><script>`, slide: { picture: "/a", second: 1, watch: `https://example.com/"><script>`, headline: bad } }), also: [save(bad, { text: bad, slide: { picture: "/a", second: 1, watch: "https://example.com", headline: "" } })] },
    news: { fresh: [story(bad, { accounts: [bad], url: `https://example.com/"><script>` })], told: [story(bad)], anthropic: [{ headline: bad, url: null }], mails: [{ sender: bad, subject: bad }], failedRuns: 0 },
    drafts: [bad],
  }, { wiki: bad, bot: bad });
  expect(h).not.toContain("<script");
  expect(h.match(/<img[^>]*>/g)!.every((i) => /^<img src="[^"<]*" alt="[^"<]*"(?: loading="lazy")?>$/.test(i))).toBe(true);
  expect(hrefs(h).every((x) => !/[<>]/.test(x))).toBe(true);
});

test("an old bookmark to a section of the status page is sent on, any other is not", () => {
  const script = /<script>([^]*?)<\/script>/.exec(renderDayPage(day(), { wiki: "harbour" }))![1]!;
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
