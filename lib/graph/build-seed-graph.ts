/**
 * Seed-based graph builder — BFS from one entity.
 *
 * GET /api/graph?seed=<entity_id>&depth=2&max=800&minWeight=0.15&types=...
 */

import { query } from "@/lib/db";
import type { EdgeType, ExternalIds } from "@/lib/types/db";
import { computeNodeSize } from "@/lib/graph/scoring";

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

export async function buildSeedGraph(params: SeedGraphParams): Promise<SeedGraphData> {
  const { seed, depth, max, minWeight, types } = params;

  // ── BFS via recursive CTE ──────────────────────────────────
  const typeFilter = types.length > 0
    ? `AND e.edge_type = ANY($3::musiqueos.edge_type[])`
    : "";

  const bfsRows = await query<{ entity_id: string; hop: number }>(`
    WITH RECURSIVE bfs AS (
      SELECT $1::uuid AS entity_id, 0 AS hop
      UNION
      SELECT
        CASE WHEN e.source_entity_id = bfs.entity_id
             THEN e.target_entity_id
             ELSE e.source_entity_id END AS entity_id,
        bfs.hop + 1 AS hop
      FROM bfs
      JOIN musiqueos.edges e ON (e.source_entity_id = bfs.entity_id OR e.target_entity_id = bfs.entity_id)
      WHERE bfs.hop < $2
        AND e.weight >= ${minWeight}
        ${typeFilter}
    )
    SELECT DISTINCT entity_id, MIN(hop) AS hop FROM bfs GROUP BY entity_id
  `, types.length > 0 ? [seed, depth, types] : [seed, depth]);

  if (bfsRows.length === 0) return { nodes: [], edges: [] };

  const entityIds = bfsRows.map((r) => r.entity_id);

  // ── Fetch entities + scores ────────────────────────────────
  const entities = await query<{
    id: string;
    name: string;
    type: string;
    external_ids: ExternalIds;
    score_quality: number | null;
    score_influence: number | null;
    score_centrality: number | null;
    score_final: number | null;
  }>(`
    SELECT e.id, e.name, e.type::text, e.external_ids,
           es.score_quality, es.score_influence, es.score_centrality, es.score_final
    FROM musiqueos.entities e
    LEFT JOIN musiqueos.entity_scores es ON es.entity_id = e.id
    WHERE e.id = ANY($1::uuid[])
  `, [entityIds]);

  // Sort by score_final desc, cap at max, always include seed
  entities.sort((a, b) => (b.score_final ?? 0) - (a.score_final ?? 0));

  const capped: typeof entities = [];
  const cappedIds = new Set<string>();

  // Ensure seed is included
  const seedEntity = entities.find((e) => e.id === seed);
  if (seedEntity) {
    capped.push(seedEntity);
    cappedIds.add(seed);
  }

  for (const e of entities) {
    if (capped.length >= max) break;
    if (!cappedIds.has(e.id)) {
      capped.push(e);
      cappedIds.add(e.id);
    }
  }

  // ── Build nodes ────────────────────────────────────────────
  const nodes: SeedNode[] = capped.map((e) => {
    const subScores = {
      quality: e.score_quality ?? 0,
      influence: e.score_influence ?? 0,
      centrality: e.score_centrality ?? 0,
    };
    return {
      id: e.id,
      type: e.type,
      label: e.name,
      size: computeNodeSize(subScores, e.type),
      score_final: e.score_final ?? 0,
      external_links: buildExternalLinks(e.external_ids),
    };
  });

  // ── Fetch edges between capped nodes ───────────────────────
  const cappedArray = [...cappedIds];
  const edgeRows = await query<{
    id: string;
    source_entity_id: string;
    target_entity_id: string;
    edge_type: string;
    weight: number;
  }>(`
    SELECT id, source_entity_id, target_entity_id, edge_type::text, weight
    FROM musiqueos.edges
    WHERE source_entity_id = ANY($1::uuid[])
      AND target_entity_id = ANY($1::uuid[])
      AND weight >= $2
      ${types.length > 0 ? `AND edge_type = ANY($3::musiqueos.edge_type[])` : ""}
  `, types.length > 0 ? [cappedArray, minWeight, types] : [cappedArray, minWeight]);

  const edges: SeedEdge[] = edgeRows.map((e) => ({
    id: e.id,
    source: e.source_entity_id,
    target: e.target_entity_id,
    type: e.edge_type as EdgeType,
    weight: e.weight,
  }));

  return { nodes, edges };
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
