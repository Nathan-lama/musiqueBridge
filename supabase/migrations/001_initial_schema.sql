-- ============================================================
-- Music Bridge Graph — Initial Schema
-- Supabase Migration 001
-- ============================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";       -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS "pg_trgm";        -- fuzzy search

-- ============================================================
-- ENUMS
-- ============================================================

CREATE TYPE entity_type AS ENUM (
  'artist',
  'producer',
  'person',
  'group',
  'label'
);

CREATE TYPE work_type AS ENUM (
  'release',
  'recording'
);

CREATE TYPE credit_role AS ENUM (
  'producer',
  'co_producer',
  'executive_producer',
  'featured',
  'mixing',
  'mastering',
  'writer',
  'composer',
  'performer',
  'arranger',
  'vocalist',
  'instrumentalist'
);

CREATE TYPE credit_source AS ENUM (
  'musicbrainz',
  'discogs',
  'manual',
  'wikidata',
  'genius',
  'allmusic'
);

CREATE TYPE edge_type AS ENUM (
  'produced_by',
  'featuring',
  'collaboration',
  'mixing',
  'mastering',
  'songwriting',
  'member_of',
  'label',
  'mentored_by',
  'sampled_by'
);

CREATE TYPE signal_type AS ENUM (
  'critical_acclaim',
  'innovation',
  'influence_score',
  'longevity',
  'peer_recognition',
  'cultural_impact',
  'award',
  'genre_defining'
);

CREATE TYPE signal_source AS ENUM (
  'rateyourmusic',
  'pitchfork',
  'metacritic',
  'manual',
  'computed',
  'wikidata',
  'allmusic'
);

-- ============================================================
-- CORE TABLES
-- ============================================================

