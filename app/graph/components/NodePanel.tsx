"use client";

import { useState, useEffect, useMemo } from "react";
import type { GraphNode } from "@/lib/types/graph";
import { scoreTier } from "@/lib/graph/scoring";

// ── Interfaces ──────────────────────────────────────────────

interface NodePanelProps {
  node: GraphNode | null;
  onClose: () => void;
  onWorkClick: (workId: string) => void;
  /** Navigate to an edge detail (collaboration view) */
  onEdgeClick?: (edgeId: string) => void;
  /** Navigate to another entity */
  onEntityClick?: (entityId: string) => void;
}

interface WorkCredit {
  entityId: string;
  entityName: string;
  entityType: string;
  role: string;
}

interface ChildRecording {
  id: string;
  title: string;
  date: string | null;
}

interface DiscographyItem {
  creditId: string;
  workId: string;
  title: string;
  type: "release" | "recording";
  date: string | null;
  imageUrl: string | null;
  role: string;
  collaborators: WorkCredit[];
  children: ChildRecording[];
}

interface EntityDetail {
  entity: {
    id: string;
    name: string;
    type: string;
    bio: string | null;
    country: string | null;
    start_year: number | null;
    end_year: number | null;
    aliases: string[];
    image_url: string | null;
    external_ids: Record<string, string | number | undefined>;
    entity_scores: {
      score_quality: number;
      score_influence: number;
      score_centrality: number;
      score_final: number;
    } | null;
  };
  discography: {
    releases: DiscographyItem[];
    recordings: DiscographyItem[];
  };
  stats: {
    totalReleases: number;
    totalRecordings: number;
    totalCredits: number;
  };
  edges: {
    id: string;
    edge_type: string;
    weight: number;
    source_entity_id: string;
    target_entity_id: string;
    source_entity: { name: string; type: string } | null;
    target_entity: { name: string; type: string } | null;
  }[];
}

// ── Constants ───────────────────────────────────────────────

const TIER_STYLES: Record<string, string> = {
  legendary: "bg-amber-500/20 text-amber-300 border-amber-500/30",
  major: "bg-violet-500/20 text-violet-300 border-violet-500/30",
  notable: "bg-sky-500/20 text-sky-300 border-sky-500/30",
  emerging: "bg-zinc-500/20 text-zinc-300 border-zinc-500/30",
};

const TIER_ICONS: Record<string, string> = {
  legendary: "👑",
  major: "⭐",
  notable: "🔹",
  emerging: "🌱",
};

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

// ── Tab type ────────────────────────────────────────────────

type TabId = "discography" | "credits" | "connections";

// ── Component ───────────────────────────────────────────────

