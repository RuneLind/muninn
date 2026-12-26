/** What the log says of a refused call, and of a login that failed: on the shared instance which error and where, never its
 *  text, since a database error quotes the row; on any other what it always said. */
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { loggedOn } from "../test/logged.ts";
import { createEntraIntrospector, createIntrospector } from "./introspect.ts";
import { __resetAuthWarningsForTest, createAuthMiddleware } from "./middleware.ts";
import { resolveAuthConfig } from "./mode.ts";
import { __resetOriginWarningsForTest, createOriginMiddleware } from "./origin.ts";
import { __resetWsWarningsForTest, createWsUpgradeAuthorizer } from "./ws-upgrade.ts";

const BOTH = { MUNINN_ADMIN_IDENTS: "X999999", MUNINN_ALLOWED_ORIGINS: "https://muninn.example.test" };
const ENTRA = resolveAuthConfig({
  MUNINN_AUTH: "entra", NAIS_TOKEN_INTROSPECTION_ENDPOINT: "http://texas.test/introspect", MUNINN_TENANT: "example-tenant",
  ...BOTH,
});
const LOCAL = resolveAuthConfig({ MUNINN_AUTH: "local", MUNINN_LOCAL_USER: "u1", MUNINN_LOCAL_TOKEN: "a-token-of-the-test-32-characters", ...BOTH });
const HERE = /src\/auth\/shared-log\.test\.ts:\d+/;
const OFF = resolveAuthConfig({});
const WROTE = "kari-zeppelin";
const QUOTE = "Failing row contains (Kari Zeppelin)";
const refused = (code: string) => Object.assign(new RangeError(QUOTE), { code });

/** One login, with the token service or the database failing as told. */
const login = async (fails: { service?: Error; database?: Error }) => {
  const claims = { active: true, oid: "00000000-1111-2222-3333-444444444444", exp: 4102444800 };
  const { introspect } = createEntraIntrospector(ENTRA, {
    post: async () => { if (fails.service) throw fails.service; return Response.json(claims); },
    resolveUser: async () => { throw fails.database; },
  });
  expect((await introspect("tok", "credential")).kind).toBe("unavailable");
};
const LINES: [string, () => unknown, there: string, here: string][] = [
  ["the token service is not reached", () => login({ service: refused("ECONNREFUSED") }), `failed to reach http://texas.test/introspect: ${QUOTE} `, "failed to reach http://texas.test/introspect: RangeError ECONNREFUSED "],
  ["the database refuses the row", () => login({ database: refused("23505") }), `to a users.id: ${QUOTE} `, "to a users.id: RangeError 23505 "],
  ["the database is not there", () => login({ database: refused("CONNECTION_CLOSED") }), `to a users.id: ${QUOTE} `, "to a users.id: RangeError CONNECTION_CLOSED "],
  ["the peer's address is not known", async () => {
    __resetAuthWarningsForTest();
    const app = new Hono();
    app.use("*", createAuthMiddleware(LOCAL, createIntrospector(LOCAL)));
    expect((await app.request("/chat", {}, { requestIP: () => { throw refused("ENOTSUP"); } })).status).toBe(401);
  }, `the peer address (${QUOTE})`, "the peer address (RangeError ENOTSUP "],
];

/** What the log says of a call and a socket with this `Sec-Fetch-Site`; both are refused. */
const refusedFrom = async (site: string, port: number) => {
  __resetOriginWarningsForTest();
  const app = new Hono();
  app.use("*", createOriginMiddleware([], port, "off"));
  expect((await app.request("/api/users", { method: "POST", headers: { "sec-fetch-site": site } })).status).toBe(403);
  const socket = await createWsUpgradeAuthorizer(OFF, port, createIntrospector(OFF))(new Request("http://127.0.0.1/chat/ws", { headers: { "sec-fetch-site": site } }), "203.0.113.9");
  expect(socket.ok).toBe(false);
};
test.each(["default", "nais"] as const)("a call from another site: the log names a known Sec-Fetch-Site, and any other one is the same word: %s", async (profile) => {
  for (const [site, says] of [["cross-site", "cross-site"], [" Same-Site ", "same-site"], [WROTE, "unknown"], ["same-origin, none", "unknown"], ["x".repeat(4000), "unknown"]] as const) {
    __resetWsWarningsForTest();
    const log = await loggedOn(profile, () => refusedFrom(site, 3010));
    expect(log).toContain(`Refused a cross-origin POST /api/users (sec-fetch-site ${says}) `);
    expect(log).toContain(`Refused a cross-origin WebSocket upgrade (sec-fetch-site ${says}) `);
    expect(log.length).toBeLessThan(500);
  }
  // Each new value was a line, and a key that was never removed.
  __resetWsWarningsForTest();
  const log = await loggedOn(profile, async () => { for (let i = 0; i < 20; i++) await refusedFrom(`made-up-${i}`, 3010); });
  expect(log.match(/WebSocket upgrade/g)).toHaveLength(1);
});

test.each(LINES)("%s", async (_, run, there, here) => {
  expect(await loggedOn("default", run)).toContain(there);
  const shared = await loggedOn("nais", run);
  expect(shared).toContain(here);
  expect(shared).toMatch(HERE);
  expect(shared).not.toContain("Zeppelin");
});
