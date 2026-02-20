/**
 * POST /api/score
 *
 * Trigger full quality scoring for one or all entities.
 *
 * Body (optional):
 *   { "entityIds": ["uuid1", "uuid2"] }  — score specific entities
 *   { }                                   — score ALL entities
 *   { "entityIds": [...], "skipWikidata": true }  — skip Wikidata fetch
 */

import { NextResponse } from "next/server";
import { computeAndStoreScores } from "@/lib/scoring";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const entityIds: string[] | undefined = body?.entityIds;
    const skipWikidata: boolean = body?.skipWikidata ?? false;

    console.log(
      `[api/score] Scoring ${entityIds ? entityIds.length + " entities" : "ALL entities"}` +
        (skipWikidata ? " (skip Wikidata)" : ""),
    );

    const start = Date.now();
    const results = await computeAndStoreScores(
      entityIds && entityIds.length > 0 ? entityIds : undefined,
      skipWikidata,
    );

    const durationMs = Date.now() - start;

    return NextResponse.json({
      ok: true,
      scored: results.length,
      durationMs,
      results: results.map((r) => ({
        entityId: r.entityId,
        name: r.entityName,
        type: r.entityType,
        isProducerProfile: r.isProducerProfile,
        weights: r.weights,
        scores: r.scores,
        quality: {
          awards: r.quality.awardsScore,
          discography: r.quality.discographicConsistency,
          originality: r.quality.originalityEntropy,
          acclaim: r.quality.criticalAcclaimScore,
          peerRecognition: r.quality.peerRecognition,
          raw: r.quality.raw,
        },
        influence: {
          pagerank: r.influence.pagerank,
          betweenness: r.influence.betweenness,
          diversity: r.influence.collaborationDiversity,
          longevity: r.influence.longevity,
          roleImpact: r.influence.roleImpact,
          indirect: r.influence.indirectImpact,
          raw: r.influence.raw,
        },
      })),
    });
  } catch (err) {
    console.error("[api/score]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Scoring failed" },
      { status: 500 },
    );
  }
}
