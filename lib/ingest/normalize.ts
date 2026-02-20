/**
 * Normalize MusicBrainz API responses into our Supabase schema rows.
 *
 * Handles:
 *  - Artist → Entity (upsert via external_ids.musicbrainz)
 *  - Release-group → Work (type=release)
 *  - Recording → Work (type=recording)
 *  - Artist-credits → Credit rows
 */

import { createServerClient } from "@/lib/supabase/server";
import type {
  EntityType,
  CreditRole,
  EntityRow,
  WorkRow,
} from "@/lib/supabase/types";
import type {
  MBArtist,
  MBArtistCredit,
  MBReleaseGroup,
  MBRecording,
} from "./musicbrainz-api";

// ── Type mapping ────────────────────────────────────────────

function mbTypeToEntityType(mbType?: string): EntityType {
  if (!mbType) return "person";
  const t = mbType.toLowerCase();
  if (t === "group" || t === "orchestra" || t === "choir") return "group";
  if (t === "person") return "person";
  return "artist";
}

function extractYear(dateStr?: string): number | null {
  if (!dateStr) return null;
  const y = parseInt(dateStr.slice(0, 4), 10);
  return isNaN(y) ? null : y;
}

/**
 * Normalize a partial date string into a full ISO date.
 * MusicBrainz returns dates as "1985", "1985-03", or "1985-03-15".
 * Postgres DATE columns need at least YYYY-MM-DD.
 */
function normalizeDate(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  if (!trimmed) return null;
  // Already full date
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  // Year + month
  if (/^\d{4}-\d{2}$/.test(trimmed)) return `${trimmed}-01`;
  // Year only
  if (/^\d{4}$/.test(trimmed)) return `${trimmed}-01-01`;
  return null;
}

// ── In-memory caches for a single ingest run ───────────────
// These avoid redundant DB SELECTs when the same entity/work is encountered
// hundreds of times during a pipeline run.

const entityCacheByMbid = new Map<string, EntityRow>();
const workCacheByMbid = new Map<string, WorkRow>();
const creditDedup = new Set<string>(); // "workId|entityId|role"

/** Clear all in-memory caches. Call at the start of each ingest. */
export function clearNormalizeCaches(): void {
  entityCacheByMbid.clear();
  workCacheByMbid.clear();
  creditDedup.clear();
}

// ── Entity upsert ───────────────────────────────────────────

/**
 * Upsert an entity by MusicBrainz ID.
 * Returns the entity row (existing or newly created).
 */
export async function upsertEntityFromMB(mb: MBArtist): Promise<EntityRow> {
  // Fast path: in-memory cache
  const cached = entityCacheByMbid.get(mb.id);
  if (cached) return cached;

  const sb = createServerClient();

  // Check if entity already exists by external_ids ->> 'musicbrainz'
  const { data: existing } = (await sb
    .from("entities")
    .select("*")
    .filter("external_ids->>musicbrainz", "eq", mb.id)
    .maybeSingle()) as { data: EntityRow | null };

  const aliases = (mb.aliases ?? []).map((a) => a.name);

  if (existing) {
    // Merge aliases (deduplicate)
    const mergedAliases = Array.from(
      new Set([...(existing.aliases as string[]), ...aliases]),
    );

    const { data: updated, error } = (await sb
      .from("entities")
      .update({
        name: mb.name,
        aliases: mergedAliases,
        country: mb.country ?? existing.country,
        start_year: extractYear(mb["life-span"]?.begin) ?? existing.start_year,
        end_year: extractYear(mb["life-span"]?.end) ?? existing.end_year,
      } as never)
      .eq("id", existing.id)
      .select("*")
      .single()) as { data: EntityRow; error: { message: string } | null };

    if (error) throw new Error(`Entity update failed: ${error.message}`);
    entityCacheByMbid.set(mb.id, updated);
    return updated;
  }

  // Insert new entity
  const { data: created, error } = (await sb
    .from("entities")
    .insert({
      type: mbTypeToEntityType(mb.type),
      name: mb.name,
      aliases,
      country: mb.country ?? null,
      start_year: extractYear(mb["life-span"]?.begin),
      end_year: extractYear(mb["life-span"]?.end),
      bio: mb.disambiguation ?? null,
      external_ids: { musicbrainz: mb.id },
      image_url: null,
    } as never)
    .select("*")
    .single()) as { data: EntityRow; error: { message: string } | null };

  if (error) throw new Error(`Entity insert failed: ${error.message}`);
  entityCacheByMbid.set(mb.id, created);
  return created;
}

/**
 * Upsert a minimal entity from an artist-credit (no full MB artist data).
 */
export async function upsertEntityFromCredit(
  ac: MBArtistCredit["artist"],
): Promise<EntityRow> {
  // Fast path: in-memory cache
  const cached = entityCacheByMbid.get(ac.id);
  if (cached) return cached;

  const sb = createServerClient();

  const { data: existing } = (await sb
    .from("entities")
    .select("*")
    .filter("external_ids->>musicbrainz", "eq", ac.id)
    .maybeSingle()) as { data: EntityRow | null };

  if (existing) {
    entityCacheByMbid.set(ac.id, existing);
    return existing;
  }

  const { data: created, error } = (await sb
    .from("entities")
    .insert({
      type: mbTypeToEntityType(ac.type),
      name: ac.name,
      aliases: [],
      country: null,
      start_year: null,
      end_year: null,
      bio: ac.disambiguation ?? null,
      external_ids: { musicbrainz: ac.id },
      image_url: null,
    } as never)
    .select("*")
    .single()) as { data: EntityRow; error: { message: string } | null };

  if (error) throw new Error(`Credit entity insert failed: ${error.message}`);
  entityCacheByMbid.set(ac.id, created);
  return created;
}

