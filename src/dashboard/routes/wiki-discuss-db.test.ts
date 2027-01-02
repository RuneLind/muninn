/**
 * `POST /api/wiki/discuss` against the REAL test database: two POSTs on one
 * discussion that both pass the route's read of the last turn get one stream
 * and one 409, because the turn insert itself refuses a second live turn. The
 * store wraps the real functions only to line the race up: both requests read
 * the discussion before either inserts, and the inserts run one after the
 * other (the second after the first committed). Invented pages only.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { setupTestDb } from "../../test/setup-db.ts";
import type { Config } from "../../config.ts";
import type { BotConfig } from "../../bots/config.ts";
import {
  finishDiscussTurn,
  listDiscussTurns,
  markDiscussReaderLeft,
  setDiscussTurnCard,
  startDiscussTurn,
} from "../../db/wiki-discuss-turns.ts";
import * as turns from "../../db/wiki-discuss-turns.ts";
import { getDb } from "../../db/client.ts";
import { deleteThreadById } from "../../db/threads.ts";
import { chatState, type ChatEvent } from "../../chat/state.ts";
import { chatWikiMirror } from "../../chat/wiki-mirror.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { DISCUSS_EDIT_END_MARKER, DISCUSS_EDIT_START_MARKER, WIKI_AGENT_RULES_FILE } from "../../wiki/discuss-agent.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { registerWikiDiscussRoute, WIKI_DISCUSS_PATH, type DiscussStore } from "./wiki-discuss.ts";
import { statusSweepDepsFor } from "../../wiki/status-sweep/loop.ts";

setupTestDb();

let dir = "";

beforeAll(async () => {
  dir = await realpath(await testTempDir(path.join(tmpdir(), "muninn-discuss-db-")));
  const wiki = path.join(dir, "harbour");
  await Bun.write(path.join(wiki, WIKI_AGENT_RULES_FILE), "# Rules\n\nAnswer briefly.\n");
  await Bun.write(path.join(wiki, "notes", "harbour.md"), "---\ntitle: Harbour note\n---\n\n# Harbour note\n\nThe harbour opens at six.\n");
  // A git work tree: the read-and-search preflight (`wikiSnapshotHolds`) refuses a wiki that is not one.
  const init = Bun.spawnSync(["git", "init", "-q"], { cwd: wiki, stdout: "pipe", stderr: "pipe" });
  if (init.exitCode !== 0) throw new Error(`git init: ${init.stderr.toString()}`);
  // A second wiki whose rules carry paired Edit-only markers, as both real wikis do.
  const quay = path.join(dir, "quay");
  await Bun.write(path.join(quay, WIKI_AGENT_RULES_FILE), `# Rules\n\nAnswer briefly.\n\n${DISCUSS_EDIT_START_MARKER}\nPropose edits as a fenced block.\n${DISCUSS_EDIT_END_MARKER}\n`);
  await Bun.write(path.join(quay, "notes", "quay.md"), "---\ntitle: Quay note\n---\n\n# Quay note\n\nThe quay opens at seven.\n");
  const initQuay = Bun.spawnSync(["git", "init", "-q"], { cwd: quay, stdout: "pipe", stderr: "pipe" });
  if (initQuay.exitCode !== 0) throw new Error(`git init: ${initQuay.stderr.toString()}`);
  __setWikiRegistryForTest([{ name: "harbour", root: wiki, source: "extra" }, { name: "quay", root: quay, source: "extra" }]);
});

afterAll(async () => {
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  await rm(dir, { recursive: true, force: true });
});

const copilot: BotConfig = { name: "ivar", dir: "/nonexistent", persona: "", telegramAllowedUserIds: [], slackAllowedUserIds: [], connector: "copilot-sdk", model: "invented-model" };

function app(store: DiscussStore): Hono {
  const a = new Hono();
  registerWikiDiscussRoute(a, { profile: "default", dashboardPort: 4321, claudeModel: "fallback-model", decisionTriageRepoRoots: null } as unknown as Config, {
    store,
    bots: () => [copilot],
    oneShot: async () => ({ result: "It opens at six.", costUsd: 0, toolCalls: [] }) as never,
    surfaceBlocker: async () => null,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    defaultUser: async () => "kari",
    mirror: null,
  });
  return a;
}

const post = (a: Hono, body: unknown) =>
  a.request(WIKI_DISCUSS_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// `turns.touchDiscussTurn` through the namespace: the store's heartbeat.
const real: DiscussStore = { start: startDiscussTurn, finish: finishDiscussTurn, readerLeft: markDiscussReaderLeft, setCard: setDiscussTurnCard, list: listDiscussTurns, heartbeat: (id) => turns.touchDiscussTurn(id) };
const claude: BotConfig = { ...copilot, connector: "claude-sdk" };
const config = { profile: "default", dashboardPort: 4321, claudeModel: "fallback-model", decisionTriageRepoRoots: null } as unknown as Config;
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

/** A finished first turn on the harbour note; its discussion id. */
async function firstTurn(): Promise<string> {
  const first = await post(app(real), { wiki: "harbour", relPath: "notes/harbour.md", question: "When does it open?" });
  return JSON.parse(/event: turn\ndata: (.*)/.exec(await first.text())![1]!).discussionId as string;
}

