/**
 * Edge builder: analyze credits to discover + reinforce entity–entity edges.
 * Uses local PostgreSQL (musiqueos schema).
 */

import { query, queryOne, queryCount } from "@/lib/db";
import { getPool } from "@/lib/db";

// ── Types ───────────────────────────────────────────────────

export interface StructuredEvidence {
  sources: Array<{ source: string; url: string }>;
  works: Array<{ title: string; date: string | null; role: string }>;
  counts: { works_shared: number; recent_works: number };
}

// ── Main edge builder ───────────────────────────────────────

/**
 * Build / reinforce edges for a given entity based on its credits.
 * Uses pure SQL for efficiency.
 */
export async function buildEdgesForEntity(entityId: string): Promise<number> {
  const pool = getPool();

  // Single SQL query that finds all co-credited entities and creates/updates edges
  const result = await pool.query(`
    WITH my_credits AS (
      SELECT c.work_id, c.role, w.title, w.date
      FROM musiqueos.credits c
      JOIN musiqueos.works w ON w.id = c.work_id
      WHERE c.entity_id = $1
    ),
    co_credits AS (
      SELECT
        c2.entity_id AS other_id,
        c2.work_id,
        c2.role,
        mc.title AS work_title,
        mc.date AS work_date
      FROM my_credits mc
      JOIN musiqueos.credits c2 ON c2.work_id = mc.work_id AND c2.entity_id != $1
    ),
    pair_stats AS (
      SELECT
        other_id,
        COUNT(DISTINCT work_id) AS works_shared,
        COUNT(DISTINCT work_id) FILTER (
          WHERE EXTRACT(YEAR FROM work_date) >= EXTRACT(YEAR FROM now()) - 5
        ) AS recent_works,
        MIN(EXTRACT(YEAR FROM work_date))::smallint AS first_year,
        MAX(EXTRACT(YEAR FROM work_date))::smallint AS last_year,
        MODE() WITHIN GROUP (ORDER BY role) AS primary_role
      FROM co_credits
      GROUP BY other_id
    )
    INSERT INTO musiqueos.edges (source_entity_id, target_entity_id, edge_type, weight, evidence, first_year, last_year)
    SELECT
      LEAST($1::uuid, other_id),
      GREATEST($1::uuid, other_id),
      (CASE primary_role
        WHEN 'producer' THEN 'produced_by'
        WHEN 'co_producer' THEN 'produced_by'
        WHEN 'executive_producer' THEN 'produced_by'
        WHEN 'featured' THEN 'featuring'
        WHEN 'mixing' THEN 'mixing'
        WHEN 'mastering' THEN 'mastering'
        WHEN 'writer' THEN 'songwriting'
        WHEN 'composer' THEN 'songwriting'
        ELSE 'collaboration'
      END)::musiqueos.edge_type,
      ROUND((ln(works_shared + 1) / ln(2) + recent_works * 0.3)::numeric, 2)::real,
      jsonb_build_object(
        'sources', jsonb_build_array(jsonb_build_object('source', 'musicbrainz')),
        'counts', jsonb_build_object('works_shared', works_shared, 'recent_works', recent_works)
      ),
      first_year,
      last_year
    FROM pair_stats
    ON CONFLICT (source_entity_id, target_entity_id, edge_type)
    DO UPDATE SET
      weight = GREATEST(musiqueos.edges.weight, EXCLUDED.weight),
      evidence = EXCLUDED.evidence,
      first_year = LEAST(musiqueos.edges.first_year, EXCLUDED.first_year),
      last_year = GREATEST(musiqueos.edges.last_year, EXCLUDED.last_year)
    RETURNING id
  `, [entityId]);

  return result.rowCount ?? 0;
}

/**
 * Compute an initial entity score after ingestion.
 */
export async function computeInitialScore(entityId: string): Promise<void> {
  const pool = getPool();

  await pool.query(`
    INSERT INTO musiqueos.entity_scores (entity_id, score_quality, score_influence, score_centrality, score_final, computed_at)
    SELECT
      $1::uuid,
      LEAST(COALESCE(cc.cnt, 0)::real / 50.0, 1.0),
      LEAST(COALESCE(ec.cnt, 0)::real / 20.0, 1.0),
      LEAST(COALESCE(ec.cnt, 0)::real / 30.0, 1.0),
      ROUND((
        LEAST(COALESCE(cc.cnt, 0)::real / 50.0, 1.0) * 0.35 +
        LEAST(COALESCE(ec.cnt, 0)::real / 20.0, 1.0) * 0.35 +
        LEAST(COALESCE(ec.cnt, 0)::real / 30.0, 1.0) * 0.20
      )::numeric, 3)::real,
      now()
    FROM (SELECT 1) AS dummy
    LEFT JOIN (
      SELECT COUNT(*) AS cnt FROM musiqueos.credits WHERE entity_id = $1
    ) cc ON true
    LEFT JOIN (
      SELECT COUNT(*) AS cnt FROM musiqueos.edges WHERE source_entity_id = $1 OR target_entity_id = $1
    ) ec ON true
    ON CONFLICT (entity_id) DO UPDATE SET
      score_quality = EXCLUDED.score_quality,
      score_influence = EXCLUDED.score_influence,
      score_centrality = EXCLUDED.score_centrality,
      score_final = EXCLUDED.score_final,
      computed_at = now()
  `, [entityId]);
}
