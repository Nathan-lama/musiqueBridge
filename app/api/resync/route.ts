/**
 * POST /api/resync
 *
 * Re-ingest an existing local entity by looking up its MusicBrainz MBID
 * and running the quick-ingest pipeline again.
 *
 * Body: { "entityId": "<supabase entity UUID>" }
 */

import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import type { EntityRow } from "@/lib/supabase/types";
import {
  fetchArtist,
  fetchArtistReleaseGroups,
  fetchReleaseGroup,
  fetchRecording,
  fetchRelease,
} from "@/lib/ingest/musicbrainz-api";
import {
  upsertEntityFromMB,
  upsertEntityFromCredit,
  upsertReleaseGroup,
  upsertRecording,
  insertCredit,
  inferCreditRole,
} from "@/lib/ingest/normalize";
import { buildEdgesForEntity, computeInitialScore } from "@/lib/ingest/build-edges";
import type { MBArtistCredit } from "@/lib/ingest/musicbrainz-api";

const MAX_QUICK_RECORDING_FETCHES = 15;

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const entityId = body?.entityId;

    if (!entityId || typeof entityId !== "string") {
      return NextResponse.json(
        { error: "Missing 'entityId' field." },
        { status: 400 },
      );
    }

    // 1. Look up the entity to find its MusicBrainz MBID
    const sb = createServerClient();
    const { data: entity } = (await sb
      .from("entities")
      .select("*")
      .eq("id", entityId)
      .single()) as { data: EntityRow | null };

    if (!entity) {
      return NextResponse.json(
        { error: "Entity not found." },
        { status: 404 },
      );
    }

    const mbid = (entity.external_ids as Record<string, string>)?.musicbrainz;
    if (!mbid) {
      return NextResponse.json(
        { error: "Entity has no MusicBrainz ID — cannot re-sync." },
        { status: 400 },
      );
    }

    console.log(`[resync] Re-syncing ${entity.name} (${mbid})...`);

    // 2. Fetch fresh artist data with relations
    const mbArtist = await fetchArtist(mbid);
    const updatedEntity = await upsertEntityFromMB(mbArtist);

    let worksCreated = 0;
    let creditsCreated = 0;
    const discoveredEntityIds: string[] = [updatedEntity.id];

    // 3. Process recording/release-group relations for producer credits
    if (mbArtist.relations) {
      const recordingRels = mbArtist.relations.filter(
        (r) => r["target-type"] === "recording" && r.recording,
      );
      const rgRels = mbArtist.relations.filter(
        (r) => r["target-type"] === "release_group" && r["release_group"],
      );

      console.log(
        `[resync] Relations: ${recordingRels.length} recording-rels, ${rgRels.length} release-group-rels`,
      );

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
            entityId: updatedEntity.id,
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
      }

      for (const rel of rgRels) {
        try {
          const rgRef = rel["release_group"]!;
          const fullRg = await fetchReleaseGroup(rgRef.id);
          const workRow = await upsertReleaseGroup(fullRg);
          worksCreated++;

          await insertCredit({
            workId: workRow.id,
            entityId: updatedEntity.id,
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
      }

      // Fetch recordings to discover primary artists
      const recsToFetch = recordingRels.slice(0, MAX_QUICK_RECORDING_FETCHES);
      for (const rel of recsToFetch) {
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
      }
    }

    // 4. Fetch release-groups
    const rgResult = await fetchArtistReleaseGroups(mbid, 50);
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

    // 4b. Deep-crawl album tracklists for per-track credits
    // Prioritize albums over singles, newest first
    const albumRGs = [...releaseGroups]
      .filter((rg) => rg["primary-type"] === "Album")
      .sort((a, b) => (b["first-release-date"] ?? "").localeCompare(a["first-release-date"] ?? ""));

    const MAX_RESYNC_RELEASE_CRAWLS = 10;
    const releaseIds: string[] = [];
    for (const rg of albumRGs) {
      const fullRg = await fetchReleaseGroup(rg.id).catch(() => null);
      if (fullRg?.releases && fullRg.releases.length > 0) {
        const official = fullRg.releases.find((r: { status?: string }) => r.status === "Official") ?? fullRg.releases[0];
        if (official && !releaseIds.includes(official.id)) {
          releaseIds.push(official.id);
        }
      }
      if (releaseIds.length >= MAX_RESYNC_RELEASE_CRAWLS) break;
    }

    for (const releaseId of releaseIds) {
      try {
        const release = await fetchRelease(releaseId);
        const rgId = release["release-group"]?.id;
        let parentWorkId: string | undefined;
        if (rgId) {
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
                  // skip
                }
              }
            } catch {
              // skip
            }
          }
        }
      } catch {
        // skip
      }
    }

    // 5. Build edges + scores
    let edgesCreated = 0;
    for (const eid of discoveredEntityIds) {
      try {
        edgesCreated += await buildEdgesForEntity(eid);
        await computeInitialScore(eid);
      } catch {
        // skip
      }
    }

    return NextResponse.json({
      ok: true,
      entity: {
        id: updatedEntity.id,
        name: updatedEntity.name,
        type: updatedEntity.type,
        image_url: updatedEntity.image_url,
        country: updatedEntity.country,
        start_year: updatedEntity.start_year,
        source: "local",
      },
      stats: { worksCreated, creditsCreated, edgesCreated, discoveredArtists: discoveredEntityIds.length },
    });
  } catch (err) {
    console.error("[api/resync]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Re-sync failed" },
      { status: 500 },
    );
  }
}
