"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import type { GraphNode, GraphEdge, GraphData, BridgePath } from "@/lib/types/graph";
import type { FilterState } from "@/lib/types/filters";
import { DEFAULT_FILTERS } from "@/lib/types/filters";
import SearchBar from "./components/SearchBar";
import FilterBar from "./components/FilterBar";
import BridgeMode from "./components/BridgeMode";
import NodePanel from "./components/NodePanel";
import EdgePanel from "./components/EdgePanel";
import WorkDetailPanel from "./components/WorkDetailPanel";

// Dynamic import — react-force-graph uses Canvas/WebGL (no SSR)
const GraphCanvas = dynamic(() => import("./components/GraphCanvas"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-zinc-600">
      <div className="flex flex-col items-center gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-700 border-t-violet-500" />
        <span className="text-sm">Loading graph…</span>
      </div>
    </div>
  ),
});

// ── Sidebar section toggle ──────────────────────────────────

function Section({
  title,
  defaultOpen = true,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-zinc-800 py-3">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between text-left"
      >
        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          {title}
        </span>
        <span className="text-xs text-zinc-600">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="mt-3">{children}</div>}
    </div>
  );
}

// ── Build URL from filters ──────────────────────────────────

function filtersToParams(filters: FilterState): string {
  const p = new URLSearchParams();
  if (filters.edgeTypes.length > 0) p.set("edgeTypes", filters.edgeTypes.join(","));
  if (filters.epochRange[0] !== 1950) p.set("epochFrom", String(filters.epochRange[0]));
  if (filters.epochRange[1] !== 2026) p.set("epochTo", String(filters.epochRange[1]));
  if (filters.minWeight > 0) p.set("minWeight", String(filters.minWeight));
  if (filters.qualityTier !== "all") p.set("qualityTier", filters.qualityTier);
  if (filters.producerPriority) p.set("producerPriority", "1");
  return p.toString();
}

// ── Main page ───────────────────────────────────────────────

