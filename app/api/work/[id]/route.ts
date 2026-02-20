import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import type { WorkRow, CreditRow } from "@/lib/supabase/types";

/**
 * GET /api/work/[id]
 *
 * Returns full detail for a work (release or recording):
 *   - metadata (title, type, date, image, external links)
 *   - all credits (every artist/role on this work)
 *   - parent release (if recording)
 *   - child recordings (if release)
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const supabase = createServerClient();

    // ── Fetch work ────────────────────────────────────────────
    const { data: rawWork, error: workError } = await supabase
      .from("works")
      .select("*")
      .eq("id", id)
      .single();

    if (workError || !rawWork) {
      return NextResponse.json({ error: "Work not found" }, { status: 404 });
    }

    const work = rawWork as unknown as WorkRow;

    // ── All credits on this work ──────────────────────────────
    const { data: rawCredits } = await supabase
      .from("credits")
      .select("id, role, source, confidence, entity_id, entities(id, name, type, image_url, country)")
      .eq("work_id", id)
      .order("role", { ascending: true }) as { data: CreditJoined[] | null };

    const credits = (rawCredits ?? []).map((c) => {
      return {
        creditId: c.id,
        role: c.role,
        source: c.source,
        confidence: c.confidence,
        entityId: c.entities?.id ?? c.entity_id,
        entityName: c.entities?.name ?? "?",
        entityType: c.entities?.type ?? "artist",
        entityImage: c.entities?.image_url ?? null,
        entityCountry: c.entities?.country ?? null,
      };
    });

    // ── Parent release (if this is a recording) ───────────────
    let parentRelease: ParentRelease | null = null;
    if (work.parent_id) {
      const { data: rawParent } = await supabase
        .from("works")
        .select("id, title, type, date, image_url")
        .eq("id", work.parent_id)
        .single();

      const parent = rawParent as unknown as { id: string; title: string; type: string; date: string | null; image_url: string | null } | null;
      if (parent) {
        parentRelease = {
          id: parent.id,
          title: parent.title,
          type: parent.type,
          date: parent.date,
          imageUrl: parent.image_url,
        };
      }
    }

    // ── Child recordings (if this is a release) ───────────────
    let children: ChildRecording[] = [];
    if (work.type === "release") {
      const { data: kids } = await supabase
        .from("works")
        .select("id, title, date")
        .eq("parent_id", id)
        .eq("type", "recording")
        .order("date", { ascending: true })
        .limit(100) as { data: { id: string; title: string; date: string | null }[] | null };

      children = (kids ?? []).map((k) => ({
        id: k.id,
        title: k.title,
        date: k.date,
      }));
    }

    // ── Build external links ──────────────────────────────────
    const externalLinks: Record<string, string> = {};
    const ext = work.external_ids as Record<string, string | number | undefined> | null;
    if (ext?.musicbrainz) {
      const mbType = work.type === "release" ? "release-group" : "recording";
      externalLinks.musicbrainz = `https://musicbrainz.org/${mbType}/${ext.musicbrainz}`;
    }
    if (ext?.discogs) {
      externalLinks.discogs = `https://www.discogs.com/release/${ext.discogs}`;
    }

    return NextResponse.json(
      {
        work: {
          id: work.id,
          title: work.title,
          type: work.type,
          date: work.date,
          imageUrl: work.image_url,
          externalLinks,
        },
        credits,
        parentRelease,
        children,
      },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } },
    );
  } catch (error) {
    console.error("[/api/work]", error);
    return NextResponse.json(
      { error: "Failed to load work" },
      { status: 500 },
    );
  }
}

// ── Types ───────────────────────────────────────────────────

interface ParentRelease {
  id: string;
  title: string;
  type: string;
  date: string | null;
  imageUrl: string | null;
}

interface ChildRecording {
  id: string;
  title: string;
  date: string | null;
}

interface CreditJoined {
  id: string;
  role: string;
  source: string;
  confidence: number;
  entity_id: string;
  entities: {
    id: string;
    name: string;
    type: string;
    image_url: string | null;
    country: string | null;
  } | null;
}
