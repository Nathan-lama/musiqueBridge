/**
 * Edge builder: analyze credits to discover + reinforce entity–entity edges.
 *
 * For each pair of entities that share credits on common works, we create or
 * reinforce an edge with structured evidence:
 *   {
 *     "sources": [{"source":"musicbrainz","url":"..."}],
 *     "works": [{"title":"...","date":"...","role":"producer"}],
 *     "counts": {"works_shared":3,"recent_works":1}
 *   }
 */

import { createServerClient } from "@/lib/supabase/server";
import type { EdgeType, CreditRow, WorkRow, EntityRow } from "@/lib/supabase/types";

// ── Types ───────────────────────────────────────────────────

export interface StructuredEvidence {
  sources: Array<{ source: string; url: string }>;
  works: Array<{ title: string; date: string | null; role: string }>;
  counts: { works_shared: number; recent_works: number };
}

interface CreditWithWork extends CreditRow {
  work_title: string;
  work_date: string | null;
  work_type: string;
}

// ── Role → edge type mapping ────────────────────────────────

function roleToEdgeType(role: string): EdgeType {
  switch (role) {
    case "producer":
    case "co_producer":
    case "executive_producer":
      return "produced_by";
    case "featured":
      return "featuring";
    case "mixing":
      return "mixing";
    case "mastering":
      return "mastering";
    case "writer":
    case "composer":
      return "songwriting";
    default:
      return "collaboration";
  }
}

function computeWeight(worksShared: number, recentWorks: number): number {
  // Base weight from shared works count (diminishing returns)
  const base = Math.log2(worksShared + 1);
  // Bonus for recent works (last 5 years)
  const recency = recentWorks * 0.3;
  return Math.round((base + recency) * 100) / 100;
}

// ── Main edge builder ───────────────────────────────────────

/**
 * Build / reinforce edges for a given entity based on its credits.
 * Analyzes other entities that share the same works.
 */
export async function buildEdgesForEntity(entityId: string): Promise<number> {
  const sb = createServerClient();

  // 1. Get all credits for this entity, with work info (paginated)
  const myCredits: Record<string, unknown>[] = [];
  {
    const PAGE = 1000;
    let offset = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { data, error } = await sb
        .from("credits")
        .select("*, works!inner(title, date, type)")
        .eq("entity_id", entityId)
        .eq("source", "musicbrainz")
        .range(offset, offset + PAGE - 1);
      if (error) throw new Error(`Credits fetch failed: ${error.message}`);
      const rows = (data ?? []) as Record<string, unknown>[];
      myCredits.push(...rows);
      if (rows.length < PAGE) break;
      offset += PAGE;
    }
  }

  if (myCredits.length === 0) return 0;

  const workIds = myCredits.map((c) => c.work_id as string);

  // 2. Find other entities credited on same works (paginated, batched by workIds)
  const allCoCredits: Record<string, unknown>[] = [];
  {
    const uniqueWorkIds = [...new Set(workIds)];
    for (let i = 0; i < uniqueWorkIds.length; i += 200) {
      const chunk = uniqueWorkIds.slice(i, i + 200);
      const PAGE = 1000;
      let offset = 0;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { data, error } = await sb
          .from("credits")
          .select("*, works!inner(title, date, type)")
          .in("work_id", chunk)
          .neq("entity_id", entityId)
          .range(offset, offset + PAGE - 1);
        if (error) throw new Error(`Co-credits fetch failed: ${error.message}`);
        const rows = (data ?? []) as Record<string, unknown>[];
        allCoCredits.push(...rows);
        if (rows.length < PAGE) break;
        offset += PAGE;
      }
    }
  }

  if (allCoCredits.length === 0) return 0;

  // 3. Group co-credits by other entity
  const byEntity = new Map<
    string,
    Array<CreditWithWork>
  >();

  for (const cc of allCoCredits) {
    const otherId = cc.entity_id as string;
    const work = cc.works as Record<string, unknown>;
    const enriched: CreditWithWork = {
      ...(cc as unknown as CreditRow),
      work_title: work.title as string,
      work_date: work.date as string | null,
      work_type: work.type as string,
    };
    const list = byEntity.get(otherId) ?? [];
    list.push(enriched);
    byEntity.set(otherId, list);
  }

  // 4. For each co-credited entity, create/update edge
  let edgesCreated = 0;
  const currentYear = new Date().getFullYear();

  for (const [otherEntityId, credits] of byEntity) {
    // Determine primary edge type from most common role
    const roleCounts = new Map<string, number>();
    for (const c of credits) {
      const et = roleToEdgeType(c.role);
      roleCounts.set(et, (roleCounts.get(et) ?? 0) + 1);
    }
    const primaryEdgeType = [...roleCounts.entries()].sort(
      (a, b) => b[1] - a[1],
    )[0][0] as EdgeType;

    // Deduplicate works
    const uniqueWorks = new Map<string, CreditWithWork>();
    for (const c of credits) {
      if (!uniqueWorks.has(c.work_id)) {
        uniqueWorks.set(c.work_id, c);
      }
    }

    const worksShared = uniqueWorks.size;
    const recentWorks = [...uniqueWorks.values()].filter((c) => {
      const y = extractYearFromDate(c.work_date);
      return y !== null && currentYear - y <= 5;
    }).length;

    // Build structured evidence
    const evidence: StructuredEvidence = {
      sources: [
        {
          source: "musicbrainz",
          url: `https://musicbrainz.org/artist/${entityId}`,
        },
      ],
      works: [...uniqueWorks.values()].slice(0, 20).map((c) => ({
        title: c.work_title,
        date: c.work_date,
        role: c.role,
      })),
      counts: {
        works_shared: worksShared,
        recent_works: recentWorks,
      },
    };

    // Year range
    const years = [...uniqueWorks.values()]
      .map((c) => extractYearFromDate(c.work_date))
      .filter((y): y is number => y !== null);
    const firstYear = years.length > 0 ? Math.min(...years) : null;
    const lastYear = years.length > 0 ? Math.max(...years) : null;

    const weight = computeWeight(worksShared, recentWorks);

    // Ensure consistent ordering (lower UUID first) to avoid duplicates
    const [sourceId, targetId] =
      entityId < otherEntityId
        ? [entityId, otherEntityId]
        : [otherEntityId, entityId];

    // Upsert edge
    const { data: existingEdge } = (await sb
      .from("edges")
      .select("id, weight, evidence")
      .eq("source_entity_id", sourceId)
      .eq("target_entity_id", targetId)
      .eq("edge_type", primaryEdgeType)
      .maybeSingle()) as { data: { id: string; weight: number; evidence: unknown } | null };

    if (existingEdge) {
      // Reinforce: merge evidence, update weight if higher
      const { error: updateErr } = await sb
        .from("edges")
        .update({
          weight: Math.max(existingEdge.weight, weight),
          evidence: evidence as unknown as Record<string, unknown>,
          first_year:
            firstYear !== null
              ? firstYear
              : undefined,
          last_year:
            lastYear !== null
              ? lastYear
              : undefined,
        } as never)
        .eq("id", existingEdge.id);

      if (updateErr)
        throw new Error(`Edge update failed: ${updateErr.message}`);
    } else {
      const { error: insertErr } = await sb.from("edges").insert({
        source_entity_id: sourceId,
        target_entity_id: targetId,
        edge_type: primaryEdgeType,
        weight,
        evidence: evidence as unknown as Record<string, unknown>,
        first_year: firstYear,
        last_year: lastYear,
      } as never);

      if (insertErr) {
        // Unique constraint violation is expected for race conditions
        if (!insertErr.message.includes("duplicate key")) {
          throw new Error(`Edge insert failed: ${insertErr.message}`);
        }
      } else {
        edgesCreated++;
      }
    }
  }

  return edgesCreated;
}

