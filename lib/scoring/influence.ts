/**
 * Influence / Impact scorer — 100% structural (no streams).
 *
 * Components:
 *   1. PageRank on weighted edge graph
 *   2. Collaboration diversity (distinct countries, entity types, decades)
 *   3. Longevity (active span + consistency across decades)
 *   4. High-impact role weight (producer/writer > featuring)
 *   5. Indirect impact propagation (neighbours' quality amplifies yours)
 *
 * All scores are normalized to [0, 1].
 */

import { createServerClient } from "@/lib/supabase/server";
import type { EdgeRow, EntityRow, CreditRole, EntityScoreRow } from "@/lib/supabase/types";

// ── Constants ───────────────────────────────────────────────

const PAGERANK_DAMPING = 0.85;
const PAGERANK_ITERATIONS = 20;
const PAGERANK_CONVERGENCE = 1e-6;

/** Role impact weights — producers/writers outweigh featuring */
const ROLE_IMPACT: Record<string, number> = {
  producer: 1.0,
  executive_producer: 0.95,
  co_producer: 0.9,
  writer: 0.9,
  composer: 0.9,
  arranger: 0.7,
  mixing: 0.65,
  mastering: 0.6,
  instrumentalist: 0.5,
  vocalist: 0.5,
  performer: 0.4,
  featured: 0.25,
};

// ── Types ───────────────────────────────────────────────────

export interface InfluenceBreakdown {
  pagerank: number;          // 0-1 normalized
  collaborationDiversity: number;
  longevity: number;
  roleImpact: number;
  indirectImpact: number;
  raw: {
    pagerankRaw: number;
    distinctCountries: number;
    distinctEntityTypes: number;
    distinctDecades: number;
    activeSpanYears: number;
    totalCredits: number;
    highImpactCredits: number;
    neighbourAvgQuality: number;
  };
}

interface GraphNode {
  id: string;
  type: string;
  country: string | null;
  startYear: number | null;
  endYear: number | null;
}

interface GraphEdge {
  source: string;
  target: string;
  weight: number;
  edgeType: string;
  firstYear: number | null;
  lastYear: number | null;
}

// ── PageRank ────────────────────────────────────────────────

/**
 * Weighted PageRank over the full entity graph.
 * Returns a Map<entityId, pagerankValue>.
 */
function computePageRank(
  nodes: string[],
  edges: GraphEdge[],
): Map<string, number> {
  const n = nodes.length;
  if (n === 0) return new Map();

  // Build adjacency: outgoing weighted edges per node
  const outEdges = new Map<string, Array<{ target: string; weight: number }>>();
  const outWeightSum = new Map<string, number>();

  for (const id of nodes) {
    outEdges.set(id, []);
    outWeightSum.set(id, 0);
  }

  for (const e of edges) {
    // Undirected: add both directions
    for (const [from, to] of [[e.source, e.target], [e.target, e.source]]) {
      const list = outEdges.get(from);
      if (list) {
        list.push({ target: to, weight: e.weight });
        outWeightSum.set(from, (outWeightSum.get(from) ?? 0) + e.weight);
      }
    }
  }

  // Initialize uniform
  let pr = new Map<string, number>();
  const initVal = 1 / n;
  for (const id of nodes) pr.set(id, initVal);

  // Iterate
  for (let iter = 0; iter < PAGERANK_ITERATIONS; iter++) {
    const newPr = new Map<string, number>();
    let diff = 0;

    for (const id of nodes) {
      let incomingSum = 0;

      // Sum contributions from all nodes that link to this one
      // In our undirected approach, we look at outEdges of OTHER nodes that have `id` as target
      // More efficient: iterate edges once
      // Actually let's do it node-by-node with outEdges (since we stored both directions)
      const myOutEdges = outEdges.get(id) ?? [];
      // We need INCOMING, so we need to iterate all nodes' outEdges
      // Let's restructure: build inEdges instead
      // For efficiency, let's just iterate all edges for this node
      newPr.set(id, 0);
    }

    // Better approach: iterate all edges and accumulate
    const incoming = new Map<string, number>();
    for (const id of nodes) incoming.set(id, 0);

    for (const id of nodes) {
      const myEdges = outEdges.get(id) ?? [];
      const totalW = outWeightSum.get(id) ?? 1;
      const myPr = pr.get(id) ?? 0;

      for (const edge of myEdges) {
        const contribution = myPr * (edge.weight / totalW);
        incoming.set(edge.target, (incoming.get(edge.target) ?? 0) + contribution);
      }
    }

    for (const id of nodes) {
      const val = (1 - PAGERANK_DAMPING) / n + PAGERANK_DAMPING * (incoming.get(id) ?? 0);
      newPr.set(id, val);
      diff += Math.abs(val - (pr.get(id) ?? 0));
    }

    pr = newPr;
    if (diff < PAGERANK_CONVERGENCE) break;
  }

  return pr;
}

