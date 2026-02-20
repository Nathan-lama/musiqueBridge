/**
 * POST /api/ingest-bg
 *
 * Background relation processing for an already-imported artist.
 * Called by the UI after /api/ingest-quick returns the entity.
 * Processes recording-rels, release-group-rels, release-groups, and edges.
 *
 * Body: { "mbid": "<MBID>", "entityId": "<entity UUID>" }
 *
 * Caps:
 *   - 150 recording-rels (DB upsert only, no API fetch)
 *   - 10 recording fetches (for artist discovery)
 *   - 5 release-group-rel fetches
 *   - 25 release-groups
 */

import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import {
  fetchArtist,
  fetchArtistReleaseGroups,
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
} from "@/lib/ingest/normalize";
import { buildEdgesForEntity, computeInitialScore } from "@/lib/ingest/build-edges";
import type { MBArtistCredit } from "@/lib/ingest/musicbrainz-api";
import {
  startProgress,
  updateProgress,
  finishProgress,
  failProgress,
} from "@/lib/ingest/progress";

/** Max recording-rels to process (DB-only, no API calls — fast) */
const MAX_RECORDING_RELS = 150;
/** Max individual recording fetches (each = 1.1s due to rate limit) */
const MAX_RECORDING_FETCHES = 10;
/** Max release-group-rel fetches */
const MAX_RG_REL_FETCHES = 5;
/** Max release-groups to fetch */
const MAX_RELEASE_GROUPS = 25;
/** Max releases to deep-crawl for tracklists (each = 1.1s API call) */
const MAX_RELEASE_CRAWLS = 15;