// ── Helpers ─────────────────────────────────────────────────

function extractYearFromDate(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const y = parseInt(dateStr.slice(0, 4), 10);
  return isNaN(y) ? null : y;
}

/**
 * Compute an initial entity score after ingestion.
 * Uses credit count and edge count as quick proxy signals.
 *
 * This is a FAST heuristic used during ingestion. For full quality scoring
 * with PageRank, Wikidata awards, entropy, etc., call:
 *   POST /api/score  or  computeAndStoreScores() from lib/scoring/
 */
export async function computeInitialScore(entityId: string): Promise<void> {
  const sb = createServerClient();

  const [{ count: creditCount }, { count: edgeCount }] = await Promise.all([
    sb
      .from("credits")
      .select("*", { count: "exact", head: true })
      .eq("entity_id", entityId),
    sb
      .from("edges")
      .select("*", { count: "exact", head: true })
      .or(`source_entity_id.eq.${entityId},target_entity_id.eq.${entityId}`),
  ]);

  const cc = creditCount ?? 0;
  const ec = edgeCount ?? 0;

  // Simple heuristic scores (0–1 range)
  const scoreQuality = Math.min(cc / 50, 1.0);
  const scoreInfluence = Math.min(ec / 20, 1.0);
  const scoreCentrality = Math.min(ec / 30, 1.0);
  const scoreFinal =
    scoreQuality * 0.35 +
    scoreInfluence * 0.35 +
    scoreCentrality * 0.2 +
    0; // score_user = 0

  await sb.from("entity_scores").upsert(
    {
      entity_id: entityId,
      score_quality: Math.round(scoreQuality * 100) / 100,
      score_influence: Math.round(scoreInfluence * 100) / 100,
      score_centrality: Math.round(scoreCentrality * 100) / 100,
      score_user: 0,
      score_final: Math.round(scoreFinal * 100) / 100,
      computed_at: new Date().toISOString(),
    } as never,
    { onConflict: "entity_id" },
  );
}
