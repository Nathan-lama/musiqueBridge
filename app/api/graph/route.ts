import { NextRequest, NextResponse } from "next/server";
import { buildGraph } from "@/lib/graph/build-graph";
import { buildSeedGraph } from "@/lib/graph/build-seed-graph";
import type { FilterState } from "@/lib/types/filters";
import { DEFAULT_FILTERS, ALL_EDGE_TYPES } from "@/lib/types/filters";
import type { EdgeType } from "@/lib/supabase/types";

/**
 * GET /api/graph
 *
 * Two modes:
 *
 * A) Seed-based graph (new — optimised CTE):
 *    ?seed=<entity_id>&depth=2&max=800&minWeight=0.15&types=produced_by,featuring
 *
 * B) Filter-based graph (original — loads all entities):
 *    ?edgeTypes=...&epochFrom=...&epochTo=...&minWeight=...&qualityTier=...&producerPriority=1
 *
 * Response JSON:
 *   {
 *     nodes: [{ id, type, label, size, score_final, external_links }],
 *     edges: [{ id, source, target, type, weight }]
 *   }
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const seed = searchParams.get("seed");

    // ── Mode A: Seed-based graph ────────────────────────────
    if (seed) {
      const depth = clampInt(searchParams.get("depth"), 1, 5, 2);
      const max = clampInt(searchParams.get("max"), 10, 2000, 800);
      const minWeight = clampFloat(searchParams.get("minWeight"), 0, 100, 0.15);
      const types = parseEdgeTypes(searchParams.get("types"));

      const graph = await buildSeedGraph({ seed, depth, max, minWeight, types });

      return NextResponse.json(graph, {
        headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=120" },
      });
    }

    // ── Mode B: Filter-based graph (original) ───────────────
    const filters: FilterState = {
      edgeTypes: parseEdgeTypes(searchParams.get("edgeTypes")),
      epochRange: [
        parseInt(searchParams.get("epochFrom") ?? String(DEFAULT_FILTERS.epochRange[0]), 10),
        parseInt(searchParams.get("epochTo") ?? String(DEFAULT_FILTERS.epochRange[1]), 10),
      ],
      minWeight: parseFloat(searchParams.get("minWeight") ?? String(DEFAULT_FILTERS.minWeight)),
      qualityTier: parseQualityTier(searchParams.get("qualityTier")),
      producerPriority: searchParams.get("producerPriority") === "1",
    };

    const graph = await buildGraph(filters);

    return NextResponse.json(graph, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" },
    });
  } catch (error) {
    console.error("[/api/graph]", error);
    return NextResponse.json(
      { error: "Failed to load graph data" },
      { status: 500 },
    );
  }
}

// ── Parsing helpers ─────────────────────────────────────────

function parseEdgeTypes(raw: string | null): EdgeType[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is EdgeType => ALL_EDGE_TYPES.includes(s as EdgeType));
}

function parseQualityTier(raw: string | null): FilterState["qualityTier"] {
  if (raw === "high" || raw === "top") return raw;
  return "all";
}

function clampInt(raw: string | null, min: number, max: number, fallback: number): number {
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampFloat(raw: string | null, min: number, max: number, fallback: number): number {
  if (!raw) return fallback;
  const n = parseFloat(raw);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
