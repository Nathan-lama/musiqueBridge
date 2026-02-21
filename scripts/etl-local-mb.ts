#!/usr/bin/env npx tsx
/**
 * ETL: MusicBrainz → MusiqueOS (pure SQL, same database)
 *
 * Usage:
 *   npx tsx scripts/etl-local-mb.ts "Kanye West"
 *   npx tsx scripts/etl-local-mb.ts --mbid 164f0d73-1234-4e2c-8743-d77bf2191051
 *   npx tsx scripts/etl-local-mb.ts "Kanye West" --depth 1
 *
 * Everything happens in the local PostgreSQL (Docker). No Supabase.
 * Reads from `musicbrainz` schema, writes to `musiqueos` schema.
 */

import "dotenv/config";
import { Pool } from "pg";

// ── DB connection ───────────────────────────────────────────

const pool = new Pool({
  host: process.env.PG_HOST ?? "localhost",
  port: parseInt(process.env.PG_PORT ?? "5432", 10),
  database: process.env.PG_DATABASE ?? "musicbrainz_db",
  user: process.env.PG_USER ?? "musicbrainz",
  password: process.env.PG_PASSWORD ?? "musicbrainz",
  max: 5,
});

// ── Helpers ─────────────────────────────────────────────────

function mapMbArtistType(typeId: number | null): string {
  if (typeId === 2 || typeId === 5 || typeId === 6) return "group";
  if (typeId === 1) return "person";
  return "artist";
}

// MusicBrainz link_type IDs → credit roles
const LINK_TYPE_ROLES: Record<number, string> = {
  141: "producer", 154: "mixing", 153: "mastering",
  156: "writer", 160: "instrumentalist", 149: "vocalist",
  155: "arranger", 297: "performer",
  1030: "producer", 1038: "mixing", 1039: "mastering",
  1057: "writer", 1061: "instrumentalist", 1050: "vocalist",
  1055: "arranger",
};

// ── Step 1: Find artist in MusicBrainz ──────────────────────

async function findArtist(nameOrMbid: string): Promise<{
  mbArtistId: number;
  gid: string;
  name: string;
  type: number | null;
  country: string | null;
  beginYear: number | null;
  endYear: number | null;
} | null> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidRegex.test(nameOrMbid)) {
    const row = await pool.query(`
      SELECT a.id, a.gid::text, a.name, a.type, iso.code as country,
             a.begin_date_year, a.end_date_year
      FROM musicbrainz.artist a
      LEFT JOIN musicbrainz.area ar ON a.area = ar.id
      LEFT JOIN musicbrainz.iso_3166_1 iso ON ar.id = iso.area
      WHERE a.gid = $1
    `, [nameOrMbid]);
    if (row.rows.length === 0) return null;
    const r = row.rows[0];
    return { mbArtistId: r.id, gid: r.gid, name: r.name, type: r.type, country: r.country, beginYear: r.begin_date_year, endYear: r.end_date_year };
  }

  const row = await pool.query(`
    SELECT a.id, a.gid::text, a.name, a.type, iso.code as country,
           a.begin_date_year, a.end_date_year
    FROM musicbrainz.artist a
    LEFT JOIN musicbrainz.area ar ON a.area = ar.id
    LEFT JOIN musicbrainz.iso_3166_1 iso ON ar.id = iso.area
    WHERE lower(a.name) = lower($1)
       OR a.id IN (SELECT aa.artist FROM musicbrainz.artist_alias aa WHERE lower(aa.name) = lower($1))
    ORDER BY a.id
    LIMIT 1
  `, [nameOrMbid]);
  if (row.rows.length === 0) return null;
  const r = row.rows[0];
  return { mbArtistId: r.id, gid: r.gid, name: r.name, type: r.type, country: r.country, beginYear: r.begin_date_year, endYear: r.end_date_year };
}

// ── Step 2: Upsert entity into musiqueos ────────────────────

async function upsertEntity(gid: string, name: string, type: string, country: string | null, beginYear: number | null, endYear: number | null): Promise<string> {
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
}

// ── Step 3: Upsert work into musiqueos ──────────────────────

async function upsertWork(mbGid: string, type: "release" | "recording", title: string, date: string | null, parentId: string | null): Promise<string> {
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
}

// ── Step 4: Insert credit (deduplicating) ───────────────────

const creditDedup = new Set<string>();

async function insertCredit(workId: string, entityId: string, role: string): Promise<void> {
  const key = `${workId}:${entityId}:${role}`;
  if (creditDedup.has(key)) return;
  creditDedup.add(key);

  await pool.query(`
    INSERT INTO musiqueos.credits (work_id, entity_id, role, source, confidence)
    VALUES ($1, $2, $3::musiqueos.credit_role, 'musicbrainz', 1.0)
    ON CONFLICT DO NOTHING
  `, [workId, entityId, role]);
}

// ── Step 5: Full ETL for one artist ─────────────────────────

