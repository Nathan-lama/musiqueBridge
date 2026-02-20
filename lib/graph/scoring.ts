/**
 * Scoring utilities.
 * Computes node importance from quality signals — NOT from streams/popularity.
 *
 * Final blend:
 *   DEFAULT:  0.55 * quality + 0.35 * influence + 0.10 * centrality
 *   PRODUCER: 0.30 * quality + 0.45 * influence + 0.25 * centrality
 *
 * Node size uses entity_type_weight so producers & artists are NEVER
 * compared with the same formula.
 *
 * See lib/scoring/ for the full pipeline.
 */

export interface ScoreWeights {
  quality: number;
  influence: number;
  centrality: number;
  user: number;
}

/** Default weights (used for display / graph rendering) */
export const DEFAULT_WEIGHTS: ScoreWeights = {
  quality: 0.55,
  influence: 0.35,
  centrality: 0.10,
  user: 0.00,
};

/** Producer-oriented weights */
export const PRODUCER_WEIGHTS: ScoreWeights = {
  quality: 0.30,
  influence: 0.45,
  centrality: 0.25,
  user: 0.00,
};

// ── Entity type–specific node sizing ────────────────────────

export interface EntityTypeWeight {
  /** Label for UI */
  label: string;
  /** Component blend: how to combine sub-scores into display size */
  quality: number;
  influence: number;
  centrality: number;
  /** role_weight: bonus multiplier for behind-the-scenes contribution */
  roleWeight: number;
  /** Base minimum size (px) */
  minSize: number;
  /** Maximum size (px) */
  maxSize: number;
}

/**
 * Entity type weight profiles:
 *  - artist:   quality-heavy (awards, critical acclaim → bigger)
 *  - producer:  influence-heavy (network reach, centrality → bigger)
 *  - engineer:  niche-heavy (smaller but visible when filtered)
 *  - group:     similar to artist
 *  - label:     minimal, structural
 *  - person:    generic fallback
 */
export const ENTITY_TYPE_WEIGHTS: Record<string, EntityTypeWeight> = {
  artist: {
    label: "Artist",
    quality: 0.55,
    influence: 0.30,
    centrality: 0.10,
    roleWeight: 0.05,
    minSize: 8,
    maxSize: 60,
  },
  producer: {
    label: "Producer",
    quality: 0.15,
    influence: 0.35,
    centrality: 0.30,
    roleWeight: 0.20,
    minSize: 10,
    maxSize: 65,
  },
  person: {
    label: "Person",
    quality: 0.40,
    influence: 0.35,
    centrality: 0.15,
    roleWeight: 0.10,
    minSize: 7,
    maxSize: 50,
  },
  group: {
    label: "Group",
    quality: 0.50,
    influence: 0.30,
    centrality: 0.15,
    roleWeight: 0.05,
    minSize: 8,
    maxSize: 55,
  },
  label: {
    label: "Label",
    quality: 0.20,
    influence: 0.40,
    centrality: 0.30,
    roleWeight: 0.10,
    minSize: 6,
    maxSize: 40,
  },
};

const FALLBACK_WEIGHT: EntityTypeWeight = {
  label: "Other",
  quality: 0.40,
  influence: 0.35,
  centrality: 0.15,
  roleWeight: 0.10,
  minSize: 7,
  maxSize: 45,
};

/**
 * Compute pixel size for a node, using the entity-type–specific formula.
 *
 * @param scores    - The entity's sub-scores (all in [0,1])
 * @param type      - Entity type ("artist", "producer", etc.)
 * @param producerPriority - When true, boost producer/engineer sizes by 1.3×
 */
export function computeNodeSize(
  scores: { quality: number; influence: number; centrality: number },
  type: string,
  producerPriority = false,
): number {
  const w = ENTITY_TYPE_WEIGHTS[type] ?? FALLBACK_WEIGHT;

  // Blend sub-scores with type-specific weights
  const raw =
    scores.quality * w.quality +
    scores.influence * w.influence +
    scores.centrality * w.centrality +
    // roleWeight acts as a floor bonus for behind-the-scenes types
    w.roleWeight;

  const clamped = Math.max(0, Math.min(1, raw));

  let size = w.minSize + (w.maxSize - w.minSize) * Math.pow(clamped, 0.7);

  // Producer priority mode: boost behind-the-scenes nodes
  if (producerPriority && (type === "producer" || type === "person")) {
    size *= 1.3;
  }

  return Math.round(size * 10) / 10;
}

/**
 * Compute score_final as a weighted blend.
 */
export function computeFinalScore(
  scores: {
    quality: number;
    influence: number;
    centrality: number;
    user: number;
  },
  weights: ScoreWeights = DEFAULT_WEIGHTS,
): number {
  const raw =
    scores.quality * weights.quality +
    scores.influence * weights.influence +
    scores.centrality * weights.centrality +
    scores.user * weights.user;

  // Clamp to [0, 1]
  return Math.max(0, Math.min(1, raw));
}

/**
 * Score to human-readable tier label.
 */
export function scoreTier(scoreFinal: number): "legendary" | "major" | "notable" | "emerging" {
  if (scoreFinal >= 0.85) return "legendary";
  if (scoreFinal >= 0.60) return "major";
  if (scoreFinal >= 0.30) return "notable";
  return "emerging";
}
