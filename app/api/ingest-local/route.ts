/**
 * POST /api/ingest-local
 *
 * Launches a full local ETL for an artist (MusicBrainz → musiqueos).
 * Runs in the background — returns 202 immediately.
 * Progress is tracked via /api/ingest-bg/progress.
 *
 * Body: { mbid: string }
 */

import { NextRequest, NextResponse } from "next/server";
import { getPool, queryOne } from "@/lib/db";
import { setJob, updateJob, cleanupJobs } from "@/lib/etl-jobs";

// ── MusicBrainz type mapping ────────────────────────────────

function mapMbArtistType(typeId: number | null): string {
  if (typeId === 2 || typeId === 5 || typeId === 6) return "group";
  if (typeId === 1) return "person";
  return "artist";
}

const LINK_TYPE_ROLES: Record<number, string> = {
  141: "producer", 154: "mixing", 153: "mastering",
  156: "writer", 160: "instrumentalist", 149: "vocalist",
  155: "arranger", 297: "performer",
  1030: "producer", 1038: "mixing", 1039: "mastering",
  1057: "writer", 1061: "instrumentalist", 1050: "vocalist",
  1055: "arranger",
};

// ── ETL logic (runs in background) ──────────────────────────

async function runETL(mbid: string, entityId: string, entityName: string) {
  const pool = getPool();
  const creditDedup = new Set<string>();

  const upsertEntity = async (gid: string, name: string, type: string, country: string | null, beginYear: number | null, endYear: number | null): Promise<string> => {
    const existing = await pool.query(
      `SELECT id FROM musiqueos.entities WHERE external_ids->>'musicbrainz' = $1`, [gid]
    );
    if (existing.rows.length > 0) return existing.rows[0].id;
    const result = await pool.query(`
      INSERT INTO musiqueos.entities (type, name, country, start_year, end_year, external_ids)
      VALUES ($1::musiqueos.entity_type, $2, $3, $4, $5, jsonb_build_object('musicbrainz', $6::text))
      RETURNING id
    `, [type, name, country, beginYear, endYear, gid]);
    return result.rows[0].id;
  };

  const upsertWork = async (mbGid: string, type: "release" | "recording", title: string, date: string | null, parentId: string | null): Promise<string> => {
    const existing = await pool.query(
      `SELECT id FROM musiqueos.works WHERE external_ids->>'musicbrainz' = $1`, [mbGid]
    );
    if (existing.rows.length > 0) return existing.rows[0].id;
    const result = await pool.query(`
      INSERT INTO musiqueos.works (type, title, date, parent_id, external_ids)
      VALUES ($1::musiqueos.work_type, $2, $3::date, $4, jsonb_build_object('musicbrainz', $5::text))
      RETURNING id
    `, [type, title, date, parentId, mbGid]);
    return result.rows[0].id;
  };

  const insertCredit = async (workId: string, eid: string, role: string): Promise<void> => {
    const key = `${workId}:${eid}:${role}`;
    if (creditDedup.has(key)) return;
    creditDedup.add(key);
    await pool.query(`
      INSERT INTO musiqueos.credits (work_id, entity_id, role, source, confidence)
      VALUES ($1, $2, $3::musiqueos.credit_role, 'musicbrainz', 1.0)
      ON CONFLICT DO NOTHING
    `, [workId, eid, role]);
  };

  try {
    updateJob(entityId, { step: "Recherche dans MusicBrainz…" });

    // Find artist in MB
    const artist = await pool.query(`
      SELECT a.id, a.gid::text, a.name, a.type, iso.code as country,
             a.begin_date_year, a.end_date_year
      FROM musicbrainz.artist a
      LEFT JOIN musicbrainz.area ar ON a.area = ar.id
      LEFT JOIN musicbrainz.iso_3166_1 iso ON ar.id = iso.area
      WHERE a.gid = $1
    `, [mbid]);

    if (artist.rows.length === 0) {
      updateJob(entityId, { status: "error", error: "Artiste non trouvé dans MusicBrainz" });
      return;
    }

    const a = artist.rows[0];
    updateJob(entityId, { step: `Chargement de ${a.name}…` });

    // Get release groups
    const rgs = await pool.query(`
      SELECT DISTINCT rg.id, rg.gid::text, rg.name, rg.type,
             MIN(rc.date_year) as year
      FROM musicbrainz.artist_credit_name acn
      JOIN musicbrainz.release_group rg ON rg.artist_credit = acn.artist_credit
      LEFT JOIN musicbrainz.release r ON r.release_group = rg.id
      LEFT JOIN musicbrainz.release_country rc ON rc.release = r.id
      WHERE acn.artist = $1
      GROUP BY rg.id, rg.gid, rg.name, rg.type
      ORDER BY year NULLS LAST
    `, [a.id]);

    updateJob(entityId, { step: `${rgs.rows.length} releases trouvées, extraction…` });

    const discoveredArtists = new Map<string, string>();
    let worksCount = 0;
    let creditsCount = 0;

    for (let i = 0; i < rgs.rows.length; i++) {
      const rg = rgs.rows[i];

      if (i % 5 === 0) {
        updateJob(entityId, {
          step: `Release ${i + 1}/${rgs.rows.length}: ${rg.name}`,
          works: worksCount,
          credits: creditsCount,
          discovered: discoveredArtists.size,
        });
      }

      try {
        const dateStr = rg.year ? `${rg.year}-01-01` : null;
        const workId = await upsertWork(rg.gid, "release", rg.name, dateStr, null);
        await insertCredit(workId, entityId, "performer");
        worksCount++;
        creditsCount++;

        // Recordings
        const recordings = await pool.query(`
          SELECT DISTINCT rec.id, rec.gid::text, rec.name
          FROM musicbrainz.release r
          JOIN musicbrainz.medium m ON m.release = r.id
          JOIN musicbrainz.track t ON t.medium = m.id
          JOIN musicbrainz.recording rec ON t.recording = rec.id
          WHERE r.release_group = $1
        `, [rg.id]);

        for (const rec of recordings.rows) {
          const recWorkId = await upsertWork(rec.gid, "recording", rec.name, dateStr, workId);
          await insertCredit(recWorkId, entityId, "performer");
          worksCount++;
          creditsCount++;

          // Co-credited artists
          const acn = await pool.query(`
            SELECT DISTINCT aa.id, aa.gid::text, aa.name, aa.type
            FROM musicbrainz.artist_credit_name acn2
            JOIN musicbrainz.artist aa ON aa.id = acn2.artist
            WHERE acn2.artist_credit = (SELECT artist_credit FROM musicbrainz.recording WHERE id = $1)
              AND acn2.artist != $2
          `, [rec.id, a.id]);

          for (const collab of acn.rows) {
            const collabType = mapMbArtistType(collab.type);
            const collabEntityId = await upsertEntity(collab.gid, collab.name, collabType, null, null, null);
            await insertCredit(recWorkId, collabEntityId, "performer");
            discoveredArtists.set(collab.gid, collab.name);
            creditsCount++;
          }

          // Recording relationships
          const rels = await pool.query(`
            SELECT DISTINCT aa.gid::text, aa.name, aa.type, lt.id as link_type_id
            FROM musicbrainz.l_artist_recording lar
            JOIN musicbrainz.link l ON lar.link = l.id
            JOIN musicbrainz.link_type lt ON l.link_type = lt.id
            JOIN musicbrainz.artist aa ON lar.entity0 = aa.id
            WHERE lar.entity1 = $1
              AND lt.id IN (${Object.keys(LINK_TYPE_ROLES).join(",")})
          `, [rec.id]);

          for (const rel of rels.rows) {
            const role = LINK_TYPE_ROLES[rel.link_type_id] ?? "performer";
            const relType = mapMbArtistType(rel.type);
            const relEntityId = await upsertEntity(rel.gid, rel.name, relType, null, null, null);
            await insertCredit(recWorkId, relEntityId, role);
            discoveredArtists.set(rel.gid, rel.name);
            creditsCount++;
          }
        }
      } catch (err) {
        console.warn(`  ⚠ Error on RG "${rg.name}": ${err instanceof Error ? err.message : err}`);
      }
    }

    // Build edges
    updateJob(entityId, {
      step: "Construction des liens…",
      works: worksCount,
      credits: creditsCount,
      discovered: discoveredArtists.size,
    });

    const edgeResult = await pool.query(`
      WITH shared_works AS (
        SELECT
          LEAST(c1.entity_id, c2.entity_id) AS source_id,
          GREATEST(c1.entity_id, c2.entity_id) AS target_id,
          c1.work_id,
          c2.role AS collab_role,
          w.date
        FROM musiqueos.credits c1
        JOIN musiqueos.credits c2
          ON c1.work_id = c2.work_id AND c1.entity_id < c2.entity_id
        JOIN musiqueos.works w ON w.id = c1.work_id
      ),
      pair_stats AS (
        SELECT
          source_id, target_id,
          COUNT(DISTINCT work_id) AS works_shared,
          COUNT(DISTINCT work_id) FILTER (
            WHERE EXTRACT(YEAR FROM date) >= EXTRACT(YEAR FROM now()) - 5
          ) AS recent_works,
          MIN(EXTRACT(YEAR FROM date))::smallint AS first_year,
          MAX(EXTRACT(YEAR FROM date))::smallint AS last_year,
          MODE() WITHIN GROUP (ORDER BY collab_role) AS primary_role
        FROM shared_works
        GROUP BY source_id, target_id
      )
      INSERT INTO musiqueos.edges (source_entity_id, target_entity_id, edge_type, weight, evidence, first_year, last_year)
      SELECT
        source_id, target_id,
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
        first_year, last_year
      FROM pair_stats
      ON CONFLICT (source_entity_id, target_entity_id, edge_type)
      DO UPDATE SET
        weight = GREATEST(musiqueos.edges.weight, EXCLUDED.weight),
        evidence = EXCLUDED.evidence,
        first_year = LEAST(musiqueos.edges.first_year, EXCLUDED.first_year),
        last_year = GREATEST(musiqueos.edges.last_year, EXCLUDED.last_year)
      RETURNING id
    `);

    const edgesCount = edgeResult.rowCount ?? 0;

    // Compute scores
    updateJob(entityId, {
      step: "Calcul des scores…",
      works: worksCount,
      credits: creditsCount,
      edges: edgesCount,
      discovered: discoveredArtists.size,
    });

    await pool.query(`
      INSERT INTO musiqueos.entity_scores (entity_id, score_quality, score_influence, score_centrality, score_final, computed_at)
      SELECT
        e.id,
        LEAST(COALESCE(cc.credit_count, 0)::real / 50.0, 1.0),
        LEAST(COALESCE(ec.edge_count, 0)::real / 20.0, 1.0),
        LEAST(COALESCE(ec.edge_count, 0)::real / 30.0, 1.0),
        ROUND((
          LEAST(COALESCE(cc.credit_count, 0)::real / 50.0, 1.0) * 0.35 +
          LEAST(COALESCE(ec.edge_count, 0)::real / 20.0, 1.0) * 0.35 +
          LEAST(COALESCE(ec.edge_count, 0)::real / 30.0, 1.0) * 0.20
        )::numeric, 3)::real,
        now()
      FROM musiqueos.entities e
      LEFT JOIN (
        SELECT entity_id, COUNT(*) AS credit_count
        FROM musiqueos.credits GROUP BY entity_id
      ) cc ON cc.entity_id = e.id
      LEFT JOIN (
        SELECT entity_id, COUNT(*) AS edge_count FROM (
          SELECT source_entity_id AS entity_id FROM musiqueos.edges
          UNION ALL
          SELECT target_entity_id AS entity_id FROM musiqueos.edges
        ) sub GROUP BY entity_id
      ) ec ON ec.entity_id = e.id
      ON CONFLICT (entity_id) DO UPDATE SET
        score_quality = EXCLUDED.score_quality,
        score_influence = EXCLUDED.score_influence,
        score_centrality = EXCLUDED.score_centrality,
        score_final = EXCLUDED.score_final,
        computed_at = now()
    `);

    updateJob(entityId, {
      status: "done",
      step: "Import terminé !",
      works: worksCount,
      credits: creditsCount,
      edges: edgesCount,
      discovered: discoveredArtists.size,
    });

    console.log(`[ingest-local] ✅ ETL done for ${entityName}: ${worksCount} works, ${creditsCount} credits, ${edgesCount} edges`);

  } catch (err) {
    console.error(`[ingest-local] ❌ ETL failed for ${entityName}:`, err);
    updateJob(entityId, {
      status: "error",
      error: err instanceof Error ? err.message : "ETL failed",
    });
  }
}

