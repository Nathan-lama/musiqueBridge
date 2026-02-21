import { NextRequest, NextResponse } from "next/server";
import { query, queryOne } from "@/lib/db";

/**
 * GET /api/entity/[id]
 * Returns a single entity with scores, full discography grouped by type,
 * collaborators per work, and connected edges.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;

    // Fetch entity + scores
    const entity = await queryOne<Record<string, unknown>>(
      `SELECT e.*, row_to_json(es.*) AS entity_scores
       FROM musiqueos.entities e
       LEFT JOIN musiqueos.entity_scores es ON es.entity_id = e.id
       WHERE e.id = $1`,
      [id],
    );

    if (!entity) {
      return NextResponse.json({ error: "Entity not found" }, { status: 404 });
    }

    // ── Credits for this entity (with work info) ──────────────
    const rawCredits = await query<CreditWithWork>(
      `SELECT c.id, c.role, c.source, c.confidence, c.work_id,
              w.id AS w_id, w.type AS w_type, w.title AS w_title,
              w.date AS w_date, w.parent_id AS w_parent_id,
              w.image_url AS w_image_url, w.external_ids AS w_external_ids
       FROM musiqueos.credits c
       LEFT JOIN musiqueos.works w ON w.id = c.work_id
       WHERE c.entity_id = $1
       ORDER BY c.created_at DESC
       LIMIT 500`,
      [id],
    );

    // Collect all unique work IDs so we can fetch ALL credits on those works
    const workIds = new Set<string>();
    for (const c of rawCredits) {
      if (c.work_id) workIds.add(c.work_id);
    }

    // ── All credits on those works (to show collaborators) ────
    const workCreditsMap = new Map<string, WorkCredit[]>();
    if (workIds.size > 0) {
      const allCredits = await query<RawWorkCredit>(
        `SELECT c.work_id, c.role, c.entity_id,
                e.id AS e_id, e.name AS e_name, e.type AS e_type
         FROM musiqueos.credits c
         LEFT JOIN musiqueos.entities e ON e.id = c.entity_id
         WHERE c.work_id = ANY($1)`,
        [[...workIds]],
      );

      for (const wc of allCredits) {
        const list = workCreditsMap.get(wc.work_id) ?? [];
        list.push({
          entityId: wc.entity_id,
          entityName: wc.e_name ?? "?",
          entityType: wc.e_type ?? "artist",
          role: wc.role,
        });
        workCreditsMap.set(wc.work_id, list);
      }
    }

    // ── Also fetch child recordings for parent releases ───────
    const releaseIds = rawCredits
      .filter((c) => c.w_type === "release")
      .map((c) => c.work_id);
    const childrenMap = new Map<string, ChildRecording[]>();
    if (releaseIds.length > 0) {
      const uniqueReleaseIds = [...new Set(releaseIds)];
      const children = await query<ChildRec>(
        `SELECT id, title, date, parent_id FROM musiqueos.works
         WHERE parent_id = ANY($1) AND type = 'recording'
         ORDER BY date ASC`,
        [uniqueReleaseIds],
      );

      for (const ch of children) {
        if (!ch.parent_id) continue;
        const list = childrenMap.get(ch.parent_id) ?? [];
        list.push({ id: ch.id, title: ch.title, date: toDateStr(ch.date) });
        childrenMap.set(ch.parent_id, list);
      }
    }

    // ── Build structured discography ──────────────────────────
    const releases: DiscographyItem[] = [];
    const recordings: DiscographyItem[] = [];

    for (const c of rawCredits) {
      if (!c.w_id) continue;

      const item: DiscographyItem = {
        creditId: c.id,
        workId: c.w_id,
        title: c.w_title,
        type: c.w_type as "release" | "recording",
        date: toDateStr(c.w_date),
        imageUrl: c.w_image_url,
        role: c.role,
        collaborators: (workCreditsMap.get(c.work_id) ?? []).filter((wc) => wc.entityId !== id),
        children: childrenMap.get(c.w_id) ?? [],
      };

      if (c.w_type === "release") {
        releases.push(item);
      } else {
        recordings.push(item);
      }
    }

    // De-duplicate by workId (keep first = most recent credit)
    const dedup = (arr: DiscographyItem[]) => {
      const seen = new Set<string>();
      return arr.filter((item) => {
        if (seen.has(item.workId)) return false;
        seen.add(item.workId);
        return true;
      });
    };

    // Sort by date descending
    const sortByDate = (arr: DiscographyItem[]) =>
      arr.sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));

    const discography = {
      releases: sortByDate(dedup(releases)),
      recordings: sortByDate(dedup(recordings)),
    };

    // ── Connected edges ───────────────────────────────────────
    const edges = await query<Record<string, unknown>>(
      `SELECT e.*,
              src.name AS source_name, src.type AS source_type,
              tgt.name AS target_name, tgt.type AS target_type
       FROM musiqueos.edges e
       LEFT JOIN musiqueos.entities src ON src.id = e.source_entity_id
       LEFT JOIN musiqueos.entities tgt ON tgt.id = e.target_entity_id
       WHERE e.source_entity_id = $1 OR e.target_entity_id = $1
       ORDER BY e.weight DESC
       LIMIT 100`,
      [id],
    );

    // Shape edges so the UI gets nested source_entity / target_entity objects
    const shapedEdges = edges.map((e) => ({
      id: e.id,
      edge_type: e.edge_type,
      weight: e.weight,
      source_entity_id: e.source_entity_id,
      target_entity_id: e.target_entity_id,
      first_year: e.first_year ?? null,
      last_year: e.last_year ?? null,
      source_entity: e.source_name
        ? { name: e.source_name as string, type: e.source_type as string }
        : null,
      target_entity: e.target_name
        ? { name: e.target_name as string, type: e.target_type as string }
        : null,
    }));

    return NextResponse.json(
      {
        entity,
        discography,
        stats: {
          totalReleases: discography.releases.length,
          totalRecordings: discography.recordings.length,
          totalCredits: rawCredits.length,
        },
        edges: shapedEdges,
      },
      { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=120" } },
    );
  } catch (error) {
    console.error("[/api/entity]", error);
    return NextResponse.json(
      { error: "Failed to load entity" },
      { status: 500 },
    );
  }
}

// ── Internal types ──────────────────────────────────────────

interface CreditWithWork {
  id: string;
  role: string;
  source: string;
  confidence: number;
  work_id: string;
  w_id: string | null;
  w_type: string | null;
  w_title: string;
  w_date: string | null;
  w_parent_id: string | null;
  w_image_url: string | null;
  w_external_ids: Record<string, unknown> | null;
}

interface RawWorkCredit {
  work_id: string;
  role: string;
  entity_id: string;
  e_id: string | null;
  e_name: string | null;
  e_type: string | null;
}

interface ChildRec {
  id: string;
  title: string;
  date: string | null;
  parent_id: string | null;
}

interface WorkCredit {
  entityId: string;
  entityName: string;
  entityType: string;
  role: string;
}

interface ChildRecording {
  id: string;
  title: string;
  date: string | null;
}

interface DiscographyItem {
  creditId: string;
  workId: string;
  title: string;
  type: "release" | "recording";
  date: string | null;
  imageUrl: string | null;
  role: string;
  collaborators: WorkCredit[];
  children: ChildRecording[];
}

/** Convert a PG date (Date object or string) to an ISO date string */
function toDateStr(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "string" && v.length > 0) return v;
  return null;
}

