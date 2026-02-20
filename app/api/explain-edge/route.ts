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
  CreditRow,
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

    // ── 3. Build rich evidence from stored evidence array ───
    const rawEvidence = Array.isArray(edgeData.evidence) ? edgeData.evidence : [];

    // Collect work IDs from evidence to fetch details
    const workIds = rawEvidence
      .map((ev) => (ev as Record<string, unknown>).work_id as string)
      .filter(Boolean);

    // Fetch works in bulk
    const worksMap = new Map<string, WorkRow>();
    if (workIds.length > 0) {
      const uniqueWorkIds = [...new Set(workIds)];
      for (let i = 0; i < uniqueWorkIds.length; i += 200) {
        const chunk = uniqueWorkIds.slice(i, i + 200);
        const { data: works } = (await sb
          .from("works")
          .select("*")
          .in("id", chunk)) as { data: WorkRow[] | null };
        for (const w of works ?? []) worksMap.set(w.id, w);
      }
    }

    // Fetch shared credits between the two entities for these works
    const creditsMap = new Map<string, Array<{ entity_id: string; entity_name: string; role: string }>>();
    if (workIds.length > 0) {
      const uniqueWorkIds = [...new Set(workIds)];
      for (let i = 0; i < uniqueWorkIds.length; i += 200) {
        const chunk = uniqueWorkIds.slice(i, i + 200);
        const { data: credits } = (await sb
          .from("credits")
          .select("work_id, entity_id, role")
          .in("work_id", chunk)
          .in("entity_id", [edgeData.source_entity_id, edgeData.target_entity_id])) as {
          data: Array<Pick<CreditRow, "work_id" | "entity_id" | "role">> | null;
        };
        for (const c of credits ?? []) {
          const arr = creditsMap.get(c.work_id) ?? [];
          const entityName =
            c.entity_id === sourceEntity?.id
              ? sourceEntity?.name
              : c.entity_id === targetEntity?.id
                ? targetEntity?.name
                : c.entity_id;
          arr.push({ entity_id: c.entity_id, entity_name: entityName ?? c.entity_id, role: c.role });
          creditsMap.set(c.work_id, arr);
        }
      }
    }

    // Assemble rich evidence
    const evidence: EvidenceDetail[] = rawEvidence.map((ev) => {
      const raw = ev as Record<string, unknown>;
      const workId = raw.work_id as string;
      const work = worksMap.get(workId);
      return {
        work_id: workId ?? "",
        work_title: (raw.work_title as string) ?? work?.title ?? "Unknown",
        work_type: work?.type ?? "recording",
        work_date: work?.date ?? null,
        roles: creditsMap.get(workId) ?? [],
        year: (raw.year as number) ?? null,
        source_url: (raw.source_url as string) ?? null,
        note: (raw.note as string) ?? null,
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
