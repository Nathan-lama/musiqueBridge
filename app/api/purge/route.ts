/**
 * DELETE /api/purge
 *
 * Wipes ALL data from the musiqueos schema tables.
 * Uses TRUNCATE CASCADE for efficiency.
 *
 * Body (optional):
 *   { "keepCache": true }  — preserve HTTP cache for faster re-ingestion
 */

import { NextResponse } from "next/server";
import { query } from "@/lib/db";

export async function DELETE(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const keepCache = body?.keepCache === true;

    // TRUNCATE with CASCADE handles FK ordering automatically
    const tables = [
      "musiqueos.quality_signals",
      "musiqueos.entity_scores",
      "musiqueos.credits",
      "musiqueos.edges",
      "musiqueos.works",
      "musiqueos.entities",
    ];

    if (!keepCache) {
      tables.push("musiqueos.http_cache");
    }

    await query(`TRUNCATE ${tables.join(", ")} CASCADE`);

    return NextResponse.json({
      ok: true,
      keepCache,
      tables: tables.map((t) => t.replace("musiqueos.", "")),
    });
  } catch (err) {
    console.error("[api/purge]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Purge failed" },
      { status: 500 },
    );
  }
}
