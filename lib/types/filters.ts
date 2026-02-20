import type { EdgeType } from "@/lib/supabase/types";

export interface FilterState {
  /** Which edge types to show (empty = all) */
  edgeTypes: EdgeType[];
  /** Year range filter [from, to] */
  epochRange: [number, number];
  /** Minimum edge weight (0.0–max) */
  minWeight: number;
  /** Quality tier filter */
  qualityTier: "all" | "high" | "top";
  /** When true, boost producer/engineer node sizes */
  producerPriority: boolean;
}

export const DEFAULT_FILTERS: FilterState = {
  edgeTypes: [],
  epochRange: [1950, 2026],
  minWeight: 0,
  qualityTier: "all",
  producerPriority: false,
};

/** All available edge types for filter UI */
export const ALL_EDGE_TYPES: EdgeType[] = [
  "produced_by",
  "featuring",
  "collaboration",
  "mixing",
  "mastering",
  "songwriting",
  "member_of",
  "label",
  "mentored_by",
  "sampled_by",
];

/** Quality tier thresholds on score_final */
export const QUALITY_THRESHOLDS = {
  high: 0.6,
  top: 0.85,
} as const;
