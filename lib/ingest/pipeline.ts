/**
 * Main MusicBrainz ingestion pipeline.
 *
 * ingest_musicbrainz(seed_mbid):
 *   1. Fetch seed artist + relationships
 *   2. Walk 1 hop: fetch related artists
 *   3. For each artist: fetch release-groups + recordings
 *   4. Normalize → upsert entities, works, credits
 *   5. Build edges with structured evidence
 *   6. Compute initial scores
 *
 * Rate-limited to ~1 req/sec via musicbrainz-api.ts.
 */

import {
  fetchArtist,
  fetchAllArtistReleaseGroups,
  fetchAllArtistRecordings,
  fetchReleaseGroup,
  fetchRecording,
  type MBArtist,
  type MBArtistCredit,
  type MBReleaseGroup,
  type MBRecording,
} from "./musicbrainz-api";
import {
  upsertEntityFromMB,
  upsertEntityFromCredit,
  upsertReleaseGroup,
  upsertRecording,
  insertCredit,
  inferCreditRole,
  clearNormalizeCaches,
} from "./normalize";
import { buildEdgesForEntity, computeInitialScore } from "./build-edges";
import type { EntityRow } from "@/lib/supabase/types";

// ── Pipeline result ─────────────────────────────────────────

export interface IngestResult {
  seedEntity: { id: string; name: string };
  entitiesCreated: number;
  worksCreated: number;
  creditsCreated: number;
  edgesCreated: number;
  relatedArtists: string[];
  errors: string[];
  durationMs: number;
}

// ── Main pipeline ───────────────────────────────────────────

