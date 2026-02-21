/**
 * Final score blender — orchestrates quality + influence + centrality
 * into entity_scores rows.
 *
 * score_final = 0.55 * quality + 0.35 * influence + 0.10 * centrality
 *
 * Centrality is measured via betweenness centrality (Freeman 1977),
 * which quantifies how often a node lies on shortest paths between
 * all other pairs — directly measuring the "bridge" role that gives
 * this app its name. Previously used PageRank, which on undirected
 * graphs approximates degree centrality (Grolmusz 2015).
 *
 * For producers (type = 'producer' or dominated by producer credits),
 * rebalance to favour influence/centrality:
 *   score_final = 0.30 * quality + 0.45 * influence + 0.25 * centrality
 *
 * This prevents behind-the-scenes artists from being crushed by stars
 * who accumulate more awards / critical signals.
 */

import { query, queryOne } from "@/lib/db";
import type { EntityRow, ExternalIds } from "@/lib/types/db";
import {
  computeInfluenceScores,
  influenceFromBreakdown,
  type InfluenceBreakdown,
} from "./influence";
import {
  computeQualityScore,
  qualityFromBreakdown,
  type QualityBreakdown,
} from "./quality";
import { fetchAndStoreWikidataSignals } from "./wikidata";

// ── Weight profiles ─────────────────────────────────────────

interface WeightProfile {
  quality: number;
  influence: number;
  centrality: number;
}

const DEFAULT_WEIGHTS: WeightProfile = {
  quality: 0.55,
  influence: 0.35,
  centrality: 0.10,
};

const PRODUCER_WEIGHTS: WeightProfile = {
  quality: 0.30,
  influence: 0.45,
  centrality: 0.25,
};

// ── Types ───────────────────────────────────────────────────

export interface ScoringResult {
  entityId: string;
  entityName: string;
  entityType: string;
  isProducerProfile: boolean;
  weights: WeightProfile;
  quality: QualityBreakdown;
  influence: InfluenceBreakdown;
  scores: {
    quality: number;
    influence: number;
    centrality: number;   // from PageRank
    final: number;
  };
  wikidataFetched: boolean;
}

// ── Producer detection ──────────────────────────────────────

/**
 * Determine if an entity should use the producer weight profile.
 * Either by explicit type or by having mostly producer credits.
 */
async function isProducerProfile(entity: EntityRow): Promise<boolean> {
  // Explicit type
  if (entity.type === "producer") return true;

  // Check credit distribution
  const credits = await query<{ role: string }>(
    'SELECT role FROM musiqueos.credits WHERE entity_id = $1',
    [entity.id],
  );

  if (credits.length === 0) return false;

  const producerRoles = credits.filter((c) =>
    ["producer", "co_producer", "executive_producer", "mixing", "mastering"].includes(c.role),
  );

  // If > 40% of credits are behind-the-scenes roles, use producer profile
  return producerRoles.length / credits.length > 0.4;
}

// ── Main scoring pipeline ───────────────────────────────────

/**
 * Compute and store full scores for a set of entities.
 * Includes Wikidata award fetching if MusicBrainz IDs are available.
 *
 * @param entityIds - specific entity UUIDs to score. If omitted, scores ALL entities.
 * @param skipWikidata - skip Wikidata fetching (for speed during batch)
 */
