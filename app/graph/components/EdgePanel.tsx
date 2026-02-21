"use client";

import { useState, useEffect } from "react";
import type { GraphEdge } from "@/lib/types/graph";

interface EdgePanelProps {
  edge: GraphEdge | null;
  /** Map of entity ID → entity name for display */
  entityNames: Map<string, string>;
  onClose: () => void;
  /** Navigate to an entity (click on a name) */
  onEntityClick?: (entityId: string) => void;
  /** Navigate to a work detail */
  onWorkClick?: (workId: string) => void;
}

interface RoleInfo {
  entity_id: string;
  entity_name: string;
  role: string;
}

interface EvidenceDetail {
  work_id: string;
  work_title: string;
  work_type: string;
  work_date: string | null;
  roles: RoleInfo[];
  year: number | null;
  source_url: string | null;
  note: string | null;
}

interface ExplainData {
  edge: {
    id: string;
    source: string;
    target: string;
    type: string;
    weight: number;
    first_year: number | null;
    last_year: number | null;
  };
  source_entity: { id: string; name: string; type: string; score_final: number } | null;
  target_entity: { id: string; name: string; type: string; score_final: number } | null;
  evidence_count: number;
  evidence: EvidenceDetail[];
}

const TYPE_LABELS: Record<string, string> = {
  produced_by: "Production",
  featuring: "Featuring",
  collaboration: "Collaboration",
  mixing: "Mixage",
  mastering: "Mastering",
  songwriting: "Écriture",
  member_of: "Membre de",
  label: "Label",
  mentored_by: "Mentorat",
  sampled_by: "Sample",
};

const TYPE_ICONS: Record<string, string> = {
  produced_by: "🎛️",
  featuring: "🎤",
  collaboration: "🤝",
  mixing: "🎚️",
  mastering: "💿",
  songwriting: "✍️",
  member_of: "👥",
  label: "🏷️",
  mentored_by: "🎓",
  sampled_by: "🔁",
};

const ROLE_LABELS: Record<string, string> = {
  producer: "Producteur",
  co_producer: "Co-producteur",
  executive_producer: "Producteur exécutif",
  featured: "Featuring",
  performer: "Interprète",
  vocalist: "Voix",
  instrumentalist: "Instrumentiste",
  writer: "Auteur",
  composer: "Compositeur",
  arranger: "Arrangeur",
  mixing: "Mixage",
  mastering: "Mastering",
};

const WORK_TYPE_ICONS: Record<string, string> = {
  release: "💿",
  recording: "🎵",
};

