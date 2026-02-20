/**
 * POST /api/refresh
 *
 * Triggers MusicBrainz ingestion for a static seed list.
 * No authentication required (public demo).
 *
 * Body (optional):
 *   { "seeds": ["<mbid1>", "<mbid2>"] }  — override default seeds
 *   { }                                   — use built-in seed list
 *
 * The route runs ingestion sequentially for each seed. For large batches
 * this can take minutes; the response streams progress via JSON.
 */

import { NextResponse } from "next/server";
import { ingestMusicbrainz } from "@/lib/ingest/pipeline";

/**
 * Default seed list — a curated set of artists/producers that anchors
 * the graph with rich cross-connections.
 * MBID source: MusicBrainz.
 */
const DEFAULT_SEEDS: { name: string; mbid: string }[] = [
  { name: "Kanye West",        mbid: "164f0d73-1234-4e2c-8c27-d796f08e70d2" },
  { name: "Pharrell Williams", mbid: "3f9ff6f0-c602-49e8-a5e0-33f29e1a05d6" },
  { name: "Mike Dean",         mbid: "73e36439-1e9a-4925-bf2c-1d7f7885fbb0" },
  { name: "Rick Rubin",        mbid: "07aebfa0-64a6-4122-b882-e809d2a468a0" },
  { name: "Dr. Dre",           mbid: "6fae1d09-3267-41d6-b4be-aaaa5b1c47e2" },
  { name: "Timbaland",         mbid: "74af3e64-ca45-44f2-b876-7057b47e1189" },
  { name: "Max Martin",        mbid: "c3aeb1e1-f42c-4bdb-9e22-cb2e87e01cb0" },
  { name: "Quincy Jones",      mbid: "83e88827-5b47-4f59-8581-88d0447fc872" },
];

interface SeedResult {
  name: string;
  mbid: string;
  ok: boolean;
  stats?: {
    entities: number;
    works: number;
    credits: number;
    edges: number;
    durationMs: number;
  };
  error?: string;
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const customSeeds: string[] | undefined = body?.seeds;

    // If custom MBIDs provided, use them; otherwise use default list
    const seedList = customSeeds && customSeeds.length > 0
      ? customSeeds.map((mbid) => ({ name: mbid, mbid }))
      : DEFAULT_SEEDS;

    console.log(`[api/refresh] Starting ingestion for ${seedList.length} seeds...`);
    const t0 = Date.now();

    const results: SeedResult[] = [];

    for (const seed of seedList) {
      const seedStart = Date.now();
      try {
        console.log(`[api/refresh] Ingesting: ${seed.name} (${seed.mbid})`);
        const stats = await ingestMusicbrainz(seed.mbid);
        results.push({
          name: seed.name,
          mbid: seed.mbid,
          ok: true,
          stats: {
            entities: stats.entitiesCreated,
            works: stats.worksCreated,
            credits: stats.creditsCreated,
            edges: stats.edgesCreated,
            durationMs: Date.now() - seedStart,
          },
        });
      } catch (err) {
        console.error(`[api/refresh] Failed: ${seed.name}`, err);
        results.push({
          name: seed.name,
          mbid: seed.mbid,
          ok: false,
          error: err instanceof Error ? err.message : "Ingestion failed",
        });
      }
    }

    const totalMs = Date.now() - t0;
    const succeeded = results.filter((r) => r.ok).length;

    console.log(
      `[api/refresh] Done: ${succeeded}/${seedList.length} succeeded in ${(totalMs / 1000).toFixed(1)}s`,
    );

    return NextResponse.json({
      ok: true,
      total: seedList.length,
      succeeded,
      failed: seedList.length - succeeded,
      durationMs: totalMs,
      results,
    });
  } catch (err) {
    console.error("[api/refresh]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Refresh failed" },
      { status: 500 },
    );
  }
}
