import { test, expect, type Page } from "@playwright/test";
import { WS_PREOPEN_BACKOFF_MS, WS_STALLED_NOTICE_ID } from "../src/chat/views/components/ws-retry.ts";

/**
 * Acceptance 19 + 20, in a real browser: the chat page's expiry rules, driven
 * through the wiring rather than through the decision function.
 *
 * The unit half (`src/chat/views/components/authed-fetch.test.ts`) evaluates the
 * emitted script against a stubbed browser and covers every predicate and the
 * breaker. What it cannot see is the WIRING — that `ws.onclose` actually calls
 * the decision, that `authedFetch` is what the page's own call sites use, and
 * that a `reload` verdict really navigates. All three are one deleted line away
 * from silence, and all three are invisible to `tsc`.
 *
 * Everything is stubbed with `page.route` / `page.routeWebSocket`, so this runs
 * against the shared 3011 server on any machine — no second muninn, no port
 * entry, no `MUNINN_AUTH` on the server at all. What is under test is the
 * CLIENT, and `/chat/me`'s `provider` plus a 401 body are its only inputs.
 * (`chat-session-identity.spec.ts` is the precedent for the whole shape.)
 */

const BOT = { name: "e2e-bot", showWaterfall: false, hasTelegram: false, hasSlack: false };

const meFor = (provider: string) => ({
  mode: "session",
  userId: "session-user",
  displayName: "Session User",
  navIdent: null,
  provider,
  role: "user",
});

/** The two 401 bodies `unauthenticatedBody()` produces, verbatim. */
const ENTRA_401 = { error: "unauthenticated", mode: "entra", loginUrl: "/oauth2/login" };
const LOCAL_401 = { error: "unauthenticated", mode: "local", loginUrl: "/?muninn_token=YOUR_MUNINN_LOCAL_TOKEN" };

interface Opts {
  provider: string;
  /** When set, `GET /chat/threads/**` answers 401 with this body — a real call
   *  site on a real page, reached through authedFetch. */
  refuse?: Record<string, unknown>;
  /** Take over the chat socket so the test can close it on demand. */
  interceptWs?: boolean;
  /** When set, every `/chat/me` AFTER the first answers 401 with this body —
   *  the shape a session that expires while the tab is open really has. */
  expireAfterFirstMe?: Record<string, unknown>;
  /** When set, every `/chat/me` AFTER the first FAILS the way an unreachable
   *  server does: `route.abort()`, i.e. the fetch rejects. muninn restarting, a
   *  laptop waking with the network still down. */
  abortAfterFirstMe?: boolean;
  /** When set, every `/chat/me` AFTER the first answers this status — 503 is
   *  what an authenticating instance answers while introspection is down. */
  meStatusAfterFirst?: number;
  /** Replace `WebSocket` with one that never OPENS and closes 1006 — a
   *  handshake the server refused. Playwright's `routeWebSocket` cannot produce
   *  it: its mock accepts the connection, so the page always sees `open` first. */
  refuseUpgrade?: boolean;
  /** `GET /chat/events` answers this status permanently. 403 is the measured
   *  case: role `user` on `/api/events`, or a zone denial after a role change. */
  eventsStatus?: number;
  /** Install `page.clock` before the page loads, so the test drives the page's
   *  retry timers with {@link advance} instead of waiting them out. */
  clock?: boolean;
}

/** Requests the page made, per stubbed route. Reset by `open()`, and NOT reset
 *  by a reload — which is the point for the SSE case. */
const hits = { events: 0, me: 0, sockets: 0 };

/** The status `/chat/events` answers RIGHT NOW. Seeded from `opts.eventsStatus`
 *  by `open()` and mutable mid-test, which is what lets the recovery case take
 *  the stream from a permanent refusal back to a working one. */
let eventsStatusNow: number | undefined;

/** The intercepted socket, closable from the test AFTER the page has settled. */
let wsRoute: { close: (o: { code: number }) => void } | null = null;

