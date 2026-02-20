-- ============================================================
-- Music Bridge Graph — Demo Seed Data
-- Run after 001_initial_schema.sql
-- ============================================================

-- ── Entities ────────────────────────────────────────────────

INSERT INTO entities (id, type, name, aliases, country, start_year, bio, external_ids) VALUES

-- Producers
('a0000001-0000-0000-0000-000000000001', 'producer', 'Rick Rubin',
 '["Frederick Jay Rubin"]', 'US', 1963,
 'Legendary producer spanning hip-hop, rock, and country. Co-founder of Def Jam.',
 '{"musicbrainz": "8b462e49-1ff2-4c3b-a063-6a0a7ff4e42f", "wikidata": "Q318619"}'),

('a0000001-0000-0000-0000-000000000002', 'producer', 'Pharrell Williams',
 '["Skateboard P"]', 'US', 1973,
 'Producer, singer, songwriter. One half of The Neptunes.',
 '{"musicbrainz": "1a9a0c98-a30f-4e28-82e6-8aba6e5b1307", "wikidata": "Q14960"}'),

('a0000001-0000-0000-0000-000000000003', 'producer', 'Madlib',
 '["Otis Jackson Jr.", "Quasimoto", "Lord Quas"]', 'US', 1973,
 'Underground hip-hop producer, DJ, multi-instrumentalist. Beat Konducta.',
 '{"musicbrainz": "2e3b3e60-dde8-48b6-b56c-a6a06fa1e24e", "wikidata": "Q505593"}'),

('a0000001-0000-0000-0000-000000000004', 'producer', 'Brian Eno',
 '["Eno"]', 'GB', 1948,
 'Ambient music pioneer, producer for U2, Talking Heads, Bowie.',
 '{"musicbrainz": "ff95eb47-41c0-4cd8-a145-f0f1a60fb6e3", "wikidata": "Q160976"}'),

('a0000001-0000-0000-0000-000000000005', 'producer', 'J Dilla',
 '["Jay Dee", "James Dewitt Yancey"]', 'US', 1974,
 'Influential hip-hop producer. Pioneer of lo-fi, off-kilter beats.',
 '{"musicbrainz": "2e2be4f7-a0b7-4680-8ec3-f1fa41e3e0e3", "wikidata": "Q380903"}'),

-- Artists
('b0000001-0000-0000-0000-000000000001', 'artist', 'Kendrick Lamar',
 '["K.Dot", "Kung Fu Kenny"]', 'US', 1987,
 'Pulitzer Prize-winning rapper from Compton.',
 '{"musicbrainz": "381086ea-f511-4aba-bdf9-71c753dc5077", "wikidata": "Q485705"}'),

('b0000001-0000-0000-0000-000000000002', 'artist', 'Radiohead',
 '["On a Friday"]', 'GB', 1985,
 'British rock band. Pioneers of experimental rock.',
 '{"musicbrainz": "a74b1b7f-71a5-4011-9441-d0b5e4122711", "wikidata": "Q188440"}'),

('b0000001-0000-0000-0000-000000000003', 'artist', 'MF DOOM',
 '["Daniel Dumile", "Viktor Vaughn", "King Geedorah", "Metal Fingers"]', 'US', 1971,
 'Masked rapper, underground hip-hop legend. Master of wordplay.',
 '{"musicbrainz": "89ad4ac3-39f7-470e-963a-56509c546377", "wikidata": "Q656575"}'),

('b0000001-0000-0000-0000-000000000004', 'artist', 'Johnny Cash',
 '["The Man in Black"]', 'US', 1932,
 'Country/rock icon. American Recordings revived by Rick Rubin.',
 '{"musicbrainz": "2d69ef49-0206-4fbd-9874-6b7ed3e3e964", "wikidata": "Q42775"}'),

('b0000001-0000-0000-0000-000000000005', 'artist', 'David Bowie',
 '["Ziggy Stardust", "The Thin White Duke", "David Robert Jones"]', 'GB', 1947,
 'Chameleonic rock artist. Collaborated with Eno on Berlin Trilogy.',
 '{"musicbrainz": "5441c29d-3602-4898-b1a1-b77fa23b8e50", "wikidata": "Q5383"}'),

('b0000001-0000-0000-0000-000000000006', 'artist', 'Erykah Badu',
 '["Erica Abi Wright"]', 'US', 1971,
 'Neo-soul pioneer. Queen of neo-soul.',
 '{"musicbrainz": "01f7e26e-3085-4e09-8bc6-27e3cdef9a7c", "wikidata": "Q230943"}'),

('b0000001-0000-0000-0000-000000000007', 'artist', 'Talking Heads',
 '[]', 'US', 1975,
 'New wave / art rock band. Eno produced their landmark albums.',
 '{"musicbrainz": "a94a7155-c79d-4409-9ac0-1cb8a0430eee", "wikidata": "Q133346"}'),

