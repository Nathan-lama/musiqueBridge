/**
 * DELETE /api/purge
 *
 * Wipes ALL data from the database tables.
 * Order matters due to foreign key constraints:
 *   1. quality_signals (FK → entities)
 *   2. entity_scores   (FK → entities)
 *   3. credits          (FK → entities, works)
 *   4. edges            (FK → entities)
 *   5. works            (FK → entities)
 *   6. entities         (root)
 *   7. http_cache       (standalone)
 *
 * Body (optional):
 *   { "keepCache": true }  — preserve HTTP cache for faster re-ingestion
 */

import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";

/**
 * Tables in deletion order (respects FK constraints).
 * Map each table to the column used to match "all rows".
 * Most tables have `id` (UUID PK), but entity_scores uses `entity_id`.
 */
const TABLES_ORDERED: { table: string; column: string }[] = [
  { table: "quality_signals", column: "id" },
  { table: "entity_scores",   column: "entity_id" },
  { table: "credits",         column: "id" },
  { table: "edges",           column: "id" },
  { table: "works",           column: "id" },
  { table: "entities",        column: "id" },
];

export async function DELETE(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const keepCache = body?.keepCache === true;

    const sb = createServerClient();
    const results: Record<string, { deleted: number; ok: boolean; error?: string }> = {};

    for (const { table, column } of TABLES_ORDERED) {
      try {
        // Delete all rows — Supabase requires a filter, use neq on the PK to match all
        const { data, error } = await (sb.from(table) as ReturnType<typeof sb.from>)
          .delete()
          .neq(column, "00000000-0000-0000-0000-000000000000")
          .select(column);

        if (error) {
          results[table] = { deleted: 0, ok: false, error: error.message };
        } else {
          results[table] = { deleted: data?.length ?? 0, ok: true };
        }
      } catch (err) {
        results[table] = {
          deleted: 0,
          ok: false,
          error: err instanceof Error ? err.message : "Unknown error",
        };
      }
    }

    // Optionally clear HTTP cache too
    if (!keepCache) {
      try {
        const { data, error } = await (sb.from("http_cache") as ReturnType<typeof sb.from>)
          .delete()
          .neq("url", "")
          .select("url");

        results["http_cache"] = {
          deleted: data?.length ?? 0,
          ok: !error,
          error: error?.message,
        };
      } catch (err) {
        results["http_cache"] = {
          deleted: 0,
          ok: false,
          error: err instanceof Error ? err.message : "Unknown error",
        };
      }
    }

    const totalDeleted = Object.values(results).reduce((s, r) => s + r.deleted, 0);
    const allOk = Object.values(results).every((r) => r.ok);

    return NextResponse.json({
      ok: allOk,
      totalDeleted,
      keepCache,
      tables: results,
    });
  } catch (err) {
    console.error("[api/purge]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Purge failed" },
      { status: 500 },
    );
  }
}
