/**
 * Seed-based graph builder — CTE graph traversal.
 *
 * GET /api/graph?seed=<entity_id>&depth=2&max=800&minWeight=0.15&types=...
 *
 * Uses recursive CTE-style logic:
 *   1. Start from seed entity
 *   2. Walk edges up to `depth` hops, filtering by minWeight + types
 *   3. Cap at `max` nodes (ordered by score_final desc)
 *   4. Return compact JSON: nodes + edges
 */

import { createServerClient } from "@/lib/supabase/server";
import type { EdgeType, ExternalIds } from "@/lib/supabase/types";
import { computeNodeSize } from "@/lib/graph/scoring";

// ── Types ───────────────────────────────────────────────────

export interface SeedGraphParams {
  seed: string;
  depth: number;
  max: number;
  minWeight: number;
  types: EdgeType[];
}

interface SeedNode {
  id: string;
  type: string;
  label: string;
  size: number;
  score_final: number;
  external_links: Record<string, string>;
}

interface SeedEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
  weight: number;
}

interface SeedGraphData {
  nodes: SeedNode[];
  edges: SeedEdge[];
}

// ── Main builder ────────────────────────────────────────────

export async function buildSeedGraph(params: SeedGraphParams): Promise<SeedGraphData> {
  const { seed, depth, max, minWeight, types } = params;
  const sb = createServerClient();

  // ── Step 1: BFS traversal to discover reachable entity IDs ──
  const visited = new Set<string>();
  let frontier = new Set<string>([seed]);

  for (let d = 0; d < depth && frontier.size > 0; d++) {
    // Fetch edges touching the current frontier
    const frontierIds = Array.from(frontier);
    for (const fid of frontierIds) visited.add(fid);

    let query = sb
      .from("edges")
      .select("id, source_entity_id, target_entity_id, edge_type, weight")
      .gte("weight", minWeight);

    // Edge type filter
    if (types.length > 0) {
      query = query.in("edge_type", types);
    }

    // Edges where either source or target is in the frontier
    query = query.or(
      frontierIds.map((id) => `source_entity_id.eq.${id}`).join(",") +
        "," +
        frontierIds.map((id) => `target_entity_id.eq.${id}`).join(","),
    );

    const { data: edgeRows } = (await query) as {
      data: Array<{
        id: string;
        source_entity_id: string;
        target_entity_id: string;
        edge_type: EdgeType;
        weight: number;
      }> | null;
    };

    // Discover next frontier
    const nextFrontier = new Set<string>();
    for (const e of edgeRows ?? []) {
      if (!visited.has(e.source_entity_id)) nextFrontier.add(e.source_entity_id);
      if (!visited.has(e.target_entity_id)) nextFrontier.add(e.target_entity_id);
    }

    frontier = nextFrontier;

    // Early exit if we have enough nodes
    if (visited.size + frontier.size > max * 1.5) break;
  }

  // Add remaining frontier to visited
  for (const fid of frontier) visited.add(fid);

  if (visited.size === 0) {
    return { nodes: [], edges: [] };
  }

  // ── Step 2: Fetch entities + scores for discovered IDs ────
  const entityIds = Array.from(visited);

  // Supabase .in() has a limit; batch in chunks of 200
  const allEntities: EntityWithScore[] = [];
  for (let i = 0; i < entityIds.length; i += 200) {
    const chunk = entityIds.slice(i, i + 200);
    const { data } = (await sb
      .from("entities")
      .select("id, name, type, external_ids, entity_scores(score_quality, score_influence, score_centrality, score_final)")
      .in("id", chunk)) as { data: EntityWithScore[] | null };
    if (data) allEntities.push(...data);
  }

  // Sort by score_final desc and cap at `max`
  allEntities.sort(
    (a, b) =>
      (b.entity_scores?.score_final ?? 0) - (a.entity_scores?.score_final ?? 0),
  );

  // Always include the seed even if its score is low
  const seedIdx = allEntities.findIndex((e) => e.id === seed);
  const capped: EntityWithScore[] = [];
  const cappedIds = new Set<string>();

  if (seedIdx >= 0) {
    capped.push(allEntities[seedIdx]);
    cappedIds.add(seed);
  }

  for (const e of allEntities) {
    if (capped.length >= max) break;
    if (!cappedIds.has(e.id)) {
      capped.push(e);
      cappedIds.add(e.id);
    }
  }

  // ── Step 3: Build nodes ───────────────────────────────────
  const nodes: SeedNode[] = capped.map((e) => {
    const scores = e.entity_scores;
    const subScores = {
      quality: scores?.score_quality ?? 0,
      influence: scores?.score_influence ?? 0,
      centrality: scores?.score_centrality ?? 0,
    };
    return {
      id: e.id,
      type: e.type,
      label: e.name,
      size: computeNodeSize(subScores, e.type),
      score_final: scores?.score_final ?? 0,
      external_links: buildExternalLinks(e.external_ids),
    };
  });

  // ── Step 4: Fetch edges between capped nodes ──────────────
  let edgesQuery = sb
    .from("edges")
    .select("id, source_entity_id, target_entity_id, edge_type, weight")
    .gte("weight", minWeight);

  if (types.length > 0) {
    edgesQuery = edgesQuery.in("edge_type", types);
  }

  // Fetch all edges; filter to only those within capped node set in-memory
  // (more efficient than a massive OR clause)
  const allEdges: RawEdge[] = [];
  for (let i = 0; i < entityIds.length; i += 200) {
    const chunk = entityIds.slice(i, i + 200);
    let q = sb
      .from("edges")
      .select("id, source_entity_id, target_entity_id, edge_type, weight")
      .gte("weight", minWeight);
    if (types.length > 0) q = q.in("edge_type", types);
    q = q.or(
      chunk.map((id) => `source_entity_id.eq.${id}`).join(","),
    );
    const { data } = (await q) as { data: RawEdge[] | null };
    if (data) allEdges.push(...data);
  }

  // Deduplicate edges (could appear from multiple chunks)
  const seenEdgeIds = new Set<string>();
  const edges: SeedEdge[] = [];

  for (const e of allEdges) {
    if (seenEdgeIds.has(e.id)) continue;
    if (!cappedIds.has(e.source_entity_id) || !cappedIds.has(e.target_entity_id)) continue;
    seenEdgeIds.add(e.id);
    edges.push({
      id: e.id,
      source: e.source_entity_id,
      target: e.target_entity_id,
      type: e.edge_type,
      weight: e.weight,
    });
  }

  return { nodes, edges };
}

// ── Private types ───────────────────────────────────────────

interface EntityWithScore {
  id: string;
  name: string;
  type: string;
  external_ids: ExternalIds;
  entity_scores: {
    score_quality: number;
    score_influence: number;
    score_centrality: number;
    score_final: number;
  } | null;
}

interface RawEdge {
  id: string;
  source_entity_id: string;
  target_entity_id: string;
  edge_type: EdgeType;
  weight: number;
}

function buildExternalLinks(ids: ExternalIds | null | undefined): Record<string, string> {
  const links: Record<string, string> = {};
  if (!ids) return links;
  if (ids.musicbrainz) links.musicbrainz = `https://musicbrainz.org/artist/${ids.musicbrainz}`;
  if (ids.discogs) links.discogs = `https://www.discogs.com/artist/${ids.discogs}`;
  if (ids.wikidata) links.wikidata = `https://www.wikidata.org/wiki/${ids.wikidata}`;
  if (ids.spotify) links.spotify = `https://open.spotify.com/artist/${ids.spotify}`;
  return links;
}
