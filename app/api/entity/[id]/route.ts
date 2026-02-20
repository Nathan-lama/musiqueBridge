import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";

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
    const supabase = createServerClient();

    // Fetch entity + scores
    const { data: entity, error: entityError } = await supabase
      .from("entities")
      .select("*, entity_scores(*)")
      .eq("id", id)
      .single();

    if (entityError || !entity) {
      return NextResponse.json({ error: "Entity not found" }, { status: 404 });
    }

    // ── Credits for this entity (with work info) ──────────────
    const { data: rawCredits } = await supabase
      .from("credits")
      .select("id, role, source, confidence, work_id, works(id, type, title, date, parent_id, image_url, external_ids)")
      .eq("entity_id", id)
      .order("created_at", { ascending: false })
      .limit(500) as { data: CreditWithWork[] | null };

    // Collect all unique work IDs so we can fetch ALL credits on those works
    const workIds = new Set<string>();
    for (const c of rawCredits ?? []) {
      if (c.work_id) workIds.add(c.work_id);
    }

    // ── All credits on those works (to show collaborators) ────
    const workCreditsMap = new Map<string, WorkCredit[]>();
    if (workIds.size > 0) {
      const wids = [...workIds];
      // Supabase .in() is limited to ~200, batch if needed
      for (let i = 0; i < wids.length; i += 200) {
        const batch = wids.slice(i, i + 200);
        const { data: allCredits } = await supabase
          .from("credits")
          .select("work_id, role, entity_id, entities(id, name, type)")
          .in("work_id", batch) as { data: RawWorkCredit[] | null };

        for (const wc of allCredits ?? []) {
          const list = workCreditsMap.get(wc.work_id) ?? [];
          list.push({
            entityId: wc.entity_id,
            entityName: (wc.entities as EntityRef)?.name ?? "?",
            entityType: (wc.entities as EntityRef)?.type ?? "artist",
            role: wc.role,
          });
          workCreditsMap.set(wc.work_id, list);
        }
      }
    }

    // ── Also fetch child recordings for parent releases ───────
    const releaseIds = [...(rawCredits ?? [])]
      .filter((c) => (c.works as WorkRef)?.type === "release")
      .map((c) => c.work_id);
    const childrenMap = new Map<string, ChildRecording[]>();
    if (releaseIds.length > 0) {
      const uniqueReleaseIds = [...new Set(releaseIds)];
      for (let i = 0; i < uniqueReleaseIds.length; i += 200) {
        const batch = uniqueReleaseIds.slice(i, i + 200);
        const { data: children } = await supabase
          .from("works")
          .select("id, title, date, parent_id")
          .in("parent_id", batch)
          .eq("type", "recording")
          .order("date", { ascending: true }) as { data: ChildRec[] | null };

        for (const ch of children ?? []) {
          if (!ch.parent_id) continue;
          const list = childrenMap.get(ch.parent_id) ?? [];
          list.push({ id: ch.id, title: ch.title, date: ch.date });
          childrenMap.set(ch.parent_id, list);
        }
      }
    }

    // ── Build structured discography ──────────────────────────
    const releases: DiscographyItem[] = [];
    const recordings: DiscographyItem[] = [];

    for (const c of rawCredits ?? []) {
      const w = c.works as WorkRef | null;
      if (!w) continue;

      const item: DiscographyItem = {
        creditId: c.id,
        workId: w.id,
        title: w.title,
        type: w.type,
        date: w.date,
        imageUrl: w.image_url,
        role: c.role,
        collaborators: (workCreditsMap.get(c.work_id) ?? []).filter((wc) => wc.entityId !== id),
        children: childrenMap.get(w.id) ?? [],
      };

      if (w.type === "release") {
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
      arr.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));

    const discography = {
      releases: sortByDate(dedup(releases)),
      recordings: sortByDate(dedup(recordings)),
    };

    // ── Connected edges ───────────────────────────────────────
    const { data: edges } = await supabase
      .from("edges")
      .select("*, source_entity:entities!edges_source_entity_id_fkey(name, type), target_entity:entities!edges_target_entity_id_fkey(name, type)")
      .or(`source_entity_id.eq.${id},target_entity_id.eq.${id}`)
      .order("weight", { ascending: false })
      .limit(100);

    return NextResponse.json(
      {
        entity,
        discography,
        stats: {
          totalReleases: discography.releases.length,
          totalRecordings: discography.recordings.length,
          totalCredits: (rawCredits ?? []).length,
        },
        edges: edges ?? [],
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

interface WorkRef {
  id: string;
  type: "release" | "recording";
  title: string;
  date: string | null;
  parent_id: string | null;
  image_url: string | null;
  external_ids: Record<string, unknown>;
}

interface EntityRef {
  id: string;
  name: string;
  type: string;
}

interface CreditWithWork {
  id: string;
  role: string;
  source: string;
  confidence: number;
  work_id: string;
  works: WorkRef | null;
}

interface RawWorkCredit {
  work_id: string;
  role: string;
  entity_id: string;
  entities: EntityRef | null;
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

