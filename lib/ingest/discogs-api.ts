/**
 * Discogs API client with rate limiting and Supabase HTTP cache.
 *
 * Discogs rules:
 *  - Authenticated: 60 req/min → ~1 req/sec to be safe
 *  - Unauthenticated: 25 req/min → ~2.5 s between requests
 *  - Must send User-Agent
 *  - Auth via personal access token in Authorization header
 *
 * @see https://www.discogs.com/developers
 */

import { createServerClient } from "@/lib/supabase/server";

// ── Constants ───────────────────────────────────────────────

const DISCOGS_BASE = "https://api.discogs.com";
const DISCOGS_USER_AGENT =
  "MusicBridgeGraph/0.1.0 +https://github.com/music-bridge-graph";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Rate limit: if a personal token is set we're allowed 60 req/min,
 * otherwise only 25 req/min.  We pick a conservative interval.
 */
function rateLimitMs(): number {
  return process.env.DISCOGS_TOKEN ? 1100 : 2600;
}

// ── Rate limiter (singleton, separate from MB) ──────────────

let lastRequestTime = 0;

async function throttle(): Promise<void> {
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  const limit = rateLimitMs();
  if (elapsed < limit) {
    await new Promise((r) => setTimeout(r, limit - elapsed));
  }
  lastRequestTime = Date.now();
}

// ── Cache helpers (shared table with MB) ────────────────────

async function cacheGet(url: string): Promise<unknown | null> {
  const sb = createServerClient();
  const { data } = (await sb
    .from("http_cache")
    .select("response, fetched_at")
    .eq("url", url)
    .maybeSingle()) as {
    data: { response: unknown; fetched_at: string } | null;
  };

  if (!data) return null;

  const age = Date.now() - new Date(data.fetched_at).getTime();
  if (age > CACHE_TTL_MS) return null;

  return data.response;
}

async function cacheSet(url: string, response: unknown): Promise<void> {
  const sb = createServerClient();
  await (sb.from("http_cache") as ReturnType<typeof sb.from>).upsert(
    {
      url,
      response: response as Record<string, unknown>,
      fetched_at: new Date().toISOString(),
    } as never,
    { onConflict: "url" },
  );
}

// ── Auth headers ────────────────────────────────────────────

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": DISCOGS_USER_AGENT,
    Accept: "application/vnd.discogs.v2.discogs+json",
  };
  const token = process.env.DISCOGS_TOKEN;
  if (token) {
    headers["Authorization"] = `Discogs token=${token}`;
  }
  return headers;
}

// ── Core fetch ──────────────────────────────────────────────

async function discogsFetch<T>(path: string): Promise<T> {
  const url = path.startsWith("http") ? path : `${DISCOGS_BASE}${path}`;

  // 1. Check cache
  const cached = await cacheGet(url);
  if (cached) return cached as T;

  // 2. Throttle + fetch
  await throttle();
  const res = await fetch(url, { headers: authHeaders() });

  if (res.status === 429) {
    // Rate limited — back off and retry once
    const retryAfter = parseInt(res.headers.get("Retry-After") ?? "5", 10);
    await new Promise((r) => setTimeout(r, retryAfter * 1000));
    await throttle();
    const retry = await fetch(url, { headers: authHeaders() });
    if (!retry.ok)
      throw new Error(
        `Discogs API error: ${retry.status} ${retry.statusText} — ${url}`,
      );
    const retryData = await retry.json();
    await cacheSet(url, retryData);
    return retryData as T;
  }

  if (!res.ok)
    throw new Error(
      `Discogs API error: ${res.status} ${res.statusText} — ${url}`,
    );

  const data = await res.json();
  await cacheSet(url, data);
  return data as T;
}

// ── Public API ──────────────────────────────────────────────

/** Fetch artist profile. */
export async function fetchDiscogsArtist(
  artistId: number,
): Promise<DiscogsArtist> {
  return discogsFetch<DiscogsArtist>(`/artists/${artistId}`);
}

/** Fetch all releases for an artist (paginated). */
export async function fetchDiscogsArtistReleases(
  artistId: number,
  page = 1,
  perPage = 100,
): Promise<DiscogsReleasesPage> {
  return discogsFetch<DiscogsReleasesPage>(
    `/artists/${artistId}/releases?sort=year&sort_order=desc&page=${page}&per_page=${perPage}`,
  );
}

/** Fetch full release details (tracklist + credits). */
export async function fetchDiscogsRelease(
  releaseId: number,
): Promise<DiscogsRelease> {
  return discogsFetch<DiscogsRelease>(`/releases/${releaseId}`);
}

/** Fetch master release (canonical version). */
export async function fetchDiscogsMaster(
  masterId: number,
): Promise<DiscogsMaster> {
  return discogsFetch<DiscogsMaster>(`/masters/${masterId}`);
}

// ── Discogs response types ──────────────────────────────────

export interface DiscogsArtist {
  id: number;
  name: string;
  namevariations?: string[];
  realname?: string;
  profile?: string;
  urls?: string[];
  members?: Array<{
    id: number;
    name: string;
    active?: boolean;
    resource_url: string;
  }>;
  groups?: Array<{
    id: number;
    name: string;
    active?: boolean;
    resource_url: string;
  }>;
  images?: Array<{
    type: string;
    uri: string;
    uri150: string;
    width: number;
    height: number;
  }>;
  data_quality?: string;
}

export interface DiscogsReleaseShort {
  id: number;
  type: "release" | "master";
  main_release?: number;
  title: string;
  year?: number;
  artist: string;
  role: string;
  resource_url: string;
  thumb?: string;
  format?: string;
  label?: string;
  status?: string;
}

export interface DiscogsReleasesPage {
  pagination: {
    page: number;
    pages: number;
    per_page: number;
    items: number;
  };
  releases: DiscogsReleaseShort[];
}

export interface DiscogsCredit {
  name: string;
  anv: string;
  join: string;
  role: string;
  tracks: string;
  id: number;
  resource_url: string;
}

export interface DiscogsTrack {
  position: string;
  type_: string;
  title: string;
  duration: string;
  extraartists?: DiscogsCredit[];
}

export interface DiscogsRelease {
  id: number;
  title: string;
  year?: number;
  released?: string;
  country?: string;
  artists?: DiscogsCredit[];
  extraartists?: DiscogsCredit[];
  tracklist?: DiscogsTrack[];
  genres?: string[];
  styles?: string[];
  labels?: Array<{ id: number; name: string; catno: string }>;
  images?: Array<{
    type: string;
    uri: string;
    uri150: string;
    width: number;
    height: number;
  }>;
  master_id?: number;
  master_url?: string;
  data_quality?: string;
}

export interface DiscogsMaster {
  id: number;
  title: string;
  year?: number;
  artists?: DiscogsCredit[];
  tracklist?: DiscogsTrack[];
  genres?: string[];
  styles?: string[];
  images?: Array<{
    type: string;
    uri: string;
    uri150: string;
  }>;
  main_release: number;
  main_release_url: string;
}
