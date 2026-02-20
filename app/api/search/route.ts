import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import type { ExternalIds } from "@/lib/supabase/types";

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
 * 1. Search local Supabase entities (pg_trgm ilike) with scores join
 * 2. If fewer than 3 local results → also search MusicBrainz live
 *    and return external results tagged with `source: "musicbrainz"`
 *    so the UI can offer a one-click ingest.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const query = searchParams.get("q")?.trim();
    const limit = Math.min(parseInt(searchParams.get("limit") ?? "20", 10), 50);

    if (!query || query.length < 2) {
      return NextResponse.json({ results: [] });
    }

    const supabase = createServerClient();

    // ── 1. Local search with score join ─────────────────────
    const { data: localData, error } = (await supabase
      .from("entities")
      .select("id, name, type, image_url, country, start_year, external_ids, entity_scores(score_final)")
      .or(`name.ilike.%${query}%`)
      .order("name")
      .limit(limit)) as {
      data: Array<{
        id: string;
        name: string;
        type: string;
        image_url: string | null;
        country: string | null;
        start_year: number | null;
        external_ids: ExternalIds;
        entity_scores: { score_final: number } | null;
      }> | null;
      error: { message: string } | null;
    };

    if (error) throw error;

    const local = (localData ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      image_url: r.image_url,
      country: r.country,
      start_year: r.start_year,
      score_final: r.entity_scores?.score_final ?? 0,
      external_links: buildExternalLinks(r.external_ids),
      source: "local" as const,
    }));

    // ── 2. MusicBrainz fallback (if < 3 local results) ─────
    let external: ExternalResult[] = [];

    if (local.length < 3) {
      try {
        external = await searchMusicBrainz(query, limit - local.length);
        // Deduplicate: remove MB results that already exist locally
        const localNames = new Set(local.map((l) => l.name.toLowerCase()));
        external = external.filter(
          (e) => !localNames.has(e.name.toLowerCase()),
        );
      } catch {
        // Non-blocking — if MB search fails we still return local results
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

// ── MusicBrainz live search ─────────────────────────────────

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

function mbTypeMap(t: string): string {
  const lower = t.toLowerCase();
  if (lower === "group" || lower === "orchestra" || lower === "choir")
    return "group";
  if (lower === "person") return "person";
  return "artist";
}
