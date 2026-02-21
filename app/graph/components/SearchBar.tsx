"use client";

import { useState, useRef, useEffect, useCallback } from "react";

interface SearchResult {
  id: string;
  name: string;
  type: string;
  image_url: string | null;
  country: string | null;
  start_year: number | null;
  source?: "local" | "musicbrainz";
  mbid?: string;
  disambiguation?: string;
}

interface SearchBarProps {
  onSelect: (entity: SearchResult) => void;
  onImportDone?: () => void;
  /** Called periodically (~8s) while ingest is running so the graph updates live */
  onLiveUpdate?: () => void;
  placeholder?: string;
}

interface IngestProgress {
  entityId: string;
  entityName: string;
  status: "running" | "done" | "error";
  step: string;
  works: number;
  credits: number;
  edges: number;
  discovered: number;
  elapsed: number;
  error?: string;
}

/** Minimum interval between live graph refreshes during ingest (ms) */
const LIVE_REFRESH_INTERVAL = 8000;

export default function SearchBar({ onSelect, onImportDone, onLiveUpdate, placeholder = "Search artists, producers…" }: SearchBarProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState<string | null>(null); // mbid being imported
  const [resyncing, setResyncing] = useState<string | null>(null); // entity id being resynced
  const [syncing, setSyncing] = useState(false); // background credit sync in progress
  const [progress, setProgress] = useState<IngestProgress | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval>>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastLiveRefreshRef = useRef<number>(0);

  // ── Progress polling ───────────────────────────────────────
  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const startPolling = useCallback((entityId: string) => {
    stopPolling();
    setSyncing(true);
    setProgress(null);
    lastLiveRefreshRef.current = Date.now();
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/ingest-bg/progress?entityId=${entityId}`);
        const data = await res.json();
        const p: IngestProgress | null = data.progress;
        if (p) {
          setProgress(p);
          if (p.status === "done" || p.status === "error") {
            stopPolling();
            // Keep the final status visible for 3s then fade
            setTimeout(() => {
              setSyncing(false);
              setProgress(null);
            }, 3000);
            if (p.status === "done") {
              onImportDone?.();
            }
          } else {
            // Live refresh: periodically update the graph while ingest is running
            const now = Date.now();
            if (now - lastLiveRefreshRef.current >= LIVE_REFRESH_INTERVAL) {
              lastLiveRefreshRef.current = now;
              onLiveUpdate?.();
            }
          }
        }
      } catch {
        // network error — keep polling
      }
    }, 1500);
  }, [stopPolling, onImportDone, onLiveUpdate]);

  // Cleanup on unmount
  useEffect(() => () => stopPolling(), [stopPolling]);

  // ── Resume polling on mount if there's an active job ──────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/ingest-bg/progress");
        const data = await res.json();
        const active: IngestProgress[] = data.active ?? [];
        if (!cancelled && active.length > 0) {
          // Resume polling the first active job
          const job = active[0];
          setProgress(job);
          setSyncing(true);
          startPolling(job.entityId);
        }
      } catch {
        // ignore — no active jobs
      }
    })();
    return () => { cancelled = true; };
  }, [startPolling]);

  const search = useCallback(async (q: string) => {
    if (q.length < 2) {
      setResults([]);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=10`);
      const data = await res.json();
      setResults(data.results ?? []);
      setIsOpen(true);
    } catch {
      setResults([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleChange = (value: string) => {
    setQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => search(value), 250);
  };

  const handleSelect = async (r: SearchResult) => {
    // If this is a MusicBrainz external result, quick-import then background-sync
    if (r.source === "musicbrainz" && r.mbid) {
      setImporting(r.mbid);
      try {
        // Phase 1: Quick import (entity only)
        const res = await fetch("/api/ingest-quick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mbid: r.mbid }),
        });
        const data = await res.json();
        if (data.ok && data.entity) {
          setQuery(data.entity.name);
          setIsOpen(false);
          setImporting(null);
          onSelect(data.entity);

          // Phase 2: Try local ETL first (instant), fall back to API-based
          startPolling(data.entity.id);

          // Try local MusicBrainz DB first
          const localRes = await fetch("/api/ingest-local", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mbid: r.mbid }),
          }).catch(() => null);

          if (localRes && localRes.status === 202) {
            // Local ETL started — poll its progress
            console.log("[search] Local ETL started for", r.mbid);
          } else if (data.hasRelations) {
            // Fall back to API-based background ingest
            console.log("[search] Falling back to API-based ingest for", r.mbid);
            fetch("/api/ingest-bg", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ mbid: r.mbid, entityId: data.entity.id }),
            }).catch(() => {
              stopPolling();
              setSyncing(false);
            });
          }
          return;
        }
      } catch {
        // fall through
      }
      setImporting(null);
      return;
    }

    setQuery(r.name);
    setIsOpen(false);
    onSelect(r);
  };

  const handleResync = async (e: React.MouseEvent, r: SearchResult) => {
    e.stopPropagation();
    if (!r.mbid) return;            // no MusicBrainz id → nothing to resync
    setResyncing(r.id);
    setIsOpen(false);
    setQuery(r.name);

    // Select the entity immediately so the graph focuses on it
    onSelect(r);

    // Start progress polling
    startPolling(r.id);

    try {
      // Launch the full background ETL (same as import Phase 2)
      const res = await fetch("/api/ingest-local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mbid: r.mbid }),
      });
      if (!res.ok) {
        console.error("[resync] ingest-local failed:", res.status);
        stopPolling();
        setSyncing(false);
      }
    } catch {
      stopPolling();
      setSyncing(false);
    }
    setResyncing(null);
  };

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const typeIcon = (type: string) => {
    switch (type) {
      case "artist": return "🎤";
      case "producer": return "🎛️";
      case "group": return "👥";
      case "label": return "🏷️";
      default: return "🎵";
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <svg
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
          />
        </svg>
        <input
          type="text"
          value={query}
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => results.length > 0 && setIsOpen(true)}
          placeholder={placeholder}
          className="w-full rounded-lg border border-zinc-700 bg-zinc-900 py-2 pl-10 pr-3 text-sm text-white placeholder:text-zinc-500 focus:border-violet-500 focus:outline-none focus:ring-1 focus:ring-violet-500"
        />
        {loading && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-600 border-t-violet-400" />
          </div>
        )}
      </div>

      {syncing && (
        <div className="mt-1 rounded-md border border-violet-500/20 bg-violet-950/30 px-2.5 py-1.5">
          <div className="flex items-center gap-1.5">
            {progress?.status === "done" ? (
              <span className="text-[11px] text-emerald-400">✓</span>
            ) : progress?.status === "error" ? (
              <span className="text-[11px] text-red-400">✗</span>
            ) : (
              <div className="h-2.5 w-2.5 animate-spin rounded-full border-[1.5px] border-violet-400/30 border-t-violet-400" />
            )}
            <span className="text-[11px] font-medium text-violet-300/90">
              {progress ? progress.step : "Synchronisation des crédits en arrière-plan…"}
            </span>
            {progress && progress.elapsed > 0 && (
              <span className="ml-auto text-[10px] tabular-nums text-zinc-500">
                {progress.elapsed}s
              </span>
            )}
          </div>
          {progress && progress.status === "running" && (
            <div className="mt-1 flex gap-3 text-[10px] text-zinc-500">
              {progress.works > 0 && <span>{progress.works} œuvres</span>}
              {progress.credits > 0 && <span>{progress.credits} crédits</span>}
              {progress.edges > 0 && <span>{progress.edges} liens</span>}
              {progress.discovered > 1 && <span>{progress.discovered} artistes</span>}
            </div>
          )}
          {progress?.status === "done" && (
            <div className="mt-0.5 text-[10px] text-emerald-400/70">
              {progress.works} œuvres · {progress.credits} crédits · {progress.edges} liens · {progress.elapsed}s
            </div>
          )}
          {progress?.status === "error" && (
            <div className="mt-0.5 text-[10px] text-red-400/70">
              {progress.error ?? "Erreur inconnue"}
            </div>
          )}
        </div>
      )}

      {isOpen && results.length > 0 && (
        <ul className="absolute z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl">
          {results.map((r) => {
            const isExternal = r.source === "musicbrainz";
            const isImportingThis = importing === r.mbid;
            const isResyncingThis = resyncing === r.id;
            const isBusy = isImportingThis || isResyncingThis;
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => handleSelect(r)}
                  disabled={isBusy}
                  className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-zinc-800 ${isBusy ? "opacity-50" : ""}`}
                >
                  <span className="text-base">{typeIcon(r.type)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 truncate font-medium text-white">
                      {r.name}
                      {isExternal && (
                        <span className="shrink-0 rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-violet-300">
                          MusicBrainz
                        </span>
                      )}
                    </div>
                    <div className="truncate text-xs text-zinc-500">
                      {r.type}{r.country ? ` · ${r.country}` : ""}{r.start_year ? ` · ${r.start_year}` : ""}
                      {r.disambiguation ? ` — ${r.disambiguation}` : ""}
                    </div>
                  </div>
                  {isExternal && !isBusy && (
                    <span className="shrink-0 text-xs text-violet-400">+ Importer</span>
                  )}
                  {!isExternal && !isBusy && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(e) => handleResync(e, r)}
                      onKeyDown={(e) => { if (e.key === "Enter") handleResync(e as unknown as React.MouseEvent, r); }}
                      className="shrink-0 rounded px-1.5 py-0.5 text-xs text-zinc-400 hover:bg-zinc-700 hover:text-violet-300"
                      title="Re-sync credits from MusicBrainz"
                    >
                      ↻ Re-sync
                    </span>
                  )}
                  {isBusy && (
                    <div className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-zinc-600 border-t-violet-400" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {isOpen && results.length === 0 && query.length >= 2 && !loading && (
        <div className="absolute z-50 mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-3 text-center text-sm text-zinc-500 shadow-xl">
          Aucun résultat pour &ldquo;{query}&rdquo;
        </div>
      )}
    </div>
  );
}
