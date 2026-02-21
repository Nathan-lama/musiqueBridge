/**
 * Wikidata integration for award signals + supplementary metadata.
 *
 * Queries the Wikidata SPARQL endpoint via the public REST API to fetch:
 *   - Awards (Grammy, BRIT, BET, etc.) → quality_signals(signal_type=award)
 *   - Genre annotations if available
 *
 * Rate limit: polite 1 req/s (shared with MB limiter not applicable here,
 * but Wikidata's own limits are generous for SPARQL).
 *
 * Uses the HTTP cache for 7-day TTL like MB/Discogs.
 */

import { query as dbQuery, queryOne } from "@/lib/db";

// ── Constants ───────────────────────────────────────────────

const WD_SPARQL = "https://query.wikidata.org/sparql";
const WD_USER_AGENT = "MusicBridgeGraph/0.1.0 (music-bridge-graph; scoring)";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ── Types ───────────────────────────────────────────────────

export interface WikidataAward {
  awardLabel: string;
  awardId: string;       // Q-id of the award
  date?: string;
  categoryLabel?: string;
}

export interface WikidataArtistInfo {
  wikidataId: string;
  awards: WikidataAward[];
  genres: string[];
  awardCount: number;
}

// ── Cache helpers ───────────────────────────────────────────

async function cacheGet(url: string): Promise<unknown | null> {
  const row = await queryOne<{ response: unknown; fetched_at: string }>(
    `SELECT response, fetched_at FROM musiqueos.http_cache WHERE url = $1`,
    [url],
  );

  if (!row) return null;
  const age = Date.now() - new Date(row.fetched_at).getTime();
  if (age > CACHE_TTL_MS) return null;
  return row.response;
}

async function cacheSet(url: string, response: unknown): Promise<void> {
  await dbQuery(
    `INSERT INTO musiqueos.http_cache (url, response, fetched_at)
     VALUES ($1, $2, now())
     ON CONFLICT (url) DO UPDATE SET response = $2, fetched_at = now()`,
    [url, JSON.stringify(response)],
  );
}

// ── Wikidata lookup ─────────────────────────────────────────

/**
 * Resolve a MusicBrainz MBID to a Wikidata Q-ID.
 * MusicBrainz stores Wikidata IDs in artist URLs, but we can also query
 * Wikidata directly via P434 (MusicBrainz artist ID).
 */
export async function resolveWikidataId(mbid: string): Promise<string | null> {
  const cacheKey = `wikidata:resolve:${mbid}`;
  const cached = await cacheGet(cacheKey);
  if (cached) return (cached as { qid: string | null }).qid;

  const sparql = `
    SELECT ?item WHERE {
      ?item wdt:P434 "${mbid}" .
    } LIMIT 1
  `.trim();

  try {
    const url = `${WD_SPARQL}?query=${encodeURIComponent(sparql)}&format=json`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": WD_USER_AGENT,
        Accept: "application/sparql-results+json",
      },
    });

    if (!res.ok) {
      console.warn(`[wikidata] SPARQL error ${res.status} resolving ${mbid}`);
      return null;
    }

    const data = await res.json();
    const bindings = data?.results?.bindings;
    if (!bindings || bindings.length === 0) {
      await cacheSet(cacheKey, { qid: null });
      return null;
    }

    const itemUri: string = bindings[0].item.value;
    const qid = itemUri.split("/").pop() ?? null;
    await cacheSet(cacheKey, { qid });
    return qid;
  } catch (err) {
    console.warn(`[wikidata] resolve failed for ${mbid}:`, err);
    return null;
  }
}

/**
 * Fetch awards and genres for a Wikidata entity.
 *
 * Awards: P166 (award received)
 * Genres: P136 (genre)
 */
