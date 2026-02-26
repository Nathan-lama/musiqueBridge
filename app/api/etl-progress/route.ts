/**
 * GET /api/etl-progress?entityId=<id>
 *
 * Returns the progress of a background local ETL job.
 * If no entityId is given, returns all active jobs.
 */

import { NextRequest, NextResponse } from "next/server";
import { getJob, getActiveJobs, cleanupJobs } from "@/lib/etl-jobs";

export async function GET(request: NextRequest) {
    cleanupJobs();

    const entityId = request.nextUrl.searchParams.get("entityId");

    if (entityId) {
        const job = getJob(entityId);
        return NextResponse.json({ progress: job ?? null });
    }

    // Return all active jobs
    const active = getActiveJobs();
    return NextResponse.json({ active });
}
