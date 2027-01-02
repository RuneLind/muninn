/**
 * Made-up rows as long as real ones, and what `pages-fit-a-phone.spec.ts` and
 * `phone-what-opens.spec.ts` measure them with. No spec of its own.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { formatAnswerHtml } from "../src/web/answer-html.ts";

export const NOW = Date.now();
export const LONG_MODEL = "harbour-model-with-a-name-of-40-letters1";
export const LONG_TOOL = "a_tool_with_a_name_of_fifty_six_letters_in_all (harbour)";
/** No place to break. */
export const WORD = "averyveryverylongnamewithoutanyplacetobreakitatallinthewholeofit_seven";
export const ADDRESS = `/srv/harbour/${"boats_and_cranes_".repeat(6)}list.md`;
export const TITLE = "The harbour's longest title: how a lighthouse, two cranes and a very patient ferry crew learned to share one narrow quay through a whole winter of storms, late boats and visitors who all wanted coffee too";
export const MESSAGE = `The harbour list was read again: ${"a line about boats and berths; ".repeat(9)}the end of the message`;
const ERROR = `The crane did not answer: ${"it was asked again and it was silent. ".repeat(10)}`;

export const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
export const trace = (n: number, more: object) => ({ traceId: id(n), name: "chat", startedAt: NOW - n * 86_400_000, durationMs: 83_000, status: "ok", attributes: {}, ...more });
const TRACES = [
  trace(1, {
    name: "scheduler_tick", botName: "harbourmaster", username: "a.colleague.with.a.long.name",
    attributes: { workUnits: ["watcher:harbour-highlights", "watcher:tide-tables", "goal_checkin", "one_more"], connector: "claude-sdk", model: LONG_MODEL, toolCount: 12, inputTokens: 48_200, outputTokens: 1_900 },
  }),
  trace(2, {}),
  trace(3, { botName: "capra", failure: { own: false, kind: "failed", steps: ["crane"] }, attributes: { quietSkips: 2, toolCount: 1 } }),
];
const span = (key: string, parentId: string | null, name: string, at: number, ms: number, attributes: object = {}) => ({ id: key, parentId, name, kind: parentId ? "span" : "root", status: "ok", startedAt: NOW + at, durationMs: ms, attributes });
const tool = (key: string, name: string, at: number, ms: number, input: object, more: object = {}) => span(key, "b", name, at, ms, { toolName: name, input: JSON.stringify(input), ...more });
const asked = (query: string) => ({ query });
/** The first run: tools of every place in the run. The second: twenty in a row. */
const SPANS: Record<string, object[]> = {
  [id(1)]: [
    span("a", null, "scheduler_tick", 0, 100_000),
    span("b", "a", "watcher:harbour-highlights", 0, 100_000, { connector: "claude-sdk", model: LONG_MODEL }),
    tool("whole", "whole_tool", 0, 100_000, asked("the tool that takes the whole run was asked about cranes")),
    tool("early", "early_tool", 100, 900, asked("the first boat of the week and who was on it")),
    tool("search", "search_boats", 40_000, 20_000, asked("boats that came late to the harbour this week"), {
      searchTrace: { schemaVersion: 1, query: { text: "late boats" }, collections: [{ name: "harbour", candidates: ["Tern", "Auk", "Gull"].map((docTitle, i) => ({ docTitle, documentId: docTitle, kept: true, stages: Object.fromEntries(["faiss", "bm25", "rrf", "ce", "final"].map((s) => [s, { rank: i + 1, score: 0.5 }])) })) }] },
    }),
    span("stage", "search", "index.fetch", 41_000, 10, { synthesized: true }),
    tool("wide", LONG_TOOL, 30_000, 42_000, asked("cranes that nest by the old lighthouse, and since when")),
    tool("late", "yggdrasil-read_source", 99_000, 1_000, { repo: "harbour", path: ADDRESS }),
  ],
  [id(2)]: [
    span("a", null, "chat", 0, 60_000), span("b", "a", "claude", 0, 60_000),
    ...Array.from({ length: 20 }, (_, i) => tool(`t${i + 1}`, `tool_${i + 1}`, i * 2_900, 2_000, asked(`the boat with number ${i + 1}`))),
  ],
};
const LOGS = [
  { ts: new Date(NOW - 5000).toISOString(), level: "error", category: "harbour/berths/list", message: "Short", n: 1 },
  { ts: new Date(NOW).toISOString(), level: "warning", category: "harbour/berths/list", botName: "harbourmaster", message: MESSAGE, boats: 3 },
];
const recent = { kind: "scheduled_task", finishedAt: NOW - 3_600_000 };
const next = { kind: "scheduled_task", bot: "harbour" };
const OVERVIEW = {
  upNext: [
    { ...next, name: "Tide tables", kind: "watcher", nextRunAt: NOW + 600_000 },
    { ...next, name: "Boats that are late at all", kind: "goal_reminder", bot: "capra", nextRunAt: NOW + 44_000_000 },
    { ...next, name: "watcher:harbour-hilights", kind: "watcher", nextRunAt: NOW + 80_000_000 },
    { ...next, name: "A weekly look at every boat that is late to the harbour", nextRunAt: NOW + 81_000_000 },
  ],
  recent: [
    { ...recent, name: "A finished look at every boat that is late to the harbour", bot: "harbourmaster", durationMs: 83_000, costUsd: 0.0123, inputTokens: 48_200, outputTokens: 1_900, model: LONG_MODEL, traceId: id(1), status: "error" },
    { ...recent, name: "Bare" },
  ],
  estimates: {}, errors: [],
};
const RUNNING = [{ requestId: "q", kind: "gardener_drain", name: "A running look at every boat that is late to the harbour", botName: WORD, phase: "clustering", connectorLabel: "Claude SDK", model: LONG_MODEL, startedAt: NOW - 90_000, traceId: id(1), progress: { done: 3, total: 12, currentItem: WORD }, tools: [{ displayName: LONG_TOOL, startedAt: NOW - 1_000 }] }];
const DOCS = [
  { id: `ai/harbour/${TITLE}.md`, source: "youtube", date: "2026-09-02", url: "https://example.com/1", thumbnail_url: "https://example.com/frame.png" },
  { id: "ai/harbour/A second title that is far too long for one line of a phone.md", source: "x-article", date: "2026-09-01", url: "https://example.com/2" },
];
const candidate = { source: "anthropic", kind: "blog", status: "new", score: 0.93, title: TITLE, url: "https://example.com/3", candidateSrc: "Harbour news, the long edition for the whole coast", why: "It is about boats.", createdAt: NOW - 7_200_000 };
const CANDIDATES = [{ ...candidate, id: "1", source: "x", kind: "x-link", metadata: { postUrl: "https://example.com/post" } }, { ...candidate, id: "2", status: "summarized", docId: DOCS[0]!.id }];
const USAGE = { configured: true, reachable: true, baseUrl: "http://127.0.0.1:9", rows: [{ label: "What the boats burned", value: "$1,234.56 of $2,000.00 in 7 days", note: "over the last seven days", caveat: "one boat is not counted" }], errors: [] };
const MARKDOWN = `## Boats of the harbour

The list is at https://example.com/${"boats_and_cranes_".repeat(5)}list.html and \`${ADDRESS}\` has the rest.

| Boat | From | What it carried | \`when_it_came_to_the_harbour\` | Who |
|---|---|---|---|---|
| Tern | \`north_harbour_of_the_old_town\` | Salt, rope and four crates of lamps | **\`early_in_the_morning_tide\`** | The crew of the ferry |

One more line.
`;
const KINDS = ["boats", "cranes", "ropes", "tides", "maps", "lamps", "winds", "ferries", "berths", "buoys", "nets"];
const GRAPH = { nodes: KINDS.map((k, i) => ({ id: `d${i}`, title: `A page about ${k}`, category: `harbour/${k}`, community: i % 3 })), edges: [{ source: "d0", target: "d1", similarity: 0.8 }], communities: [], stats: {} };
const TOOLS = Array.from({ length: 40 }, (_, i) => ({ name: i ? `list_boats_${i}` : "a_tool_with_a_name_of_fifty_six_letters_and_not_one_space", description: "Lists every boat", inputSchema: { type: "object", properties: { quay: { type: "string" }, only: { type: "string", enum: ["late", "early"] }, more: { type: "object" } } } }));
const LIVE_RUN = {
  job: { traceId: "t1", status: "running", startedAt: NOW - 60_000, logs: [] },
  spans: [span("a", null, "analysis", -50_000, 40_000), span("b", "a", `mcp__${LONG_TOOL}`, -40_000, 12_000, { toolName: "x" })],
};

