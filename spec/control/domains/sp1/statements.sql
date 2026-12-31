-- name: sp1.receive
INSERT INTO m_inbox_record(tenant_id, source, mode_epoch, event_id, event_type, external_id, revision, part, digest, fact_digest, content_id, status, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: sp1.receipt
SELECT tenant_id, source, mode_epoch, event_id, event_type, external_id, revision, part, digest, fact_digest, content_id, status, reason, received_ms, applied_ms, notify_pending FROM m_inbox_record WHERE ((tenant_id = ?) AND (source = ?) AND (mode_epoch = ?) AND (event_id = ?));
-- name: sp1.slot
SELECT tenant_id, source, mode_epoch, event_id, event_type, external_id, revision, part, digest, fact_digest, content_id, status, reason, received_ms, applied_ms, notify_pending FROM m_inbox_record WHERE ((tenant_id = ?) AND (source = ?) AND (mode_epoch = ?) AND (external_id = ?) AND (revision = ?) AND (part = ?)) ORDER BY received_ms, event_id LIMIT 1;
-- name: sp1.conflict
UPDATE m_inbox_record SET status = 'conflict', reason = 'conflict' WHERE ((tenant_id = ?) AND (source = ?) AND (mode_epoch = ?) AND (event_id = ?));
-- name: sp1.inbox
SELECT tenant_id, source, mode_epoch, event_id, event_type, external_id, revision, part, digest, fact_digest, content_id, status, reason, received_ms, applied_ms, notify_pending FROM m_inbox_record WHERE ((tenant_id = ?) AND (source = ?) AND (mode_epoch = ?) AND (status <> 'applied')) ORDER BY external_id, revision, part, event_id;
-- name: sp1.latest
SELECT tenant_id, source, mode_epoch, event_id, event_type, external_id, revision, part, digest, fact_digest, content_id, status, reason, received_ms, applied_ms, notify_pending FROM m_inbox_record WHERE ((tenant_id = ?) AND (source = ?) AND (mode_epoch = ?) AND (external_id = '') AND (status = 'applied')) ORDER BY revision DESC LIMIT 1;
-- name: sp1.finish
UPDATE m_inbox_record SET status = 'applied', applied_ms = ?, reason = NULL, notify_pending = 1 WHERE ((tenant_id = ?) AND (source = ?) AND (mode_epoch = ?) AND (external_id = ?) AND (revision = ?) AND (status IN ('pending', 'blocked')));
-- name: sp1.block
UPDATE m_inbox_record SET status = 'blocked', reason = ? WHERE ((tenant_id = ?) AND (source = ?) AND (mode_epoch = ?) AND (external_id = ?) AND (revision = ?) AND (status = 'pending'));
-- name: sp1.spaces
SELECT s.tenant_id, s.space_id, s.name, s.state, s.revision, s.external_id, s.source_rev, s.source_gap, sm.member_id AS owner FROM m_space AS s LEFT JOIN m_space_member AS sm ON ((s.tenant_id = sm.tenant_id) AND (s.space_id = sm.space_id) AND (sm.active = 1) AND (sm.role = 'owner')) WHERE (s.tenant_id = ?) ORDER BY s.space_id;
-- name: sp1.people
SELECT sm.member_id, m.issuer_key, m.subject_key, sm.role, sm.membership_epoch, m.identity_epoch FROM m_space_member AS sm JOIN m_member AS m USING (tenant_id, member_id) WHERE ((sm.tenant_id = ?) AND (sm.space_id = ?) AND (m.node = 0) AND (m.issuer_key <> 'staff') AND (sm.active = 1) AND (m.active = 1)) ORDER BY m.issuer_key, m.subject_key;
-- name: sp1.byExternal
SELECT tenant_id, space_id, name, state, revision, external_id, source_rev, source_gap FROM m_space WHERE ((tenant_id = ?) AND (external_id = ?));
-- name: sp1.mark
UPDATE m_space SET source_gap = ? WHERE ((tenant_id = ?) AND (external_id = ?) AND (source_gap IS NOT ?));
-- name: sp1.freeze
UPDATE m_tenant_settings SET gap = ? WHERE ((tenant_id = ?) AND (gap IS NOT ?));
-- name: sp1.create
INSERT INTO m_space(tenant_id, space_id, name, state, external_id, source_rev) VALUES (?, ?, ?, 'unclaimed', ?, 1);
-- name: sp1.advance
UPDATE m_space SET name = ?, state = ?, source_rev = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (space_id = ?) AND (source_rev = ?));
-- name: sp1.assign
UPDATE m_space SET name = ?, state = ?, source_rev = ?, revision = (revision + 1), external_id = ?, source_gap = NULL WHERE ((tenant_id = ?) AND (space_id = ?) AND (revision = ?));
-- name: sp1.detach
UPDATE m_space SET source_rev = 0, source_gap = NULL WHERE (tenant_id = ?);
-- name: sp1.preview
UPDATE m_tenant_settings SET manifest_ref = ?, pending_epoch = ?, last_candidate = ? WHERE ((tenant_id = ?) AND (settings_rev = ?) AND ((pending_epoch IS NULL) OR (pending_epoch = ?)));
-- name: sp1.cancel
UPDATE m_tenant_settings SET pending_epoch = NULL, manifest_ref = NULL WHERE ((tenant_id = ?) AND (settings_rev = ?) AND (pending_epoch = ?) AND (manifest_ref = ?));
-- name: sp1.commit
UPDATE m_tenant_settings SET space_mode = ?, mode_epoch = ?, settings_rev = (settings_rev + 1), manifest_ref = NULL, pending_epoch = NULL, checkpoint_seq = ?, valid_until = ?, gap = NULL WHERE ((tenant_id = ?) AND (settings_rev = ?) AND (pending_epoch = ?) AND (manifest_ref = ?));
-- name: sp1.checkpoint
UPDATE m_tenant_settings SET valid_until = ?, checkpoint_seq = ?, gap = NULL WHERE ((tenant_id = ?) AND (mode_epoch = ?) AND (checkpoint_seq < ?));
