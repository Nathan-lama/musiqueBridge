/**
 * Discogs ingestion pipeline.
 *
 * ingest_discogs(artist_id):
 *   1. Fetch Discogs artist profile → upsert entity
 *   2. Fetch releases (paginated, up to MAX_RELEASES)
 *   3. For each release: fetch full details → extraartists credits
 *   4. Resolve each credited artist (ID match → heuristic → create)
 *   5. Insert credits with appropriate confidence
 *   6. Build / reinforce edges from shared credits
 *   7. Recompute scores for all touched entities
 *
 * Rate-limited via discogs-api.ts (1 req/s with token, 2.5 s without).
 * All HTTP responses cached in http_cache table (7-day TTL).
 */

import {
  fetchDiscogsArtist,
  fetchDiscogsArtistReleases,
  fetchDiscogsRelease,
  type DiscogsRelease,
  type DiscogsCredit,
} from "./discogs-api";
import {
  upsertDiscogsArtist,
  upsertDiscogsRelease,
  resolveDiscogsArtist,
  discogsRoleToCreditRole,
  insertDiscogsCredit,
  type ResolvedEntity,
} from "./discogs-normalize";
import { buildEdgesForEntity, computeInitialScore } from "./build-edges";

// ── Config ──────────────────────────────────────────────────

/** Max releases to fetch per artist */
const MAX_RELEASES = 50;

/** Max full release details to fetch (each is 1 API call) */
const MAX_RELEASE_DETAILS = 30;

/** Roles we care about — skip "Design", "Photography", etc. */
const RELEVANT_ROLES = new Set([
  "producer",
  "co_producer",
  "executive_producer",
  "mixing",
  "mastering",
  "writer",
  "composer",
  "arranger",
  "vocalist",
  "instrumentalist",
  "featured",
  "performer",
]);

// ── Result type ─────────────────────────────────────────────

export interface DiscogsIngestResult {
  seedEntity: { id: string; name: string; discogsId: number };
  entitiesCreated: number;
  entitiesMatched: number;
  heuristicMatches: number;
  worksCreated: number;
  creditsCreated: number;
  edgesCreated: number;
  releasesProcessed: number;
  errors: string[];
  durationMs: number;
}

// ── Main pipeline ───────────────────────────────────────────

