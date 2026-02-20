-- ============================================================
-- Music Bridge Graph — HTTP Cache Table
-- Supabase Migration 002
-- ============================================================

CREATE TABLE http_cache (
  url         TEXT PRIMARY KEY,
  response    JSONB NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index for expiry checks
CREATE INDEX idx_http_cache_fetched_at ON http_cache (fetched_at);

-- RLS
ALTER TABLE http_cache ENABLE ROW LEVEL SECURITY;

CREATE POLICY "public_read_http_cache"  ON http_cache FOR SELECT USING (true);
CREATE POLICY "service_all_http_cache"  ON http_cache FOR ALL    USING (true) WITH CHECK (true);