export default function GraphPage() {
  // ── State ─────────────────────────────────────────────────
  const [graphData, setGraphData] = useState<GraphData>({ nodes: [], edges: [] });
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<GraphEdge | null>(null);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [bridgePath, setBridgePath] = useState<string[] | null>(null);
  const [bridgeInfo, setBridgeInfo] = useState<{ from: string; to: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Canvas size tracking
  const canvasRef = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 });

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setCanvasSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // ── Fetch graph data ──────────────────────────────────────

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const qs = filtersToParams(filters);
    fetch(`/api/graph${qs ? `?${qs}` : ""}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: GraphData) => {
        if (!cancelled) {
          setGraphData(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err.message);
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [filters]);

  // ── Entity name map (for EdgePanel) ───────────────────────

  const entityNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of graphData.nodes) {
      map.set(n.id, n.label);
    }
    return map;
  }, [graphData.nodes]);

  // ── Handlers ──────────────────────────────────────────────

  const handleNodeClick = useCallback((node: GraphNode) => {
    setSelectedNode(node);
    setSelectedEdge(null);
    setSelectedWorkId(null);
    setFocusNodeId(null); // clear so next search focus works fresh
  }, []);

  const handleEdgeClick = useCallback((edge: GraphEdge) => {
    setSelectedEdge(edge);
    setSelectedNode(null);
    setSelectedWorkId(null);
  }, []);

  /** Open the work detail panel (from NodePanel discography click) */
  const handleWorkClick = useCallback((workId: string) => {
    setSelectedWorkId(workId);
    setSelectedEdge(null);
  }, []);

  /** Navigate from WorkDetailPanel back to an entity (click on a credited artist) */
  const handleWorkEntityClick = useCallback(
    (entityId: string) => {
      const found = graphData.nodes.find((n) => n.id === entityId);
      if (found) {
        setSelectedNode(found);
        setSelectedWorkId(null);
        setSelectedEdge(null);
      }
    },
    [graphData.nodes],
  );

  /** Navigate to an entity from EdgePanel or NodePanel connections */
  const handleEntityClick = useCallback(
    (entityId: string) => {
      const found = graphData.nodes.find((n) => n.id === entityId);
      if (found) {
        setSelectedNode(found);
        setSelectedEdge(null);
        setSelectedWorkId(null);
      }
    },
    [graphData.nodes],
  );

  /** Navigate to an edge detail from NodePanel connections tab */
  const handleEdgeNavigate = useCallback(
    (edgeId: string) => {
      const found = graphData.edges.find((e) => e.id === edgeId);
      if (found) {
        setSelectedEdge(found);
        setSelectedNode(null);
        setSelectedWorkId(null);
      }
    },
    [graphData.edges],
  );

  const handleSearchSelect = useCallback(
    (entity: { id: string; name: string }) => {
      const found = graphData.nodes.find((n) => n.id === entity.id);
      if (found) {
        setSelectedNode(found);
        setSelectedEdge(null);
        setFocusNodeId(entity.id);
      } else {
        // Node not in graph yet (just imported) — remember it for after refresh
        setPendingFocusId(entity.id);
      }
    },
    [graphData.nodes],
  );

  const handleBridgeResult = useCallback(
    (result: BridgePath | null, fromName: string, toName: string) => {
      setBridgeInfo({ from: fromName, to: toName });
      setBridgePath(result?.path ?? null);
    },
    [],
  );

  const handleBridgeClear = useCallback(() => {
    setBridgePath(null);
    setBridgeInfo(null);
  }, []);

  /** Called by SearchBar when background ingest completes — refresh graph */
  const handleImportDone = useCallback(() => {
    setFilters((prev) => ({ ...prev }));
    // pendingFocusId will be resolved once graphData updates (see effect below)
  }, []);

  /** Called periodically while ingest is running — live-refresh the graph */
  const handleLiveUpdate = useCallback(() => {
    setFilters((prev) => ({ ...prev }));
  }, []);

  // ── Resolve pendingFocusId after graph data refreshes ─────
  useEffect(() => {
    if (!pendingFocusId) return;
    const found = graphData.nodes.find((n) => n.id === pendingFocusId);
    if (found) {
      setSelectedNode(found);
      setSelectedEdge(null);
      setSelectedWorkId(null);
      setFocusNodeId(pendingFocusId);
      setPendingFocusId(null);
    }
  }, [graphData.nodes, pendingFocusId]);
  const [refreshing, setRefreshing] = useState(false);
  const [scoring, setScoring] = useState(false);
  const [purging, setPurging] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [actionMessage, setActionMessage] = useState<{
    text: string;
    type: "success" | "error";
  } | null>(null);

  /** Force-refresh the graph data from the DB */
  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    setActionMessage(null);
    // Trigger a re-fetch by updating the filter reference
    setFilters((prev) => ({ ...prev }));
    // The loading state will clear via the useEffect, but we also set a small timer
    // to guarantee the spinner shows
    setTimeout(() => setRefreshing(false), 600);
  }, []);

  /** Recalculate all scores (2-pass, Wikidata + PageRank + betweenness) */
  const handleRescore = useCallback(async () => {
    setScoring(true);
    setActionMessage(null);
    try {
      const res = await fetch("/api/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (data.ok) {
        setActionMessage({
          text: `${data.scored} entités re-scorées en ${Math.round(data.durationMs / 1000)}s`,
          type: "success",
        });
        // Refresh graph to show new scores
        setFilters((prev) => ({ ...prev }));
      } else {
        setActionMessage({
          text: `Erreur scoring : ${data.error ?? "échec"}`,
          type: "error",
        });
      }
    } catch {
      setActionMessage({ text: "Erreur réseau", type: "error" });
    } finally {
      setScoring(false);
    }
  }, []);

  /** Purge all data from the database */
  const handlePurge = useCallback(async () => {
    setPurging(true);
    setActionMessage(null);
    try {
      const res = await fetch("/api/purge", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepCache: false }),
      });
      const data = await res.json();
      if (data.ok) {
        setActionMessage({
          text: `Supprimé : ${data.totalDeleted} lignes`,
          type: "success",
        });
        // Refresh graph to show empty state
        setFilters((prev) => ({ ...prev }));
        setSelectedNode(null);
        setSelectedEdge(null);
        setSelectedWorkId(null);
      } else {
        // Show which tables failed
        const failedTables = data.tables
          ? Object.entries(data.tables as Record<string, { ok: boolean; error?: string }>)
              .filter(([, v]) => !v.ok)
              .map(([t, v]) => `${t}: ${v.error ?? "?"}`)
              .join(", ")
          : "";
        setActionMessage({
          text: `Erreur : ${failedTables || data.error || "suppression échouée"}`,
          type: "error",
        });
      }
    } catch {
      setActionMessage({ text: "Erreur réseau", type: "error" });
    } finally {
      setPurging(false);
      setConfirmPurge(false);
    }
  }, []);

  const closePanel = useCallback(() => {
    setSelectedNode(null);
    setSelectedEdge(null);
    setSelectedWorkId(null);
  }, []);

  const closeWorkPanel = useCallback(() => {
    setSelectedWorkId(null);
  }, []);

  // ── Right panel mode ──────────────────────────────────────

  const showRightPanel = selectedNode !== null || selectedEdge !== null || selectedWorkId !== null;

  // ── Stats ─────────────────────────────────────────────────

  const stats = useMemo(
    () => ({
      nodes: graphData.nodes.length,
      edges: graphData.edges.length,
    }),
    [graphData],
  );

  return (
    <main className="flex h-screen flex-col bg-zinc-950 text-white">
      {/* Top bar */}
      <header className="flex shrink-0 items-center justify-between border-b border-zinc-800 px-6 py-3">
        <div className="flex items-center gap-4">
          <h1 className="text-lg font-bold tracking-tight">Music Bridge Graph</h1>
          <div className="flex items-center gap-3 text-xs text-zinc-500">
            <span>{stats.nodes} nodes</span>
            <span>·</span>
            <span>{stats.edges} links</span>
            {bridgeInfo && (
              <>
                <span>·</span>
                <span className="text-violet-400">
                  🌉 {bridgeInfo.from} → {bridgeInfo.to}
                  {bridgePath ? ` (${bridgePath.length - 1} hops)` : " — no path"}
                </span>
              </>
            )}
          </div>
        </div>
        <span className="text-xs text-zinc-600">public demo</span>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* ── Left sidebar ────────────────────────────────── */}
        <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-r border-zinc-800 p-4">
          <Section title="Search">
            <SearchBar onSelect={handleSearchSelect} onImportDone={handleImportDone} onLiveUpdate={handleLiveUpdate} />
          </Section>

          <Section title="Filters" defaultOpen={false}>
            <FilterBar filters={filters} onChange={setFilters} />
          </Section>

          <Section title="Bridge">
            <BridgeMode
              onBridgeResult={handleBridgeResult}
              onClear={handleBridgeClear}
              isActive={bridgePath !== null}
            />
          </Section>

          {/* Legend */}
          <div className="mt-auto pt-4">
            {/* ── Actions ─────────────────────────────────── */}
            <div className="mb-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing}
                className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800/50 px-3 py-2 text-sm text-zinc-300 transition hover:border-zinc-600 hover:bg-zinc-800 disabled:opacity-50"
              >
                <span className={refreshing ? "animate-spin" : ""}>⟳</span>
                {refreshing ? "Actualisation…" : "Actualiser le graphe"}
              </button>

              <button
                type="button"
                onClick={handleRescore}
                disabled={scoring}
                className="flex items-center justify-center gap-2 rounded-lg border border-violet-800/50 bg-violet-950/30 px-3 py-2 text-sm text-violet-300 transition hover:border-violet-700 hover:bg-violet-900/40 disabled:opacity-50"
              >
                <span className={scoring ? "animate-spin" : ""}>🧮</span>
                {scoring ? "Calcul en cours…" : "Recalculer les scores"}
              </button>

              {!confirmPurge ? (
                <button
                  type="button"
                  onClick={() => setConfirmPurge(true)}
                  disabled={purging}
                  className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800/50 px-3 py-2 text-sm text-red-400 transition hover:border-red-800 hover:bg-red-950/30 disabled:opacity-50"
                >
                  🗑 Supprimer toutes les données
                </button>
              ) : (
                <div className="flex flex-col gap-1.5 rounded-lg border border-red-900 bg-red-950/30 p-3">
                  <p className="text-xs text-red-300">
                    Supprimer toutes les entités, œuvres, crédits, arêtes et scores ?
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handlePurge}
                      disabled={purging}
                      className="flex-1 rounded bg-red-700 px-2 py-1.5 text-xs font-medium text-white transition hover:bg-red-600 disabled:opacity-50"
                    >
                      {purging ? "Suppression…" : "Confirmer"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmPurge(false)}
                      disabled={purging}
                      className="flex-1 rounded bg-zinc-700 px-2 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-600 disabled:opacity-50"
                    >
                      Annuler
                    </button>
                  </div>
                </div>
              )}

              {actionMessage && (
                <p
                  className={`text-xs ${
                    actionMessage.type === "success" ? "text-emerald-400" : "text-red-400"
                  }`}
                >
                  {actionMessage.text}
                </p>
              )}
            </div>

            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">Legend</h3>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { color: "#a78bfa", label: "Artist" },
                { color: "#f97316", label: "Producer" },
                { color: "#38bdf8", label: "Person" },
                { color: "#34d399", label: "Group" },
                { color: "#fbbf24", label: "Label" },
              ].map(({ color, label }) => (
                <div key={label} className="flex items-center gap-2">
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  <span className="text-xs text-zinc-500">{label}</span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-zinc-600">
              Node size = type-aware impact score
            </p>
          </div>
        </aside>

        {/* ── Graph canvas ────────────────────────────────── */}
        <section ref={canvasRef} className="relative min-w-0 flex-1">
          {loading && graphData.nodes.length === 0 && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-zinc-950/80">
              <div className="flex flex-col items-center gap-3">
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-700 border-t-violet-500" />
                <span className="text-sm text-zinc-400">Loading graph data…</span>
              </div>
            </div>
          )}

          {error && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-zinc-950/80">
              <div className="rounded-lg border border-red-900 bg-red-950/50 px-6 py-4 text-center">
                <p className="text-sm text-red-400">Failed to load graph</p>
                <p className="mt-1 text-xs text-red-500">{error}</p>
                <button
                  type="button"
                  onClick={() => setFilters({ ...filters })}
                  className="mt-3 rounded bg-red-900 px-3 py-1 text-xs text-red-200 hover:bg-red-800"
                >
                  Retry
                </button>
              </div>
            </div>
          )}

          {graphData.nodes.length > 0 && (
            <GraphCanvas
              nodes={graphData.nodes}
              edges={graphData.edges}
              selectedNodeId={selectedNode?.id ?? null}
              focusNodeId={focusNodeId}
              highlightedPath={bridgePath}
              onNodeClick={handleNodeClick}
              onEdgeClick={handleEdgeClick}
              width={canvasSize.width}
              height={canvasSize.height}
            />
          )}

          {!loading && !error && graphData.nodes.length === 0 && (
            <div className="flex h-full items-center justify-center text-zinc-600">
              <div className="text-center">
                <p className="text-lg">No data</p>
                <p className="mt-1 text-sm">
                  Connect Supabase and run the seed to see the graph.
                </p>
              </div>
            </div>
          )}
        </section>

        {/* ── Right panel ─────────────────────────────────── */}
        <aside
          className={`shrink-0 border-l border-zinc-800 transition-all duration-200 ${
            showRightPanel ? "w-96" : "w-0 overflow-hidden border-l-0"
          }`}
        >
          {selectedWorkId ? (
            <WorkDetailPanel
              workId={selectedWorkId}
              onClose={closeWorkPanel}
              onEntityClick={handleWorkEntityClick}
              onWorkClick={handleWorkClick}
            />
          ) : selectedNode ? (
            <NodePanel node={selectedNode} onClose={closePanel} onWorkClick={handleWorkClick} onEdgeClick={handleEdgeNavigate} onEntityClick={handleEntityClick} />
          ) : selectedEdge ? (
            <EdgePanel edge={selectedEdge} entityNames={entityNames} onClose={closePanel} onEntityClick={handleEntityClick} onWorkClick={handleWorkClick} />
          ) : null}
        </aside>
      </div>
    </main>
  );
}
