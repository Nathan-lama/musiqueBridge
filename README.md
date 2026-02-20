# MusiqueOS — Music Bridge Graph

> Graphe interactif de collaborations musicales. Explore les liens entre artistes, producteurs et ingénieurs du son à travers leurs crédits réels — pas leurs streams.

![Next.js](https://img.shields.io/badge/Next.js-16.1-black?logo=next.js)
![Supabase](https://img.shields.io/badge/Supabase-Postgres-3ECF8E?logo=supabase)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript)
![Tailwind](https://img.shields.io/badge/Tailwind-4-06B6D4?logo=tailwindcss)

---

## Concept

La plupart des plateformes musicales classent les artistes par popularité (streams, followers). MusiqueOS prend le contre-pied : **la taille d'un nœud dans le graphe reflète la qualité artistique et l'influence**, pas le nombre d'écoutes.

Le système ingère les crédits réels depuis **MusicBrainz** et **Discogs**, construit un graphe de collaborations, puis score chaque entité sur 3 axes :

| Axe | Ce qu'il mesure |
|-----|----------------|
| **Qualité** | Awards (Wikidata), diversité des rôles, reconnaissance par les pairs |
| **Influence** | PageRank dans le graphe, diversité des collabs, longévité, impact des rôles |
| **Centralité** | Position structurelle dans le réseau (nombre et poids des connexions) |

Un producteur légendaire mais inconnu du grand public (ex: Mike Dean, Quincy Jones) apparaîtra plus gros qu'un artiste viral éphémère.

---

## Stack technique

| Couche | Techno |
|--------|--------|
| **Framework** | Next.js 16 (App Router, Route Handlers) |
| **UI** | React 19, Tailwind CSS 4, thème dark (zinc-950) |
| **Graphe** | `react-force-graph-2d` (WebGL/Canvas, force-directed) |
| **Base de données** | Supabase Postgres (RLS, `pg_trgm`, `pgcrypto`) |
| **Sources de données** | MusicBrainz API, Discogs API, Wikidata SPARQL |
| **Typage** | TypeScript 5 strict, types DB maintenus à la main |
| **Fonts** | Geist + Geist Mono (via `next/font`) |

---

## Démarrage rapide

### Prérequis

- Node.js ≥ 18
- Un projet [Supabase](https://supabase.com) (gratuit)

### Installation

```bash
git clone https://github.com/ton-user/musiqueos.git
cd musiqueos
npm install
```

### Configuration

Copier `.env.local.example` → `.env` et renseigner :

```env
SUPABASE_URL=https://xxx.supabase.co
SUPABASE_ANON_KEY=eyJ...
SUPABASE_SERVICE_ROLE_KEY=eyJ...     # recommandé (bypass RLS pour les écritures)
DISCOGS_TOKEN=xxx                     # optionnel (augmente le rate limit Discogs)
```

### Base de données

1. Aller dans l'éditeur SQL de Supabase
2. Exécuter `supabase/migrations/001_initial_schema.sql` (tables, enums, index, RLS, vues)
3. Exécuter `supabase/migrations/002_http_cache.sql` (cache HTTP)
4. (Optionnel) Exécuter `supabase/seed.sql` pour des données de démo

### Lancer

```bash
npm run dev
# → http://localhost:3000 → redirige vers /graph
```

---

## Architecture

```
app/
├── page.tsx                  # Landing → redirect("/graph")
├── graph/
│   ├── page.tsx              # Vue principale (graphe + panneaux)
│   └── components/
│       ├── GraphCanvas.tsx   # Rendu force-directed (WebGL)
│       ├── SearchBar.tsx     # Recherche + import MusicBrainz
│       ├── FilterBar.tsx     # Filtres (type, époque, poids, qualité)
│       ├── BridgeMode.tsx    # Mode passerelle (chemin A→B)
│       ├── NodePanel.tsx     # Détail d'un artiste (bio, scores, discographie)
│       ├── EdgePanel.tsx     # "Pourquoi ce lien ?" (preuves)
│       └── WorkDetailPanel.tsx # Détail d'une œuvre (crédits, tracklist)
└── api/
    ├── graph/                # Données du graphe (2 modes : seed / filtre)
    ├── search/               # Recherche fuzzy (local + MusicBrainz)
    ├── entity/[id]/          # Détail entité + discographie + edges
    ├── work/[id]/            # Détail œuvre + crédits + tracklist
    ├── bridge/               # Chemin le plus court (Dijkstra)
    ├── explain-edge/         # Preuves détaillées d'un lien
    ├── ingest-quick/         # Import rapide (~2s)
    ├── ingest-bg/            # Import background + progress polling
    ├── ingest/               # Import complet synchrone
    ├── ingest-discogs/       # Import Discogs
    ├── resync/               # Ré-import d'une entité existante
    ├── refresh/              # Import batch (seed list)
    └── score/                # Pipeline de scoring complet

lib/
├── supabase/                 # Clients Supabase (server + browser) + types DB
├── graph/                    # Construction du graphe, scoring, Dijkstra
├── ingest/                   # Clients API (MB + Discogs), normalisation, pipeline
├── scoring/                  # Quality, Influence, PageRank, Wikidata
└── types/                    # GraphNode, GraphEdge, FilterState
```

---

## Schéma de la base de données

```
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│   entities   │────<│   credits    │>────│    works     │
│              │     │              │     │              │
│ id (UUID)    │     │ work_id (FK) │     │ id (UUID)    │
│ type         │     │ entity_id(FK)│     │ type         │
│ name         │     │ role         │     │ title        │
│ country      │     │ source       │     │ date         │
│ start_year   │     │ confidence   │     │ parent_id    │◄── recording → release
│ external_ids │     └──────────────┘     │ external_ids │
│ image_url    │                          └──────────────┘
└──────┬───────┘
       │
       ├──────────────────────────┐
       │                          │
┌──────┴───────┐     ┌────────────┴─────┐
│    edges     │     │  entity_scores   │
│              │     │                  │
│ source_id    │     │ score_quality    │
│ target_id    │     │ score_influence  │
│ edge_type    │     │ score_centrality │
│ weight       │     │ score_final      │
│ evidence{}   │     └──────────────────┘
│ first_year   │
│ last_year    │     ┌──────────────────┐
└──────────────┘     │ quality_signals  │
                     │                  │
                     │ signal_type      │
                     │ value            │
                     │ source           │
                     └──────────────────┘
```

### Types d'entités
`artist` · `producer` · `person` · `group` · `label`

### Types de rôles (crédits)
`producer` · `co_producer` · `executive_producer` · `featured` · `mixing` · `mastering` · `writer` · `composer` · `performer` · `arranger` · `vocalist` · `instrumentalist`

### Types de liens (edges)
`produced_by` · `featuring` · `collaboration` · `mixing` · `mastering` · `songwriting` · `member_of` · `label` · `mentored_by` · `sampled_by`

---

## Pipeline d'ingestion

### Import rapide (2 phases)

```
Phase 1 — POST /api/ingest-quick (~2s)
   Fetch artiste MusicBrainz → upsert entité → retour immédiat

Phase 2 — POST /api/ingest-bg (30-120s, avec progress polling)
   ① Recording-rels        DB upsert, cap 150       ~15s
   ② Release-group-rels    API fetch, cap 5          ~6s
   ③ Recordings            API fetch, cap 10         ~11s
   ④ Release-groups        API fetch, cap 25         ~5s
   ④b Tracklists albums    API fetch, cap 15         ~17s
      └── Découvre les feats par piste (ex: Chuwi sur WELTiTA de Bad Bunny)
   ⑤ Construction edges + scores initiaux
```

### Deep-crawl des tracklists (Step 4b)

Pour chaque album, le système récupère la tracklist complète et les `artist-credit` par piste. C'est ce qui permet de découvrir les featurings cachés — des artistes crédités uniquement sur un titre spécifique d'un album, pas au niveau de l'album entier.

- Les **albums sont prioritaires** sur les singles (les singles n'ont qu'une piste)
- Tri par **date décroissante** (les albums récents en premier)
- Cap à **15 releases** crawlées

### Import Discogs

```
POST /api/ingest-discogs
   ① Profil artiste Discogs → upsert entité
   ② Releases (paginated, cap 50)
   ③ Détail release (cap 30) → main artists + extraartists
      └── Résolution : Discogs ID → match heuristique (Dice ≥ 0.85) → création
   ④ Construction edges + scores
```

### Cache HTTP

Toutes les réponses API (MusicBrainz, Discogs, Wikidata) sont cachées dans la table `http_cache` avec un TTL de 7 jours. Cela évite de refaire les mêmes appels lors du développement ou des ré-imports.

---

## Système de scoring

### Philosophie

> La taille d'un nœud = impact artistique, PAS popularité commerciale.

Un producteur comme **Mike Dean** (crédité sur 800+ morceaux de Kanye, Travis Scott, Beyoncé) ou **Quincy Jones** sera mis en valeur même s'il est inconnu du grand public.

### Les 3 axes

#### Qualité (`score_quality`)
| Composante | Source |
|------------|--------|
| Awards | Wikidata SPARQL (P166) |
| Consistance discographique | Ratio de works multi-crédités |
| Originalité (entropie de Shannon) | 40% rôles + 30% décennies + 30% types edge |
| Acclaim critique | `quality_signals` |
| Reconnaissance des pairs | Score qualité des collaborateurs |

#### Influence (`score_influence`)
| Composante | Source |
|------------|--------|
| PageRank pondéré | Graphe complet (damping=0.85, 20 itérations) |
| Diversité des collabs | 40% pays + 30% types + 30% décennies |
| Longévité | 30+ ans = max |
| Impact des rôles | producteur=1.0, featured=0.25 |
| Impact indirect | Qualité moyenne des voisins |

#### Blend final
| Profil | Qualité | Influence | Centralité |
|--------|---------|-----------|------------|
| **Artiste** (défaut) | 55% | 35% | 10% |
| **Producteur** | 30% | 45% | 25% |

Détection automatique du profil producteur : type explicite `producer` OU >40% de crédits behind-the-scenes.

### Tiers
| Score | Tier | Icône |
|-------|------|-------|
| ≥ 0.85 | Legendary | 👑 |
| ≥ 0.60 | Major | ⭐ |
| ≥ 0.30 | Notable | 🔹 |
| < 0.30 | Emerging | 🌱 |

---

## Graphe interactif

### Nœuds
- **Couleur** par type d'entité : artiste (violet), producteur (orange), personne (bleu), groupe (émeraude), label (ambre)
- **Taille** calculée par `computeNodeSize()` — blend des sub-scores avec courbe de puissance (`x^0.7`), min/max par type
- **Mode producteur** : boost ×1.3 pour les producteurs et personnes

### Arêtes
- **Couleur** par type de lien (produced_by=orange, featuring=violet, collaboration=émeraude…)
- **Épaisseur** proportionnelle au poids

### Interactions
| Action | Résultat |
|--------|----------|
| Clic sur un nœud | Panneau détail (bio, scores, discographie, tracklist) |
| Clic sur une arête | Panneau "Pourquoi ce lien ?" (preuves, œuvres partagées) |
| Clic sur une œuvre | Panneau détail (crédits, tracklist, album parent) |
| Clic sur un artiste dans un panneau | Navigation vers cet artiste |
| Mode Passerelle | Dijkstra : chemin le plus court entre 2 entités |

### Filtres
- **Types de liens** : sélection multiple (produced_by, featuring, collaboration…)
- **Époque** : plage d'années (first_year → last_year)
- **Poids minimum** : seuil de poids d'arête
- **Tier qualité** : legendary / major / notable / emerging
- **Priorité producteur** : boost visuel pour les producteurs

---

## Endpoints API

| Méthode | Route | Description |
|---------|-------|-------------|
| `GET` | `/api/graph` | Données du graphe. Mode seed (`?seed=<uuid>&depth=2`) ou filtre |
| `GET` | `/api/search?q=<query>` | Recherche fuzzy locale + fallback MusicBrainz |
| `GET` | `/api/entity/[id]` | Entité + scores + discographie + collaborateurs + edges |
| `GET` | `/api/work/[id]` | Détail œuvre + crédits + tracklist + album parent |
| `GET` | `/api/bridge?from=<id>&to=<id>` | Chemin le plus court (Dijkstra) |
| `GET` | `/api/explain-edge?id=<edge_id>` | Preuves détaillées d'un lien |
| `POST` | `/api/ingest-quick` | Import rapide (~2s). Body: `{ "mbid": "<MBID>" }` |
| `POST` | `/api/ingest-bg` | Import background. Body: `{ "mbid", "entityId" }` |
| `GET` | `/api/ingest-bg/progress?entityId=<id>` | Polling du progrès d'import |
| `POST` | `/api/ingest` | Import complet synchrone |
| `POST` | `/api/ingest-discogs` | Import Discogs. Body: `{ "discogsId": 123 }` |
| `POST` | `/api/resync` | Ré-import. Body: `{ "entityId": "<UUID>" }` |
| `POST` | `/api/refresh` | Import batch (8 artistes seed) |
| `POST` | `/api/score` | Scoring complet. Body: `{ "entityIds": [...] }` |

---

## Décisions architecturales

| Décision | Pourquoi |
|----------|----------|
| **Score ≠ streams** | L'impact artistique ne se mesure pas en nombre d'écoutes |
| **Poids par type d'entité** | Producteurs → influence-heavy, artistes → qualité-heavy |
| **Import 2 phases** | UX réactive (~2s), travail lourd en background |
| **Double source (MB + Discogs)** | MB = relations, Discogs = crédits techniques. Match heuristique Dice ≥ 0.85 |
| **Deep-crawl tracklists** | Les feats par piste ne sont pas visibles au niveau album |
| **Cache HTTP en DB** | 7 jours de TTL, évite le rate-limiting |
| **Entropie de Shannon** | Proxy d'originalité basé sur la diversité des rôles/décennies/liens |
| **`evidence` jsonb** | Preuves structurées par arête, pas de requête supplémentaire |
| **Pas d'auth (phase 1)** | Mode démo public, RLS permissif en lecture |

---

## Scripts

```bash
npm run dev      # Dev server (Turbopack)
npm run build    # Build production
npm run start    # Serveur production
npm run lint     # ESLint
npx tsc --noEmit # Vérification TypeScript
```

---

## Licence

Projet personnel — tous droits réservés.