test("a live turn whose snapshots outlast the stale bound still blocks its discussion, and is not closed", async () => {
  const page = { wiki: "harbour", relPath: "notes/harbour.md" };
  const discussionId = await firstTurn();
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let snapshotting!: () => void;
  const inSnapshot = new Promise<void>((r) => (snapshotting = r));
  const a = new Hono();
  // Bounds in milliseconds: the pre-model step runs 4x the stale bound.
  registerWikiDiscussRoute(a, config, {
    store: real,
    bots: () => [claude],
    heartbeatMs: 40,
    staleRunningMs: 250,
    wikiSnapshot: async (d) => {
      snapshotting();
      await held;
      // The turn reads the page from the snapshot's copy and checks its hash.
      const snap = path.join(dir, "snap");
      await Bun.write(path.join(snap, "notes", "harbour.md"), Bun.file(path.join(d, "notes", "harbour.md")));
      return { kind: "wiki", dir: snap, key: "k", source: d };
    },
    oneShot: async () => ({ result: "At six.", costUsd: 0, toolCalls: [] }) as never,
    surfaceBlocker: async () => null,
    log: quiet,
    defaultUser: async () => "kari",
    mirror: null,
  });
  const live = await post(a, { ...page, discussionId, question: "Still six?" });
  expect(live.status).toBe(200);
  await inSnapshot;
  // The old margin (the 5-minute timeout + 2) has passed since the insert.
  await getDb()`UPDATE wiki_discuss_turns SET created_at = now() - interval '8 minutes' WHERE discussion_id = ${discussionId} AND seq = 2`;
  await Bun.sleep(1000);
  const second = await post(a, { ...page, discussionId, question: "And on Sunday?" });
  expect(second.status).toBe(409);
  expect(((await second.json()) as { reason: string }).reason).toBe("busy");
  expect((await listDiscussTurns(discussionId)).map((t) => `${t.seq}:${t.endState}`)).toEqual(["1:done", "2:running"]);
  release();
  await live.text();
  expect((await listDiscussTurns(discussionId)).map((t) => `${t.seq}:${t.endState}`)).toEqual(["1:done", "2:done"]);
});

