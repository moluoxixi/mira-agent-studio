-- name: index.load
SELECT position, finished FROM m_catalog_load WHERE ((tenant_id = ?) AND (family = ?));
-- name: index.advance
INSERT INTO m_catalog_load(tenant_id, family, position, finished) VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id, family) DO UPDATE SET position = excluded.position, finished = excluded.finished WHERE ((finished = 0) AND (excluded.position >= position));
-- name: index.discover
INSERT INTO m_catalog_stream(tenant_id, source_installation, source_epoch, source_space, head, state) SELECT tenant_id, source_installation, source_epoch, source_space, MAX(sequence), 'pending' FROM m_capability_event WHERE (tenant_id = ?) GROUP BY tenant_id, source_installation, source_epoch, source_space ON CONFLICT DO NOTHING;
-- name: index.streams
SELECT tenant_id, source_installation, source_epoch, source_space, sequence, head, state FROM m_catalog_stream WHERE ((tenant_id = ?) AND (state IN ('pending', 'gap'))) ORDER BY checked_ms, source_installation, source_epoch, source_space LIMIT 100;
-- name: index.events
SELECT sequence, capability_id, event_id, revision, state, kind, digest FROM m_capability_event WHERE ((tenant_id = ?) AND (source_installation = ?) AND (source_epoch = ?) AND (source_space = ?) AND (sequence > ?)) ORDER BY sequence LIMIT 100;
-- name: index.checkpoint
UPDATE m_catalog_stream SET sequence = ?, state = ?, checked_ms = ? WHERE ((tenant_id = ?) AND (source_installation = ?) AND (source_epoch = ?) AND (source_space = ?) AND (head = ?) AND (sequence = ?) AND (state <> 'quarantined'));
-- name: index.scope
SELECT revision, active, building, last_id, checked_ms, repairing FROM m_catalog_scope WHERE ((tenant_id = ?) AND (target_space = ?));
-- name: index.track
INSERT INTO m_catalog_scope(tenant_id, target_space, revision, active, building, last_id, repairing, checked_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, target_space) DO UPDATE SET active = excluded.active, building = excluded.building, last_id = excluded.last_id, repairing = excluded.repairing, checked_ms = excluded.checked_ms, revision = excluded.revision WHERE (excluded.revision = (revision + 1));
-- name: index.snapshot
SELECT capability_id FROM m_capability WHERE ((tenant_id = ?) AND (target_space = ?) AND (state = 'active') AND (capability_id > ?)) ORDER BY capability_id LIMIT 100;
-- name: index.document
SELECT revision, description_digest, work_key FROM m_catalog_document WHERE ((tenant_id = ?) AND (capability_id = ?) AND (generation = ?));
-- name: index.installed
SELECT generation, target_space, revision, work_key FROM m_catalog_document WHERE ((tenant_id = ?) AND (capability_id = ?)) ORDER BY generation LIMIT 100;
-- name: index.old
SELECT capability_id, generation, target_space, revision, work_key FROM m_catalog_document WHERE ((tenant_id = ?) AND (target_space = ?) AND (generation <> ?)) ORDER BY generation, capability_id LIMIT 100;
-- name: index.remove
DELETE FROM m_catalog_document WHERE ((tenant_id = ?) AND (capability_id = ?) AND (generation = ?) AND (revision = ?));
-- name: index.cleanup
INSERT INTO m_catalog_cleanup(tenant_id, capability_id, revision, generation, target_space, cleaned_ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: index.work
SELECT processed_ms FROM m_catalog_work WHERE ((tenant_id = ?) AND (work_key = ?));
-- name: index.usage
SELECT COUNT(*) AS n FROM m_catalog_work WHERE ((tenant_id = ?) AND (target_space = ?) AND (generation = ?));
-- name: index.process
INSERT INTO m_catalog_work(tenant_id, work_key, target_space, generation, processed_ms, cost_e8) VALUES (?, ?, ?, ?, ?, ?);
-- name: index.vector
SELECT work_key, dimensions, payload, digest FROM m_catalog_vector WHERE ((tenant_id = ?) AND (work_key = ?));
-- name: index.vectors
SELECT v.work_key, v.dimensions, v.payload, v.digest FROM m_catalog_vector AS v WHERE ((v.tenant_id = ?) AND EXISTS (SELECT 1 FROM m_catalog_work AS w WHERE ((w.tenant_id = v.tenant_id) AND (w.work_key = v.work_key) AND (w.target_space = ?))) AND (v.work_key IN (SELECT value FROM json_each(?)))) LIMIT 100;
-- name: index.encode
INSERT INTO m_catalog_vector(tenant_id, work_key, dimensions, payload, digest) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tenant_id, work_key) DO UPDATE SET dimensions = excluded.dimensions, payload = excluded.payload, digest = excluded.digest;
-- name: index.erase
DELETE FROM m_catalog_vector WHERE ((tenant_id = ?) AND (work_key = ?) AND (NOT EXISTS (SELECT 1 FROM m_catalog_document WHERE ((tenant_id = ?) AND (work_key = ?)))));
-- name: index.index
INSERT INTO m_catalog_document(tenant_id, capability_id, generation, target_space, revision, description_digest, work_key, indexed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: index.post
INSERT INTO m_catalog_posting(tenant_id, target_space, generation, token_hash, capability_id) VALUES (?, ?, ?, ?, ?);
-- name: index.hits
SELECT p.capability_id, d.work_key, c.revision, c.kind, c.resource_id, c.version, c.reference_id, c.reference_version, c.delivery_mode, c.digest FROM m_catalog_posting AS p JOIN m_catalog_document AS d USING (tenant_id, capability_id, generation) JOIN m_capability AS c USING (tenant_id, capability_id) JOIN m_catalog_stream AS s USING (tenant_id, source_installation, source_epoch, source_space) WHERE ((p.tenant_id = ?) AND (p.target_space = ?) AND (p.generation = ?) AND (p.token_hash = ?) AND ((? = '') OR (c.kind = ?)) AND (p.capability_id > ?) AND (s.state = 'ready') AND (c.state = 'active') AND (c.revision = d.revision) AND (c.target_space = p.target_space)) ORDER BY p.capability_id LIMIT 100;
-- name: index.blocked
SELECT c.capability_id, c.revision, c.kind, c.resource_id, c.version, c.reference_id, c.reference_version, c.delivery_mode, c.digest FROM m_catalog_stream AS s CROSS JOIN m_capability AS c WHERE ((s.tenant_id = ?) AND (s.state IN ('pending', 'gap', 'quarantined')) AND (c.tenant_id = s.tenant_id) AND (c.source_installation = s.source_installation) AND (c.source_epoch = s.source_epoch) AND (c.source_space = s.source_space) AND (c.target_space = ?) AND (c.state = 'active') AND ((? = '') OR (c.kind = ?)) AND (c.capability_id > ?)) ORDER BY c.capability_id LIMIT 50;
-- name: index.revoked
SELECT d.capability_id, d.generation, d.target_space, d.revision, d.work_key FROM m_capability AS c JOIN m_catalog_document AS d USING (tenant_id, target_space, capability_id) WHERE ((c.tenant_id = ?) AND (c.target_space = ?) AND (c.state = 'revoked')) ORDER BY c.capability_id, d.generation LIMIT 100;
-- name: index.tokens
SELECT token_hash FROM m_catalog_posting WHERE ((tenant_id = ?) AND (capability_id = ?) AND (generation = ?));
-- name: index.health
SELECT COALESCE(SUM((e.sequence <= s.sequence)), 0) AS watermark, COUNT(*) AS head FROM m_capability_event AS e JOIN m_catalog_stream AS s USING (tenant_id, source_installation, source_epoch, source_space) WHERE ((e.tenant_id = ?) AND (e.capability_id = ?));
-- name: index.cleaned
SELECT COUNT(*) AS n FROM m_catalog_cleanup WHERE ((tenant_id = ?) AND (target_space = ?) AND (capability_id = ?));
