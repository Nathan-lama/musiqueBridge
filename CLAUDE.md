# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev      # Dev server (Next.js + Turbopack) → http://localhost:3000
npm run build    # Production build
npm run lint     # ESLint
npx tsc --noEmit # TypeScript check (no test suite exists)
npm run etl      # Run local ETL script: scripts/etl-local-mb.ts
```

## Architecture Overview

MusiqueOS is a **music collaboration graph** — nodes are artists/producers/labels, edges are collaboration relationships, and node size reflects artistic quality/influence (not streams).

### Database

The app uses a **local PostgreSQL instance** (Docker). Two schemas:
- `musicbrainz` — raw MusicBrainz data imported via Docker
- `musiqueos` — the graph tables: `entities`, `works`, `credits`, `edges`, `entity_scores`, `quality_signals`, `http_cache`

Connection pool is managed in `lib/db.ts` (`getPool()`, `query()`, `queryOne()`). Env vars: `PG_HOST`, `PG_PORT`, `PG_DATABASE`, `PG_USER`, `PG_PASSWORD`.

### Ingestion Pipeline

Two ingestion paths:
1. **Local ETL** (`POST /api/ingest-local`): reads from the local `musicbrainz` schema directly. Runs async, returns 202. Progress tracked via `lib/etl-jobs.ts` (in-memory Map).
2. **External API** (`POST /api/ingest-quick` + `POST /api/ingest-bg`): fetches from MusicBrainz REST API in two phases — quick entity upsert (~2s), then background crawl of recording-rels, release-groups, tracklists.

Progress polling: `GET /api/ingest-bg/progress?entityId=<id>`

### Scoring System

Scores live in `lib/scoring/` and `lib/graph/scoring.ts`. Three axes: **Quality**, **Influence**, **Centrality**. Final blend differs by entity profile:
- Default (artists): 55% Quality / 35% Influence / 10% Centrality
- Producer profile: 30% / 45% / 25%

Producer profile is auto-detected: explicit `producer` type OR >40% behind-the-scenes credits.

Scoring is designed to be run iteratively (peer recognition has circular dependency that converges over multiple runs). Trigger: `POST /api/score` with `{ "entityIds": [...] }`.

### Graph Rendering

`app/graph/components/GraphCanvas.tsx` uses `react-force-graph-2d` (WebGL/Canvas). Node size comes from `score_final`. The `lib/graph/build-graph.ts` transforms DB rows into graph JSON; `lib/graph/build-seed-graph.ts` handles seed-mode queries.

### Key Architectural Patterns

- **Route Handlers** in `app/api/*/route.ts` — direct SQL via `lib/db.ts`
- **`lib/db.ts`** is the single DB entry point — use `query()` / `queryOne()` throughout
- **`edges.evidence` JSONB** stores structured proof per edge (no extra query needed for EdgePanel)
- **`lib/etl-jobs.ts`** is an in-memory job store — restarting the server clears all job state
- `graphology` and `sigma` are in dependencies but `react-force-graph-2d` is the active renderer
