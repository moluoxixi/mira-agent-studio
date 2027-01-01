-- name: catalogOps.pending
SELECT d.capability_id, d.source_revision, d.source_digest, d.revision, d.title, d.reason, c.kind, c.version, c.resource_id, c.delivery_mode, c.reference_id, c.reference_version FROM m_catalog_description AS d JOIN m_capability AS c USING (tenant_id, capability_id) WHERE ((d.tenant_id = ?) AND (d.space_id = ?) AND (c.target_space = ?) AND (d.state = 'pending') AND (c.state = 'active') AND (c.delivery_mode <> 'gateway') AND (c.revision = d.source_revision) AND (c.digest = d.source_digest) AND ((d.proposer = ?) = ?) AND ((? = 'all') OR (c.kind = ?)) AND (d.capability_id > ?)) ORDER BY d.capability_id LIMIT 50;
-- name: catalogOps.feedback
SELECT requirement_id, kind, revision, target_hash, reason FROM m_catalog_feedback WHERE ((tenant_id = ?) AND (space_id = ?) AND (actor = ?) AND (creation_id = ?) AND (plan_id = ?)) ORDER BY requirement_id, kind;
-- name: catalogOps.record
INSERT INTO m_catalog_feedback(tenant_id, space_id, actor, creation_id, plan_id, requirement_id, kind, revision, target_hash, reason, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: catalogOps.changes
SELECT tenant_id, space_id, sequence, kind, capability_id, term, revision, changed_ms FROM m_catalog_change WHERE ((tenant_id = ?) AND (space_id = ?) AND (sequence > ?)) ORDER BY sequence LIMIT ?;
-- name: catalogOps.watermark
SELECT COALESCE(MAX(sequence), 0) AS sequence FROM m_catalog_change WHERE ((tenant_id = ?) AND (space_id = ?));
-- name: catalogOps.notify
INSERT INTO m_catalog_change(tenant_id, space_id, sequence, kind, capability_id, term, revision, changed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: catalogOps.term
SELECT definition, state, revision FROM m_catalog_term WHERE ((tenant_id = ?) AND (space_id = ?) AND (term = ?));
-- name: catalogOps.terms
SELECT t.space_id, t.term, t.definition, t.state, t.revision, ((t.state = 'active') AND EXISTS (SELECT 1 FROM m_catalog_term AS peer WHERE ((peer.tenant_id = t.tenant_id) AND (peer.space_id = CASE t.space_id WHEN '@tenant' THEN ? ELSE '@tenant' END) AND (peer.term = t.term) AND (peer.state = 'active') AND (peer.definition <> t.definition)))) AS ambiguous FROM m_catalog_term AS t WHERE ((t.tenant_id = ?) AND (t.space_id IN ('@tenant', ?)) AND ((? = 0) OR (t.state = 'active')) AND ((t.term, t.space_id) > (?, ?))) ORDER BY t.term, t.space_id LIMIT ?;
-- name: catalogOps.insertTerm
INSERT INTO m_catalog_term(tenant_id, space_id, term, definition, state, revision, changed_by, reason, changed_ms) VALUES (?, ?, ?, ?, 'active', 1, ?, ?, ?);
-- name: catalogOps.updateTerm
UPDATE m_catalog_term SET definition = ?, state = ?, revision = (revision + 1), changed_by = ?, reason = ?, changed_ms = ? WHERE ((tenant_id = ?) AND (space_id = ?) AND (term = ?) AND (revision = ?));
-- name: catalogOps.description
SELECT source_digest, source_revision, revision, state, title, proposer, reason, decision_reason FROM m_catalog_description WHERE ((tenant_id = ?) AND (space_id = ?) AND (capability_id = ?)) ORDER BY revision DESC LIMIT 1;
-- name: catalogOps.approved
SELECT d.title, d.revision FROM m_catalog_description AS d JOIN m_capability AS c ON ((c.tenant_id = d.tenant_id) AND (c.capability_id = d.capability_id) AND (c.digest = d.source_digest) AND (c.revision = d.source_revision)) WHERE ((d.tenant_id = ?) AND (d.space_id = ?) AND (d.capability_id = ?) AND (d.source_digest = ?) AND (d.state = 'approved') AND (c.state = 'active')) ORDER BY d.revision DESC LIMIT 1;
-- name: catalogOps.propose
INSERT INTO m_catalog_description(tenant_id, space_id, capability_id, source_digest, source_revision, revision, title, state, proposer, reason, proposed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?);
-- name: catalogOps.decide
UPDATE m_catalog_description SET state = ?, reviewer = ?, decision_reason = ?, decided_ms = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (space_id = ?) AND (capability_id = ?) AND (source_digest = ?) AND (source_revision = ?) AND (revision = ?) AND (state = 'pending') AND (proposer <> ?));