/**
 * Normalize a Map of values to [0, 1] using max normalization.
 */
function normalizeMap(m: Map<string, number>): Map<string, number> {
  const vals = [...m.values()];
  const max = Math.max(...vals, 0.001); // avoid div by 0
  const result = new Map<string, number>();
  for (const [k, v] of m) {
    result.set(k, v / max);
  }
  return result;
}

// ── Collaboration diversity ─────────────────────────────────

interface DiversityInfo {
  distinctCountries: number;
  distinctEntityTypes: number;
  distinctDecades: number;
  score: number; // 0-1
}

function computeCollaborationDiversity(
  entityId: string,
  edges: GraphEdge[],
  nodeMap: Map<string, GraphNode>,
): DiversityInfo {
  const connectedIds = new Set<string>();
  for (const e of edges) {
    if (e.source === entityId) connectedIds.add(e.target);
    if (e.target === entityId) connectedIds.add(e.source);
  }

  const countries = new Set<string>();
  const types = new Set<string>();
  const decades = new Set<number>();

  for (const cid of connectedIds) {
    const node = nodeMap.get(cid);
    if (!node) continue;
    if (node.country) countries.add(node.country);
    types.add(node.type);
  }

  // Decades from edge years
  for (const e of edges) {
    if (e.source === entityId || e.target === entityId) {
      if (e.firstYear) decades.add(Math.floor(e.firstYear / 10) * 10);
      if (e.lastYear) decades.add(Math.floor(e.lastYear / 10) * 10);
    }
  }

  // Score: log-scaled combination
  const countryScore = Math.min(countries.size / 8, 1.0);   // 8+ countries = max
  const typeScore = Math.min(types.size / 4, 1.0);          // 4+ types = max
  const decadeScore = Math.min(decades.size / 4, 1.0);      // 4+ decades = max

  return {
    distinctCountries: countries.size,
    distinctEntityTypes: types.size,
    distinctDecades: decades.size,
    score: countryScore * 0.4 + typeScore * 0.3 + decadeScore * 0.3,
  };
}

// ── Longevity ───────────────────────────────────────────────

function computeLongevity(
  entity: GraphNode,
  edges: GraphEdge[],
): { spanYears: number; score: number } {
  const years: number[] = [];

  // From entity itself
  if (entity.startYear) years.push(entity.startYear);
  if (entity.endYear) years.push(entity.endYear);
  else years.push(new Date().getFullYear()); // still active

  // From edges
  for (const e of edges) {
    if (e.source === entity.id || e.target === entity.id) {
      if (e.firstYear) years.push(e.firstYear);
      if (e.lastYear) years.push(e.lastYear);
    }
  }

  if (years.length < 2) return { spanYears: 0, score: 0.1 };

  const minYear = Math.min(...years);
  const maxYear = Math.max(...years);
  const span = maxYear - minYear;

  // Score: 30+ years = legendary longevity
  return {
    spanYears: span,
    score: Math.min(span / 30, 1.0),
  };
}

// ── Role impact ─────────────────────────────────────────────

interface RoleImpactInfo {
  totalCredits: number;
  highImpactCredits: number;
  avgImpact: number;
  score: number;
}

async function computeRoleImpact(entityId: string): Promise<RoleImpactInfo> {
  const sb = createServerClient();

  const { data: credits } = await sb
    .from("credits")
    .select("role")
    .eq("entity_id", entityId);

  if (!credits || credits.length === 0) {
    return { totalCredits: 0, highImpactCredits: 0, avgImpact: 0, score: 0 };
  }

  let impactSum = 0;
  let highImpactCount = 0;

  for (const c of credits) {
    const role = (c as { role: string }).role;
    const impact = ROLE_IMPACT[role] ?? 0.3;
    impactSum += impact;
    if (impact >= 0.7) highImpactCount++;
  }

  const avgImpact = impactSum / credits.length;

  // Score: blend of average impact and volume of high-impact credits
  const volumeBonus = Math.min(highImpactCount / 30, 1.0);
  const score = avgImpact * 0.6 + volumeBonus * 0.4;

  return {
    totalCredits: credits.length,
    highImpactCredits: highImpactCount,
    avgImpact: Math.round(avgImpact * 100) / 100,
    score: Math.min(score, 1.0),
  };
}

// ── Indirect impact (neighbour quality propagation) ─────────

