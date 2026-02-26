# Music Bridge Graph — Architecture

## Repo Structure

```
musiqueos/
├── app/                          # Next.js App Router
│   ├── layout.tsx                # Root layout (fonts, providers)
│   ├── page.tsx                  # Landing → redirect or graph home
│   ├── globals.css               # Tailwind + custom tokens
│   ├── graph/
│   │   ├── page.tsx              # Main interactive graph view
│   │   └── components/
│   │       ├── GraphCanvas.tsx   # Sigma.js / react-force-graph wrapper
│   │       ├── NodePanel.tsx     # Selected node detail panel
│   │       ├── EdgePanel.tsx     # "Pourquoi ce lien?" evidence drawer
│   │       ├── FilterBar.tsx     # Edge type, epoch, strength, quality tier
│   │       ├── SearchBar.tsx     # Fuzzy entity search
│   │       └── BridgeMode.tsx    # Passerelle A→B shortest path
│   ├── entity/[id]/
│   │   └── page.tsx              # Entity detail page
│   └── api/
│       ├── graph/route.ts        # GET graph data (nodes + edges)
│       ├── entity/[id]/route.ts  # GET single entity + credits
│       ├── search/route.ts       # GET fuzzy search
│       └── bridge/route.ts       # GET shortest path A→B
│
├── lib/
│   ├── db.ts                     # PostgreSQL connection pool (pg)
│   ├── graph/
│   │   ├── build-graph.ts        # Transform DB rows → graph JSON
│   │   ├── shortest-path.ts      # Dijkstra / BFS for bridge mode
│   │   └── scoring.ts            # Compute node size from scores
│   └── types/
│       ├── db.ts                 # Database row types
│       ├── entities.ts           # Entity, Work, Credit TS types
│       ├── graph.ts              # GraphNode, GraphEdge, GraphData
│       └── filters.ts            # FilterState type
│
├── scripts/
│   └── etl-local-mb.ts           # ETL: MusicBrainz schema → musiqueos schema
│
├── public/                       # Static assets
├── .env                          # PG_HOST, PG_PORT, PG_DATABASE, PG_USER, PG_PASSWORD
├── package.json
├── tsconfig.json
└── ARCHITECTURE.md               # This file
```

## Data Flow

```
┌────────────────────────────────────────────────────────────┐
│                        Browser                              │
│                                                              │
│  SearchBar ──► /api/search ──► PostgreSQL (pg_trgm)        │
│  GraphCanvas ──► /api/graph ──► build-graph.ts ──► PG      │
│  BridgeMode ──► /api/bridge ──► shortest-path.ts           │
│  NodePanel ──► /api/entity/[id] ──► PostgreSQL              │
│  EdgePanel ──► evidence from edges.evidence jsonb           │
└────────────────────────────────────────────────────────────┘
                          │
                          ▼
┌────────────────────────────────────────────────────────────┐
│                  Next.js Route Handlers                      │
│  (server-side only, uses lib/db.ts connection pool)         │
│                                                              │
│  • /api/graph    → SELECT entities + edges + entity_scores  │
│  • /api/search   → SELECT entities WHERE name %> $query     │
│  • /api/entity   → SELECT entity + credits + works joined   │
│  • /api/bridge   → Load subgraph, run Dijkstra client-side  │
└────────────────────────────────────────────────────────────┘
                          │
                          ▼
┌────────────────────────────────────────────────────────────┐
│              Local PostgreSQL (Docker)                       │
│                                                              │
│  musiqueos.entities ←── credits ──► works                  │
│      │                                                       │
│      └──── edges (source ↔ target, typed, weighted)         │
│      │                                                       │
│      ├──── entity_scores (quality, influence, centrality)   │
│      └──── quality_signals (raw signal data)                │
│                                                              │
│  musicbrainz.* (raw MusicBrainz data for ETL)              │
└────────────────────────────────────────────────────────────┘
```

## Key Design Decisions

| Decision | Rationale |
|----------|-----------|
| **Node size = quality/influence score, NOT streams** | Artistic impact > commercial popularity |
| **edges.evidence jsonb** | Each edge stores proof: `[{work_id, role, source_url, note}]` |
| **pg_trgm** for fuzzy search | Native Postgres, no external service needed |
| **No auth (phase 1)** | Public demo mode, local database |
| **Route Handlers** | Keep it simple, Next.js route handlers + direct SQL via `pg` |
| **Local PostgreSQL (Docker)** | MusicBrainz mirror + musiqueos schema in same DB |

## Graph Rendering

- **react-force-graph-2d** for the interactive canvas (WebGL, handles 500+ nodes)
- Node size derived from `entity_scores.score_final`
- Edge color/style by `edge_type` enum
- Click node → NodePanel (bio, scores, top credits)
- Click edge → EdgePanel ("Pourquoi ce lien?" with evidence list)
- Bridge mode: highlight shortest path, dim everything else

## Filter System

```ts
interface FilterState {
  edgeTypes: EdgeType[];       // produced_by, featuring, etc.
  epochRange: [number, number]; // [1960, 2025]
  minWeight: number;            // 0.0–1.0
  qualityTier: 'all' | 'high' | 'top';  // based on score_final
}
```

Filters applied server-side via query params on `/api/graph`.
