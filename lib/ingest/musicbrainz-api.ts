/**
 * MusicBrainz API client with rate limiting and Supabase HTTP cache.
 *
 * MusicBrainz rules:
 *  - Max 1 request/second
 *  - Must send a descriptive User-Agent
 *  - Use inc= parameters to embed related data
 *
 * @see https://musicbrainz.org/doc/MusicBrainz_API
 */

import { createServerClient } from "@/lib/supabase/server";

// ── Constants ───────────────────────────────────────────────

const MB_BASE = "https://musicbrainz.org/ws/2";
const MB_USER_AGENT =
  "MusicBridgeGraph/0.1.0 (https://github.com/music-bridge-graph)";
const RATE_LIMIT_MS = 1100; // slightly above 1 s to be safe
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// ── Rate limiter (singleton) ────────────────────────────────

let lastRequestTime = 0;

async function throttle(): Promise<void> {
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  if (elapsed < RATE_LIMIT_MS) {
    await new Promise((r) => setTimeout(r, RATE_LIMIT_MS - elapsed));
  }
  lastRequestTime = Date.now();
}

// ── Cache helpers ───────────────────────────────────────────

async function cacheGet(url: string): Promise<unknown | null> {
  const sb = createServerClient();
  const { data } = await sb
    .from("http_cache")
    .select("response, fetched_at")
    .eq("url", url)
    .maybeSingle() as { data: { response: unknown; fetched_at: string } | null };

  if (!data) return null;

  const age = Date.now() - new Date(data.fetched_at).getTime();
  if (age > CACHE_TTL_MS) return null; // stale

  return data.response;
}

async function cacheSet(url: string, response: unknown): Promise<void> {
  const sb = createServerClient();
  await (sb.from("http_cache") as ReturnType<typeof sb.from>).upsert(
    { url, response: response as Record<string, unknown>, fetched_at: new Date().toISOString() } as never,
    { onConflict: "url" },
  );
}

// ── Core fetch ──────────────────────────────────────────────

async function mbFetch<T = MBArtist>(path: string): Promise<T> {
  const url = `${MB_BASE}/${path}`;

  // 1. Check cache
  const cached = await cacheGet(url);
  if (cached) return cached as T;

  // 2. Throttle + fetch
  await throttle();
  const res = await fetch(url, {
    headers: {
      "User-Agent": MB_USER_AGENT,
      Accept: "application/json",
    },
  });

  if (res.status === 503) {
    // Rate limited — wait and retry once
    await new Promise((r) => setTimeout(r, 2000));
    await throttle();
    const retry = await fetch(url, {
      headers: {
        "User-Agent": MB_USER_AGENT,
        Accept: "application/json",
      },
    });
    if (!retry.ok)
      throw new Error(`MusicBrainz API error: ${retry.status} ${retry.statusText} — ${url}`);
    const retryData = await retry.json();
    await cacheSet(url, retryData);
    return retryData as T;
  }

  if (!res.ok)
    throw new Error(`MusicBrainz API error: ${res.status} ${res.statusText} — ${url}`);

  const data = await res.json();

  // 3. Cache
  await cacheSet(url, data);

  return data as T;
}

// ── Public API ──────────────────────────────────────────────

/**
 * Fetch artist with relationships and credits.
 */
export async function fetchArtist(mbid: string): Promise<MBArtist> {
  return mbFetch<MBArtist>(
    `artist/${mbid}?fmt=json&inc=artist-rels+recording-rels+release-group-rels+aliases`,
  );
}

/**
 * Fetch release groups (albums) for an artist (single page).
 */
export async function fetchArtistReleaseGroups(
  mbid: string,
  limit = 100,
  offset = 0,
): Promise<MBReleaseGroupBrowse> {
  return mbFetch<MBReleaseGroupBrowse>(
    `release-group?artist=${mbid}&fmt=json&limit=${limit}&offset=${offset}&inc=artist-credits`,
  );
}

/**
 * Fetch ALL release groups for an artist, paginating automatically.
 */
export async function fetchAllArtistReleaseGroups(
  mbid: string,
): Promise<MBReleaseGroup[]> {
  const PAGE = 100;
  let offset = 0;
  const all: MBReleaseGroup[] = [];
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const page = await fetchArtistReleaseGroups(mbid, PAGE, offset);
    const items = page["release-groups"] ?? [];
    all.push(...items);
    if (all.length >= page["release-group-count"] || items.length < PAGE) break;
    offset += PAGE;
  }
  return all;
}

