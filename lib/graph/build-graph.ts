import type { GraphData, GraphNode, GraphEdge, GraphEvidence } from "@/lib/types/graph";
import type { FilterState } from "@/lib/types/filters";
import { QUALITY_THRESHOLDS } from "@/lib/types/filters";
import { createServerClient } from "@/lib/supabase/server";
import type { EntityRow, EntityScoreRow, EdgeRow, EntityType } from "@/lib/supabase/types";
import { computeNodeSize } from "@/lib/graph/scoring";

// ── Joined row shapes from Supabase queries ─────────────────

type EntityWithScore = EntityRow & {
  entity_scores: EntityScoreRow | null;
};

type EdgeEnriched = EdgeRow & {
  source_entity: { name: string; type: EntityType } | null;
  target_entity: { name: string; type: EntityType } | null;
};

/**
 * Fetch graph data from Supabase and transform into GraphData.
 * Applies server-side filters.
 */
export async function buildGraph(filters: FilterState): Promise<GraphData> {
  const supabase = createServerClient();

  // ── Fetch ALL entities with scores (paginated to bypass Supabase 1000-row default) ─
  const allEntities: EntityWithScore[] = [];
  const PAGE = 1000;
  let offset = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { data, error } = await supabase
      .from("entities")
      .select("*, entity_scores(*)")
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Entities fetch failed: ${error.message}`);
    const rows = (data as EntityWithScore[] | null) ?? [];
    allEntities.push(...rows);
    if (rows.length < PAGE) break;
    offset += PAGE;
  }

  const entities = allEntities;

  // Apply quality tier filter in-memory (score is on joined table)
  const filteredEntities = entities.filter((e) => {
    const score = e.entity_scores?.score_final ?? 0;
    if (filters.qualityTier === "high") return score >= QUALITY_THRESHOLDS.high;
    if (filters.qualityTier === "top") return score >= QUALITY_THRESHOLDS.top;
    return true;
  });

  // ── Fetch ALL edges (paginated) ───────────────────────────
  // We build the base filter params, then paginate through all results.
  const allEdges: EdgeEnriched[] = [];
  offset = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    let q = supabase
      .from("edges")
      .select("*, source_entity:entities!edges_source_entity_id_fkey(name, type), target_entity:entities!edges_target_entity_id_fkey(name, type)")
      .range(offset, offset + PAGE - 1);

    if (filters.edgeTypes.length > 0) {
      q = q.in("edge_type", filters.edgeTypes);
    }
    if (filters.minWeight > 0) {
      q = q.gte("weight", filters.minWeight);
    }
    if (filters.epochRange[0] > 1950) {
      q = q.or(`last_year.gte.${filters.epochRange[0]},last_year.is.null`);
    }
    if (filters.epochRange[1] < 2026) {
      q = q.or(`first_year.lte.${filters.epochRange[1]},first_year.is.null`);
    }

    const { data, error } = await q;
    if (error) throw new Error(`Edges fetch failed: ${error.message}`);
    const rows = (data as EdgeEnriched[] | null) ?? [];
    allEdges.push(...rows);
    if (rows.length < PAGE) break;
    offset += PAGE;
  }

  const edges = allEdges;

  // ── Transform to graph format ─────────────────────────────
  const entityIds = new Set(filteredEntities.map((e) => e.id));

  const graphNodes: GraphNode[] = filteredEntities.map((e) => {
    const scores = e.entity_scores;
    const subScores = {
      quality: scores?.score_quality ?? 0,
      influence: scores?.score_influence ?? 0,
      centrality: scores?.score_centrality ?? 0,
    };
    return {
      id: e.id,
      label: e.name,
      type: e.type,
      size: computeNodeSize(subScores, e.type, filters.producerPriority),
      imageUrl: e.image_url ?? undefined,
      country: e.country ?? undefined,
      startYear: e.start_year ?? undefined,
      endYear: e.end_year ?? undefined,
      scores: {
        ...subScores,
        final: scores?.score_final ?? 0,
      },
    };
  });

  const graphEdges: GraphEdge[] = edges
    // Only include edges where both endpoints are in the node set
    .filter((e) => entityIds.has(e.source_entity_id) && entityIds.has(e.target_entity_id))
    .map((e) => ({
      id: e.id,
      source: e.source_entity_id,
      target: e.target_entity_id,
      type: e.edge_type,
      weight: e.weight,
      firstYear: e.first_year ?? undefined,
      lastYear: e.last_year ?? undefined,
      evidence: parseEvidence(e.evidence),
    }));

  return { nodes: graphNodes, edges: graphEdges };
}

// scoreToSize is now replaced by computeNodeSize() from lib/graph/scoring.ts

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