export default function EdgePanel({ edge, entityNames, onClose, onEntityClick, onWorkClick }: EdgePanelProps) {
  const [detail, setDetail] = useState<ExplainData | null>(null);
  const [loading, setLoading] = useState(false);

  // Fetch rich evidence when edge changes
  useEffect(() => {
    if (!edge) { setDetail(null); return; }
    setLoading(true);
    fetch(`/api/explain-edge?id=${edge.id}`)
      .then((r) => r.json())
      .then((data: ExplainData) => { setDetail(data); setLoading(false); })
      .catch(() => setLoading(false));
  }, [edge?.id, edge]);

  if (!edge) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center">
        <div className="mb-3 text-3xl">🔗</div>
        <p className="text-sm text-zinc-500">
          Cliquez sur un lien pour voir le détail
        </p>
      </div>
    );
  }

  const sourceName = detail?.source_entity?.name ?? entityNames.get(edge.source) ?? edge.source;
  const targetName = detail?.target_entity?.name ?? entityNames.get(edge.target) ?? edge.target;
  const icon = TYPE_ICONS[edge.type] ?? "🔗";
  const label = TYPE_LABELS[edge.type] ?? edge.type;

  // Group evidence by work type for the detail view
  const releases = detail?.evidence?.filter((ev) => ev.work_type === "release") ?? [];
  const recordings = detail?.evidence?.filter((ev) => ev.work_type !== "release") ?? [];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="border-b border-zinc-800 p-4">
        <div className="flex items-start justify-between">
          <h2 className="text-base font-bold text-white">
            Collaboration
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="ml-2 shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-white"
          >
            ✕
          </button>
        </div>

        {/* Entity names — clickable */}
        <div className="mt-3 flex items-center gap-2 text-sm">
          <button
            type="button"
            onClick={() => onEntityClick?.(edge.source)}
            className="font-semibold text-violet-300 hover:text-violet-200 hover:underline transition-colors"
          >
            {sourceName}
          </button>
          <span className="text-zinc-600">×</span>
          <button
            type="button"
            onClick={() => onEntityClick?.(edge.target)}
            className="font-semibold text-violet-300 hover:text-violet-200 hover:underline transition-colors"
          >
            {targetName}
          </button>
        </div>

        {/* Badges */}
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-300">
            {icon} {label}
          </span>
          <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-xs text-zinc-400">
            Poids: {edge.weight.toFixed(1)}
          </span>
          {edge.firstYear && (
            <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-xs text-zinc-400">
              {edge.firstYear}{edge.lastYear && edge.lastYear !== edge.firstYear ? `–${edge.lastYear}` : ""}
            </span>
          )}
          {detail && (
            <span className="rounded-full bg-violet-500/20 px-2.5 py-1 text-xs text-violet-300">
              {detail.evidence_count} œuvre{detail.evidence_count > 1 ? "s" : ""} en commun
            </span>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
            <span className="ml-2 text-sm text-zinc-500">Chargement…</span>
          </div>
        ) : detail ? (
          <>
            {/* Releases section */}
            {releases.length > 0 && (
              <section className="mb-5">
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  💿 Albums / Releases ({releases.length})
                </h3>
                <ul className="space-y-2">
                  {releases.map((ev) => (
                    <EvidenceCard
                      key={ev.work_id}
                      ev={ev}
                      sourceId={edge.source}
                      targetId={edge.target}
                      sourceName={sourceName}
                      targetName={targetName}
                      onWorkClick={onWorkClick}
                    />
                  ))}
                </ul>
              </section>
            )}

            {/* Recordings section */}
            {recordings.length > 0 && (
              <section>
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  🎵 Recordings ({recordings.length})
                </h3>
                <ul className="space-y-2">
                  {recordings.map((ev) => (
                    <EvidenceCard
                      key={ev.work_id}
                      ev={ev}
                      sourceId={edge.source}
                      targetId={edge.target}
                      sourceName={sourceName}
                      targetName={targetName}
                      onWorkClick={onWorkClick}
                    />
                  ))}
                </ul>
              </section>
            )}

            {detail?.evidence?.length === 0 && (
              <p className="text-center text-sm text-zinc-600 py-4">
                Aucune œuvre en commun trouvée.
              </p>
            )}
          </>
        ) : (
          /* Fallback: show basic evidence from graph data */
          <>
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Preuves ({edge.evidence.length})
            </h3>
            {edge.evidence.length === 0 ? (
              <p className="text-sm text-zinc-600">Pas encore de preuves.</p>
            ) : (
              <ul className="space-y-2">
                {edge.evidence.map((ev, i) => (
                  <li
                    key={i}
                    className="rounded-lg border border-zinc-800 bg-zinc-900 p-3"
                  >
                    {ev.workTitle && (
                      <div className="mb-1 font-medium text-white text-sm">
                        {ev.workId ? (
                          <button
                            type="button"
                            onClick={() => onWorkClick?.(ev.workId!)}
                            className="text-left hover:text-violet-300 hover:underline transition-colors"
                          >
                            {ev.workTitle}
                          </button>
                        ) : ev.workTitle}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2 text-xs">
                      {ev.role && (
                        <span className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-400">
                          {ROLE_LABELS[ev.role] ?? ev.role}
                        </span>
                      )}
                      {ev.year && (
                        <span className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-400">
                          {ev.year}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ── Evidence card sub-component ─────────────────────────────

function EvidenceCard({
  ev,
  sourceId,
  targetId,
  sourceName,
  targetName,
  onWorkClick,
}: {
  ev: EvidenceDetail;
  sourceId: string;
  targetId: string;
  sourceName: string;
  targetName: string;
  onWorkClick?: (workId: string) => void;
}) {
  const sourceRoles = ev.roles.filter((r) => r.entity_id === sourceId);
  const targetRoles = ev.roles.filter((r) => r.entity_id === targetId);

  return (
    <li className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 hover:border-zinc-700 transition-colors">
      {/* Work title — clickable */}
      <div className="flex items-start justify-between gap-2 mb-2">
        <button
          type="button"
          onClick={() => onWorkClick?.(ev.work_id)}
          className="text-left text-sm font-medium text-white hover:text-violet-300 hover:underline transition-colors leading-tight"
        >
          {WORK_TYPE_ICONS[ev.work_type] ?? "🎵"} {ev.work_title}
        </button>
        {ev.year && (
          <span className="shrink-0 rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-500 tabular-nums">
            {ev.year}
          </span>
        )}
      </div>

      {/* Who did what */}
      <div className="space-y-1.5">
        {sourceRoles.length > 0 && (
          <div className="flex items-start gap-2 text-xs">
            <span className="shrink-0 font-medium text-violet-400 mt-0.5 truncate max-w-[120px]" title={sourceName}>
              {sourceName}
            </span>
            <div className="flex flex-wrap gap-1">
              {sourceRoles.map((r, i) => (
                <span key={i} className="rounded bg-violet-500/15 px-1.5 py-0.5 text-violet-300">
                  {ROLE_LABELS[r.role] ?? r.role}
                </span>
              ))}
            </div>
          </div>
        )}
        {targetRoles.length > 0 && (
          <div className="flex items-start gap-2 text-xs">
            <span className="shrink-0 font-medium text-emerald-400 mt-0.5 truncate max-w-[120px]" title={targetName}>
              {targetName}
            </span>
            <div className="flex flex-wrap gap-1">
              {targetRoles.map((r, i) => (
                <span key={i} className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                  {ROLE_LABELS[r.role] ?? r.role}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </li>
  );
}
