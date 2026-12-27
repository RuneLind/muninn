import type { Hono } from "hono";
import type { Config } from "../../config.ts";
import { renderSearchPage } from "../views/search-page.ts";
import { renderSearchDocumentPage } from "../views/search-document-page.ts";
import { renderSearchSlidesPage } from "../views/search-slides-page.ts";
import { droppedRouteGroups } from "../route-groups.ts";
import { knowledgeApiHandler } from "../../ai/knowledge-api-client.ts";
import { framesRootDir } from "../../summaries/frames.ts";
import { hasSlides } from "../../summaries/slide-index.ts";

/** `framesRoot` is only given by tests. */
export function registerSearchRoutes(app: Hono, config: Config, { framesRoot = framesRootDir() }: { framesRoot?: string } = {}): void {
  const KNOWLEDGE_API_URL = config.knowledgeApiUrl;
  // The slides' own routes are in this group, and without them there is nothing to search.
  const slidesServed = !droppedRouteGroups(config.profile).has("summaries");

  app.get("/search", async (c) => {
    return c.html(await renderSearchPage({ slides: slidesServed && (await hasSlides(framesRoot)) }));
  });

  if (slidesServed) {
    app.get("/search/slides", async (c) => {
      return c.html(await renderSearchSlidesPage({ slides: await hasSlides(framesRoot) }));
    });
  }

  app.get("/search/document/:collection/*", async (c) => {
    const collection = c.req.param("collection");
    const docId = c.req.path.split(`/search/document/${collection}/`)[1] || "";
    return c.html(await renderSearchDocumentPage(collection, decodeURIComponent(docId)));
  });

  app.get("/api/search/health", (c) => {
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, "/health", 3000);
  });

  app.get("/api/search/collections", (c) => {
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, "/api/collections");
  });

  app.get("/api/search/search", async (c) => {
    const query = c.req.query("q");
    if (!query || query.trim().length === 0) {
      return c.json({ results: [] });
    }
    const params = new URLSearchParams({ q: query });
    const limit = c.req.query("limit");
    if (limit) params.set("limit", limit);
    const collections = c.req.queries("collection");
    if (collections?.length) {
      for (const col of collections) params.append("collection", col);
    } else {
      // huginn reranks each collection in turn: over all of them it outlasts the timeout below.
      params.set("rerank", "false");
    }

    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, `/api/search?${params}`, 10000);
  });

  app.get("/api/search/collection/:name/documents", (c) => {
    const name = c.req.param("name");
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, `/api/collection/${encodeURIComponent(name)}/documents`, 10000);
  });

  app.get("/api/search/document/:collection/*", (c) => {
    const collection = c.req.param("collection");
    const docId = c.req.path.split(`/api/search/document/${collection}/`)[1] || "";
    // docId is already URL-encoded from the client request path — pass through as-is
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, `/api/document/${encodeURIComponent(collection)}/${docId}`);
  });
}
