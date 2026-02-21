import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import type { ExternalIds } from "@/lib/types/db";

const MB_USER_AGENT =
  "MusicBridgeGraph/0.1.0 (https://github.com/music-bridge-graph)";

/**
 * GET /api/search?q=<query>&limit=<n>
 *
 * Returns: { results: SearchResult[] }
 *
 * Each result:
 *   id, name, type, score_final, external_links, country, start_year, source
 *
 * 1. Search local entities (ILIKE) with scores join
 * 2. If fewer than 3 local results → also search MusicBrainz live
 *    and return external results tagged with `source: "musicbrainz"`
 *    so the UI can offer a one-click ingest.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const searchQuery = searchParams.get("q")?.trim();
    const limit = Math.min(parseInt(searchParams.get("limit") ?? "20", 10), 50);

    if (!searchQuery || searchQuery.length < 2) {
      return NextResponse.json({ results: [] });
    }

    // ── 1. Local search with score join ─────────────────────
    const localData = await query<{
      id: string;
      name: string;
      type: string;
      image_url: string | null;
      country: string | null;
      start_year: number | null;
      external_ids: ExternalIds;
      score_final: number | null;
    }>(
      `SELECT e.id, e.name, e.type, e.image_url, e.country, e.start_year,
              e.external_ids, es.score_final
       FROM musiqueos.entities e
       LEFT JOIN musiqueos.entity_scores es ON es.entity_id = e.id
       WHERE e.name ILIKE $1
       ORDER BY e.name
       LIMIT $2`,
      [`%${searchQuery}%`, limit],
    );

    const local = localData.map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      image_url: r.image_url,
      country: r.country,
      start_year: r.start_year,
      score_final: r.score_final ?? 0,
      external_links: buildExternalLinks(r.external_ids),
      source: "local" as const,
      mbid: r.external_ids?.musicbrainz?.toString() ?? undefined,
    }));

    // ── 2. Search local MusicBrainz DB (if < 3 local results) ─
    let external: ExternalResult[] = [];

    if (local.length < 3) {
      try {
        external = await searchLocalMusicBrainz(searchQuery, limit - local.length);
        // Deduplicate: remove MB results that already exist locally
        const localNames = new Set(local.map((l) => l.name.toLowerCase()));
        external = external.filter(
          (e) => !localNames.has(e.name.toLowerCase()),
        );
      } catch (err) {
        console.warn("[search] Local MB search failed, trying remote:", err);
        // Fallback to remote MusicBrainz API
        try {
          external = await searchMusicBrainz(searchQuery, limit - local.length);
          const localNames = new Set(local.map((l) => l.name.toLowerCase()));
          external = external.filter(
            (e) => !localNames.has(e.name.toLowerCase()),
          );
        } catch {
          // Non-blocking
        }
      }
    }

    return NextResponse.json(
      { results: [...local, ...external] },
      {
        headers: {
          "Cache-Control":
            "public, s-maxage=30, stale-while-revalidate=120",
        },
      },
    );
  } catch (error) {
    console.error("[/api/search]", error);
    return NextResponse.json({ error: "Search failed" }, { status: 500 });
  }
}

// ── Helpers ─────────────────────────────────────────────────

function buildExternalLinks(ids: ExternalIds | null | undefined): Record<string, string> {
  const links: Record<string, string> = {};
  if (!ids) return links;
  if (ids.musicbrainz) links.musicbrainz = `https://musicbrainz.org/artist/${ids.musicbrainz}`;
  if (ids.discogs) links.discogs = `https://www.discogs.com/artist/${ids.discogs}`;
  if (ids.wikidata) links.wikidata = `https://www.wikidata.org/wiki/${ids.wikidata}`;
  if (ids.spotify) links.spotify = `https://open.spotify.com/artist/${ids.spotify}`;
  return links;
}

// ── Local MusicBrainz DB search ─────────────────────────────

async function searchLocalMusicBrainz(
  searchQuery: string,
  limit: number,
): Promise<ExternalResult[]> {
  const rows = await query<{
    gid: string;
    name: string;
    type: number | null;
    country: string | null;
    begin_date_year: number | null;
    disambiguation: string | null;
  }>(
    `SELECT a.gid::text, a.name, a.type, iso.code as country,
            a.begin_date_year, a.comment as disambiguation
     FROM musicbrainz.artist a
     LEFT JOIN musicbrainz.area ar ON a.area = ar.id
     LEFT JOIN musicbrainz.iso_3166_1 iso ON ar.id = iso.area
     WHERE a.name ILIKE $1
        OR a.id IN (
          SELECT aa.artist FROM musicbrainz.artist_alias aa WHERE aa.name ILIKE $1
        )
     ORDER BY a.name
     LIMIT $2`,
    [`%${searchQuery}%`, Math.min(limit, 10)],
  );

  return rows.map((r) => ({
    id: `mb:${r.gid}`,
    name: r.name,
    type: mbTypeMap(r.type),
    image_url: null,
    country: r.country ?? null,
    start_year: r.begin_date_year ?? null,
    source: "musicbrainz" as const,
    mbid: r.gid,
    disambiguation: r.disambiguation ?? undefined,
  }));
}

function mbTypeMap(t: number | null | string): string {
  if (typeof t === "number") {
    if (t === 2 || t === 5 || t === 6) return "group";
    if (t === 1) return "person";
    return "artist";
  }
  const lower = (t ?? "").toLowerCase();
  if (lower === "group" || lower === "orchestra" || lower === "choir")
    return "group";
  if (lower === "person") return "person";
  return "artist";
}

// ── MusicBrainz remote API search (fallback) ────────────────

interface ExternalResult {
  id: string; // MBID
  name: string;
  type: string;
  image_url: string | null;
  country: string | null;
  start_year: number | null;
  source: "musicbrainz";
  mbid: string;
  disambiguation?: string;
}

async function searchMusicBrainz(
  query: string,
  limit: number,
): Promise<ExternalResult[]> {
  const url = `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(query)}&fmt=json&limit=${Math.min(limit, 10)}`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": MB_USER_AGENT,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(4000), // 4 s max
  });

  if (!res.ok) return [];

  const data = await res.json();
  const artists: ExternalResult[] = (data.artists ?? []).map(
    (a: Record<string, unknown>) => {
      const lifeSpan = a["life-span"] as
        | { begin?: string; end?: string }
        | undefined;
      return {
        id: `mb:${a.id}`, // prefix to distinguish from UUID
        name: a.name as string,
        type: mbTypeMap((a.type as string) ?? ""),
        image_url: null,
        country: (a.country as string) ?? null,
        start_year: lifeSpan?.begin
          ? parseInt((lifeSpan.begin as string).slice(0, 4), 10) || null
          : null,
        source: "musicbrainz" as const,
        mbid: a.id as string,
        disambiguation: (a.disambiguation as string) ?? undefined,
      };
    },
  );

  return artists;
}
