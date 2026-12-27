/** Which posts are one story, on invented headlines with hand-made vectors. No database, no model. */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { SHUTDOWN_TICK_WAIT_MS } from "../scheduler/runner.ts";
import type { DigestAlert } from "./alert-digest.ts";
import { COMPARE_LIMIT_MS, findStories, type EarlierLine, type Embed } from "./digest-stories.ts";

const post = (id: number, headline: string | null, over: Partial<DigestAlert> = {}): DigestAlert => ({
  id, claimedAt: 0, watcherType: "x", watcherName: "Boat posts", sender: null, subject: null, headline,
  url: `https://example.com/p/${id}`, score: null, urgency: "low", body: "", queuedAt: id, ...over,
});
/** A unit vector whose dot product with "up" is `n`. */
const at = (n: number) => [n, Math.sqrt(1 - n * n), 0];
const embedOf = (vectors: Record<string, number[]>): Embed => async (text) => vectors[text] ?? [0, 0, 1];
const ids = async (rows: DigestAlert[], earlier: EarlierLine[], embed: Embed) =>
  (await findStories(rows, earlier, embed)).stories.map((s) => [s.posts.map((p) => p.id).sort(), s.told]);

describe("posts of one digest", () => {
  test("are one story at 0.72, not at 0.719", async () => {
    const rows = [post(1, "up"), post(2, "lift")];
    expect(await ids(rows, [], embedOf({ up: at(1), lift: at(0.72) }))).toEqual([[[1, 2], false]]);
    expect(await ids(rows, [], embedOf({ up: at(1), lift: at(0.719) }))).toEqual([[[1], false], [[2], false]]);
  });

  test("a chain of half-alike posts stays apart: every pair must reach 0.68", async () => {
    const rows = [post(1, "a"), post(2, "b"), post(3, "c")];
    /** `b` between the two others: 0.75 to `a`, 0.73 to `c`, and `a` to `c` as given. */
    const chain = (ac: number) => {
      const y = Math.sqrt(1 - 0.75 ** 2), cy = (0.73 - 0.75 * ac) / y;
      return embedOf({ a: [1, 0, 0], b: [0.75, y, 0], c: [ac, cy, Math.sqrt(1 - ac * ac - cy * cy)] });
    };
    expect(await ids(rows, [], chain(0.67))).toEqual([[[1, 2], false], [[3], false]]);
    expect(await ids(rows, [], chain(0.69))).toEqual([[[1, 2, 3], false]]);
  });

  test("the most alike are joined first", async () => {
    const vectors = embedOf({ a: at(1), b: at(0.73), c: at(0.9) }); // `a` and `c` are the closest pair, and `b` is not near enough to join them
    const other: Embed = async (t) => (t === "b" ? [0.73, -Math.sqrt(1 - 0.73 ** 2), 0] : vectors(t));
    expect(await ids([post(1, "a"), post(2, "b"), post(3, "c")], [], other)).toEqual([[[1, 3], false], [[2], false]]);
  });

  test("the same link is the same story in other words, and wins over an alike headline", async () => {
    const link = { url: "http://www.example.com/p/1/?utm_source=x" };
    expect(await ids([post(1, "up"), post(2, "down", link)], [], embedOf({}))).toEqual([[[1, 2], false]]);
    const vectors = embedOf({ up: [1.00001, 0, 0], "up again": [1, 0, 0], down: at(0) }); // rounding can give more than 1
    expect(await ids([post(1, "up"), post(2, "down", link), post(3, "up again")], [], vectors)).toEqual([[[1, 2], false], [[3], false]]);
  });
});

describe("a story told before", () => {
  test("by an earlier line alike at 0.72, or with its link, through any of its posts", async () => {
    const vectors = embedOf({ up: at(1), lift: at(0.72), "lift less": at(0.719) });
    expect(await ids([post(1, "up")], [{ headline: "lift", url: "https://example.com/old" }], vectors)).toEqual([[[1], true]]);
    expect(await ids([post(1, "up")], [{ headline: "lift less", url: "https://example.com/old" }], vectors)).toEqual([[[1], false]]);
    expect(await ids([post(1, "other"), post(2, "up")], [{ headline: null, url: "https://example.com/p/2#top" }], vectors)).toEqual([[[1], false], [[2], true]]);
    expect(await ids([post(1, "up"), post(2, "lift")], [{ headline: "words", url: "https://example.com/p/2" }], vectors)).toEqual([[[1, 2], true]]);
  });
});

