import type { EdgeType } from "@/lib/supabase/types";

// ── Graph node (rendered in canvas) ────────────────────────

export interface GraphNode {
  id: string;
  label: string;
  type: "artist" | "producer" | "person" | "group" | "label";
  /** Node radius derived from score_final */
  size: number;
  imageUrl?: string;
  country?: string;
  startYear?: number;
  endYear?: number;
  scores: {
    quality: number;
    influence: number;
    centrality: number;
    final: number;
  };
}

// ── Graph edge (rendered as link) ──────────────────────────

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
  weight: number;
  firstYear?: number;
  lastYear?: number;
  evidence: GraphEvidence[];
}

export interface GraphEvidence {
  workId?: string;
  workTitle?: string;
  role?: string;
  year?: number;
  sourceUrl?: string;
  note?: string;
}

// ── Full graph payload ─────────────────────────────────────

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

// ── Bridge (shortest path) result ──────────────────────────

export interface BridgePath {
  /** Ordered list of entity IDs from source to target */
  path: string[];
  /** Total path weight (lower = stronger connection) */
  totalWeight: number;
  /** Edges along the path */
  edges: GraphEdge[];
}
