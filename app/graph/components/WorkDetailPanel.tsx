"use client";

import { useState, useEffect } from "react";

// ── Interfaces ──────────────────────────────────────────────

interface WorkDetailPanelProps {
  workId: string | null;
  onClose: () => void;
  onEntityClick: (entityId: string) => void;
  /** Navigate to another work (e.g. parent album or child track) */
  onWorkClick: (workId: string) => void;
}

interface WorkCredit {
  creditId: string;
  role: string;
  source: string;
  confidence: number;
  entityId: string;
  entityName: string;
  entityType: string;
  entityImage: string | null;
  entityCountry: string | null;
}

interface ParentRelease {
  id: string;
  title: string;
  type: string;
  date: string | null;
  imageUrl: string | null;
}

interface ChildRecording {
  id: string;
  title: string;
  date: string | null;
}

interface WorkDetail {
  work: {
    id: string;
    title: string;
    type: "release" | "recording";
    date: string | null;
    imageUrl: string | null;
    externalLinks: Record<string, string>;
  };
  credits: WorkCredit[];
  parentRelease: ParentRelease | null;
  children: ChildRecording[];
}

// ── Constants ───────────────────────────────────────────────

const ROLE_LABELS: Record<string, string> = {
  producer: "Producteur",
  co_producer: "Co-Producteur",
  executive_producer: "Exec. Producteur",
  featured: "Feat.",
  mixing: "Mixage",
  mastering: "Mastering",
  writer: "Auteur",
  composer: "Compositeur",
  performer: "Interprète",
  arranger: "Arrangeur",
  vocalist: "Voix",
  instrumentalist: "Instrumentiste",
};

const ROLE_ICONS: Record<string, string> = {
  producer: "🎛️",
  co_producer: "🎛️",
  executive_producer: "🎛️",
  featured: "🎤",
  mixing: "🎚️",
  mastering: "💿",
  writer: "✍️",
  composer: "🎼",
  performer: "🎤",
  arranger: "🎹",
  vocalist: "🎤",
  instrumentalist: "🎸",
};

const TYPE_LABELS: Record<string, string> = {
  artist: "Artiste",
  producer: "Producteur",
  person: "Personne",
  group: "Groupe",
  label: "Label",
};

// ── Component ───────────────────────────────────────────────

