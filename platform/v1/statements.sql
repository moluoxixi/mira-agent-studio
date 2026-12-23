-- name: install
-- installationId verifier now now
INSERT INTO m_installation (installation_id, format_no, verifier_ref, state, created_ms, changed_ms)
VALUES (?, 1, ?, 'serving', ?, ?);

-- name: retiredLibrary
-- Do not free an existing source or orphan an index by treating a previous
-- managed or custom installation as an empty tenant.
SELECT 1 FROM m_kb_binding WHERE tenant_id=? AND (mode<>'direct' OR product NOT IN ('ragflow','dify','fastgpt'))
UNION ALL SELECT 1 FROM m_document_copy WHERE tenant_id=? AND state<>'erased' LIMIT 1;

-- name: installation
SELECT installation_id, format_no, verifier_ref, state FROM m_installation;

-- name: tenant
-- tenant tenant tenant now now
INSERT INTO m_tenant (tenant_id, tenant_code, name, state, created_ms, changed_ms)
VALUES (?, ?, ?, 'active', ?, ?) ON CONFLICT(tenant_id) DO NOTHING;

-- name: team
-- tenant team team team now now
INSERT INTO m_team (tenant_id, team_id, team_code, name, state, created_ms, changed_ms)
VALUES (?, ?, ?, ?, 'active', ?, ?) ON CONFLICT(tenant_id, team_id) DO NOTHING;

-- name: account
-- accountId actor now now
INSERT INTO m_account (account_id, display_ref, state, created_ms, changed_ms)
VALUES (?, ?, 'active', ?, ?) ON CONFLICT(account_id) DO NOTHING;

-- name: member
-- tenant actor accountId actor now now
INSERT INTO m_member (tenant_id, member_id, account_id, profile_ref, state, created_ms, changed_ms)
VALUES (?, ?, ?, ?, 'active', ?, ?) ON CONFLICT(tenant_id, member_id) DO NOTHING;

-- name: teamMember
-- tenant team actor now now
INSERT INTO m_team_member (tenant_id, team_id, member_id, state, created_ms, changed_ms)
VALUES (?, ?, ?, 'active', ?, ?) ON CONFLICT(tenant_id, team_id, member_id) DO NOTHING;

-- name: principal
-- tenant team actor actor actor now now
INSERT INTO m_principal (tenant_id, team_id, principal_id, kind, member_id, subject_key, state, created_ms, changed_ms)
VALUES (?, ?, ?, 'member', ?, ?, 'active', ?, ?) ON CONFLICT(tenant_id, team_id, principal_id) DO NOTHING;

-- name: authorized
-- tenant team actor accountId
SELECT p.access_rev FROM m_principal p
JOIN m_team_member tm USING (tenant_id, team_id, member_id)
JOIN m_member m USING (tenant_id, member_id)
JOIN m_account a ON a.account_id=m.account_id
JOIN m_team t USING (tenant_id, team_id)
JOIN m_tenant org USING (tenant_id)
WHERE p.tenant_id=? AND p.team_id=? AND p.principal_id=? AND a.account_id=?
  AND p.kind='member' AND p.member_id=p.principal_id
  AND org.state='active' AND t.state='active' AND m.state='active'
  AND p.state='active' AND tm.state='active' AND a.state='active';

-- name: capabilities
-- contentId digest size objectRef now now
INSERT INTO m_platform_content (content_id, schema_code, digest, size_bytes, key_ref, object_ref, created_ms, changed_ms)
VALUES (?, 'kb.capabilities', ?, ?, 'public', ?, ?, ?) ON CONFLICT(content_id) DO NOTHING;

-- name: package
-- backend provider contentId buildHash now now
INSERT INTO m_kb_package (backend, product, package_ver, contract_ver, capabilities, build_hash, state, created_ms, changed_ms)
VALUES (?, ?, '1', '1', ?, ?, 'enabled', ?, ?) ON CONFLICT(backend, product, package_ver) DO NOTHING;

