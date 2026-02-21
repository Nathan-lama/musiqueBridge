/**
 * Quality proxy scorer — estimates artistic quality WITHOUT streams.
 *
 * Components:
 *   1. Awards score — from quality_signals table (Wikidata awards)
 *   2. Discographic consistency — ratio of "well-connected" releases
 *   3. Originality / genre entropy — Shannon entropy (Shannon 1948),
 *      normalized to [0, 1] as η = H(X) / log₂(n)
 *   4. Critical acclaim signals (from quality_signals if available)
 *   5. Peer recognition — being credited by other high-quality entities
 *
 * All sub-scores are [0, 1].
 *
 * References:
 *   Shannon, C.E. (1948). "A Mathematical Theory of Communication"
 *   Hirsch, J.E. (2005). "An index to quantify an individual's scientific
 *     research output" — inspiration for volume-vs-quality tradeoff
 */

import { query } from "@/lib/db";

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
  const signals = await query<{ value: number; details: Record<string, unknown> }>(
    `SELECT value, details FROM musiqueos.quality_signals
     WHERE entity_id = $1 AND signal_type = 'award'`,
    [entityId],
  );

  if (signals.length === 0) {
    return { score: 0, awardCount: 0, topAwardCount: 0 };
  }

  const topAwards = signals.filter((s) => s.value >= 0.8);
  const totalValue = signals.reduce((sum, s) => sum + s.value, 0);

  // Exponential decay: 1 - e^(-x/k) — creates natural spread with diminishing returns.
  // k controls the "half-saturation" point: score reaches ~0.63 at x = k.
  // Much more discriminating than linear min(x/cap, 1.0) which saturated too easily.
  const valueCurve = 1 - Math.exp(-totalValue / 25);          // 25 award-points → 0.63, 50 → 0.86
  const countCurve = 1 - Math.exp(-signals.length / 30);      // 30 awards → 0.63
  const topCurve = 1 - Math.exp(-topAwards.length / 12);      // 12 top awards → 0.63

  const score = valueCurve * 0.4 + countCurve * 0.3 + topCurve * 0.3;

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
  // Get all works this entity is credited on
  const credits = await query<{ work_id: string }>(
    `SELECT DISTINCT work_id FROM musiqueos.credits WHERE entity_id = $1`,
    [entityId],
  );

  if (credits.length === 0) {
    return { score: 0, totalReleases: 0, releasesWithMultipleCredits: 0 };
  }

  const uniqueWorkIds = credits.map((c) => c.work_id);
  const totalReleases = uniqueWorkIds.length;

  // Count works that have multiple credited entities (collaboration works)
  // Single SQL query instead of batching
  const multiRows = await query<{ cnt: string }>(
    `SELECT COUNT(*) AS cnt FROM (
       SELECT work_id FROM musiqueos.credits
       WHERE work_id = ANY($1)
       GROUP BY work_id
       HAVING COUNT(DISTINCT entity_id) >= 2
     ) sub`,
    [uniqueWorkIds],
  );
  const multiCreditCount = parseInt(multiRows[0]?.cnt ?? "0", 10);

  // Score: ratio of multi-credit works, plus volume with diminishing returns.
  // sqrt scaling: 100 releases → 0.50, 400 → 1.0 — much harder to saturate.
  const ratio = totalReleases > 0 ? multiCreditCount / totalReleases : 0;
  const volumeBonus = Math.min(Math.sqrt(totalReleases) / 20, 1.0); // sqrt(400)/20 = 1.0
  const score = ratio * 0.65 + volumeBonus * 0.35;

  return {
    score: Math.min(score, 1.0),
    totalReleases,
    releasesWithMultipleCredits: multiCreditCount,
  };
}

// ── Originality / genre entropy ─────────────────────────────

/**
 * Measures variety in collaboration patterns as a proxy for originality.
 *
 * Uses Shannon entropy H(X) = -Σ p(x) log₂ p(x) (Shannon 1948),
 * normalized to [0, 1] as η = H / H_max = H / log₂(n).
 *
 * Applied over three distributions:
 *   - Role distribution in credits (40% weight)
 *   - Decade distribution of works (30% weight)
 *   - Edge type distribution (30% weight)
 *
 * Normalized entropy η = 1 means maximum diversity (uniform distribution),
 * η = 0 means complete specialization (one category dominates).
 *
 * Reference: Shannon (1948), "A Mathematical Theory of Communication"
 */