/**
 * Fetch recordings for an artist (single page).
 */
export async function fetchArtistRecordings(
  mbid: string,
  limit = 100,
  offset = 0,
): Promise<MBRecordingBrowse> {
  return mbFetch<MBRecordingBrowse>(
    `recording?artist=${mbid}&fmt=json&limit=${limit}&offset=${offset}&inc=artist-credits`,
  );
}

/**
 * Fetch ALL recordings for an artist, paginating automatically.
 */
export async function fetchAllArtistRecordings(
  mbid: string,
): Promise<MBRecording[]> {
  const PAGE = 100;
  let offset = 0;
  const all: MBRecording[] = [];
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const page = await fetchArtistRecordings(mbid, PAGE, offset);
    const items = page.recordings ?? [];
    all.push(...items);
    if (all.length >= page["recording-count"] || items.length < PAGE) break;
    offset += PAGE;
  }
  return all;
}

/**
 * Fetch a single release-group with full credits.
 */
export async function fetchReleaseGroup(mbid: string): Promise<MBReleaseGroup> {
  return mbFetch<MBReleaseGroup>(
    `release-group/${mbid}?fmt=json&inc=artist-credits+releases`,
  );
}

/**
 * Fetch a single release with its full tracklist and per-track artist credits.
 * This is the key call to discover featured artists on individual tracks.
 *
 * Returns media[] → tracks[] → recording + artist-credit
 */
export async function fetchRelease(mbid: string): Promise<MBRelease> {
  return mbFetch<MBRelease>(
    `release/${mbid}?fmt=json&inc=recordings+artist-credits+artist-rels+recording-level-rels`,
  );
}

/**
 * Fetch a single recording with artist credits.
 * Used to discover primary artists on recordings found via artist relations.
 */
export async function fetchRecording(mbid: string): Promise<MBRecording> {
  return mbFetch<MBRecording>(
    `recording/${mbid}?fmt=json&inc=artist-credits+artist-rels`,
  );
}

// ── MusicBrainz response types (subset) ─────────────────────

export interface MBArtistCredit {
  artist: {
    id: string;
    name: string;
    "sort-name": string;
    type?: string;
    disambiguation?: string;
  };
  name: string;
  joinphrase: string;
}

export interface MBRelation {
  type: string;
  "type-id": string;
  direction: "forward" | "backward";
  "target-type": string;
  attributes: string[];
  begin?: string;
  end?: string;
  ended?: boolean;
  artist?: {
    id: string;
    name: string;
    "sort-name": string;
    type?: string;
    disambiguation?: string;
  };
  "release_group"?: {
    id: string;
    title: string;
    "primary-type"?: string;
  };
  recording?: {
    id: string;
    title: string;
    length?: number;
  };
}

export interface MBArtist {
  id: string;
  name: string;
  "sort-name": string;
  type?: string;
  country?: string;
  "life-span"?: {
    begin?: string;
    end?: string;
    ended?: boolean;
  };
  disambiguation?: string;
  aliases?: Array<{
    name: string;
    "sort-name": string;
    type?: string;
    locale?: string;
  }>;
  relations?: MBRelation[];
}

export interface MBReleaseGroup {
  id: string;
  title: string;
  "primary-type"?: string;
  "first-release-date"?: string;
  "artist-credit"?: MBArtistCredit[];
  releases?: Array<{
    id: string;
    title: string;
    date?: string;
    status?: string;
  }>;
}

export interface MBTrack {
  id: string;          // track id (different from recording id)
  number: string;
  title: string;
  position: number;
  length?: number;
  recording: MBRecording;
  "artist-credit"?: MBArtistCredit[];
}

export interface MBMedium {
  position: number;
  format?: string;
  "track-count": number;
  tracks: MBTrack[];
}

export interface MBRelease {
  id: string;
  title: string;
  date?: string;
  status?: string;
  "release-group"?: {
    id: string;
    title: string;
    "primary-type"?: string;
  };
  "artist-credit"?: MBArtistCredit[];
  media?: MBMedium[];
}

export interface MBReleaseGroupBrowse {
  "release-group-count": number;
  "release-group-offset": number;
  "release-groups": MBReleaseGroup[];
}

export interface MBRecording {
  id: string;
  title: string;
  length?: number;
  "first-release-date"?: string;
  "artist-credit"?: MBArtistCredit[];
  relations?: MBRelation[];
}

export interface MBRecordingBrowse {
  "recording-count": number;
  "recording-offset": number;
  recordings: MBRecording[];
}
