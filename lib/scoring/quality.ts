/**
 * Quality proxy scorer — estimates artistic quality WITHOUT streams.
 *
 * Components:
 *   1. Awards score — from quality_signals table (Wikidata awards)
 *   2. Discographic consistency — ratio of "well-connected" releases
 *   3. Originality / genre entropy — diversity of styles/collaborators
 *   4. Critical acclaim signals (from quality_signals if available)
 *   5. Peer recognition — being credited by other high-quality entities
 *
 * All sub-scores are [0, 1].
 */

import { createServerClient } from "@/lib/supabase/server";
import type { QualitySignalRow } from "@/lib/supabase/types";

// ── Types ───────────────────────────────────────────────────

export interface QualityBreakdown {
  awardsScore: number;           // 0-1
  discographicConsistency: number;
  originalityEntropy: number;
  criticalAcclaimScore: number;
  peerRecognition: number;
  raw: {
    awardCount: number;
    topAwardCount: number;
    totalReleases: number;
    releasesWithMultipleCredits: number;
    distinctCollaboratorRoles: number;
    distinctDecadesActive: number;
    criticalSignalCount: number;
    peerHighQualityCount: number;
  };
}

// ── Awards score ────────────────────────────────────────────

async function computeAwardsScore(entityId: string): Promise<{
  score: number;
  awardCount: number;
  topAwardCount: number;
}> {
  const sb = createServerClient();

  const { data: signals } = (await sb
    .from("quality_signals")
    .select("value, details")
    .eq("entity_id", entityId)
    .eq("signal_type", "award")) as { data: Array<{ value: number; details: Record<string, unknown> }> | null };

  if (!signals || signals.length === 0) {
    return { score: 0, awardCount: 0, topAwardCount: 0 };
  }

  const topAwards = signals.filter((s) => s.value >= 0.8);
  const totalValue = signals.reduce((sum, s) => sum + s.value, 0);

  // Score: combination of sum (capped) and count
  const valueCapped = Math.min(totalValue / 10, 1.0);       // 10 award-points = max
  const countBonus = Math.min(signals.length / 15, 1.0);     // 15 awards = max bonus
  const topBonus = Math.min(topAwards.length / 5, 1.0);      // 5 top awards = max

  const score = valueCapped * 0.4 + countBonus * 0.3 + topBonus * 0.3;

  return {
    score: Math.min(score, 1.0),
    awardCount: signals.length,
    topAwardCount: topAwards.length,
  };
}

// ── Discographic consistency ────────────────────────────────

/**
 * Measures how "consistently connected" an entity's releases are.
 * A release with multiple credited entities shows collaboration / shared work.
 * Higher ratio = more embedded in the music ecosystem.
 */
async function computeDiscographicConsistency(entityId: string): Promise<{
  score: number;
  totalReleases: number;
  releasesWithMultipleCredits: number;
}> {
  const sb = createServerClient();

  // Get all works this entity is credited on
  const { data: credits } = (await sb
    .from("credits")
    .select("work_id")
    .eq("entity_id", entityId)) as { data: Array<{ work_id: string }> | null };

  if (!credits || credits.length === 0) {
    return { score: 0, totalReleases: 0, releasesWithMultipleCredits: 0 };
  }

  const uniqueWorkIds = [...new Set(credits.map((c) => c.work_id))];
  const totalReleases = uniqueWorkIds.length;

  // Count works that have multiple credited entities (collaboration works)
  // Batch query: count credits per work
  let multiCreditCount = 0;

  // Process in batches of 50 to avoid query size limits
  for (let i = 0; i < uniqueWorkIds.length; i += 50) {
    const batch = uniqueWorkIds.slice(i, i + 50);
    const { data: workCredits } = (await sb
      .from("credits")
      .select("work_id, entity_id")
      .in("work_id", batch)) as { data: Array<{ work_id: string; entity_id: string }> | null };

    if (workCredits) {
      const byWork = new Map<string, Set<string>>();
      for (const wc of workCredits) {
        const s = byWork.get(wc.work_id) ?? new Set();
        s.add(wc.entity_id);
        byWork.set(wc.work_id, s);
      }
      for (const [, entities] of byWork) {
        if (entities.size >= 2) multiCreditCount++;
      }
    }
  }

  // Score: ratio of multi-credit works, plus volume bonus
  const ratio = totalReleases > 0 ? multiCreditCount / totalReleases : 0;
  const volumeBonus = Math.min(totalReleases / 50, 1.0);
  const score = ratio * 0.6 + volumeBonus * 0.4;

  return {
    score: Math.min(score, 1.0),
    totalReleases,
    releasesWithMultipleCredits: multiCreditCount,
  };
}