-- Groups
('c0000001-0000-0000-0000-000000000001', 'group', 'The Neptunes',
 '[]', 'US', 1994,
 'Production duo: Pharrell Williams & Chad Hugo.',
 '{"wikidata": "Q1753303"}'),

('c0000001-0000-0000-0000-000000000002', 'group', 'Madvillain',
 '[]', 'US', 2004,
 'Collaboration project: MF DOOM + Madlib.',
 '{"wikidata": "Q1883898"}');


-- ── Works ───────────────────────────────────────────────────

INSERT INTO works (id, type, title, date, external_ids) VALUES
('w0000001-0000-0000-0000-000000000001', 'release', 'Madvillainy', '2004-03-23', '{"musicbrainz": "d69cf025-cb00-3e74-9974-07a1596ff764"}'),
('w0000001-0000-0000-0000-000000000002', 'release', 'To Pimp a Butterfly', '2015-03-15', '{"musicbrainz": "f8e35a37-0c9e-4490-b03f-5ff7ffbff7e0"}'),
('w0000001-0000-0000-0000-000000000003', 'release', 'OK Computer', '1997-06-16', '{}'),
('w0000001-0000-0000-0000-000000000004', 'release', 'Kid A', '2000-10-02', '{}'),
('w0000001-0000-0000-0000-000000000005', 'release', 'American IV: The Man Comes Around', '2002-11-04', '{}'),
('w0000001-0000-0000-0000-000000000006', 'release', 'Heroes', '1977-10-14', '{}'),
('w0000001-0000-0000-0000-000000000007', 'release', 'Low', '1977-01-14', '{}'),
('w0000001-0000-0000-0000-000000000008', 'release', 'Remain in Light', '1980-10-08', '{}'),
('w0000001-0000-0000-0000-000000000009', 'release', 'Baduizm', '1997-02-11', '{}'),
('w0000001-0000-0000-0000-000000000010', 'release', 'Donuts', '2006-02-07', '{}'),
('w0000001-0000-0000-0000-000000000011', 'release', 'In Search Of...', '2001-03-20', '{}'),
('w0000001-0000-0000-0000-000000000012', 'release', 'DAMN.', '2017-04-14', '{}');


-- ── Credits ─────────────────────────────────────────────────

INSERT INTO credits (work_id, entity_id, role, source, confidence) VALUES
-- Madvillainy
('w0000001-0000-0000-0000-000000000001', 'a0000001-0000-0000-0000-000000000003', 'producer', 'musicbrainz', 1.0),
('w0000001-0000-0000-0000-000000000001', 'b0000001-0000-0000-0000-000000000003', 'performer', 'musicbrainz', 1.0),
-- TPAB
('w0000001-0000-0000-0000-000000000002', 'b0000001-0000-0000-0000-000000000001', 'performer', 'musicbrainz', 1.0),
('w0000001-0000-0000-0000-000000000002', 'a0000001-0000-0000-0000-000000000002', 'producer', 'musicbrainz', 0.8),
-- American IV
('w0000001-0000-0000-0000-000000000005', 'b0000001-0000-0000-0000-000000000004', 'performer', 'musicbrainz', 1.0),
('w0000001-0000-0000-0000-000000000005', 'a0000001-0000-0000-0000-000000000001', 'producer', 'musicbrainz', 1.0),
-- Heroes
('w0000001-0000-0000-0000-000000000006', 'b0000001-0000-0000-0000-000000000005', 'performer', 'musicbrainz', 1.0),
('w0000001-0000-0000-0000-000000000006', 'a0000001-0000-0000-0000-000000000004', 'producer', 'musicbrainz', 1.0),
-- Low
('w0000001-0000-0000-0000-000000000007', 'b0000001-0000-0000-0000-000000000005', 'performer', 'musicbrainz', 1.0),
('w0000001-0000-0000-0000-000000000007', 'a0000001-0000-0000-0000-000000000004', 'producer', 'musicbrainz', 1.0),
-- Remain in Light
('w0000001-0000-0000-0000-000000000008', 'b0000001-0000-0000-0000-000000000007', 'performer', 'musicbrainz', 1.0),
('w0000001-0000-0000-0000-000000000008', 'a0000001-0000-0000-0000-000000000004', 'producer', 'musicbrainz', 1.0),
-- Baduizm
('w0000001-0000-0000-0000-000000000009', 'b0000001-0000-0000-0000-000000000006', 'performer', 'musicbrainz', 1.0),
-- Donuts
('w0000001-0000-0000-0000-000000000010', 'a0000001-0000-0000-0000-000000000005', 'producer', 'musicbrainz', 1.0),
-- In Search Of...
('w0000001-0000-0000-0000-000000000011', 'c0000001-0000-0000-0000-000000000001', 'producer', 'discogs', 1.0),
-- DAMN.
('w0000001-0000-0000-0000-000000000012', 'b0000001-0000-0000-0000-000000000001', 'performer', 'musicbrainz', 1.0);


