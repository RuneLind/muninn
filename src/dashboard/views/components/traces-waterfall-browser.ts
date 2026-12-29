/// <reference lib="dom" />
/**
 * Browser entrypoint for the traces-waterfall script. Bundled by Bun.build()
 * (see traces-waterfall-client.ts) and injected as an IIFE into the traces
 * page's inline `<script>`.
 *
 * Two cross-script bridges to mind:
 *  - Writes `currentWaterfallTraceId` and `waterfallSpans` onto `globalThis`
 *    because `traces-prompt-modal.ts` reads them as bare identifiers from the
 *    surrounding inline-script global scope.
 *  - Exposes the click handlers (`loadWaterfall`, `closeWaterfall`,
 *    `closeSpanDetails`) plus `parkWaterfallAtTop` / `refreshWaterfallPlacement`
 *    on `globalThis` so HTML inline `onclick=` attrs and `traces-list.ts`
 *    (which calls `loadWaterfall(traceId)` from row clicks, then parks the
 *    panel before re-rendering the table body and re-docks it after) can reach
 *    them by bare name.
 *
 * `renderToolDetail` and `__tdrState` are read off `globalThis` because their
 * source (`tool-detail-renderers.ts`) is still a JS-string component.
 */

import { escHtml } from "./escape.ts";
import { extractToolInputLabel } from "./tool-helpers.ts";
import { deriveSpanLabelHtml } from "./span-label.ts";
import { fmtDuration } from "./helpers.ts";

interface WaterfallSpan {
  id: string;
  parentId?: string | null;
  name: string;
  kind: string;
  status: string;
  startedAt: number;
  durationMs?: number | null;
  attributes?: {
    toolName?: unknown;
    toolId?: unknown;
    input?: unknown;
    synthesized?: boolean;
    connector?: string;
    model?: string;
    requestedModel?: string;
    /** Haiku-router backend (cli/anthropic/copilot) on router-backed spans that
     *  deliberately do NOT carry a `connector` (factcheck extract, gardener
     *  cluster/map) — see aiSpanLabel. */
    haikuBackend?: string;
    [k: string]: unknown;
  };
}

/** What a `/traces` URL fragment asks for. */
export interface TraceHashTarget {
  readonly traceId: string;
  /** Whether the prompt modal should be opened on top of the waterfall. */
  readonly prompt: boolean;
  /** The pass to open it on. Absent ⇒ the route's default (the summary pass). */
  readonly pass?: string;
}

/**
 * A `traces.trace_id`. Every id this page links to is one, so anything else is
 * a malformed fragment.
 */
const TRACE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse `#<traceId>`, `#<traceId>/prompt` and `#<traceId>/prompt/<pass>`.
 *
 * In the bundle rather than in the page's inline script so it can be unit
 * tested: a `#` fragment is NOT url-decoded by the browser, the pass carries a
 * `:` (`claude:select`) that must survive one encode/decode round trip, and a
 * mis-parse is silent — the modal simply does not open. A pass that will not
 * decode (a lone `%`) falls back to the default rather than throwing, which
 * would take the waterfall down with it.
 *
 * **The trace id must be a UUID**, and that is a gate rather than tidiness: a
 * fragment is not url-decoded by the browser, and the id reaches BOTH a fetch
 * url and a `querySelector` attribute selector verbatim.
 * `#<id>?x=1/prompt/claude` built `/api/prompts/<id>?x=1?pass=claude` — a second
 * `?`, i.e. a request nobody wrote — and `#a"]x/prompt` threw inside
 * `querySelector` and took the whole deep-link handler down with it. A junk id
 * is answered `null`, which the page reads as "this fragment asks for nothing".
 */
