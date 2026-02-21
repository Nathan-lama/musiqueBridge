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
import { createServerClient } from "@/lib/supabase/server";
import type {
  EdgeRow,
  EntityRow,
  EntityScoreRow,
  WorkRow,
} from "@/lib/supabase/types";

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

    const sb = createServerClient();

    // ── 1. Fetch the edge ───────────────────────────────────
    const { data: edgeData, error: edgeError } = (await sb
      .from("edges")
      .select("*")
      .eq("id", edgeId)
      .maybeSingle()) as { data: EdgeRow | null; error: { message: string } | null };

    if (edgeError) throw new Error(edgeError.message);
    if (!edgeData) {
      return NextResponse.json({ error: "Edge not found." }, { status: 404 });
    }

    // ── 2. Fetch both entities + their scores ───────────────
    const { data: entities } = (await sb
      .from("entities")
      .select("*, entity_scores(*)")
      .in("id", [edgeData.source_entity_id, edgeData.target_entity_id])) as {
      data: Array<EntityRow & { entity_scores: EntityScoreRow | null }> | null;
    };

    const sourceEntity = entities?.find((e) => e.id === edgeData.source_entity_id);
    const targetEntity = entities?.find((e) => e.id === edgeData.target_entity_id);

    // ── 3. Find shared works via credits (source of truth) ──
    //
    // Instead of relying on the edge's stored evidence (which may use
    // a different format), we query credits directly to find every work
    // where BOTH entities are credited.

    const srcId = edgeData.source_entity_id;
    const tgtId = edgeData.target_entity_id;

    // Helper: fetch ALL credits for an entity (paginated to avoid 1000-row Supabase limit)
    async function fetchAllCreditsForEntity(entityId: string) {
      const all: Array<{ work_id: string; role: string }> = [];
      const PAGE = 1000;
      let offset = 0;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { data } = (await sb
          .from("credits")
          .select("work_id, role")
          .eq("entity_id", entityId)
          .range(offset, offset + PAGE - 1)) as {
          data: Array<{ work_id: string; role: string }> | null;
        };
        const rows = data ?? [];
        all.push(...rows);
        if (rows.length < PAGE) break;
        offset += PAGE;
      }
      return all;
    }

    // 3a. Get all credits for source entity
    const srcCredits = await fetchAllCreditsForEntity(srcId);

    // 3b. Get all credits for target entity
    const tgtCredits = await fetchAllCreditsForEntity(tgtId);

    // 3c. Find shared work IDs
    const srcWorkIds = new Set(srcCredits.map((c) => c.work_id));
    const sharedWorkIds = new Set(
      tgtCredits.filter((c) => srcWorkIds.has(c.work_id)).map((c) => c.work_id),
    );

    // 3d. Build role map per work for both entities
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

    // 3e. Fetch work details in bulk
    const worksMap = new Map<string, WorkRow>();
    const uniqueWorkIds = [...sharedWorkIds];
    for (let i = 0; i < uniqueWorkIds.length; i += 200) {
      const chunk = uniqueWorkIds.slice(i, i + 200);
      const { data: works } = (await sb
        .from("works")
        .select("*")
        .in("id", chunk)) as { data: WorkRow[] | null };
      for (const w of works ?? []) worksMap.set(w.id, w);
    }

    // 3f. Assemble rich evidence
    const evidence: EvidenceDetail[] = uniqueWorkIds.map((workId) => {
      const work = worksMap.get(workId);
      const year = work?.date ? parseInt(work.date.slice(0, 4), 10) || null : null;
      return {
        work_id: workId,
        work_title: work?.title ?? "Unknown",
        work_type: work?.type ?? "recording",
        work_date: work?.date ?? null,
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
            score_final: sourceEntity.entity_scores?.score_final ?? 0,
          }
        : null,
      target_entity: targetEntity
        ? {
            id: targetEntity.id,
            name: targetEntity.name,
            type: targetEntity.type,
            score_final: targetEntity.entity_scores?.score_final ?? 0,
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
