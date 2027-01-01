-- name: siteedit.begin
INSERT INTO m_site_edit(tenant_id, space_id, site_id, edit_id, base_version, base_revision, actor, run_id, job_id, environment_id, model_id, model_ver, expires_ms, state, candidate_id, candidate_digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, NULL);
-- name: siteedit.byId
SELECT tenant_id, space_id, site_id, edit_id, base_version, base_revision, actor, run_id, job_id, environment_id, model_id, model_ver, expires_ms, state, candidate_id, candidate_digest FROM m_site_edit WHERE ((tenant_id = ?) AND (space_id = ?) AND (site_id = ?) AND (edit_id = ?) AND (actor = ?));
-- name: siteedit.checkpoint
UPDATE m_site_edit SET candidate_id = ?, candidate_digest = ?, state = 'ready' WHERE ((tenant_id = ?) AND (space_id = ?) AND (edit_id = ?) AND (actor = ?) AND (state = 'running') AND (expires_ms > ?));
-- name: siteedit.fail
UPDATE m_site_edit SET state = 'failed' WHERE ((tenant_id = ?) AND (space_id = ?) AND (edit_id = ?) AND (actor = ?) AND (state = 'running'));
-- name: siteedit.save
UPDATE m_site_edit SET state = 'saved' WHERE ((tenant_id = ?) AND (space_id = ?) AND (edit_id = ?) AND (actor = ?) AND (state = 'ready') AND (expires_ms > ?));
