-- name: agent.get
SELECT * FROM m_agent WHERE tenant_id=? AND agent_id=?;
-- name: agent.count
SELECT COUNT(*) AS n FROM m_agent WHERE tenant_id=? AND space_id=?;
-- name: agent.start
INSERT INTO m_agent VALUES(?,?,?,?,1,?);
-- name: agent.number
UPDATE m_agent SET next_version=next_version+1 WHERE tenant_id=? AND space_id=? AND agent_id=? AND next_version=?;
-- name: agent.save
INSERT INTO m_agent_draft VALUES(?,?,?,?,?,?,?,?,?,0,?);
-- name: agent.draft
SELECT d.*,a.space_id FROM m_agent_draft d JOIN m_agent a USING(tenant_id,agent_id)
 WHERE d.tenant_id=? AND d.draft_id=? ORDER BY draft_rev DESC LIMIT 1;
-- name: agent.archive
UPDATE m_agent_draft SET archived=1 WHERE tenant_id=? AND draft_id=? AND draft_rev=? AND author=? AND archived=0;
-- name: agent.drafts
SELECT d.agent_id AS agentId,d.draft_id AS draftId,d.draft_rev AS revision,d.title,d.source_version AS sourceVersion,d.changed_ms AS changedMs
 FROM m_agent_draft d JOIN m_agent a USING(tenant_id,agent_id)
 WHERE d.tenant_id=? AND a.space_id=? AND d.author=? AND d.archived=0
 AND d.draft_rev=(SELECT MAX(x.draft_rev) FROM m_agent_draft x WHERE x.tenant_id=d.tenant_id AND x.draft_id=d.draft_id)
 ORDER BY d.changed_ms DESC;
-- name: agent.versions
SELECT v.agent_id AS agentId,v.version,v.title,v.state,v.published_ms AS publishedMs,v.review_id AS reviewId
 FROM m_agent_release v JOIN m_agent a USING(tenant_id,agent_id)
 WHERE v.tenant_id=? AND a.space_id=? ORDER BY v.published_ms DESC;
-- name: agent.release
SELECT v.*,a.space_id FROM m_agent_release v JOIN m_agent a USING(tenant_id,agent_id)
 WHERE v.tenant_id=? AND v.agent_id=? AND v.version=?;
-- name: agent.sampleRev
SELECT COALESCE(MAX(revision),0) AS revision FROM m_test_sample WHERE tenant_id=? AND agent_id=?;
-- name: agent.samples
SELECT * FROM m_test_sample WHERE tenant_id=? AND agent_id=? AND revision=? ORDER BY position;
-- name: agent.sample
INSERT INTO m_test_sample VALUES(?,?,?,?,?,?,?,?);
-- name: agent.trial
INSERT INTO m_trial_result VALUES(?,?,?,?,?,?,?,?,?);
-- name: agent.result
SELECT r.*,t.delivery FROM m_test_run r JOIN m_trial_result t USING(tenant_id,run_id)
 WHERE r.tenant_id=? AND r.run_id=? AND r.actor=? AND r.space_id=? AND r.kind='candidate';
-- name: agent.interrupted
SELECT r.run_id,r.actor,r.space_id,a.allocation_id FROM m_test_run r JOIN m_test_allocation a USING(tenant_id,run_id)
 WHERE r.tenant_id=? AND r.kind='candidate' AND r.state='pending' AND a.state='held';
-- name: agent.evidence
SELECT t.sample_id,t.fingerprint FROM m_trial_result t JOIN m_test_run r USING(tenant_id,run_id)
 JOIN m_test_allocation a USING(tenant_id,run_id)
 WHERE t.tenant_id=? AND t.draft_id=? AND t.draft_rev=? AND t.sample_rev=? AND t.delivery=? AND t.evidence=?
 AND r.space_id=? AND r.state='verified' AND a.state='released' AND r.finished_ms>?;
-- name: agent.submit
INSERT INTO m_agent_candidate VALUES(?,?,?,?,?,?,?,?,?,?,1);
-- name: agent.reviewInProgress
SELECT c.review_id FROM m_agent_candidate c JOIN m_review_request r USING(tenant_id,review_id)
 WHERE c.tenant_id=? AND r.space_id=? AND r.author=? AND c.draft_id=? AND c.draft_rev=? AND c.evidence=?
 AND r.state IN ('pending','approved') ORDER BY r.submitted_ms DESC,c.review_id LIMIT 1;
