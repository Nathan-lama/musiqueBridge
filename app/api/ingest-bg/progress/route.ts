/**
 * GET /api/ingest-bg/progress?entityId=<uuid>
 *
 * Returns the current progress of a background ingestion job.
 * Used by the frontend to poll for live progress updates.
 */

import { NextResponse } from "next/server";
import { getProgress } from "@/lib/ingest/progress";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const entityId = searchParams.get("entityId");

  if (!entityId) {
    return NextResponse.json(
      { error: "Missing 'entityId' query parameter." },
      { status: 400 },
    );
  }

  const progress = getProgress(entityId);

  if (!progress) {
    return NextResponse.json({ progress: null });
  }

  return NextResponse.json({ progress });
}
