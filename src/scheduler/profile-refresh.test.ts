import { test, expect, describe, beforeEach, mock } from "bun:test";
import type { BotConfig } from "../bots/config.ts";

// --- Module mocks (registered before the dynamic import below) ---
// This file is run in an ISOLATED `bun test src/scheduler/profile-refresh.test.ts`
// process (its own link in the test chain) so these mock.module registrations
// can't leak into the large shared unit-test process.

let owners: string[] = [];
const mockGetEnabledWatcherOwners = mock(async (_bot: string) => owners);
mock.module("../db/watchers.ts", () => ({ getEnabledWatcherOwners: mockGetEnabledWatcherOwners }));

// Which (user, bot) pairs are stale. Default: everything stale.
const staleKeys = new Set<string>();
let staleThrows = false;
const mockIsProfileStale = mock(async (userId: string, botName: string) => {
  if (staleThrows) throw new Error("db down");
  return staleKeys.has(`${botName}:${userId}`);
});
mock.module("../db/interest-profiles.ts", () => ({ isProfileStale: mockIsProfileStale }));

const refreshCalls: Array<{ userId: string; botName: string }> = [];
let refreshResolve: (() => void) | null = null;
const mockRefresh = mock(async (userId: string, botName: string) => {
  refreshCalls.push({ userId, botName });
  // Stay pending until released, so the in-flight guard can be exercised.
  await new Promise<void>((res) => (refreshResolve = res));
});
mock.module("../profile/generator.ts", () => ({ refreshInterestProfile: mockRefresh }));

const { maybeRefreshInterestProfile, PROFILE_RETRY_MS, __resetProfileRefreshGuards } =
  await import("./profile-refresh.ts");

const botConfig = { name: "jarvis", connector: "claude-cli" } as unknown as BotConfig;

beforeEach(() => {
  owners = [];
  staleKeys.clear();
  staleThrows = false;
  refreshCalls.length = 0;
  refreshResolve = null;
  mockGetEnabledWatcherOwners.mockClear();
  mockIsProfileStale.mockClear();
  mockRefresh.mockClear();
  __resetProfileRefreshGuards();
});

describe("maybeRefreshInterestProfile — refreshes per watcher owner", () => {
  test("refreshes each distinct stale watcher owner with its OWN userId", async () => {
    owners = ["owner-a", "owner-b"];
    staleKeys.add("jarvis:owner-a");
    staleKeys.add("jarvis:owner-b");

    await maybeRefreshInterestProfile(botConfig);

    expect(mockGetEnabledWatcherOwners).toHaveBeenCalledWith("jarvis");
    expect(refreshCalls.map((c) => c.userId).sort()).toEqual(["owner-a", "owner-b"]);
    expect(refreshCalls.every((c) => c.botName === "jarvis")).toBe(true);
  });

  test("skips owners whose profile is fresh", async () => {
    owners = ["fresh", "stale"];
    staleKeys.add("jarvis:stale"); // "fresh" is not stale

    await maybeRefreshInterestProfile(botConfig);

    expect(refreshCalls.map((c) => c.userId)).toEqual(["stale"]);
  });

  test("in-flight guard (keyed on bot:user) prevents re-dispatch before the row lands", async () => {
    owners = ["owner-a"];
    staleKeys.add("jarvis:owner-a");

    const start = Date.now();
    await maybeRefreshInterestProfile(botConfig, start); // dispatches, stays pending
    await maybeRefreshInterestProfile(botConfig, start + PROFILE_RETRY_MS); // still pending: guarded out

    expect(refreshCalls).toHaveLength(1);

    // Release the in-flight refresh; its .finally clears the guard.
    refreshResolve?.();
    await Promise.resolve();
    await Promise.resolve();

    await maybeRefreshInterestProfile(botConfig, start + PROFILE_RETRY_MS); // now dispatches again
    expect(refreshCalls).toHaveLength(2);
  });

  test("a try that left the profile stale is not repeated every minute, and holds back no other owner", async () => {
    owners = ["owner-a"];
    staleKeys.add("jarvis:owner-a"); // stays stale: the answer was unusable
    const start = Date.now();
    const tick = async (at: number) => {
      await maybeRefreshInterestProfile(botConfig, at);
      refreshResolve?.();
      await Promise.resolve();
      await Promise.resolve();
    };
    for (let minute = 0; minute < 6 * 60; minute++) await tick(start + minute * 60_000);
    expect(refreshCalls).toHaveLength(1);

    owners = ["owner-a", "owner-b"];
    staleKeys.add("jarvis:owner-b");
    await tick(start + PROFILE_RETRY_MS - 1);
    expect(refreshCalls.map((c) => c.userId)).toEqual(["owner-a", "owner-b"]);
    await tick(start + PROFILE_RETRY_MS);
    expect(refreshCalls.map((c) => c.userId)).toEqual(["owner-a", "owner-b", "owner-a"]);
  });

  test("never throws when the staleness check errors (best-effort)", async () => {
    owners = ["owner-a"];
    staleThrows = true;
    await expect(maybeRefreshInterestProfile(botConfig)).resolves.toBeUndefined();
    expect(refreshCalls).toHaveLength(0);
  });
});
