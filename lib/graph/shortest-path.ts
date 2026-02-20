import type { BridgePath, GraphEdge, GraphEvidence } from "@/lib/types/graph";
import { createServerClient } from "@/lib/supabase/server";
import type { EdgeRow } from "@/lib/supabase/types";

interface AdjEdge {
  id: string;
  target: string;
  weight: number;
  edgeType: string;
  evidence: GraphEvidence[];
  firstYear?: number;
  lastYear?: number;
}

/**
 * Find shortest path between two entities using Dijkstra.
 * Weight = 1/edge.weight (stronger link = shorter distance).
 */
export async function findBridge(
  sourceId: string,
  targetId: string,
): Promise<BridgePath | null> {
  const supabase = createServerClient();

  // Load full edge set (for demo scale this is fine; for prod use a Postgres function)
  const { data: rawEdges, error } = await supabase
    .from("edges")
    .select("id, source_entity_id, target_entity_id, edge_type, weight, evidence, first_year, last_year");

  if (error) throw new Error(`Edge fetch failed: ${error.message}`);

  const edges = (rawEdges as Pick<EdgeRow, "id" | "source_entity_id" | "target_entity_id" | "edge_type" | "weight" | "evidence" | "first_year" | "last_year">[] | null) ?? [];
  if (edges.length === 0) return null;

  // Build adjacency list (undirected)
  const adj = new Map<string, AdjEdge[]>();

  const addEdge = (from: string, to: string, e: typeof edges[number]) => {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from)!.push({
      id: e.id,
      target: to,
      weight: e.weight > 0 ? 1 / e.weight : 100, // inverse: stronger = shorter
      edgeType: e.edge_type,
      evidence: parseEvidence(e.evidence),
      firstYear: e.first_year ?? undefined,
      lastYear: e.last_year ?? undefined,
    });
  };

  for (const e of edges) {
    addEdge(e.source_entity_id, e.target_entity_id, e);
    addEdge(e.target_entity_id, e.source_entity_id, e);
  }

  // Dijkstra
  const dist = new Map<string, number>();
  const prev = new Map<string, { node: string; edge: AdjEdge } | null>();
  const visited = new Set<string>();

  dist.set(sourceId, 0);
  prev.set(sourceId, null);

  // Simple priority queue (fine for <10k nodes)
  const pq: { node: string; cost: number }[] = [{ node: sourceId, cost: 0 }];

  while (pq.length > 0) {
    // Extract min
    pq.sort((a, b) => a.cost - b.cost);
    const current = pq.shift()!;

    if (visited.has(current.node)) continue;
    visited.add(current.node);

    if (current.node === targetId) break;

    const neighbors = adj.get(current.node) ?? [];
    for (const edge of neighbors) {
      if (visited.has(edge.target)) continue;
      const newDist = current.cost + edge.weight;
      if (!dist.has(edge.target) || newDist < dist.get(edge.target)!) {
        dist.set(edge.target, newDist);
        prev.set(edge.target, { node: current.node, edge });
        pq.push({ node: edge.target, cost: newDist });
      }
    }
  }

  // Reconstruct path
  if (!prev.has(targetId)) return null;

  const path: string[] = [];
  const pathEdges: GraphEdge[] = [];
  let current: string | undefined = targetId;

  while (current) {
    path.unshift(current);
    const entry = prev.get(current);
    if (!entry) break;

    pathEdges.unshift({
      id: entry.edge.id,
      source: entry.node,
      target: current,
      type: entry.edge.edgeType as GraphEdge["type"],
      weight: 1 / entry.edge.weight, // convert back to original weight
      firstYear: entry.edge.firstYear,
      lastYear: entry.edge.lastYear,
      evidence: entry.edge.evidence,
    });

    current = entry.node;
  }

  return {
    path,
    totalWeight: dist.get(targetId) ?? Infinity,
    edges: pathEdges,
  };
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