-- name: enabled
-- backend provider
SELECT p.build_hash,p.capabilities FROM m_kb_package p JOIN m_platform_content c ON c.content_id=p.capabilities
WHERE p.backend=? AND p.product=? AND p.package_ver='1' AND p.contract_ver='1' AND p.state='enabled'
 AND c.schema_code='kb.capabilities' AND c.digest=p.capabilities AND c.state='ready'
 AND c.object_ref='builtin:'||p.product;

-- name: current
-- tenant
SELECT b.tenant_id, b.binding_id, b.request_id, b.request_hash, b.product, b.mode, b.owner_team, b.origin_hash,
       a.state, a.rev, a.backend, a.connection_id, COALESCE(a.conn_rev,0) AS conn_rev, a.scope_rev,
       CASE b.mode WHEN 'managed' THEN 'managed' ELSE c.endpoint_ref END AS source_id,
       c.receiver_key, COALESCE(c.proof_ref,b.proof_ref) AS proof_ref, first.endpoint_ref AS initial_source_id,
       k.state AS connection_state, a.route, a.product AS access_product, a.guarantee_ref, c.endpoint_ref AS endpoint
FROM m_kb_binding b JOIN m_kb_access a USING (tenant_id,binding_id)
LEFT JOIN m_connection k USING (tenant_id,connection_id)
LEFT JOIN m_connection_version c ON c.tenant_id=a.tenant_id AND c.connection_id=a.connection_id AND c.conn_rev=a.conn_rev
LEFT JOIN m_connection_version first ON first.tenant_id=a.tenant_id AND first.connection_id=a.connection_id AND first.conn_rev=1
WHERE b.tenant_id=?;

-- name: scopes
-- tenant
SELECT scope_hash FROM m_kb_scope WHERE tenant_id=? ORDER BY scope_hash;

-- name: credentialOwner
-- tenant credential tag
SELECT 1 FROM m_connection_version v JOIN m_connection c USING(tenant_id,connection_id)
WHERE (v.tenant_id<>? OR c.purpose='index') AND c.purpose IN ('knowledge','index') AND substr(v.secret_ref,-65)=? LIMIT 1;

-- name: occupied
-- originHash
SELECT 1 FROM (SELECT origin_hash FROM m_kb_binding
 UNION ALL SELECT subject_hash FROM m_connection WHERE purpose='index') WHERE origin_hash=? LIMIT 1;

-- name: scopeOccupied
-- scopeHash
SELECT 1 FROM m_kb_scope WHERE scope_hash=?;

-- name: bind
-- tenant bindingId requestId requestHash provider mode team originHash proof now
INSERT INTO m_kb_binding (tenant_id,binding_id,request_id,request_hash,product,mode,owner_team,origin_hash,proof_ref,created_ms)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);

-- name: scope
-- tenant scopeHash bindingId proof now
INSERT INTO m_kb_scope (tenant_id,scope_hash,binding_id,scope_kind,proof_ref,created_ms)
VALUES (?, ?, ?, 'readable-range', ?, ?);

-- name: connection
-- tenant bindingId originHash now now
INSERT INTO m_connection (tenant_id,connection_id,code,purpose,subject_hash,state,created_ms,changed_ms)
VALUES (?, ?, 'knowledge', 'knowledge', ?, 'active', ?, ?);

-- name: settings
-- tenant contentId digest size objectRef now now
INSERT INTO m_tenant_content (tenant_id,content_id,schema_code,digest,size_bytes,key_ref,object_ref,created_ms,changed_ms)
VALUES (?, ?, 'connection.settings', ?, ?, 'deployment', ?, ?, ?);

-- name: connectionVersion
-- tenant bindingId connRev sourceId tokenEnv contentId receiverKey proof now
INSERT INTO m_connection_version (tenant_id,connection_id,conn_rev,endpoint_ref,secret_ref,auth_mode,settings,receiver_key,proof_ref,created_ms)
VALUES (?, ?, ?, ?, ?, 'bearer', ?, ?, ?, ?);

-- name: access
-- tenant bindingId bindingId backend provider mode proof now now
INSERT INTO m_kb_access (tenant_id,binding_id,connection_id,conn_rev,backend,product,package_ver,route,access_level,guarantee_ref,state,created_ms,changed_ms)
VALUES (?, ?, ?, 1, ?, ?, '1', ?, 'whole', ?, 'ready', ?, ?);

