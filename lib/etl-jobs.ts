/**
 * In-memory store for background ETL job progress.
 * Shared between the ingest-local and ingest-bg/progress routes.
 */

export interface ETLJob {
  entityId: string;
  entityName: string;
  mbid: string;
  status: "running" | "done" | "error";
  step: string;
  works: number;
  credits: number;
  edges: number;
  discovered: number;
  elapsed: number;
  startedAt: number;
  error?: string;
}

const jobs = new Map<string, ETLJob>();

export function getJob(entityId: string): ETLJob | undefined {
  return jobs.get(entityId);
}

export function getActiveJobs(): ETLJob[] {
  return [...jobs.values()].filter((j) => j.status === "running");
}

export function getAllJobs(): ETLJob[] {
  return [...jobs.values()];
}

export function setJob(entityId: string, job: ETLJob): void {
  jobs.set(entityId, job);
}

export function updateJob(entityId: string, updates: Partial<ETLJob>): void {
  const job = jobs.get(entityId);
  if (job) {
    Object.assign(job, updates, { elapsed: Math.round((Date.now() - job.startedAt) / 1000) });
  }
}

/** Remove completed/errored jobs older than 60s */
export function cleanupJobs(): void {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.status !== "running" && now - job.startedAt > 60_000) {
      jobs.delete(id);
    }
  }
}
