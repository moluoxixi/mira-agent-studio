-- name: intake.create
INSERT INTO m_intake VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,'preparing');
-- name: intake.get
SELECT i.*,c.job_id,c.manifest_digest FROM m_intake i LEFT JOIN m_intake_confirmation c USING(tenant_id,space_id,intake_id)
 WHERE i.tenant_id=? AND i.space_id=? AND i.intake_id=? AND i.author=?;
-- name: intake.list
SELECT intake_id FROM m_intake WHERE tenant_id=? AND space_id=? AND author=? ORDER BY created_ms DESC,intake_id LIMIT 50;
-- name: intake.lines
SELECT * FROM m_intake_line WHERE tenant_id=? AND space_id=? AND intake_id=? ORDER BY position;
-- name: intake.add
INSERT INTO m_intake_line VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING;
-- name: intake.advance
UPDATE m_intake SET revision=revision+1,state=? WHERE tenant_id=? AND space_id=? AND intake_id=?
 AND revision=? AND state!='confirmed' AND expires_ms>?;
-- name: intake.confirm
INSERT INTO m_intake_confirmation VALUES(?,?,?,?,?,?,?,?);
-- name: intake.confirmed
SELECT i.*,c.job_id,c.manifest_digest FROM m_intake_confirmation c JOIN m_intake i USING(tenant_id,space_id,intake_id)
 WHERE c.tenant_id=? AND c.space_id=? AND c.actor=? AND c.job_id=? AND i.state='confirmed' AND c.revision=i.revision;
-- name: intake.coverage
SELECT count(*) AS count FROM m_intake_confirmation c JOIN m_intake_line l USING(tenant_id,space_id,intake_id)
 JOIN m_file_use u ON u.tenant_id=c.tenant_id AND u.job_id=c.job_id AND u.file_id=l.file_id AND u.ordinal=l.position AND u.digest=l.digest
 JOIN m_file_asset f ON f.tenant_id=l.tenant_id AND f.file_id=l.file_id AND f.digest=l.digest AND f.size_bytes=l.size_bytes
 WHERE c.tenant_id=? AND c.space_id=? AND c.job_id=? AND c.actor=? AND f.actor=c.actor AND f.space_id=c.space_id;
-- name: recovery.intakeFiles
SELECT f.file_id AS object_id,f.content_id,f.digest,f.created_ms,
 (EXISTS(SELECT 1 FROM m_file_use u WHERE u.tenant_id=f.tenant_id AND u.file_id=f.file_id)
 OR EXISTS(SELECT 1 FROM m_intake_line i WHERE i.tenant_id=f.tenant_id AND i.file_id=f.file_id)) AS bound,
 EXISTS(SELECT 1 FROM m_file_asset other WHERE other.tenant_id=f.tenant_id
 AND other.file_id<>f.file_id AND other.content_id=f.content_id) AS shared
FROM m_file_asset f WHERE f.tenant_id=? AND f.created_ms<=? ORDER BY f.file_id;
