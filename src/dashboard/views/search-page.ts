import { SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { helpersClientScript } from "./components/helpers-client.ts";
import { docPanelStyles, docPanelHtml, docPanelScript } from "./components/doc-panel.ts";
import { MARKED_SCRIPT } from "./components/marked-script.ts";
import { pageHeaderHtml, pageHeaderStyles } from "./components/page-header.ts";
import { searchStatsHtml, searchStatsScript } from "./components/search-stats.ts";
import { searchFormStyles, searchFormHtml, searchFormScript } from "./components/search-form.ts";
import { searchResultsStyles, searchResultsHtml, searchResultsScript } from "./components/search-results.ts";
import { searchSwitchHtml, searchSwitchStyles, slidesLineHtml, slidesLineScript, slidesLineStyles } from "./components/search-switch.ts";

export async function renderSearchPage({ slides }: { slides: boolean }): Promise<string> {
  const helpers = await helpersClientScript();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Muninn - Search</title>
  <style>
    ${SHARED_STYLES}
    ${pageHeaderStyles()}
    ${searchFormStyles()}
    ${searchResultsStyles()}
    ${docPanelStyles()}
    ${slides ? searchSwitchStyles() + slidesLineStyles() : ""}
  </style>
</head>
<body>
  ${renderNav("search")}
  ${slides ? `<div class="search-switch-row">${searchSwitchHtml("documents")}${slidesLineHtml}</div>` : ""}

  <div class="error-banner" id="errorBanner">
    Knowledge API is not available. This feature requires an external knowledge/vector search server.
    Set <code>KNOWLEDGE_API_URL</code> in your <code>.env</code> file to connect.
  </div>

  <div class="page-top">
    ${pageHeaderHtml({ title: "Search", lead: "Finds documents by what they are about, in all collections or one." })}
    ${searchStatsHtml()}
  </div>

  ${searchFormHtml()}

  ${docPanelHtml()}

  ${MARKED_SCRIPT}

  ${searchResultsHtml({ slides })}

  <script>
    ${helpers}
    ${searchResultsScript()}
    ${searchStatsScript()}
    ${slides ? slidesLineScript() : "function slidesSearch() {}"}
    ${searchFormScript({ slides })}
    ${docPanelScript()}

    // Delegated click handler for index links
    document.addEventListener('click', (e) => {
      const link = e.target.closest('.index-link');
      if (link) {
        e.preventDefault();
        openDocPanel(link.dataset.collection, link.dataset.docid, link.dataset.url);
      }
    });

    // Init
    checkApiHealth();
    loadCollections();
    searchFromAddress();
  </script>
</body>
</html>`;
}