async function etlArtist(nameOrMbid: string): Promise<{
  entityId: string;
  name: string;
  discoveredArtists: Map<string, string>;
}> {
  console.log(`\n🔍 Finding artist: ${nameOrMbid}...`);
  const artist = await findArtist(nameOrMbid);
  if (!artist) throw new Error(`Artist not found: ${nameOrMbid}`);
  console.log(`✅ Found: ${artist.name} (${artist.gid})`);

  const moType = mapMbArtistType(artist.type);
  const entityId = await upsertEntity(artist.gid, artist.name, moType, artist.country, artist.beginYear, artist.endYear);
  console.log(`📝 Entity: ${entityId}`);

  // Get all release groups for this artist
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
  `, [artist.mbArtistId]);

  console.log(`📀 Release groups: ${rgs.rows.length}`);

  const discoveredArtists = new Map<string, string>();
  let processedRGs = 0;

  for (const rg of rgs.rows) {
    processedRGs++;
    if (processedRGs % 20 === 0) {
      console.log(`  Processing RG ${processedRGs}/${rgs.rows.length}: ${rg.name}`);
    }

    try {
      const dateStr = rg.year ? `${rg.year}-01-01` : null;
      const workId = await upsertWork(rg.gid, "release", rg.name, dateStr, null);
      await insertCredit(workId, entityId, "performer");

      // Get recordings for this release group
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

        // Co-credited artists on this recording
        const acn = await pool.query(`
          SELECT DISTINCT a.id, a.gid::text, a.name, a.type
          FROM musicbrainz.artist_credit_name acn2
          JOIN musicbrainz.artist a ON a.id = acn2.artist
          WHERE acn2.artist_credit = (SELECT artist_credit FROM musicbrainz.recording WHERE id = $1)
            AND acn2.artist != $2
        `, [rec.id, artist.mbArtistId]);

        for (const collab of acn.rows) {
          const collabType = mapMbArtistType(collab.type);
          const collabEntityId = await upsertEntity(collab.gid, collab.name, collabType, null, null, null);
          await insertCredit(recWorkId, collabEntityId, "performer");
          discoveredArtists.set(collab.gid, collab.name);
        }

        // Recording relationships (producer, mixer, etc.)
        const rels = await pool.query(`
          SELECT DISTINCT a.gid::text, a.name, a.type, lt.id as link_type_id
          FROM musicbrainz.l_artist_recording lar
          JOIN musicbrainz.link l ON lar.link = l.id
          JOIN musicbrainz.link_type lt ON l.link_type = lt.id
          JOIN musicbrainz.artist a ON lar.entity0 = a.id
          WHERE lar.entity1 = $1
            AND lt.id IN (${Object.keys(LINK_TYPE_ROLES).join(",")})
        `, [rec.id]);

        for (const rel of rels.rows) {
          const role = LINK_TYPE_ROLES[rel.link_type_id] ?? "performer";
          const relType = mapMbArtistType(rel.type);
          const relEntityId = await upsertEntity(rel.gid, rel.name, relType, null, null, null);
          await insertCredit(recWorkId, relEntityId, role);
          discoveredArtists.set(rel.gid, rel.name);
        }
      }
    } catch (err) {
      console.warn(`  ⚠ Error on RG "${rg.name}": ${err instanceof Error ? err.message : err}`);
    }
  }

  discoveredArtists.delete(artist.gid);
  return { entityId, name: artist.name, discoveredArtists };
}

// ── Step 6: Build edges from credits (pure SQL!) ────────────

async function buildAllEdges(): Promise<number> {
  console.log("\n🔗 Building edges from credits...");

  const result = await pool.query(`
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
        source_id,
        target_id,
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
      source_id,
      target_id,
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
  `);

  console.log(`✅ Edges created/updated: ${result.rowCount}`);
  return result.rowCount ?? 0;
}

// ── Step 7: Compute initial scores (pure SQL!) ──────────────

async function computeInitialScores(): Promise<void> {
  console.log("\n📊 Computing initial scores...");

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

  const count = await pool.query(`SELECT COUNT(*) as c FROM musiqueos.entity_scores`);
  console.log(`✅ Scores computed for ${count.rows[0].c} entities`);
}

// ── Main ────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  let nameOrMbid = "";
  let depth = 0;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--mbid" && args[i + 1]) {
      nameOrMbid = args[++i];
    } else if (args[i] === "--depth" && args[i + 1]) {
      depth = parseInt(args[++i], 10);
    } else if (!args[i].startsWith("--")) {
      nameOrMbid = args[i];
    }
  }

  if (!nameOrMbid) {
    console.error("Usage: npx tsx scripts/etl-local-mb.ts <artist_name_or_mbid> [--depth N]");
    process.exit(1);
  }

  const start = Date.now();

  try {
    const test = await pool.query("SELECT 1 as ok");
    if (!test.rows[0]) throw new Error("DB connection failed");
    console.log("✅ Connected to local PostgreSQL");

    const result = await etlArtist(nameOrMbid);

    if (depth > 0) {
      console.log(`\n🔄 Depth ${depth}: Processing ${result.discoveredArtists.size} discovered artists...`);
      let i = 0;
      for (const [gid, name] of result.discoveredArtists) {
        i++;
        if (i % 50 === 0) console.log(`  ${i}/${result.discoveredArtists.size}: ${name}`);
        try {
          await etlArtist(gid);
        } catch (err) {
          console.warn(`  ⚠ Skip ${name}: ${err instanceof Error ? err.message : err}`);
        }
      }
    }

    await buildAllEdges();
    await computeInitialScores();

    const stats = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM musiqueos.entities) as entities,
        (SELECT COUNT(*) FROM musiqueos.works) as works,
        (SELECT COUNT(*) FROM musiqueos.credits) as credits,
        (SELECT COUNT(*) FROM musiqueos.edges) as edges
    `);
    const s = stats.rows[0];
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);

    console.log(`\n═══════════════════════════════════════`);
    console.log(`✅ ETL complete in ${elapsed}s`);
    console.log(`   Entities: ${s.entities}`);
    console.log(`   Works:    ${s.works}`);
    console.log(`   Credits:  ${s.credits}`);
    console.log(`   Edges:    ${s.edges}`);
    console.log(`═══════════════════════════════════════\n`);

  } catch (err) {
    console.error("❌ ETL failed:", err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