-- name: agent.candidate
SELECT c.*,r.author,r.space_id,r.digest,r.state,r.submitted_ms,r.reviewer,
 d.title,d.content_id,d.digest AS draft_digest,d.source_version,d.archived,v.version AS published_version
 FROM m_agent_candidate c JOIN m_review_request r USING(tenant_id,review_id)
 JOIN m_agent_draft d ON d.tenant_id=c.tenant_id AND d.draft_id=c.draft_id AND d.draft_rev=c.draft_rev
 LEFT JOIN m_agent_release v ON v.tenant_id=c.tenant_id AND v.review_id=c.review_id
 WHERE c.tenant_id=? AND r.space_id=? AND c.review_id=?;
-- name: agent.candidates
SELECT c.*,r.author,r.space_id,r.digest,r.state,r.submitted_ms,r.reviewer,
 d.title,d.content_id,d.digest AS draft_digest,d.source_version,d.archived,v.version AS published_version
 FROM m_agent_candidate c JOIN m_review_request r USING(tenant_id,review_id)
 JOIN m_agent_draft d ON d.tenant_id=c.tenant_id AND d.draft_id=c.draft_id AND d.draft_rev=c.draft_rev
 LEFT JOIN m_agent_release v ON v.tenant_id=c.tenant_id AND v.review_id=c.review_id
 WHERE c.tenant_id=? AND r.space_id=? ORDER BY r.submitted_ms DESC;
-- name: agent.advance
UPDATE m_agent_candidate SET revision=revision+1 WHERE tenant_id=? AND review_id=? AND revision=?;
-- name: agent.cancel
UPDATE m_review_request SET state='cancelled',decided_ms=? WHERE tenant_id=? AND review_id=? AND author=? AND state='pending';
-- name: agent.vote
INSERT INTO m_review_vote VALUES(?,?,?,?,?,?,?);
-- name: agent.votes
SELECT * FROM m_review_vote WHERE tenant_id=? AND review_id=?;
-- name: agent.publish
INSERT INTO m_agent_release VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,'active');
-- name: agent.withdraw
UPDATE m_agent_release SET state='withdrawn',withdrawn_ms=? WHERE tenant_id=? AND agent_id=? AND version=? AND state='active';
-- name: agent.dependency
INSERT INTO m_release_asset VALUES(?,?,?,?,?,?,?);
-- name: agent.dependencies
SELECT * FROM m_release_asset WHERE tenant_id=? AND agent_id=? AND version=?;
-- name: grant.issue
INSERT INTO m_asset_access VALUES(?,?,?,?,?,?,1,?,?,?,?,?,NULL,NULL,NULL,1,'pending',?);
-- name: grant.get
SELECT b.*,r.author,r.digest,r.state AS review_state,g.valid_from,g.expires_ms,g.state AS grant_state,
 p.state AS policy_state,p.policy_id,p.policy_rev,a.space_id AS source,v.state AS release_state,v.title,
 s.automatic,s.stopped_ms,s.finish_until,r.reviewer,v.publisher,
 x.approver AS sponsor_member,x.membership_epoch AS sponsor_epoch,x.identity_epoch AS sponsor_identity,x.revoked_ms AS sponsor_revoked
 FROM m_asset_access b JOIN m_review_request r USING(tenant_id,review_id)
 JOIN m_resource_grantee g USING(tenant_id,grant_id,grant_rev)
 JOIN m_access_policy p USING(tenant_id,policy_id,policy_rev)
 JOIN m_agent a ON a.tenant_id=b.tenant_id AND a.agent_id=b.agent_id
 JOIN m_agent_release v ON v.tenant_id=b.tenant_id AND v.agent_id=b.agent_id AND v.version=b.version
 LEFT JOIN m_release_scope s ON s.tenant_id=b.tenant_id AND s.basis_id=b.basis_id
 LEFT JOIN m_basis_sponsorship x ON x.tenant_id=b.tenant_id AND x.basis_id=b.basis_id AND x.sponsor_space=b.sponsor_space
 WHERE b.tenant_id=? AND g.target_kind=b.target_kind AND g.target_id=b.target_id
 AND p.resource_kind='agent' AND p.resource_id=b.basis_id AND p.action=b.purpose AND b.basis_id=?;
