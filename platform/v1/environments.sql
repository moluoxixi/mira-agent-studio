-- name: envPlatformContent
-- id schema digest bytes locator now now
INSERT INTO m_platform_content(content_id,schema_code,digest,size_bytes,key_ref,object_ref,created_ms,changed_ms)
VALUES(?,?,?,?,'deployment',?,?,?) ON CONFLICT(content_id) DO NOTHING;

-- name: envTemplate
-- id version provider region account providerRef image startup now
INSERT INTO m_sandbox_template(template_id,template_ver,provider,region,account_scope,provider_template,image_digest,startup,created_ms)
VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING;

-- name: envTemplateMatches
-- template ver startup locator
SELECT 1 AS valid FROM m_sandbox_template t JOIN m_platform_content c ON c.content_id=t.startup
WHERE t.template_id=? AND t.template_ver=? AND t.startup=? AND c.object_ref=?
 AND c.schema_code='env.startup' AND c.state='ready' AND c.digest=t.startup;

-- name: envKnownSuite
-- suite ver
SELECT 1 AS present FROM m_runtime_suite WHERE suite_id=? AND suite_ver=?;

-- name: envSuite
-- suite ver template templateVer adapter adapterVer channel channelVer harness harnessVer protocol storage recovery declaration digest spec now
INSERT INTO m_runtime_suite(suite_id,suite_ver,template_id,template_ver,adapter_code,adapter_ver,channel_code,channel_ver,
 harness_code,harness_ver,protocol_ver,storage_mode,recovery_ver,declaration_hash,suite_hash,signed_spec,created_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(suite_id,suite_ver) DO NOTHING;

-- name: envDefinition
-- suite ver
SELECT s.suite_hash,t.startup,s.signed_spec,st.object_ref AS startup_ref,sp.object_ref AS spec_ref
FROM m_runtime_suite s JOIN m_sandbox_template t USING(template_id,template_ver)
JOIN m_platform_content st ON st.content_id=t.startup AND st.state='ready' AND st.schema_code='env.startup' AND st.digest=t.startup
JOIN m_platform_content sp ON sp.content_id=s.signed_spec AND sp.state='ready' AND sp.schema_code='env.suite' AND sp.digest=s.suite_hash
WHERE s.suite_id=? AND s.suite_ver=?;

-- name: envCheck
-- id suite ver backend build scope policy allocation hello execution cleanup recovery proof now
INSERT INTO m_suite_check(check_id,suite_id,suite_ver,backend,backend_build,scope_hash,policy_ok,allocation_ok,
 hello_ok,execution_ok,cleanup_ok,recovery,proof_ref,created_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(check_id) DO NOTHING;

-- name: envRelease
-- suite ver sequence check scope action publisher proof now suite ver sequence
INSERT INTO m_suite_release(suite_id,suite_ver,release_no,check_id,scope_hash,action,actor,proof_ref,created_ms)
SELECT ?,?,?,?,?,?,?,?,?
WHERE NOT EXISTS(SELECT 1 FROM m_suite_release WHERE suite_id=? AND suite_ver=? AND release_no>=?);

-- name: envLimits
-- tenant id digest bytes locator now now
INSERT INTO m_tenant_content(tenant_id,content_id,schema_code,digest,size_bytes,key_ref,object_ref,created_ms,changed_ms)
VALUES(?,?,'env.limits',?,?,'deployment',?,?,?) ON CONFLICT(tenant_id,content_id) DO NOTHING;

-- name: envGrant
-- tenant suite ver limits state rev now now
INSERT INTO m_allowed_suite(tenant_id,suite_id,suite_ver,limits,state,rev,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,?)
ON CONFLICT(tenant_id,suite_id,suite_ver) DO UPDATE SET
 limits=excluded.limits,state=excluded.state,rev=excluded.rev,changed_ms=excluded.changed_ms
WHERE excluded.rev>m_allowed_suite.rev;

-- name: envAllowed
-- tenant suite ver revision limits locator sequence check publisher releaseProof backend build scope
SELECT 1 AS valid FROM m_allowed_suite a
JOIN m_tenant_content p ON p.tenant_id=a.tenant_id AND p.content_id=a.limits AND p.schema_code='env.limits'
 AND p.state='ready' AND p.digest=a.limits
JOIN m_suite_release r USING(suite_id,suite_ver)
JOIN m_suite_check c ON c.suite_id=r.suite_id AND c.suite_ver=r.suite_ver AND c.check_id=r.check_id
JOIN m_account issuer ON issuer.account_id=r.actor AND issuer.state='active'
WHERE a.tenant_id=? AND a.suite_id=? AND a.suite_ver=? AND a.state='open' AND a.rev=? AND a.limits=? AND p.object_ref=?
 AND r.action='publish' AND r.release_no=? AND r.check_id=? AND r.actor=? AND r.proof_ref=?
 AND r.release_no=(SELECT max(release_no) FROM m_suite_release WHERE suite_id=r.suite_id AND suite_ver=r.suite_ver)
 AND c.backend=? AND c.backend_build=? AND c.scope_hash=? AND c.scope_hash=r.scope_hash
 AND c.policy_ok=1 AND c.allocation_ok=1 AND c.hello_ok=1 AND c.execution_ok=1 AND c.cleanup_ok=1 AND c.recovery='pass';

-- name: envContent
-- tenant team id schema digest size key ciphertext now now
INSERT INTO m_content(tenant_id,team_id,content_id,schema_code,digest,size_bytes,key_ref,cipher_body,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,team_id,content_id) DO NOTHING;

-- name: envPayload
-- tenant team id schema
SELECT digest,cipher_body FROM m_content WHERE tenant_id=? AND team_id=? AND content_id=? AND schema_code=? AND state='ready';

-- name: envCreate
-- tenant team id version suite ver name steps policy policyHash now
INSERT INTO m_environment(tenant_id,team_id,environment_id,env_ver,suite_id,suite_ver,name,step_limit,policy,policy_hash,created_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?);

-- name: envAccess
-- tenant team id version proof now now
INSERT INTO m_environment_access(tenant_id,team_id,environment_id,env_ver,state,auth_ref,created_ms,changed_ms)
VALUES(?,?,?,?,'available',?,?,?);

-- name: envList
-- tenant team
SELECT e.environment_id,e.env_ver,e.suite_id,e.suite_ver,e.name,e.step_limit,e.policy,e.policy_hash,
 a.state,a.is_default,a.rev,s.suite_hash,s.harness_code,s.storage_mode,t.provider
FROM m_environment e JOIN m_environment_access a USING(tenant_id,team_id,environment_id,env_ver)
JOIN m_runtime_suite s USING(suite_id,suite_ver)
JOIN m_sandbox_template t USING(template_id,template_ver)
WHERE e.tenant_id=? AND e.team_id=? ORDER BY e.environment_id,e.env_ver DESC;

-- name: envClearDefault
-- now tenant team
UPDATE m_environment_access SET is_default=0,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND is_default=1;

-- name: envChange
-- state default now tenant team id version revision
UPDATE m_environment_access SET state=?,is_default=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND environment_id=? AND env_ver=? AND rev=? AND state<>'revoked';

-- name: envModel
-- tenant team model ver provider context config now
INSERT INTO m_model_config(tenant_id,team_id,model_id,model_ver,provider_model,mode,context_tokens,config,created_ms)
VALUES(?,?,?,?,?,'local',?,?,?) ON CONFLICT(tenant_id,team_id,model_id,model_ver) DO NOTHING;

-- name: envModelConfig
-- tenant team model ver
SELECT config FROM m_model_config WHERE tenant_id=? AND team_id=? AND model_id=? AND model_ver=? AND mode='local';

-- name: envAgents
-- tenant team
SELECT a.agent_id,a.state,a.rev,a.dr_name,a.dr_config,a.dr_draft_hash,a.dr_rev,
 (SELECT max(agent_ver) FROM m_agent_release r WHERE r.tenant_id=a.tenant_id AND r.team_id=a.team_id AND r.agent_id=a.agent_id) AS latest
FROM m_agent a WHERE a.tenant_id=? AND a.team_id=? ORDER BY a.agent_id;

-- name: envAgentNew
-- tenant team id code owner now now editor name content draftHash now now
INSERT INTO m_agent(tenant_id,team_id,agent_id,agent_code,owner_id,state,created_ms,changed_ms,
 dr_editor,dr_name,dr_config,dr_draft_hash,dr_created_ms,dr_rev,dr_changed_ms)
VALUES(?,?,?,?,?,'editing',?,?,?,?,?,?,?,1,?);

-- name: envDraft
-- editor base name content draftHash now now now tenant team id revision
UPDATE m_agent SET dr_editor=?,dr_base_ver=?,dr_name=?,dr_config=?,dr_draft_hash=?,
 dr_created_ms=coalesce(dr_created_ms,?),dr_rev=rev+1,dr_changed_ms=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND agent_id=? AND rev=? AND state IN ('editing','live');

-- name: envPublish
-- tenant team agent version draftRev model modelVer env envVer suite ver useKnowledge content releaseHash proof now
INSERT INTO m_agent_release(tenant_id,team_id,agent_id,agent_ver,source_rev,model_id,model_ver,
 environment_id,env_ver,suite_id,suite_ver,use_kb,spec,release_hash,proof_ref,created_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);

-- name: envFinish
-- now tenant team id revision draftHash
UPDATE m_agent SET state='live',release_rev=release_rev+1,rev=rev+1,changed_ms=?,
 dr_editor=NULL,dr_base_ver=NULL,dr_name=NULL,dr_config=NULL,dr_draft_hash=NULL,dr_created_ms=NULL,dr_rev=NULL,dr_changed_ms=NULL
WHERE tenant_id=? AND team_id=? AND agent_id=? AND rev=? AND dr_draft_hash=? AND state IN ('editing','live');

-- name: envReleases
-- tenant team agent
SELECT agent_ver,spec FROM m_agent_release WHERE tenant_id=? AND team_id=? AND agent_id=? ORDER BY agent_ver DESC;

-- name: envPublished
-- tenant team agent version
SELECT r.agent_ver,r.environment_id,r.env_ver,r.suite_id,r.suite_ver,r.use_kb,r.spec,r.release_hash,r.proof_ref,m.config
FROM m_agent_release r JOIN m_agent a USING(tenant_id,team_id,agent_id)
JOIN m_model_config m USING(tenant_id,team_id,model_id,model_ver)
WHERE r.tenant_id=? AND r.team_id=? AND r.agent_id=? AND r.agent_ver=? AND a.state='live';

-- name: envAudit
-- tenant event team actor request action kind target before after proof now
INSERT INTO m_audit_event(tenant_id,event_id,team_id,actor_key,request_id,action_code,target_kind,target_key,before_rev,after_rev,result,proof_ref,created_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,'allowed',?,?);