-- entities: artists, producers, persons, groups, labels
CREATE TABLE entities (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type          entity_type NOT NULL,
  name          TEXT NOT NULL,
  aliases       JSONB DEFAULT '[]'::jsonb,
  -- aliases: ["Rick Rubin", "Frederick Jay Rubin"]
  country       TEXT,             -- ISO 3166-1 alpha-2
  start_year    SMALLINT,
  end_year      SMALLINT,         -- NULL = still active
  bio           TEXT,
  external_ids  JSONB DEFAULT '{}'::jsonb,
  -- external_ids: {"musicbrainz": "xxx", "discogs": 123, "wikidata": "Q123", "deezer": 456}
  image_url     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- works: releases (albums, EPs, singles) and recordings (tracks)
CREATE TABLE works (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type          work_type NOT NULL,
  title         TEXT NOT NULL,
  date          DATE,             -- release date
  parent_id     UUID REFERENCES works(id) ON DELETE SET NULL,
  -- parent_id: recording → release it belongs to
  external_ids  JSONB DEFAULT '{}'::jsonb,
  image_url     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- credits: who did what on which work
CREATE TABLE credits (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id       UUID NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  entity_id     UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  role          credit_role NOT NULL,
  source        credit_source NOT NULL DEFAULT 'manual',
  confidence    REAL NOT NULL DEFAULT 1.0
                CHECK (confidence >= 0.0 AND confidence <= 1.0),
  raw           JSONB DEFAULT '{}'::jsonb,
  -- raw: original credit data from source for traceability
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- edges: relationships between entities (the graph)
CREATE TABLE edges (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_entity_id  UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  target_entity_id  UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  edge_type         edge_type NOT NULL,
  weight            REAL NOT NULL DEFAULT 1.0
                    CHECK (weight >= 0.0),
  -- weight: strength of relationship (higher = stronger)
  evidence          JSONB DEFAULT '[]'::jsonb,
  -- evidence: [{"work_id": "uuid", "role": "producer", "year": 2015, "source_url": "...", "note": "..."}]
  first_year        SMALLINT,     -- earliest collaboration year
  last_year         SMALLINT,     -- most recent collaboration year
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- prevent exact duplicate edges
  CONSTRAINT edges_no_self_loop CHECK (source_entity_id != target_entity_id),
  CONSTRAINT edges_unique_pair UNIQUE (source_entity_id, target_entity_id, edge_type)
);

-- ============================================================
-- QUALITY / SCORING TABLES
-- ============================================================

-- quality_signals: raw quality data points per entity
CREATE TABLE quality_signals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id     UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  signal_type   signal_type NOT NULL,
  value         REAL NOT NULL CHECK (value >= 0.0),
  source        signal_source NOT NULL DEFAULT 'manual',
  details       JSONB DEFAULT '{}'::jsonb,
  -- details: {"album": "...", "score": 9.2, "url": "..."}
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- entity_scores: computed aggregate scores per entity
CREATE TABLE entity_scores (
  entity_id         UUID PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
  score_quality     REAL NOT NULL DEFAULT 0.0,
  -- score_quality: critical acclaim, innovation
  score_influence   REAL NOT NULL DEFAULT 0.0,
  -- score_influence: how many others they influenced
  score_centrality  REAL NOT NULL DEFAULT 0.0,
  -- score_centrality: graph centrality (betweenness / degree)
  score_user        REAL NOT NULL DEFAULT 0.0,
  -- score_user: future user-contributed score
  score_final       REAL NOT NULL DEFAULT 0.0,
  -- score_final: weighted blend of above
  computed_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- INDEXES
-- ============================================================

-- Edges: fast traversal in both directions + type filtering
CREATE INDEX idx_edges_source      ON edges (source_entity_id);
CREATE INDEX idx_edges_target      ON edges (target_entity_id);
CREATE INDEX idx_edges_type        ON edges (edge_type);
CREATE INDEX idx_edges_weight_desc ON edges (weight DESC);
CREATE INDEX idx_edges_years       ON edges (first_year, last_year);

-- Credits: lookup by work or entity
CREATE INDEX idx_credits_work      ON credits (work_id);
CREATE INDEX idx_credits_entity    ON credits (entity_id);
CREATE INDEX idx_credits_role      ON credits (role);

-- Entities: fuzzy name search via pg_trgm
CREATE INDEX idx_entities_name_trgm ON entities USING gin (name gin_trgm_ops);
CREATE INDEX idx_entities_type      ON entities (type);

-- Works: date-based queries
CREATE INDEX idx_works_date        ON works (date DESC);
CREATE INDEX idx_works_parent      ON works (parent_id);

-- Quality signals: per entity
CREATE INDEX idx_quality_signals_entity ON quality_signals (entity_id);

-- Entity scores: ranked queries
CREATE INDEX idx_entity_scores_final ON entity_scores (score_final DESC);

-- ============================================================
-- UPDATED_AT TRIGGERS
-- ============================================================

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_entities_updated_at
  BEFORE UPDATE ON entities
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trg_edges_updated_at
  BEFORE UPDATE ON edges
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- ROW LEVEL SECURITY (permissive public read, no auth)
-- ============================================================

ALTER TABLE entities        ENABLE ROW LEVEL SECURITY;
ALTER TABLE works           ENABLE ROW LEVEL SECURITY;
ALTER TABLE credits         ENABLE ROW LEVEL SECURITY;
ALTER TABLE edges           ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE entity_scores   ENABLE ROW LEVEL SECURITY;

-- Public read access (no auth required)
CREATE POLICY "public_read_entities"        ON entities        FOR SELECT USING (true);
CREATE POLICY "public_read_works"           ON works           FOR SELECT USING (true);
CREATE POLICY "public_read_credits"         ON credits         FOR SELECT USING (true);
CREATE POLICY "public_read_edges"           ON edges           FOR SELECT USING (true);
CREATE POLICY "public_read_quality_signals" ON quality_signals FOR SELECT USING (true);
CREATE POLICY "public_read_entity_scores"   ON entity_scores   FOR SELECT USING (true);

-- Service role can do everything (for seeds + admin)
CREATE POLICY "service_all_entities"        ON entities        FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_works"           ON works           FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_credits"         ON credits         FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_edges"           ON edges           FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_quality_signals" ON quality_signals FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_entity_scores"   ON entity_scores   FOR ALL USING (true) WITH CHECK (true);

-- ============================================================
-- HELPER VIEWS
-- ============================================================

-- Enriched edges with entity names (for graph building)
CREATE VIEW edges_enriched AS
SELECT
  e.id,
  e.source_entity_id,
  src.name  AS source_name,
  src.type  AS source_type,
  e.target_entity_id,
  tgt.name  AS target_name,
  tgt.type  AS target_type,
  e.edge_type,
  e.weight,
  e.evidence,
  e.first_year,
  e.last_year,
  e.created_at
FROM edges e
JOIN entities src ON src.id = e.source_entity_id
JOIN entities tgt ON tgt.id = e.target_entity_id;

-- Entity with scores (for graph nodes)
CREATE VIEW entities_scored AS
SELECT
  ent.*,
  COALESCE(es.score_quality, 0)    AS score_quality,
  COALESCE(es.score_influence, 0)  AS score_influence,
  COALESCE(es.score_centrality, 0) AS score_centrality,
  COALESCE(es.score_final, 0)      AS score_final
FROM entities ent
LEFT JOIN entity_scores es ON es.entity_id = ent.id;

-- Credits with full entity + work info (for evidence panel)
CREATE VIEW credits_full AS
SELECT
  c.id AS credit_id,
  c.role,
  c.source,
  c.confidence,
  w.id   AS work_id,
  w.type AS work_type,
  w.title AS work_title,
  w.date AS work_date,
  w.image_url AS work_image_url,
  ent.id   AS entity_id,
  ent.name AS entity_name,
  ent.type AS entity_type
FROM credits c
JOIN works w    ON w.id   = c.work_id
JOIN entities ent ON ent.id = c.entity_id;