-- name: grant.list
SELECT b.*,r.author,r.digest,r.state AS review_state,g.valid_from,g.expires_ms,g.state AS grant_state,
 p.state AS policy_state,p.policy_id,p.policy_rev,a.space_id AS source,v.state AS release_state,v.title,
 s.automatic,s.activated_ms,s.stopped_ms,s.finish_until,r.reviewer,v.publisher,
 x.approver AS sponsor_member,x.membership_epoch AS sponsor_epoch,x.identity_epoch AS sponsor_identity,x.revoked_ms AS sponsor_revoked
 FROM m_asset_access b JOIN m_review_request r USING(tenant_id,review_id)
 JOIN m_resource_grantee g USING(tenant_id,grant_id,grant_rev)
 JOIN m_access_policy p USING(tenant_id,policy_id,policy_rev)
 JOIN m_agent a ON a.tenant_id=b.tenant_id AND a.agent_id=b.agent_id
 JOIN m_agent_release v ON v.tenant_id=b.tenant_id AND v.agent_id=b.agent_id AND v.version=b.version
 LEFT JOIN m_release_scope s ON s.tenant_id=b.tenant_id AND s.basis_id=b.basis_id
 LEFT JOIN m_basis_sponsorship x ON x.tenant_id=b.tenant_id AND x.basis_id=b.basis_id AND x.sponsor_space=b.sponsor_space
 WHERE b.tenant_id=? AND g.target_kind=b.target_kind AND g.target_id=b.target_id
 AND p.resource_kind='agent' AND p.resource_id=b.basis_id AND p.action=b.purpose AND (a.space_id=? OR (b.target_kind='space' AND b.target_id=?) OR (b.target_kind='member' AND b.target_id=?))
 ORDER BY r.submitted_ms DESC;
-- name: grant.visible
SELECT b.*,r.author,r.digest,r.state AS review_state,g.valid_from,g.expires_ms,g.state AS grant_state,
 p.state AS policy_state,p.policy_id,p.policy_rev,a.space_id AS source,v.state AS release_state,v.title,
 s.automatic,s.stopped_ms,s.finish_until,r.reviewer,v.publisher,
 x.approver AS sponsor_member,x.membership_epoch AS sponsor_epoch,x.identity_epoch AS sponsor_identity,x.revoked_ms AS sponsor_revoked
 FROM m_asset_access b JOIN m_review_request r USING(tenant_id,review_id)
 JOIN m_resource_grantee g USING(tenant_id,grant_id,grant_rev)
 JOIN m_access_policy p USING(tenant_id,policy_id,policy_rev)
 JOIN m_agent a ON a.tenant_id=b.tenant_id AND a.agent_id=b.agent_id
 JOIN m_agent_release v ON v.tenant_id=b.tenant_id AND v.agent_id=b.agent_id AND v.version=b.version
 LEFT JOIN m_release_scope s ON s.tenant_id=b.tenant_id AND s.basis_id=b.basis_id
 LEFT JOIN m_basis_sponsorship x ON x.tenant_id=b.tenant_id AND x.basis_id=b.basis_id AND x.sponsor_space=b.sponsor_space
 WHERE b.tenant_id=? AND g.target_kind=b.target_kind AND g.target_id=b.target_id
 AND p.resource_kind='agent' AND p.resource_id=b.basis_id AND p.action=b.purpose AND b.state='active' AND b.purpose=? AND ((b.target_kind='space' AND b.target_id=?) OR (b.target_kind='member' AND b.target_id=?))
 ORDER BY b.agent_id,b.version,b.basis_id;
-- name: grant.change
UPDATE m_asset_access SET revision=revision+1,state=? WHERE tenant_id=? AND basis_id=? AND revision=? AND state=?;
-- name: grant.accept
UPDATE m_asset_access SET state='accepted',receiver=?,receiver_epoch=?,accepted_fields=?,revision=revision+1
 WHERE tenant_id=? AND basis_id=? AND revision=? AND state='approved';
-- name: grant.restrict
UPDATE m_asset_access SET allowed_fields=?,accepted_fields=?,revision=revision+1
 WHERE tenant_id=? AND basis_id=? AND revision=? AND state IN('approved','accepted','active','stopped');
