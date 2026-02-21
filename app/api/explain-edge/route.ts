/**
 * GET /api/explain-edge?id=<edge_id>
 *
 * Returns detailed evidence for a specific edge, including:
 *   - Edge metadata (type, weight, epoch)
 *   - Source & target entities with scores
 *   - Evidence array: work titles, roles, years, source URLs
 *   - Shared credits breakdown
 */

import { NextRequest, NextResponse } from "next/server";
import { query, queryOne } from "@/lib/db";

interface EvidenceDetail {
  work_id: string;
  work_title: string;
  work_type: string;
  work_date: string | null;
  roles: { entity_id: string; entity_name: string; role: string }[];
  year: number | null;
  source_url: string | null;
  note: string | null;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const edgeId = searchParams.get("id");

    if (!edgeId) {
      return NextResponse.json(
        { error: "Missing 'id' query parameter." },
        { status: 400 },
      );
    }

    // ── 1. Fetch the edge ───────────────────────────────────
    const edgeData = await queryOne<{
      id: string;
      source_entity_id: string;
      target_entity_id: string;
      edge_type: string;
      weight: number;
      first_year: number | null;
      last_year: number | null;
    }>('SELECT * FROM musiqueos.edges WHERE id = $1', [edgeId]);

    if (!edgeData) {
      return NextResponse.json({ error: "Edge not found." }, { status: 404 });
    }

    // ── 2. Fetch both entities + their scores ───────────────
    const entities = await query<{
      id: string;
      name: string;
      type: string;
      score_final: number | null;
    }>(
      `SELECT e.id, e.name, e.type, es.score_final
       FROM musiqueos.entities e
       LEFT JOIN musiqueos.entity_scores es ON es.entity_id = e.id
       WHERE e.id = ANY($1)`,
      [[edgeData.source_entity_id, edgeData.target_entity_id]],
    );

    const sourceEntity = entities.find((e) => e.id === edgeData.source_entity_id);
    const targetEntity = entities.find((e) => e.id === edgeData.target_entity_id);

    // ── 3. Find shared works via credits (source of truth) ──
    const srcId = edgeData.source_entity_id;
    const tgtId = edgeData.target_entity_id;

    // Get all credits for both entities in a single query
    const allCredits = await query<{ entity_id: string; work_id: string; role: string }>(
      `SELECT entity_id, work_id, role FROM musiqueos.credits
       WHERE entity_id = ANY($1)`,
      [[srcId, tgtId]],
    );

    const srcCredits = allCredits.filter((c) => c.entity_id === srcId);
    const tgtCredits = allCredits.filter((c) => c.entity_id === tgtId);

    // Find shared work IDs
    const srcWorkIds = new Set(srcCredits.map((c) => c.work_id));
    const sharedWorkIds = new Set(
      tgtCredits.filter((c) => srcWorkIds.has(c.work_id)).map((c) => c.work_id),
    );

    // Build role map per work for both entities
    const creditsMap = new Map<string, Array<{ entity_id: string; entity_name: string; role: string }>>();
    for (const c of srcCredits) {
      if (!sharedWorkIds.has(c.work_id)) continue;
      const arr = creditsMap.get(c.work_id) ?? [];
      arr.push({ entity_id: srcId, entity_name: sourceEntity?.name ?? srcId, role: c.role });
      creditsMap.set(c.work_id, arr);
    }
    for (const c of tgtCredits) {
      if (!sharedWorkIds.has(c.work_id)) continue;
      const arr = creditsMap.get(c.work_id) ?? [];
      arr.push({ entity_id: tgtId, entity_name: targetEntity?.name ?? tgtId, role: c.role });
      creditsMap.set(c.work_id, arr);
    }

    // Fetch work details in bulk
    const uniqueWorkIds = [...sharedWorkIds];
    const works = uniqueWorkIds.length > 0
      ? await query<{ id: string; title: string; type: string; date: string | null }>(
          'SELECT id, title, type, date FROM musiqueos.works WHERE id = ANY($1)',
          [uniqueWorkIds],
        )
      : [];
    const worksMap = new Map(works.map((w) => [w.id, w]));

    // Assemble rich evidence
    const evidence: EvidenceDetail[] = uniqueWorkIds.map((workId) => {
      const work = worksMap.get(workId);
      const dateStr = work?.date instanceof Date
        ? work.date.toISOString().slice(0, 10)
        : typeof work?.date === "string" ? work.date : null;
      const year = dateStr ? parseInt(dateStr.slice(0, 4), 10) || null : null;
      return {
        work_id: workId,
        work_title: work?.title ?? "Unknown",
        work_type: work?.type ?? "recording",
        work_date: dateStr,
        roles: creditsMap.get(workId) ?? [],
        year,
        source_url: null,
        note: null,
      };
    });

    // ── 4. Build response ───────────────────────────────────
    return NextResponse.json({
      edge: {
        id: edgeData.id,
        source: edgeData.source_entity_id,
        target: edgeData.target_entity_id,
        type: edgeData.edge_type,
        weight: edgeData.weight,
        first_year: edgeData.first_year,
        last_year: edgeData.last_year,
      },
      source_entity: sourceEntity
        ? {
            id: sourceEntity.id,
            name: sourceEntity.name,
            type: sourceEntity.type,
            score_final: sourceEntity.score_final ?? 0,
          }
        : null,
      target_entity: targetEntity
        ? {
            id: targetEntity.id,
            name: targetEntity.name,
            type: targetEntity.type,
            score_final: targetEntity.score_final ?? 0,
          }
        : null,
      evidence_count: evidence.length,
      evidence,
    });
  } catch (err) {
    console.error("[/api/explain-edge]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to explain edge" },
      { status: 500 },
    );
  }
}
