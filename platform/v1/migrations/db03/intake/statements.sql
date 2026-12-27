-- name: intake.create
INSERT INTO m_intake(tenant_id, space_id, intake_id, author, identity_epoch, membership_epoch, agent_id, version, basis_id, grant_rev, content_id, created_ms, expires_ms, revision, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'preparing');
-- name: intake.get
SELECT i.tenant_id, i.space_id, i.intake_id, i.author, i.identity_epoch, i.membership_epoch, i.agent_id, i.version, i.basis_id, i.grant_rev, i.content_id, i.created_ms, i.expires_ms, i.revision, i.state, c.job_id, c.manifest_digest FROM m_intake AS i LEFT JOIN m_intake_confirmation AS c USING (tenant_id, space_id, intake_id) WHERE ((i.tenant_id = ?) AND (i.space_id = ?) AND (i.intake_id = ?) AND (i.author = ?));
-- name: intake.list
SELECT intake_id FROM m_intake WHERE ((tenant_id = ?) AND (space_id = ?) AND (author = ?)) ORDER BY created_ms DESC, intake_id LIMIT 50;
-- name: intake.lines
SELECT tenant_id, space_id, intake_id, position, file_id, digest, size_bytes, batch_revision, verified_ms FROM m_intake_line WHERE ((tenant_id = ?) AND (space_id = ?) AND (intake_id = ?)) ORDER BY position;
-- name: intake.add
INSERT INTO m_intake_line(tenant_id, space_id, intake_id, position, file_id, digest, size_bytes, batch_revision, verified_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: intake.advance
UPDATE m_intake SET revision = (revision + 1), state = ? WHERE ((tenant_id = ?) AND (space_id = ?) AND (intake_id = ?) AND (revision = ?) AND (state <> 'confirmed') AND (expires_ms > ?));
-- name: intake.confirm
INSERT INTO m_intake_confirmation(tenant_id, space_id, intake_id, revision, manifest_digest, job_id, actor, confirmed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: intake.confirmed
SELECT i.tenant_id, i.space_id, i.intake_id, i.author, i.identity_epoch, i.membership_epoch, i.agent_id, i.version, i.basis_id, i.grant_rev, i.content_id, i.created_ms, i.expires_ms, i.revision, i.state, c.job_id, c.manifest_digest FROM m_intake_confirmation AS c JOIN m_intake AS i USING (tenant_id, space_id, intake_id) WHERE ((c.tenant_id = ?) AND (c.space_id = ?) AND (c.actor = ?) AND (c.job_id = ?) AND (i.state = 'confirmed') AND (c.revision = i.revision));
-- name: intake.coverage
SELECT COUNT(*) AS count FROM m_intake_confirmation AS c JOIN m_intake_line AS l USING (tenant_id, space_id, intake_id) JOIN m_file_use AS u ON ((u.tenant_id = c.tenant_id) AND (u.job_id = c.job_id) AND (u.file_id = l.file_id) AND (u.ordinal = l.position) AND (u.digest = l.digest)) JOIN m_file_asset AS f ON ((f.tenant_id = l.tenant_id) AND (f.file_id = l.file_id) AND (f.digest = l.digest) AND (f.size_bytes = l.size_bytes)) WHERE ((c.tenant_id = ?) AND (c.space_id = ?) AND (c.job_id = ?) AND (c.actor = ?) AND (f.actor = c.actor) AND (f.space_id = c.space_id));
-- name: recovery.intakeFiles
SELECT f.file_id AS object_id, f.content_id, 'file' AS purpose, f.digest, f.created_ms, (EXISTS (SELECT 1 AS present FROM m_file_use AS u WHERE ((u.tenant_id = f.tenant_id) AND (u.file_id = f.file_id))) OR EXISTS (SELECT 1 AS present FROM m_intake_line AS i WHERE ((i.tenant_id = f.tenant_id) AND (i.file_id = f.file_id)))) AS bound, EXISTS (SELECT 1 AS present FROM m_file_asset AS other WHERE ((other.tenant_id = f.tenant_id) AND (other.file_id <> f.file_id) AND (other.content_id = f.content_id))) AS shared FROM m_file_asset AS f WHERE ((f.tenant_id = ?) AND (f.created_ms <= ?)) ORDER BY f.file_id;
