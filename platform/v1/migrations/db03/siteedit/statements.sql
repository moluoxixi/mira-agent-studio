-- name: siteedit.begin
INSERT INTO m_site_edit VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'running',NULL,NULL);
-- name: siteedit.byId
SELECT * FROM m_site_edit WHERE tenant_id=? AND space_id=? AND site_id=? AND edit_id=? AND actor=?;
-- name: siteedit.checkpoint
UPDATE m_site_edit SET candidate_id=?,candidate_digest=?,state='ready'
 WHERE tenant_id=? AND space_id=? AND edit_id=? AND actor=? AND state='running' AND expires_ms>?;
-- name: siteedit.fail
UPDATE m_site_edit SET state='failed' WHERE tenant_id=? AND space_id=? AND edit_id=? AND actor=? AND state='running';
-- name: siteedit.save
UPDATE m_site_edit SET state='saved' WHERE tenant_id=? AND space_id=? AND edit_id=? AND actor=? AND state='ready' AND expires_ms>?;
