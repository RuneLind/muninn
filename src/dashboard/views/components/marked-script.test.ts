import { describe, expect, test } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { Hono } from "hono";
import pkg from "marked/package.json";
import type { Config } from "../../../config.ts";
import { resolveAuthConfig } from "../../../auth/mode.ts";
import { createZoneMiddleware } from "../../../auth/zone-middleware.ts";
import { renderChatPage } from "../../../chat/views/page.ts";
import { createDashboardRoutes } from "../../routes.ts";
import { renderResearchPage } from "../research-page.ts";
import { renderSearchDocumentPage } from "../search-document-page.ts";
import { renderSearchPage } from "../search-page.ts";
import { renderSummariesPage } from "../summaries-page.ts";
import { docPanelScript } from "./doc-panel.ts";
import { MARKED_PATH, MARKED_SCRIPT, MARKED_URL } from "./marked-script.ts";

const LOCAL = resolveAuthConfig({
  MUNINN_AUTH: "local",
  MUNINN_LOCAL_TOKEN: "a-sufficiently-long-secret",
  MUNINN_LOCAL_USER: "reader",
  MUNINN_ADMIN_IDENTS: "A123456",
  MUNINN_ALLOWED_ORIGINS: "https://muninn.example",
});

/** The real routes behind the real zone middleware, for a role `user`. */
function asUser(profile: "default" | "nais") {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("role", "user");
    c.set("identity", { userId: "reader", displayName: "reader", navIdent: null, oid: null, provider: "local", expiresAt: null });
    await next();
  });
  app.use("*", createZoneMiddleware(LOCAL, { wikiReadSlice: profile === "nais" }));
  app.route("/", createDashboardRoutes({ dashboardPort: 3010, profile } as Config));
  return app;
}

describe("the pages that draw markdown in the browser", () => {
  const pages: [string, () => Promise<string>][] = [
    ["chat", () => renderChatPage()],
    ["search", () => renderSearchPage({ slides: false })],
    ["document", () => renderSearchDocumentPage("c", "a.md")],
    ["summaries", () => renderSummariesPage()],
    ["research", renderResearchPage],
  ];
  for (const [name, render] of pages) {
    test(`${name}: marked comes from muninn, and no script from another server`, async () => {
      const html = await render();
      expect(html.split(MARKED_SCRIPT)).toHaveLength(2);
      expect(html.match(/<script[^>]*\ssrc="(?!\/(?!\/))[^"]*"/g)).toBeNull();
    });
  }
});

describe("GET /marked.min.js", () => {
  for (const profile of ["default", "nais"] as const) {
    test(`${profile}: a role \`user\` gets the installed version, kept for a year`, async () => {
      const res = await asUser(profile).request(MARKED_URL);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(res.headers.get("content-encoding")).toBeNull();
      expect((await res.text()).slice(0, 60)).toContain(`marked v${pkg.version} `);
    });
  }

  test("gzip when the browser takes it, with the same bytes inside", async () => {
    const app = asUser("default");
    const zipped = await app.request(MARKED_URL, { headers: { "Accept-Encoding": "gzip, br" } });
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    const plain = await (await app.request(MARKED_URL)).text();
    expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await zipped.arrayBuffer())))).toBe(plain);
  });

  test("another version, or none, is a 404 that is not kept", async () => {
    for (const url of [`${MARKED_PATH}?v=0.0.1`, MARKED_PATH, `${MARKED_PATH}?v=`]) {
      const res = await asUser("default").request(url);
      expect([url, res.status, res.headers.get("cache-control")]).toEqual([url, 404, "no-store"]);
    }
  });

  test("the file sets the global `marked`, and the pages' overrides take on it", async () => {
    const page = createContext({
      document: { addEventListener() {} },
      esc: (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    });
    runInContext(await (await asUser("default").request(MARKED_URL)).text(), page);
    runInContext(docPanelScript(), page);
    const html = runInContext("renderMarkdown", page)("| a |\n|---|\n| `b` |\n\n<b>raw</b> [bad](javascript:x) [ok](https://e.example/)") as string;
    expect(html).toContain("<td><code>b</code></td>");
    expect(html).toContain('&lt;b&gt;raw&lt;/b&gt; bad <a href="https://e.example/">ok</a>');
  });
});
