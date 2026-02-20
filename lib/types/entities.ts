import type { EntityType, EdgeType } from "@/lib/supabase/types";

export { type EntityType, type EdgeType } from "@/lib/supabase/types";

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
} from "@/lib/supabase/types";
