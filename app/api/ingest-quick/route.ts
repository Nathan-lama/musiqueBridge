/**
 * POST /api/ingest-quick
 *
 * Ultra-fast single-artist import triggered from the search bar.
 * Phase 1 only: fetch artist from MusicBrainz → upsert entity → return.
 * The UI should follow up with /api/ingest-bg for relation processing.
 *
 * Body: { "mbid": "<MusicBrainz artist MBID>" }
 * Returns in ~2 seconds.
 */

import { NextResponse } from "next/server";
import { fetchArtist } from "@/lib/ingest/musicbrainz-api";
import { upsertEntityFromMB } from "@/lib/ingest/normalize";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const mbid = body?.mbid;

    if (!mbid || typeof mbid !== "string") {
      return NextResponse.json(
        { error: "Missing 'mbid' field." },
        { status: 400 },
      );
    }

    // Fetch + upsert the artist — fast (~1-2s)
    const mbArtist = await fetchArtist(mbid);
    const entity = await upsertEntityFromMB(mbArtist);

    const hasRelations = !!(mbArtist.relations && mbArtist.relations.length > 0);

    return NextResponse.json({
      ok: true,
      entity: {
        id: entity.id,
        name: entity.name,
        type: entity.type,
        image_url: entity.image_url,
        country: entity.country,
        start_year: entity.start_year,
        mbid,
        source: "local",
      },
      hasRelations,
    });
  } catch (err) {
    console.error("[api/ingest-quick]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Ingestion failed" },
      { status: 500 },
    );
  }
}