test("a running turn whose heartbeat stopped is closed as abandoned by the next turn, whose prompt says so; /chat is told of it first", async () => {
  const page = { wiki: "harbour", relPath: "notes/harbour.md" };
  const discussionId = await firstTurn();
  // The first turn's process "died": its row is running again and its beats stopped.
  await getDb()`UPDATE wiki_discuss_turns SET end_state = 'running', finished_at = NULL, created_at = now() - interval '8 minutes' WHERE discussion_id = ${discussionId}`;
  await Bun.sleep(400);
  const prompts: string[] = [];
  const told: string[] = [];
  const mirror = async (ctx: Parameters<ReturnType<typeof chatWikiMirror>>[0]) => {
    const real = await chatWikiMirror()(ctx);
    return { ...real, abandoned: async (ids: string[]) => void (await real.abandoned!(ids), told.push(...ids)) };
  };
  const conv = await chatState.findOrCreateBotConversation({ userId: "kari", botName: "ivar" });
  const before = chatState.getConversation(conv.id)!.messages.length;
  const a = new Hono();
  registerWikiDiscussRoute(a, config, {
    store: real,
    bots: () => [copilot],
    staleRunningMs: 250,
    oneShot: async (prompt) => {
      prompts.push(prompt);
      return { result: "At six.", costUsd: 0, toolCalls: [] } as never;
    },
    surfaceBlocker: async () => null,
    log: quiet,
    defaultUser: async () => "kari",
    mirror,
  });
  const res = await post(a, { ...page, discussionId, question: "After the crash?" });
  expect(res.status).toBe(200);
  await res.text();
  const rows = await listDiscussTurns(discussionId);
  expect(rows.map((t) => `${t.seq}:${t.endState}`)).toEqual(["1:abandoned", "2:done"]);
  expect(rows[0]!.finishedAt).not.toBeNull();
  expect(told).toEqual([rows[0]!.id]);
  expect(chatState.getConversation(conv.id)!.messages.slice(before).map((m) => m.text)).toEqual(["It opens at six.", "After the crash?", "At six."]);
  expect(prompts[0]).toContain("(abandoned, unfinished)");
  expect(prompts[0]).not.toContain("(running, unfinished)");
});

test("two POSTs on one done discussion that both read it before inserting: one stream, one 409", async () => {
  const page = { wiki: "harbour", relPath: "notes/harbour.md" };
  const first = await post(app(real), { ...page, question: "When does it open?" });
  const turnFrame = /event: turn\ndata: (.*)/.exec(await first.text());
  const discussionId = JSON.parse(turnFrame![1]!).discussionId as string;
  expect((await listDiscussTurns(discussionId)).map((t) => t.endState)).toEqual(["done"]);

  // Both requests list before either inserts; the inserts then run in turn.
  let listed = 0;
  let bothListed!: () => void;
  const barrier = new Promise<void>((r) => (bothListed = r));
  let chain: Promise<unknown> = Promise.resolve();
  const raced: DiscussStore = {
    ...real,
    list: async (id) => {
      const rows = await listDiscussTurns(id);
      if (++listed === 2) bothListed();
      await barrier;
      return rows;
    },
    start: (input, opts) => {
      const next = chain.then(() => startDiscussTurn(input, opts));
      chain = next.catch(() => {});
      return next;
    },
  };
  // Hold the first turn's model call so it is still running when the second inserts.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const a = new Hono();
  registerWikiDiscussRoute(a, { profile: "default", dashboardPort: 4321, claudeModel: "fallback-model", decisionTriageRepoRoots: null } as unknown as Config, {
    store: raced,
    bots: () => [copilot],
    oneShot: async () => {
      await gate;
      return { result: "Still six.", costUsd: 0, toolCalls: [] } as never;
    },
    surfaceBlocker: async () => null,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    defaultUser: async () => "kari",
    mirror: null,
  });
  const [r1, r2] = await Promise.all([post(a, { ...page, discussionId, question: "Still?" }), post(a, { ...page, discussionId, question: "Really?" })]);
  expect([r1.status, r2.status].sort()).toEqual([200, 409]);
  const refused = [r1, r2].find((r) => r.status === 409)!;
  expect(((await refused.json()) as { reason: string }).reason).toBe("busy");
  release();
  await [r1, r2].find((r) => r.status === 200)!.text();
  expect((await listDiscussTurns(discussionId)).map((t) => `${t.seq}:${t.endState}`)).toEqual(["1:done", "2:done"]);
});