// ── Originality / genre entropy ─────────────────────────────

/**
 * Measures variety in collaboration patterns as a proxy for originality.
 * Uses Shannon entropy over:
 *   - Role distribution in credits
 *   - Decade distribution of works
 *   - Edge type distribution
 */
async function computeOriginalityEntropy(entityId: string): Promise<{
  score: number;
  distinctRoles: number;
  distinctDecades: number;
}> {
  const sb = createServerClient();

  // Get role distribution
  const { data: credits } = (await sb
    .from("credits")
    .select("role")
    .eq("entity_id", entityId)) as { data: Array<{ role: string }> | null };

  // Get edges for decade distribution
  const { data: edges } = (await sb
    .from("edges")
    .select("edge_type, first_year, last_year")
    .or(`source_entity_id.eq.${entityId},target_entity_id.eq.${entityId}`)) as {
    data: Array<{ edge_type: string; first_year: number | null; last_year: number | null }> | null;
  };

  // Role entropy
  const roleCounts = new Map<string, number>();
  if (credits) {
    for (const c of credits) {
      roleCounts.set(c.role, (roleCounts.get(c.role) ?? 0) + 1);
    }
  }
  const roleEntropy = shannonEntropy(roleCounts);
  const maxRoleEntropy = Math.log2(Math.max(roleCounts.size, 1));

  // Decade entropy from edges
  const decadeCounts = new Map<string, number>();
  if (edges) {
    for (const e of edges) {
      const years = [e.first_year, e.last_year].filter((y): y is number => y !== null);
      for (const y of years) {
        const decade = `${Math.floor(y / 10) * 10}s`;
        decadeCounts.set(decade, (decadeCounts.get(decade) ?? 0) + 1);
      }
    }
  }
  const decadeEntropy = shannonEntropy(decadeCounts);
  const maxDecadeEntropy = Math.log2(Math.max(decadeCounts.size, 1));

  // Edge type entropy
  const edgeTypeCounts = new Map<string, number>();
  if (edges) {
    for (const e of edges) {
      edgeTypeCounts.set(e.edge_type, (edgeTypeCounts.get(e.edge_type) ?? 0) + 1);
    }
  }
  const edgeEntropy = shannonEntropy(edgeTypeCounts);
  const maxEdgeEntropy = Math.log2(Math.max(edgeTypeCounts.size, 1));

  // Normalized entropies (0-1)
  const normRoleEnt = maxRoleEntropy > 0 ? roleEntropy / maxRoleEntropy : 0;
  const normDecadeEnt = maxDecadeEntropy > 0 ? decadeEntropy / maxDecadeEntropy : 0;
  const normEdgeEnt = maxEdgeEntropy > 0 ? edgeEntropy / maxEdgeEntropy : 0;

  // Blend: variety in roles matters most, then decades, then edge types
  const score = normRoleEnt * 0.4 + normDecadeEnt * 0.3 + normEdgeEnt * 0.3;

  return {
    score: Math.min(score, 1.0),
    distinctRoles: roleCounts.size,
    distinctDecades: decadeCounts.size,
  };
}

/**
 * Shannon entropy for a frequency distribution.
 */
