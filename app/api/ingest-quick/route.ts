/**
 * POST /api/ingest-quick
 *
 * Quick-imports an artist from the local MusicBrainz DB into musiqueos.entities.
 * Does NOT crawl credits/edges — just creates the entity so the UI can show it
 * immediately while the full ETL runs in the background.
 *
 * Body: { mbid: string }
 * Returns: { ok: true, entity: {...}, hasRelations: true }
 */

import { NextRequest, NextResponse } from "next/server";
import { query, queryOne } from "@/lib/db";

export async function POST(request: NextRequest) {
  try {
    const { mbid } = (await request.json()) as { mbid?: string };

    if (!mbid) {
      return NextResponse.json({ error: "Missing mbid" }, { status: 400 });
    }

    // Check if already exists in musiqueos
    const existing = await queryOne<{
      id: string;
      name: string;
      type: string;
      image_url: string | null;
      country: string | null;
      start_year: number | null;
    }>(
      `SELECT id, name, type, image_url, country, start_year
       FROM musiqueos.entities
       WHERE external_ids->>'musicbrainz' = $1`,
      [mbid],
    );

    if (existing) {
      return NextResponse.json({
        ok: true,
        entity: existing,
        hasRelations: true,
      });
    }

    // Look up in local MusicBrainz DB
    const mbArtist = await queryOne<{
      id: number;
      gid: string;
      name: string;
      type: number | null;
      country: string | null;
      begin_date_year: number | null;
      end_date_year: number | null;
    }>(
      `SELECT a.id, a.gid::text, a.name, a.type, iso.code as country,
              a.begin_date_year, a.end_date_year
       FROM musicbrainz.artist a
       LEFT JOIN musicbrainz.area ar ON a.area = ar.id
       LEFT JOIN musicbrainz.iso_3166_1 iso ON ar.id = iso.area
       WHERE a.gid = $1`,
      [mbid],
    );

    if (!mbArtist) {
      return NextResponse.json({ error: "Artist not found in MusicBrainz" }, { status: 404 });
    }

    // Map MB artist type
    let moType = "artist";
    if (mbArtist.type === 2 || mbArtist.type === 5 || mbArtist.type === 6) moType = "group";
    else if (mbArtist.type === 1) moType = "person";

    // Insert into musiqueos.entities
    const inserted = await queryOne<{
      id: string;
      name: string;
      type: string;
      image_url: string | null;
      country: string | null;
      start_year: number | null;
    }>(
      `INSERT INTO musiqueos.entities (type, name, country, start_year, end_year, external_ids)
       VALUES ($1::musiqueos.entity_type, $2, $3, $4, $5, jsonb_build_object('musicbrainz', $6::text))
       ON CONFLICT ((external_ids->>'musicbrainz')) DO UPDATE SET name = EXCLUDED.name
       RETURNING id, name, type, image_url, country, start_year`,
      [moType, mbArtist.name, mbArtist.country, mbArtist.begin_date_year, mbArtist.end_date_year, mbid],
    );

    return NextResponse.json({
      ok: true,
      entity: inserted,
      hasRelations: true,
    });
  } catch (err) {
    console.error("[/api/ingest-quick]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Import failed" },
      { status: 500 },
    );
  }
}