-- ── Edges ───────────────────────────────────────────────────

INSERT INTO edges (source_entity_id, target_entity_id, edge_type, weight, first_year, last_year, evidence) VALUES
-- Madlib produced MF DOOM (Madvillainy)
('a0000001-0000-0000-0000-000000000003', 'b0000001-0000-0000-0000-000000000003', 'produced_by', 9.5, 2004, 2004,
 '[{"work_id": "w0000001-0000-0000-0000-000000000001", "role": "producer", "year": 2004, "note": "Madvillainy — underground classic"}]'),

-- Rick Rubin produced Johnny Cash (American Recordings series)
('a0000001-0000-0000-0000-000000000001', 'b0000001-0000-0000-0000-000000000004', 'produced_by', 9.0, 1994, 2006,
 '[{"work_id": "w0000001-0000-0000-0000-000000000005", "role": "producer", "year": 2002, "note": "American IV: The Man Comes Around"}]'),

-- Brian Eno produced David Bowie (Berlin Trilogy)
('a0000001-0000-0000-0000-000000000004', 'b0000001-0000-0000-0000-000000000005', 'produced_by', 9.8, 1977, 1979,
 '[{"work_id": "w0000001-0000-0000-0000-000000000006", "role": "producer", "year": 1977, "note": "Heroes"}, {"work_id": "w0000001-0000-0000-0000-000000000007", "role": "producer", "year": 1977, "note": "Low"}]'),

-- Brian Eno produced Talking Heads
('a0000001-0000-0000-0000-000000000004', 'b0000001-0000-0000-0000-000000000007', 'produced_by', 8.5, 1978, 1980,
 '[{"work_id": "w0000001-0000-0000-0000-000000000008", "role": "producer", "year": 1980, "note": "Remain in Light"}]'),

-- Pharrell produced on TPAB (Kendrick)
('a0000001-0000-0000-0000-000000000002', 'b0000001-0000-0000-0000-000000000001', 'produced_by', 6.0, 2015, 2015,
 '[{"work_id": "w0000001-0000-0000-0000-000000000002", "role": "producer", "year": 2015, "note": "To Pimp a Butterfly — co-production"}]'),

-- Pharrell member_of The Neptunes
('a0000001-0000-0000-0000-000000000002', 'c0000001-0000-0000-0000-000000000001', 'member_of', 10.0, 1994, NULL,
 '[{"note": "Co-founder with Chad Hugo"}]'),

-- MF DOOM + Madlib = Madvillain
('b0000001-0000-0000-0000-000000000003', 'c0000001-0000-0000-0000-000000000002', 'member_of', 10.0, 2004, 2004,
 '[{"note": "Rapper in Madvillain"}]'),
('a0000001-0000-0000-0000-000000000003', 'c0000001-0000-0000-0000-000000000002', 'member_of', 10.0, 2004, 2004,
 '[{"note": "Producer in Madvillain"}]'),

-- J Dilla ↔ Madlib collaboration
('a0000001-0000-0000-0000-000000000005', 'a0000001-0000-0000-0000-000000000003', 'collaboration', 7.5, 1999, 2006,
 '[{"note": "Jaylib project + mutual influence, champion of lo-fi beats"}]'),

-- J Dilla ↔ Erykah Badu collaboration
('a0000001-0000-0000-0000-000000000005', 'b0000001-0000-0000-0000-000000000006', 'collaboration', 8.0, 1997, 2006,
 '[{"note": "Produced tracks on multiple Badu albums, personal and artistic connection"}]'),

-- Bowie ↔ Eno collaboration (beyond just produced_by)
('b0000001-0000-0000-0000-000000000005', 'a0000001-0000-0000-0000-000000000004', 'collaboration', 9.5, 1977, 1995,
 '[{"note": "Berlin Trilogy + Outside. Deep artistic partnership."}]');


-- ── Quality Signals ─────────────────────────────────────────

INSERT INTO quality_signals (entity_id, signal_type, value, source, details) VALUES
-- MF DOOM
('b0000001-0000-0000-0000-000000000003', 'critical_acclaim', 0.92, 'rateyourmusic', '{"album": "Madvillainy", "rym_rating": 4.15}'),
('b0000001-0000-0000-0000-000000000003', 'innovation', 0.88, 'manual', '{"note": "Pioneered villain persona + dense wordplay style"}'),
('b0000001-0000-0000-0000-000000000003', 'cultural_impact', 0.85, 'manual', '{"note": "Massive influence on underground hip-hop"}'),

