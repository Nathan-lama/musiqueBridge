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
  pagerank: number;          // 0-1 normalized (Brin & Page 1998)
  betweenness: number;       // 0-1 normalized betweenness centrality (Freeman 1977, Brandes 2001)
  collaborationDiversity: number;
  longevity: number;
  roleImpact: number;
  indirectImpact: number;
  raw: {
    pagerankRaw: number;
    betweennessRaw: number;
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

/**
 * Normalize a Map using percentile rank instead of max normalization.
 *
 * Percentile rank = (number of values below x) / (N - 1)
 * This guarantees a uniform distribution from 0 to 1, preventing the
 * "everyone at 1.0" problem that max-normalization creates when
 * multiple nodes have similar high values.
 *
 * The top scorer gets 1.0, the bottom gets 0.0, and everyone else
 * gets their position in the ranking.
 */
function percentileNormalize(m: Map<string, number>): Map<string, number> {
  const entries = [...m.entries()];
  if (entries.length <= 1) {
    const result = new Map<string, number>();
    for (const [k] of entries) result.set(k, entries.length === 1 ? 0.5 : 0);
    return result;
  }

  // Sort by value ascending
  entries.sort((a, b) => a[1] - b[1]);
  const n = entries.length;
  const result = new Map<string, number>();

  // Handle ties: nodes with the same value get the same percentile
  let i = 0;
  while (i < n) {
    // Find the run of equal values
    let j = i;
    while (j < n && entries[j][1] === entries[i][1]) j++;
    // Average percentile for the group
    const avgRank = (i + j - 1) / 2;
    const percentile = avgRank / (n - 1);
    for (let k = i; k < j; k++) {
      result.set(entries[k][0], Math.round(percentile * 1000) / 1000);
    }
    i = j;
  }

  return result;
}

// ── Betweenness centrality (Brandes 2001) ───────────────────

/**
 * Compute betweenness centrality for all nodes using Brandes' algorithm.
 *
 * Betweenness centrality g(v) = Σ_{s≠v≠t} σ_st(v) / σ_st
 * where σ_st is the number of shortest paths from s to t, and
 * σ_st(v) is the number that pass through v.
 *
 * This directly measures "bridge" nodes — entities that connect
 * otherwise-separate communities. O(V·E) for unweighted graphs.
 *
 * References:
 *   - Freeman, L.C. (1977). "A set of measures of centrality based on betweenness"
 *   - Brandes, U. (2001). "A faster algorithm for betweenness centrality"
 *   - Burt, R. (2009). "Structural holes" — bridging positions reflect power
 *
 * Normalization: Freeman (1977) normalization for undirected graphs:
 *   CB_norm(v) = CB(v) / [(N-1)(N-2)/2]
 *
 * Returns raw (unnormalized) and normalized values.
 */
function computeBetweennessCentrality(
  nodes: string[],
  edges: GraphEdge[],
): { raw: Map<string, number>; normalized: Map<string, number> } {
  const n = nodes.length;
  const empty = new Map<string, number>(nodes.map((id) => [id, 0]));
  if (n <= 2) return { raw: new Map(empty), normalized: new Map(empty) };

  // Build adjacency list (undirected)
  const adj = new Map<string, string[]>();
  for (const id of nodes) adj.set(id, []);
  for (const e of edges) {
    adj.get(e.source)?.push(e.target);
    adj.get(e.target)?.push(e.source);
  }

  // Accumulator for betweenness
  const cb = new Map<string, number>();
  for (const id of nodes) cb.set(id, 0);

  // Brandes: for each source node, compute single-source shortest paths via BFS,
  // then back-propagate pair dependencies.
  for (const s of nodes) {
    const stack: string[] = [];
    const pred = new Map<string, string[]>();
    for (const id of nodes) pred.set(id, []);

    // σ(s, t) = number of shortest paths from s to t
    const sigma = new Map<string, number>();
    for (const id of nodes) sigma.set(id, 0);
    sigma.set(s, 1);

    // d(s, t) = distance from s to t (-1 = not visited)
    const dist = new Map<string, number>();
    for (const id of nodes) dist.set(id, -1);
    dist.set(s, 0);

    // BFS
    const queue: string[] = [s];
    let head = 0; // use index instead of shift() for O(1)

    while (head < queue.length) {
      const v = queue[head++];
      stack.push(v);

      for (const w of adj.get(v) ?? []) {
        // w found for the first time?
        if (dist.get(w)! < 0) {
          queue.push(w);
          dist.set(w, dist.get(v)! + 1);
        }
        // shortest path to w via v?
        if (dist.get(w) === dist.get(v)! + 1) {
          sigma.set(w, sigma.get(w)! + sigma.get(v)!);
          pred.get(w)!.push(v);
        }
      }
    }

    // Back-propagation of pair dependencies δ(s, ·)
    const delta = new Map<string, number>();
    for (const id of nodes) delta.set(id, 0);

    while (stack.length > 0) {
      const w = stack.pop()!;
      for (const v of pred.get(w)!) {
        const d = (sigma.get(v)! / sigma.get(w)!) * (1 + delta.get(w)!);
        delta.set(v, delta.get(v)! + d);
      }
      if (w !== s) {
        cb.set(w, cb.get(w)! + delta.get(w)!);
      }
    }
  }

  // For undirected graphs, each pair (s,t) is traversed from both ends,
  // so raw values are double-counted. Divide by 2.
  const rawBC = new Map<string, number>();
  for (const [id, val] of cb) {
    rawBC.set(id, val / 2);
  }

  // Freeman normalization for undirected: (N-1)(N-2)/2
  const normFactor = ((n - 1) * (n - 2)) / 2;
  const normalizedBC = new Map<string, number>();
  for (const [id, val] of rawBC) {
    normalizedBC.set(id, normFactor > 0 ? val / normFactor : 0);
  }

  return { raw: rawBC, normalized: normalizedBC };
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

  // Score: log-scaled combination with higher ceilings for discrimination
  // Use log(1+x)/log(1+cap) for diminishing returns
  const countryScore = Math.log(1 + countries.size) / Math.log(1 + 20);    // 20+ countries = ~1.0
  const typeScore = Math.min(types.size / 5, 1.0);                          // 5+ types = max
  const decadeScore = Math.log(1 + decades.size) / Math.log(1 + 6);        // 6+ decades = ~1.0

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

  // Score: 40+ years = legendary longevity, using sqrt for spread
  return {
    spanYears: span,
    score: Math.min(Math.sqrt(span) / Math.sqrt(40), 1.0),  // sqrt(40)=6.32; sqrt(20)=4.47→0.71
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

  // Score: blend of average impact and volume with diminishing returns
  // sqrt scaling: 100 high-impact credits → 0.63, avoids early saturation
  const volumeBonus = Math.min(Math.sqrt(highImpactCount) / 10, 1.0); // sqrt(100)/10 = 1.0
  const score = avgImpact * 0.65 + volumeBonus * 0.35;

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
    score: Math.min(avg, 1.0), // no amplification — raw average is the signal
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

  // 3. PageRank (Brin & Page 1998)
  const rawPageRank = computePageRank(nodeIds, edges);
  const normalizedPR = percentileNormalize(rawPageRank);

  // 4. Betweenness centrality (Freeman 1977, Brandes 2001)
  //    Measures how often a node lies on shortest paths between all other pairs.
  //    Directly quantifies "bridge" / "connector" role in the network.
  const { raw: rawBetweenness, normalized: normalizedBetweenness } =
    computeBetweennessCentrality(nodeIds, edges);
  // Percentile-normalize for influence component (rank-based spread)
  const maxNormBetweenness = percentileNormalize(
    new Map([...normalizedBetweenness]),
  );

  // 5. Compute per-entity metrics
  const targetIds = entityIds ?? nodeIds;
  const results = new Map<string, InfluenceBreakdown>();

  for (const eid of targetIds) {
    const node = nodeMap.get(eid);
    if (!node) continue;

    const pr = normalizedPR.get(eid) ?? 0;
    const bc = maxNormBetweenness.get(eid) ?? 0;
    const diversity = computeCollaborationDiversity(eid, edges, nodeMap);
    const longevity = computeLongevity(node, edges);
    const roleImpact = await computeRoleImpact(eid);
    const indirect = await computeIndirectImpact(eid, edges);

    results.set(eid, {
      pagerank: Math.round(pr * 1000) / 1000,
      betweenness: Math.round(bc * 1000) / 1000,
      collaborationDiversity: Math.round(diversity.score * 1000) / 1000,
      longevity: Math.round(longevity.score * 1000) / 1000,
      roleImpact: Math.round(roleImpact.score * 1000) / 1000,
      indirectImpact: Math.round(indirect.score * 1000) / 1000,
      raw: {
        pagerankRaw: Math.round((rawPageRank.get(eid) ?? 0) * 10000) / 10000,
        betweennessRaw: Math.round((rawBetweenness.get(eid) ?? 0) * 10000) / 10000,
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
 *
 * Sub-component weights (scientific justification):
 *   - PageRank (0.20): Reduced from 0.30 because on undirected graphs
 *     it approximates degree centrality (Grolmusz 2015), lowering
 *     its discriminative power. Still valuable as a popularity proxy.
 *   - Betweenness (0.15): Freeman (1977) bridge measurement — directly
 *     relevant to "Music Bridge Graph" concept.
 *   - Collaboration diversity (0.15): Shannon-inspired diversity of
 *     collaborator types, countries, decades.
 *   - Role impact (0.20): Weighted by creative role significance
 *     (producer > featuring).
 *   - Longevity (0.15): Career span, capped at 30 years.
 *   - Indirect impact (0.15): Neighbour quality propagation.
 *
 * References:
 *   Brin & Page (1998), Freeman (1977), Grolmusz (2015),
 *   Shannon (1948), Newman (2001)
 */
export function influenceFromBreakdown(b: InfluenceBreakdown): number {
  const score =
    b.pagerank * 0.20 +
    b.betweenness * 0.15 +
    b.collaborationDiversity * 0.15 +
    b.roleImpact * 0.20 +
    b.longevity * 0.15 +
    b.indirectImpact * 0.15;

  return Math.round(Math.min(score, 1.0) * 1000) / 1000;
}