export function parseTraceHash(hash: string): TraceHashTarget | null {
  const raw = (hash || "").replace(/^#/, "").trim();
  if (!raw) return null;
  const [traceId, marker, ...rest] = raw.split("/");
  if (!traceId || !TRACE_ID_RE.test(traceId)) return null;
  if (marker !== "prompt") return { traceId, prompt: false };
  const encoded = rest.join("/");
  if (!encoded) return { traceId, prompt: true };
  try {
    return { traceId, prompt: true, pass: decodeURIComponent(encoded) };
  } catch {
    return { traceId, prompt: true };
  }
}

interface WaterfallGlobals {
  currentWaterfallTraceId: string | null;
  parseTraceHash: typeof parseTraceHash;
  waterfallSpans: WaterfallSpan[];
  loadWaterfall: (traceId: string) => Promise<void>;
  closeWaterfall: () => void;
  closeSpanDetails: () => void;
  parkWaterfallAtTop: () => void;
  refreshWaterfallPlacement: () => void;
  renderToolDetail?: (span: WaterfallSpan) => string;
  __tdrState?: { showRaw: boolean; showResponse: boolean; attrs: unknown };
}

const g = globalThis as typeof globalThis & WaterfallGlobals;
g.currentWaterfallTraceId = null;
g.waterfallSpans = [];

let waterfallSpanById: Record<string, WaterfallSpan> = {};
let waterfallChildrenByParent: Record<string, WaterfallSpan[]> = {};
let collapsedSpanIds = new Set<string>();
/** The step whose details are open, by its place in `waterfallSpans`; -1 is none. */
let openStep = -1;

function buildWaterfallState(spans: WaterfallSpan[]): {
  sorted: WaterfallSpan[];
  spanById: Record<string, WaterfallSpan>;
  childrenByParent: Record<string, WaterfallSpan[]>;
} {
  const spanById: Record<string, WaterfallSpan> = {};
  const childrenByParent: Record<string, WaterfallSpan[]> = {};
  spans.forEach((s) => {
    spanById[s.id] = s;
    if (s.parentId) {
      if (!childrenByParent[s.parentId]) childrenByParent[s.parentId] = [];
      childrenByParent[s.parentId]!.push(s);
    }
  });
  // The DB sort by startedAt is unstable when a synthesized stage span starts
  // at offset 0 from its tool parent — without explicit DFS the child renders
  // above the parent.
  const byStart = (a: WaterfallSpan, b: WaterfallSpan) => a.startedAt - b.startedAt;
  const roots = spans.filter((s) => !s.parentId || !spanById[s.parentId]).sort(byStart);
  Object.keys(childrenByParent).forEach((k) => childrenByParent[k]!.sort(byStart));

  const sorted: WaterfallSpan[] = [];
  const visited = new Set<string>();
  function visit(s: WaterfallSpan) {
    if (visited.has(s.id)) return;
    visited.add(s.id);
    sorted.push(s);
    childrenByParent[s.id]?.forEach(visit);
  }
  roots.forEach(visit);
  // Append unreachable nodes so a malformed tree doesn't silently drop spans.
  // An orphan means a parent_id pointed at a span that wasn't returned —
  // surface the count to the operator console.
  let orphans = 0;
  spans.forEach((s) => {
    if (!visited.has(s.id)) {
      sorted.push(s);
      orphans++;
    }
  });
  if (orphans > 0) {
    console.warn(
      "[trace] " + orphans + " orphan span(s) attached at root — parent_id missing from trace",
    );
  }
  return { sorted, spanById, childrenByParent };
}

async function loadWaterfall(traceId: string): Promise<void> {
  try {
    g.currentWaterfallTraceId = traceId;
    const res = await fetch("/api/traces/" + traceId);
    const { spans } = (await res.json()) as { spans: WaterfallSpan[] };
    if (spans.length === 0) {
      // A silent `return` here made a real product defect out of PR D's trace
      // guard: `GET /api/traces` is unfiltered while `/api/traces/:id` answers
      // `{spans: []}` for a trace the session does not own, so on an
      // authenticating instance the row is listed, the click does literally
      // nothing, and nothing anywhere says why. Say it instead. (The zone model
      // puts `/api/traces` and its index in the admin zone; FILTERING that list
      // to the caller's own rows is still a separate, unshipped change.)
      document.getElementById("waterfallTitle")!.textContent = "No spans for this trace";
      document.getElementById("waterfall")!.innerHTML =
        '<div class="empty-state">This trace has no spans, or it belongs to another user.</div>';
      document.getElementById("waterfallContainer")!.classList.add("visible");
      return;
    }

    const root = spans.find((s) => !s.parentId) || spans[0]!;
    document.getElementById("waterfallTitle")!.textContent =
      root.name + " (" + fmtDuration(root.durationMs) + ")";

    document
      .querySelectorAll(".trace-table tr")
      .forEach((r) => r.classList.remove("expanded"));
    document
      .querySelector('tr[data-trace="' + traceId + '"]')
      ?.classList.add("expanded");

    // Dock the panel directly under the row that was clicked rather than at
    // the top of the page — clicking a row deep in the list shouldn't force a
    // scroll back up to read its trace. Falls back to the top-of-content slot
    // if the row isn't on the current page/filter.
    placeWaterfallAfterRow(traceId);
    document.getElementById("waterfallContainer")!.classList.add("visible");

    // Single index pass per trace load — renderWaterfall and the collapse
    // helpers all read from this cache, so chevron toggles don't re-walk.
    const built = buildWaterfallState(spans);
    g.waterfallSpans = built.sorted;
    waterfallSpanById = built.spanById;
    waterfallChildrenByParent = built.childrenByParent;

    // Auto-collapse parents whose children are synthesized stage spans
    // (index.fetch / boost.title / assemble). Same info is one click away
    // in the search detail panel.
    collapsedSpanIds = new Set();
    g.waterfallSpans.forEach((s) => {
      if (spanHasCollapsibleChildren(s.id)) collapsedSpanIds.add(s.id);
    });

    openStep = -1;
    renderWaterfall();
    document.getElementById("spanDetails")!.classList.remove("visible");
  } catch (e) {
    console.error("Failed to load waterfall", e);
  }
}

/** Dock #waterfallContainer into a full-width row immediately below the
 *  clicked trace row. Reuses a single host <tr>, so re-clicking another row
 *  just re-parents it. When the row isn't present (filtered out, on another
 *  page, or replaced by an auto-refresh) the panel falls back to its static
 *  slot at the top of `.content`. */
function placeWaterfallAfterRow(traceId: string): void {
  const container = document.getElementById("waterfallContainer");
  if (!container) return;
  const row = document.querySelector<HTMLTableRowElement>('tr[data-trace="' + traceId + '"]');
  const tbody = row?.parentElement ?? null;
  if (!row || !tbody) {
    parkWaterfallAtTop();
    return;
  }
  let host = document.getElementById("waterfallHostRow") as HTMLTableRowElement | null;
  if (!host) {
    host = document.createElement("tr");
    host.id = "waterfallHostRow";
    const td = document.createElement("td");
    td.className = "waterfall-host-cell";
    host.appendChild(td);
  }
  const cell = host.firstElementChild as HTMLTableCellElement;
  cell.colSpan = document.querySelectorAll(".trace-table thead th").length || 9;
  tbody.insertBefore(host, row.nextSibling);
  cell.appendChild(container);
}

/** Detach the panel from any in-table host row and return it to the static
 *  slot at the top of `.content` where the server-rendered HTML puts it. */
function parkWaterfallAtTop(): void {
  const container = document.getElementById("waterfallContainer");
  const content = document.querySelector(".content");
  if (container && content && container.parentElement !== content) {
    content.insertBefore(container, content.firstChild);
  }
  document.getElementById("waterfallHostRow")?.remove();
}

/** Re-dock the panel after renderTraceList() rebuilds the table body — the
 *  old host row, and the row it sat under, were just replaced. No-op unless a
 *  trace is currently open. Called by traces-list.ts via globalThis. */
function refreshWaterfallPlacement(): void {
  const container = document.getElementById("waterfallContainer");
  if (!container || !container.classList.contains("visible")) return;
  if (!g.currentWaterfallTraceId) return;
  placeWaterfallAfterRow(g.currentWaterfallTraceId);
}

function spanHasCollapsibleChildren(spanId: string): boolean {
  const kids = waterfallChildrenByParent[spanId] || [];
  return kids.some((k) => k.attributes?.synthesized === true);
}

function toggleCollapse(spanId: string): void {
  if (collapsedSpanIds.has(spanId)) collapsedSpanIds.delete(spanId);
  else collapsedSpanIds.add(spanId);
  renderWaterfall();
}

// An AI span is any span carrying a connector or model attribute — mirrors the
// server-side recognition in getRecentTraces' walk aggregate. The widened
// recognition (connector OR model OR requestedModel) intentionally catches
// factcheck's claude:claim-<i>/compose spans, task:briefing → claude, gardener
// draft → claude, model-only extractor spans, and model-carrying ROOT spans
// (capture:<source>, interest_profile, draft:source — they stamp `model` on
// their own attrs at finish). But recognition MUST NOT erase span identity:
// only a span named exactly "claude" gets its NAME replaced by the connector/
// model pair. Every other AI-recognized span KEEPS its name as the primary
// label and appends connector/model as secondary info — otherwise co-resident
// chat extractors (memory_extraction/…), the claim index on claude:claim-<i>,
// and per-source watchers all collapse to the same "{connector}, {model}"
// string and become indistinguishable in the waterfall.
function isAiSpan(s: WaterfallSpan): boolean {
  if (!s) return false;
  const a = s.attributes ?? {};
  return !!(a.connector || a.model || a.requestedModel || a.haikuBackend);
}
// Friendly display for a Haiku-router backend value (cli/anthropic/copilot/vertex);
// leaves real ConnectorType values (claude-sdk/copilot-sdk/…) untouched.
function backendDisplay(v: string): string {
  // Both the legacy bare backend token (`cli`, still on historical `haikuBackend`
  // rows) and the unified connector value (`claude-cli`, stamped via
  // `backendConnector` on router-backed rows) render as "Claude Code".
  if (v === "cli" || v === "claude-cli") return "Claude Code";
  if (v === "anthropic") return "Anthropic API";
  if (v === "copilot") return "Copilot SDK";
  if (v === "vertex") return "Vertex AI";
  return v;
}
// For a bare "claude" span: "{connector}, {model}" — and "unknown" (never a
// fabricated "claude-cli") for a truly connector-less claude span, the honesty
// fix. For any other AI span: keep the name and append "{connector}, {model}"
// (or just the model when connector is absent — NO "unknown" for named spans),
// e.g. "claude:claim-0 · claude-sdk, claude-sonnet-5-6".
function aiSpanLabel(s: WaterfallSpan): string {
  const a = s.attributes ?? {};
  const model = a.model || a.requestedModel || "";
  if (s.name === "claude") {
    const conn = a.connector || "unknown";
    return model ? conn + ", " + model : conn;
  }
  // Extractor / interest_profile spans stamp a bare Haiku-router backend token
  // (cli/anthropic/copilot) as `connector`, so route `connector` through
  // backendDisplay too — real ConnectorType values (claude-cli/claude-sdk/
  // copilot-sdk/openai-compat) pass through untouched. Router-backed spans
  // (factcheck extract, gardener cluster/map) carry the backend on `haikuBackend`
  // instead — fall back to it (also rendered friendly).
  const conn = a.connector
    ? backendDisplay(a.connector)
    : a.haikuBackend
      ? backendDisplay(a.haikuBackend)
      : "";
  let secondary = "";
  if (conn && model) secondary = conn + ", " + model;
  else if (conn) secondary = conn;
  else secondary = model;
  return secondary ? s.name + " · " + secondary : s.name;
}

function isToolSpan(s: WaterfallSpan): boolean {
  return !!(s.attributes?.toolName || s.attributes?.toolId);
}

function renderWaterfall(): void {
  const spans = g.waterfallSpans;
  const el = document.getElementById("waterfall")!;
  if (spans.length === 0) {
    el.innerHTML = '<div class="empty">No spans</div>';
    return;
  }

  // One DFS from each collapsed root marks every descendant — turns the
  // per-row ancestor walk into an O(1) Set lookup.
  const hiddenSpanIds = new Set<string>();
  function hideDescendants(parentId: string): void {
    const kids = waterfallChildrenByParent[parentId];
    if (!kids) return;
    for (const k of kids) {
      hiddenSpanIds.add(k.id);
      hideDescendants(k.id);
    }
  }
  collapsedSpanIds.forEach(hideDescendants);

  function nestingDepth(s: WaterfallSpan): number {
    let depth = 0;
    let current: WaterfallSpan = s;
    while (current.parentId && waterfallSpanById[current.parentId]) {
      depth++;
      current = waterfallSpanById[current.parentId]!;
    }
    return depth;
  }

  // spread + map allocates twice and risks "too many arguments" for traces
  // with thousands of spans, so fold min/max in one pass.
  let minTime = Infinity;
  let maxTime = -Infinity;
  for (const s of spans) {
    if (s.startedAt < minTime) minTime = s.startedAt;
    const end = s.startedAt + (s.durationMs || 0);
    if (end > maxTime) maxTime = end;
  }
  const totalRange = Math.max(maxTime - minTime, 1);

  el.innerHTML = spans
    .map((s, i) => {
      // Original index i is preserved on visible rows so the click-to-detail
      // handler can index back into waterfallSpans regardless of how many
      // rows the collapse filter dropped.
      if (hiddenSpanIds.has(s.id)) return "";

      const left = ((s.startedAt - minTime) / totalRange) * 100;
      const width =
        s.kind === "event" ? 0.3 : Math.max(((s.durationMs || 0) / totalRange) * 100, 0.3);
      const statusClass = s.status === "error" ? " status-error" : "";
      const indent = "  ".repeat(nestingDepth(s));
      const chip = isToolSpan(s) ? deriveSpanLabelHtml(s) : null;
      const aiLabel = !chip && isAiSpan(s) ? aiSpanLabel(s) : null;
      const fallbackName = aiLabel || s.name;
      // chip.html is already escaped; the indent is plain NBSPs so it doesn't
      // need escaping itself, but escHtml is a no-op on those characters.
      const labelInner = chip ? escHtml(indent) + chip.html : escHtml(indent + fallbackName);
      const labelTooltip = chip ? chip.tooltip : fallbackName;
      const isCollapsed = collapsedSpanIds.has(s.id);
      const toggleHtml = spanHasCollapsibleChildren(s.id)
        ? `<span class="waterfall-toggle" data-toggle-id="${s.id}" title="${
            isCollapsed ? "Expand stage spans" : "Collapse stage spans"
          }">${isCollapsed ? "▸" : "▾"}</span>`
        : '<span class="waterfall-toggle waterfall-toggle-spacer"></span>';
      const barKind = isToolSpan(s) ? "tool" : s.kind;
      const inputLabel = isToolSpan(s) ? extractToolInputLabel(s.attributes?.input) : "";
      const right = 100 - left - width;
      const place = Math.max(left, right) < 35 ? " under" : left > right ? " before" : "";
      const inputHtml = inputLabel
        ? `<span class="waterfall-input${place}" title="${escHtml(inputLabel)}">${escHtml(inputLabel)}</span>`
        : "";
      return (
        `<div class="waterfall-row${i === openStep ? " open" : ""}" data-span-index="${i}">` +
        `<div class="waterfall-label" title="${escHtml(labelTooltip)}">${toggleHtml}${labelInner}</div>` +
        `<div class="waterfall-bar-container" style="--start:${left}%;--end:${left + width}%">` +
        `<div class="waterfall-bar kind-${barKind}${statusClass}" ` +
        `style="left:${left}%;width:${width}%">` +
        `<span class="waterfall-duration">${fmtDuration(s.durationMs)}</span></div>` +
        inputHtml +
        `</div></div>`
      );
    })
    .join("");
}

let markedBefore = "";
document.getElementById("waterfall")!.addEventListener("mousedown", () => { markedBefore = String(getSelection()); });

// Delegated click handler: the arrow only folds; anywhere else on a step opens its details.
document.getElementById("waterfall")!.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const toggle = target.closest<HTMLElement>("[data-toggle-id]");
  if (toggle) {
    event.stopPropagation();
    toggleCollapse(toggle.dataset.toggleId!);
    return;
  }
  const row = target.closest<HTMLElement>("[data-span-index]");
  if (!row) return;
  const marked = String(getSelection());
  if (marked && marked !== markedBefore) return; // this press marked text
  event.stopPropagation();
  const at = parseInt(row.dataset.spanIndex!, 10), span = g.waterfallSpans[at];
  if (!span) return;
  markStep(at);
  document.getElementById("spanDetails")!.classList.add("visible");
  const titleName = isAiSpan(span) ? aiSpanLabel(span) : span.name;
  document.getElementById("spanDetailsTitle")!.textContent =
    titleName + " (" + span.kind + ", " + span.status + ")";
  const host = document.getElementById("spanDetailsJson")!;
  // renderToolDetail picks the best panel: v1 search trace, per-tool renderer
  // (graph node, symbol context, list_files, read_source, search_pattern), or
  // smart generic. Reset the raw toggle on every span open so the panel
  // always opens in structured mode.
  if (typeof g.renderToolDetail === "function") {
    if (g.__tdrState) {
      g.__tdrState.showRaw = false;
      g.__tdrState.showResponse = false;
    }
    host.innerHTML = g.renderToolDetail(span);
  } else {
    host.innerHTML = "<pre>" + escHtml(JSON.stringify(span.attributes || {}, null, 2)) + "</pre>";
  }
  // Below the steps on a narrow page, and with many of them below the screen.
  document.getElementById("spanDetails")!.scrollIntoView({ block: "nearest" });
});