const instance = { name: "harbour", displayName: "The harbour", projectPath: "/srv/harbour", status: "stopped", port: 7, botName: "harbourmaster" };
const DAYS = Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${21 + i}`, count: 3 + i, mainTokens: 900, haikuTokens: 200, watcherTokens: 100, tokens: 1_200 }));
const from = (value: string, origin = "config") => ({ value, origin });
const MODELS = {
  selectedBot: "harbour", generatedAt: NOW,
  machine: { hostname: "quay", schedulerEnabled: true, wikiReadonly: false, wikiWriteOwner: true, bots: [{ name: "harbour", polling: true }], wikis: [{ name: "harbour", source: "bot" }], wikisKnown: true, readonlyRoots: [], readonlyRootsUnmatched: [], modelRoots: [], readonlyRootsClosed: [], modelRootsUnmatched: [], modelRootsRefused: [], vertex: { enabled: false, projectId: null, projectIdSource: null, region: null, regionSource: null, baseUrl: null, perModelRegions: [], note: "off" } },
  bots: [{ name: WORD, connector: from("openai-compat"), model: from(LONG_MODEL), haikuBackend: from("cli", "default"), usedChatModels: [WORD], mismatchModels: [WORD], mismatch: true }, { name: "tern", connector: from("openai-compat"), model: from(LONG_MODEL), haikuBackend: from("cli", "default"), mismatchModels: [WORD], mismatch: true }, { name: "harbour", connector: from("claude-sdk"), model: from(LONG_MODEL), thinkingMaxTokens: 8_000, haikuBackend: from("anthropic", "env"), haikuBackendReason: "The process says so.", chain: [{ source: "config", label: "The bot's own file", value: null, detail: "not set", wins: false }, { source: "env", label: "The process", value: "anthropic", detail: "HAIKU_BACKEND", wins: true }], usedChatModels: [LONG_MODEL], usedHaikuModels: ["harbour-small"], mismatch: false, mismatchModels: [], rawConfig: { connector: "claude-sdk", model: LONG_MODEL } }],
  roles: [{ role: "Summaries", bot: "harbour", origin: "env", note: "takes slides too", noteOk: true, overrideKey: "summarizer", editKind: "bot" }],
  wikiSynthesis: [{ wiki: "harbour", source: "bot", bot: "harbour", connector: "claude-sdk", model: LONG_MODEL, origin: "config" }],
  pipeline: [{ job: "Goals and memories", backend: "anthropic", model: from("harbour-small", "default"), note: "after each turn", used: ["harbour-small"] }],
};
const BACKLOG = {
  byCollection: [{ collection: "harbour-papers", source: "harbour", label: "Papers", total: 40, ingested: 28, queued: 12 }], total: 40, ingested: 28, queued: 12, wikiUrlCount: 28, generatedAt: NOW, running: false, offered: 4, remaining: 8, offeredStillQueued: 4, dismissed: 1, dismissedByCollection: { "harbour-papers": 1 },
  fresh: 3, freshBySource: [{ label: "Papers", count: 3, collection: "harbour-papers" }], freshWindowDays: 7, minClusterSize: 3, lastBacklogRun: null, weeklyRun: null, watcherSeeded: true, gardenerEnabled: true, watcher: { id: "w", enabled: true, lastRunAt: NOW - 86_400_000, nextRunAt: NOW + 86_400_000, forceQueued: false }, progress: null, interrupted: null, batchSize: 40, maxProposals: 5,
};
const outcome = { total: 12, summarized: 5, dismissedManual: 4, dismissedExpired: 2, dismissedSwept: 0, dismissedUnknown: 0, dismissedOther: 0, error: 1, acceptanceRate: 0.45 };

const TALK = { id: "c", type: "web", botName: "harbourmaster", userId: "u1", username: "ann" };

/** Days as `/plans/river` counts them. */
const TODAY = Math.floor(NOW / 86_400_000);
const river = (slug: string, title: string, state: string, stream: string, back: number, more = {}) => ({
  slug, title, url: `/wiki?wiki=harbour&relPath=plans/${slug}.mdx`, state, stream, born: TODAY - back, work: [[TODAY - back, 60], [TODAY - back + 2, 200]], merged: [[TODAY - back + 2, `boats#${back}`]],
  stillDays: state === "still" ? back - 2 : null, stillFrom: state === "still" ? "merged" : null, tags: ["cranes"], note: null, steps: 0, firstStep: null, costUSD: null, ...more,
});
const RIVER = {
  generatedAt: NOW, today: TODAY, standstill: { known: true, reason: null }, history: { known: false, reason: ERROR }, warnings: [`plans/streams.yaml names the colour ${WORD}.`],
  streams: [{ key: "s0", name: "Boats and cranes of the whole harbour", color: "blue" }, { key: "s1", name: WORD, color: "olive" }],
  plans: [river("cranes", TITLE, "moving", "s0", 9), river("lamps", "Lamps", "still", "s0", 60, { steps: 2, firstStep: "Choose the third." }), river("ferry", WORD, "still", "s1", 90), river("quay", "Quay", "shipped", "s1", 120), river("shed", "Shed", "dropped", "s0", 100)],
};
const ANSWERS: Record<string, unknown> = {
  "/api/plans/river": RIVER,
  "/api/bots": { bots: ["harbour", "harbourmaster"] }, "/api/research/bots": { bots: [{ name: "harbour" }] }, "/api/models/overview": MODELS,
  "/api/stats": { messagesToday: 12, totalMessages: 48_200, memoriesCount: 1_204, activeGoalsCount: 1, completedGoalsCount: 2, scheduledTasksCount: 1, totalTokens: 48_200_000, tokensToday: 1_900, watcherTokensToday: 300, watcherTokensTotal: 1_200_000, avgResponseMs: 8_300, messagesByDay: DAYS, tokensByDay: DAYS },
  "/api/users/u1/overview": { messagesByDay: DAYS, tokensByDay: DAYS, avgResponseMs: 8_300, modelDistribution: [{ model: LONG_MODEL, count: 12 }], recentActivity: [{ type: "message_in", timestamp: NOW - 60_000, text: "Ferry" }, { type: "error", timestamp: NOW - 720_000, text: ERROR, durationMs: 83_000 }, { type: "message_out", timestamp: NOW - 800_000, text: WORD, inputTokens: 1_200 }] },
  "/api/memsearch-stats": { totalMemories: 1_204, withEmbeddings: 1_200, uniqueUsers: 3, uniqueTags: 12 },
  "/api/trace-filters": { bots: ["harbour"], types: ["chat", "scheduler_tick"] }, "/api/trace-stats": { totalTraces: 3, avgDurationMs: 83_000, errorCount: 1, sleptCount: 1, byName: { chat: { count: 2, avgMs: 60_000 } } },
  "/api/sync/status": { repos: [{ name: "harbour", mode: "wiki", path: "/srv/harbour", branch: "main", onDefaultBranch: true, upstream: "origin/main", upstreamFallback: false, ahead: 1, behind: 0, dirtyCount: 2, warnings: [], remoteCommitMs: NOW, lastFetchMs: NOW, state: "ahead", tone: "warning", label: "1 to push", dryRun: false, committed: [], deferredFiles: [], denied: [], rebased: false, pushed: false, actions: [], durationMs: 900, lastRunMs: NOW, lastSuccessMs: NOW }, { name: WORD, mode: "wiki", ahead: 0, behind: 1, dirtyCount: 2, state: "ok", warnings: [`The folder ${ADDRESS} is a wiki too`] }], warnings: [], errors: [], configured: true, unsynced: [] },
  "/api/wiki/decision-triage/overview": { pass: { modelOff: false, model: LONG_MODEL, hour: 5, on: true, why: null, covered: ["harbour"], skipped: [] }, wikis: [{ wiki: "harbour", lastRun: { at: NOW, outcome: "ran", reason: "", cards: 3, model: LONG_MODEL, codeFacts: 2 }, reposNotFound: [], nextDueAt: NOW + 3_600_000 }] },
  "/api/wiki/sources/overview": { wikis: [{ wiki: "harbour", now: NOW, pill: { tone: "ok", label: "Fresh", red: 0, amber: 0 }, entries: [], html: "<p>Every source was read today.</p>" }] },
  "/api/summaries/factcheck/result": { result: null, stale: null }, "/api/summaries/links/options": { available: true },
  "/api/summaries/new": { summaries: [{ source: "youtube", docId: DOCS[0]!.id, counted: 17, had: 3, part: 11, comparedAt: NOW }] },
  "/api/summaries/new/doc": { waiting: false, comparison: null },
  "/api/summaries/factcheck/badges": { badges: [{ source: "youtube", docId: DOCS[0]!.id, bad: 1, total: 4 }] },
  "/api/anthropic/candidates/stats": { byKind: [{ source: "anthropic", kind: "blog", ...outcome }], byBand: [{ band: 0.9, ...outcome }], suggestedFloors: [{ kind: "blog", suggestedFloor: 0.7 }], recent: { windowDays: 7, since: "2026-12-20", target: 0.3, repackaging: { cap: 0.4, since: "2026-12-01", floored: false }, bySource: [{ source: "x", captured: 9, pending: 2, triaged: 7, summarized: 3, dismissedManual: 3, dismissedAuto: 1, error: 0, acceptanceRate: 0.43 }] } },
  "/api/wiki/ingest-backlog": BACKLOG,
  "/api/wiki/gardener/added": { on: true, pages: [{ id: "1", title: "A paper on cranes", relPath: "sources/cranes.md", source: { collection: "harbour-papers", url: "https://example.com/4" }, addedAt: NOW, state: "added", exists: true, undoBegun: false, linkedFrom: [{ title: "Cranes", relPath: "concepts/cranes.md" }], uncommitted: false, factcheck: null }] },
  "/api/wiki/linter-findings": { findings: [{ check: "broken-link", relPath: `notes/${WORD}.md`, line: 12, message: `The page names ${WORD}` }, { check: "broken-link", relPath: "notes/lamps.md", message: "The page names a crane that is not there" }], counts: { "broken-link": 2 }, generatedAt: NOW },
  "/api/activity": { events: [] },
  "/api/memsearch": { results: [{ content: "In May the crane by the quay is painted.", summary: "The crane by the quay", tags: ["cranes"], username: "harbourmaster", similarity: 0.8 }] },
  "/chat/me": { mode: "local" }, "/chat/bots": { bots: [{ name: "harbourmaster", showWaterfall: true }], connectors: [] }, "/chat/knowledge-config": { viewableCollections: [] },
  "/chat/bot-preferences/harbourmaster/default-user": { userId: null }, "/chat/preferences/u1/harbourmaster": { connectorId: null },
  "/chat/conversations": { conversation: { ...TALK, messages: [] } }, "/chat/threads/u1/harbourmaster": { threads: [{ id: "t", name: "main", kind: "chat", messageCount: 2 }] },
  "/chat/conversations/c/messages": { messages: [{ id: "m1", threadId: "t", sender: "user", text: "Which boats are late?", timestamp: NOW - 60_000 }, { id: "m2", threadId: "t", turnId: "m1", sender: "bot", text: formatAnswerHtml(MARKDOWN), timestamp: NOW }] },
  "/chat/context-usage/u1/harbourmaster": { inputTokens: 48_200, outputTokens: 1_900, contextWindow: 200_000 }, "/chat/tool-usage/u1/harbourmaster": { tools: [] }, "/chat/mcp-status/harbourmaster": { servers: [] },
  "/api/memories/user/u1": { memories: [] }, "/api/goals/u1": { goals: [] }, "/api/scheduled-tasks/u1": { tasks: [] },
  "/api/users": { users: [{ userId: "u1", username: "a.colleague.with.a.long.name", platform: "web", messageCount: 1_234_567, memoryCount: 2_345_678, threadCount: 3_456_789, lastActive: NOW, firstSeen: NOW - 9_000_000, activeGoalCount: 4_567_890, scheduledTaskCount: 5_678_901, totalTokens: 48_200 }] },
  "/api/connectors": { connectors: [{ id: "c1", name: "claude-sdk harbour", description: "For the bot at the harbour", connectorType: "claude-sdk", model: LONG_MODEL, timeoutMs: 600_000, createdAt: NOW, updatedAt: NOW }, { id: "c2", name: WORD, connectorType: "openai-compat", model: WORD, baseUrl: `http://127.0.0.1:9${ADDRESS}`, createdAt: NOW, updatedAt: NOW }] },
  "/api/attention": { items: [{ tone: "warning", text: "The crane did not answer", times: 3, actionHref: "/traces", actionLabel: "Trace →" }], errors: [] },
  "/api/answer-checks": { outcomes: [{ state: "done", count: 3 }, { state: "failed", count: 1 }], marks: {}, medianMs: 2_100, slowestMs: 4_000, answersWithRed: 1, longAnswers: 0, redCount: 1, reds: [{ messageId: "m", createdAt: NOW, botName: "harbour", title: "Cranes", heading: "What they lift", claim: "A crane lifts ten lamps.", sentence: "A crane lifts nine lamps." }] },
  "/api/slack-analytics": { totalMessages: 12, uniqueUsers: 1, totalPersonalMemories: 3, totalSharedMemories: 1, platformBreakdown: [{ platform: "slack_dm", messages: 12, users: 1 }], users: [{ userId: "u1", username: "harbourmaster", primaryPlatform: "slack_dm", messageCount: 12, personalMemories: 3, sharedMemories: 1, lastSeen: NOW }] },
  "/api/memories": { memories: [{ id: "1", userId: "u1", scope: "shared", summary: "The crane by the quay is painted in May", content: "In May.", tags: ["cranes"], createdAt: NOW - 86_400_000 }] },
  "/api/goals": { goals: [{ id: "1", userId: "u1", status: "active", title: "Mend the lamp on the quay", tags: ["lamps"], deadline: NOW + 86_400_000, createdAt: NOW - 86_400_000 }] },
  "/api/tasks": { tasks: [{ id: "1", userId: "u1", title: "Tide tables", taskType: "reminder", enabled: true, scheduleHour: 7, scheduleMinute: 5, nextRunAt: NOW + 600_000, createdAt: NOW }] },
  "/api/watchers": { watchers: [{ id: "1", userId: "u1", name: "harbour-highlights", type: "email", enabled: true, intervalMs: 3_600_000, lastRunAt: NOW - 60_000, config: {}, createdAt: NOW }] },
  "/api/serena/instances": { instances: [
    instance,
    { ...instance, name: "late", projectPath: ADDRESS, status: "error", startedAt: NOW - 9_000_000, error: "The program ended with code 1: it could not find the list of cranes, so nothing was started there" },
    { ...instance, name: "quay", status: "running", startedAt: NOW - 9_000_000, mcpUrl: "http://127.0.0.1:9/mcp", dashboardUrl: "http://127.0.0.1:9/board" },
  ], proxy: { running: true, mcpUrl: "http://127.0.0.1:9/mcp", toolCount: 140, serverCount: 12 } },
  "/api/indexing/overview": { total: 1, generatedAt: NOW, tiles: [{ label: "Healthy", value: "1 / 1", sub: "no failures" }], classes: [{ key: "scheduled", title: "Scheduled & tracked", subtitle: "Jobs with a schedule", rows: [{ collection: "harbour-papers", loaded: true, attention: "stale", lastRelative: "2 h ago", lastDuration: "3m", medians: [{ duration: "4m", variant: "incremental" }], nextScheduled: "05:00", nextRelative: "in 3 h", job: "harbour-nightly" }] }], errors: [] },
  "/api/wiki/proposals": { proposals: [{ id: "1", topicKey: "cranes", title: "Cranes and lamps", kind: "topic", mode: "create", targetPath: "concepts/cranes-and-lamps.md", status: "pending", createdAt: NOW - 3_600_000, resolvedAt: null, rationale: "Two papers say the same of cranes.", sourceDocs: [{ collection: "harbour-papers", docId: "a.md", title: "A paper on cranes", url: "https://example.com/4" }], previewHtml: "<p>A crane lifts a lamp.</p>", diff: null }] },
  "/api/wiki/graph": {
    issueLookup: { available: true }, edges: [],
    nodes: [{ id: "i", lane: "issue", hop: 0, tracker: "jira", key: "HARBOUR-1234", label: "HARBOUR-1234", url: "https://example.com/5", pageCount: 2, planPages: [{ relPath: "plans/a.md", title: "A plan for the cranes" }], stampedCount: 1, lastActivityMs: NOW, prRefs: ["harbour/boats#12"], title: "The crane stops", status: "In Progress", category: "active", known: true }],
    keylessPages: [{ id: "p", lane: "page", hop: 0, relPath: "notes/lamps.md", title: "Notes on lamps", type: "note", pageTimeMs: NOW, prRefs: [], plan: false }],
  },
  "/api/slides/search": { slides: 1, videos: 1, cut: false, kinds: { chart: 1 }, categories: { harbour: 1 }, ofSlides: 9, ofVideos: 3, ms: 2, hits: [{ src: "youtube", id: "a", second: 83, title: "How a tide is measured", author: "Harbour school", date: "2026-09-02", url: "https://example.com/6", line: "The tide at noon", marks: [], more: 2 }] },
  "/api/traces": { traces: TRACES },
  ...Object.fromEntries(Object.entries(SPANS).map(([k, spans]) => [`/api/traces/${k}`, { spans }])),
  "/api/logs/dates": { dates: ["2026-09-02"] }, "/api/logs": { entries: LOGS },
  "/api/agents/overview": OVERVIEW,
  "/api/summaries/documents": { documents: DOCS },
  "/api/anthropic/candidates": { candidates: CANDIDATES, authorTiers: null },
  "/api/search/health": { status: "ok" },
  "/api/research/bot-collections": { collections: [] },
  "/api/search/collections": { collections: [{ name: `a-collection-with-${LONG_MODEL}`, document_count: 3, chunk_count: 3, embedding_count: 3 }] },
  "/api/search/search": { results: [{ title: TITLE, collection: "harbour", relevance: 0.75, confidenceBand: "medium", matchedChunks: [{ content: "Neap tide", relevance: 0.75 }], metadata: {} }], reranked: true },
  "/api/claude-usage/overview": USAGE,
  "/api/graph/collections": { collections: [{ name: "harbour" }] }, "/api/graph/similarity": GRAPH,
  "/api/mcp/bots": { bots: ["harbour"] }, "/api/mcp/config": { mcpServers: { quay: {} } }, "/api/mcp/connect": { tools: TOOLS, serverInfo: { name: "quay", version: "1" } },
  "/api/benchmark/cells/live/t1": LIVE_RUN,
};

