/**
 * The one signal that a capture has kept slides in a video's folder. Its own
 * listener set for the reason in `document-deleted.ts`: `keepReferencedFrames`
 * must not import what listens to it (`slide-text.ts` imports `frames.ts`).
 */

import { getLog } from "../logging.ts";
import type { FrameSource } from "./frames.ts";

const log = getLog("summaries", "frames-kept");

export interface FramesKept {
  source: FrameSource;
  id: string;
  /** The frames root the slides were kept under. */
  root: string;
}

type Listener = (event: FramesKept) => void;

const listeners = new Set<Listener>();

/** Subscribe; the return value unsubscribes. */
export function onFramesKept(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Never throws: the slides are kept whatever a listener does. */
export function notifyFramesKept(event: FramesKept): void {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (err) {
      log.error("A frames-kept listener threw for {source}/{id}: {error}", {
        source: event.source.name,
        id: event.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
