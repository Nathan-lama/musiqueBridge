import type { EntityType, EdgeType } from "@/lib/types/db";

export { type EntityType, type EdgeType } from "@/lib/types/db";

// Re-export for convenience
export type {
  EntityRow,
  WorkRow,
  CreditRow,
  EdgeRow,
  QualitySignalRow,
  EntityScoreRow,
  EvidenceItem,
  ExternalIds,
} from "@/lib/types/db";