test("status loop PR 5: statusRow adds the server's facts to the prompt; no flag, none; the default builder on a page that is not a plan says so and the turn runs", async () => {
  await getDb()`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
  const page = { wiki: "harbour", relPath: "notes/harbour.md" };
  const prompts: string[] = [];
  const asked: string[] = [];
  const engineDeps = (statusFacts?: (p: { wiki: string; relPath: string; text: string }) => Promise<string>) => ({
    store: real,
    bots: () => [copilot],
    oneShot: async (prompt: string) => {
      prompts.push(prompt);
      return { result: "At six.", costUsd: 0, toolCalls: [] } as never;
    },
    surfaceBlocker: async () => null,
    log: quiet,
    defaultUser: async () => "kari",
    mirror: null,
    ...(statusFacts ? { statusFacts } : {}),
  });
  const stubbed = new Hono();
  registerWikiDiscussRoute(stubbed, config, engineDeps(async (p) => {
    asked.push(`${p.wiki}:${p.relPath}`);
    // The page text the turn reads, not anything the request sent.
    return `FACTS-7f3 for ${p.relPath}; page holds «${p.text.includes("opens at six") ? "six" : "?"}»`;
  }));
  const flagged = await post(stubbed, { ...page, question: "Can it close?", statusRow: true });
  expect(flagged.status).toBe(200);
  await flagged.text();
  expect(asked).toEqual(["harbour:notes/harbour.md"]);
  expect(prompts[0]).toContain("## The page's status row");
  expect(prompts[0]).toContain("FACTS-7f3 for notes/harbour.md; page holds «six»");
  const plain = await post(stubbed, { ...page, question: "And now?" });
  await plain.text();
  expect(asked).toHaveLength(1);
  expect(prompts[1]).not.toContain("## The page's status row");
  // Facts text in the body is refused before any turn starts.
  const forged = await post(stubbed, { ...page, question: "Forged?", statusRow: true, statusFacts: "Close the plan?" });
  expect(forged.status).toBe(400);
  expect(prompts).toHaveLength(2);

  // The default builder (no stub): a note is no open plan, which the facts say; the turn still runs.
  const real0 = new Hono();
  registerWikiDiscussRoute(real0, { ...config, statusProdClaimWikis: [], statusLineBehindWikis: [], statusSweepBin: null, statusSweepWikis: [] } as unknown as Config, engineDeps());
  const res = await post(real0, { ...page, question: "Status?", statusRow: true });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("event: done");
  expect(prompts[2]).toContain("This page is not an open plan");
  expect(prompts[2]).toContain("The status run is off for this wiki (STATUS_SWEEP_BIN is not set)");

  // Fix round 1 batch 4: the default builder reads the stored sweep through the status run's store for
  // this config (the one the Status list reads), so an open plan's PRs reach the prompt.
  const planRel = "plans/ferry.mdx";
  await Bun.write(path.join(dir, "harbour", planRel), "---\ntitle: Ferry plan\nplan_status: in-flight\nstatus_date: 2026-11-01\n---\n\n# Ferry plan\n\nThe ferry change is open.\n");
  __resetWikiCacheForTest();
  const cfg = { ...config, statusProdClaimWikis: [], statusLineBehindWikis: [], statusSweepBin: null, statusSweepWikis: [] } as unknown as Config;
  const store = statusSweepDepsFor(cfg).store;
  const readResult = store.readResult;
  const read: string[] = [];
  store.readResult = async (w) => {
    read.push(w);
    return {
      version: 1,
      meta: { checkedAt: "2026-12-12 05:00" },
      report: [{ page: planRel, plan_status: "in-flight", status_date: "2026-11-01", contentHash: "x", jira: [], prs: [{ repo: "example/ferry", number: 77, state: "OPEN", url: "https://github.com/example/ferry/pull/77", title: "Ferry change" }], untracked: [], flags: [] }],
    };
  };
  try {
    const real1 = new Hono();
    registerWikiDiscussRoute(real1, cfg, engineDeps());
    const res1 = await post(real1, { wiki: "harbour", relPath: planRel, question: "Can it close?", statusRow: true });
    expect(res1.status).toBe(200);
    expect(await res1.text()).toContain("event: done");
    expect(read).toEqual(["harbour"]);
    expect(prompts[3]).toContain("Status sweep as of 2026-12-12 06:00 Oslo time");
    expect(prompts[3]).toContain("- example/ferry#77 OPEN");
  } finally {
    store.readResult = readResult;
  }
});

// Class check: the engine passes the wiki's whole rules text to the prompt, which reads from it
// whether an Explore turn lost the Edit-only block (`rulesSplitForEdit`). An empty text or the
// already-split Explore rules would say the turn can propose an edit.
test("status loop PR 5: an Explore status-row turn on a wiki whose rules pair the Edit-only markers says it cannot propose an edit; an Edit turn may", async () => {
  await getDb()`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
  const prompts: string[] = [];
  const a = new Hono();
  registerWikiDiscussRoute(a, config, {
    store: real,
    bots: () => [copilot],
    oneShot: async (prompt: string) => {
      prompts.push(prompt);
      return { result: "At seven.", costUsd: 0, toolCalls: [] } as never;
    },
    surfaceBlocker: async () => null,
    log: quiet,
    defaultUser: async () => "kari",
    mirror: null,
    statusFacts: async () => "FACTS-quay",
  });
  const explore = await post(a, { wiki: "quay", relPath: "notes/quay.md", question: "Can it close?", statusRow: true, mode: "explore" });
  expect(explore.status).toBe(200);
  expect(await explore.text()).toContain("event: done");
  expect(prompts[0]).toContain("FACTS-quay");
  expect(prompts[0]).toContain("This turn cannot propose an edit");
  await getDb()`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
  const edit = await post(a, { wiki: "quay", relPath: "notes/quay.md", question: "Can it close?", statusRow: true, mode: "edit" });
  expect(edit.status).toBe(200);
  expect(await edit.text()).toContain("event: done");
  expect(prompts[1]).toContain("When a line of the page's body is behind these facts, propose the edit");
  expect(prompts[1]).not.toContain("This turn cannot propose an edit");
});

for (const ends of ["answers", "fails"] as const) {
  test(`a thread deleted while its turn runs, and the turn ${ends}: the chat state takes none of its text, and /chat is told`, async () => {
    const asked = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const a = new Hono();
    registerWikiDiscussRoute(a, config, {
      store: real, bots: () => [copilot], surfaceBlocker: async () => null, log: quiet, defaultUser: async () => "kari",
      oneShot: async () => {
        asked.resolve();
        await go.promise;
        if (ends === "fails") throw new Error("the model broke off");
        return { result: "late answer", costUsd: 0, toolCalls: [] } as never;
      },
      mirror: chatWikiMirror(),
    });
    const conv = await chatState.findOrCreateBotConversation({ userId: "kari", botName: "ivar" });
    const held = () => chatState.getConversation(conv.id)!.messages.map((m) => m.text);
    const before = held();
    const events: ChatEvent[] = [];
    const unsubscribe = chatState.subscribe((e) => events.push(e));
    try {
      const res = await post(a, { wiki: "harbour", relPath: "notes/harbour.md", question: "Which thread goes?" });
      await asked.promise;
      const [thread] = await getDb()`SELECT id FROM threads WHERE kind = 'wiki' AND closed_at IS NULL`;
      expect(held()).toEqual([...before, "Which thread goes?"]);
      await deleteThreadById(thread!.id as string);
      go.resolve();
      await res.text();

      expect(held()).toEqual(before);
      expect(events.filter((e) => e.type === "message" && e.message.sender === "bot")).toEqual([]);
      expect(events.filter((e) => e.type === "transient_error")).toEqual([
        { type: "transient_error", conversationId: conv.id, threadId: thread!.id, message: "This thread was deleted, so the message was not kept." },
      ]);
    } finally {
      go.resolve();
      unsubscribe();
    }
  });
}
