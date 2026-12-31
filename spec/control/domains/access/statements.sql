-- name: access.settingsInit
INSERT INTO m_tenant_settings(tenant_id) VALUES (?) ON CONFLICT DO NOTHING;
-- name: access.bindingInit
INSERT INTO m_iam_binding(tenant_id, binding_id, issuer_key, epoch, active) VALUES (?, ?, ?, ?, 1) ON CONFLICT(tenant_id, binding_id) DO NOTHING;
-- name: access.memberInit
INSERT INTO m_member(tenant_id, member_id, issuer_key, subject_key, active, node) VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT(tenant_id, member_id) DO NOTHING;
-- name: access.principalInit
INSERT INTO m_principal(tenant_id, principal_id, member_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING;
-- name: access.current
SELECT m.identity_epoch, m.node, m.issuer_key, m.subject_key FROM m_member AS m JOIN m_tenant AS t USING (tenant_id) JOIN m_tenant_settings AS st USING (tenant_id) WHERE ((st.identity_gap = 0) AND (st.identity_frozen = 0) AND (m.tenant_id = ?) AND (m.member_id = ?) AND (m.active = 1) AND (t.active = 1));
-- name: access.space
SELECT sm.membership_epoch, sm.role FROM m_space_member AS sm JOIN m_space AS s USING (tenant_id, space_id) JOIN m_member AS m USING (tenant_id, member_id) JOIN m_tenant_settings AS st USING (tenant_id) WHERE ((sm.tenant_id = ?) AND (sm.space_id = ?) AND (sm.member_id = ?) AND (sm.active = 1) AND (m.active = 1) AND (st.identity_gap = 0) AND (st.identity_frozen = 0) AND (s.state = 'active') AND (s.source_gap IS NULL) AND ((st.space_mode = 'manual') OR ((st.valid_until > ?) AND (st.gap IS NULL))));
-- name: access.receipt
SELECT digest, receipt, receipt_hash FROM m_audit_event WHERE ((tenant_id = ?) AND (actor = ?) AND (action = ?) AND (request_id = ?));
-- name: access.audit
INSERT INTO m_audit_event(tenant_id, actor, action, request_id, digest, receipt, receipt_hash, occurred_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: access.handover
INSERT INTO m_handover(tenant_id, handover_id, kind, resource_id, from_member, to_member, revision, operator, request_id, content_id, occurred_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: access.session
SELECT tenant_id, member_id, session_id, identity_epoch FROM m_login_session WHERE ((token_hash = ?) AND (revoked_ms IS NULL) AND (expires_ms > ?));
-- name: access.live
SELECT granted, rights_until FROM m_login_session WHERE ((tenant_id = ?) AND (member_id = ?) AND (session_id = ?) AND (identity_epoch = ?) AND (revoked_ms IS NULL) AND (expires_ms > ?));
-- name: access.seedSpace
INSERT INTO m_space(tenant_id, space_id, name, state) VALUES (?, ?, ?, 'active') ON CONFLICT DO NOTHING;
-- name: access.seedMembership
INSERT INTO m_space_member(tenant_id, space_id, member_id, role, membership_epoch, active) VALUES (?, ?, ?, ?, 1, 1) ON CONFLICT DO NOTHING;
-- name: access.cut
SELECT position, chain_hash FROM m_recovery_action WHERE (installation_id = ?) ORDER BY position DESC LIMIT 1;
-- name: access.append
INSERT INTO m_recovery_action(installation_id, position, event_hash, chain_hash, previous_hash, kind, proof, proof_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: access.unpublished
SELECT installation_id, position, event_hash, chain_hash, previous_hash, kind, proof, proof_hash, journal, journal_hash FROM m_recovery_action WHERE ((installation_id = ?) AND (position > ?)) ORDER BY position;
-- name: access.checkpoint
UPDATE m_installation SET recovery_point = ? WHERE ((installation_id = ?) AND (recovery_point = ?));
-- name: space.settings
SELECT tenant_id, space_mode, mode_epoch, settings_rev, model_settings_rev, default_model_id, default_model_ver, checkpoint_seq, valid_until, gap, pending_epoch, manifest_ref, identity_gap, identity_frozen, last_candidate FROM m_tenant_settings WHERE (tenant_id = ?);
-- name: space.list
SELECT s.space_id AS spaceId, s.name, s.state, s.revision, owner.member_id AS owner, s.source_gap AS gap, EXISTS (SELECT 1 AS present FROM m_space_member AS self JOIN m_tenant_settings AS st USING (tenant_id) WHERE ((self.tenant_id = s.tenant_id) AND (self.space_id = s.space_id) AND (self.member_id = ?) AND (self.active = 1) AND (s.state = 'active') AND (s.source_gap IS NULL) AND ((st.space_mode = 'manual') OR ((st.gap IS NULL) AND (st.valid_until > ?))))) AS isMember FROM m_space AS s LEFT JOIN m_space_member AS owner ON ((owner.tenant_id = s.tenant_id) AND (owner.space_id = s.space_id) AND (owner.role = 'owner') AND (owner.active = 1)) WHERE ((s.tenant_id = ?) AND (s.space_id > ?) AND ((? = 1) OR EXISTS (SELECT 1 AS present FROM m_space_member AS m WHERE ((m.tenant_id = s.tenant_id) AND (m.space_id = s.space_id) AND (m.member_id = ?) AND (m.active = 1))))) ORDER BY s.space_id LIMIT 101;
-- name: space.get
SELECT s.tenant_id, s.space_id, s.name, s.state, s.revision, s.external_id, s.source_rev, s.source_gap, owner.member_id AS owner FROM m_space AS s LEFT JOIN m_space_member AS owner ON ((owner.tenant_id = s.tenant_id) AND (owner.space_id = s.space_id) AND (owner.role = 'owner') AND (owner.active = 1)) WHERE ((s.tenant_id = ?) AND (s.space_id = ?));
-- name: space.create
INSERT INTO m_space(tenant_id, space_id, name, state) VALUES (?, ?, ?, 'active');
-- name: space.activeMember
SELECT sm.role, sm.membership_epoch FROM m_space_member AS sm JOIN m_member AS m ON ((sm.tenant_id = m.tenant_id) AND (sm.member_id = m.member_id)) WHERE ((sm.tenant_id = ?) AND (sm.space_id = ?) AND (sm.member_id = ?) AND (sm.active = 1) AND (m.active = 1) AND (m.node = 0) AND (m.issuer_key <> 'staff'));
-- name: space.members
SELECT sm.member_id AS actor, sm.role, sm.membership_epoch AS epoch FROM m_space_member AS sm JOIN m_member AS m ON ((sm.tenant_id = m.tenant_id) AND (sm.member_id = m.member_id)) WHERE ((sm.tenant_id = ?) AND (sm.space_id = ?) AND (sm.active = 1) AND (m.active = 1) AND (m.node = 0) AND (m.issuer_key <> 'staff') AND (sm.member_id > ?)) ORDER BY sm.member_id LIMIT 101;
-- name: space.add
INSERT INTO m_space_member(tenant_id, space_id, member_id, role, membership_epoch, active) VALUES (?, ?, ?, 'member', 1, 1) ON CONFLICT(tenant_id, space_id, member_id) DO UPDATE SET active = 1, role = 'member', membership_epoch = (membership_epoch + 1) WHERE (active = 0);
-- name: space.remove
UPDATE m_space_member SET active = 0, role = 'member' WHERE ((tenant_id = ?) AND (space_id = ?) AND (member_id = ?) AND (active = 1));
-- name: space.role
UPDATE m_space_member SET role = ? WHERE ((tenant_id = ?) AND (space_id = ?) AND (member_id = ?) AND (active = 1));
-- name: space.revise
UPDATE m_space SET name = ?, state = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (space_id = ?) AND (revision = ?));
-- name: identity.binding
SELECT tenant_id, binding_id, issuer_key, epoch, active, gap FROM m_iam_binding WHERE ((tenant_id = ?) AND (active = 1));
-- name: identity.retire
UPDATE m_iam_binding SET active = 0 WHERE ((tenant_id = ?) AND (active = 1));
-- name: identity.expire
UPDATE m_login_session SET revoked_ms = ? WHERE ((tenant_id = ?) AND (revoked_ms IS NULL));
-- name: identity.open
INSERT INTO m_signin_attempt(tenant_id, binding_id, state_hash, browser_hash, nonce_hash, content_id, expires_ms, claimed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, NULL);
-- name: identity.attempt
SELECT tenant_id, binding_id, content_id, nonce_hash FROM m_signin_attempt WHERE ((state_hash = ?) AND (browser_hash = ?) AND (expires_ms > ?) AND (claimed_ms IS NULL));
-- name: identity.claim
UPDATE m_signin_attempt SET claimed_ms = ? WHERE ((tenant_id = ?) AND (state_hash = ?) AND (claimed_ms IS NULL) AND (expires_ms > ?));
-- name: identity.subject
SELECT member_id, identity_epoch, active FROM m_member WHERE ((tenant_id = ?) AND (issuer_key = ?) AND (subject_key = ?) AND (node = 0));
-- name: identity.login
INSERT INTO m_login_session(tenant_id, member_id, session_id, binding_id, identity_epoch, token_hash, sid_hash, expires_ms, sid_ref, granted, rights_until, rights_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: identity.session
SELECT s.tenant_id, s.session_id, s.sid_ref, s.binding_id, s.rights_rev, m.subject_key, s.member_id, s.identity_epoch FROM m_login_session AS s JOIN m_member AS m ON ((s.tenant_id = m.tenant_id) AND (s.member_id = m.member_id)) JOIN m_iam_binding AS b ON ((b.tenant_id = s.tenant_id) AND (b.binding_id = s.binding_id)) WHERE ((s.token_hash = ?) AND (s.revoked_ms IS NULL) AND (s.expires_ms > ?) AND (m.active = 1) AND (s.identity_epoch = m.identity_epoch) AND (b.active = 1) AND (b.gap = 0));
-- name: identity.principal
SELECT s.tenant_id, s.session_id, s.sid_ref, s.sid_hash, s.binding_id, s.rights_rev, s.granted, s.rights_until, s.expires_ms, m.subject_key, s.member_id FROM m_login_session AS s JOIN m_member AS m ON ((s.tenant_id = m.tenant_id) AND (s.member_id = m.member_id)) JOIN m_iam_binding AS b ON ((b.tenant_id = s.tenant_id) AND (b.binding_id = s.binding_id)) JOIN m_tenant_settings AS st ON (st.tenant_id = s.tenant_id) JOIN m_tenant AS t ON (t.tenant_id = s.tenant_id) WHERE ((s.tenant_id = ?) AND (s.member_id = ?) AND (s.session_id = ?) AND (s.identity_epoch = ?) AND (s.revoked_ms IS NULL) AND (s.expires_ms > ?) AND (m.active = 1) AND (m.node = 0) AND (t.active = 1) AND (s.identity_epoch = m.identity_epoch) AND (b.active = 1) AND (b.gap = 0) AND (st.identity_gap = 0) AND (st.identity_frozen = 0));
-- name: identity.refresh
UPDATE m_login_session SET granted = ?, rights_until = ?, rights_rev = ? WHERE ((tenant_id = ?) AND (session_id = ?) AND (rights_rev <= ?) AND (revoked_ms IS NULL) AND (expires_ms > ?));
-- name: identity.logout
UPDATE m_login_session SET revoked_ms = ? WHERE ((tenant_id = ?) AND (token_hash = ?) AND (revoked_ms IS NULL));
-- name: identity.device
UPDATE m_login_session SET revoked_ms = ? WHERE ((tenant_id = ?) AND (binding_id = ?) AND (member_id = ?) AND (sid_hash = ?) AND (revoked_ms IS NULL));
-- name: identity.close
UPDATE m_login_session SET revoked_ms = ? WHERE ((tenant_id = ?) AND (member_id = ?) AND (revoked_ms IS NULL));
-- name: identity.ownerLost
UPDATE m_space SET state = 'unclaimed', revision = (revision + 1) WHERE ((tenant_id = ?) AND (state = 'active') AND (space_id IN (SELECT space_id FROM m_space_member WHERE ((tenant_id = ?) AND (member_id = ?) AND (role = 'owner') AND (active = 1)))));
-- name: identity.dropMemberships
UPDATE m_space_member SET active = 0, role = 'member' WHERE ((tenant_id = ?) AND (member_id = ?) AND (active = 1));
-- name: identity.previous
SELECT digest FROM m_membership_barrier WHERE ((tenant_id = ?) AND (source = ?) AND (event_id = ?));
-- name: identity.sequence
SELECT COALESCE(MAX(sequence), 0) AS seq FROM m_membership_barrier WHERE ((tenant_id = ?) AND (source = ?));
-- name: identity.revision
SELECT COALESCE(MAX(revision), 0) AS rev FROM m_membership_barrier WHERE ((tenant_id = ?) AND (source = ?) AND (member_id = ?));
-- name: identity.receive
INSERT INTO m_membership_barrier(tenant_id, member_id, source, revision, event_id, digest, sequence) VALUES (?, ?, ?, ?, ?, ?, ?);
-- name: identity.sweepContent
UPDATE m_tenant_content SET payload = ZEROBLOB(0) WHERE ((tenant_id = ?) AND (purpose = 'oidc.attempt') AND (content_id IN (SELECT content_id FROM m_signin_attempt WHERE ((tenant_id = ?) AND ((expires_ms <= ?) OR (claimed_ms IS NOT NULL))))));
-- name: identity.sweep
DELETE FROM m_signin_attempt WHERE ((tenant_id = ?) AND ((expires_ms <= ?) OR (claimed_ms IS NOT NULL)));
-- name: identity.purge
DELETE FROM m_tenant_content WHERE ((tenant_id = ?) AND (purpose = 'oidc.attempt') AND (LENGTH(payload) = 0));
-- name: identity.clearClaim
DELETE FROM m_signin_attempt WHERE ((tenant_id = ?) AND (state_hash = ?) AND (claimed_ms IS NOT NULL));
-- name: identity.erase
DELETE FROM m_tenant_content WHERE ((tenant_id = ?) AND (purpose = 'oidc.attempt') AND (content_id = ?));
-- name: delivery.consume
INSERT INTO m_platform_audit(event_id, action, digest, occurred_ms) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: identity.block
UPDATE m_tenant_settings SET identity_gap = MAX(identity_gap, ?) WHERE (tenant_id = ?);
-- name: identity.advance
UPDATE m_tenant_settings SET identity_gap = 0 WHERE ((tenant_id = ?) AND (identity_gap > 0) AND (identity_gap <= ?));
-- name: identity.frozen
UPDATE m_tenant_settings SET identity_frozen = ? WHERE (tenant_id = ?);
-- name: identity.denyAccount
UPDATE m_member SET identity_denied = ?, active = CASE WHEN ((? = 0) AND (application_denied = 0)) THEN 1 ELSE 0 END, identity_epoch = (identity_epoch + 1) WHERE ((tenant_id = ?) AND (member_id = ?) AND (node = 0));
-- name: identity.denyApplication
UPDATE m_member SET application_denied = ?, active = CASE WHEN ((? = 0) AND (identity_denied = 0)) THEN 1 ELSE 0 END, identity_epoch = (identity_epoch + 1) WHERE ((tenant_id = ?) AND (member_id = ?) AND (node = 0));
-- name: identity.watermark
SELECT COALESCE(MAX(revision), 0) AS rev FROM m_membership_barrier WHERE ((tenant_id = ?) AND (source = ?) AND (member_id = ?) AND (scope = ?));
-- name: identity.delivered
INSERT INTO m_membership_barrier(tenant_id, member_id, source, revision, event_id, digest, sequence, scope) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: access.journal
UPDATE m_recovery_action SET journal = ?, journal_hash = ? WHERE ((installation_id = ?) AND (position = ?) AND (journal IS NULL));
-- name: access.journalRead
SELECT previous_hash, journal, journal_hash FROM m_recovery_action WHERE ((installation_id = ?) AND (position = ?));
-- name: access.candidates
SELECT member_id AS actor FROM m_member WHERE ((tenant_id = ?) AND (active = 1) AND (node = 0) AND (issuer_key <> 'staff') AND (member_id > ?)) ORDER BY member_id LIMIT 101;
-- name: access.auditList
SELECT actor, action, request_id, digest, occurred_ms FROM m_audit_event WHERE ((tenant_id = ?) AND (occurred_ms < ?)) ORDER BY occurred_ms DESC, actor, action, request_id LIMIT 100;
-- name: access.auditListAt
SELECT actor, action, request_id, digest, occurred_ms FROM m_audit_event WHERE ((tenant_id = ?) AND (occurred_ms = ?)) ORDER BY actor, action, request_id;