async function computeOriginalityEntropy(entityId: string): Promise<{
  score: number;
  distinctRoles: number;
  distinctDecades: number;
}> {
  // Get role distribution
  const credits = await query<{ role: string }>(
    `SELECT role FROM musiqueos.credits WHERE entity_id = $1`,
    [entityId],
  );

  // Get edges for decade distribution
  const edges = await query<{ edge_type: string; first_year: number | null; last_year: number | null }>(
    `SELECT edge_type, first_year, last_year FROM musiqueos.edges
     WHERE source_entity_id = $1 OR target_entity_id = $1`,
    [entityId],
  );

  // Role entropy
  const roleCounts = new Map<string, number>();
  for (const c of credits) {
    roleCounts.set(c.role, (roleCounts.get(c.role) ?? 0) + 1);
  }
  const roleEntropy = shannonEntropy(roleCounts);
  const maxRoleEntropy = Math.log2(Math.max(roleCounts.size, 1));

  // Decade entropy from edges
  const decadeCounts = new Map<string, number>();
  for (const e of edges) {
    const years = [e.first_year, e.last_year].filter((y): y is number => y !== null);
    for (const y of years) {
      const decade = `${Math.floor(y / 10) * 10}s`;
      decadeCounts.set(decade, (decadeCounts.get(decade) ?? 0) + 1);
    }
  }
  const decadeEntropy = shannonEntropy(decadeCounts);
  const maxDecadeEntropy = Math.log2(Math.max(decadeCounts.size, 1));

  // Edge type entropy
  const edgeTypeCounts = new Map<string, number>();
  for (const e of edges) {
    edgeTypeCounts.set(e.edge_type, (edgeTypeCounts.get(e.edge_type) ?? 0) + 1);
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
 * Shannon entropy H(X) = -Σ p(x) log₂ p(x). (Shannon 1948)
 *
 * For a frequency distribution: computes uncertainty/diversity.
 * Range: [0, log₂(n)] where n = number of distinct categories.
 * Normalized by caller as η = H / log₂(n) → [0, 1].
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
  const signals = await query<{ signal_type: string; value: number }>(
    `SELECT signal_type, value FROM musiqueos.quality_signals
     WHERE entity_id = $1 AND signal_type = ANY($2)`,
    [entityId, ["critical_acclaim", "innovation", "genre_defining", "cultural_impact"]],
  );

  if (signals.length === 0) {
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
  // Find peer entities via shared credits — single efficient SQL query
  const peerScores = await query<{ score_final: number }>(
    `SELECT DISTINCT es.score_final
     FROM musiqueos.credits c1
     JOIN musiqueos.credits c2 ON c1.work_id = c2.work_id AND c2.entity_id != $1
     JOIN musiqueos.entity_scores es ON es.entity_id = c2.entity_id
     WHERE c1.entity_id = $1
     LIMIT 50`,
    [entityId],
  );

  if (peerScores.length === 0) {
    return { score: 0.1, peerHighQualityCount: 0 };
  }

  const highQualityPeers = peerScores.filter((s) => s.score_final >= 0.5);
  const avg = peerScores.reduce((sum, s) => sum + s.score_final, 0) / peerScores.length;

  // Exponential decay on peer count for diminishing returns
  const peerBonus = 1 - Math.exp(-highQualityPeers.length / 20); // 20 HQ peers → 0.63
  const score = avg * 0.6 + peerBonus * 0.4;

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
 *
 * Note: criticalAcclaimScore is kept in the breakdown for future use
 * but excluded from the formula because the signal types it reads
 * (critical_acclaim, innovation, genre_defining, cultural_impact) are
 * never populated by any current pipeline — it was always 0 for everyone,
 * wasting 20% of the formula and compressing all scores downward.
 *
 * Weights redistributed to the 4 active components:
 *   awards        0.35  (was 0.30) — most discriminating, data-rich
 *   discography   0.25  (was 0.20) — collaboration density
 *   originality   0.20  (was 0.15) — entropy-based diversity
 *   peers         0.20  (was 0.15) — peer recognition
 */
export function qualityFromBreakdown(b: QualityBreakdown): number {
  const score =
    b.awardsScore * 0.35 +
    b.discographicConsistency * 0.25 +
    b.originalityEntropy * 0.20 +
    b.peerRecognition * 0.20;

  return Math.round(Math.min(score, 1.0) * 1000) / 1000;
}
