-- ============================================================
-- MusiqueOS Graph Schema — Local PostgreSQL
-- Applied to the MusicBrainz Docker PostgreSQL (same DB)
-- Schema: musiqueos
-- ============================================================

CREATE SCHEMA IF NOT EXISTS musiqueos;

-- Enable required extensions (may already exist)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- ============================================================
-- ENUMS (in musiqueos schema)
-- ============================================================

DO $$ BEGIN
  CREATE TYPE musiqueos.entity_type AS ENUM ('artist','producer','person','group','label');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE musiqueos.work_type AS ENUM ('release','recording');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE musiqueos.credit_role AS ENUM (
    'producer','co_producer','executive_producer','featured',
    'mixing','mastering','writer','composer','performer',
    'arranger','vocalist','instrumentalist'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE musiqueos.credit_source AS ENUM (
    'musicbrainz','discogs','manual','wikidata','genius','allmusic'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE musiqueos.edge_type AS ENUM (
    'produced_by','featuring','collaboration','mixing','mastering',
    'songwriting','member_of','label','mentored_by','sampled_by'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE musiqueos.signal_type AS ENUM (
    'critical_acclaim','innovation','influence_score','longevity',
    'peer_recognition','cultural_impact','award','genre_defining'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE musiqueos.signal_source AS ENUM (
    'rateyourmusic','pitchfork','metacritic','manual','computed','wikidata','allmusic'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ============================================================
-- CORE TABLES
-- ============================================================

CREATE TABLE IF NOT EXISTS musiqueos.entities (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type          musiqueos.entity_type NOT NULL,
  name          TEXT NOT NULL,
  aliases       JSONB DEFAULT '[]'::jsonb,
  country       TEXT,
  start_year    SMALLINT,
  end_year      SMALLINT,
  bio           TEXT,
  external_ids  JSONB DEFAULT '{}'::jsonb,
  image_url     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS musiqueos.works (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type          musiqueos.work_type NOT NULL,
  title         TEXT NOT NULL,
  date          DATE,
  parent_id     UUID REFERENCES musiqueos.works(id) ON DELETE SET NULL,
  external_ids  JSONB DEFAULT '{}'::jsonb,
  image_url     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS musiqueos.credits (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id       UUID NOT NULL REFERENCES musiqueos.works(id) ON DELETE CASCADE,
  entity_id     UUID NOT NULL REFERENCES musiqueos.entities(id) ON DELETE CASCADE,
  role          musiqueos.credit_role NOT NULL,
  source        musiqueos.credit_source NOT NULL DEFAULT 'manual',
  confidence    REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  raw           JSONB DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS musiqueos.edges (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_entity_id  UUID NOT NULL REFERENCES musiqueos.entities(id) ON DELETE CASCADE,
  target_entity_id  UUID NOT NULL REFERENCES musiqueos.entities(id) ON DELETE CASCADE,
  edge_type         musiqueos.edge_type NOT NULL,
  weight            REAL NOT NULL DEFAULT 1.0 CHECK (weight >= 0.0),
  evidence          JSONB DEFAULT '[]'::jsonb,
  first_year        SMALLINT,
  last_year         SMALLINT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT edges_no_self_loop CHECK (source_entity_id != target_entity_id),
  CONSTRAINT edges_unique_pair UNIQUE (source_entity_id, target_entity_id, edge_type)
);

CREATE TABLE IF NOT EXISTS musiqueos.quality_signals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id     UUID NOT NULL REFERENCES musiqueos.entities(id) ON DELETE CASCADE,
  signal_type   musiqueos.signal_type NOT NULL,
  value         REAL NOT NULL CHECK (value >= 0.0),
  source        musiqueos.signal_source NOT NULL DEFAULT 'manual',
  details       JSONB DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS musiqueos.entity_scores (
  entity_id         UUID PRIMARY KEY REFERENCES musiqueos.entities(id) ON DELETE CASCADE,
  score_quality     REAL NOT NULL DEFAULT 0.0,
  score_influence   REAL NOT NULL DEFAULT 0.0,
  score_centrality  REAL NOT NULL DEFAULT 0.0,
  score_user        REAL NOT NULL DEFAULT 0.0,
  score_final       REAL NOT NULL DEFAULT 0.0,
  computed_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- INDEXES
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_mo_edges_source      ON musiqueos.edges (source_entity_id);
CREATE INDEX IF NOT EXISTS idx_mo_edges_target      ON musiqueos.edges (target_entity_id);
CREATE INDEX IF NOT EXISTS idx_mo_edges_type        ON musiqueos.edges (edge_type);
CREATE INDEX IF NOT EXISTS idx_mo_edges_weight_desc ON musiqueos.edges (weight DESC);
CREATE INDEX IF NOT EXISTS idx_mo_edges_years       ON musiqueos.edges (first_year, last_year);
CREATE INDEX IF NOT EXISTS idx_mo_credits_work      ON musiqueos.credits (work_id);
CREATE INDEX IF NOT EXISTS idx_mo_credits_entity    ON musiqueos.credits (entity_id);
CREATE INDEX IF NOT EXISTS idx_mo_credits_role      ON musiqueos.credits (role);
CREATE INDEX IF NOT EXISTS idx_mo_entities_name_trgm ON musiqueos.entities USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_mo_entities_type      ON musiqueos.entities (type);
CREATE INDEX IF NOT EXISTS idx_mo_entities_mbid      ON musiqueos.entities ((external_ids->>'musicbrainz'));
CREATE INDEX IF NOT EXISTS idx_mo_works_date        ON musiqueos.works (date DESC);
CREATE INDEX IF NOT EXISTS idx_mo_works_parent      ON musiqueos.works (parent_id);
CREATE INDEX IF NOT EXISTS idx_mo_works_mbid        ON musiqueos.works ((external_ids->>'musicbrainz'));
CREATE INDEX IF NOT EXISTS idx_mo_quality_entity    ON musiqueos.quality_signals (entity_id);
CREATE INDEX IF NOT EXISTS idx_mo_scores_final      ON musiqueos.entity_scores (score_final DESC);

-- ============================================================
-- TRIGGERS
-- ============================================================

CREATE OR REPLACE FUNCTION musiqueos.update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_mo_entities_updated ON musiqueos.entities;
CREATE TRIGGER trg_mo_entities_updated
  BEFORE UPDATE ON musiqueos.entities
  FOR EACH ROW EXECUTE FUNCTION musiqueos.update_updated_at();

DROP TRIGGER IF EXISTS trg_mo_edges_updated ON musiqueos.edges;
CREATE TRIGGER trg_mo_edges_updated
  BEFORE UPDATE ON musiqueos.edges
  FOR EACH ROW EXECUTE FUNCTION musiqueos.update_updated_at();

-- ============================================================
-- DONE
-- ============================================================
SELECT 'musiqueos schema created successfully' AS status;
