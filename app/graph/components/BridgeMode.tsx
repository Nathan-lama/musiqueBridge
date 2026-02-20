"use client";

import { useState } from "react";
import SearchBar from "./SearchBar";
import type { BridgePath } from "@/lib/types/graph";

interface BridgeModeProps {
  onBridgeResult: (result: BridgePath | null, fromName: string, toName: string) => void;
  onClear: () => void;
  isActive: boolean;
}

interface SelectedEntity {
  id: string;
  name: string;
}

export default function BridgeMode({ onBridgeResult, onClear, isActive }: BridgeModeProps) {
  const [from, setFrom] = useState<SelectedEntity | null>(null);
  const [to, setTo] = useState<SelectedEntity | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runBridge = async () => {
    if (!from || !to) return;
    if (from.id === to.id) {
      setError("Pick two different entities");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/bridge?from=${from.id}&to=${to.id}`);
      const data = await res.json();

      if (data.path) {
        onBridgeResult(data, from.name, to.name);
      } else {
        setError(data.error ?? "No path found");
        onBridgeResult(null, from.name, to.name);
      }
    } catch {
      setError("Bridge request failed");
    } finally {
      setLoading(false);
    }
  };

  const handleClear = () => {
    setFrom(null);
    setTo(null);
    setError(null);
    onClear();
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          🌉 Bridge Mode
        </h3>
        {isActive && (
          <button
            type="button"
            onClick={handleClear}
            className="text-xs text-violet-400 hover:text-violet-300"
          >
            Clear
          </button>
        )}
      </div>

      <div className="space-y-2">
        <div>
          <label className="mb-1 block text-xs text-zinc-500">From</label>
          {from ? (
            <div className="flex items-center justify-between rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm">
              <span className="text-white">{from.name}</span>
              <button
                type="button"
                onClick={() => setFrom(null)}
                className="text-zinc-500 hover:text-white"
              >
                ✕
              </button>
            </div>
          ) : (
            <SearchBar
              placeholder="Start entity…"
              onSelect={(e) => setFrom({ id: e.id, name: e.name })}
            />
          )}
        </div>

        <div>
          <label className="mb-1 block text-xs text-zinc-500">To</label>
          {to ? (
            <div className="flex items-center justify-between rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm">
              <span className="text-white">{to.name}</span>
              <button
                type="button"
                onClick={() => setTo(null)}
                className="text-zinc-500 hover:text-white"
              >
                ✕
              </button>
            </div>
          ) : (
            <SearchBar
              placeholder="Target entity…"
              onSelect={(e) => setTo({ id: e.id, name: e.name })}
            />
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={runBridge}
        disabled={!from || !to || loading}
        className="w-full rounded-lg bg-violet-600 py-2 text-sm font-medium text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-600"
      >
        {loading ? (
          <span className="flex items-center justify-center gap-2">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-zinc-600 border-t-white" />
            Computing…
          </span>
        ) : (
          "Find Path"
        )}
      </button>

      {error && (
        <p className="text-center text-xs text-amber-400">{error}</p>
      )}
    </div>
  );
}
