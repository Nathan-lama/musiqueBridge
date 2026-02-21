"use client";

import { useRef, useCallback, useEffect, useMemo } from "react";
import ForceGraph2D, {
  type ForceGraphMethods,
  type NodeObject,
} from "react-force-graph-2d";
import type { GraphNode, GraphEdge } from "@/lib/types/graph";

// ── Color map by entity type ────────────────────────────────

const TYPE_COLORS: Record<string, string> = {
  artist: "#a78bfa",    // violet-400
  producer: "#f97316",  // orange-500
  person: "#38bdf8",    // sky-400
  group: "#34d399",     // emerald-400
  label: "#fbbf24",     // amber-400
};

const EDGE_COLORS: Record<string, string> = {
  produced_by: "#f97316",
  featuring: "#a78bfa",
  collaboration: "#34d399",
  mixing: "#38bdf8",
  mastering: "#818cf8",
  songwriting: "#fb923c",
  member_of: "#fbbf24",
  label: "#a3a3a3",
  mentored_by: "#f472b6",
  sampled_by: "#c084fc",
};

// ── Props ───────────────────────────────────────────────────

interface GraphCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedNodeId: string | null;
  /** When set, the camera smoothly pans & zooms to this node */
  focusNodeId: string | null;
  highlightedPath: string[] | null;
  onNodeClick: (node: GraphNode) => void;
  onEdgeClick: (edge: GraphEdge) => void;
  width: number;
  height: number;
}

// ── Adapted types for react-force-graph ─────────────────────

interface FGNode extends NodeObject {
  id: string;
  label: string;
  type: string;
  size: number;
  scores: GraphNode["scores"];
  imageUrl?: string;
  __gn: GraphNode; // keep original ref
}

interface FGLink {
  id: string;
  source: string;
  target: string;
  type: string;
  weight: number;
  evidence: GraphEdge["evidence"];
  __ge: GraphEdge;
  [key: string]: unknown;
}