describe("a new version is a new story, however alike the words are", () => {
  /** Every headline is alike, so only what they name can tell them apart. */
  const same: Embed = async () => [1];
  const after = async (line: string, headline: string) => !(await findStories([post(1, headline)], [{ headline: line, url: "https://example.com/old" }], same)).stories[0]!.told;

  for (const [line, headline, isNew] of <[string, string, boolean][]>[
    ["Harbour 6.4 is out", "Harbour 6.5 is out", true],
    ["Harbour 6.4 is out", "Harbour 6.5 is out and beats Harbour 6.4", true],
    ["Harbour 6.5 beats Harbour 6.4", "Harbour 6.5 is out", false],
    // An older one counts too, because that hides least.
    ["Harbour 6.5 is out", "Harbour 6.5 is out and beats Harbour 6.4", true],
    ["Harbour 6 is out", "Harbour 6.5 is out", true],
    ["Harbour 2.1.357 mends the ropes", "Harbour v2.1.358 mends the ropes", true],
    ["HARBOUR-6.4 is out", "Harbour 6.5 is out", true],
    ["HARBOUR-6.4 is out", "Harbour 6.4 is out", false],
    ["kvay6.4 is out", "kvay6.5 is out", true],
    ["iQuay 6.4 is out", "iQuay 6.5 is out", true],
    ["Ørn 6.4 is out", "Ørn 6.5 is out", true],
    ["harbour-6.4 is out", "harbour-6.5 is out", true],
    ["Harbour 6.4 is out", "Harbour V6.5 is out", true],
    // Also after a word in small letters when the number is written like a version.
    ["quay/skills v1.2 is out", "quay/skills v1.3 is out", true],
    ["Harbour version 2.1.357 mends the ropes", "Harbour version 2.1.358 mends the ropes", true],
    ["Harbour\u20106.4 is out", "Harbour\u20116.5 is out", true],
    ["Harbour\u00a06.4 is out", "Harbour\u00a06.5 is out", true],
    // A list belongs to the name before it, but «and 12 cranes» is no version.
    ["Harbour 6.4 is out", "Harbour 6.4 and 6.5 are out", true],
    ["Harbour 6.4 is out", "Harbour 6.4 & 6.5 are out", true],
    ["Harbour v6.4 is out", "Harbour v6.4 and v6.5 are out", true],
    ["Harbour 6.3, 6.4/6.5 or 6.6 is next", "Harbour 6.6 is out", false],
    ["Harbour 6.4 is out", "Harbour 6.4 and 12 cranes are out", false],
    // The number has to stand after the same name.
    ["Quay 5.6 is close to Harbour 5.5", "Harbour 5.6 is out", true],
    // Without a version in both, the words decide.
    ["The next Harbour is out", "Harbour 6.5 is out", false],
    ["Harbour 6.4 is out", "The next Harbour is out", false],
    // Other numbers change from post to post about one story.
    ["Cranes build cranes in 3-6 months", "Cranes build cranes in 10 years", false],
    ["Cranes build cranes in\u00a03 months", "Cranes build cranes in\u00a010 years", false],
    ["Cranes build cranes in 1.5 hours", "Cranes build cranes in 2.5 hours", false],
    // A dash that joins two clauses names nothing either.
    ["Cranes are here\u20145 ways to lift", "Cranes are here\u20147 ways to lift", false],
    ["Cranes are here\u20135 ways to lift", "Cranes are here\u20137 ways to lift", false],
  ]) test(`«${line}», then «${headline}»: ${isNew ? "new" : "told before"}`, async () => {
    expect(await after(line, headline)).toBe(isNew);
  });

  test("two versions in one digest are two stories, and a third post joins one of them", async () => {
    const posts = [post(1, "Harbour 6.4 is out"), post(2, "Harbour 6.5 is out"), post(3, "Harbour 6.5 is here")];
    expect(await ids(posts, [], same)).toEqual([[[1], false], [[2, 3], false]]);
    const [old, both] = ["Harbour 6.4 is out", "Harbour 6.5 beats Harbour 6.4"];
    expect(await ids([post(1, old), post(2, both)], [], same)).toEqual([[[1], false], [[2], false]]);
    expect(await ids([post(1, both), post(2, old)], [], same)).toEqual([[[1], false], [[2], false]]);
  });

  test("two versions do not share a story through a post that names none", async () => {
    const [old, none, next] = ["Harbour 6.4 is out", "The next Harbour is out", "Harbour 6.5 is out"];
    expect(await ids([post(1, old), post(2, none), post(3, next)], [], same)).toEqual([[[1, 2], false], [[3], false]]);
    // Two posts with one link are joined first, so here the story comes second.
    const url = "https://example.com/p/2";
    expect(await ids([post(1, old), post(2, none, { url }), post(3, next, { url })], [], same)).toEqual([[[1], false], [[2, 3], false]]);
  });

  test("a story is new when any of its posts names a new version", async () => {
    const line = { headline: "Harbour 6.4 is out", url: "https://example.com/old" };
    expect(await ids([post(1, "The next Harbour is out"), post(2, "Harbour 6.5 is out")], [line], same)).toEqual([[[1, 2], false]]);
    expect(await ids([post(1, "The next Harbour is out"), post(2, "Harbour 6.5 is out")], [line, { ...line, headline: "Harbour 6.5 is here" }], same)).toEqual([[[1, 2], true]]);
  });

  test("what the alike lines have named counts together", async () => {
    const lines = (...headlines: string[]) => headlines.map((headline, k) => ({ headline, url: `https://example.com/old/${k}` }));
    expect(await ids([post(1, "Harbour 6.5 is out")], lines("Harbour 6.4 is out", "The next Harbour is out"), same)).toEqual([[[1], false]]);
    expect(await ids([post(1, "Harbour 6.5 beats Harbour 6.4")], lines("Harbour 6.4 is out", "Harbour 6.5 is out"), same)).toEqual([[[1], true]]);
    // A line about something else has told nothing, whatever it names.
    const byTopic: Embed = async (text) => (text.startsWith("Quay") ? [0, 1] : [1, 0]);
    expect(await ids([post(1, "Harbour 6.5 is out")], lines("Harbour 6.4 is out", "Quay learns from Harbour 6.5"), byTopic)).toEqual([[[1], false]]);
  });

  test("the post that tells the news speaks for the story: not the best one, and never one with an earlier line's link", async () => {
    const old = { headline: "Harbour 6.4 is out", url: "https://example.com/p/1" };
    const order = async (rows: DigestAlert[], earlier: EarlierLine[]) => (await findStories(rows, earlier, same)).stories.map((s) => [s.told, ...s.posts.map((p) => p.id)]);
    const [best, named, second] = [post(3, "The next Harbour is out", { score: 0.9 }), post(4, "Harbour 6.5 is out", { score: 0.2 }), post(5, "Harbour 6.5 is here", { score: 0.4 })];
    expect(await order([best, named, second], [old])).toEqual([[false, 5, 4, 3]]);
    expect(await order([post(1, "Harbour 6.5 is near", { score: 1 }), named], [old])).toEqual([[false, 4, 1]]);
    // With no news in it, or nothing told before, the best one.
    expect(await order([named, best], [old, { ...old, headline: "Harbour 6.5 is near" }])).toEqual([[true, 3, 4]]);
    expect(await order([named, best], [])).toEqual([[false, 3, 4]]);
  });

  test("the same link is still the same story", async () => {
    const link = { url: "https://example.com/p/1" };
    expect(await ids([post(1, "Harbour 6.5 is out")], [{ headline: "Harbour 6.4 is out", ...link }], same)).toEqual([[[1], true]]);
    expect(await ids([post(1, "Harbour 6.5 is out"), post(2, "Harbour 6.4 is out", link)], [], same)).toEqual([[[1, 2], false]]);
  });
});

