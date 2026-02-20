/**
 * Normalize Discogs API responses into our Supabase schema rows.
 *
 * Key differences from MusicBrainz normalizer:
 *  - Matching by external_ids.discogs first, then heuristic name match
 *  - Heuristic matches get lower confidence (0.6 vs 0.9)
 *  - Discogs "extraartists" carry rich role info (producer, engineer, mix, etc.)
 *  - Discogs artist IDs are numeric
 */

import { createServerClient } from "@/lib/supabase/server";
import type {
  EntityType,
  CreditRole,
  CreditSource,
  EntityRow,
  WorkRow,
} from "@/lib/supabase/types";
import type {
  DiscogsArtist,
  DiscogsRelease,
  DiscogsCredit,
} from "./discogs-api";

// ── Constants ───────────────────────────────────────────────

/** Confidence when matched by Discogs ID in external_ids */
const CONFIDENCE_ID_MATCH = 0.9;
/** Confidence when matched by heuristic name similarity */
const CONFIDENCE_HEURISTIC = 0.6;
/** Minimum normalized similarity for a heuristic name match */
const HEURISTIC_THRESHOLD = 0.85;

// ── Helpers ─────────────────────────────────────────────────

function normalizeForMatch(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s*\(\d+\)\s*$/, "") // strip Discogs disambiguation suffix e.g. "John Smith (2)"
    .replace(/[''`]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Simple Dice coefficient for two strings.
 * Returns 0-1 (1 = identical).
 */
function similarity(a: string, b: string): number {
  const na = normalizeForMatch(a);
  const nb = normalizeForMatch(b);
  if (na === nb) return 1;
  if (na.length < 2 || nb.length < 2) return 0;

  const bigrams = (s: string): Set<string> => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };

  const ba = bigrams(na);
  const bb = bigrams(nb);
  let inter = 0;
  for (const b of ba) if (bb.has(b)) inter++;
  return (2 * inter) / (ba.size + bb.size);
}

function discogsTypeToEntityType(artist: DiscogsArtist): EntityType {
  // Discogs doesn't have a clean "type" field; infer from members/groups
  if (artist.members && artist.members.length > 0) return "group";
  return "person";
}

function extractYear(dateStr?: string): number | null {
  if (!dateStr) return null;
  const y = parseInt(dateStr.slice(0, 4), 10);
  return isNaN(y) ? null : y;
}

// ── Entity resolution ───────────────────────────────────────

export interface ResolvedEntity {
  entity: EntityRow;
  matchType: "discogs_id" | "musicbrainz_id" | "heuristic" | "created";
  confidence: number;
}

/**
 * Resolve a Discogs artist to an entity in our DB.
 *
 * Resolution strategy (in order):
 *   1. Match by external_ids.discogs
 *   2. Match by name heuristic (>= 85% similarity)
 *   3. Create new entity
 *
 * Heuristic matches get lower confidence.
 */
export async function resolveDiscogsArtist(
  dcArtist: { id: number; name: string; anv?: string },
): Promise<ResolvedEntity> {
  const sb = createServerClient();

  // 1. Try exact match by Discogs ID
  const { data: byDiscogs } = (await sb
    .from("entities")
    .select("*")
    .filter("external_ids->>discogs", "eq", String(dcArtist.id))
    .maybeSingle()) as { data: EntityRow | null };

  if (byDiscogs) {
    return {
      entity: byDiscogs,
      matchType: "discogs_id",
      confidence: CONFIDENCE_ID_MATCH,
    };
  }

  // 2. Heuristic name match — search DB for similar names
  const searchName = dcArtist.anv || dcArtist.name;
  const normalizedSearch = normalizeForMatch(searchName);

  // Only attempt heuristic if name is reasonably long
  if (normalizedSearch.length >= 3) {
    const { data: candidates } = (await sb
      .from("entities")
      .select("*")
      .ilike("name", `%${normalizedSearch.slice(0, 20)}%`)
      .limit(20)) as { data: EntityRow[] | null };

    if (candidates && candidates.length > 0) {
      let bestMatch: EntityRow | null = null;
      let bestScore = 0;

      for (const c of candidates) {
        const score = similarity(searchName, c.name);
        // Also check aliases
        const aliasScores = (c.aliases as string[]).map((a) =>
          similarity(searchName, a),
        );
        const maxAlias = aliasScores.length > 0 ? Math.max(...aliasScores) : 0;
        const finalScore = Math.max(score, maxAlias);

        if (finalScore > bestScore) {
          bestScore = finalScore;
          bestMatch = c;
        }
      }

      if (bestMatch && bestScore >= HEURISTIC_THRESHOLD) {
        // Enrich: add discogs ID to external_ids
        const existingIds = bestMatch.external_ids ?? {};
        if (!existingIds.discogs) {
          await sb
            .from("entities")
            .update({
              external_ids: { ...existingIds, discogs: dcArtist.id },
            } as never)
            .eq("id", bestMatch.id);
          bestMatch.external_ids = {
            ...existingIds,
            discogs: dcArtist.id,
          };
        }

        return {
          entity: bestMatch,
          matchType: "heuristic",
          confidence: CONFIDENCE_HEURISTIC * bestScore, // scaled by similarity
        };
      }
    }
  }

  // 3. Create new entity
  const { data: created, error } = (await sb
    .from("entities")
    .insert({
      type: "person" as EntityType, // safe default; Discogs credits are usually persons
      name: dcArtist.anv || dcArtist.name,
      aliases: dcArtist.anv && dcArtist.anv !== dcArtist.name
        ? [dcArtist.name]
        : [],
      country: null,
      start_year: null,
      end_year: null,
      bio: null,
      external_ids: { discogs: dcArtist.id },
      image_url: null,
    } as never)
    .select("*")
    .single()) as { data: EntityRow; error: { message: string } | null };

  if (error) throw new Error(`Discogs entity insert failed: ${error.message}`);

  return {
    entity: created,
    matchType: "created",
    confidence: CONFIDENCE_ID_MATCH,
  };
}

/**
 * Upsert the primary Discogs artist (full profile data).
 */
export async function upsertDiscogsArtist(
  da: DiscogsArtist,
): Promise<EntityRow> {
  const sb = createServerClient();

  // Check if entity already exists by discogs ID
  const { data: existing } = (await sb
    .from("entities")
    .select("*")
    .filter("external_ids->>discogs", "eq", String(da.id))
    .maybeSingle()) as { data: EntityRow | null };

  const aliases = [
    ...(da.namevariations ?? []),
    ...(da.realname ? [da.realname] : []),
  ];
  const imageUrl =
    da.images?.find((i) => i.type === "primary")?.uri ??
    da.images?.[0]?.uri ??
    null;

  if (existing) {
    const mergedAliases = Array.from(
      new Set([...(existing.aliases as string[]), ...aliases]),
    );
    const existingIds = existing.external_ids ?? {};

    const { data: updated, error } = (await sb
      .from("entities")
      .update({
        aliases: mergedAliases,
        bio: da.profile ?? existing.bio,
        image_url: imageUrl ?? existing.image_url,
        external_ids: { ...existingIds, discogs: da.id },
      } as never)
      .eq("id", existing.id)
      .select("*")
      .single()) as { data: EntityRow; error: { message: string } | null };

    if (error) throw new Error(`Discogs entity update failed: ${error.message}`);
    return updated;
  }

  // Also try heuristic match before creating
  const resolved = await resolveDiscogsArtist({ id: da.id, name: da.name });
  if (resolved.matchType !== "created") {
    // Update existing match with Discogs profile data
    const existingIds = resolved.entity.external_ids ?? {};
    const mergedAliases = Array.from(
      new Set([...(resolved.entity.aliases as string[]), ...aliases]),
    );

    await sb
      .from("entities")
      .update({
        aliases: mergedAliases,
        bio: da.profile ?? resolved.entity.bio,
        image_url: imageUrl ?? resolved.entity.image_url,
        external_ids: { ...existingIds, discogs: da.id },
        type: discogsTypeToEntityType(da),
      } as never)
      .eq("id", resolved.entity.id);

    return { ...resolved.entity, external_ids: { ...existingIds, discogs: da.id } };
  }

  // resolved.matchType === "created" → entity was already inserted by resolveDiscogsArtist
  // Update it with richer profile data
  const ent = resolved.entity;
  await sb
    .from("entities")
    .update({
      type: discogsTypeToEntityType(da),
      aliases,
      bio: da.profile ?? null,
      image_url: imageUrl,
    } as never)
    .eq("id", ent.id);

  return { ...ent, type: discogsTypeToEntityType(da), bio: da.profile ?? null, image_url: imageUrl };
}

// ── Work upsert ─────────────────────────────────────────────

/**
 * Upsert a Discogs release as a Work (type=release).
 */
export async function upsertDiscogsRelease(
  release: DiscogsRelease,
): Promise<WorkRow> {
  const sb = createServerClient();

  const { data: existing } = (await sb
    .from("works")
    .select("*")
    .filter("external_ids->>discogs", "eq", String(release.id))
    .maybeSingle()) as { data: WorkRow | null };

  if (existing) return existing;

  // Also try matching by title + year as a fallback
  // (conservative: exact title + exact year only)
  if (release.year) {
    const { data: byTitle } = (await sb
      .from("works")
      .select("*")
      .eq("title", release.title)
      .gte("date", `${release.year}-01-01`)
      .lte("date", `${release.year}-12-31`)
      .maybeSingle()) as { data: WorkRow | null };

    if (byTitle) {
      // Enrich with discogs ID
      const existingIds = byTitle.external_ids ?? {};
      if (!existingIds.discogs) {
        await sb
          .from("works")
          .update({
            external_ids: { ...existingIds, discogs: release.id },
          } as never)
          .eq("id", byTitle.id);
      }
      return byTitle;
    }
  }

  const imageUrl =
    release.images?.find((i) => i.type === "primary")?.uri ??
    release.images?.[0]?.uri ??
    null;

  const { data: created, error } = (await sb
    .from("works")
    .insert({
      type: "release" as const,
      title: release.title,
      date: release.released ?? (release.year ? `${release.year}-01-01` : null),
      parent_id: null,
      external_ids: { discogs: release.id },
      image_url: imageUrl,
    } as never)
    .select("*")
    .single()) as { data: WorkRow; error: { message: string } | null };

  if (error)
    throw new Error(`Discogs work insert failed: ${error.message}`);
  return created;
}

// ── Credit role mapping ─────────────────────────────────────

/**
 * Map Discogs role string to our CreditRole enum.
 * Discogs roles are free-form text like "Producer", "Mixed By", "Engineer", etc.
 */
export function discogsRoleToCreditRole(discogsRole: string): CreditRole {
  const r = discogsRole.toLowerCase().trim();

  if (r.includes("produc")) return "producer";
  if (r.includes("executive producer")) return "executive_producer";
  if (r.includes("co-produc")) return "co_producer";
  if (r.includes("mixed") || r.includes("mixing") || r.includes("remix"))
    return "mixing";
  if (r.includes("master")) return "mastering";
  if (
    r.includes("written") ||
    r.includes("writer") ||
    r.includes("lyrics") ||
    r.includes("lyricist")
  )
    return "writer";
  if (r.includes("compos") || r.includes("music by")) return "composer";
  if (r.includes("arrang")) return "arranger";
  if (r.includes("vocal") || r.includes("singer") || r.includes("featuring"))
    return "vocalist";
  if (
    r.includes("guitar") ||
    r.includes("bass") ||
    r.includes("drum") ||
    r.includes("keyboard") ||
    r.includes("piano") ||
    r.includes("strings") ||
    r.includes("percussion") ||
    r.includes("synth")
  )
    return "instrumentalist";
  if (r.includes("feat")) return "featured";
  if (r.includes("engineer") || r.includes("recorded")) return "mixing"; // engineer → closest match

  return "performer";
}

/**
 * Insert a Discogs credit, with source = "discogs" and specified confidence.
 */
export async function insertDiscogsCredit(params: {
  workId: string;
  entityId: string;
  role: CreditRole;
  confidence: number;
  raw?: Record<string, unknown>;
}): Promise<void> {
  const sb = createServerClient();

  // Deduplicate
  const { data: existing } = await sb
    .from("credits")
    .select("id")
    .eq("work_id", params.workId)
    .eq("entity_id", params.entityId)
    .eq("role", params.role)
    .eq("source", "discogs" as CreditSource)
    .maybeSingle();

  if (existing) return;

  const { error } = await sb.from("credits").insert({
    work_id: params.workId,
    entity_id: params.entityId,
    role: params.role,
    source: "discogs" as CreditSource,
    confidence: params.confidence,
    raw: params.raw ?? {},
  } as never);

  if (error) throw new Error(`Discogs credit insert failed: ${error.message}`);
}
