/**
 * Supabase Database type definitions.
 * 
 * In production, generate these with:
 *   npx supabase gen types typescript --project-id YOUR_PROJECT_ID > lib/supabase/types.ts
 * 
 * For now, hand-maintained to match 001_initial_schema.sql.
 */

// ── Enum types matching Postgres enums ──────────────────────

export type EntityType = "artist" | "producer" | "person" | "group" | "label";
export type WorkType = "release" | "recording";

export type CreditRole =
  | "producer"
  | "co_producer"
  | "executive_producer"
  | "featured"
  | "mixing"
  | "mastering"
  | "writer"
  | "composer"
  | "performer"
  | "arranger"
  | "vocalist"
  | "instrumentalist";

export type CreditSource =
  | "musicbrainz"
  | "discogs"
  | "manual"
  | "wikidata"
  | "genius"
  | "allmusic";

export type EdgeType =
  | "produced_by"
  | "featuring"
  | "collaboration"
  | "mixing"
  | "mastering"
  | "songwriting"
  | "member_of"
  | "label"
  | "mentored_by"
  | "sampled_by";

export type SignalType =
  | "critical_acclaim"
  | "innovation"
  | "influence_score"
  | "longevity"
  | "peer_recognition"
  | "cultural_impact"
  | "award"
  | "genre_defining";

export type SignalSource =
  | "rateyourmusic"
  | "pitchfork"
  | "metacritic"
  | "manual"
  | "computed"
  | "wikidata"
  | "allmusic";

// ── External IDs shape ──────────────────────────────────────

export interface ExternalIds {
  musicbrainz?: string;
  discogs?: number;
  wikidata?: string;
  deezer?: number;
  spotify?: string;
  [key: string]: string | number | undefined;
}

// ── Evidence item (stored in edges.evidence jsonb) ──────────

export interface EvidenceItem {
  work_id?: string;
  role?: string;
  year?: number;
  source_url?: string;
  note?: string;
}

// ── Row types ───────────────────────────────────────────────

export interface HttpCacheRow {
  url: string;
  response: Record<string, unknown>;
  fetched_at: string;
}

export interface EntityRow {
  id: string;
  type: EntityType;
  name: string;
  aliases: string[];
  country: string | null;
  start_year: number | null;
  end_year: number | null;
  bio: string | null;
  external_ids: ExternalIds;
  image_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkRow {
  id: string;
  type: WorkType;
  title: string;
  date: string | null;
  parent_id: string | null;
  external_ids: ExternalIds;
  image_url: string | null;
  created_at: string;
}

export interface CreditRow {
  id: string;
  work_id: string;
  entity_id: string;
  role: CreditRole;
  source: CreditSource;
  confidence: number;
  raw: Record<string, unknown>;
  created_at: string;
}

export interface EdgeRow {
  id: string;
  source_entity_id: string;
  target_entity_id: string;
  edge_type: EdgeType;
  weight: number;
  evidence: EvidenceItem[];
  first_year: number | null;
  last_year: number | null;
  created_at: string;
  updated_at: string;
}

export interface QualitySignalRow {
  id: string;
  entity_id: string;
  signal_type: SignalType;
  value: number;
  source: SignalSource;
  details: Record<string, unknown>;
  created_at: string;
}

export interface EntityScoreRow {
  entity_id: string;
  score_quality: number;
  score_influence: number;
  score_centrality: number;
  score_user: number;
  score_final: number;
  computed_at: string;
}

// ── Database interface (for createClient<Database>) ─────────

export interface Database {
  public: {
    Tables: {
      http_cache: {
        Row: HttpCacheRow;
        Insert: HttpCacheRow;
        Update: Partial<HttpCacheRow>;
      };
      entities: {
        Row: EntityRow;
        Insert: Omit<EntityRow, "id" | "created_at" | "updated_at"> & {
          id?: string;
        };
        Update: Partial<Omit<EntityRow, "id" | "created_at">>;
      };
      works: {
        Row: WorkRow;
        Insert: Omit<WorkRow, "id" | "created_at"> & { id?: string };
        Update: Partial<Omit<WorkRow, "id" | "created_at">>;
      };
      credits: {
        Row: CreditRow;
        Insert: Omit<CreditRow, "id" | "created_at"> & { id?: string };
        Update: Partial<Omit<CreditRow, "id" | "created_at">>;
      };
      edges: {
        Row: EdgeRow;
        Insert: Omit<EdgeRow, "id" | "created_at" | "updated_at"> & {
          id?: string;
        };
        Update: Partial<Omit<EdgeRow, "id" | "created_at">>;
      };
      quality_signals: {
        Row: QualitySignalRow;
        Insert: Omit<QualitySignalRow, "id" | "created_at"> & {
          id?: string;
        };
        Update: Partial<Omit<QualitySignalRow, "id" | "created_at">>;
      };
      entity_scores: {
        Row: EntityScoreRow;
        Insert: EntityScoreRow;
        Update: Partial<EntityScoreRow>;
      };
    };
    Views: {
      edges_enriched: {
        Row: EdgeRow & {
          source_name: string;
          source_type: EntityType;
          target_name: string;
          target_type: EntityType;
        };
      };
      entities_scored: {
        Row: EntityRow & {
          score_quality: number;
          score_influence: number;
          score_centrality: number;
          score_final: number;
        };
      };
      credits_full: {
        Row: {
          credit_id: string;
          role: CreditRole;
          source: CreditSource;
          confidence: number;
          work_id: string;
          work_type: WorkType;
          work_title: string;
          work_date: string | null;
          work_image_url: string | null;
          entity_id: string;
          entity_name: string;
          entity_type: EntityType;
        };
      };
    };
    Functions: Record<string, never>;
    Enums: {
      entity_type: EntityType;
      work_type: WorkType;
      credit_role: CreditRole;
      credit_source: CreditSource;
      edge_type: EdgeType;
      signal_type: SignalType;
      signal_source: SignalSource;
    };
  };
}