export async function fetchWikidataArtistInfo(
  wikidataId: string,
): Promise<WikidataArtistInfo> {
  const cacheKey = `wikidata:info:${wikidataId}`;
  const cached = await cacheGet(cacheKey);
  if (cached) return cached as WikidataArtistInfo;

  // SPARQL: fetch awards + genres in a single query via UNION
  const sparql = `
    SELECT ?awardLabel ?award ?awardDate ?categoryLabel ?genreLabel WHERE {
      {
        wd:${wikidataId} wdt:P166 ?award .
        OPTIONAL { wd:${wikidataId} p:P166 ?stmt . ?stmt ps:P166 ?award ; pq:P585 ?awardDate . }
        OPTIONAL { wd:${wikidataId} p:P166 ?stmt2 . ?stmt2 ps:P166 ?award ; pq:P1686 ?category . }
      } UNION {
        wd:${wikidataId} wdt:P136 ?genre .
        BIND(?genre AS ?genreResult)
      }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en" . }
    }
    LIMIT 200
  `.trim();

  try {
    const url = `${WD_SPARQL}?query=${encodeURIComponent(sparql)}&format=json`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": WD_USER_AGENT,
        Accept: "application/sparql-results+json",
      },
    });

    if (!res.ok) {
      console.warn(`[wikidata] SPARQL error ${res.status} for ${wikidataId}`);
      const empty: WikidataArtistInfo = { wikidataId, awards: [], genres: [], awardCount: 0 };
      await cacheSet(cacheKey, empty);
      return empty;
    }

    const data = await res.json();
    const bindings = data?.results?.bindings ?? [];

    const awards: WikidataAward[] = [];
    const genres = new Set<string>();
    const seenAwards = new Set<string>();

    for (const b of bindings) {
      // Award entry
      if (b.award?.value) {
        const awardUri: string = b.award.value;
        const awardId = awardUri.split("/").pop() ?? "";
        if (!seenAwards.has(awardId)) {
          seenAwards.add(awardId);
          awards.push({
            awardLabel: b.awardLabel?.value ?? awardId,
            awardId,
            date: b.awardDate?.value?.slice(0, 10),
            categoryLabel: b.categoryLabel?.value,
          });
        }
      }
      // Genre entry
      if (b.genreLabel?.value) {
        genres.add(b.genreLabel.value);
      }
    }

    const result: WikidataArtistInfo = {
      wikidataId,
      awards,
      genres: [...genres],
      awardCount: awards.length,
    };

    await cacheSet(cacheKey, result);
    return result;
  } catch (err) {
    console.warn(`[wikidata] fetch failed for ${wikidataId}:`, err);
    const empty: WikidataArtistInfo = { wikidataId, awards: [], genres: [], awardCount: 0 };
    await cacheSet(cacheKey, empty);
    return empty;
  }
}

// ── Store awards as quality_signals ─────────────────────────

/**
 * Persist Wikidata awards into quality_signals table.
 * Returns number of signals stored.
 */