async function open(page: Page, opts: Opts): Promise<void> {
  hits.events = 0;
  hits.me = 0;
  hits.sockets = 0;
  eventsStatusNow = opts.eventsStatus;

  if (opts.clock) {
    // Before `goto`: the RefusedSocket's 10 ms close, the ladder's rungs and the
    // SSE reconnect must all be fake timers from the first one on.
    await page.clock.install();
    // Count the page's fetches still unanswered, so `settle` can tell when a
    // `/chat/me` probe has answered. Ours is the FIRST callback on the promise,
    // so the page's own chain on it (classify → act → schedule) runs in the same
    // microtask checkpoint, before the next `page.evaluate` can read zero.
    await page.addInitScript(() => {
      const w = window as unknown as { __fetchesInFlight: number };
      w.__fetchesInFlight = 0;
      const realFetch = window.fetch;
      window.fetch = ((...args: Parameters<typeof fetch>) => {
        w.__fetchesInFlight += 1;
        const p = realFetch.apply(window, args);
        const done = () => { w.__fetchesInFlight -= 1; };
        p.then(done, done);
        return p;
      }) as typeof fetch;
    });
  }

  if (opts.refuseUpgrade) {
    await page.addInitScript(() => {
      const w = window as unknown as { WebSocket: unknown; __wsAttempts?: number };
      w.__wsAttempts = 0;
      class RefusedSocket {
        onopen: (() => void) | null = null;
        onclose: ((e: { code: number }) => void) | null = null;
        onmessage: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor() {
          w.__wsAttempts = (w.__wsAttempts ?? 0) + 1;
          // No `open`, ever — exactly what a 401'd handshake looks like from a
          // browser: an immediate close carrying the useless 1006.
          setTimeout(() => this.onclose?.({ code: 1006 }), 10);
        }
        send(): void {}
        close(): void {}
      }
      w.WebSocket = RefusedSocket;
    });
  }

  await page.route("**/chat/me", (route) => {
    hits.me += 1;
    if (opts.expireAfterFirstMe && hits.me > 1) {
      return route.fulfill({ status: 401, json: opts.expireAfterFirstMe });
    }
    if (opts.abortAfterFirstMe && hits.me > 1) return route.abort();
    if (opts.meStatusAfterFirst && hits.me > 1) {
      return route.fulfill({ status: opts.meStatusAfterFirst, body: "introspection unavailable" });
    }
    return route.fulfill({ json: meFor(opts.provider) });
  });
  await page.route("**/chat/bots", (route) => route.fulfill({ json: { bots: [BOT], connectors: [] } }));
  await page.route("**/chat/conversations*", (route) => route.fulfill({ json: { conversations: [] } }));
  await page.route("**/chat/events*", (route) => {
    hits.events += 1;
    if (eventsStatusNow) return route.fulfill({ status: eventsStatusNow, body: "denied" });
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "\n\n" });
  });
  await page.route("**/chat/threads/**", (route) =>
    opts.refuse
      ? route.fulfill({ status: 401, json: opts.refuse })
      : route.fulfill({ json: { threads: [] } }));

  wsRoute = null;
  if (opts.interceptWs) {
    // The server closes an EXPIRED socket with 4401 (WS_CLOSE_EXPIRED); the
    // shared 3011 server has auth off, so its own socket never expires and
    // nothing else here can produce that code. The handler HOLDS the socket
    // instead of closing it, because the close has to land after the page has
    // settled — see `closeWs` below.
    await page.routeWebSocket("**/chat/ws", (ws) => {
      hits.sockets += 1;
      wsRoute = ws;
    });
  }

  const me = page.waitForResponse((r) => r.url().includes("/chat/me"));
  await page.goto("/chat");
  await page.waitForFunction(() => typeof (window as { authedFetch?: unknown }).authedFetch === "function");
  // The provider is published by loadSessionUser, and BOTH non-HTTP predicates
  // read it. A close that lands before this resolves would be judged against a
  // null provider — which is how the first cut of this spec failed.
  await me;
}

/**
 * Close the page's socket with `code`, after init has finished painting.
 *
 * Timing is load-bearing: a close during init is judged before `/chat/me` has
 * published the provider, which is how the first cut of this spec failed. (It
 * used to matter for a second reason — the banner was a child of
 * `#chatMessages` and `clearChat()`'s `innerHTML =` wiped it — which the
 * page-level banner has removed; "it survives the innerHTML wipe" below is the
 * assertion that keeps it removed.)
 */
async function closeWs(page: Page, code: number): Promise<void> {
  await page.waitForFunction(() => !!document.querySelector("#chatMessages .empty-state"));
  // init opens its socket only after `/chat/bots` answers, which can outlast the 250 ms.
  await expect.poll(() => wsRoute !== null, { message: "closeWs needs interceptWs and a socket" }).toBe(true);
  await page.waitForTimeout(250);
  if (!wsRoute) throw new Error("closeWs called without interceptWs");
  wsRoute.close({ code });
}

