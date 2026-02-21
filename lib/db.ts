/**
 * Shared PostgreSQL connection pool.
 *
 * Connects to the local MusicBrainz PostgreSQL instance (Docker).
 * The database contains:
 *   - `musicbrainz` schema: raw MusicBrainz data (artists, recordings, etc.)
 *   - `musiqueos` schema: our graph tables (entities, works, credits, edges, scores)
 *
 * No Supabase — everything is local.
 */

import { Pool } from "pg";

let _pool: Pool | null = null;

export function getPool(): Pool {
  if (!_pool) {
    _pool = new Pool({
      host: process.env.PG_HOST ?? "localhost",
      port: parseInt(process.env.PG_PORT ?? "5432", 10),
      database: process.env.PG_DATABASE ?? "musicbrainz_db",
      user: process.env.PG_USER ?? "musicbrainz",
      password: process.env.PG_PASSWORD ?? "musicbrainz",
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }
  return _pool;
}

/**
 * Shorthand for pool.query() — reuses connection pool.
 */
export async function query<T = Record<string, unknown>>(
  text: string,
  params?: unknown[],
): Promise<T[]> {
  const pool = getPool();
  const result = await pool.query(text, params);
  return result.rows as T[];
}

/**
 * Single-row query — returns first row or null.
 */
export async function queryOne<T = Record<string, unknown>>(
  text: string,
  params?: unknown[],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

/**
 * Query returning count only.
 */
export async function queryCount(text: string, params?: unknown[]): Promise<number> {
  const row = await queryOne<{ count: string }>(text, params);
  return parseInt(row?.count ?? "0", 10);
}
