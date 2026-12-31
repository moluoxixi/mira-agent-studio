CREATE TABLE m_connection (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), connection_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), state TEXT NOT NULL CHECK(state IN ('active','disabled')),
 PRIMARY KEY(tenant_id,connection_id)
);
-- statement
CREATE TABLE m_connection_version (
 tenant_id TEXT NOT NULL, connection_id TEXT NOT NULL, conn_rev INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('local','openai','ragflow','dify','fastgpt','a2a')),
 target_ref TEXT NOT NULL, fingerprint TEXT NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,connection_id,conn_rev),
 FOREIGN KEY(tenant_id,connection_id) REFERENCES m_connection(tenant_id,connection_id)
);
-- statement
CREATE TABLE m_connection_grant (
 tenant_id TEXT NOT NULL, connection_id TEXT NOT NULL, conn_rev INTEGER NOT NULL,
 space_id TEXT NOT NULL, purpose TEXT NOT NULL, agent_id TEXT NOT NULL DEFAULT '',
 revision INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','revoked')), expires_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,connection_id,conn_rev,space_id,purpose,agent_id),
 FOREIGN KEY(tenant_id,connection_id,conn_rev) REFERENCES m_connection_version(tenant_id,connection_id,conn_rev),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id)
);
-- statement
CREATE TABLE m_model_config (
 tenant_id TEXT NOT NULL, model_id TEXT NOT NULL, model_ver INTEGER NOT NULL CHECK(model_ver>0),
 connection_id TEXT NOT NULL, conn_rev INTEGER NOT NULL, model TEXT NOT NULL,
 context_limit INTEGER NOT NULL CHECK(context_limit BETWEEN 128 AND 1048576),
 max_output INTEGER NOT NULL CHECK(max_output>0 AND max_output<context_limit),
 digest TEXT NOT NULL, author TEXT NOT NULL, created_ms INTEGER NOT NULL, evidence_id TEXT,
 state TEXT NOT NULL CHECK(state IN ('draft','published','enabled','disabled')),
 PRIMARY KEY(tenant_id,model_id,model_ver),
 FOREIGN KEY(tenant_id,connection_id,conn_rev) REFERENCES m_connection_version(tenant_id,connection_id,conn_rev),
 FOREIGN KEY(tenant_id,author) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,evidence_id) REFERENCES m_test_run(tenant_id,run_id),
 CHECK(state IN ('draft','disabled') OR evidence_id IS NOT NULL)
);
-- statement
CREATE TABLE m_test_run (
 tenant_id TEXT NOT NULL, run_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('model','knowledge','candidate','site')),
 target_id TEXT NOT NULL, target_rev INTEGER NOT NULL, digest TEXT NOT NULL, actor TEXT NOT NULL, space_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','verified','failed','unknown','rejected')), created_ms INTEGER NOT NULL,
 finished_ms INTEGER, proof_id TEXT, PRIMARY KEY(tenant_id,run_id),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,proof_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_test_allocation (
 tenant_id TEXT NOT NULL, run_id TEXT NOT NULL, allocation_id TEXT NOT NULL, environment_id TEXT NOT NULL,
 revision INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('held','released','unknown')),
 created_ms INTEGER NOT NULL, released_ms INTEGER,
 PRIMARY KEY(tenant_id,allocation_id), UNIQUE(tenant_id,run_id),
 FOREIGN KEY(tenant_id,run_id) REFERENCES m_test_run(tenant_id,run_id),
 CHECK((state='released')=(released_ms IS NOT NULL))
);
-- statement
CREATE TABLE m_model_delivery (
 tenant_id TEXT NOT NULL, origin TEXT NOT NULL, actor TEXT NOT NULL, space_id TEXT NOT NULL, purpose TEXT NOT NULL,
 model_id TEXT NOT NULL, model_ver INTEGER NOT NULL, grant_rev INTEGER NOT NULL,
 input_digest TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('sent','done','unknown','rejected','failed')),
 response_id TEXT, tokens INTEGER CHECK(tokens>=0), created_ms INTEGER NOT NULL, finished_ms INTEGER,
 PRIMARY KEY(tenant_id,origin),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id),
 FOREIGN KEY(tenant_id,model_id,model_ver) REFERENCES m_model_config(tenant_id,model_id,model_ver),
 FOREIGN KEY(tenant_id,response_id) REFERENCES m_tenant_content(tenant_id,content_id),
 CHECK((state='done')=(response_id IS NOT NULL))
);
-- statement
CREATE TRIGGER model_guard_default BEFORE UPDATE OF default_model_id,default_model_ver ON m_tenant_settings
 WHEN NEW.default_model_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM m_model_config WHERE tenant_id=NEW.tenant_id AND model_id=NEW.default_model_id
 AND model_ver=NEW.default_model_ver AND state='enabled')
 BEGIN SELECT RAISE(ABORT, 'inactive default'); END;