export async function POST(request: Request) {
  const t0 = Date.now();

  try {
    const body = await request.json();
    const { mbid, entityId } = body ?? {};

    if (!mbid || !entityId) {
      return NextResponse.json(
        { error: "Missing 'mbid' or 'entityId'." },
        { status: 400 },
      );
    }

    // Wrap main logic so we can failProgress on error
    try {
    let worksCreated = 0;
    let creditsCreated = 0;
    const discoveredEntityIds: string[] = [entityId];

    // Fetch artist (should be cached from quick-ingest)
    const mbArtist = await fetchArtist(mbid);

    // Start progress tracking
    startProgress(entityId, mbArtist.name);

    // ── Step 1: Recording relations (DB upsert only — ~0.1s each) ──
    if (mbArtist.relations) {
      const recordingRels = mbArtist.relations.filter(
        (r) => r["target-type"] === "recording" && r.recording,
      );
      const rgRels = mbArtist.relations.filter(
        (r) => r["target-type"] === "release_group" && r["release_group"],
      );

      console.log(
        `[ingest-bg] ${mbArtist.name}: ${recordingRels.length} recording-rels (cap ${MAX_RECORDING_RELS}), ${rgRels.length} rg-rels (cap ${MAX_RG_REL_FETCHES})`,
      );

      const totalRecRels = Math.min(recordingRels.length, MAX_RECORDING_RELS);
      updateProgress(entityId, { step: `Crédits recordings (0/${totalRecRels})…` });

      // Process recording relations — capped, DB only (no MB API call)
      let recIdx = 0;
      for (const rel of recordingRels.slice(0, MAX_RECORDING_RELS)) {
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
        if (recIdx % 20 === 0) {
          updateProgress(entityId, {
            step: `Crédits recordings (${recIdx}/${totalRecRels})…`,
            works: worksCreated,
            credits: creditsCreated,
          });
        }
      }

      // ── Step 2: Release-group relations (API fetch — ~1.1s each) ──
      updateProgress(entityId, {
        step: `Relations release-groups (0/${Math.min(rgRels.length, MAX_RG_REL_FETCHES)})…`,
        works: worksCreated,
        credits: creditsCreated,
      });
      let rgIdx = 0;
      for (const rel of rgRels.slice(0, MAX_RG_REL_FETCHES)) {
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
                if (!discoveredEntityIds.includes(creditEntity.id)) {
                  discoveredEntityIds.push(creditEntity.id);
                }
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
        updateProgress(entityId, {
          step: `Relations release-groups (${rgIdx}/${Math.min(rgRels.length, MAX_RG_REL_FETCHES)})…`,
          works: worksCreated,
          credits: creditsCreated,
          discovered: discoveredEntityIds.length,
        });
      }

      // ── Step 3: Fetch recordings for artist discovery (API — ~1.1s each) ──
      updateProgress(entityId, {
        step: `Découverte artistes (0/${Math.min(recordingRels.length, MAX_RECORDING_FETCHES)})…`,
        works: worksCreated,
        credits: creditsCreated,
      });
      let discIdx = 0;
      for (const rel of recordingRels.slice(0, MAX_RECORDING_FETCHES)) {
        try {
          const fullRec = await fetchRecording(rel.recording!.id);
          if (fullRec["artist-credit"]) {
            const workRow = await upsertRecording(fullRec);
            for (const ac of fullRec["artist-credit"] as MBArtistCredit[]) {
              try {
                const creditEntity = await upsertEntityFromCredit(ac.artist);
                if (!discoveredEntityIds.includes(creditEntity.id)) {
                  discoveredEntityIds.push(creditEntity.id);
                }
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
        discIdx++;
        updateProgress(entityId, {
          step: `Découverte artistes (${discIdx}/${Math.min(recordingRels.length, MAX_RECORDING_FETCHES)})…`,
          credits: creditsCreated,
          discovered: discoveredEntityIds.length,
        });
      }
    }

    // ── Step 4: Release-groups ──
    updateProgress(entityId, {
      step: "Récupération discographie…",
      works: worksCreated,
      credits: creditsCreated,
    });
    const rgResult = await fetchArtistReleaseGroups(mbid, MAX_RELEASE_GROUPS);
    const releaseGroups = rgResult["release-groups"] ?? [];

    for (const rg of releaseGroups) {
      try {
        const workRow = await upsertReleaseGroup(rg);
        worksCreated++;

        if (rg["artist-credit"]) {
          for (const ac of rg["artist-credit"] as MBArtistCredit[]) {
            try {
              const creditEntity = await upsertEntityFromCredit(ac.artist);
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
    }

    // ── Step 4b: Deep-crawl album tracklists for per-track credits ──
    // This is what catches featured artists (e.g. Chuwi on Weltita)
    // Prioritize albums over singles (singles usually have 1 trivial track)
    // Sort newest first so latest albums get crawled before the cap kicks in
    const albumRGs = [...releaseGroups]
      .filter((rg) => rg["primary-type"] === "Album")
      .sort((a, b) => (b["first-release-date"] ?? "").localeCompare(a["first-release-date"] ?? ""));

    const releaseIds: string[] = [];
    for (const rg of albumRGs) {
      // Pick the first official release (or any release)
      const fullRg = await fetchReleaseGroup(rg.id).catch(() => null);
      if (fullRg?.releases && fullRg.releases.length > 0) {
        const official = fullRg.releases.find((r) => r.status === "Official") ?? fullRg.releases[0];
        if (official && !releaseIds.includes(official.id)) {
          releaseIds.push(official.id);
        }
      }
      // Stop collecting once we have enough
      if (releaseIds.length >= MAX_RELEASE_CRAWLS) break;
    }

    const totalRelCrawls = Math.min(releaseIds.length, MAX_RELEASE_CRAWLS);
    updateProgress(entityId, {
      step: `Analyse tracklists (0/${totalRelCrawls})…`,
      works: worksCreated,
      credits: creditsCreated,
    });

    let relIdx = 0;
    for (const releaseId of releaseIds.slice(0, MAX_RELEASE_CRAWLS)) {
      try {
        const release = await fetchRelease(releaseId);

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

        // Process every track on every medium (disc)
        for (const medium of release.media ?? []) {
          for (const track of medium.tracks ?? []) {
            try {
              // Upsert the recording, linked to its parent release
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

              // Process all artist-credits on this track
              const trackCredits = track["artist-credit"] ?? track.recording["artist-credit"] ?? [];
              for (const ac of trackCredits as MBArtistCredit[]) {
                try {
                  const creditEntity = await upsertEntityFromCredit(ac.artist);
                  if (!discoveredEntityIds.includes(creditEntity.id)) {
                    discoveredEntityIds.push(creditEntity.id);
                  }
                  await insertCredit({
                    workId: recRow.id,
                    entityId: creditEntity.id,
                    role: inferCreditRole(),
                  });
                  creditsCreated++;
                } catch {
                  // skip individual credit
                }
              }
            } catch {
              // skip individual track
            }
          }
        }
      } catch {
        // skip individual release
      }
      relIdx++;
      if (relIdx % 2 === 0 || relIdx === totalRelCrawls) {
        updateProgress(entityId, {
          step: `Analyse tracklists (${relIdx}/${totalRelCrawls})…`,
          works: worksCreated,
          credits: creditsCreated,
          discovered: discoveredEntityIds.length,
        });
      }
    }

    // ── Step 5: Build edges + initial score ──
    updateProgress(entityId, {
      step: "Construction des liens…",
      works: worksCreated,
      credits: creditsCreated,
      discovered: discoveredEntityIds.length,
    });
    let edgesCreated = 0;
    for (const eid of discoveredEntityIds) {
      try {
        edgesCreated += await buildEdgesForEntity(eid);
        await computeInitialScore(eid);
      } catch {
        // skip
      }
    }

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `[ingest-bg] ${mbArtist.name} done: ${worksCreated} works, ${creditsCreated} credits, ${edgesCreated} edges in ${elapsed}s`,
    );

    // Mark progress as done
    updateProgress(entityId, { edges: edgesCreated });
    finishProgress(entityId);

    return NextResponse.json({
      ok: true,
      stats: { worksCreated, creditsCreated, edgesCreated, elapsed },
    });
    } catch (innerErr) {
      failProgress(entityId, innerErr instanceof Error ? innerErr.message : "Unknown error");
      throw innerErr;
    }
  } catch (err) {
    console.error("[api/ingest-bg]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Background ingest failed" },
      { status: 500 },
    );
  }
}
