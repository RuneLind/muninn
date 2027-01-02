/** The job on a made-up huginn, a made-up embedder and a clock that is moved by hand. */
import { afterEach, describe, expect, test } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import { getDb } from "../../db/client.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import type { LoopTimers } from "../../utils/loop.ts";
import { notifySummaryDocumentDeleted } from "../document-deleted.ts";
import { notifySummaryDocumentStored } from "../document-stored.ts";
import type { ListedCollectionDoc } from "../list-collections.ts";
import { SUMMARY_SOURCES } from "../sources.ts";
import { EMBED_MODEL, EmbedRouteMissing } from "./embed-client.ts";
import { copyKeyOf } from "./saved-at.ts";
import { createSummaryPointsJob, startSummaryPointsJob, stopSummaryPointsJob } from "./job.ts";
import { huginnReadDeps, type ReadDeps } from "./read.ts";

setupTestDb();

const MINUTE = 60_000;
const START = new Date("2026-10-10T12:00:00").getTime();
const YT = "youtube-summaries";
const point = (words: string) => `- ${words} is said here in a line that is long enough\n`;

/** huginn and the clock as a test sets them. `files` is the disk, `index` what the listing shows. */
function world() {
  const files = new Map<string, string>();
  const index = new Map<string, ListedCollectionDoc[]>(SUMMARY_SOURCES.map((s) => [s.collection, []]));
  const w = {
    now: START,
    files,
    index,
    listed: [] as string[][],
    readFiles: [] as string[],
    embedded: [] as string[][],
    failing: new Set<string>(),
    embedError: null as Error | null,
    write(id: string, body: string, collection = YT) {
      files.set(`${collection}/${id}`, `---\ndate: "2026-10-10"\nauthor: "Someone"\n---\n\n${body}`);
    },
    list(id: string, modifiedTime = "2026-10-10T11:00:00", collection = YT, url = `https://example.com/${id}`, date = "2026-10-10") {
      w.unlist(id, collection);
      index.get(collection)!.push({ id, modifiedTime, date, url });
    },
    unlist(id: string, collection = YT) {
      index.set(collection, index.get(collection)!.filter((d) => d.id !== id));
    },
    add(id: string, body: string, modifiedTime?: string, collection = YT) {
      w.write(id, body, collection);
      w.list(id, modifiedTime, collection);
    },
  };
  const deps: ReadDeps = {
    now: () => w.now,
    async list(collections) {
      w.listed.push(collections);
      return {
        byCollection: Object.fromEntries(collections.map((c) => [c, w.failing.has(c) ? [] : index.get(c)!])),
        errors: collections.filter((c) => w.failing.has(c)).map((c) => ({ source: c, collection: c, error: "down" })),
      };
    },
    async readFile({ collection, docId }) {
      w.readFiles.push(docId);
      return files.get(`${collection}/${docId}`) ?? null;
    },
    async embed(texts) {
      w.embedded.push(texts);
      if (w.embedError) throw w.embedError;
      if (texts.some((t) => t.startsWith("poison"))) throw new Error("no vectors for this one");
      return texts.map(() => Float32Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
    },
  };
  return { w, deps, job: createSummaryPointsJob(deps) };
}

const stored = async () =>
  (await getDb()`SELECT doc_id, point_count FROM summary_compares ORDER BY doc_id`).map((r) => `${r.doc_id}:${r.point_count}`);

const savedAt = async (docId: string) => (await getDb()`SELECT saved_at FROM summary_compares WHERE doc_id = ${docId}`)[0]?.saved_at;

const prompted = (url: string, at: string) => getDb()`
  INSERT INTO prompt_snapshots (trace_id, system_prompt, user_prompt, kind, source_url, created_at)
  VALUES (${crypto.randomUUID()}, '', '', 'capture', ${url}, ${new Date(at)})`;

async function logs(run: () => Promise<unknown>): Promise<string[]> {
  const records: LogRecord[] = [];
  await configure({
    reset: true,
    sinks: { memory: (r) => void records.push(r) },
    loggers: [{ category: ["muninn"], sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape", "meta"], lowestLevel: "error" }],
  });
  try {
    await run();
  } finally {
    await reset();
  }
  return records.map((r) => r.message.join(""));
}

describe("reading", () => {
  test("stores each document's points once, with what huginn says of it", async () => {
    const { w, job } = world();
    w.add("a.md", point("one") + point("two"));
    w.add("b.md", "too short");
    await job.tick();
    expect(await stored()).toEqual(["a.md:2", "b.md:0"]);
    expect(w.embedded).toHaveLength(1);
    const [row] = await getDb()`SELECT author, model, saved_at, copy_key FROM summary_compares WHERE doc_id = 'a.md'`;
    expect(row).toEqual({ author: "Someone", model: EMBED_MODEL, saved_at: new Date("2026-10-10T11:00:00"), copy_key: "https://example.com/a.md" });

    w.now += 60 * MINUTE;
    await job.tick();
    expect(w.readFiles).toHaveLength(2);
  });

  test("written again with the same points: the rows stay, and no vector is asked for", async () => {
    const { w, job } = world();
    w.add("a.md", point("one"));
    await job.tick();
    const rows = () => getDb()`SELECT p.xmin::text, c.saved_at FROM summary_points p JOIN summary_compares c USING (doc_id)`;
    const before = [...(await rows())];
    w.add("a.md", `A line too short\n\n${point("one")}`, "2026-10-12T09:00:00");
    w.now += 60 * MINUTE;
    await job.tick();
    expect([...(await rows())]).toEqual(before);
    expect(w.embedded).toHaveLength(1);
    w.now += 60 * MINUTE;
    await job.tick();
    expect(w.readFiles).toHaveLength(2);
  });

  test("written again with other points: they are replaced, and when it was saved is not", async () => {
    const { w, job } = world();
    w.add("a.md", point("one") + point("two"));
    await job.tick();
    w.add("a.md", point("three"), "2026-10-12T09:00:00");
    w.now += 60 * MINUTE;
    await job.tick();
    const [row] = await getDb()`SELECT text, saved_at FROM summary_points JOIN summary_compares USING (doc_id)`;
    expect(row!.text).toStartWith("three");
    expect(row!.saved_at).toEqual(new Date("2026-10-10T11:00:00"));
  });

  test("a NUL in the file or the listing does not stop it from being stored", async () => {
    const { w, job } = world();
    w.files.set(`${YT}/a.md`, `---\nauthor: "Some\0one"\n---\n\n## He\0ading\n\n${point("o\0ne")}`);
    w.list("a.md", "2026-10-10T11:\x0000:00", YT, "https://example.com/\0a", "2026-10\0-10");
    await job.tick();
    const [row] = await getDb()`
      SELECT author, url, heading, text, modified_time, day FROM summary_points JOIN summary_compares USING (doc_id) JOIN summary_saved_times USING (url)`;
    expect(row).toMatchObject({ author: "Someone", url: "https://example.com/a", heading: "Heading", modified_time: "2026-10-10T11:00:00", day: "2026-10-10" });
    expect(row!.text).toStartWith("one is said");
  });

  test("another model's vectors are made again", async () => {
    const { w, job } = world();
    w.add("a.md", point("one"));
    await job.tick();
    await getDb()`UPDATE summary_compares SET model = 'an older one'`;
    w.now += 60 * MINUTE;
    await job.tick();
    expect(w.embedded).toHaveLength(2);
    expect((await getDb()`SELECT model FROM summary_compares`)[0]!.model).toBe(EMBED_MODEL);
  });

  test("a document that fails stops no other, and is tried again", async () => {
    const { w, job } = world();
    w.add("a.md", point("poison"));
    w.list("b.md");
    w.add("c.md", point("one"));
    const said = await logs(() => job.tick());
    expect(await stored()).toEqual(["c.md:1"]);
    expect(said.filter((l) => l.includes("2 documents could not be read"))).toHaveLength(1);
    w.add("a.md", point("better"));
    w.add("b.md", point("there now"));
    w.now += 60 * MINUTE;
    await job.tick();
    expect(await stored()).toEqual(["a.md:1", "b.md:1", "c.md:1"]);
  });

  test("at most 25 in one run, and what failed before does not hold the others back", async () => {
    const { w, job } = world();
    for (let i = 0; i < 25; i++) w.add(`bad-${i}.md`, point("poison"));
    for (let i = 0; i < 5; i++) w.add(`good-${i}.md`, point("one"));
    await job.tick();
    expect(w.readFiles).toHaveLength(25);
    expect(await stored()).toEqual([]);
    w.now += 60 * MINUTE;
    await job.tick();
    expect(w.readFiles).toHaveLength(50);
    expect(await stored()).toHaveLength(5);
  });

  test("what failed once and was read then goes first again when it is the newest", async () => {
    const { w, job } = world();
    w.list("a.md");
    await job.tick();
    w.add("a.md", point("one"));
    w.now += 60 * MINUTE;
    await job.tick();
    w.add("a.md", point("two"), "later");
    for (let i = 0; i < 25; i++) w.add(`${i}.md`, point("old")), w.list(`${i}.md`, undefined, YT, undefined, "2026-10-09");
    w.readFiles.length = 0;
    w.now += 60 * MINUTE;
    await job.tick();
    expect(w.readFiles[0]).toBe("a.md");
  });

  test("a huginn without the route: said once, nothing stored, and the next hour tries again", async () => {
    const { w, job } = world();
    for (const id of ["a.md", "b.md"]) w.add(id, point("one"));
    w.embedError = new EmbedRouteMissing();
    const said = await logs(async () => {
      await job.tick();
      w.now += 60 * MINUTE;
      await job.tick();
    });
    expect(said).toEqual(["Summary points wait: this huginn has no /api/embed"]);
    expect(w.embedded).toHaveLength(2);
    w.embedError = null;
    w.now += 60 * MINUTE;
    await job.tick();
    expect(await stored()).toHaveLength(2);
  });

  test("the newest first, when there are more than one run reads", async () => {
    const { w, job } = world();
    for (let i = 10; i < 40; i++) {
      w.write(`${i}.md`, point("one"));
      w.index.get(YT)!.push({ id: `${i}.md`, modifiedTime: "", date: `2026-09-${i - 9}`.replace(/-(\d)$/, "-0$1") });
    }
    await job.tick();
    expect(w.readFiles).toEqual(Array.from({ length: 25 }, (_, i) => `${39 - i}.md`));
  });

  test("an id that leaves its collection is not read", async () => {
    const { w, job } = world();
    w.add("../other/a.md", point("one"));
    w.add("b.md", point("one"));
    await job.tick();
    expect(w.readFiles).toEqual(["b.md"]);
  });

  test("the same points under another url and author: both are moved", async () => {
    const { w, job } = world();
    w.add("a.md", point("one"));
    await job.tick();
    w.files.set(`${YT}/a.md`, `---\nauthor: "Someone else"\n---\n\n${point("one")}`);
    w.list("a.md", "2026-10-12T09:00:00", YT, "https://youtu.be/abcDEF12_-3");
    w.now += 60 * MINUTE;
    await job.tick();
    const [row] = await getDb()`SELECT url, copy_key, author FROM summary_compares`;
    expect(row).toEqual({ url: "https://youtu.be/abcDEF12_-3", copy_key: copyKeyOf("https://youtu.be/abcDEF12_-3"), author: "Someone else" });
    expect(w.embedded).toHaveLength(1);
  });

  test("the log names up to three of the documents it could not read", async () => {
    const { w, job } = world();
    for (const id of ["a.md", "b.md", "c.md"]) w.add(id, point("poison"));
    expect(await logs(() => job.tick())).toEqual([
      `Summary points: 3 documents could not be read (${YT}/a.md, ${YT}/b.md, ${YT}/c.md), first: no vectors for this one`,
    ]);
    w.add("d.md", point("poison"));
    w.now += 60 * MINUTE;
    expect(await logs(() => job.tick())).toEqual([
      `Summary points: 4 documents could not be read (${YT}/d.md, ${YT}/a.md, ${YT}/b.md, …), first: no vectors for this one`,
    ]);
  });

  test("a huginn past its time limit is told as slow, not as away, also after another failure", async () => {
    const { w, deps, job } = world();
    w.list("no-file.md");
    for (const id of ["a.md", "b.md"]) w.add(id, point("one"));
    deps.embed = async () => {
      throw new KnowledgeApiError("Knowledge API unreachable", 503, undefined, undefined, "late");
    };
    expect(await logs(() => job.tick())).toEqual([
      `Summary points: huginn was too slow with the vectors of ${YT}/a.md, so this run ended there`,
      `Summary points: 1 documents could not be read (${YT}/no-file.md), first: huginn did not serve the source file`,
    ]);
    expect(w.readFiles).toEqual(["no-file.md", "a.md"]);
  });

  test("a document huginn is too slow with goes last in the next run, so the others are read", async () => {
    const { w, deps, job } = world();
    for (const id of ["slow.md", "a.md"]) w.add(id, point(id));
    const embed = deps.embed;
    deps.embed = async (texts) => {
      if (texts[0]!.startsWith("slow")) throw new KnowledgeApiError("late", 503, undefined, undefined, "late");
      return embed(texts);
    };
    await job.tick();
    expect(await stored()).toEqual([]);
    w.now += 60 * MINUTE;
    await job.tick();
    expect(await stored()).toEqual(["a.md:1"]);
  });

  test("a stop ends the run between two documents", async () => {
    const { w, deps, job } = world();
    const stop = new AbortController();
    for (const id of ["a.md", "b.md"]) w.add(id, point("one"));
    // The clock is read right before the first document is written, so the stop comes while it is.
    deps.now = () => (w.readFiles.length && setImmediate(() => stop.abort()), w.now);
    await job.tick(stop.signal);
    expect(await stored()).toEqual(["a.md:1"]);
    expect(w.readFiles).toEqual(["a.md"]);
  });

  for (const when of ["the vectors are made", "the time it was saved is looked up"]) {
    test(`a stop while ${when}: nothing is stored`, async () => {
      const { w, deps, job } = world();
      const stop = new AbortController();
      w.add("a.md", point("one"));
      const embed = deps.embed;
      deps.embed = async (texts) => {
        if (when === "the vectors are made") stop.abort();
        else deps.now = () => (stop.abort(), w.now);
        return embed(texts);
      };
      await job.tick(stop.signal);
      expect(stop.signal.aborted).toBe(true);
      expect(w.embedded).toHaveLength(1);
      expect(await stored()).toEqual([]);
    });
  }

  test("a stop while a file with the same points is read: its row is not touched", async () => {
    const { w, deps, job } = world();
    const stop = new AbortController();
    w.add("a.md", point("one"));
    await job.tick();
    w.list("a.md", "2026-10-12T09:00:00");
    w.now += 60 * MINUTE;
    const readFile = deps.readFile;
    deps.readFile = async (key) => {
      stop.abort();
      return readFile(key);
    };
    await job.tick(stop.signal);
    expect(w.readFiles).toHaveLength(2);
    expect((await getDb()`SELECT modified_time FROM summary_compares`)[0]!.modified_time).toBe("2026-10-10T11:00:00");
  });
});

describe("when it was saved", () => {
  const POSTS = "anthropic-summaries";
  const candidate = (docId: string, at: string) => getDb()`
    INSERT INTO summary_candidates (source, url, title, score, status, doc_id, updated_at)
    VALUES ('anthropic', ${docId}, 't', 1, 'summarized', ${docId}, ${new Date(at)})`;

  test("the first near prompt about the video, however its url was written", async () => {
    const { w, job } = world();
    w.write("a.md", point("one"));
    w.list("a.md", undefined, YT, "https://www.youtube.com/watch?v=abcDEF12_-3");
    await prompted("https://youtu.be/abcDEF12_-3", "2026-10-10T10:30:00Z");
    await prompted("https://www.youtube.com/live/abcDEF12_-3", "2026-10-10T10:20:00Z");
    await prompted("https://www.youtube.com/watch?v=abcDEF12_-3", "2026-08-01T10:00:00Z");
    await job.tick();
    expect(await savedAt("a.md")).toEqual(new Date("2026-10-10T10:20:00Z"));
  });

  test("a post, and no video: its candidate's time, else a prompt also long after the day", async () => {
    const { w, job } = world();
    w.now = new Date("2026-12-24T12:00:00").getTime();
    for (const id of ["a.md", "b.md", "video.md"]) {
      w.add(id, point("one"), undefined, id === "video.md" ? YT : POSTS);
      await prompted(`https://example.com/${id}`, "2026-12-20T10:00:00Z");
    }
    await candidate("a.md", "2026-10-12T10:00:00Z");
    await candidate("video.md", "2026-10-12T10:00:00Z");
    await job.tick();
    expect(await savedAt("a.md")).toEqual(new Date("2026-10-12T10:00:00Z"));
    expect(await savedAt("b.md")).toEqual(new Date("2026-12-20T10:00:00Z"));
    expect(await savedAt("video.md")).toEqual(new Date("2026-10-10T00:00:00"));
  });

  const url = "https://example.com/page";
  const PROMPTED = "2026-10-10T10:00:00Z";
  const records = async () =>
    (await getDb()`SELECT url, day, saved_at FROM summary_saved_times ORDER BY day, url`).map((r) => `${r.url} ${r.day} ${r.saved_at.toISOString()}`);

  /** A page saved with a prompt that is gone afterwards, as it is after 90 days. */
  async function savedOnce() {
    const made = world();
    const { w, job } = made;
    const hours = async (n: number) => {
      for (; n > 0; n--, w.now += 60 * MINUTE) await job.tick();
    };
    const put = (id: string, day = "2026-10-10", of = url) => {
      w.write(id, point("one"));
      w.list(id, `${day}T13:00:00`, YT, of, day);
    };
    put("stays.md", undefined, "https://example.com/stays");
    put("ai/a.md");
    await prompted(url, PROMPTED);
    await hours(1);
    await getDb()`DELETE FROM prompt_snapshots`;
    return { ...made, hours, put };
  }

  test("moved, and neither id is listed for hours: it keeps its time", async () => {
    const { w, hours, put } = await savedOnce();
    w.unlist("ai/a.md");
    await hours(3);
    expect(await stored()).toEqual(["stays.md:1"]);
    put("code/a.md");
    await hours(1);
    expect(await savedAt("code/a.md")).toEqual(new Date(PROMPTED));
  });

  for (const [name, others] of [["for an hour", 0], ["with 30 more, which is not believed", 30]] as const) {
    test(`captured again on another day while the first is not listed ${name}: a time of its own`, async () => {
      const { w, hours, put } = await savedOnce();
      for (let i = 0; i < others; i++) put(`${i}.md`, undefined, `https://example.com/${i}`);
      await hours(2);
      w.index.set(YT, w.index.get(YT)!.filter((d) => d.id === "stays.md"));
      put("again.md", "2026-10-20");
      w.now = new Date("2026-10-20T14:00:00").getTime();
      await hours(1);
      expect(await savedAt("again.md")).toEqual(new Date("2026-10-20T13:00:00"));
      put("ai/a.md");
      await hours(1);
      expect(await savedAt("ai/a.md")).toEqual(new Date(PROMPTED));
    });
  }

  test("moved, and another page takes the old id: each has its own time, also when the points are the same", async () => {
    const { w, hours, put } = await savedOnce();
    put("code/a.md");
    put("ai/a.md", "2026-10-12", "https://example.com/another");
    w.now = new Date("2026-10-12T14:00:00").getTime();
    await hours(1);
    expect(await savedAt("code/a.md")).toEqual(new Date(PROMPTED));
    expect(await savedAt("ai/a.md")).toEqual(new Date("2026-10-12T13:00:00"));
  });

  test("written down once: no later read changes it, and made again on another day it keeps its time when it moves", async () => {
    const { w, hours, put } = await savedOnce();
    const first = `${url} 2026-10-10 ${new Date(PROMPTED).toISOString()}`;
    expect(await records()).toContain(first);
    await prompted(url, "2026-10-10T09:00:00Z"); // what the rule would say now
    for (const [day, words] of [["2026-10-10", "one"], ["2026-10-10", "two"], ["2026-10-12", "two"]] as const) {
      w.write("ai/a.md", point(words));
      w.list("ai/a.md", `${day}T14:00:00 ${words}`, YT, url, day);
      await hours(1);
      expect(await savedAt("ai/a.md")).toEqual(new Date(PROMPTED));
    }
    w.unlist("ai/a.md");
    await hours(1);
    put("code/a.md", "2026-10-12");
    await hours(1);
    expect(await savedAt("code/a.md")).toEqual(new Date(PROMPTED));
    expect((await records()).filter((r) => r.startsWith(url + " "))).toEqual([first, first.replace("10-10 ", "10-12 ")]);
  });

  test("deleted in muninn and captured again the same day: a new time, and the other pages keep theirs", async () => {
    const { w, job, hours, put } = await savedOnce();
    const stays = (await records()).filter((r) => r.includes("/stays"));
    await job.deleted({ collection: YT, docId: "ai/a.md" });
    w.unlist("ai/a.md");
    expect(await records()).toEqual(stays);
    expect(await stored()).toEqual(["stays.md:1"]);
    await prompted(url, "2026-10-10T16:00:00Z");
    put("new.md");
    await hours(1);
    expect(await savedAt("new.md")).toEqual(new Date("2026-10-10T16:00:00Z"));
  });

  test("not from another collection, nor for what has no url or no day", async () => {
    const { w, hours, put } = await savedOnce();
    w.write("article.md", point("one"), "x-articles");
    w.list("article.md", "2026-10-10T09:00:00", "x-articles", url);
    for (const [id, hour] of [["1.md", "08"], ["2.md", "07"]] as const) {
      put(id);
      w.list(id, `2026-10-10T${hour}:00:00`, YT, "");
      put(`no-day-${id}`);
      w.list(`no-day-${id}`, `2026-10-10T${hour}:00:00`, YT, "https://example.com/no-day", "");
    }
    await hours(1);
    expect(await savedAt("article.md")).toEqual(new Date("2026-10-10T09:00:00"));
    for (const id of ["1.md", "no-day-1.md"]) expect(await savedAt(id)).toEqual(new Date("2026-10-10T08:00:00"));
    for (const id of ["2.md", "no-day-2.md"]) expect(await savedAt(id)).toEqual(new Date("2026-10-10T07:00:00"));
    expect(await records()).toHaveLength(3);
  });

  test("a url longer than an index row can be", async () => {
    const { hours, put } = await savedOnce();
    put("long.md", undefined, `https://example.com/${Array.from({ length: 200 }, () => crypto.randomUUID()).join("")}`);
    await hours(1);
    expect(await stored()).toContain("long.md:1");
    expect(await records()).toHaveLength(3);
  });
});

describe("removing", () => {
  async function filled(count: number) {
    const made = world();
    await getDb()`
      INSERT INTO summary_compares (collection, doc_id, saved_at, modified_time, points_hash, point_count, model)
      SELECT ${YT}, i || '.md', now(), '2026-10-10T11:00:00', '', 0, ${EMBED_MODEL} FROM generate_series(1, ${count}) i`;
    for (let i = 1; i <= count; i++) made.w.list(`${i}.md`);
    return made;
  }
  const keep = (w: ReturnType<typeof world>["w"], n: number) => w.index.set(YT, w.index.get(YT)!.slice(0, n));
  const left = async () => (await stored()).length;
  const hour = async ({ w, job }: ReturnType<typeof world>) => {
    await job.tick();
    w.now += 60 * MINUTE;
  };

  test("a document huginn no longer lists goes at the next full run", async () => {
    const made = await filled(3);
    keep(made.w, 2);
    await hour(made);
    expect(await stored()).toEqual(["1.md:0", "2.md:0"]);
  });

  for (const [name, break_] of [
    ["failed", (w) => w.failing.add(YT)],
    ["is empty", (w) => keep(w, 0)],
  ] as [string, (w: ReturnType<typeof world>["w"]) => void][]) {
    test(`a listing that ${name} removes nothing, and it is said once`, async () => {
      const { w, job } = await filled(3);
      break_(w);
      const said = await logs(async () => {
        for (let i = 0; i < 3; i++, w.now += 60 * MINUTE) await job.tick();
      });
      expect(await left()).toBe(3);
      expect(said.filter((l) => l.includes("nothing is removed from"))).toEqual([expect.stringContaining(`listing ${name}`)]);
    });
  }

  for (const [known, gone, removed] of [
    [100, 20, true], // 20 %, but only 20 documents
    [100, 21, false],
    [1050, 21, true], // 21 documents, but exactly 2 %
    [1049, 21, false],
  ] as const) {
    test(`${gone} of ${known} gone at once: ${removed ? "removed" : "not believed"}`, async () => {
      const made = await filled(known);
      keep(made.w, known - gone);
      await hour(made);
      expect(await left()).toBe(removed ? known - gone : known);
    });
  }

  test("each reason not to remove is said once, until the listing is believed again", async () => {
    const made = await filled(60);
    const { w } = made;
    const all = w.index.get(YT)!;
    const said = await logs(async () => {
      for (const listing of ["failed", "half", "failed", "half", "all", "half"]) {
        if (listing === "failed") w.failing.add(YT);
        else w.failing.clear();
        w.index.set(YT, listing === "half" ? all.slice(30) : all);
        await hour(made);
      }
    });
    const line = (gone: number, why: string) => `Summary points: nothing is removed from ${YT}, where ${gone} of 60 are not listed: ${why}`;
    const many = line(30, "too many at once to be believed");
    expect(said).toEqual([line(60, "its listing failed"), many, many]);
    expect(await left()).toBe(60);
  });

  test("a stop while the collections are listed: nothing is removed", async () => {
    const made = await filled(3);
    const { deps, job, w } = made;
    keep(w, 2);
    const stop = new AbortController();
    const list = deps.list;
    deps.list = async (collections) => {
      stop.abort();
      return list(collections);
    };
    await job.tick(stop.signal);
    expect(w.listed).toHaveLength(1);
    expect(await left()).toBe(3);
  });

  test("one collection in doubt does not hold back another", async () => {
    const made = await filled(3);
    const { w } = made;
    await getDb()`
      INSERT INTO summary_compares (collection, doc_id, saved_at, modified_time, points_hash, point_count, model)
      VALUES ('x-articles', 'gone.md', now(), '', '', 0, ''), ('x-articles', 'here.md', now(), '2026-10-10T11:00:00', '', 0, ${EMBED_MODEL})`;
    w.list("here.md", undefined, "x-articles");
    w.failing.add(YT);
    await hour(made);
    expect(await stored()).toEqual(["1.md:0", "2.md:0", "3.md:0", "here.md:0"]);
  });
});

describe("told that something was stored", () => {
  async function afterFirstRun() {
    const made = world();
    made.w.list("../not-read.md", undefined, "x-articles"); // a listing with nothing in it is no answer
    await made.job.tick();
    made.w.listed.length = 0;
    return made;
  }

  test("nothing is stored: no look before the hour is over", async () => {
    const { w, job } = await afterFirstRun();
    w.now += 59 * MINUTE;
    await job.tick();
    expect(w.listed).toEqual([]);
    w.now += MINUTE;
    await job.tick();
    expect(w.listed).toHaveLength(1);
  });

  test("it looks each minute until huginn lists the document, in its collection only", async () => {
    const { w, job } = await afterFirstRun();
    w.write("a.md", point("one"));
    job.stored({ collection: YT, docId: "a.md" });
    for (let i = 0; i < 3; i++) {
      w.now += MINUTE;
      await job.tick();
    }
    expect(w.listed).toEqual([[YT], [YT], [YT]]);
    expect(await stored()).toEqual([]);
    w.list("a.md");
    w.list("not-told.md");
    w.now += MINUTE;
    await job.tick();
    expect(await stored()).toEqual(["a.md:1"]);
    expect(w.readFiles).toEqual(["a.md"]);
    w.now += MINUTE;
    await job.tick();
    expect(w.listed).toHaveLength(4);
  });

  test("it gives up after fifteen minutes", async () => {
    const { w, job } = await afterFirstRun();
    job.stored({ collection: YT, docId: "never.md" });
    for (let i = 0; i < 20; i++) {
      w.now += MINUTE;
      await job.tick();
    }
    expect(w.listed).toHaveLength(15);
  });

  test("an older document written over is read again once its listing moves", async () => {
    const { w, job } = world();
    w.add("a.md", point("one"));
    await job.tick();
    w.write("a.md", point("two"));
    job.stored({ collection: YT, docId: "a.md" });
    w.now += MINUTE;
    await job.tick();
    expect(w.embedded).toHaveLength(1);
    w.list("a.md", "2026-10-10T12:01:00");
    w.now += MINUTE;
    await job.tick();
    expect((await getDb()`SELECT text FROM summary_points`)[0]!.text).toStartWith("two");
  });

  for (const [name, error] of [["has no route", new EmbedRouteMissing()], ["is late", new KnowledgeApiError("late", 503, undefined, undefined, "late")]] as const) {
    test(`a huginn that ${name} is asked once, and not again before the next hour`, async () => {
      const { w, job } = await afterFirstRun();
      w.embedError = error;
      for (const id of ["a.md", "b.md"]) {
        w.add(id, point("one"));
        job.stored({ collection: YT, docId: id });
      }
      for (let i = 0; i < 5; i++) {
        w.now += MINUTE;
        await job.tick();
      }
      expect(w.embedded).toHaveLength(1);
      w.embedError = null;
      w.now += 60 * MINUTE;
      await job.tick();
      expect(await stored()).toHaveLength(2);
    });
  }

  test("a late answer drops what was told before its run, not what was told during it", async () => {
    const { w, deps, job } = await afterFirstRun();
    w.add("before.md", point("one"));
    job.stored({ collection: YT, docId: "before.md" });
    const embed = deps.embed;
    deps.embed = async () => {
      w.add("meanwhile.md", point("one"));
      job.stored({ collection: YT, docId: "meanwhile.md" });
      throw new KnowledgeApiError("late", 503, undefined, undefined, "late");
    };
    w.now += MINUTE;
    await job.tick();
    deps.embed = embed;
    w.now += MINUTE;
    await job.tick();
    expect(await stored()).toEqual(["meanwhile.md:1"]);
  });

  test("stored again while it was being read: it is read once more", async () => {
    const { w, deps, job } = await afterFirstRun();
    w.add("a.md", point("one"));
    job.stored({ collection: YT, docId: "a.md" });
    const embed = deps.embed;
    deps.embed = async (texts) => {
      w.add("a.md", point("two"), "2026-10-10T12:01:00");
      job.stored({ collection: YT, docId: "a.md" });
      return embed(texts);
    };
    w.now += MINUTE;
    await job.tick();
    deps.embed = embed;
    w.now += MINUTE;
    await job.tick();
    expect((await getDb()`SELECT text FROM summary_points`)[0]!.text).toStartWith("two");
  });

  test("deleted before it was read: no look for it", async () => {
    const { w, job } = await afterFirstRun();
    job.stored({ collection: YT, docId: "a.md" });
    await job.deleted({ collection: YT, docId: "a.md" });
    w.now += MINUTE;
    await job.tick();
    expect(w.listed).toEqual([]);
  });

  test("a look removes nothing", async () => {
    const { w, job } = world();
    for (const id of ["a.md", "b.md"]) w.add(id, point("one"));
    await job.tick();
    w.index.set(YT, w.index.get(YT)!.slice(1));
    job.stored({ collection: YT, docId: "c.md" });
    w.now += MINUTE;
    await job.tick();
    expect(await stored()).toHaveLength(2);
  });
});

describe("startSummaryPointsJob", () => {
  afterEach(stopSummaryPointsJob);
  const config = { knowledgeApiUrl: "http://huginn.invalid", schedulerEnabled: true };
  const on = { summaryCompare: true };

  function timers() {
    const ticks: (() => void)[] = [];
    const fake: LoopTimers = { setTimeout: () => 0, clearTimeout: () => {}, setInterval: (fn) => ticks.push(fn), clearInterval: () => void ticks.splice(0) };
    return { ticks, fake };
  }
  const until = async (ok: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 200 && !(await ok()); i++) await Bun.sleep(5);
    expect(await ok()).toBe(true);
  };

  for (const [name, cfg, bot] of [
    ["the bot has no such setting", config, {}],
    ["it is false", config, { summaryCompare: false }],
    ["there is no summarizer bot", config, undefined],
    ["the scheduler is off", { ...config, schedulerEnabled: false }, on],
  ] as const) {
    test(`off when ${name}: no timer, no call, and a save tells nobody`, async () => {
      const { w, deps } = world();
      const { ticks, fake } = timers();
      expect(startSummaryPointsJob(cfg, bot, { deps, timers: fake })).toBe(false);
      notifySummaryDocumentStored({ collection: YT, id: "a.md" });
      expect(ticks).toEqual([]);
      expect(w.listed).toEqual([]);
    });
  }

  for (const [what, hangs, asked] of [
    ["a listing", "/documents", 1],
    ["a file", "/api/document/", SUMMARY_SOURCES.length + 1],
    ["the vectors", "/api/embed", SUMMARY_SOURCES.length + 2],
  ] as const) {
    test(`a stop while huginn never answers with ${what}: over at once, nothing more is asked or said`, async () => {
      const paths: string[] = [];
      const huginn = Bun.serve({
        port: 0,
        fetch(req) {
          const { pathname } = new URL(req.url);
          paths.push(pathname);
          if (pathname.includes(hangs)) return new Promise<Response>(() => {});
          if (pathname.startsWith("/api/document/")) return new Response(point("one"), { headers: { "content-type": "text/markdown" } });
          return Response.json({ documents: pathname.includes(YT) ? [{ id: "a.md", modifiedTime: "1" }] : [] });
        },
      });
      try {
        const { ticks, fake } = timers();
        const said = await logs(async () => {
          startSummaryPointsJob(config, on, { deps: huginnReadDeps(`http://127.0.0.1:${huginn.port}`), timers: fake });
          ticks[0]!();
          await until(() => paths.length === asked);
          const from = performance.now();
          await stopSummaryPointsJob();
          expect(performance.now() - from).toBeLessThan(2_000);
        });
        expect(said).toEqual([]);
        expect(paths).toHaveLength(asked);
      } finally {
        void huginn.stop(true); // waits for the answer that never comes
      }
    });
  }

  test("a delete that cannot be stored says what stays", async () => {
    const { deps } = world();
    startSummaryPointsJob(config, on, { deps, timers: timers().fake });
    const said = await logs(async () => {
      notifySummaryDocumentDeleted({ collection: YT, id: "\0" }); // Postgres refuses it
      await Bun.sleep(100);
    });
    // Other listeners in this process can complain of the same id.
    expect(said).toContainEqual(expect.stringContaining("the verdicts that rest on it stay"));
  });

  test("on: a save is read at the next tick, a delete removes its rows at once, a stop ends both", async () => {
    const { w, deps } = world();
    const { ticks, fake } = timers();
    expect(startSummaryPointsJob(config, on, { deps, timers: fake })).toBe(true);
    expect(startSummaryPointsJob(config, on, { deps, timers: fake })).toBe(true);
    expect(ticks).toHaveLength(1);
    const tick = ticks[0]!;
    tick();
    await until(() => w.listed.length === 1);
    await Bun.sleep(20);

    w.add("a.md", point("one"));
    w.now += MINUTE;
    notifySummaryDocumentStored({ collection: YT, id: "a.md" });
    tick();
    await until(async () => (await stored()).length === 1);
    notifySummaryDocumentDeleted({ collection: YT, id: "a.md" });
    await until(async () => (await stored()).length === 0);

    await stopSummaryPointsJob();
    const looks = w.listed.length;
    await getDb()`INSERT INTO summary_compares (collection, doc_id, saved_at, modified_time, points_hash, point_count, model)
                  VALUES (${YT}, 'c.md', now(), '', '', 0, '')`;
    notifySummaryDocumentStored({ collection: YT, id: "b.md" });
    notifySummaryDocumentDeleted({ collection: YT, id: "c.md" });
    tick();
    await Bun.sleep(20);
    expect(w.listed).toHaveLength(looks);
    expect(await stored()).toEqual(["c.md:0"]);
  });
});
