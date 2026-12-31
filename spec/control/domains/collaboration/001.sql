CREATE TABLE m_collaboration_link (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, version INTEGER NOT NULL, position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 2),
 other_agent TEXT NOT NULL, other_version INTEGER NOT NULL, basis_id TEXT NOT NULL, grant_rev INTEGER NOT NULL,
 mandatory INTEGER NOT NULL CHECK(mandatory IN(0,1)), fields TEXT NOT NULL, result_type TEXT NOT NULL CHECK(result_type='verdict'),
 PRIMARY KEY(tenant_id,agent_id,version,position), UNIQUE(tenant_id,agent_id,version,other_agent),
 CHECK(agent_id<>other_agent),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,other_agent,other_version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id)
);
-- statement
CREATE TABLE m_delegation (
 tenant_id TEXT NOT NULL, delegation_id TEXT NOT NULL, job_id TEXT, step_id TEXT NOT NULL,
 ordinal INTEGER NOT NULL CHECK(ordinal>0), parent_run TEXT, root_run TEXT, kind TEXT NOT NULL,
 actor TEXT NOT NULL, target TEXT NOT NULL, version INTEGER NOT NULL, basis_id TEXT NOT NULL,
 request_hash TEXT NOT NULL, message_id TEXT NOT NULL, child_run TEXT, child_space TEXT,
 state TEXT NOT NULL, created_ms INTEGER NOT NULL, deadline_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,delegation_id), UNIQUE(tenant_id,job_id,step_id,ordinal),
 UNIQUE(tenant_id,parent_run,delegation_id), UNIQUE(tenant_id,actor,target,message_id), UNIQUE(tenant_id,child_run),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,child_space,child_run) REFERENCES m_execution_run(tenant_id,space_id,run_id),
 CHECK((kind='internal' AND child_run IS NOT NULL AND child_space IS NOT NULL AND job_id IS NOT NULL
           AND parent_run IS NOT NULL AND root_run IS NOT NULL)
    OR (kind='remote' AND child_run IS NULL AND child_space IS NULL))
);
-- statement
CREATE UNIQUE INDEX ix_remote_action ON m_delegation(tenant_id,actor,step_id) WHERE kind='remote' AND job_id IS NULL;
-- statement
CREATE TABLE m_delegation_receipt (
 tenant_id TEXT NOT NULL, delegation_id TEXT NOT NULL, revision INTEGER NOT NULL,
 state TEXT NOT NULL, result_id TEXT, remote_task TEXT, context_id TEXT, received_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,delegation_id,revision),
 FOREIGN KEY(tenant_id,delegation_id) REFERENCES m_delegation(tenant_id,delegation_id),
 FOREIGN KEY(tenant_id,result_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_delegation_wait (
 tenant_id TEXT NOT NULL,delegation_id TEXT NOT NULL,root_run TEXT NOT NULL,parent_run TEXT NOT NULL,
 child_space TEXT NOT NULL,child_run TEXT NOT NULL,step_id TEXT NOT NULL CHECK(step_id IN('input','tool')),
 saved_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,resumed_ms INTEGER,
 PRIMARY KEY(tenant_id,delegation_id),UNIQUE(tenant_id,child_space,child_run),
 FOREIGN KEY(tenant_id,delegation_id) REFERENCES m_delegation(tenant_id,delegation_id),
 FOREIGN KEY(tenant_id,child_space,child_run) REFERENCES m_execution_run(tenant_id,space_id,run_id),
 CHECK(expires_ms>saved_ms)
);