export default function GraphCanvas({
  nodes,
  edges,
  selectedNodeId,
  focusNodeId,
  highlightedPath,
  onNodeClick,
  onEdgeClick,
  width,
  height,
}: GraphCanvasProps) {
  const fgRef = useRef<ForceGraphMethods<FGNode, FGLink> | undefined>(undefined);

  // Build sets for fast lookup
  const pathNodeIds = useMemo(
    () => new Set(highlightedPath ?? []),
    [highlightedPath],
  );
  const pathEdgeSet = useMemo(() => {
    if (!highlightedPath || highlightedPath.length < 2) return new Set<string>();
    const pairs = new Set<string>();
    for (let i = 0; i < highlightedPath.length - 1; i++) {
      pairs.add(`${highlightedPath[i]}-${highlightedPath[i + 1]}`);
      pairs.add(`${highlightedPath[i + 1]}-${highlightedPath[i]}`);
    }
    return pairs;
  }, [highlightedPath]);

  const hasBridgeMode = highlightedPath !== null && highlightedPath.length > 0;

  // Convert to force-graph format
  const graphData = useMemo(() => {
    const fgNodes: FGNode[] = nodes.map((n) => ({
      id: n.id,
      label: n.label,
      type: n.type,
      size: n.size,
      scores: n.scores,
      imageUrl: n.imageUrl,
      __gn: n,
    }));

    const fgLinks: FGLink[] = edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      type: e.type,
      weight: e.weight,
      evidence: e.evidence,
      __ge: e,
    }));

    return { nodes: fgNodes, links: fgLinks };
  }, [nodes, edges]);

  // ── Focus on a specific node ─────────────────────────────
  const prevFocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNodeId || focusNodeId === prevFocusRef.current) return;
    prevFocusRef.current = focusNodeId;
    // Wait a tick for force-graph to settle node positions
    const timer = setTimeout(() => {
      const fg = fgRef.current;
      if (!fg) return;
      const node = graphData.nodes.find((n) => n.id === focusNodeId);
      if (node && node.x != null && node.y != null) {
        fg.centerAt(node.x, node.y, 800);
        fg.zoom(4, 800);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [focusNodeId, graphData.nodes]);

  // Zoom to fit only on first load or large data changes (not on every live update)
  const prevCountRef = useRef({ nodes: 0, edges: 0 });
  useEffect(() => {
    const prev = prevCountRef.current;
    const nodeDelta = Math.abs(nodes.length - prev.nodes);
    const edgeDelta = Math.abs(edges.length - prev.edges);
    // Only zoom if this is the first load or a significant change (>20% growth)
    const isFirstLoad = prev.nodes === 0 && nodes.length > 0;
    const significantChange =
      prev.nodes > 0 && (nodeDelta / prev.nodes > 0.2 || edgeDelta / Math.max(prev.edges, 1) > 0.2);
    prevCountRef.current = { nodes: nodes.length, edges: edges.length };
    if (isFirstLoad || significantChange) {
      const timer = setTimeout(() => {
        fgRef.current?.zoomToFit(400, 60);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [nodes.length, edges.length]);

  // ── Node painter ──────────────────────────────────────────

  const paintNode = useCallback(
    (node: FGNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const r = node.size / globalScale;
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const isSelected = node.id === selectedNodeId;
      const isOnPath = pathNodeIds.has(node.id);
      const dimmed = hasBridgeMode && !isOnPath;

      // Glow for selected
      if (isSelected) {
        ctx.shadowColor = TYPE_COLORS[node.type] ?? "#fff";
        ctx.shadowBlur = 15;
      }

      // Circle
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = dimmed
        ? "rgba(80,80,80,0.3)"
        : (TYPE_COLORS[node.type] ?? "#888");
      ctx.globalAlpha = dimmed ? 0.35 : 1;
      ctx.fill();

      // Border
      if (isSelected || isOnPath) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = isSelected ? 2.5 / globalScale : 1.5 / globalScale;
        ctx.stroke();
      }

      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;

      // Label (only when zoomed enough)
      if (globalScale > 0.7 || isSelected || isOnPath) {
        const fontSize = Math.max(10 / globalScale, 3);
        ctx.font = `${isSelected ? "bold " : ""}${fontSize}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillStyle = dimmed ? "rgba(160,160,160,0.4)" : "#e4e4e7";
        ctx.fillText(node.label, x, y + r + 2 / globalScale);
      }
    },
    [selectedNodeId, pathNodeIds, hasBridgeMode],
  );

  // ── Link styling ──────────────────────────────────────────

  const linkColor = useCallback(
    (link: FGLink) => {
      if (!hasBridgeMode) return EDGE_COLORS[link.type] ?? "#555";
      const srcId = typeof link.source === "object" ? (link.source as FGNode).id : link.source;
      const tgtId = typeof link.target === "object" ? (link.target as FGNode).id : link.target;
      const key = `${srcId}-${tgtId}`;
      return pathEdgeSet.has(key) ? "#fff" : "rgba(60,60,60,0.2)";
    },
    [hasBridgeMode, pathEdgeSet],
  );

  const linkWidth = useCallback(
    (link: FGLink) => {
      const base = Math.max(0.5, Math.min(link.weight / 3, 4));
      if (!hasBridgeMode) return base;
      const srcId = typeof link.source === "object" ? (link.source as FGNode).id : link.source;
      const tgtId = typeof link.target === "object" ? (link.target as FGNode).id : link.target;
      return pathEdgeSet.has(`${srcId}-${tgtId}`) ? base * 2 : 0.3;
    },
    [hasBridgeMode, pathEdgeSet],
  );

  // ── Handlers ──────────────────────────────────────────────

  const handleNodeClick = useCallback(
    (node: FGNode) => onNodeClick(node.__gn),
    [onNodeClick],
  );

  const handleLinkClick = useCallback(
    (link: FGLink) => onEdgeClick(link.__ge),
    [onEdgeClick],
  );

  return (
    <ForceGraph2D
      ref={fgRef}
      width={width}
      height={height}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      graphData={graphData as any}
      nodeCanvasObject={paintNode}
      nodePointerAreaPaint={(node: FGNode, color, ctx, globalScale) => {
        const r = node.size / globalScale;
        ctx.beginPath();
        ctx.arc(node.x ?? 0, node.y ?? 0, r, 0, 2 * Math.PI);
        ctx.fillStyle = color;
        ctx.fill();
      }}
      linkColor={linkColor}
      linkWidth={linkWidth}
      linkDirectionalParticles={(link: FGLink) => {
        if (!hasBridgeMode) return 0;
        const srcId = typeof link.source === "object" ? (link.source as FGNode).id : link.source;
        const tgtId = typeof link.target === "object" ? (link.target as FGNode).id : link.target;
        return pathEdgeSet.has(`${srcId}-${tgtId}`) ? 3 : 0;
      }}
      linkDirectionalParticleWidth={2}
      linkDirectionalParticleSpeed={0.005}
      onNodeClick={handleNodeClick}
      onLinkClick={handleLinkClick}
      cooldownTicks={100}
      d3AlphaDecay={0.03}
      d3VelocityDecay={0.3}
      backgroundColor="transparent"
    />
  );
}
