import { NextRequest, NextResponse } from "next/server";
import { findBridge } from "@/lib/graph/shortest-path";

/**
 * GET /api/bridge?from=<uuid>&to=<uuid>
 * Returns shortest path (bridge mode) between two entities.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const from = searchParams.get("from");
    const to = searchParams.get("to");

    if (!from || !to) {
      return NextResponse.json(
        { error: "Both 'from' and 'to' query params are required" },
        { status: 400 },
      );
    }

    if (from === to) {
      return NextResponse.json(
        { error: "'from' and 'to' must be different entities" },
        { status: 400 },
      );
    }

    const bridge = await findBridge(from, to);

    if (!bridge) {
      return NextResponse.json(
        { error: "No path found between these entities", path: null },
        { status: 200 },
      );
    }

    return NextResponse.json(bridge, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" },
    });
  } catch (error) {
    console.error("[/api/bridge]", error);
    return NextResponse.json(
      { error: "Bridge computation failed" },
      { status: 500 },
    );
  }
}
