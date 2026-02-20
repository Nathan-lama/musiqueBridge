/**
 * GET /api/ingest-bg/progress?entityId=<uuid>
 *
 * Returns the current progress of a background ingestion job.
 * If no entityId is provided, returns all active (running) jobs.
 * Used by the frontend to poll for live progress updates.
 */

import { NextResponse } from "next/server";
import { getProgress, getActiveJobs } from "@/lib/ingest/progress";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const entityId = searchParams.get("entityId");

  // If no entityId, return all active jobs (for resume-on-reload)
  if (!entityId) {
    const active = getActiveJobs();
    return NextResponse.json({ active });
  }

  const progress = getProgress(entityId);

  if (!progress) {
    return NextResponse.json({ progress: null });
  }

  return NextResponse.json({ progress });
}