// ── Work upsert ─────────────────────────────────────────────

/**
 * Upsert a release-group as a Work (type=release).
 */
export async function upsertReleaseGroup(
  rg: MBReleaseGroup,
): Promise<WorkRow> {
  // Fast path: in-memory cache
  const cached = workCacheByMbid.get(rg.id);
  if (cached) return cached;

  const sb = createServerClient();

  const { data: existing } = (await sb
    .from("works")
    .select("*")
    .filter("external_ids->>musicbrainz", "eq", rg.id)
    .maybeSingle()) as { data: WorkRow | null };

  if (existing) {
    workCacheByMbid.set(rg.id, existing);
    return existing;
  }

  const { data: created, error } = (await sb
    .from("works")
    .insert({
      type: "release",
      title: rg.title,
      date: normalizeDate(rg["first-release-date"]),
      parent_id: null,
      external_ids: { musicbrainz: rg.id },
      image_url: null,
    } as never)
    .select("*")
    .single()) as { data: WorkRow; error: { message: string } | null };

  if (error) throw new Error(`Work (release-group) insert failed: ${error.message}`);
  workCacheByMbid.set(rg.id, created);
  return created;
}

/**
 * Upsert a recording as a Work (type=recording).
 */
export async function upsertRecording(
  rec: MBRecording,
  parentWorkId?: string,
): Promise<WorkRow> {
  // Fast path: in-memory cache
  const cached = workCacheByMbid.get(rec.id);
  if (cached) {
    // Still update parent if needed
    if (parentWorkId && !cached.parent_id) {
      const sb = createServerClient();
      await sb
        .from("works")
        .update({ parent_id: parentWorkId } as never)
        .eq("id", cached.id);
      cached.parent_id = parentWorkId;
    }
    return cached;
  }

  const sb = createServerClient();

  const { data: existing } = (await sb
    .from("works")
    .select("*")
    .filter("external_ids->>musicbrainz", "eq", rec.id)
    .maybeSingle()) as { data: WorkRow | null };

  if (existing) {
    // If we now know the parent and the existing row doesn't have one, update it
    if (parentWorkId && !existing.parent_id) {
      await sb
        .from("works")
        .update({ parent_id: parentWorkId } as never)
        .eq("id", existing.id);
      existing.parent_id = parentWorkId;
    }
    workCacheByMbid.set(rec.id, existing);
    return existing;
  }

  const { data: created, error } = (await sb
    .from("works")
    .insert({
      type: "recording",
      title: rec.title,
      date: normalizeDate(rec["first-release-date"]),
      parent_id: parentWorkId ?? null,
      external_ids: { musicbrainz: rec.id },
      image_url: null,
    } as never)
    .select("*")
    .single()) as { data: WorkRow; error: { message: string } | null };

  if (error) throw new Error(`Work (recording) insert failed: ${error.message}`);
  workCacheByMbid.set(rec.id, created);
  return created;
}

// ── Credit upsert ───────────────────────────────────────────

/**
 * Infer credit role from MusicBrainz relation type / attribute.
 */
export function inferCreditRole(
  relationType?: string,
  attributes: string[] = [],
): CreditRole {
  const t = (relationType ?? "").toLowerCase();
  const attrs = attributes.map((a) => a.toLowerCase());

  if (t.includes("produc")) return "producer";
  if (t.includes("mix")) return "mixing";
  if (t.includes("master")) return "mastering";
  if (t.includes("compos") || t.includes("writer") || t.includes("lyric"))
    return "writer";
  if (t.includes("arrang")) return "arranger";
  if (t.includes("vocal") || attrs.includes("vocal")) return "vocalist";
  if (t.includes("instrument") || attrs.includes("instrument"))
    return "instrumentalist";
  if (t.includes("feat")) return "featured";

  // Default for artist-credit entries (performer on the track)
  return "performer";
}

/**
 * Insert a credit row (no upsert — duplicates are fine, each source
 * contributes its own credit entry).
 */
export async function insertCredit(params: {
  workId: string;
  entityId: string;
  role: CreditRole;
  raw?: Record<string, unknown>;
}): Promise<void> {
  // Fast path: in-memory dedup
  const key = `${params.workId}|${params.entityId}|${params.role}`;
  if (creditDedup.has(key)) return;
  creditDedup.add(key);

  const sb = createServerClient();

  // Check for existing credit to avoid exact duplicates (pre-existing in DB)
  const { data: existing } = await sb
    .from("credits")
    .select("id")
    .eq("work_id", params.workId)
    .eq("entity_id", params.entityId)
    .eq("role", params.role)
    .eq("source", "musicbrainz")
    .maybeSingle();

  if (existing) return;

  const { error } = await sb.from("credits").insert({
    work_id: params.workId,
    entity_id: params.entityId,
    role: params.role,
    source: "musicbrainz",
    confidence: 0.9,
    raw: params.raw ?? {},
  } as never);

  if (error) throw new Error(`Credit insert failed: ${error.message}`);
}
