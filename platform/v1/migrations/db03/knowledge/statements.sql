-- name: kb.package
INSERT INTO m_kb_package VALUES(?,?,?) ON CONFLICT DO NOTHING;
-- name: kb.test
INSERT INTO m_kb_verification VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL);
-- name: kb.proof
SELECT * FROM m_kb_verification WHERE tenant_id=? AND run_id=? AND actor=? AND space_id=?
 AND expected_revision=? AND expires_ms>? AND used_ms IS NULL;
-- name: kb.consume
UPDATE m_kb_verification SET used_ms=? WHERE tenant_id=? AND run_id=? AND used_ms IS NULL;
-- name: kb.binding
SELECT * FROM m_kb_binding WHERE tenant_id=?;
-- name: kb.create
INSERT INTO m_kb_binding VALUES(?,?,?,?,?,1,?,?,?,'ready');
-- name: kb.repair
UPDATE m_kb_binding SET source_id=?,source_digest=?,connection_id=?,conn_rev=?,verification_id=?,state='ready',revision=revision+1
 WHERE tenant_id=? AND source_identity=? AND revision=?;
-- name: kb.disable
UPDATE m_kb_binding SET state='offline',revision=revision+1 WHERE tenant_id=? AND revision=? AND state='ready';
-- name: kb.scope
INSERT INTO m_kb_scope VALUES(?,?,?,?,?);
-- name: kb.authorize
INSERT INTO m_knowledge_grant VALUES(?,?,?,?,?);
-- name: kb.allow
SELECT 1 FROM m_kb_scope s JOIN m_knowledge_grant g USING(tenant_id,binding_id,revision,space_id)
 WHERE s.tenant_id=? AND s.binding_id=? AND s.revision=? AND s.space_id=? AND g.action=? AND s.expires_ms>?;
-- name: kb.event
INSERT INTO m_kb_access VALUES(?,?,?,?,?,?);
-- name: kb.use
INSERT INTO m_knowledge_use VALUES(?,?,?,?,?,?,?,?,?,?,'sent',NULL,?);
-- name: kb.finish
UPDATE m_knowledge_use SET state=?,result_id=? WHERE tenant_id=? AND use_id=? AND state='sent';
-- name: kb.read
SELECT * FROM m_knowledge_use WHERE tenant_id=? AND use_id=? AND actor=? AND space_id=?;
-- name: kb.snapshot
INSERT INTO m_citation VALUES(?,?,?,?,?);
-- name: kb.cite
SELECT u.*, c.content_id, c.digest FROM m_citation c JOIN m_knowledge_use u USING(tenant_id,use_id)
 WHERE c.tenant_id=? AND c.citation_id=? AND u.actor=? AND u.space_id=? AND u.state='done';
-- name: kb.lineage
INSERT INTO m_lineage VALUES(?,?,?,?,?);
-- name: kb.folder
INSERT INTO m_kb_folder VALUES(?,?,?) ON CONFLICT DO NOTHING;
-- name: kb.doc
INSERT INTO m_document VALUES(?,?,?,?) ON CONFLICT DO NOTHING;
-- name: kb.page
INSERT INTO m_document_version VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING;
-- name: kb.version
SELECT 1 FROM m_document_version WHERE tenant_id=? AND doc_id=? AND doc_ver=?;
-- name: kb.issue
INSERT INTO m_policy_issue VALUES(?,?,?,?,?,?,NULL) ON CONFLICT DO NOTHING;
-- name: kb.unissue
UPDATE m_policy_issue SET revoked_ms=? WHERE tenant_id=? AND doc_id=? AND doc_ver=? AND space_id=? AND revoked_ms IS NULL;
-- name: recovery.knowledge
WITH scope(tenant_id,category,cutoff) AS (VALUES(?,?,?)), refs AS (
 SELECT r.content_id AS ref FROM m_document_version r JOIN scope USING(tenant_id)
 UNION ALL SELECT r.result_id AS ref FROM m_knowledge_use r JOIN scope USING(tenant_id)
 UNION ALL SELECT r.content_id AS ref FROM m_citation r JOIN scope USING(tenant_id)
)
SELECT c.content_id AS object_id,c.content_id,c.purpose,c.digest,c.created_ms,
 COUNT(refs.ref)>0 AS bound,COUNT(refs.ref)>1 AS shared
FROM m_tenant_content c JOIN scope USING(tenant_id) LEFT JOIN refs ON refs.ref=c.content_id
WHERE c.created_ms<=scope.cutoff AND length(c.payload)>0 AND (scope.category='knowledge' AND c.purpose IN('kb-doc','kb-result','citation'))
GROUP BY c.content_id ORDER BY c.content_id;
-- name: kb.chatSources
SELECT DISTINCT citation_id FROM m_lineage WHERE tenant_id=? AND subject_kind='job'
 AND subject_id IN (SELECT value FROM json_each(?));
-- name: kb.chatBasis
SELECT subject_id FROM m_lineage WHERE tenant_id=? AND citation_id=? AND subject_kind='chatBasis';
-- name: kb.interrupted
UPDATE m_knowledge_use SET state='unknown' WHERE state='sent';