export async function storeAwardSignals(
  entityId: string,
  info: WikidataArtistInfo,
): Promise<number> {
  if (info.awards.length === 0) return 0;

  let stored = 0;

  for (const award of info.awards) {
    // Score major awards higher
    const value = scoreAward(award.awardLabel);

    // Check for existing signal
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM musiqueos.quality_signals
       WHERE entity_id = $1 AND signal_type = 'award' AND source = 'wikidata'
         AND details->>'award_id' = $2`,
      [entityId, award.awardId],
    );

    if (existing) continue;

    try {
      await dbQuery(
        `INSERT INTO musiqueos.quality_signals
           (entity_id, signal_type, value, source, details)
         VALUES ($1, 'award'::musiqueos.signal_type, $2, 'wikidata'::musiqueos.signal_source, $3)`,
        [
          entityId,
          value,
          JSON.stringify({
            award_id: award.awardId,
            award_label: award.awardLabel,
            category: award.categoryLabel ?? null,
            date: award.date ?? null,
            wikidata_id: info.wikidataId,
          }),
        ],
      );
      stored++;
    } catch {
      // skip duplicates
    }
  }

  return stored;
}

// ── Award scoring heuristic ─────────────────────────────────

/**
 * Assign a quality value (0-1) based on the award name.
 * Major international awards score highest.
 */
function scoreAward(label: string): number {
  const l = label.toLowerCase();

  // ── Tier 1 (1.0) — Universal excellence ───────────────────
  if (l.includes("grammy") && !l.includes("latin grammy")) return 1.0;
  if (l.includes("pulitzer")) return 1.0;

  // ── Tier 1.5 (0.95) — Cross-domain prestige ──────────────
  if (l.includes("academy award") || l.includes("oscar")) return 0.95;

  // ── Tier 2 (0.85) — International major ───────────────────
  if (l.includes("brit award")) return 0.85;
  if (l.includes("latin grammy")) return 0.85;
  if (l.includes("mercury prize")) return 0.85;
  if (l.includes("victoires de la musique") || l.includes("victoire de la musique")) return 0.85;
  if (l.includes("mama") && l.includes("africa")) return 0.85; // MTV Africa Music Awards
  if (l.includes("echo") && l.includes("music")) return 0.85; // German Echo
  if (l.includes("edison award")) return 0.85; // Netherlands
  if (l.includes("polar music prize")) return 0.85; // Sweden — "Nobel of music"

  // ── Tier 3 (0.80) — Culturally significant ────────────────
  if (l.includes("bet award")) return 0.8;
  if (l.includes("mobo")) return 0.8; // UK Black music
  if (l.includes("kora award")) return 0.8; // Pan-African
  if (l.includes("headies")) return 0.8; // Nigeria
  if (l.includes("south african music award") || l.includes("sama")) return 0.8;
  if (l.includes("japan gold disc")) return 0.8;
  if (l.includes("japan record award")) return 0.8;

  // ── Tier 4 (0.75) — Industry recognition ──────────────────
  if (l.includes("mtv")) return 0.75;
  if (l.includes("billboard")) return 0.75;
  if (l.includes("american music award")) return 0.75;
  if (l.includes("ivor novello")) return 0.75; // UK songwriting
  if (l.includes("apra") && l.includes("award")) return 0.75; // Australasian songwriting
  if (l.includes("gaon chart") || l.includes("circle chart")) return 0.75; // South Korea
  if (l.includes("golden melody")) return 0.75; // Taiwan
  if (l.includes("genie award") || l.includes("canadian screen")) return 0.75;

  // ── Tier 5 (0.70) — National awards ───────────────────────
  if (l.includes("juno")) return 0.7; // Canada
  if (l.includes("aria")) return 0.7; // Australia
  if (l.includes("nrj music award") || l.includes("nrj")) return 0.7; // France
  if (l.includes("afrima")) return 0.7; // All Africa
  if (l.includes("lunas del auditorio")) return 0.7; // Mexico
  if (l.includes("premios gardel")) return 0.7; // Argentina
  if (l.includes("premios lo nuestro")) return 0.7;
  if (l.includes("fonogram")) return 0.7; // Sweden / Hungary
  if (l.includes("spellemannprisen")) return 0.7; // Norway
  if (l.includes("p3 guld")) return 0.7; // Sweden
  if (l.includes("Žebřík") || l.includes("zebrik")) return 0.7; // Czech Republic

  // ── Tier 6 (0.65) — Regional / genre-specific ─────────────
  if (l.includes("victoires du jazz")) return 0.65;
  if (l.includes("tropiques")) return 0.65;
  if (l.includes("urban music award")) return 0.65;
  if (l.includes("gospel music award")) return 0.65;
  if (l.includes("country music association") || l.includes("cma award")) return 0.65;
  if (l.includes("dove award")) return 0.65; // Gospel
  if (l.includes("metal hammer")) return 0.65;
  if (l.includes("kerrang")) return 0.65;
  if (l.includes("independent music award")) return 0.65;

  // ── Hall of Fame (0.90) ───────────────────────────────────
  if (l.includes("hall of fame")) return 0.9;

  // ── Generic patterns ──────────────────────────────────────
  if (l.includes("award") || l.includes("prize") || l.includes("prix")) return 0.5;
  if (l.includes("nomination") || l.includes("nominee") || l.includes("nominé")) return 0.3;
  if (l.includes("honor") || l.includes("honour") || l.includes("honneur")) return 0.4;

  return 0.4; // Unknown award — still counts for something
}

/**
 * Full pipeline: resolve MB → Wikidata, fetch awards, store signals.
 * Returns the WikidataArtistInfo or null if no Wikidata match.
 */
export async function fetchAndStoreWikidataSignals(
  entityId: string,
  mbid: string,
): Promise<WikidataArtistInfo | null> {
  // 1. Resolve MBID → Wikidata Q-ID
  const qid = await resolveWikidataId(mbid);
  if (!qid) {
    console.log(`[wikidata] No Wikidata match for MBID ${mbid}`);
    return null;
  }

  // 2. Update entity's external_ids with Wikidata
  const entity = await queryOne<{ external_ids: Record<string, unknown> }>(
    `SELECT external_ids FROM musiqueos.entities WHERE id = $1`,
    [entityId],
  );

  if (entity && !entity.external_ids.wikidata) {
    await dbQuery(
      `UPDATE musiqueos.entities SET external_ids = $1 WHERE id = $2`,
      [JSON.stringify({ ...entity.external_ids, wikidata: qid }), entityId],
    );
  }

  // 3. Fetch artist info from Wikidata
  const info = await fetchWikidataArtistInfo(qid);
  console.log(
    `[wikidata] ${qid}: ${info.awardCount} awards, ${info.genres.length} genres`,
  );

  // 4. Store award signals
  const stored = await storeAwardSignals(entityId, info);
  console.log(`[wikidata] Stored ${stored} new award signals for entity ${entityId}`);

  return info;
}