function shannonEntropy(counts: Map<string, number>): number {
  const total = [...counts.values()].reduce((s, v) => s + v, 0);
  if (total === 0) return 0;

  let entropy = 0;
  for (const count of counts.values()) {
    if (count === 0) continue;
    const p = count / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

// ── Critical acclaim from quality_signals ───────────────────

async function computeCriticalAcclaim(entityId: string): Promise<{
  score: number;
  signalCount: number;
}> {
  const sb = createServerClient();

  const { data: signals } = (await sb
    .from("quality_signals")
    .select("signal_type, value")
    .eq("entity_id", entityId)
    .in("signal_type", [
      "critical_acclaim",
      "innovation",
      "genre_defining",
      "cultural_impact",
    ])) as { data: Array<{ signal_type: string; value: number }> | null };

  if (!signals || signals.length === 0) {
    return { score: 0, signalCount: 0 };
  }

  // Weighted average of all critical signals
  const weights: Record<string, number> = {
    critical_acclaim: 1.0,
    genre_defining: 0.9,
    cultural_impact: 0.8,
    innovation: 0.85,
  };

  let weightedSum = 0;
  let weightTotal = 0;

  for (const s of signals) {
    const w = weights[s.signal_type] ?? 0.5;
    weightedSum += s.value * w;
    weightTotal += w;
  }

  const avg = weightTotal > 0 ? weightedSum / weightTotal : 0;
  const countBonus = Math.min(signals.length / 10, 0.3); // Up to 0.3 bonus for many signals

  return {
    score: Math.min(avg + countBonus, 1.0),
    signalCount: signals.length,
  };
}

// ── Peer recognition ────────────────────────────────────────

/**
 * If high-quality entities are connected to you, it's a proxy for
 * peer recognition. Different from influence's "indirect impact" —
 * here we specifically look at who credits YOU (not who you're connected to).
 */
async function computePeerRecognition(entityId: string): Promise<{
  score: number;
  peerHighQualityCount: number;
}> {
  const sb = createServerClient();

  // Find entities that share credits with this entity
  const { data: myCredits } = (await sb
    .from("credits")
    .select("work_id")
    .eq("entity_id", entityId)) as { data: Array<{ work_id: string }> | null };

  if (!myCredits || myCredits.length === 0) {
    return { score: 0, peerHighQualityCount: 0 };
  }

  const workIds = [...new Set(myCredits.map((c) => c.work_id))];

  // Find co-credited entities (limit to 100 works for performance)
  const { data: coCredits } = (await sb
    .from("credits")
    .select("entity_id")
    .in("work_id", workIds.slice(0, 100))
    .neq("entity_id", entityId)) as { data: Array<{ entity_id: string }> | null };

  if (!coCredits || coCredits.length === 0) {
    return { score: 0, peerHighQualityCount: 0 };
  }

  const peerIds = [...new Set(coCredits.map((c) => c.entity_id))];

  // Fetch their scores
  const { data: peerScores } = (await sb
    .from("entity_scores")
    .select("score_final")
    .in("entity_id", peerIds.slice(0, 50))) as { data: Array<{ score_final: number }> | null };

  if (!peerScores || peerScores.length === 0) {
    return { score: 0.1, peerHighQualityCount: 0 };
  }

  const highQualityPeers = peerScores.filter((s) => s.score_final >= 0.5);
  const avg = peerScores.reduce((sum, s) => sum + s.score_final, 0) / peerScores.length;

  const score = avg * 0.6 + Math.min(highQualityPeers.length / 10, 1.0) * 0.4;

  return {
    score: Math.min(score, 1.0),
    peerHighQualityCount: highQualityPeers.length,
  };
}

// ── Main: compute quality for an entity ─────────────────────

/**
 * Compute the full quality breakdown for an entity.
 */
export async function computeQualityScore(
  entityId: string,
): Promise<QualityBreakdown> {
  const [awards, discography, originality, acclaim, peers] = await Promise.all([
    computeAwardsScore(entityId),
    computeDiscographicConsistency(entityId),
    computeOriginalityEntropy(entityId),
    computeCriticalAcclaim(entityId),
    computePeerRecognition(entityId),
  ]);

  return {
    awardsScore: Math.round(awards.score * 1000) / 1000,
    discographicConsistency: Math.round(discography.score * 1000) / 1000,
    originalityEntropy: Math.round(originality.score * 1000) / 1000,
    criticalAcclaimScore: Math.round(acclaim.score * 1000) / 1000,
    peerRecognition: Math.round(peers.score * 1000) / 1000,
    raw: {
      awardCount: awards.awardCount,
      topAwardCount: awards.topAwardCount,
      totalReleases: discography.totalReleases,
      releasesWithMultipleCredits: discography.releasesWithMultipleCredits,
      distinctCollaboratorRoles: originality.distinctRoles,
      distinctDecadesActive: originality.distinctDecades,
      criticalSignalCount: acclaim.signalCount,
      peerHighQualityCount: peers.peerHighQualityCount,
    },
  };
}

/**
 * Compute a single quality score from its breakdown.
 */
export function qualityFromBreakdown(b: QualityBreakdown): number {
  const score =
    b.awardsScore * 0.30 +
    b.discographicConsistency * 0.20 +
    b.originalityEntropy * 0.15 +
    b.criticalAcclaimScore * 0.20 +
    b.peerRecognition * 0.15;

  return Math.round(Math.min(score, 1.0) * 1000) / 1000;
}