/** A marker the page loses if (and only if) it reloads. */
async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as Record<string, unknown>).__e2eMark = 1; });
}
async function reloaded(page: Page): Promise<boolean> {
  // A reload is a navigation, so poll for the marker to disappear rather than
  // evaluating once into a frame that may be mid-navigation.
  for (let i = 0; i < 40; i++) {
    const gone = await page
      .evaluate(() => (window as unknown as Record<string, unknown>).__e2eMark === undefined)
      .catch(() => true);
    if (gone) return true;
    await page.waitForTimeout(50);
  }
  return false;
}

const banner = (page: Page) => page.locator("#authExpiredBanner");

/** Wait until every fetch the page started has answered and the page has acted
 *  on it. Under a fake clock a probe answers in REAL time, so this is the gap
 *  between two clock steps. */
async function settle(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __fetchesInFlight: number }).__fetchesInFlight))
    .toBe(0);
}

/**
 * Advance the page's fake clock by `ms`, one `step` at a time, settling after
 * each step. One large `runFor` would fire the whole ladder's timers before the
 * first `/chat/me` probe answered: each rung is scheduled only once its probe
 * has answered, so the rungs after the first would never be due inside it, and
 * a negative assertion after it could not fail.
 */
async function advance(page: Page, ms: number, step = 250): Promise<void> {
  for (let done = 0; done < ms; done += step) {
    await page.clock.runFor(Math.min(step, ms - done));
    await settle(page);
  }
}

test.describe("acceptance 19 — the WebSocket half", () => {
  test("a 4401 close RELOADS when the cached provider is entra", async ({ page }) => {
    await open(page, { provider: "entra", interceptWs: true });
    await markPage(page);
    await closeWs(page, 4401);
    expect(await reloaded(page)).toBe(true);
  });

  test("a 4401 close shows the BANNER and does not reload in local mode", async ({ page }) => {
    // There is no login page in local mode, so a reload would replace the chat
    // with raw 401 JSON — strictly worse than a stalled page that says why.
    await open(page, { provider: "local", interceptWs: true });
    await markPage(page);
    await closeWs(page, 4401);
    await expect(banner(page)).toBeVisible();
    await expect(banner(page)).toHaveText(/session expired/i);
    await page.waitForTimeout(400);
    expect(await reloaded(page)).toBe(false);
  });
});

test.describe("acceptance 19 — a REFUSED HANDSHAKE, which carries no code at all", () => {
  // The blind spot this closes: a 401'd upgrade is reported to the page as an
  // ordinary 1006 close, so the 4401 rule never saw it and the 2 s retry ran
  // forever in silence — measured, five refused handshakes, zero reloads, no
  // banner. The page now probes /chat/me before it believes such a close.

  test("entra: a socket that never opened reloads once the session is really gone", async ({ page }) => {
    // Counted rather than marked: the page reloads by itself here, so on a slow
    // runner the reload lands before `markPage` can plant its marker.
    let navigations = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations++; });
    await open(page, { provider: "entra", refuseUpgrade: true, expireAfterFirstMe: ENTRA_401 });
    await expect.poll(() => navigations, { timeout: 10_000 }).toBeGreaterThan(1);
  });

  test("local: it banners, and STOPS retrying", async ({ page }) => {
    await open(page, { provider: "local", refuseUpgrade: true, expireAfterFirstMe: LOCAL_401, clock: true });
    await markPage(page);
    await expect(banner(page)).toBeVisible();
    // One construction, not one every two seconds. Two full retry windows.
    await advance(page, 4200);
    expect(await page.evaluate(() => (window as unknown as { __wsAttempts: number }).__wsAttempts)).toBe(1);
    expect(await reloaded(page)).toBe(false);
  });

  // The ordinary drop — a socket that DID open, then closed 1006 — is unchanged
  // and is covered by "an ORDINARY close is neither" above.
});

test.describe("acceptance 19 — a PERMANENTLY refused EventSource is terminal", () => {
  test("a 403 on /chat/events spends ONE reload, then banners and stops", async ({ page }) => {
    // Measured before the fix: the banner verdict fell through to the 3 s
    // reconnect, which re-entered the rule every cycle and re-armed the breaker
    // every 60 s — a reload a minute, forever, plus "your session expired"
    // about a session that had not expired.
    // Counted rather than marked: the stream is refused during init, so the
    // reload can land BEFORE a `page.evaluate` marker could be planted — which
    // is a flake, not a signal (it failed exactly once, under a loaded parallel
    // run). A main-frame navigation count is immune to that ordering.
    let navigations = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations++; });

    await open(page, { provider: "entra", eventsStatus: 403, clock: true });
    // The goto, plus exactly one reload.
    await expect.poll(() => navigations, { timeout: 10_000 }).toBe(2);

    await page.waitForFunction(() => typeof (window as { authedFetch?: unknown }).authedFetch === "function");
    await expect(banner(page)).toBeVisible();
    const afterReload = hits.events;
    // Two full 3 s poll cycles and then some: neither a reconnect nor a reload.
    await advance(page, 7000);
    expect(hits.events).toBe(afterReload);
    expect(navigations).toBe(2);
  });
});