/**
 * Pages the server draws from what this machine has: slides and shelves in a folder, a day, a draft, the benchmark's
 * tables. Drawn by their own functions with made-up rows, by bun, as the server does; a spec runs under node.
 */
export function drawnPages(): Record<string, string> {
  const run = {
    id: "r1", issueKey: "HARBOUR-1234", candidatePath: "reports/harbour-1234.md", goldPath: "gold/HARBOUR-1234.md", goldContentHash: "a".repeat(64), judgePromptVersion: "judge-v4", judgeModel: LONG_MODEL, startedAt: NOW, finishedAt: NOW, status: "done", error: null, wallclockMs: 83_000,
    inputTokens: 123_456, outputTokens: 12_345, judgeResult: { goldClaims: [{ id: "C1", claim: `The crane stops, as ${ADDRESS} says`, section: "Cranes", highlighted: true, verdict: "found", evidenceQuote: ADDRESS, notes: "" }], stats: { totalClaims: 1, found: 1 } },
    hitRate: 0.5, highlightedRate: 0.5, foundCount: 2, partialCount: 1, missingCount: 3, highlightedTotal: 4, highlightedFound: 2, treatment: null, fullPromptHash: "b".repeat(64), modelSnapshotId: LONG_MODEL, parentRunId: null,
  };
  const said = { headline: "The late ferry is found", url: "https://example.com/7", posts: 3, accounts: ["quay"] };
  const day = {
    day: "2026-12-25", now: "2026-12-27", today: false, previous: "2026-12-24", next: { day: "2026-12-26", today: false }, timeZone: "Europe/Oslo", quiet: false,
    saves: { lead: { title: TITLE, text: "It is about boats.", relPath: "sources/boats.md", noPage: null, url: "https://example.com/8", savedAt: NOW, slide: null }, also: [{ title: "Lamps on the quay", text: "They are lit at dusk.", relPath: null, noPage: "waiting", url: null, savedAt: NOW, slide: null }] },
    news: { fresh: [said], told: [said], compared: true, anthropic: [] }, newsKeptDays: 30, drafts: [{ name: "Cranes", drafts: 2 }], failedRuns: 1, lateWatchers: 1,
    alerts: { urgent: [], mails: [{ sender: "The harbour office", text: "The crane is painted on Friday." }], failedRuns: 0, others: [], unlisted: 0, heldUnread: false, sentUnread: false },
    follows: { upTo: "2026-12-25", themes: [{ id: "t", name: "Cranes", week: 4, normal: 1, isNew: false }] }, needs: [{ title: "What a crane may lift", to: { theme: "t" }, sources: 3 }],
  };
  const shelf = { title: "An older paper on tides", text: "It explains the neap tide.", relPath: "sources/tides.md", saved: "2026-09-12", slide: null, because: "It is about cranes too." };
  const draft = {
    draftId: "d1", bot: "harbour", status: "ready", template: "bug", depth: "skisse", notes: "The crane stops at noon.", extra: "", markdown: MARKDOWN, excludeDocIds: [], keyVerdicts: [{ key: "HARBOUR-1234", state: "verified", url: "https://example.com/5" }],
    citations: [{ n: 1, collection: "harbour", docId: "a", title: "A paper on cranes", badge: "Docs", relevance: 0.8, url: "https://example.com/4" }], markdownFlags: [{ kind: "html", line: 3, sample: "<br>" }], retrievalCoverage: "low_confidence", coverage: "low_confidence", retrievalQuestion: "Why does the crane stop?",
    error: null, source: "thread", threadId: "t", threadName: "Cranes", threadUserId: "u1", messageId: "m", savedAt: NOW, createdAt: NOW, updatedAt: NOW, title: "The crane stops at noon",
  };
  const hit = { videoId: "a", title: TITLE, channel: "Harbour school", durationSec: 1_383, viewCount: 48_200, score: 0.9, why: "It shows how a crane is built.", query: "cranes", rank: 1, state: "new", details: null };
  const shelves = [{ runId: "r", seedSource: "youtube", seedDocId: "a", seedTitle: "Cranes for beginners", seedVideoId: "b", seedCategory: "harbour", seedDate: "2026-09-02", queries: [{ query: "cranes", why: "The same subject" }], searched: 9, known: 2, origin: "category", failed: 0, createdAt: NOW, hits: [hit, { ...hit, videoId: "c", rank: 2, title: "Lamps on the quay" }] }];
  const label = `${LONG_MODEL}-${LONG_MODEL}`;
  const D = 86_400_000, start = Date.UTC(2026, 11, 20, 23), days = (n: number, length = 1) => ({ day: "", startsAt: start + n * D, endsAt: start + (n + length) * D });
  const failing = { botName: WORD, tool: LONG_TOOL, calls: 1_200, failed: 3, empty: 0, unknown: 4, unjudged: 0 };
  const report = {
    generatedAt: start + 1.5 * D, messageDays: 90, traceDays: 7, errors: [],
    users: { from: "2026-12-10", weeks: [{ ...days(-14, 7), users: 0 }, { ...days(-7, 7), users: 3 }, { ...days(0, 7), users: 12 }] },
    turns: { from: "2026-12-19", failedFrom: "2026-12-20", days: [{ ...days(-3), turns: 0, failed: 0 }, { ...days(-2), turns: 4, failed: 1 }, { ...days(1), turns: 1_207, failed: 21 }] },
    thumbsDown: { total: 9, answers: [{ botName: WORD, votedOn: "2026-12-21", conversation: "/usage/conversation/c1?answer=a#answer" }, { botName: "harbour", votedOn: "2026-12-21", conversation: null }] },
    tools: { from: "2026-12-15", total: 9, clean: 4, undecided: 2, tools: [failing, { ...failing, tool: WORD, empty: 12 }, { ...failing, botName: null, tool: null, unknown: 1_197, unjudged: 1_200 }] },
  };
  const line = { position: 1, sender: "user", content: `Which boats are late? ${WORD}`, createdAt: start, thumbsDown: false, linked: false };
  const talk = {
    botName: WORD, page: 2, pages: 3, votedPages: [2, 3], answerPage: 3,
    messages: [line, { ...line, position: 2, sender: "bot", content: `${MARKDOWN}\n\`\`\`\ncrane --lift ${WORD}\n\`\`\`\n\n${WORD}`, thumbsDown: true, linked: true }, { ...line, position: 3, sender: "failure", content: ERROR }],
  };
  const plan = { slug: "cranes", title: TITLE, planStatus: "in-flight", statusDate: "2026-12-20", statusNote: "Two of three cranes are painted.", followupsOpen: true, movesYou: 1, movesYouSteps: ["Choose the colour of the third"], priority: "p1", tags: ["cranes"], relPath: "plans/cranes.mdx", mtimeMs: NOW, hash: "c".repeat(64) };
  const plans = { now: NOW, readonly: false, source: { root: "/srv/harbour", plans: [plan, { ...plan, slug: WORD, title: "Lamps", planStatus: "proposed", movesYou: 0, movesYouSteps: [] }], queue: { order: {}, hash: "" }, warnings: [] }, ledger: { fetchedAt: NOW, baseUrl: "http://127.0.0.1:9", urlConfigured: true, ledgerConfigured: true, reachable: true, generatedAt: null, refreshedAt: null, plans: [], errors: [] } };
  const asks = {
    plans, list: [[run], [{ issueKey: "HARBOUR-1234", title: TITLE }], [{ path: "/x", label }]],
    evals: [{ id: "e1", status: "done", startedAt: NOW, targetFilter: null, queryCount: 12, metrics: null }],
    detail: [run, [{ ...run, id: "c1", parentRunId: "r1" }]],
    live: { traceId: "t1", issueKey: "HARBOUR-1234", treatmentLabel: label, startedAt: NOW - 60_000, status: "running", logs: [] },
    day, place: { wiki: "harbour", owner: "harbourmaster" }, shelf, drafts: { kind: "list", drafts: [draft], savedOnly: true, limit: 50, limitParam: null, capped: false }, draft: { kind: "draft", draft }, discover: { shelves, hidden: 0 }, report, talk,
  };
  return JSON.parse(execFileSync("bun", ["--no-env-file", "-e", `
    const a = ${JSON.stringify(asks)};
    const [l, r, d, v, s, sl, j, w, dc, t, u, g, p, c, b] = await Promise.all(["benchmark/list", "benchmark/retrieval-list", "benchmark/detail", "benchmark/live", "search", "search-slides", "jira", "wiki-board", "summaries-discover", "day", "usage", "wiki-gardener", "plans"].map((f) => import("./src/dashboard/views/" + f + "-page.ts")).concat(import("./src/chat/views/page.ts"), import("./src/plans/board.ts")));
    const today = t.renderDayPage(a.day, a.place), m = await import("./src/dashboard/views/wiki-map-page.ts");
    process.stdout.write(JSON.stringify({
      "/benchmark": await l.renderBenchmarkListPage(...a.list), "/benchmark/retrieval": r.renderRetrievalListPage(a.evals),
      "/benchmark/runs/r1": d.renderBenchmarkDetailPage(...a.detail), "/benchmark/cells/live/t1": await v.renderBenchmarkRunLivePage(a.live),
      "/search": await s.renderSearchPage({ slides: true }), "/search/slides": await sl.renderSearchSlidesPage({ slides: true }),
      "/jira": await j.renderJiraPage(a.drafts), "/jira?draft=d1": await j.renderJiraPage(a.draft), "/wiki/issues": await w.renderWikiBoardPage({ wiki: "harbour", label: "Jira" }),
      "/summaries/discover": await dc.renderSummariesDiscoverPage(a.discover), "/": today.first + today.rest(a.shelf),
      "/usage": u.renderUsagePage(a.report, { role: null, logged: true }), "/usage/conversation/c1": u.renderConversationPage(a.talk, null, "a"),
      "/wiki/gardener": await g.renderWikiGardenerPage({ wikiBots: ["harbour"], selected: "harbour" }), "/plans": await p.renderPlansPage(b.buildBoardPayload(a.plans)), "/plans/river": await (await import("./src/dashboard/views/plans-river-page.ts")).renderPlansRiverPage(),
      "/chat?as=user": await c.renderChatPage({ role: "user" }),
      "/wiki/map": await m.renderWikiMapPage({ wiki: "harbour" }), "/wiki/map?wiki=bare": await m.renderWikiMapPage({ wiki: "bare", refusal: "This wiki has no map." }),
      "/api/wiki/page-map": JSON.stringify(await (await import("./src/dashboard/views/page-map/map-fixture.ts")).harbourAnswer()),
    }));
  `], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", maxBuffer: 20_000_000 }));
}

/** The pages' answers, and a clock that stands: «in 10m» says the same at every width. `answers` takes the place of one. */
export async function serve(page: Page, answers: Record<string, unknown> = {}): Promise<void> {
  const all = { ...ANSWERS, ...answers };
  await page.clock.setFixedTime(NOW);
  // Without a made-up answer a test would hang on what this machine keeps. Only the build's own mark comes from the server.
  await page.route((u) => /^\/(api|chat)\//.test(u.pathname) && u.pathname !== "/api/dashboard-build-hash", async (r) => {
    expect.soft(`${r.request().method()} ${r.request().url()}`, "has a made-up answer in phone-fixture.ts").toBe("");
    await r.abort();
  });
  await page.routeWebSocket("**/chat/ws", (ws) => ws.send(JSON.stringify({ type: "snapshot", conversations: [{ ...TALK, messages: [] }] })));
  await page.route((u) => u.pathname === "/chat/events", (r) => r.fulfill({ contentType: "text/event-stream", body: "\n\n" }));
  await page.route((u) => u.pathname.startsWith("/api/frames/"), (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
  await page.route((u) => u.pathname in all, (r) => r.fulfill({ json: all[new URL(r.request().url()).pathname] }));
  await page.route((u) => u.pathname.startsWith("/api/") && u.pathname.includes("/document/"), (r) => r.fulfill({ json: { id: "Boats.md", text: r.request().url().includes("Breaks.md") ? MARKDOWN.replaceAll("_", "-") : MARKDOWN } }));
  await page.route((u) => u.pathname === "/api/events", (r) => r.fulfill({ contentType: "text/event-stream", body: `event: agent_runs\ndata: ${JSON.stringify(RUNNING)}\n\n` }));
  await page.route("https://example.com/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
  // Graph's library comes from the net. In its place one with its default size, the window's, and its two setters.
  await page.route("https://cdn.jsdelivr.net/**", (r) => r.abort());
  await page.addInitScript(() => {
    (window as unknown as { ForceGraph: unknown }).ForceGraph = () => (box: HTMLElement) => {
      const canvas = box.appendChild(document.createElement("canvas"));
      canvas.style.cssText = `display: block; width: ${innerWidth}px; height: ${innerHeight}px`;
      const graph: object = new Proxy({}, { get: (_, name) => (value: unknown) => {
        if (name === "width" || name === "height") canvas.style[name] = `${value}px`;
        return name === "graphData" && !value ? { nodes: [], links: [] } : graph;
      } });
      return graph;
    };
  });
}

/** One row for each list, with a word that has no place to break in every part. */
export const WORDS: Record<string, unknown> = {
  "/api/traces": { traces: [trace(1, { name: WORD, botName: WORD, username: WORD, attributes: { connector: WORD, model: WORD, toolCount: 1 } }), trace(2, { name: "scheduler_tick", attributes: { workUnits: [WORD, WORD] } })] },
  "/api/logs": { entries: [{ ts: new Date(NOW).toISOString(), level: "error", category: WORD, botName: WORD, message: WORD }] },
  "/api/agents/overview": { ...OVERVIEW, upNext: [{ ...next, name: WORD, bot: WORD, nextRunAt: NOW + 80_000_000 }], recent: [{ ...OVERVIEW.recent[0], name: WORD, bot: WORD, model: WORD }] },
  "/api/summaries/documents": { documents: [{ ...DOCS[0], id: `${WORD}/harbour/${WORD}.md` }] },
  "/api/anthropic/candidates": { candidates: [{ ...candidate, id: "1", source: WORD, title: WORD, candidateSrc: WORD, why: WORD }, { ...candidate, id: "2", title: WORD, status: "summarized", docId: "x" }], authorTiers: null },
};

/** Runs of a plain day: one of today, whose time has no date, one that failed, three jobs in one, and long values beside each other. */
export const DAY = [
  trace(1, { name: "scheduler_tick", attributes: { workUnits: ["watcher:email"] } }),
  trace(0, {}),
  trace(3, { status: "error", attributes: { toolCount: 1 } }),
  trace(4, { name: "scheduler_tick", botName: "harbour-masters", username: "ferry-crew colleague", durationMs: 700, attributes: { workUnits: ["watcher:tides", "watcher:email", "goal_checkin"], connector: "openai-compat", model: "tides/harbour-2.5-cranes-large", toolCount: 25, inputTokens: 134_000, outputTokens: 11_300 } }),
  trace(5, { name: WORD }),
];

/** With wide letters the first has room only when a person's name breaks at a space, the second when a model's name of 25 letters may break. */
export const TIGHT = [["tides/harbour-2.5-cranes", "ferry crew of quay7"], ["tides/harbour-2.5-cranes7", "ferry.crew"]].map(([model, username], i) =>
  trace(4 + i, { name: "scheduler_tick", botName: "harbour-masters", username, durationMs: 700, status: "error", failure: { own: false, kind: "failed", steps: ["crane"] }, attributes: { workUnits: ["watcher:tides", "watcher:email", "goal_checkin"], connector: "openai-compat", model, toolCount: 25, inputTokens: 134_000, outputTokens: 11_300 } }));

/** Events of Status, put in by the page's own function. */
export const events = (page: Page) => page.evaluate(([error, now]) => {
  const add = (window as unknown as { addEvent: (e: object) => void }).addEvent;
  add({ id: "e1", type: "error", timestamp: now, text: error, botName: "harbourmaster", username: "a.colleague.with.a.long.name", durationMs: 83_000 });
  add({ id: "e2", type: "message_in", timestamp: now, text: "Which boats are late?", botName: "harbourmaster", username: "ann" });
  add({ id: "e3", type: "message_out", timestamp: now, text: "The ferry is.", botName: "harbourmaster", username: "ann", metadata: { startupMs: 900, apiMs: 4_000, inputTokens: 1_200, outputTokens: 30, model: "harbour-model" } });
}, [ERROR, NOW] as const);

/** A page that draws itself again for the new width has done so: that comes with the next frame. */
export async function size(page: Page, width: number, height = 844): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}
/** How far the page can be pushed sideways. */
export const over = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Opens the shelf. The page chooses the inbox itself when its rows come, so not before. */
export async function shelf(page: Page): Promise<void> {
  await page.locator(".candidate-item").first().waitFor();
  await page.locator('.section-tab[data-tab="shelf"]').click();
}
export const finished = (page: Page) => page.locator("#candidateDoneToggle").click();

/** The texts of which something is outside the boxes around them, or that stand in a column too narrow to read. */
export async function cut(page: Page, selector: string): Promise<string[]> {
  await page.locator(selector).first().waitFor();
  return page.locator(selector).evaluateAll((els) => (els as HTMLElement[]).flatMap((e) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    const text = range.getBoundingClientRect(), name = `«${e.textContent!.trim().slice(0, 30)}»`;
    if (text.width < 1) return [`${name} is not seen`];
    const box = { left: 0, right: document.documentElement.clientWidth, top: -Infinity, bottom: Infinity };
    let scrolls = false; // up and down: then nothing further out cuts it
    for (let x: Element | null = e; x && x !== document.documentElement; x = x.parentElement) {
      const s = getComputedStyle(x), r = x.getBoundingClientRect();
      if (s.overflowX !== "visible") { box.left = Math.max(box.left, r.left); box.right = Math.min(box.right, r.right); }
      scrolls ||= s.overflowY === "auto" || s.overflowY === "scroll";
      if (s.overflowY === "hidden" && !scrolls) { box.top = Math.max(box.top, r.top); box.bottom = Math.min(box.bottom, r.bottom); }
    }
    const shown = Math.min(text.right, box.right) - Math.max(text.left, box.left);
    if (shown < text.width - 1.5) return [`${name}: ${Math.round(shown)} of ${Math.round(text.width)} px`];
    if (text.top < box.top - 2 || text.bottom > box.bottom + 2) return [`${name} is cut below`];
    const letters = range.toString().trim().length, lines = text.height / Number.parseFloat(getComputedStyle(e).fontSize) / 1.2;
    return letters > 20 && letters / lines < 4 ? [`${name}: ${Math.round(lines)} lines for ${letters} letters`] : [];
  }));
}

/** The words of each row that have a box one can see. «-» is no word. */
export async function words(page: Page, row: string): Promise<string[][]> {
  await page.locator(row).first().waitFor();
  return page.locator(row).evaluateAll((rows) => rows.map((r) => {
    const texts = document.createTreeWalker(r, NodeFilter.SHOW_TEXT), out: string[] = [];
    while (texts.nextNode()) {
      const text = texts.currentNode, range = document.createRange();
      range.selectNodeContents(text);
      if (text.parentElement!.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && range.getBoundingClientRect().width > 0) out.push(...text.textContent!.split(/\s+/));
    }
    return out.filter((w) => w && w !== "-");
  }));
}

/**
 * What one pushes sideways on purpose. In any other box a text that stands outside to the side is gone.
 */
const SIDEWAYS = "table, pre, .section-tabs, .md-detail-tabs, .pb-board, .idx-card, .pl-card, .dsc-row, .ja-preview";

/**
 * Every kind of text and of control one can see, and how many of each; the page's head with the menu apart. A kind is
 * told by its classes, one without them by the nearest box that has some. `but`: boxes that are looked for in another way.
 * One can see what has a colour and what no box, no `clip-path` and no edge of the page cuts; a text with dots, when 12 px
 * of it are there. It does not tell what another box lies over, what is only faint, and what one must push one of `SIDEWAYS` for.
 */
export const kinds = (page: Page, but = ":not(*)") => page.evaluate(([but, sideways]) => {
  const count: Record<string, number> = {}, range = document.createRange();
  const name = (e: Element) => e.localName + [...e.classList].filter((c) => !/^(active|open|expanded|selected|visible)$/.test(c)).map((c) => `.${c}`).join("");
  /** The room that each box around `e` leaves, itself too. A box that scrolls has no end below, and one of `SIDEWAYS` none to the side. */
  const room = (e: Element | null) => {
    const box = { left: -scrollX, top: -scrollY, right: Infinity, bottom: Infinity, clipped: false, dots: false };
    let x = true, y = true;
    const within = (left: number, right: number, top: number, bottom: number) => Object.assign(box, { left: Math.max(box.left, left), right: Math.min(box.right, right), top: Math.max(box.top, top), bottom: Math.min(box.bottom, bottom) });
    for (let p = e; p; p = p.parentElement) {
      const s = getComputedStyle(p), q = p.getBoundingClientRect(), far = Infinity;
      box.clipped ||= s.clipPath !== "none" || s.clip !== "auto";
      box.dots ||= s.textOverflow === "ellipsis" || s.webkitLineClamp !== "none";
      if (/auto|scroll/.test(s.overflowY)) y = false;
      const push = p.matches(sideways);
      if (x && (push ? /hidden|clip/ : /hidden|clip|auto|scroll/).test(s.overflowX)) within(q.left, q.right, -far, far);
      x &&= !push;
      if (y && s.overflowY !== "visible") within(-far, far, q.top, q.bottom);
      if (s.position === "fixed") { within(x ? 0 : -far, x ? innerWidth : far, y ? 0 : -far, y ? innerHeight : far); break; }
    }
    return box;
  };
  for (const e of document.querySelectorAll<HTMLElement>("body *")) {
    const says = [...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
    const s = getComputedStyle(e), control = e.matches("button, a[href], input, select, textarea, summary, [onclick], [role=button]");
    if (!(says.length || control) || e.closest(`svg, script, style, option, body > header, ${but}`)) continue;
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || /^rgba.*, 0\)$|\/ 0\)$/.test(s.color)) continue;
    if (control && s.display !== "inline") { // A link in a line is its text.
      const r = e.getBoundingClientRect(), box = room(e.parentElement);
      if (r.width < 8 || r.height < 4 || r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1) continue;
    }
    const parts = (says.length ? says : [e]).map((n) => { range.selectNode(n); return range.getBoundingClientRect(); });
    const r = { left: Math.min(...parts.map((q) => q.left)), top: Math.min(...parts.map((q) => q.top)), right: Math.max(...parts.map((q) => q.right)), bottom: Math.max(...parts.map((q) => q.bottom)) };
    const box = room(e), letters = says.map((n) => n.textContent!.trim()).join("").length, width = r.right - r.left, height = r.bottom - r.top;
    const wide = Math.min(r.right, box.right) - Math.max(r.left, box.left), high = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
    // One letter, or three of them, may be as narrow as they are.
    if (box.clipped || height < 4 || width < (letters > 3 ? 8 : 2)) continue;
    if (box.dots ? wide < Math.min(12, width - 1) || high < Math.min(7, height - 1) : wide < width - 3 || high < height - 5) continue;
    const kind = e.id ? `#${e.id}` : e.classList.length ? name(e) : `${e.localName} in ${name(e.closest("[class]") ?? document.body)}`;
    count[kind] = (count[kind] ?? 0) + 1;
  }
  return count;
}, [but, SIDEWAYS] as const);