async function computeIndirectImpact(
  entityId: string,
  edges: GraphEdge[],
): Promise<{ neighbourAvgQuality: number; score: number }> {
  const sb = createServerClient();

  // Get connected entity IDs
  const neighbourIds = new Set<string>();
  for (const e of edges) {
    if (e.source === entityId) neighbourIds.add(e.target);
    if (e.target === entityId) neighbourIds.add(e.source);
  }

  if (neighbourIds.size === 0) return { neighbourAvgQuality: 0, score: 0 };

  // Fetch their scores
  const { data: scores } = (await sb
    .from("entity_scores")
    .select("score_final")
    .in("entity_id", [...neighbourIds])) as { data: Array<{ score_final: number }> | null };

  if (!scores || scores.length === 0) return { neighbourAvgQuality: 0, score: 0.1 };

  const avg = scores.reduce((sum, s) => sum + s.score_final, 0) / scores.length;

  return {
    neighbourAvgQuality: Math.round(avg * 100) / 100,
    score: Math.min(avg * 1.2, 1.0), // slight amplification
  };
}

// ── Main: compute influence for all entities ────────────────

/**
 * Load the full graph from Supabase and compute influence scores for
 * all entities, or a specific set.
 */
export async function computeInfluenceScores(
  entityIds?: string[],
): Promise<Map<string, InfluenceBreakdown>> {
  const sb = createServerClient();

  // 1. Load all entities
  const { data: allEntities } = (await sb
    .from("entities")
    .select("id, type, country, start_year, end_year, name")) as {
    data: Array<{
      id: string;
      type: string;
      country: string | null;
      start_year: number | null;
      end_year: number | null;
      name: string;
    }> | null;
  };

  if (!allEntities || allEntities.length === 0) return new Map();

  // 2. Load all edges
  const { data: allEdges } = (await sb
    .from("edges")
    .select("source_entity_id, target_entity_id, weight, edge_type, first_year, last_year")) as {
    data: Array<{
      source_entity_id: string;
      target_entity_id: string;
      weight: number;
      edge_type: string;
      first_year: number | null;
      last_year: number | null;
    }> | null;
  };

  const edges: GraphEdge[] = (allEdges ?? []).map((e) => ({
    source: e.source_entity_id,
    target: e.target_entity_id,
    weight: e.weight,
    edgeType: e.edge_type,
    firstYear: e.first_year,
    lastYear: e.last_year,
  }));

  const nodeIds = allEntities.map((e) => e.id);
  const nodeMap = new Map<string, GraphNode>();
  for (const e of allEntities) {
    nodeMap.set(e.id, {
      id: e.id,
      type: e.type,
      country: e.country,
      startYear: e.start_year,
      endYear: e.end_year,
    });
  }

  // 3. PageRank
  const rawPageRank = computePageRank(nodeIds, edges);
  const normalizedPR = normalizeMap(rawPageRank);

  // 4. Compute per-entity metrics
  const targetIds = entityIds ?? nodeIds;
  const results = new Map<string, InfluenceBreakdown>();

  for (const eid of targetIds) {
    const node = nodeMap.get(eid);
    if (!node) continue;

    const pr = normalizedPR.get(eid) ?? 0;
    const diversity = computeCollaborationDiversity(eid, edges, nodeMap);
    const longevity = computeLongevity(node, edges);
    const roleImpact = await computeRoleImpact(eid);
    const indirect = await computeIndirectImpact(eid, edges);

    results.set(eid, {
      pagerank: Math.round(pr * 1000) / 1000,
      collaborationDiversity: Math.round(diversity.score * 1000) / 1000,
      longevity: Math.round(longevity.score * 1000) / 1000,
      roleImpact: Math.round(roleImpact.score * 1000) / 1000,
      indirectImpact: Math.round(indirect.score * 1000) / 1000,
      raw: {
        pagerankRaw: Math.round((rawPageRank.get(eid) ?? 0) * 10000) / 10000,
        distinctCountries: diversity.distinctCountries,
        distinctEntityTypes: diversity.distinctEntityTypes,
        distinctDecades: diversity.distinctDecades,
        activeSpanYears: longevity.spanYears,
        totalCredits: roleImpact.totalCredits,
        highImpactCredits: roleImpact.highImpactCredits,
        neighbourAvgQuality: indirect.neighbourAvgQuality,
      },
    });
  }

  return results;
}

/**
 * Compute a single influence score from its breakdown.
 * Weights sub-components evenly with slight PageRank emphasis.
 */
export function influenceFromBreakdown(b: InfluenceBreakdown): number {
  const score =
    b.pagerank * 0.30 +
    b.collaborationDiversity * 0.15 +
    b.longevity * 0.15 +
    b.roleImpact * 0.25 +
    b.indirectImpact * 0.15;

  return Math.round(Math.min(score, 1.0) * 1000) / 1000;
}
