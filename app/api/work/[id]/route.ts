import { NextRequest, NextResponse } from "next/server";
import { query, queryOne } from "@/lib/db";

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

    // ── Fetch work ────────────────────────────────────────────
    const work = await queryOne<WorkRow>(
      'SELECT * FROM musiqueos.works WHERE id = $1',
      [id],
    );

    if (!work) {
      return NextResponse.json({ error: "Work not found" }, { status: 404 });
    }

    // ── All credits on this work ──────────────────────────────
    const rawCredits = await query<CreditJoined>(
      `SELECT c.id, c.role, c.source, c.confidence, c.entity_id,
              e.id AS e_id, e.name AS e_name, e.type AS e_type,
              e.image_url AS e_image_url, e.country AS e_country
       FROM musiqueos.credits c
       LEFT JOIN musiqueos.entities e ON e.id = c.entity_id
       WHERE c.work_id = $1
       ORDER BY c.role`,
      [id],
    );

    const credits = rawCredits.map((c) => ({
      creditId: c.id,
      role: c.role,
      source: c.source,
      confidence: c.confidence,
      entityId: c.e_id ?? c.entity_id,
      entityName: c.e_name ?? "?",
      entityType: c.e_type ?? "artist",
      entityImage: c.e_image_url ?? null,
      entityCountry: c.e_country ?? null,
    }));

    // ── Parent release (if this is a recording) ───────────────
    let parentRelease: ParentRelease | null = null;
    if (work.parent_id) {
      const parent = await queryOne<{ id: string; title: string; type: string; date: string | null; image_url: string | null }>(
        'SELECT id, title, type, date, image_url FROM musiqueos.works WHERE id = $1',
        [work.parent_id],
      );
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
      children = await query<ChildRecording>(
        `SELECT id, title, date FROM musiqueos.works
         WHERE parent_id = $1 AND type = 'recording'
         ORDER BY date ASC
         LIMIT 100`,
        [id],
      );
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

interface WorkRow {
  id: string;
  type: string;
  title: string;
  date: string | null;
  parent_id: string | null;
  image_url: string | null;
  external_ids: Record<string, string | number | undefined> | null;
}

interface CreditJoined {
  id: string;
  role: string;
  source: string;
  confidence: number;
  entity_id: string;
  e_id: string | null;
  e_name: string | null;
  e_type: string | null;
  e_image_url: string | null;
  e_country: string | null;
}