/**
 * What there is to say against boxes that are for a screen reader only: one that is not there for it either, is seen,
 * takes a press or room, or whose text comes along when one marks the list and copies.
 */
export const unseen = (page: Page, selector: string) => page.evaluate((selector) => {
  const root = document.documentElement, list = document.querySelector("table")!, all = [...list.querySelectorAll<HTMLElement>(selector)];
  const faults = all.length ? [] : [`no ${selector}`];
  for (const e of all) {
    const name = `${e.localName} «${e.textContent!.trim()}»`;
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    if (!e.checkVisibility()) faults.push(`${name} is not there`);
    else if (r.width > 1 || r.height > 1 || document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).some((x) => e.contains(x))) faults.push(`${name} is seen`);
  }
  const places = () => [root.scrollWidth, root.scrollHeight, ...[...list.querySelectorAll("tbody tr")].map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10)].join(" ");
  const before = places();
  getSelection()!.selectAllChildren(list);
  const marked = getSelection()!.toString();
  for (const e of all) e.style.display = "none";
  const after = places();
  if (before !== after) faults.push(`takes room: ${before}, without it ${after}`);
  if (marked.trim() !== getSelection()!.toString().trim()) faults.push(`is marked: ${marked.slice(0, 200)}`);
  for (const e of all) e.style.display = "";
  getSelection()!.removeAllRanges();
  return faults;
}, selector);

