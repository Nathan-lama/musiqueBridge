/**
 * POST /api/ingest-bg
 *
 * Background relation processing for an already-imported artist.
 * Called by the UI after /api/ingest-quick returns the entity.
 *
 * Returns 202 immediately and runs the work in a detached promise.
 * The work survives page reloads because it's not tied to the HTTP request.
 * Progress is tracked in-memory and polled via GET /api/ingest-bg/progress.
 *
 * Body: { "mbid": "<MBID>", "entityId": "<entity UUID>" }
 *
 * NO CAPS — fetches everything MusicBrainz has for the artist.
 */

import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import {
  fetchArtist,
  fetchAllArtistReleaseGroups,
  fetchReleaseGroup,
  fetchRecording,
  fetchRelease,
} from "@/lib/ingest/musicbrainz-api";
import {
  upsertEntityFromCredit,
  upsertReleaseGroup,
  upsertRecording,
  insertCredit,
  inferCreditRole,
  clearNormalizeCaches,
} from "@/lib/ingest/normalize";
import { buildEdgesForEntity, computeInitialScore } from "@/lib/ingest/build-edges";
import type { MBArtistCredit, MBRelation } from "@/lib/ingest/musicbrainz-api";
import {
  startProgress,
  updateProgress,
  finishProgress,
  failProgress,
} from "@/lib/ingest/progress";
import { computeAndStoreScores } from "@/lib/scoring";

// ── Detached background work ────────────────────────────────

/**
 * Process artist relations attached to a recording.
 * This discovers producers, mixers, engineers, etc. that are NOT
 * listed in artist-credit (which only includes performers).
 */
async function processRecordingRelations(
  relations: MBRelation[] | undefined,
  workId: string,
  discoveredEntityIds: Set<string>,
): Promise<number> {
  if (!relations || relations.length === 0) return 0;
  let credits = 0;
  for (const rel of relations) {
    // Only process artist relations
    if (rel["target-type"] !== "artist" || !rel.artist) continue;
    try {
      const creditEntity = await upsertEntityFromCredit(rel.artist);
      discoveredEntityIds.add(creditEntity.id);
      await insertCredit({
        workId,
        entityId: creditEntity.id,
        role: inferCreditRole(rel.type, rel.attributes),
        raw: {
          relation_type: rel.type,
          attributes: rel.attributes,
          musicbrainz_artist_id: rel.artist.id,
        },
      });
      credits++;
    } catch {
      // skip
    }
  }
  return credits;
}

