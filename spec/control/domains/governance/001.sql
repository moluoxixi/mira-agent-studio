CREATE TABLE m_answer_feedback (
 tenant_id TEXT NOT NULL,feedback_id TEXT NOT NULL,job_id TEXT NOT NULL,attempt_id TEXT NOT NULL,
 actor TEXT NOT NULL,category TEXT NOT NULL,content_id TEXT NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,feedback_id),
 FOREIGN KEY(tenant_id,job_id,attempt_id) REFERENCES m_answer_snapshot(tenant_id,job_id,attempt_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_quality_case (
 tenant_id TEXT NOT NULL,case_id TEXT NOT NULL,feedback_id TEXT NOT NULL,agent_id TEXT NOT NULL,
 version INTEGER NOT NULL,basis_id TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,case_id),UNIQUE(tenant_id,feedback_id),
 FOREIGN KEY(tenant_id,feedback_id) REFERENCES m_answer_feedback(tenant_id,feedback_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id)
);
-- statement
CREATE TABLE m_assessment (
 tenant_id TEXT NOT NULL,case_id TEXT NOT NULL,revision INTEGER NOT NULL,operator TEXT NOT NULL,
 decision TEXT NOT NULL,score INTEGER,sample_ref TEXT,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,case_id,revision),CHECK(score IS NULL OR score BETWEEN 0 AND 100),
 FOREIGN KEY(tenant_id,case_id) REFERENCES m_quality_case(tenant_id,case_id),
 FOREIGN KEY(tenant_id,operator) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,sample_ref) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_verify_batch (
 tenant_id TEXT NOT NULL,batch_id TEXT NOT NULL,job_id TEXT NOT NULL,attempt_id TEXT NOT NULL,
 actor TEXT NOT NULL,file_id TEXT,source_digest TEXT NOT NULL,answer_digest TEXT NOT NULL,
 sheet TEXT NOT NULL,rule_version TEXT NOT NULL,first_row INTEGER NOT NULL,last_row INTEGER NOT NULL,
 next_row INTEGER NOT NULL,total_rows INTEGER NOT NULL,revision INTEGER NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,batch_id),CHECK(first_row>=1 AND first_row<=last_row AND last_row<=total_rows),
 CHECK(next_row>=first_row AND next_row<=last_row+1),
 FOREIGN KEY(tenant_id,job_id,attempt_id) REFERENCES m_answer_snapshot(tenant_id,job_id,attempt_id),
 FOREIGN KEY(tenant_id,job_id,file_id) REFERENCES m_file_use(tenant_id,job_id,file_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_verify_fact (
 tenant_id TEXT NOT NULL,batch_id TEXT NOT NULL,data_row INTEGER NOT NULL,source_row INTEGER NOT NULL,
 revision INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN('confirmed','deviation','indeterminate','corrected')),
 reason TEXT NOT NULL,content_id TEXT,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,batch_id,data_row,revision),CHECK((state='corrected')=(content_id IS NOT NULL)),
 FOREIGN KEY(tenant_id,batch_id) REFERENCES m_verify_batch(tenant_id,batch_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