-- name: grant.narrow
UPDATE m_asset_access SET accepted_fields=?,revision=revision+1 WHERE tenant_id=? AND basis_id=? AND revision=? AND state IN('accepted','active');
-- name: grant.scope
INSERT INTO m_release_scope VALUES(?,?,?,?,NULL,NULL);
-- name: grant.stop
UPDATE m_release_scope SET stopped_ms=?,finish_until=? WHERE tenant_id=? AND basis_id=? AND stopped_ms IS NULL;
-- name: grant.selection
SELECT * FROM m_release_selection WHERE tenant_id=? AND agent_id=? AND space_id=? AND kind=?;
-- name: grant.currentPilot
SELECT * FROM m_release_selection WHERE tenant_id=? AND agent_id=? AND kind='pilot' AND baseline IS NOT NULL;
-- name: grant.clearPilot
UPDATE m_release_selection SET baseline=NULL WHERE tenant_id=? AND agent_id=? AND kind='pilot' AND baseline IS NOT NULL AND expires_ms<=?;
-- name: grant.select
INSERT INTO m_release_selection VALUES(?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(tenant_id,agent_id,space_id,kind) DO UPDATE SET revision=excluded.revision,basis_id=excluded.basis_id,
 baseline=excluded.baseline,expires_ms=excluded.expires_ms,changed_ms=excluded.changed_ms,
 basis_rev=excluded.basis_rev,baseline_rev=excluded.baseline_rev WHERE revision+1=excluded.revision;
-- name: grant.pilot
INSERT INTO m_pilot_member VALUES(?,?,?,?,?,?);
-- name: grant.isPilot
SELECT 1 FROM m_pilot_member WHERE tenant_id=? AND basis_id=? AND revision=? AND member_id=? AND membership_epoch=? AND person_hash=?;
-- name: grant.member
SELECT sm.membership_epoch,sm.role,m.identity_epoch FROM m_space_member sm JOIN m_member m USING(tenant_id,member_id)
 JOIN m_space s USING(tenant_id,space_id) WHERE sm.tenant_id=? AND sm.space_id=? AND sm.member_id=? AND sm.active=1 AND m.active=1 AND m.node=0 AND s.state='active';
-- name: grant.direct
SELECT identity_epoch FROM m_member WHERE tenant_id=? AND member_id=? AND active=1 AND node=0;
-- name: agent.defaultEnvironment
SELECT environment_id FROM m_deployment_default WHERE tenant_id=? AND space_id=?;

-- name: model.releaseImpact
WITH versions AS (
 SELECT tenant_id,agent_id,version FROM m_agent_release
 WHERE tenant_id=? AND model_id=? AND model_ver=? AND state='active'
), live AS (
 SELECT a.tenant_id,a.basis_id FROM versions JOIN m_asset_access a USING(tenant_id,agent_id,version)
 JOIN m_resource_grantee g USING(tenant_id,grant_id,grant_rev)
 WHERE a.state='active' AND g.state='active' AND g.expires_ms>?
)
SELECT (SELECT COUNT(*) FROM versions) AS releases, (SELECT COUNT(*) FROM live) AS deployments,
 (SELECT COUNT(*) FROM live JOIN m_release_selection s USING(tenant_id,basis_id)
 WHERE s.kind='pilot' AND s.baseline IS NOT NULL AND s.expires_ms>?) AS pilots;
-- name: model.candidateImpact
SELECT d.content_id FROM m_agent_candidate c JOIN m_review_request r USING(tenant_id,review_id)
 JOIN m_agent_draft d USING(tenant_id,draft_id,draft_rev)
 LEFT JOIN m_agent_release v USING(tenant_id,review_id)
 WHERE c.tenant_id=? AND r.state IN('pending','approved') AND v.review_id IS NULL AND d.archived=0;
-- name: grant.sponsors
SELECT basis_id FROM m_asset_access WHERE tenant_id=? AND sponsor_space=? AND state NOT IN('pending','revoked','withdrawn') ORDER BY basis_id;
-- name: grant.sponsor
INSERT INTO m_basis_sponsorship VALUES(?,?,?,?,?,?,?,NULL,NULL);
-- name: grant.unsponsor
UPDATE m_basis_sponsorship SET revoked_ms=?,revoker=? WHERE tenant_id=? AND basis_id=? AND revoked_ms IS NULL;
-- name: grant.fund
INSERT INTO m_charge_basis VALUES(?,?,?,?,?);
-- name: grant.funding
SELECT * FROM m_charge_basis WHERE tenant_id=? AND origin_key=?;
