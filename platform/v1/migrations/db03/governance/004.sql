-- A run can only re-evaluate a protected synthetic sample on one explicitly selected release.
CREATE TABLE m_quality_run (
 tenant_id TEXT NOT NULL,case_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>3),
 origin_key TEXT NOT NULL,operator TEXT NOT NULL,sample_ref TEXT NOT NULL,rule TEXT NOT NULL,
 target_job_id TEXT NOT NULL,target_attempt_id TEXT NOT NULL,agent_id TEXT NOT NULL,version INTEGER NOT NULL,
 release_digest TEXT NOT NULL,environment_id TEXT NOT NULL,environment_rev INTEGER NOT NULL,
 model_id TEXT NOT NULL,model_ver INTEGER NOT NULL,grant_rev INTEGER NOT NULL,created_ms INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN('pending','matched','deviation')),finished_ms INTEGER,
 PRIMARY KEY(tenant_id,case_id,revision),UNIQUE(tenant_id,case_id,version),UNIQUE(tenant_id,origin_key),
 CHECK((state='pending')=(finished_ms IS NULL)),
 FOREIGN KEY(tenant_id,case_id) REFERENCES m_quality_case(tenant_id,case_id),
 FOREIGN KEY(tenant_id,operator) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,sample_ref) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,target_job_id,target_attempt_id) REFERENCES m_answer_snapshot(tenant_id,job_id,attempt_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,model_id,model_ver) REFERENCES m_model_config(tenant_id,model_id,model_ver)
);