/** Marks the step whose details are open, so that one finds back to it. Returns the one marked before. */
function markStep(at: number): HTMLElement | null {
  const step = (i: number) => document.querySelector<HTMLElement>(`[data-span-index="${i}"]`), was = step(openStep);
  was?.classList.remove("open");
  openStep = at;
  step(at)?.classList.add("open");
  return was;
}

function closeWaterfall(): void {
  document.getElementById("waterfallContainer")!.classList.remove("visible");
  document.getElementById("spanDetails")!.classList.remove("visible");
  document.querySelectorAll(".trace-table tr").forEach((r) => r.classList.remove("expanded"));
  parkWaterfallAtTop();
}

function closeSpanDetails(): void {
  document.getElementById("spanDetails")!.classList.remove("visible");
  markStep(-1)?.scrollIntoView({ block: "nearest" });
}

// Esc closes the drawer first if open, then the waterfall. Doesn't
// preventDefault unless something was actually closed, so other shortcuts
// are unaffected.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const det = document.getElementById("spanDetails");
  if (det?.classList.contains("visible")) {
    e.preventDefault();
    closeSpanDetails();
    return;
  }
  const wf = document.getElementById("waterfallContainer");
  if (wf?.classList.contains("visible")) {
    e.preventDefault();
    closeWaterfall();
  }
});

g.parseTraceHash = parseTraceHash;
g.loadWaterfall = loadWaterfall;
g.closeWaterfall = closeWaterfall;
g.closeSpanDetails = closeSpanDetails;
g.parkWaterfallAtTop = parkWaterfallAtTop;
g.refreshWaterfallPlacement = refreshWaterfallPlacement;
