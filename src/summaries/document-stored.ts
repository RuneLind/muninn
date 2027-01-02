/**
 * The signal that huginn has confirmed a write of a summary document, new or
 * over an older one. Its listing shows the write only after the next index run.
 * The counterpart of `document-deleted.ts`: synchronous, and no listener can
 * touch the save.
 */
import { getLog } from "../logging.ts";

const log = getLog("summaries", "document-stored");

export interface SummaryDocumentStored {
  collection: string;
  /** The document id as huginn lists it (its path inside the collection). */
  id: string;
}

type Listener = (event: SummaryDocumentStored) => void;

const listeners = new Set<Listener>();

/** Subscribe; the return value unsubscribes. */
export function onSummaryDocumentStored(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifySummaryDocumentStored(event: SummaryDocumentStored): void {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (err) {
      log.error("A summary-document-stored listener threw for {collection}/{id}: {error}", {
        collection: event.collection,
        id: event.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