export default function WorkDetailPanel({
  workId,
  onClose,
  onEntityClick,
  onWorkClick,
}: WorkDetailPanelProps) {
  const [detail, setDetail] = useState<WorkDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!workId) {
      setDetail(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/work/${workId}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [workId]);

  if (!workId) return null;

  // Group credits by role
  const creditsByRole = new Map<string, WorkCredit[]>();
  for (const c of detail?.credits ?? []) {
    const list = creditsByRole.get(c.role) ?? [];
    list.push(c);
    creditsByRole.set(c.role, list);
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* ── Header ───────────────────────────────────────── */}
      <div className="shrink-0 border-b border-zinc-800 p-4">
        <div className="flex items-start justify-between">
          <div className="min-w-0 flex-1">
            {loading ? (
              <div className="h-6 w-40 animate-pulse rounded bg-zinc-800" />
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-lg">
                    {detail?.work.type === "release" ? "💿" : "🎵"}
                  </span>
                  <h2 className="truncate text-lg font-bold text-white">
                    {detail?.work.title ?? "…"}
                  </h2>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs capitalize text-zinc-300">
                    {detail?.work.type === "release" ? "Album / Release" : "Recording"}
                  </span>
                  {detail?.work.date && (
                    <span className="text-xs text-zinc-500">
                      {detail.work.date.slice(0, 4)}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-2 shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-white"
          >
            ✕
          </button>
        </div>
      </div>

      {/* ── Scrollable content ───────────────────────────── */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading && (
          <div className="flex items-center gap-2 pt-8 text-sm text-zinc-500 justify-center">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-700 border-t-violet-400" />
            Chargement…
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-900/50 bg-red-950/30 px-4 py-3 text-center">
            <p className="text-sm text-red-400">Erreur: {error}</p>
          </div>
        )}

        {detail && !loading && (
          <div className="space-y-5">
            {/* ── Parent album (if recording) ────────── */}
            {detail.parentRelease && (
              <div>
                <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Album parent
                </h3>
                <button
                  type="button"
                  onClick={() => onWorkClick(detail.parentRelease!.id)}
                  className="flex w-full items-center gap-3 rounded-lg border border-zinc-800/50 bg-zinc-900 px-3 py-2.5 text-left hover:bg-zinc-800 transition-colors"
                >
                  <span className="text-lg">💿</span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-white truncate">
                      {detail.parentRelease.title}
                    </div>
                    {detail.parentRelease.date && (
                      <div className="text-[10px] text-zinc-500">
                        {detail.parentRelease.date.slice(0, 4)}
                      </div>
                    )}
                  </div>
                  <span className="shrink-0 text-[10px] text-violet-400">Voir →</span>
                </button>
              </div>
            )}

            {/* ── Credits / Artists ───────────────────── */}
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Crédits ({detail.credits.length})
              </h3>

              {detail.credits.length === 0 ? (
                <p className="text-sm text-zinc-600">Aucun crédit enregistré</p>
              ) : (
                <div className="space-y-3">
                  {[...creditsByRole.entries()].map(([role, credits]) => (
                    <div key={role}>
                      <div className="mb-1 flex items-center gap-1.5 text-xs text-zinc-500">
                        <span>{ROLE_ICONS[role] ?? "🎵"}</span>
                        <span className="font-semibold uppercase tracking-wider">
                          {ROLE_LABELS[role] ?? role}
                        </span>
                      </div>
                      <ul className="space-y-1">
                        {credits.map((c) => (
                          <li key={c.creditId}>
                            <button
                              type="button"
                              onClick={() => onEntityClick(c.entityId)}
                              className="flex w-full items-center gap-2 rounded-md bg-zinc-900 px-3 py-2 text-left text-sm hover:bg-zinc-800 transition-colors"
                            >
                              <span className="text-zinc-600 text-xs">
                                {c.entityType === "group" ? "👥" : c.entityType === "label" ? "🏷️" : "🎤"}
                              </span>
                              <span className="min-w-0 flex-1 font-medium text-white truncate">
                                {c.entityName}
                              </span>
                              <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-500">
                                {TYPE_LABELS[c.entityType] ?? c.entityType}
                              </span>
                              {c.entityCountry && (
                                <span className="shrink-0 text-[10px] text-zinc-600">{c.entityCountry}</span>
                              )}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ── Tracklist (if release with children) ── */}
            {detail.children.length > 0 && (
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Titres ({detail.children.length})
                </h3>
                <ul className="space-y-0.5">
                  {detail.children.map((ch, idx) => (
                    <li key={ch.id}>
                      <button
                        type="button"
                        onClick={() => onWorkClick(ch.id)}
                        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-zinc-800/50 transition-colors"
                      >
                        <span className="w-5 shrink-0 text-right text-[10px] tabular-nums text-zinc-600">
                          {idx + 1}
                        </span>
                        <span className="min-w-0 flex-1 text-zinc-300 truncate">{ch.title}</span>
                        {ch.date && (
                          <span className="shrink-0 text-[10px] text-zinc-600">{ch.date.slice(0, 4)}</span>
                        )}
                        <span className="shrink-0 text-[10px] text-violet-400/60">→</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* ── External links ─────────────────────── */}
            {detail.work.externalLinks && Object.keys(detail.work.externalLinks).length > 0 && (
              <div>
                <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Liens externes
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(detail.work.externalLinks).map(([label, url]) => (
                    <a
                      key={label}
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-full bg-zinc-800 px-2.5 py-1 text-[10px] font-medium capitalize text-violet-400 hover:bg-zinc-700 transition-colors"
                    >
                      {label} ↗
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