export default function NodePanel({ node, onClose, onWorkClick, onEdgeClick, onEntityClick }: NodePanelProps) {
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [resyncMsg, setResyncMsg] = useState<{ text: string; type: "ok" | "err" } | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("discography");
  const [expandedWork, setExpandedWork] = useState<string | null>(null);

  // Fetch entity detail
  const fetchDetail = async (entityId: string) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/entity/${entityId}`);
      const data = await r.json();
      setDetail(data);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!node) {
      setDetail(null);
      return;
    }

    setActiveTab("discography");
    setExpandedWork(null);
    setResyncMsg(null);
    fetchDetail(node.id);
  }, [node?.id]);

  const handleResync = async () => {
    if (!node) return;
    const mbid = detail?.entity?.external_ids?.musicbrainz;
    if (!mbid) {
      setResyncMsg({ text: "Pas de MusicBrainz ID — impossible de resynchroniser", type: "err" });
      return;
    }

    setResyncing(true);
    setResyncMsg(null);
    try {
      // Re-import via local ETL (Docker MusicBrainz DB)
      const res = await fetch("/api/ingest-local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mbid: String(mbid) }),
      });
      const data = await res.json();
      if (!data.ok) {
        setResyncMsg({ text: data.error ?? "Échec de la synchronisation", type: "err" });
        setResyncing(false);
        return;
      }

      // Wait a bit for the background ETL to complete, then refresh
      // (ingest-local returns 202 and runs in background)
      const entityId = data.entityId ?? node.id;

      // Poll until done (max ~30s)
      let attempts = 0;
      while (attempts < 20) {
        await new Promise((r) => setTimeout(r, 1500));
        attempts++;
        try {
          const prog = await fetch(`/api/etl-progress?entityId=${entityId}`);
          const pdata = await prog.json();
          if (pdata.progress?.status === "done") {
            setResyncMsg({
              text: `Synchronisé — ${pdata.progress.works ?? 0} œuvres, ${pdata.progress.credits ?? 0} crédits, ${pdata.progress.edges ?? 0} liens`,
              type: "ok",
            });
            break;
          } else if (pdata.progress?.status === "error") {
            setResyncMsg({ text: pdata.progress.error ?? "Erreur ETL", type: "err" });
            break;
          }
        } catch {
          // keep trying
        }
      }

      // Re-score this entity
      try {
        await fetch("/api/score", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityIds: [node.id] }),
        });
      } catch {
        // non-fatal
      }

      // Refresh the panel detail
      await fetchDetail(node.id);
    } catch {
      setResyncMsg({ text: "Erreur réseau", type: "err" });
    } finally {
      setResyncing(false);
    }
  };

  // Aggregate role counts for "credits" tab
  const roleCounts = useMemo(() => {
    if (!detail?.discography) return [];
    const all = [...detail.discography.releases, ...detail.discography.recordings];
    const map = new Map<string, number>();
    for (const item of all) {
      map.set(item.role, (map.get(item.role) ?? 0) + 1);
    }
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([role, count]) => ({ role, count }));
  }, [detail]);

  // Group recordings by role for "credits" tab
  const creditsByRole = useMemo(() => {
    if (!detail?.discography) return new Map<string, DiscographyItem[]>();
    const all = [...detail.discography.releases, ...detail.discography.recordings];
    const map = new Map<string, DiscographyItem[]>();
    for (const item of all) {
      const list = map.get(item.role) ?? [];
      list.push(item);
      map.set(item.role, list);
    }
    return map;
  }, [detail]);

  if (!node) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center">
        <div className="mb-3 text-3xl">🎵</div>
        <p className="text-sm text-zinc-500">Cliquez sur un nœud pour voir les détails</p>
      </div>
    );
  }

  const tier = scoreTier(node.scores.final);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* ── Header ───────────────────────────────────────── */}
      <div className="shrink-0 border-b border-zinc-800 p-4">
        <div className="flex items-start justify-between">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-bold text-white">{node.label}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs capitalize text-zinc-300">
                {node.type}
              </span>
              {node.country && (
                <span className="text-xs text-zinc-500">{node.country}</span>
              )}
              {node.startYear && (
                <span className="text-xs text-zinc-500">
                  {node.startYear}{node.endYear ? `–${node.endYear}` : "–"}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-2 shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-white"
          >
            ✕
          </button>
        </div>

        {/* Tier + stats */}
        <div className="mt-3 flex items-center gap-3">
          <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TIER_STYLES[tier]}`}>
            {TIER_ICONS[tier]} {tier.charAt(0).toUpperCase() + tier.slice(1)}
          </span>
          {detail?.stats && (
            <div className="flex items-center gap-2 text-[11px] text-zinc-500">
              <span>{detail.stats.totalReleases} releases</span>
              <span>·</span>
              <span>{detail.stats.totalRecordings} recordings</span>
              <span>·</span>
              <span>{detail.stats.totalCredits} crédits</span>
            </div>
          )}
        </div>

        {/* Scores */}
        <div className="mt-3 grid grid-cols-4 gap-1.5">
          <ScoreChip label="Qual." value={node.scores.quality} color="text-emerald-400" />
          <ScoreChip label="Infl." value={node.scores.influence} color="text-violet-400" />
          <ScoreChip label="Centr." value={node.scores.centrality} color="text-sky-400" />
          <ScoreChip label="Final" value={node.scores.final} color="text-amber-400" />
        </div>

        {/* Resync button */}
        <button
          type="button"
          onClick={handleResync}
          disabled={resyncing}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800/60 px-3 py-1.5 text-xs text-zinc-300 transition hover:border-sky-700 hover:bg-sky-950/30 hover:text-sky-300 disabled:opacity-50"
        >
          <span className={resyncing ? "animate-spin" : ""}>🔄</span>
          {resyncing ? "Synchronisation…" : "Resynchroniser"}
        </button>
        {resyncMsg && (
          <p className={`mt-1 text-[11px] ${resyncMsg.type === "ok" ? "text-emerald-400" : "text-red-400"}`}>
            {resyncMsg.text}
          </p>
        )}

        {/* Tabs */}
        <div className="mt-3 flex gap-1">
          {([
            { id: "discography" as TabId, label: "Discographie", icon: "💿" },
            { id: "credits" as TabId, label: "Crédits", icon: "🎛️" },
            { id: "connections" as TabId, label: "Liens", icon: "🔗" },
          ]).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${activeTab === tab.id
                  ? "bg-violet-600/20 text-violet-300"
                  : "bg-zinc-900 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300"
                }`}
            >
              {tab.icon} {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Scrollable content ───────────────────────────── */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="flex items-center gap-2 pt-8 text-sm text-zinc-500 justify-center">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-700 border-t-violet-400" />
            Chargement…
          </div>
        ) : (
          <>
            {/* ── Discography tab ──────────────────────── */}
            {activeTab === "discography" && detail?.discography && (
              <div className="space-y-5">
                {/* Bio */}
                {detail.entity.bio && (
                  <div>
                    <p className="text-sm leading-relaxed text-zinc-400">{detail.entity.bio}</p>
                  </div>
                )}

                {/* Releases */}
                {detail.discography.releases.length > 0 && (
                  <DiscographySection
                    title={`Albums & Releases (${detail.discography.releases.length})`}
                    items={detail.discography.releases}
                    expandedWork={expandedWork}
                    onToggle={setExpandedWork}
                    onWorkClick={onWorkClick}
                  />
                )}

                {/* Recordings */}
                {detail.discography.recordings.length > 0 && (
                  <DiscographySection
                    title={`Recordings (${detail.discography.recordings.length})`}
                    items={detail.discography.recordings}
                    expandedWork={expandedWork}
                    onToggle={setExpandedWork}
                    onWorkClick={onWorkClick}
                  />
                )}

                {detail.discography.releases.length === 0 && detail.discography.recordings.length === 0 && (
                  <p className="text-center text-sm text-zinc-600 pt-4">Aucune discographie importée</p>
                )}
              </div>
            )}

            {/* ── Credits tab ──────────────────────────── */}
            {activeTab === "credits" && (
              <div className="space-y-4">
                {/* Role breakdown */}
                {roleCounts.length > 0 && (
                  <div className="grid grid-cols-2 gap-1.5">
                    {roleCounts.map(({ role, count }) => (
                      <div
                        key={role}
                        className="flex items-center justify-between rounded-md bg-zinc-900 px-3 py-2"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm">{ROLE_ICONS[role] ?? "🎵"}</span>
                          <span className="text-xs text-zinc-300">{ROLE_LABELS[role] ?? role}</span>
                        </div>
                        <span className="text-xs font-bold text-white">{count}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Credits by role */}
                {[...creditsByRole.entries()].map(([role, items]) => (
                  <div key={role}>
                    <h4 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      {ROLE_ICONS[role] ?? "🎵"} {ROLE_LABELS[role] ?? role} ({items.length})
                    </h4>
                    <ul className="space-y-1">
                      {items.map((item) => (
                        <li key={item.creditId}>
                          <button
                            type="button"
                            onClick={() => onWorkClick(item.workId)}
                            className="flex w-full items-center gap-2 rounded-md bg-zinc-900 px-3 py-2 text-left text-sm hover:bg-zinc-800 transition-colors"
                          >
                            <span className="text-[10px] text-zinc-600">
                              {item.type === "release" ? "💿" : "🎵"}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-white">{item.title}</span>
                            {item.date && (
                              <span className="shrink-0 text-[10px] text-zinc-600">{item.date.slice(0, 4)}</span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}

                {roleCounts.length === 0 && (
                  <p className="text-center text-sm text-zinc-600 pt-4">Aucun crédit</p>
                )}
              </div>
            )}

            {/* ── Connections tab ──────────────────────── */}
            {activeTab === "connections" && detail?.edges && (
              <div>
                {detail.edges.length > 0 ? (
                  <ul className="space-y-1.5">
                    {detail.edges.map((e) => {
                      const other =
                        e.source_entity_id === node.id
                          ? e.target_entity
                          : e.source_entity;
                      const otherId =
                        e.source_entity_id === node.id
                          ? e.target_entity_id
                          : e.source_entity_id;
                      return (
                        <li
                          key={e.id}
                          className="flex items-center justify-between rounded-md bg-zinc-900 px-3 py-2 text-sm group"
                        >
                          <button
                            className="font-medium text-white truncate hover:text-violet-400 transition-colors text-left"
                            title="Voir cet artiste"
                            onClick={() => onEntityClick?.(otherId)}
                          >
                            {other?.name ?? "?"}
                          </button>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                              {e.edge_type.replace(/_/g, " ")}
                            </span>
                            <span className="text-xs text-zinc-500">
                              {e.weight.toFixed(1)}
                            </span>
                            <button
                              className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-violet-400 hover:bg-violet-900/40 transition-colors opacity-0 group-hover:opacity-100"
                              title="Voir les collaborations"
                              onClick={() => onEdgeClick?.(e.id)}
                            >
                              détails
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-center text-sm text-zinc-600 pt-4">Aucune connexion</p>
                )}
              </div>
            )}

            {/* Aliases */}
            {detail?.entity?.aliases && detail.entity.aliases.length > 0 && activeTab === "discography" && (
              <div className="mt-5">
                <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">Aussi connu comme</h3>
                <div className="flex flex-wrap gap-1.5">
                  {detail.entity.aliases.map((a, i) => (
                    <span key={i} className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      {a}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* External links */}
            {detail?.entity?.external_ids && activeTab === "discography" && (
              <ExternalLinks ids={detail.entity.external_ids} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────

function ScoreChip({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex flex-col items-center rounded-md bg-zinc-900 px-1 py-1.5">
      <span className={`text-sm font-bold tabular-nums ${color}`}>
        {Math.round(value * 100)}
      </span>
      <span className="text-[10px] text-zinc-600">{label}</span>
    </div>
  );
}

function DiscographySection({
  title,
  items,
  expandedWork,
  onToggle,
  onWorkClick,
}: {
  title: string;
  items: DiscographyItem[];
  expandedWork: string | null;
  onToggle: (id: string | null) => void;
  onWorkClick: (workId: string) => void;
}) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
        {title}
      </h3>
      <ul className="space-y-1">
        {items.map((item) => {
          const isExpanded = expandedWork === item.workId;
          return (
            <li key={item.creditId} className="rounded-lg border border-zinc-800/50 bg-zinc-900/50">
              {/* Main row */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onToggle(isExpanded ? null : item.workId)}
                  className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm hover:bg-zinc-800/50 rounded-lg transition-colors"
                >
                  <span className="text-zinc-600 text-[10px] shrink-0">
                    {isExpanded ? "▾" : "▸"}
                  </span>
                  <span className="min-w-0 flex-1 font-medium text-white truncate">
                    {item.title}
                  </span>
                  {item.date && (
                    <span className="shrink-0 text-[10px] tabular-nums text-zinc-600">
                      {item.date.slice(0, 4)}
                    </span>
                  )}
                  <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    {ROLE_LABELS[item.role] ?? item.role}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onWorkClick(item.workId)}
                  className="shrink-0 mr-2 rounded px-1.5 py-0.5 text-[10px] text-violet-400 hover:bg-violet-500/10 transition-colors"
                  title="Voir le détail complet"
                >
                  Détail →
                </button>
              </div>

              {/* Expanded details */}
              {isExpanded && (
                <div className="border-t border-zinc-800/50 px-3 py-2 space-y-2">
                  {/* Collaborators */}
                  {item.collaborators.length > 0 && (
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Collaborateurs
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {item.collaborators.map((c, i) => (
                          <span
                            key={`${c.entityId}-${c.role}-${i}`}
                            className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2 py-0.5 text-[10px]"
                          >
                            <span className="text-white">{c.entityName}</span>
                            <span className="text-zinc-500">{ROLE_LABELS[c.role] ?? c.role}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Child recordings (for releases) */}
                  {item.children.length > 0 && (
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Titres ({item.children.length})
                      </span>
                      <ul className="mt-1 space-y-0.5">
                        {item.children.map((ch) => (
                          <li key={ch.id}>
                            <button
                              type="button"
                              onClick={() => onWorkClick(ch.id)}
                              className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] hover:bg-zinc-800 transition-colors"
                            >
                              <span className="text-zinc-600">🎵</span>
                              <span className="text-zinc-300 truncate">{ch.title}</span>
                              {ch.date && (
                                <span className="ml-auto text-zinc-600 shrink-0">{ch.date.slice(0, 4)}</span>
                              )}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {item.collaborators.length === 0 && item.children.length === 0 && (
                    <p className="text-[10px] text-zinc-600">Pas de détails supplémentaires</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ExternalLinks({ ids }: { ids: Record<string, string | number | undefined> }) {
  const links: { label: string; url: string }[] = [];
  if (ids.musicbrainz) links.push({ label: "MusicBrainz", url: `https://musicbrainz.org/artist/${ids.musicbrainz}` });
  if (ids.discogs) links.push({ label: "Discogs", url: `https://www.discogs.com/artist/${ids.discogs}` });
  if (ids.wikidata) links.push({ label: "Wikidata", url: `https://www.wikidata.org/wiki/${ids.wikidata}` });
  if (ids.spotify) links.push({ label: "Spotify", url: `https://open.spotify.com/artist/${ids.spotify}` });

  if (links.length === 0) return null;

  return (
    <div className="mt-5">
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">Liens externes</h3>
      <div className="flex flex-wrap gap-1.5">
        {links.map((l) => (
          <a
            key={l.label}
            href={l.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-zinc-800 px-2.5 py-1 text-[10px] font-medium text-violet-400 hover:bg-zinc-700 transition-colors"
          >
            {l.label} ↗
          </a>
        ))}
      </div>
    </div>
  );
}