export async function computeAndStoreScores(
  entityIds?: string[],
  skipWikidata = false,
): Promise<ScoringResult[]> {
  // 1. Determine which entities to score
  let entities: EntityRow[];
  if (entityIds && entityIds.length > 0) {
    entities = await query<EntityRow>(
      'SELECT * FROM musiqueos.entities WHERE id = ANY($1)',
      [entityIds],
    );
  } else {
    entities = await query<EntityRow>(
      'SELECT * FROM musiqueos.entities',
    );
  }

  if (entities.length === 0) return [];

  const targetIds = entities.map((e) => e.id);
  console.log(`[scoring] Computing scores for ${targetIds.length} entities...`);

  // 2. Fetch Wikidata awards for entities with MB IDs (if not skipping)
  if (!skipWikidata) {
    console.log(`[scoring] Fetching Wikidata awards...`);
    for (const entity of entities) {
      const mbid = (entity.external_ids as ExternalIds)?.musicbrainz;
      if (mbid && typeof mbid === "string") {
        try {
          await fetchAndStoreWikidataSignals(entity.id, mbid);
        } catch (err) {
          console.warn(`[scoring] Wikidata failed for ${entity.name}:`, err);
        }
      }
    }
  }

  // 3. Compute influence scores (PageRank + sub-components) for all entities at once
  console.log(`[scoring] Computing influence (PageRank + graph metrics)...`);
  const influenceMap = await computeInfluenceScores(targetIds);

  // 4. Two-pass scoring to break circular dependencies.
  //
  //    Pass 1: compute and store preliminary scores. At this stage,
  //            peerRecognition (quality) and indirectImpact (influence)
  //            read from entity_scores — which may be empty or stale.
  //
  //    Pass 2: recompute with the Pass-1 scores now in entity_scores,
  //            so peer/indirect sub-components get meaningful data.
  //
  //    This avoids the "everyone reads 0" problem on first scoring,
  //    and the stale circular feedback loop on re-scoring.

  const PASSES = 2;
  let results: ScoringResult[] = [];

  for (let pass = 1; pass <= PASSES; pass++) {
    if (pass > 1) {
      console.log(`[scoring] ── Pass ${pass}/${PASSES} (refining peer/indirect) ──`);
      // Recompute influence with updated entity_scores in DB
      const refinedInfluence = await computeInfluenceScores(targetIds);
      for (const [k, v] of refinedInfluence) influenceMap.set(k, v);
    }

    results = [];

    for (const entity of entities) {
      try {
        // Quality
        const qualityBreakdown = await computeQualityScore(entity.id);
        const qualityScore = qualityFromBreakdown(qualityBreakdown);

        // Influence
        const influenceBreakdown = influenceMap.get(entity.id);
        const influenceScore = influenceBreakdown
          ? influenceFromBreakdown(influenceBreakdown)
          : 0;

        // Centrality: betweenness centrality (Freeman 1977) — measures "bridge" role.
        // Replaced PageRank because on undirected graphs PR ≈ degree (Grolmusz 2015),
        // while betweenness directly captures the structural bridge concept.
        const centralityScore = influenceBreakdown?.betweenness ?? 0;

        // Determine weight profile
        const isProd = await isProducerProfile(entity);
        const weights = isProd ? PRODUCER_WEIGHTS : DEFAULT_WEIGHTS;

        // Blend
        const scoreFinal =
          qualityScore * weights.quality +
          influenceScore * weights.influence +
          centralityScore * weights.centrality;

        const clampedFinal = Math.round(Math.min(Math.max(scoreFinal, 0), 1) * 1000) / 1000;

        // Store in entity_scores
        await query(
          `INSERT INTO musiqueos.entity_scores
             (entity_id, score_quality, score_influence, score_centrality, score_user, score_final, computed_at)
           VALUES ($1, $2, $3, $4, 0, $5, NOW())
           ON CONFLICT (entity_id) DO UPDATE SET
             score_quality   = EXCLUDED.score_quality,
             score_influence = EXCLUDED.score_influence,
             score_centrality= EXCLUDED.score_centrality,
             score_final     = EXCLUDED.score_final,
             computed_at     = EXCLUDED.computed_at`,
          [
            entity.id,
            Math.round(qualityScore * 1000) / 1000,
            Math.round(influenceScore * 1000) / 1000,
            Math.round(centralityScore * 1000) / 1000,
            clampedFinal,
          ],
        );

        // Store quality + influence breakdowns as quality_signals for traceability
        if (pass === PASSES) {
          await storeBreakdownSignals(entity.id, qualityBreakdown, influenceBreakdown);
        }

        results.push({
          entityId: entity.id,
          entityName: entity.name,
          entityType: entity.type,
          isProducerProfile: isProd,
          weights,
          quality: qualityBreakdown,
          influence: influenceBreakdown ?? {
            pagerank: 0,
            betweenness: 0,
            collaborationDiversity: 0,
            longevity: 0,
            roleImpact: 0,
            indirectImpact: 0,
            raw: {
              pagerankRaw: 0,
              betweennessRaw: 0,
              distinctCountries: 0,
              distinctEntityTypes: 0,
              distinctDecades: 0,
              activeSpanYears: 0,
              totalCredits: 0,
              highImpactCredits: 0,
              neighbourAvgQuality: 0,
            },
          },
          scores: {
            quality: Math.round(qualityScore * 1000) / 1000,
            influence: Math.round(influenceScore * 1000) / 1000,
            centrality: Math.round(centralityScore * 1000) / 1000,
            final: clampedFinal,
          },
          wikidataFetched: !skipWikidata,
        });

        if (pass === PASSES) {
          console.log(
            `[scoring] ${entity.name}: q=${qualityScore.toFixed(3)} i=${influenceScore.toFixed(3)} c=${centralityScore.toFixed(3)} → final=${clampedFinal} (${isProd ? "producer" : "default"} weights)`,
          );
        }
      } catch (err) {
        console.error(`[scoring] Failed for ${entity.name}:`, err);
      }
    }
  }

  return results;
}

// ── Store breakdown signals ─────────────────────────────────

async function storeBreakdownSignals(
  entityId: string,
  quality: QualityBreakdown,
  influence?: InfluenceBreakdown,
): Promise<void> {
  // Store influence score as a computed signal (upsert)
  if (influence) {
    const influenceDetails = {
      pagerank: influence.pagerank,
      betweenness: influence.betweenness,
      diversity: influence.collaborationDiversity,
      longevity: influence.longevity,
      role_impact: influence.roleImpact,
      indirect: influence.indirectImpact,
      ...influence.raw,
    };
    await query(
      `INSERT INTO musiqueos.quality_signals (entity_id, signal_type, value, source, details)
       VALUES ($1, 'influence_score'::musiqueos.signal_type, $2, 'computed'::musiqueos.signal_source, $3)
       ON CONFLICT (entity_id, signal_type, source) DO UPDATE SET
         value   = EXCLUDED.value,
         details = EXCLUDED.details`,
      [entityId, influenceFromBreakdown(influence), JSON.stringify(influenceDetails)],
    );
  }

  // Store longevity signal (upsert)
  if (influence && influence.raw.activeSpanYears > 0) {
    await query(
      `INSERT INTO musiqueos.quality_signals (entity_id, signal_type, value, source, details)
       VALUES ($1, 'longevity'::musiqueos.signal_type, $2, 'computed'::musiqueos.signal_source, $3)
       ON CONFLICT (entity_id, signal_type, source) DO UPDATE SET
         value   = EXCLUDED.value,
         details = EXCLUDED.details`,
      [entityId, influence.longevity, JSON.stringify({ span_years: influence.raw.activeSpanYears })],
    );
  }
}

// ── Re-export for convenience ───────────────────────────────

export { computeInfluenceScores, influenceFromBreakdown } from "./influence";
export { computeQualityScore, qualityFromBreakdown } from "./quality";
export { fetchAndStoreWikidataSignals } from "./wikidata";
export type { InfluenceBreakdown } from "./influence";
export type { QualityBreakdown } from "./quality";
export type { WikidataArtistInfo } from "./wikidata";