/** The names of the columns, and what each row's cells say, as the browser tells a screen reader. */
export async function told(page: Page): Promise<{ heads: string[]; rows: string[][] }> {
  const client = await page.context().newCDPSession(page);
  const { nodes } = await client.send("Accessibility.getFullAXTree");
  await client.detach();
  type Node = (typeof nodes)[number];
  const by = new Map(nodes.map((n) => [n.nodeId, n])), says = (n: Node) => String(n.name?.value ?? "");
  const inside = (n: Node): Node[] => (n.childIds ?? []).flatMap((id) => { const k = by.get(id); return k ? [k, ...inside(k)] : []; });
  const parts = (n: Node, role: string) => inside(n).filter((k) => !k.ignored && k.role?.value === role);
  const rows = nodes.filter((n) => !n.ignored && n.role?.value === "row");
  return { heads: rows.flatMap((r) => parts(r, "columnheader").map(says)), rows: rows.map((r) => parts(r, "cell").map(says)).filter((r) => r.length) };
}

/** What `all` holds that `some` does not, each as often as it is there. */
export function missing(all: string[], some: string[]): string[] {
  const left = [...some];
  return all.filter((w) => {
    const at = left.indexOf(w);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/** Turns the wheel over an element, as a finger would move it: `overflow: hidden` does not follow. */
export async function wheel(page: Page, selector: string, by: number): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, by);
}

export async function openRun(page: Page, n: number): Promise<void> {
  await page.goto("/traces");
  await page.locator(`tr[data-trace="${id(n)}"]`).click();
  await expect(page.locator(".waterfall-row").first()).toBeVisible();
}
export const step = (page: Page, name: string) => page.locator(".waterfall-row", { has: page.locator(`.waterfall-label[title*="${name}"]`) });
