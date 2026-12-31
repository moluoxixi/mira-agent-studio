-- name: kb.package
INSERT INTO m_kb_package(provider, digest, installed_ms) VALUES (?, ?, ?) ON CONFLICT DO NOTHING;
-- name: kb.test
INSERT INTO m_kb_verification(tenant_id, run_id, provider, package_digest, source_id, source_digest, expected_revision, actor, space_id, membership_epoch, grant_rev, expires_ms, used_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL);
-- name: kb.proof
SELECT tenant_id, run_id, provider, package_digest, source_id, source_digest, expected_revision, actor, space_id, membership_epoch, grant_rev, expires_ms, used_ms FROM m_kb_verification WHERE ((tenant_id = ?) AND (run_id = ?) AND (actor = ?) AND (space_id = ?) AND (expected_revision = ?) AND (expires_ms > ?) AND (used_ms IS NULL));
-- name: kb.consume
UPDATE m_kb_verification SET used_ms = ? WHERE ((tenant_id = ?) AND (run_id = ?) AND (used_ms IS NULL));
-- name: kb.binding
SELECT tenant_id, binding_id, source_id, source_identity, source_digest, revision, connection_id, conn_rev, verification_id, state FROM m_kb_binding WHERE (tenant_id = ?);
-- name: kb.create
INSERT INTO m_kb_binding(tenant_id, binding_id, source_id, source_identity, source_digest, revision, connection_id, conn_rev, verification_id, state) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'ready');
-- name: kb.repair
UPDATE m_kb_binding SET source_id = ?, source_digest = ?, connection_id = ?, conn_rev = ?, verification_id = ?, state = 'ready', revision = (revision + 1) WHERE ((tenant_id = ?) AND (source_identity = ?) AND (revision = ?));
-- name: kb.disable
UPDATE m_kb_binding SET state = 'offline', revision = (revision + 1) WHERE ((tenant_id = ?) AND (revision = ?) AND (state = 'ready'));
-- name: kb.scope
INSERT INTO m_kb_scope(tenant_id, binding_id, revision, space_id, expires_ms) VALUES (?, ?, ?, ?, ?);
-- name: kb.authorize
INSERT INTO m_knowledge_grant(tenant_id, binding_id, revision, space_id, action) VALUES (?, ?, ?, ?, ?);
-- name: kb.allow
SELECT 1 AS present FROM m_kb_scope AS s JOIN m_knowledge_grant AS g USING (tenant_id, binding_id, revision, space_id) WHERE ((s.tenant_id = ?) AND (s.binding_id = ?) AND (s.revision = ?) AND (s.space_id = ?) AND (g.action = ?) AND (s.expires_ms > ?));
-- name: kb.event
INSERT INTO m_kb_access(tenant_id, binding_id, revision, actor, action, occurred_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: kb.use
INSERT INTO m_knowledge_use(tenant_id, use_id, actor, space_id, membership_epoch, action, source_id, source_digest, revision, grant_rev, state, result_id, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', NULL, ?);
-- name: kb.finish
UPDATE m_knowledge_use SET state = ?, result_id = ? WHERE ((tenant_id = ?) AND (use_id = ?) AND (state = 'sent'));
-- name: kb.read
SELECT tenant_id, use_id, actor, space_id, membership_epoch, action, source_id, source_digest, revision, grant_rev, state, result_id, created_ms FROM m_knowledge_use WHERE ((tenant_id = ?) AND (use_id = ?) AND (actor = ?) AND (space_id = ?));
-- name: kb.snapshot
INSERT INTO m_citation(tenant_id, citation_id, use_id, content_id, digest) VALUES (?, ?, ?, ?, ?);
-- name: kb.cite
SELECT u.tenant_id, u.use_id, u.actor, u.space_id, u.membership_epoch, u.action, u.source_id, u.source_digest, u.revision, u.grant_rev, u.state, u.result_id, u.created_ms, c.content_id, c.digest FROM m_citation AS c JOIN m_knowledge_use AS u USING (tenant_id, use_id) WHERE ((c.tenant_id = ?) AND (c.citation_id = ?) AND (u.actor = ?) AND (u.space_id = ?) AND (u.state = 'done'));
-- name: kb.lineage
INSERT INTO m_lineage(tenant_id, citation_id, subject_kind, subject_id, created_ms) VALUES (?, ?, ?, ?, ?);
-- name: kb.folder
INSERT INTO m_kb_folder(tenant_id, binding_id, folder_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING;
-- name: kb.doc
INSERT INTO m_document(tenant_id, doc_id, folder_id, remote_digest) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: kb.page
INSERT INTO m_document_version(tenant_id, doc_id, doc_ver, content_id, created_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: kb.version
SELECT 1 AS present FROM m_document_version WHERE ((tenant_id = ?) AND (doc_id = ?) AND (doc_ver = ?));
-- name: kb.issue
INSERT INTO m_policy_issue(tenant_id, doc_id, doc_ver, space_id, actor, issued_ms, revoked_ms) VALUES (?, ?, ?, ?, ?, ?, NULL) ON CONFLICT DO NOTHING;
-- name: kb.unissue
UPDATE m_policy_issue SET revoked_ms = ? WHERE ((tenant_id = ?) AND (doc_id = ?) AND (doc_ver = ?) AND (space_id = ?) AND (revoked_ms IS NULL));
-- name: recovery.knowledge
WITH scope(tenant_id, category, cutoff) AS (VALUES (?, ?, ?)), refs AS (SELECT r.content_id AS ref FROM m_document_version AS r JOIN scope USING (tenant_id) UNION ALL SELECT r.result_id AS ref FROM m_knowledge_use AS r JOIN scope USING (tenant_id) UNION ALL SELECT r.content_id AS ref FROM m_citation AS r JOIN scope USING (tenant_id)) SELECT c.content_id AS object_id, c.content_id, c.purpose, c.digest, c.created_ms, (COUNT(refs.ref) > 0) AS bound, (COUNT(refs.ref) > 1) AS shared FROM m_tenant_content AS c JOIN scope USING (tenant_id) LEFT JOIN refs ON (refs.ref = c.content_id) WHERE ((c.created_ms <= scope.cutoff) AND (LENGTH(c.payload) > 0) AND ((scope.category = 'knowledge') AND (c.purpose IN ('kb-doc', 'kb-result', 'citation')))) GROUP BY c.content_id ORDER BY c.content_id;
-- name: kb.chatSources
SELECT DISTINCT citation_id FROM m_lineage WHERE ((tenant_id = ?) AND (subject_kind = 'job') AND (subject_id IN (SELECT value FROM json_each(?))));
-- name: kb.cites
SELECT c.citation_id, c.content_id, c.digest, u.revision, u.source_id, u.source_digest, u.membership_epoch, u.grant_rev, l.subject_id FROM m_citation AS c JOIN m_knowledge_use AS u USING (tenant_id, use_id) LEFT JOIN m_lineage AS l ON ((l.tenant_id = c.tenant_id) AND (l.citation_id = c.citation_id) AND (l.subject_kind = 'chatBasis')) WHERE ((c.tenant_id = ?) AND (u.actor = ?) AND (u.space_id = ?) AND (u.state = 'done') AND (c.citation_id IN (SELECT value FROM json_each(?)))) LIMIT 5;
-- name: kb.interrupted
UPDATE m_knowledge_use SET state = 'unknown' WHERE ((tenant_id = ?) AND (state = 'sent'));
-- name: index.knowledge
SELECT x.rowid AS position, x.space_id, x.expires_ms, x.binding_id, x.revision, b.source_id, b.source_digest FROM m_kb_scope AS x JOIN m_kb_binding AS b USING (tenant_id, binding_id, revision) WHERE ((x.tenant_id = ?) AND (x.rowid > ?) AND (b.state = 'ready')) ORDER BY x.rowid LIMIT 100;
-- name: kb.traceJobs
SELECT DISTINCT u.actor, u.space_id, l.subject_id AS job_id FROM m_knowledge_use AS u JOIN m_lineage AS l USING (tenant_id) WHERE ((u.tenant_id = ?) AND (u.use_id = ?) AND (u.state = 'done') AND (l.subject_kind = 'job') AND (l.subject_id > ?) AND (l.citation_id IN (SELECT citation_id FROM m_citation WHERE ((tenant_id = ?) AND (use_id = ?))))) ORDER BY l.subject_id LIMIT ?;