export async function ingestDiscogs(
  discogsArtistId: number,
): Promise<DiscogsIngestResult> {
  const start = Date.now();
  const result: DiscogsIngestResult = {
    seedEntity: { id: "", name: "", discogsId: discogsArtistId },
    entitiesCreated: 0,
    entitiesMatched: 0,
    heuristicMatches: 0,
    worksCreated: 0,
    creditsCreated: 0,
    edgesCreated: 0,
    releasesProcessed: 0,
    errors: [],
    durationMs: 0,
  };

  const allEntityIds = new Set<string>();

  try {
    // ── Step 1: Fetch + upsert seed artist ──────────────────
    console.log(`[discogs] Fetching artist ${discogsArtistId}...`);
    const dcArtist = await fetchDiscogsArtist(discogsArtistId);
    const seedEntity = await upsertDiscogsArtist(dcArtist);
    result.seedEntity = {
      id: seedEntity.id,
      name: seedEntity.name,
      discogsId: discogsArtistId,
    };
    allEntityIds.add(seedEntity.id);

    // ── Step 2: Fetch releases (paginated) ──────────────────
    console.log(`[discogs] Fetching releases...`);
    const releaseIds: Array<{ id: number; type: string }> = [];

    let page = 1;
    let totalPages = 1;

    while (page <= totalPages && releaseIds.length < MAX_RELEASES) {
      const relPage = await fetchDiscogsArtistReleases(
        discogsArtistId,
        page,
        50,
      );
      totalPages = relPage.pagination.pages;

      for (const rel of relPage.releases) {
        if (releaseIds.length >= MAX_RELEASES) break;
        // Prefer master releases, fall back to individual releases
        if (rel.type === "master" && rel.main_release) {
          releaseIds.push({ id: rel.main_release, type: "release" });
        } else if (rel.type === "release") {
          releaseIds.push({ id: rel.id, type: "release" });
        }
      }

      page++;
    }

    console.log(
      `[discogs] Found ${releaseIds.length} releases, fetching details for up to ${MAX_RELEASE_DETAILS}...`,
    );

    // ── Step 3: Fetch full release details + extract credits ─
    const releasesToFetch = releaseIds.slice(0, MAX_RELEASE_DETAILS);

    for (const rel of releasesToFetch) {
      try {
        const fullRelease = await fetchDiscogsRelease(rel.id);
        result.releasesProcessed++;

        // Upsert work
        const workRow = await upsertDiscogsRelease(fullRelease);
        result.worksCreated++;

        // Process main artists (primary credits)
        if (fullRelease.artists) {
          for (const artist of fullRelease.artists) {
            if (!artist.id || artist.id === discogsArtistId) continue;
            try {
              const resolved = await resolveDiscogsArtist({
                id: artist.id,
                name: artist.name,
                anv: artist.anv || undefined,
              });
              trackResolution(resolved, result, allEntityIds);

              await insertDiscogsCredit({
                workId: workRow.id,
                entityId: resolved.entity.id,
                role: "performer",
                confidence: resolved.confidence,
                raw: { discogs_artist_id: artist.id, role: "Main Artist" },
              });
              result.creditsCreated++;
            } catch (err) {
              result.errors.push(
                `Main artist ${artist.name}: ${errMsg(err)}`,
              );
            }
          }
        }

        // Process extraartists (producers, engineers, etc.)
        await processExtraArtists(
          fullRelease.extraartists ?? [],
          workRow.id,
          discogsArtistId,
          result,
          allEntityIds,
        );

        // Process track-level extraartists
        if (fullRelease.tracklist) {
          for (const track of fullRelease.tracklist) {
            if (track.extraartists) {
              await processExtraArtists(
                track.extraartists,
                workRow.id,
                discogsArtistId,
                result,
                allEntityIds,
              );
            }
          }
        }

        // Also credit the seed artist on this work
        await insertDiscogsCredit({
          workId: workRow.id,
          entityId: seedEntity.id,
          role: "performer",
          confidence: 1.0,
          raw: {
            discogs_artist_id: discogsArtistId,
            role: "Primary Artist",
          },
        });
        result.creditsCreated++;
      } catch (err) {
        result.errors.push(
          `Release ${rel.id}: ${errMsg(err)}`,
        );
      }
    }

    // ── Step 4: Build / reinforce edges ─────────────────────
    const entityList = [...allEntityIds];
    console.log(
      `[discogs] Building edges for ${entityList.length} entities...`,
    );
    for (const eid of entityList) {
      try {
        const edges = await buildEdgesForEntity(eid);
        result.edgesCreated += edges;
      } catch (err) {
        result.errors.push(`Edges for ${eid}: ${errMsg(err)}`);
      }
    }

    // ── Step 5: Compute scores ──────────────────────────────
    console.log(
      `[discogs] Computing scores for ${entityList.length} entities...`,
    );
    for (const eid of entityList) {
      try {
        await computeInitialScore(eid);
      } catch (err) {
        result.errors.push(`Score for ${eid}: ${errMsg(err)}`);
      }
    }
  } catch (err) {
    result.errors.push(`Pipeline fatal: ${errMsg(err)}`);
  }

  result.durationMs = Date.now() - start;
  console.log(
    `[discogs] Done in ${result.durationMs}ms — ` +
      `${result.entitiesCreated} created, ${result.entitiesMatched} matched ` +
      `(${result.heuristicMatches} heuristic), ` +
      `${result.worksCreated} works, ${result.creditsCreated} credits, ` +
      `${result.edgesCreated} edges, ${result.errors.length} errors`,
  );

  return result;
}

// ── Helpers ─────────────────────────────────────────────────

/**
 * Process an array of Discogs extraartists credits.
 */
async function processExtraArtists(
  extraartists: DiscogsCredit[],
  workId: string,
  seedDiscogsId: number,
  result: DiscogsIngestResult,
  allEntityIds: Set<string>,
): Promise<void> {
  for (const ea of extraartists) {
    if (!ea.id) continue; // anonymous credit

    // Parse multi-role strings: "Producer, Mixed By" → ["Producer", "Mixed By"]
    const roles = ea.role
      .split(/,\s*/)
      .map((r) => r.trim())
      .filter((r) => r.length > 0);

    for (const roleStr of roles) {
      const creditRole = discogsRoleToCreditRole(roleStr);

      // Skip non-relevant roles (e.g. graphic design, photography)
      if (!RELEVANT_ROLES.has(creditRole)) continue;

      try {
        const resolved = await resolveDiscogsArtist({
          id: ea.id,
          name: ea.name,
          anv: ea.anv || undefined,
        });
        trackResolution(resolved, result, allEntityIds);

        await insertDiscogsCredit({
          workId,
          entityId: resolved.entity.id,
          role: creditRole,
          confidence: resolved.confidence,
          raw: {
            discogs_artist_id: ea.id,
            discogs_role: roleStr,
            original_name: ea.name,
            anv: ea.anv,
          },
        });
        result.creditsCreated++;
      } catch (err) {
        result.errors.push(
          `ExtraArtist ${ea.name} (${roleStr}): ${errMsg(err)}`,
        );
      }
    }
  }
}

function trackResolution(
  resolved: ResolvedEntity,
  result: DiscogsIngestResult,
  allEntityIds: Set<string>,
): void {
  allEntityIds.add(resolved.entity.id);
  switch (resolved.matchType) {
    case "created":
      result.entitiesCreated++;
      break;
    case "heuristic":
      result.entitiesMatched++;
      result.heuristicMatches++;
      break;
    default:
      result.entitiesMatched++;
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
