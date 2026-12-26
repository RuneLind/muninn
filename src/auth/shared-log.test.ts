/** What the log says of a login that failed: on the shared instance which error and where, never its
 *  text, since a database error quotes the row; on any other what it always said. */
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { loggedOn } from "../test/logged.ts";
import { createEntraIntrospector, createIntrospector } from "./introspect.ts";
import { __resetAuthWarningsForTest, createAuthMiddleware } from "./middleware.ts";
import { resolveAuthConfig } from "./mode.ts";

const BOTH = { MUNINN_ADMIN_IDENTS: "X999999", MUNINN_ALLOWED_ORIGINS: "https://muninn.example.test" };
const ENTRA = resolveAuthConfig({
  MUNINN_AUTH: "entra", NAIS_TOKEN_INTROSPECTION_ENDPOINT: "http://texas.test/introspect", MUNINN_TENANT: "example-tenant",
  ...BOTH,
});
const LOCAL = resolveAuthConfig({ MUNINN_AUTH: "local", MUNINN_LOCAL_USER: "u1", MUNINN_LOCAL_TOKEN: "a-token-of-the-test-32-characters", ...BOTH });
const HERE = /src\/auth\/shared-log\.test\.ts:\d+/;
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

test.each(LINES)("%s", async (_, run, there, here) => {
  expect(await loggedOn("default", run)).toContain(there);
  const shared = await loggedOn("nais", run);
  expect(shared).toContain(here);
  expect(shared).toMatch(HERE);
  expect(shared).not.toContain("Zeppelin");
});
