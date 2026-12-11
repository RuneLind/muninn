/**
 * The hub-draft buttons' client state (plan `muninn-theme-map-hub-drafts`,
 * P2), shared by the What you're following card and the theme page: the jobs
 * this tab started, and the newest `hubDrafts` read after one settled (the
 * work-map cache keys on the run time, which a draft does not move). A
 * listener repaints each surface. Nothing runs at import.
 */
import type { HubDrafts, HubJobView } from "./wiki-work-card.ts";

/** How often the status poll asks, and how long it keeps asking. */
const HUB_POLL_MS = 2_000;
const HUB_POLL_MAX_MS = 15 * 60_000;

const jobs = new Map<string, HubJobView>();
let fresh: { runAt: number; drafts: HubDrafts } | null = null;
const listeners = new Set<() => void>();

export function hubDraftJobs(): ReadonlyMap<string, HubJobView> {
  return jobs;
}

/** The newest `hubDrafts` for the map run `runAt`: one read after a job, else the body's. */
export function currentHubDrafts(runAt: number, fromBody: HubDrafts | undefined): HubDrafts {
  return fresh && fresh.runAt === runAt ? fresh.drafts : (fromBody ?? {});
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
    const body = (await r.json()) as { map?: { runAtMs?: number } | null; hubDrafts?: HubDrafts };
    if (r.ok && body.map && typeof body.map.runAtMs === "number" && body.hubDrafts) fresh = { runAt: body.map.runAtMs, drafts: body.hubDrafts };
  } catch {
    // The buttons keep what they showed; a reload reads them again.
  }
}

function errorOf(body: Record<string, unknown>, status: number): string {
  return typeof body.error === "string" && body.error ? body.error : `failed (${status})`;
}

/** Start a hub draft for `key` and follow it to its end. */
export function startHubDraft(key: string, withWiki: (url: string) => string): void {
  if (jobs.get(key)?.phase === "running") return;
  setJob(key, { phase: "running" });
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
      if (r.status !== 202 || typeof body.job !== "string") return finish({ phase: "message", text: errorOf(body, r.status), tone: "warn" });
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
              return finish({ phase: "message", text: errorOf(st, typeof st.status === "number" ? st.status : res.status), tone: "warn" });
            })
            .catch(() => finish({ phase: "message", text: "Couldn’t check on the draft — reload to see it.", tone: "warn" }));
        }, HUB_POLL_MS);
      };
      poll();
    })
    .catch(() => finish({ phase: "message", text: "The server did not answer.", tone: "warn" }));
}
