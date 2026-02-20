/**
 * In-memory progress tracker for background ingestion.
 *
 * Each import job is keyed by entityId and tracks:
 *  - current step name
 *  - counts (works, credits, edges, entities discovered)
 *  - status: running | done | error
 *
 * Only lives in the Node.js process — no database needed.
 * Entries auto-expire after 5 minutes.
 */

export interface IngestProgress {
  entityId: string;
  entityName: string;
  status: "running" | "done" | "error";
  step: string;
  works: number;
  credits: number;
  edges: number;
  discovered: number;
  startedAt: number;
  elapsed: number;       // seconds
  error?: string;
}

const store = new Map<string, IngestProgress>();

const EXPIRY_MS = 5 * 60 * 1000; // 5 minutes

/** Create or reset progress for an entity */
export function startProgress(entityId: string, entityName: string): void {
  store.set(entityId, {
    entityId,
    entityName,
    status: "running",
    step: "Initialisation…",
    works: 0,
    credits: 0,
    edges: 0,
    discovered: 0,
    startedAt: Date.now(),
    elapsed: 0,
  });
}

/** Update progress mid-flight */
export function updateProgress(
  entityId: string,
  patch: Partial<Pick<IngestProgress, "step" | "works" | "credits" | "edges" | "discovered">>,
): void {
  const p = store.get(entityId);
  if (!p) return;
  Object.assign(p, patch);
  p.elapsed = Math.round((Date.now() - p.startedAt) / 1000);
}

/** Mark as done */
export function finishProgress(entityId: string): void {
  const p = store.get(entityId);
  if (!p) return;
  p.status = "done";
  p.step = "Terminé ✓";
  p.elapsed = Math.round((Date.now() - p.startedAt) / 1000);

  // Schedule cleanup
  setTimeout(() => store.delete(entityId), EXPIRY_MS);
}

/** Mark as error */
export function failProgress(entityId: string, error: string): void {
  const p = store.get(entityId);
  if (!p) return;
  p.status = "error";
  p.step = "Erreur";
  p.error = error;
  p.elapsed = Math.round((Date.now() - p.startedAt) / 1000);

  setTimeout(() => store.delete(entityId), EXPIRY_MS);
}

/** Get current progress (or null if no active job) */
export function getProgress(entityId: string): IngestProgress | null {
  return store.get(entityId) ?? null;
}

/** Get all currently running jobs */
export function getActiveJobs(): IngestProgress[] {
  return Array.from(store.values()).filter((p) => p.status === "running");
}