export async function ingestMusicbrainz(
  seedMbid: string,
): Promise<IngestResult> {
  const start = Date.now();
  clearNormalizeCaches();
  const result: IngestResult = {
    seedEntity: { id: "", name: "" },
    entitiesCreated: 0,
    worksCreated: 0,
    creditsCreated: 0,
    edgesCreated: 0,
    relatedArtists: [],
    errors: [],
    durationMs: 0,
  };

  const processedEntities = new Set<string>(); // track entity UUIDs we've fully processed
  const allEntityIds: string[] = [];

  try {
    // ── Step 1: Fetch + upsert seed artist ──────────────────
    console.log(`[ingest] Fetching seed artist ${seedMbid}...`);
    const mbArtist = await fetchArtist(seedMbid);
    const seedEntity = await upsertEntityFromMB(mbArtist);
    result.seedEntity = { id: seedEntity.id, name: seedEntity.name };
    result.entitiesCreated++;
    allEntityIds.push(seedEntity.id);

    // ── Step 1.5: Process recording/release-group relations ──
    // Captures producer/engineer/mixer credits on other artists' works.
    console.log(`[ingest] Processing artist relations for credits...`);
    await processArtistRelations(mbArtist, seedEntity.id, result, allEntityIds);

    // ── Step 2: Collect related artists from MB relations ───
    const relatedMbids = extractRelatedArtistMbids(mbArtist);
    console.log(
      `[ingest] Found ${relatedMbids.length} related artists, processing all...`,
    );

    const artistsToProcess: Array<{
      mbid: string;
      entity: EntityRow;
    }> = [{ mbid: seedMbid, entity: seedEntity }];

    // Fetch + upsert related artists (1 hop) — no limit
    for (const relMbid of relatedMbids) {
      try {
        const relMbArtist = await fetchArtist(relMbid);
        const relEntity = await upsertEntityFromMB(relMbArtist);
        result.entitiesCreated++;
        result.relatedArtists.push(relEntity.name);
        artistsToProcess.push({ mbid: relMbid, entity: relEntity });
        allEntityIds.push(relEntity.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`Related artist ${relMbid}: ${msg}`);
      }
    }

    // ── Step 3: For each artist, fetch works + credits ──────
    for (const { mbid, entity } of artistsToProcess) {
      if (processedEntities.has(entity.id)) continue;
      processedEntities.add(entity.id);

      try {
        // Fetch all release-groups (paginated)
        const releaseGroups = await fetchAllArtistReleaseGroups(mbid);

        console.log(
          `[ingest] ${entity.name}: ${releaseGroups.length} release-groups`,
        );

        for (const rg of releaseGroups) {
          const workRow = await upsertReleaseGroup(rg);
          result.worksCreated++;

          // Insert credits from artist-credit
          if (rg["artist-credit"]) {
            const discovered = await processArtistCredits(
              rg["artist-credit"],
              workRow.id,
              result,
            );
            for (const eid of discovered) {
              if (!allEntityIds.includes(eid)) allEntityIds.push(eid);
            }
          }
        }

        // Fetch all recordings (paginated)
        const recordings = await fetchAllArtistRecordings(mbid);

        console.log(
          `[ingest] ${entity.name}: ${recordings.length} recordings`,
        );

        for (const rec of recordings) {
          const workRow = await upsertRecording(rec);
          result.worksCreated++;

          if (rec["artist-credit"]) {
            const discovered = await processArtistCredits(
              rec["artist-credit"],
              workRow.id,
              result,
            );
            for (const eid of discovered) {
              if (!allEntityIds.includes(eid)) allEntityIds.push(eid);
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`Works for ${entity.name}: ${msg}`);
      }
    }

    // ── Step 4: Build edges ─────────────────────────────────
    console.log(`[ingest] Building edges for ${allEntityIds.length} entities...`);
    for (const eid of allEntityIds) {
      try {
        const edges = await buildEdgesForEntity(eid);
        result.edgesCreated += edges;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`Edges for ${eid}: ${msg}`);
      }
    }

    // ── Step 5: Compute initial scores ──────────────────────
    console.log(`[ingest] Computing scores for ${allEntityIds.length} entities...`);
    for (const eid of allEntityIds) {
      try {
        await computeInitialScore(eid);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`Score for ${eid}: ${msg}`);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    result.errors.push(`Pipeline fatal: ${msg}`);
  }

  result.durationMs = Date.now() - start;
  console.log(
    `[ingest] Done in ${result.durationMs}ms — ` +
      `${result.entitiesCreated} entities, ${result.worksCreated} works, ` +
      `${result.creditsCreated} credits, ${result.edgesCreated} edges, ` +
      `${result.errors.length} errors`,
  );

  return result;
}

// ── Helpers ─────────────────────────────────────────────────

/**
 * Process artist relations (recording-rels, release-group-rels) to capture
 * producer/engineer/mixer credits on OTHER artists' works.
 *
 * This is essential for behind-the-scenes artists like producers (Mike Dean,
 * Rick Rubin, etc.) whose work mainly appears as relations to recordings and
 * release-groups rather than as primary artist credits.
 */
async function processArtistRelations(
  mbArtist: MBArtist,
  seedEntityId: string,
  result: IngestResult,
  allEntityIds: string[],
): Promise<void> {
  if (!mbArtist.relations) return;

  const recordingRels = mbArtist.relations.filter(
    (r) => r["target-type"] === "recording" && r.recording,
  );
  const rgRels = mbArtist.relations.filter(
    (r) => r["target-type"] === "release_group" && r["release_group"],
  );

  console.log(
    `[ingest] Relations: ${recordingRels.length} recording-rels, ${rgRels.length} release-group-rels`,
  );

  // ── Process recording relations (producer/mixer/etc) ──────
  // These are credits on OTHER artists' recordings.
  for (const rel of recordingRels) {
    try {
      const rec = rel.recording!;
      const workRow = await upsertRecording({
        id: rec.id,
        title: rec.title,
        length: rec.length,
      });
      result.worksCreated++;

      await insertCredit({
        workId: workRow.id,
        entityId: seedEntityId,
        role: inferCreditRole(rel.type, rel.attributes),
        raw: {
          relation_type: rel.type,
          attributes: rel.attributes,
          musicbrainz_recording_id: rec.id,
        },
      });
      result.creditsCreated++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.errors.push(`Recording rel ${rel.recording?.id}: ${msg}`);
    }
  }

  // ── Process release-group relations (album-level credits) ─
  // Fetch each full release-group to get artist-credits (discover primary artists).
  for (const rel of rgRels) {
    try {
      const rgRef = rel["release_group"]!;
      const fullRg = await fetchReleaseGroup(rgRef.id);
      const workRow = await upsertReleaseGroup(fullRg);
      result.worksCreated++;

      // Credit the seed artist with their relation role
      await insertCredit({
        workId: workRow.id,
        entityId: seedEntityId,
        role: inferCreditRole(rel.type, rel.attributes),
        raw: {
          relation_type: rel.type,
          attributes: rel.attributes,
          musicbrainz_rg_id: rgRef.id,
        },
      });
      result.creditsCreated++;

      // Process artist-credits → discover primary artists like Kanye, Travis, etc.
      if (fullRg["artist-credit"]) {
        const discovered = await processArtistCredits(fullRg["artist-credit"], workRow.id, result);
        for (const eid of discovered) {
          if (!allEntityIds.includes(eid)) allEntityIds.push(eid);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.errors.push(`RG rel ${rel["release_group"]?.id}: ${msg}`);
    }
  }

  // ── Fetch a batch of recordings to discover primary artists ─
  // For recording-rels we only have {id, title} — fetch full recording
  // with artist-credits to find out WHO the track belongs to.
  console.log(
    `[ingest] Fetching ${recordingRels.length} recordings for artist discovery...`,
  );

  for (const rel of recordingRels) {
    try {
      const fullRec = await fetchRecording(rel.recording!.id);
      if (fullRec["artist-credit"]) {
        const workRow = await upsertRecording(fullRec);
        const discovered = await processArtistCredits(fullRec["artist-credit"], workRow.id, result);
        for (const eid of discovered) {
          if (!allEntityIds.includes(eid)) allEntityIds.push(eid);
        }

        // Track discovered artists for edge building (secondary pass)
        for (const ac of fullRec["artist-credit"]) {
          try {
            const entity = await upsertEntityFromCredit(ac.artist);
            if (!allEntityIds.includes(entity.id)) {
              allEntityIds.push(entity.id);
              result.entitiesCreated++;
            }
          } catch {
            // skip individual entity errors
          }
        }
      }
    } catch {
      // skip individual recording fetch errors silently
    }
  }
}

/**
 * Extract unique artist MBIDs from MB artist relations.
 */
function extractRelatedArtistMbids(mbArtist: MBArtist): string[] {
  if (!mbArtist.relations) return [];

  const mbids = new Set<string>();

  for (const rel of mbArtist.relations) {
    if (rel["target-type"] === "artist" && rel.artist?.id) {
      if (rel.artist.id !== mbArtist.id) {
        mbids.add(rel.artist.id);
      }
    }
  }

  return [...mbids];
}

/**
 * Process artist-credits array from a release-group or recording.
 * Upserts entities from credits and creates credit rows.
 * Returns the entity IDs of all discovered/upserted entities.
 */
async function processArtistCredits(
  artistCredits: MBArtistCredit[],
  workId: string,
  result: IngestResult,
): Promise<string[]> {
  const entityIds: string[] = [];
  for (const ac of artistCredits) {
    try {
      const entity = await upsertEntityFromCredit(ac.artist);
      entityIds.push(entity.id);

      await insertCredit({
        workId,
        entityId: entity.id,
        role: inferCreditRole(), // performer by default for artist-credits
        raw: {
          musicbrainz_artist_id: ac.artist.id,
          credit_name: ac.name,
          joinphrase: ac.joinphrase,
        },
      });

      result.creditsCreated++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.errors.push(`Credit ${ac.artist.name}: ${msg}`);
    }
  }
  return entityIds;
}