async function runBackgroundIngest(mbid: string, entityId: string) {
  const t0 = Date.now();

  // Reset in-memory caches for this ingest run
  clearNormalizeCaches();

  let worksCreated = 0;
  let creditsCreated = 0;
  let edgesCreated = 0;
  const discoveredEntityIds = new Set<string>([entityId]);
  /** Track MB recording IDs we've already fully processed (with credits) */
  const processedRecordingIds = new Set<string>();
  /** Entities whose edges have already been built */
  const edgesBuiltFor = new Set<string>();

  // ── Helper: build edges for newly discovered entities ─────
  // Called periodically during ingestion so links appear live.
  async function flushEdges() {
    const pending = [...discoveredEntityIds].filter((id) => !edgesBuiltFor.has(id));
    if (pending.length === 0) return;
    for (const eid of pending) {
      try {
        edgesCreated += await buildEdgesForEntity(eid);
        await computeInitialScore(eid);
      } catch {
        // skip
      }
      edgesBuiltFor.add(eid);
    }
    updateProgress(entityId, { edges: edgesCreated });
  }

  // Fetch artist (should be cached from quick-ingest)
  const mbArtist = await fetchArtist(mbid);

  // Start progress tracking
  startProgress(entityId, mbArtist.name);

  // Classify relations upfront
  const recordingRels = mbArtist.relations?.filter(
    (r) => r["target-type"] === "recording" && r.recording,
  ) ?? [];
  const rgRels = mbArtist.relations?.filter(
    (r) => r["target-type"] === "release_group" && r["release_group"],
  ) ?? [];

  console.log(
    `[ingest-bg] ${mbArtist.name}: ${recordingRels.length} recording-rels, ${rgRels.length} rg-rels`,
  );

  // ── Step 1: Recording relations (DB upsert only — fast, no API) ──
  const totalRecRels = recordingRels.length;
  updateProgress(entityId, { step: `Crédits recordings (0/${totalRecRels})…` });

  let recIdx = 0;
  for (const rel of recordingRels) {
    try {
      const rec = rel.recording!;
      const workRow = await upsertRecording({
        id: rec.id,
        title: rec.title,
        length: rec.length,
      });
      worksCreated++;

      await insertCredit({
        workId: workRow.id,
        entityId,
        role: inferCreditRole(rel.type, rel.attributes),
        raw: {
          relation_type: rel.type,
          attributes: rel.attributes,
          musicbrainz_recording_id: rec.id,
        },
      });
      creditsCreated++;
    } catch {
      // skip
    }
    recIdx++;
    if (recIdx % 40 === 0) {
      updateProgress(entityId, {
        step: `Crédits recordings (${recIdx}/${totalRecRels})…`,
        works: worksCreated,
        credits: creditsCreated,
      });
    }
  }

  // ── Step 2: Release-group relations (API fetch — ~1.1s each) ──
  updateProgress(entityId, {
    step: `Relations release-groups (0/${rgRels.length})…`,
    works: worksCreated,
    credits: creditsCreated,
  });
  let rgIdx = 0;
  for (const rel of rgRels) {
    try {
      const rgRef = rel["release_group"]!;
      const fullRg = await fetchReleaseGroup(rgRef.id);
      const workRow = await upsertReleaseGroup(fullRg);
      worksCreated++;

      await insertCredit({
        workId: workRow.id,
        entityId,
        role: inferCreditRole(rel.type, rel.attributes),
      });
      creditsCreated++;

      if (fullRg["artist-credit"]) {
        for (const ac of fullRg["artist-credit"] as MBArtistCredit[]) {
          try {
            const creditEntity = await upsertEntityFromCredit(ac.artist);
            discoveredEntityIds.add(creditEntity.id);
            await insertCredit({
              workId: workRow.id,
              entityId: creditEntity.id,
              role: inferCreditRole(),
            });
            creditsCreated++;
          } catch {
            // skip
          }
        }
      }
    } catch {
      // skip
    }
    rgIdx++;
    if (rgIdx % 3 === 0 || rgIdx === rgRels.length) {
      updateProgress(entityId, {
        step: `Relations release-groups (${rgIdx}/${rgRels.length})…`,
        works: worksCreated,
        credits: creditsCreated,
        discovered: discoveredEntityIds.size,
      });
    }
  }

  // Build edges for entities discovered so far (after Step 2)
  await flushEdges();

  // ── Step 3: Fetch ALL release-groups (paginated) + deep-crawl tracklists ──
  // Combined: fetch RGs, upsert, then crawl tracklists in the same pass.
  // This avoids re-fetching release-groups twice and discovers artists from tracklists FIRST.
  updateProgress(entityId, {
    step: "Récupération discographie complète…",
    works: worksCreated,
    credits: creditsCreated,
  });
  const releaseGroups = await fetchAllArtistReleaseGroups(mbid);
  console.log(`[ingest-bg] ${mbArtist.name}: ${releaseGroups.length} release-groups total`);

  // Phase 3a: Upsert all release-groups + their artist-credits (DB only — fast)
  let rgProcessed = 0;
  for (const rg of releaseGroups) {
    try {
      const workRow = await upsertReleaseGroup(rg);
      worksCreated++;

      if (rg["artist-credit"]) {
        for (const ac of rg["artist-credit"] as MBArtistCredit[]) {
          try {
            const creditEntity = await upsertEntityFromCredit(ac.artist);
            discoveredEntityIds.add(creditEntity.id);
            await insertCredit({
              workId: workRow.id,
              entityId: creditEntity.id,
              role: inferCreditRole(),
            });
            creditsCreated++;
          } catch {
            // skip
          }
        }
      }
    } catch {
      // skip
    }
    rgProcessed++;
    if (rgProcessed % 20 === 0) {
      updateProgress(entityId, {
        step: `Discographie (${rgProcessed}/${releaseGroups.length})…`,
        works: worksCreated,
        credits: creditsCreated,
        discovered: discoveredEntityIds.size,
      });
    }
  }

  // Phase 3b: Deep-crawl album tracklists (API calls — ~1.1s each for RG + release)
  // Prioritize albums, newest first
  const albumRGs = [...releaseGroups]
    .filter((rg) => rg["primary-type"] === "Album")
    .sort((a, b) => (b["first-release-date"] ?? "").localeCompare(a["first-release-date"] ?? ""));

  updateProgress(entityId, {
    step: `Identification albums + tracklists (0/${albumRGs.length})…`,
    works: worksCreated,
    credits: creditsCreated,
  });

  let albumIdx = 0;
  for (const rg of albumRGs) {
    try {
      const fullRg = await fetchReleaseGroup(rg.id);
      if (!fullRg?.releases || fullRg.releases.length === 0) { albumIdx++; continue; }

      const official = fullRg.releases.find((r) => r.status === "Official") ?? fullRg.releases[0];
      if (!official) { albumIdx++; continue; }

      const release = await fetchRelease(official.id);

      // Find the parent work (release-group) for linking recordings
      const rgId = release["release-group"]?.id;
      let parentWorkId: string | undefined;
      if (rgId) {
        const sb = createServerClient();
        const { data: parentWork } = await sb
          .from("works")
          .select("id")
          .filter("external_ids->>musicbrainz", "eq", rgId)
          .maybeSingle() as { data: { id: string } | null };
        parentWorkId = parentWork?.id;
      }

      for (const medium of release.media ?? []) {
        for (const track of medium.tracks ?? []) {
          try {
            const recRow = await upsertRecording(
              {
                id: track.recording.id,
                title: track.recording.title ?? track.title,
                length: track.recording.length ?? track.length,
                "artist-credit": track["artist-credit"] ?? track.recording["artist-credit"],
              },
              parentWorkId,
            );
            worksCreated++;
            // Mark this recording as fully processed (has credits from tracklist)
            processedRecordingIds.add(track.recording.id);

            // Process performer credits (artist-credit = names on the track)
            const trackCredits = track["artist-credit"] ?? track.recording["artist-credit"] ?? [];
            for (const ac of trackCredits as MBArtistCredit[]) {
              try {
                const creditEntity = await upsertEntityFromCredit(ac.artist);
                discoveredEntityIds.add(creditEntity.id);
                await insertCredit({
                  workId: recRow.id,
                  entityId: creditEntity.id,
                  role: inferCreditRole(),
                });
                creditsCreated++;
              } catch {
                // skip
              }
            }

            // Process recording relations (producers, mixers, engineers, etc.)
            const recRelations = track.recording.relations;
            creditsCreated += await processRecordingRelations(
              recRelations,
              recRow.id,
              discoveredEntityIds,
            );
          } catch {
            // skip
          }
        }
      }
    } catch {
      // skip
    }
    albumIdx++;
    if (albumIdx % 2 === 0 || albumIdx === albumRGs.length) {
      updateProgress(entityId, {
        step: `Tracklists albums (${albumIdx}/${albumRGs.length})…`,
        works: worksCreated,
        credits: creditsCreated,
        discovered: discoveredEntityIds.size,
      });
    }
    // Build edges every 5 albums so links appear incrementally
    if (albumIdx % 5 === 0) {
      await flushEdges();
    }
  }

  // Flush edges after all tracklists
  await flushEdges();

  // ── Step 4: Fetch remaining recordings for artist discovery ──
  // Only fetch recordings NOT already processed via tracklist crawl.
  // Deduplicate by MB recording ID to avoid redundant API calls.
  const unseenRecRels = recordingRels.filter(
    (rel) => !processedRecordingIds.has(rel.recording!.id),
  );
  // Also deduplicate — multiple relations can point to the same recording
  const uniqueRecIds = new Set<string>();
  const dedupedRecRels = unseenRecRels.filter((rel) => {
    const rid = rel.recording!.id;
    if (uniqueRecIds.has(rid)) return false;
    uniqueRecIds.add(rid);
    return true;
  });

  console.log(
    `[ingest-bg] Recording discovery: ${recordingRels.length} total → ${dedupedRecRels.length} remaining (${processedRecordingIds.size} already from tracklists, ${recordingRels.length - unseenRecRels.length - (unseenRecRels.length - dedupedRecRels.length)} duplicates skipped)`,
  );

  updateProgress(entityId, {
    step: `Découverte artistes via recordings (0/${dedupedRecRels.length})…`,
    works: worksCreated,
    credits: creditsCreated,
  });
  let discIdx = 0;
  for (const rel of dedupedRecRels) {
    try {
      const fullRec = await fetchRecording(rel.recording!.id);
      const workRow = await upsertRecording(fullRec);
      processedRecordingIds.add(fullRec.id);

      // Process performer credits (artist-credit)
      if (fullRec["artist-credit"]) {
        for (const ac of fullRec["artist-credit"] as MBArtistCredit[]) {
          try {
            const creditEntity = await upsertEntityFromCredit(ac.artist);
            discoveredEntityIds.add(creditEntity.id);
            await insertCredit({
              workId: workRow.id,
              entityId: creditEntity.id,
              role: inferCreditRole(),
            });
            creditsCreated++;
          } catch {
            // skip
          }
        }
      }

      // Process recording relations (producers, mixers, engineers, etc.)
      creditsCreated += await processRecordingRelations(
        fullRec.relations,
        workRow.id,
        discoveredEntityIds,
      );
    } catch {
      // skip
    }
    discIdx++;
    if (discIdx % 10 === 0 || discIdx === dedupedRecRels.length) {
      updateProgress(entityId, {
        step: `Découverte artistes via recordings (${discIdx}/${dedupedRecRels.length})…`,
        credits: creditsCreated,
        discovered: discoveredEntityIds.size,
      });
    }
    // Build edges every 20 recording discoveries
    if (discIdx % 20 === 0) {
      await flushEdges();
    }
  }

  // ── Step 5: Final edge flush ──
  // Build edges for any remaining entities not yet processed
  updateProgress(entityId, {
    step: `Finalisation des liens…`,
    works: worksCreated,
    credits: creditsCreated,
    discovered: discoveredEntityIds.size,
  });
  await flushEdges();

  // ── Step 6: Full scoring pass ──
  updateProgress(entityId, {
    step: "Calcul des scores…",
    edges: edgesCreated,
  });
  try {
    await computeAndStoreScores(undefined, false);
  } catch (scoreErr) {
    console.warn("[ingest-bg] Scoring failed (non-fatal):", scoreErr);
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `[ingest-bg] ${mbArtist.name} done: ${worksCreated} works, ${creditsCreated} credits, ${edgesCreated} edges, ${discoveredEntityIds.size} entities in ${elapsed}s`,
  );

  // Mark progress as done
  updateProgress(entityId, {
    edges: edgesCreated,
    works: worksCreated,
    credits: creditsCreated,
    discovered: discoveredEntityIds.size,
  });
  finishProgress(entityId);
}

// ── HTTP handler — returns immediately ──────────────────────

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { mbid, entityId } = body ?? {};

    if (!mbid || !entityId) {
      return NextResponse.json(
        { error: "Missing 'mbid' or 'entityId'." },
        { status: 400 },
      );
    }

    // Fire the work in a detached promise — NOT awaited.
    // This keeps running even if the client disconnects (page reload).
    runBackgroundIngest(mbid, entityId).catch((err) => {
      console.error("[ingest-bg] Background work failed:", err);
      failProgress(entityId, err instanceof Error ? err.message : "Unknown error");
    });

    // Return immediately with 202 Accepted
    return NextResponse.json({ ok: true, status: "started" }, { status: 202 });
  } catch (err) {
    console.error("[api/ingest-bg]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to start background ingest" },
      { status: 500 },
    );
  }
}
