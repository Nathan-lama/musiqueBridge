import type { GraphData, GraphNode, GraphEdge, GraphEvidence } from "@/lib/types/graph";
import type { FilterState } from "@/lib/types/filters";
import { QUALITY_THRESHOLDS } from "@/lib/types/filters";
import { computeNodeSize } from "@/lib/graph/scoring";
import { query } from "@/lib/db";

/**
 * Fetch graph data from local PG and transform into GraphData.
 * Applies server-side filters.
 */
export async function buildGraph(filters: FilterState): Promise<GraphData> {
  // ── Fetch ALL entities with scores ────────────────────────
  const entities = await query<{
    id: string;
    name: string;
    type: string;
    image_url: string | null;
    country: string | null;
    start_year: number | null;
    end_year: number | null;
    score_quality: number | null;
    score_influence: number | null;
    score_centrality: number | null;
    score_final: number | null;
  }>(`
    SELECT e.id, e.name, e.type, e.image_url, e.country, e.start_year, e.end_year,
           es.score_quality, es.score_influence, es.score_centrality, es.score_final
    FROM musiqueos.entities e
    LEFT JOIN musiqueos.entity_scores es ON es.entity_id = e.id
  `);

  // Apply quality tier filter
  const filteredEntities = entities.filter((e) => {
    const score = e.score_final ?? 0;
    if (filters.qualityTier === "high") return score >= QUALITY_THRESHOLDS.high;
    if (filters.qualityTier === "top") return score >= QUALITY_THRESHOLDS.top;
    return true;
  });

  // ── Fetch edges with filters ──────────────────────────────
  const conditions: string[] = [];
  const params: unknown[] = [];
  let paramIdx = 1;

  if (filters.edgeTypes.length > 0) {
    conditions.push(`e.edge_type = ANY($${paramIdx}::musiqueos.edge_type[])`);
    params.push(filters.edgeTypes);
    paramIdx++;
  }
  if (filters.minWeight > 0) {
    conditions.push(`e.weight >= $${paramIdx}`);
    params.push(filters.minWeight);
    paramIdx++;
  }
  if (filters.epochRange[0] > 1950) {
    conditions.push(`(e.last_year >= $${paramIdx} OR e.last_year IS NULL)`);
    params.push(filters.epochRange[0]);
    paramIdx++;
  }
  if (filters.epochRange[1] < 2026) {
    conditions.push(`(e.first_year <= $${paramIdx} OR e.first_year IS NULL)`);
    params.push(filters.epochRange[1]);
    paramIdx++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const edges = await query<{
    id: string;
    source_entity_id: string;
    target_entity_id: string;
    edge_type: string;
    weight: number;
    first_year: number | null;
    last_year: number | null;
    evidence: unknown;
    source_name: string;
    source_type: string;
    target_name: string;
    target_type: string;
  }>(`
    SELECT e.id, e.source_entity_id, e.target_entity_id, e.edge_type::text,
           e.weight, e.first_year, e.last_year, e.evidence,
           src.name AS source_name, src.type::text AS source_type,
           tgt.name AS target_name, tgt.type::text AS target_type
    FROM musiqueos.edges e
    JOIN musiqueos.entities src ON src.id = e.source_entity_id
    JOIN musiqueos.entities tgt ON tgt.id = e.target_entity_id
    ${whereClause}
  `, params);

  // ── Transform to graph format ─────────────────────────────
  const entityIds = new Set(filteredEntities.map((e) => e.id));

  const graphNodes: GraphNode[] = filteredEntities.map((e) => {
    const subScores = {
      quality: e.score_quality ?? 0,
      influence: e.score_influence ?? 0,
      centrality: e.score_centrality ?? 0,
    };
    return {
      id: e.id,
      label: e.name,
      type: e.type as GraphNode["type"],
      size: computeNodeSize(subScores, e.type, filters.producerPriority),
      imageUrl: e.image_url ?? undefined,
      country: e.country ?? undefined,
      startYear: e.start_year ?? undefined,
      endYear: e.end_year ?? undefined,
      scores: {
        ...subScores,
        final: e.score_final ?? 0,
      },
    };
  });

  const graphEdges: GraphEdge[] = edges
    .filter((e) => entityIds.has(e.source_entity_id) && entityIds.has(e.target_entity_id))
    .map((e) => ({
      id: e.id,
      source: e.source_entity_id,
      target: e.target_entity_id,
      type: e.edge_type as GraphEdge["type"],
      weight: e.weight,
      firstYear: e.first_year ?? undefined,
      lastYear: e.last_year ?? undefined,
      evidence: parseEvidence(e.evidence),
    }));

  return { nodes: graphNodes, edges: graphEdges };
}

function parseEvidence(raw: unknown): GraphEvidence[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => ({
    workId: item.work_id,
    workTitle: item.work_title,
    role: item.role,
    year: item.year,
    sourceUrl: item.source_url,
    note: item.note,
  }));
}
