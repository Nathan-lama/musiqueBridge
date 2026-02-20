"use client";

import type { GraphEdge } from "@/lib/types/graph";

interface EdgePanelProps {
  edge: GraphEdge | null;
  /** Map of entity ID → entity name for display */
  entityNames: Map<string, string>;
  onClose: () => void;
}

const TYPE_LABELS: Record<string, string> = {
  produced_by: "Produced by",
  featuring: "Featuring",
  collaboration: "Collaboration",
  mixing: "Mixing",
  mastering: "Mastering",
  songwriting: "Songwriting",
  member_of: "Member of",
  label: "Label",
  mentored_by: "Mentored by",
  sampled_by: "Sampled by",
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

export default function EdgePanel({ edge, entityNames, onClose }: EdgePanelProps) {
  if (!edge) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center">
        <div className="mb-3 text-3xl">🔗</div>
        <p className="text-sm text-zinc-500">
          Click a link to see why it exists
        </p>
      </div>
    );
  }

  const sourceName = entityNames.get(edge.source) ?? edge.source;
  const targetName = entityNames.get(edge.target) ?? edge.target;
  const icon = TYPE_ICONS[edge.type] ?? "🔗";
  const label = TYPE_LABELS[edge.type] ?? edge.type;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="border-b border-zinc-800 p-4">
        <div className="flex items-start justify-between">
          <h2 className="text-base font-bold text-white">
            Pourquoi ce lien ?
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="ml-2 shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-white"
          >
            ✕
          </button>
        </div>

        {/* Edge summary */}
        <div className="mt-3 flex items-center gap-2 text-sm">
          <span className="font-medium text-violet-300">{sourceName}</span>
          <span className="text-zinc-500">→</span>
          <span className="font-medium text-violet-300">{targetName}</span>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-300">
            {icon} {label}
          </span>
          <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-xs text-zinc-400">
            Weight: {edge.weight.toFixed(1)}
          </span>
          {edge.firstYear && (
            <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-xs text-zinc-400">
              {edge.firstYear}{edge.lastYear && edge.lastYear !== edge.firstYear ? `–${edge.lastYear}` : ""}
            </span>
          )}
        </div>
      </div>

      {/* Evidence list */}
      <div className="flex-1 overflow-y-auto p-4">
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Evidence ({edge.evidence.length})
        </h3>

        {edge.evidence.length === 0 ? (
          <p className="text-sm text-zinc-600">No evidence records yet.</p>
        ) : (
          <ul className="space-y-3">
            {edge.evidence.map((ev, i) => (
              <li
                key={i}
                className="rounded-lg border border-zinc-800 bg-zinc-900 p-3"
              >
                {ev.workTitle && (
                  <div className="mb-1 font-medium text-white text-sm">
                    {ev.workTitle}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 text-xs">
                  {ev.role && (
                    <span className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-400">
                      {ev.role}
                    </span>
                  )}
                  {ev.year && (
                    <span className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-400">
                      {ev.year}
                    </span>
                  )}
                </div>
                {ev.note && (
                  <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                    {ev.note}
                  </p>
                )}
                {ev.sourceUrl && (
                  <a
                    href={ev.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1.5 inline-block text-xs text-violet-400 hover:text-violet-300"
                  >
                    Source ↗
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
