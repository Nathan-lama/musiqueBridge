"use client";

import type { FilterState } from "@/lib/types/filters";
import type { EdgeType } from "@/lib/supabase/types";
import { ALL_EDGE_TYPES } from "@/lib/types/filters";

interface FilterBarProps {
  filters: FilterState;
  onChange: (filters: FilterState) => void;
}

const EDGE_LABELS: Record<EdgeType, string> = {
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

const EDGE_ICONS: Record<EdgeType, string> = {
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

export default function FilterBar({ filters, onChange }: FilterBarProps) {
  const toggleEdgeType = (et: EdgeType) => {
    const current = filters.edgeTypes;
    const next = current.includes(et)
      ? current.filter((t) => t !== et)
      : [...current, et];
    onChange({ ...filters, edgeTypes: next });
  };

  return (
    <div className="space-y-5">
      {/* Edge types */}
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Link Types
        </h3>
        <div className="flex flex-wrap gap-1.5">
          {ALL_EDGE_TYPES.map((et) => {
            const active =
              filters.edgeTypes.length === 0 || filters.edgeTypes.includes(et);
            return (
              <button
                key={et}
                type="button"
                onClick={() => toggleEdgeType(et)}
                className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "bg-zinc-700 text-white"
                    : "bg-zinc-900 text-zinc-600 hover:text-zinc-400"
                }`}
                title={EDGE_LABELS[et]}
              >
                {EDGE_ICONS[et]} {EDGE_LABELS[et]}
              </button>
            );
          })}
        </div>
        {filters.edgeTypes.length > 0 && (
          <button
            type="button"
            onClick={() => onChange({ ...filters, edgeTypes: [] })}
            className="mt-1.5 text-xs text-violet-400 hover:text-violet-300"
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Epoch range */}
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Epoch
        </h3>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1900}
            max={2030}
            value={filters.epochRange[0]}
            onChange={(e) =>
              onChange({
                ...filters,
                epochRange: [parseInt(e.target.value, 10) || 1950, filters.epochRange[1]],
              })
            }
            className="w-20 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
          <span className="text-xs text-zinc-500">–</span>
          <input
            type="number"
            min={1900}
            max={2030}
            value={filters.epochRange[1]}
            onChange={(e) =>
              onChange({
                ...filters,
                epochRange: [filters.epochRange[0], parseInt(e.target.value, 10) || 2026],
              })
            }
            className="w-20 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Min weight */}
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Min Link Strength
        </h3>
        <div className="flex items-center gap-3">
          <input
            type="range"
            min={0}
            max={10}
            step={0.5}
            value={filters.minWeight}
            onChange={(e) =>
              onChange({ ...filters, minWeight: parseFloat(e.target.value) })
            }
            className="flex-1 accent-violet-500"
          />
          <span className="w-8 text-right text-xs text-zinc-400">
            {filters.minWeight}
          </span>
        </div>
      </div>

      {/* Quality tier */}
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Quality Tier
        </h3>
        <div className="flex gap-2">
          {(["all", "high", "top"] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              onClick={() => onChange({ ...filters, qualityTier: tier })}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                filters.qualityTier === tier
                  ? "bg-violet-600 text-white"
                  : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-white"
              }`}
            >
              {tier === "all" ? "All" : tier === "high" ? "⭐ High" : "👑 Top"}
            </button>
          ))}
        </div>
      </div>

      {/* Producer priority mode */}
      <div>
        <label className="flex cursor-pointer items-center gap-3">
          <div className="relative">
            <input
              type="checkbox"
              checked={filters.producerPriority}
              onChange={(e) =>
                onChange({ ...filters, producerPriority: e.target.checked })
              }
              className="peer sr-only"
            />
            <div className="h-5 w-9 rounded-full bg-zinc-700 transition-colors peer-checked:bg-orange-500" />
            <div className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-zinc-300 transition-transform peer-checked:translate-x-4 peer-checked:bg-white" />
          </div>
          <div className="select-none">
            <span className="text-xs font-medium text-zinc-300">🎛️ Afficher producteurs en priorité</span>
            <p className="text-[10px] text-zinc-500">Augmente la taille des producteurs & ingénieurs</p>
          </div>
        </label>
      </div>
    </div>
  );
}