-- name: disable
-- now tenant revision
UPDATE m_kb_access SET state='offline', rev=rev+1, changed_ms=?
WHERE tenant_id=? AND rev=? AND state<>'offline';

-- name: repair
-- proof now tenant revision
UPDATE m_kb_access SET state='ready', conn_rev=conn_rev+1, guarantee_ref=?, rev=rev+1, changed_ms=?
WHERE tenant_id=? AND rev=?;

-- name: grantRead
-- tenant team grantId bindingId actor proof now now
INSERT INTO m_knowledge_grant (tenant_id,team_id,grant_id,binding_id,principal_id,level_code,scope_rev,proof_ref,state,created_ms,changed_ms)
VALUES (?, ?, ?, ?, ?, 'whole', 1, ?, 'active', ?, ?) ON CONFLICT(tenant_id,team_id,grant_id) DO NOTHING;

-- name: readDenied
-- tenant team grantId now
-- A missing grant can be created on first authorized use. An expired, revoked,
-- downgraded or stale grant must never be recreated by status or search.
SELECT 1 FROM m_knowledge_grant g JOIN m_kb_access a USING (tenant_id,binding_id)
WHERE g.tenant_id=? AND g.team_id=? AND g.grant_id=?
  AND (g.level_code!='whole' OR g.state!='active' OR g.scope_rev!=a.scope_rev OR g.expires_ms<=?);

-- name: allowed
-- tenant team actor now
SELECT g.grant_id FROM m_knowledge_grant g JOIN m_kb_access a USING (tenant_id,binding_id)
WHERE g.tenant_id=? AND g.team_id=? AND g.principal_id=? AND g.level_code='whole' AND g.state='active'
  AND g.scope_rev=a.scope_rev AND a.state='ready' AND (g.expires_ms IS NULL OR g.expires_ms>?);

-- name: use
-- tenant team retrievalId bindingId rev actor bindingId connRev backend provider purpose result proof now now run
INSERT INTO m_knowledge_use (tenant_id,team_id,retrieval_id,binding_id,access_rev,actor,connection_id,conn_rev,backend,product,package_ver,purpose,result,proof_ref,created_ms,changed_ms,run_id)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '1', ?, ?, ?, ?, ?, ?);

-- name: excerpt
-- tenant team citationId digest size keyEnv blob now now
INSERT INTO m_content (tenant_id,team_id,content_id,schema_code,digest,size_bytes,key_ref,cipher_body,created_ms,changed_ms)
VALUES (?, ?, ?, 'knowledge.excerpt', ?, ?, ?, ?, ?, ?);

-- name: cite
-- tenant team retrievalId position upstreamRef citationId grantId now
INSERT INTO m_citation (tenant_id,team_id,retrieval_id,position,upstream_ref,excerpt_id,grant_id,created_ms)
VALUES (?, ?, ?, ?, ?, ?, ?, ?);

-- name: citation
-- tenant team actor citationId grantId
SELECT x.cipher_body, x.digest FROM m_citation c
JOIN m_knowledge_use u USING (tenant_id,team_id,retrieval_id)
JOIN m_content x ON x.tenant_id=c.tenant_id AND x.team_id=c.team_id AND x.content_id=c.excerpt_id
JOIN m_kb_access a ON a.tenant_id=u.tenant_id AND a.binding_id=u.binding_id
WHERE c.tenant_id=? AND c.team_id=? AND u.actor=? AND c.excerpt_id=? AND c.grant_id=?
  AND a.rev=u.access_rev AND a.conn_rev=u.conn_rev AND a.state='ready'
  AND x.state='ready' AND x.schema_code='knowledge.excerpt' AND u.result='hit';

-- name: audit
-- tenant eventId team actor requestId action kind target beforeRev afterRev result proof now
INSERT INTO m_audit_event (tenant_id,event_id,team_id,actor_key,request_id,action_code,target_kind,target_key,before_rev,after_rev,result,proof_ref,created_ms)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