// ── Route handler ───────────────────────────────────────────

export async function POST(request: NextRequest) {
  try {
    const { mbid } = (await request.json()) as { mbid?: string };

    if (!mbid) {
      return NextResponse.json({ error: "Missing mbid" }, { status: 400 });
    }

    // Find or create the entity first
    let entity = await queryOne<{ id: string; name: string }>(
      `SELECT id, name FROM musiqueos.entities WHERE external_ids->>'musicbrainz' = $1`,
      [mbid],
    );

    if (!entity) {
      // Quick-create the entity so we have an ID for tracking
      const pool = getPool();
      const mbArtist = await pool.query(`
        SELECT a.gid::text, a.name, a.type, iso.code as country,
               a.begin_date_year, a.end_date_year
        FROM musicbrainz.artist a
        LEFT JOIN musicbrainz.area ar ON a.area = ar.id
        LEFT JOIN musicbrainz.iso_3166_1 iso ON ar.id = iso.area
        WHERE a.gid = $1
      `, [mbid]);

      if (mbArtist.rows.length === 0) {
        return NextResponse.json({ error: "Artist not found" }, { status: 404 });
      }

      const a = mbArtist.rows[0];
      let moType = "artist";
      if (a.type === 2 || a.type === 5 || a.type === 6) moType = "group";
      else if (a.type === 1) moType = "person";

      const ins = await pool.query(`
        INSERT INTO musiqueos.entities (type, name, country, start_year, end_year, external_ids)
        VALUES ($1::musiqueos.entity_type, $2, $3, $4, $5, jsonb_build_object('musicbrainz', $6::text))
        ON CONFLICT ((external_ids->>'musicbrainz')) DO UPDATE SET name = EXCLUDED.name
        RETURNING id, name
      `, [moType, a.name, a.country, a.begin_date_year, a.end_date_year, mbid]);

      entity = ins.rows[0];
    }

    cleanupJobs();

    // Create job tracking entry
    setJob(entity!.id, {
      entityId: entity!.id,
      entityName: entity!.name,
      mbid,
      status: "running",
      step: "Démarrage…",
      works: 0,
      credits: 0,
      edges: 0,
      discovered: 0,
      elapsed: 0,
      startedAt: Date.now(),
    });

    // Fire and forget — the ETL runs in the background
    runETL(mbid, entity!.id, entity!.name).catch((err) => {
      console.error("[ingest-local] Unhandled:", err);
    });

    return NextResponse.json({ ok: true, entityId: entity!.id }, { status: 202 });
  } catch (err) {
    console.error("[/api/ingest-local]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to start ETL" },
      { status: 500 },
    );
  }
}