test.describe("acceptance 19 — and a latched channel RECOVERS", () => {
  test("a stream that comes back clears the latch and takes the banner down", async ({ page }) => {
    // ⚠️ The regression the latch introduced. Its only release was
    // `__muninnClearAuthReloadStamp`, whose sole caller is init — so on a
    // `local` instance (no reload; the verdict is a banner) ONE transient
    // /chat/events failure killed the stream for the life of the tab and left a
    // "session expired" bar over a session that was fine. Before the latch
    // existed the page recovered in 3 s.
    await open(page, { provider: "local", eventsStatus: 403, clock: true });
    await expect(banner(page)).toBeVisible();
    await markPage(page);

    // The stream stays dead while the refusal stands — that half must not
    // regress either, and it is what the latch is FOR.
    const whileRefused = hits.events;
    await advance(page, 3500);
    expect(hits.events).toBe(whileRefused);

    // The server comes back.
    eventsStatusNow = undefined;
    // …and the page re-opens the stream the way it really does: a viewer change.
    // `reconnectChatSse` is a no-op when the viewer has not moved, so the id is
    // changed first — this drives the actual wiring, not the decision function.
    await page.evaluate(() => {
      const w = window as unknown as { __muninnViewerId: string | null; reconnectChatSse: () => void };
      w.__muninnViewerId = "recovered-viewer";
      w.reconnectChatSse();
    });

    // The stream is opened (the latch released), it OPENS, and the banner goes.
    await expect.poll(() => hits.events, { timeout: 10_000 }).toBeGreaterThan(whileRefused);
    await expect(banner(page)).toHaveCount(0);
    // Recovery is not a reload — nothing here reloaded, in either direction.
    expect(await reloaded(page)).toBe(false);
  });
});

test.describe("acceptance 19 — an OUTAGE is not a refusal, and is not bounded", () => {
  // ⚠️ The measured regression: the probe answered "alive" to everything that
  // was not a 401 — a transport failure included — so a socket that never
  // opened while the server was simply DOWN was treated as the origin-refused
  // handshake. Four attempts in ~12 s and then a permanent stop, under an amber
  // "the chat connection was refused" bar, while muninn was coming back up.

  test("a /chat/me that cannot be reached keeps retrying past the ladder's length", async ({ page }) => {
    await open(page, { provider: "local", refuseUpgrade: true, abortAfterFirstMe: true, clock: true });
    await markPage(page);

    const attempts = () => page.evaluate(() => (window as unknown as { __wsAttempts: number }).__wsAttempts);
    // The ladder would have stopped at 4. Unbounded 2 s retries pass that within
    // seconds and keep going: 20 s holds nine of them.
    await advance(page, 20_000);
    expect(await attempts()).toBeGreaterThan(1 + WS_PREOPEN_BACKOFF_MS.length + 3);

    // And it says NOTHING while it does: nothing has expired, and nothing has
    // been refused. Both bars would be a lie about an outage.
    await expect(page.locator(`#${WS_STALLED_NOTICE_ID}`)).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    expect(await reloaded(page)).toBe(false);
  });

  test("…and a 503 from an introspection outage is the same condition", async ({ page }) => {
    // An authenticating instance answers 503 while token introspection is
    // unavailable. That is Texas being down, not this reader's session.
    await open(page, { provider: "entra", refuseUpgrade: true, meStatusAfterFirst: 503, clock: true });
    await markPage(page);

    const attempts = () => page.evaluate(() => (window as unknown as { __wsAttempts: number }).__wsAttempts);
    await advance(page, 20_000);
    expect(await attempts()).toBeGreaterThan(1 + WS_PREOPEN_BACKOFF_MS.length + 3);
    await expect(page.locator(`#${WS_STALLED_NOTICE_ID}`)).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    // A 503 must not reload either — that is the storm the breaker exists for.
    expect(await reloaded(page)).toBe(false);
  });
});

