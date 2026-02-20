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
import { computeAndStoreScores } from "@/lib/scoring";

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

    // Auto-score all entities after ingestion so scores are immediately visible
    console.log(`[api/ingest] Ingestion complete. Triggering scoring...`);
    let scoringResult: { scored: number; durationMs: number } | null = null;
    try {
      const start = Date.now();
      const scored = await computeAndStoreScores(undefined, false);
      scoringResult = { scored: scored.length, durationMs: Date.now() - start };
      console.log(`[api/ingest] Scored ${scored.length} entities in ${scoringResult.durationMs}ms`);
    } catch (scoreErr) {
      console.warn("[api/ingest] Scoring failed (non-fatal):", scoreErr);
    }

    return NextResponse.json({
      ok: true,
      result,
      scoring: scoringResult,
    });
  } catch (err) {
    console.error("[api/ingest] Unhandled error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Internal server error" },
      { status: 500 },
    );
  }
}
