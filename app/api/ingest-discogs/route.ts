/**
 * POST /api/ingest-discogs
 *
 * Trigger Discogs ingestion pipeline.
 *
 * Body: { "artistId": 15885 }    // Discogs numeric artist ID
 *
 * Example (Rick Rubin = 15885):
 *   curl -X POST http://localhost:3000/api/ingest-discogs \
 *     -H 'Content-Type: application/json' \
 *     -d '{"artistId": 15885}'
 *
 * Env (optional but recommended — raises rate limit from 25 to 60 req/min):
 *   DISCOGS_TOKEN=your_personal_access_token
 */

import { NextResponse } from "next/server";
import { ingestDiscogs } from "@/lib/ingest/discogs-pipeline";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const artistId = body?.artistId;

    if (!artistId || typeof artistId !== "number" || !Number.isInteger(artistId)) {
      return NextResponse.json(
        {
          error:
            "Missing or invalid 'artistId' field. Provide a Discogs numeric artist ID (e.g. 15885 for Rick Rubin).",
        },
        { status: 400 },
      );
    }

    console.log(`[api/ingest-discogs] Starting ingestion for Discogs artist ID: ${artistId}`);
    const result = await ingestDiscogs(artistId);

    return NextResponse.json({ ok: true, result });
  } catch (err) {
    console.error("[api/ingest-discogs] Unhandled error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Internal server error" },
      { status: 500 },
    );
  }
}
