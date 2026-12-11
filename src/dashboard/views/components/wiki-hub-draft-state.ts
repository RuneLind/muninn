/**
 * The hub-draft buttons' client state (plan `muninn-theme-map-hub-drafts`,
 * P2), shared by the What you're following card and the theme page: the jobs
 * this tab started, and the newest `hubDrafts` any work-map GET read (the
 * work-map cache keys on the run time, which a draft does not move, so its
 * body goes stale while a newer read does not). A listener repaints each
 * surface. Nothing runs at import.
 */
import type { HubDrafts, HubJobView } from "./wiki-work-card.ts";

/** How often the status poll asks, and how long it keeps asking. */
const HUB_POLL_MS = 2_000;
const HUB_POLL_MAX_MS = 15 * 60_000;

const jobs = new Map<string, HubJobView>();
/** The `hubDrafts` of the last work-map GET this tab read, whichever surface read it. */
let latest: { runAt: number; drafts: HubDrafts } | null = null;
const listeners = new Set<() => void>();
/** Set once this tab started a draft: a return to the tab reads the rows again. */
let rereadWiki: ((url: string) => string) | null = null;
let listening = false;

export function hubDraftJobs(): ReadonlyMap<string, HubJobView> {
  return jobs;
}

/** Record a work-map GET's `hubDrafts`; every GET site calls it as the body arrives. */
export function noteHubDrafts(body: unknown): void {
  const b = body as { map?: { runAtMs?: unknown } | null; hubDrafts?: unknown } | null;
  if (b && typeof b.map?.runAtMs === "number" && b.hubDrafts && typeof b.hubDrafts === "object") latest = { runAt: b.map.runAtMs, drafts: b.hubDrafts as HubDrafts };
}

/** The newest `hubDrafts` for the map run `runAt`: the last GET read, else the body's. */
export function currentHubDrafts(runAt: number, fromBody: HubDrafts | undefined): HubDrafts {
  return latest && latest.runAt === runAt ? latest.drafts : (fromBody ?? {});
}

/** Repaint `fn` on every change; returns the unsubscribe. */
export function onHubDraftChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(): void {
  for (const fn of listeners) fn();
}

function setJob(key: string, view: HubJobView): void {
  jobs.set(key, view);
  emit();
}

/** Read the GET again for its `hubDrafts`. */
async function refreshDrafts(withWiki: (url: string) => string): Promise<void> {
  try {
    const r = await fetch(withWiki("/api/wiki/work-map"));
    if (r.ok) noteHubDrafts(await r.json());
  } catch {
    // The buttons keep what they showed; a reload reads them again.
  }
}

/** A refusal's note: its text and what holds the target (a gate card, a page), linked by the control. */
function refusalOf(body: Record<string, unknown>, status: number): HubJobView {
  const text = typeof body.error === "string" && body.error ? body.error : `failed (${status})`;
  return {
    phase: "message",
    text,
    tone: "warn",
    ...(typeof body.proposalId === "string" && body.proposalId ? { proposalId: body.proposalId } : {}),
    ...(typeof body.page === "string" && body.page ? { page: body.page } : {}),
  };
}

/** After this tab's first draft, coming back to it (from the gate, say) reads the rows again. */
function watchReturns(withWiki: (url: string) => string): void {
  rereadWiki = withWiki;
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && rereadWiki) void refreshDrafts(rereadWiki).then(emit);
  });
}

/** Start a hub draft for `key` and follow it to its end. */
export function startHubDraft(key: string, withWiki: (url: string) => string): void {
  if (jobs.get(key)?.phase === "running") return;
  setJob(key, { phase: "running" });
  watchReturns(withWiki);
  const finish = async (view: HubJobView) => {
    await refreshDrafts(withWiki);
    setJob(key, view);
  };
  fetch(withWiki("/api/wiki/work-map/draft-hub"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key }),
  })
    .then(async (r) => {
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (r.status !== 202 || typeof body.job !== "string") return finish(refusalOf(body, r.status));
      const job = body.job;
      const since = Date.now();
      const poll = (): void => {
        setTimeout(() => {
          fetch(withWiki(`/api/wiki/work-map/draft-hub/status?job=${encodeURIComponent(job)}`))
            .then(async (res) => {
              const st = (await res.json().catch(() => ({}))) as Record<string, unknown>;
              if (res.ok && st.state === "running") {
                if (Date.now() - since > HUB_POLL_MAX_MS) return finish({ phase: "message", text: "Still drafting — reload later.", tone: "info" });
                return poll();
              }
              if (st.state === "done" && st.status === 200) return finish({ phase: "message", text: "Drafted: waiting in the Gardener.", tone: "info" });
              return finish(refusalOf(st, typeof st.status === "number" ? st.status : res.status));
            })
            .catch(() => finish({ phase: "message", text: "Couldn’t check on the draft — reload to see it.", tone: "warn" }));
        }, HUB_POLL_MS);
      };
      poll();
    })
    .catch(() => finish({ phase: "message", text: "The server did not answer.", tone: "warn" }));
}
