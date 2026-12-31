CREATE TABLE m_site_edit (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,site_id TEXT NOT NULL,edit_id TEXT NOT NULL,
 base_version INTEGER NOT NULL,base_revision INTEGER NOT NULL,actor TEXT NOT NULL,run_id TEXT NOT NULL,
 job_id TEXT NOT NULL,environment_id TEXT NOT NULL,model_id TEXT NOT NULL,model_ver INTEGER NOT NULL,
 expires_ms INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN('running','ready','failed','saved')),
 candidate_id TEXT,candidate_digest TEXT,
 PRIMARY KEY(tenant_id,space_id,edit_id),UNIQUE(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,site_id,base_version) REFERENCES m_site_version(tenant_id,space_id,site_id,version),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_runtime_isolation(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,model_id,model_ver) REFERENCES m_model_config(tenant_id,model_id,model_ver),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,candidate_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