test.describe("the banner is page-level", () => {
  test("it survives the innerHTML wipe every thread switch performs", async ({ page }) => {
    // `clearChat()` and `loadThreadMessages()` both assign #chatMessages'
    // innerHTML. A banner rendered inside that container disappeared on the
    // next bot or thread switch, while the session was still expired.
    await open(page, { provider: "local", interceptWs: true });
    await closeWs(page, 4401);
    await expect(banner(page)).toBeVisible();
    await expect(page.locator("#chatMessages #authExpiredBanner")).toHaveCount(0);

    await page.evaluate(() => { document.getElementById("chatMessages")!.innerHTML = ""; });
    await expect(banner(page)).toBeVisible();
  });
});

test.describe("acceptance 19 + 20 — the HTTP half, through a real call site", () => {
  test("a 401 whose loginUrl is the sidecar's reloads the page", async ({ page }) => {
    // Not a synthetic call: `loadThreads()` fetches /chat/threads/... through
    // authedFetch like every other call site on the page. This is the assertion
    // that a missed call site cannot pass. Counted rather than marked, as above:
    // the page asks during init, so the reload can land before a marker does.
    let navigations = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations++; });
    await open(page, { provider: "entra", refuse: ENTRA_401 });
    await expect.poll(() => navigations).toBeGreaterThan(1);
  });

  test("an older request's 2xx leaves the banner up, and a newer one takes it down", async ({ page }) => {
    await open(page, { provider: "entra" });
    // Init's own fetches start after the latch and answer 2xx, which is a real recovery.
    await page.waitForFunction(() => !!document.querySelector("#chatMessages .empty-state"));
    await page.waitForTimeout(250);
    let releaseOlder: () => void = () => {};
    const olderHeld = new Promise<void>((resolve) => { releaseOlder = resolve; });
    await page.route("**/api/e2e-older", async (route) => {
      await olderHeld;
      await route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/e2e-refused", (route) =>
      route.fulfill({ status: 401, contentType: "text/html", body: "<html>401</html>" }));
    await page.route("**/api/e2e-newer", (route) => route.fulfill({ json: { ok: true } }));
    type Page = { authedFetch: (u: string) => Promise<Response>; __older?: Promise<number> };
    const call = (url: string) => page.evaluate((u) => { (window as unknown as Page).authedFetch(u); }, url);

    await page.evaluate(() => {
      const w = window as unknown as Page;
      w.__older = w.authedFetch("/api/e2e-older").then(() => 1);
    });
    await call("/api/e2e-refused");
    await expect(banner(page)).toBeVisible();

    releaseOlder();
    // authedFetch's own handler is on the promise first, so it has run once this resolves.
    await page.evaluate(() => (window as unknown as Page).__older);
    await expect(banner(page)).toHaveCount(1);

    await call("/api/e2e-newer");
    await expect(banner(page)).toHaveCount(0);
  });

  test("a 401 carrying the LOCAL loginUrl neither reloads nor banners", async ({ page }) => {
    await open(page, { provider: "local", refuse: LOCAL_401 });
    await markPage(page);
    await page.waitForTimeout(500);
    expect(await reloaded(page)).toBe(false);
    await expect(banner(page)).toHaveCount(0);
  });
});

test.describe("acceptance 19 — the breaker", () => {
  test("a second refusal inside the window shows the banner instead of reloading", async ({ page }) => {
    // Without this a persistent 401 — a Texas outage, an unrefreshable token —
    // is reload → init → 401 → reload from every open tab.
    let navigations = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations++; });
    await open(page, { provider: "entra", interceptWs: true });
    await closeWs(page, 4401);
    // The goto, plus exactly one reload. The stamp lives in sessionStorage, so it
    // survives the navigation — which is the whole mechanism.
    await expect.poll(() => navigations).toBe(2);

    // A real close on the reloaded page's own socket. A bare `__muninnAuthRefusal("ws")`
    // can land before init's connectWs, and that socket's open then takes the banner
    // down, as it should for a channel that opened (seen in CI 2026-11-03; 5 ms apart in a local trace).
    await expect.poll(() => hits.sockets).toBe(2);
    await closeWs(page, 4401);
    await expect(banner(page)).toBeVisible();
    await page.waitForTimeout(400);
    await expect(banner(page)).toBeVisible();
    expect(navigations).toBe(2);
  });

  test("the breaker is shared with the EventSource channel", async ({ page }) => {
    await open(page, { provider: "entra" });
    const verdicts = await page.evaluate(() => {
      const w = window as unknown as { __muninnAuthRefusal: (c: string) => string };
      return [w.__muninnAuthRefusal("sse"), w.__muninnAuthRefusal("ws"), w.__muninnAuthRefusal("sse")];
    });
    // One budget across all three channels, not one each.
    expect(verdicts).toEqual(["reload", "banner", "banner"]);
  });
});