describe("the model", () => {
  let spies: { mockRestore(): void }[] = [];
  afterEach(() => { for (const s of spies.splice(0)) s.mockRestore(); });
  const rows = [post(1, "up"), post(2, "up too"), post(3, "down", { url: "https://example.com/p/1" })];

  test("is not asked without an X post with a headline, nor when there is nothing to compare one with", async () => {
    let asked = 0;
    const embed: Embed = async () => (asked++, [1]);
    expect(await findStories([post(1, "Mail", { watcherType: "email" }), post(2, null), post(3, " ")], [{ headline: "up", url: null }], embed)).toEqual({ stories: [] });
    expect(await findStories([post(1, "up")], [], embed)).toMatchObject({ stories: { length: 1 }, notCompared: undefined });
    expect(asked).toBe(0);
  });

  for (const [name, embed] of <[string, Embed][]>[
    ["throws", () => { throw new Error("invented"); }],
    ["fails", async () => { throw new Error("invented"); }],
    ["has no vector for one of them", async (t) => (t === "down" ? null : [1])],
  ]) test(`${name}: links alone decide, and the caller is told`, async () => {
    expect(await ids(rows, [], embed)).toEqual([[[1, 3], false], [[2], false]]);
    expect((await findStories(rows, [], embed)).notCompared?.error).toBeInstanceOf(Error);
    expect((await findStories(rows, [], embedOf({}))).notCompared).toBeUndefined();
  });

  test("lacks one vector: the others are not compared either", async () => {
    const embed: Embed = async (t) => (t === "down" ? null : [1]);
    expect((await ids([post(1, "up"), post(2, "up too"), post(3, "down")], [], embed)).length).toBe(3);
  });

  test("never answers: links alone decide after 5 seconds, and it is asked no more", async () => {
    const waits: unknown[] = [];
    spies.push(spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms: number) => (waits.push(ms), queueMicrotask(fn), 0)) as unknown as typeof setTimeout));
    let asked = 0;
    let answer = (_: number[]) => {};
    expect(await ids(rows, [], () => (asked++, new Promise((resolve) => (answer = resolve))))).toEqual([[[1, 3], false], [[2], false]]);
    answer([1]);
    await Promise.resolve();
    await Promise.resolve();
    expect([asked, waits]).toEqual([1, [5_000]]);
  });

  test("may use half of what a shutdown waits, so a digest under way is still sent and closed", () => {
    expect(COMPARE_LIMIT_MS).toBe(SHUTDOWN_TICK_WAIT_MS / 2);
  });

  test("a comparison that ends leaves no timer behind", async () => {
    const [set, clear] = [spyOn(globalThis, "setTimeout"), spyOn(globalThis, "clearTimeout")];
    spies.push(set, clear);
    await findStories(rows, [], embedOf({}));
    expect(set.mock.results.map((r) => r.value as unknown)).toEqual(clear.mock.calls.map(([t]) => t as unknown));
    expect(set).toHaveBeenCalledTimes(1);
  });
});