-- Madlib
('a0000001-0000-0000-0000-000000000003', 'critical_acclaim', 0.90, 'rateyourmusic', '{"note": "Madvillainy, Piñata, etc."}'),
('a0000001-0000-0000-0000-000000000003', 'innovation', 0.92, 'manual', '{"note": "Sampling mastery, production across dozens of aliases"}'),

-- Rick Rubin
('a0000001-0000-0000-0000-000000000001', 'influence_score', 0.95, 'manual', '{"note": "Def Jam co-founder, produced across every genre"}'),
('a0000001-0000-0000-0000-000000000001', 'longevity', 0.95, 'manual', '{"note": "4 decades of hit-making"}'),

-- Brian Eno
('a0000001-0000-0000-0000-000000000004', 'innovation', 0.98, 'manual', '{"note": "Invented ambient music, oblique strategies"}'),
('a0000001-0000-0000-0000-000000000004', 'influence_score', 0.96, 'manual', '{"note": "Influenced generations of electronic + rock artists"}'),

-- David Bowie
('b0000001-0000-0000-0000-000000000005', 'innovation', 0.97, 'manual', '{"note": "Reinvented himself every era, Berlin Trilogy"}'),
('b0000001-0000-0000-0000-000000000005', 'cultural_impact', 0.98, 'manual', '{"note": "Global cultural icon"}'),

-- Kendrick Lamar
('b0000001-0000-0000-0000-000000000001', 'critical_acclaim', 0.96, 'metacritic', '{"album": "To Pimp a Butterfly", "score": 96}'),
('b0000001-0000-0000-0000-000000000001', 'award', 0.95, 'manual', '{"note": "Pulitzer Prize for Music 2018"}'),

-- J Dilla
('a0000001-0000-0000-0000-000000000005', 'innovation', 0.95, 'manual', '{"note": "Pioneered off-kilter, humanized MPC beats"}'),
('a0000001-0000-0000-0000-000000000005', 'peer_recognition', 0.97, 'manual', '{"note": "Universally revered by producers worldwide"}'),

-- Pharrell
('a0000001-0000-0000-0000-000000000002', 'influence_score', 0.85, 'manual', '{"note": "Shaped 2000s pop/R&B/hip-hop sound"}'),

-- Erykah Badu
('b0000001-0000-0000-0000-000000000006', 'innovation', 0.88, 'manual', '{"note": "Defined neo-soul genre"}'),
('b0000001-0000-0000-0000-000000000006', 'cultural_impact', 0.82, 'manual', '{"note": "Queen of neo-soul, influenced generation"}');


-- ── Entity Scores (pre-computed for demo) ───────────────────

INSERT INTO entity_scores (entity_id, score_quality, score_influence, score_centrality, score_user, score_final) VALUES
('a0000001-0000-0000-0000-000000000001', 0.80, 0.95, 0.60, 0.0, 0.82),  -- Rick Rubin
('a0000001-0000-0000-0000-000000000002', 0.75, 0.85, 0.50, 0.0, 0.73),  -- Pharrell
('a0000001-0000-0000-0000-000000000003', 0.91, 0.80, 0.65, 0.0, 0.82),  -- Madlib
('a0000001-0000-0000-0000-000000000004', 0.95, 0.96, 0.70, 0.0, 0.91),  -- Brian Eno
('a0000001-0000-0000-0000-000000000005', 0.90, 0.88, 0.55, 0.0, 0.82),  -- J Dilla
('b0000001-0000-0000-0000-000000000001', 0.96, 0.75, 0.45, 0.0, 0.79),  -- Kendrick
('b0000001-0000-0000-0000-000000000002', 0.92, 0.82, 0.40, 0.0, 0.77),  -- Radiohead
('b0000001-0000-0000-0000-000000000003', 0.92, 0.78, 0.60, 0.0, 0.80),  -- MF DOOM
('b0000001-0000-0000-0000-000000000004', 0.85, 0.80, 0.30, 0.0, 0.70),  -- Johnny Cash
('b0000001-0000-0000-0000-000000000005', 0.97, 0.95, 0.55, 0.0, 0.88),  -- David Bowie
('b0000001-0000-0000-0000-000000000006', 0.85, 0.70, 0.45, 0.0, 0.71),  -- Erykah Badu
('b0000001-0000-0000-0000-000000000007', 0.88, 0.80, 0.40, 0.0, 0.74),  -- Talking Heads
('c0000001-0000-0000-0000-000000000001', 0.75, 0.80, 0.35, 0.0, 0.67),  -- The Neptunes
('c0000001-0000-0000-0000-000000000002', 0.92, 0.70, 0.30, 0.0, 0.71);  -- Madvillain
