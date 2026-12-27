-- name: sites.start
INSERT INTO m_site VALUES(?,?,?,?,?,?,0,0,NULL,NULL,'draft');
-- name: sites.get
SELECT * FROM m_site WHERE tenant_id=? AND space_id=? AND site_id=?;
-- name: sites.list
SELECT * FROM m_site WHERE tenant_id=? AND space_id=? AND (author=? OR live_version IS NOT NULL OR (?=1 AND state='pending'))
 ORDER BY rowid DESC LIMIT 100;
-- name: sites.version
SELECT v.*,j.actor,j.basis_id,j.state AS job_state,j.attempt_id AS last_attempt FROM m_site_version v
 JOIN m_job j USING(tenant_id,space_id,job_id)
 WHERE v.tenant_id=? AND v.space_id=? AND v.site_id=? AND v.version=?;
-- name: sites.createVersion
INSERT INTO m_site_version VALUES(?,?,?,?,?,?,?,?,?,?,?);
-- name: sites.draft
UPDATE m_site SET revision=revision+1,current_version=current_version+1,state='draft',preview_version=NULL
 WHERE tenant_id=? AND space_id=? AND site_id=? AND revision=? AND author=? AND state!='pending';
-- name: sites.preview
UPDATE m_site SET preview_version=current_version
 WHERE tenant_id=? AND space_id=? AND site_id=? AND current_version=? AND author=?;
-- name: sites.submit
UPDATE m_site SET state='pending',revision=revision+1 WHERE tenant_id=? AND space_id=? AND site_id=?
 AND revision=? AND state='draft' AND preview_version=current_version AND author=?;
-- name: sites.request
INSERT INTO m_site_publication VALUES(?,?,?,?,?,?,?,1,1,'pending',?,NULL);
-- name: sites.publication
SELECT p.*,r.author,r.digest,r.state AS review_state,g.valid_from,g.expires_ms,g.state AS grant_state,a.state AS policy_state
 FROM m_site_publication p JOIN m_review_request r USING(tenant_id,space_id,review_id)
 JOIN m_access_policy a USING(tenant_id,policy_id,policy_rev)
 JOIN m_resource_grantee g USING(tenant_id,grant_id,grant_rev,policy_id,policy_rev)
 WHERE p.tenant_id=? AND p.space_id=? AND p.site_id=? AND p.state=?
 AND a.resource_kind='site' AND a.resource_id=p.site_id AND a.action='read'
 AND g.target_kind='space' AND g.target_id=p.space_id AND r.kind='site' AND r.target=p.site_id;
-- name: sites.decision
UPDATE m_site_publication SET state=?,ended_ms=? WHERE tenant_id=? AND space_id=? AND review_id=? AND state=?;
-- name: sites.review
UPDATE m_site SET state=?,live_version=CASE WHEN ?=1 THEN current_version ELSE live_version END,revision=revision+1
 WHERE tenant_id=? AND space_id=? AND site_id=? AND revision=? AND state='pending' AND author<>?;
-- name: sites.withdraw
UPDATE m_site SET live_version=NULL,revision=revision+1,state=CASE WHEN state='published' THEN 'withdrawn' ELSE state END
 WHERE tenant_id=? AND space_id=? AND site_id=? AND revision=? AND author=? AND live_version IS NOT NULL;
