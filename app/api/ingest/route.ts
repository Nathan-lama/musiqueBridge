/**
 * POST /api/ingest
 *
 * Trigger MusicBrainz ingestion pipeline.
 *
 * Body: { "mbid": "<MusicBrainz artist MBID>" }
 *
 * Example:
 *   curl -X POST http://localhost:3000/api/ingest \
 *     -H 'Content-Type: application/json' \
 *     -d '{"mbid":"8b498b18-2693-4c48-a7b9-82e382a9360c"}'   # Rick Rubin
 */

import { NextResponse } from "next/server";
import { ingestMusicbrainz } from "@/lib/ingest/pipeline";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const mbid = body?.mbid;

    if (!mbid || typeof mbid !== "string") {
      return NextResponse.json(
        { error: "Missing or invalid 'mbid' field. Provide a MusicBrainz artist MBID." },
        { status: 400 },
      );
    }

    // Basic MBID format check (UUID)
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(mbid)) {
      return NextResponse.json(
        { error: "Invalid MBID format. Expected a UUID like '8b498b18-2693-4c48-a7b9-82e382a9360c'." },
        { status: 400 },
      );
    }

    console.log(`[api/ingest] Starting ingestion for MBID: ${mbid}`);
    const result = await ingestMusicbrainz(mbid);

    return NextResponse.json({
      ok: true,
      result,
    });
  } catch (err) {
    console.error("[api/ingest] Unhandled error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Internal server error" },
      { status: 500 },
    );
  }
}
