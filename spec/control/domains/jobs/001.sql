CREATE TABLE m_conversation (
 tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, actor TEXT NOT NULL, space_id TEXT, channel TEXT NOT NULL,
 round INTEGER NOT NULL CHECK(round>0), latest_job TEXT NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,session_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id)
);
-- statement
CREATE TABLE m_session_binding (
 tenant_id TEXT NOT NULL,session_id TEXT NOT NULL,basis_id TEXT NOT NULL,grant_rev INTEGER NOT NULL,
 agent_id TEXT NOT NULL,version INTEGER NOT NULL,identity_epoch INTEGER NOT NULL,membership_epoch INTEGER NOT NULL,
 purpose TEXT NOT NULL,payer TEXT NOT NULL,fields TEXT NOT NULL,environment_id TEXT NOT NULL,environment_rev INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,session_id),
 FOREIGN KEY(tenant_id,session_id) REFERENCES m_conversation(tenant_id,session_id),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version)
);
-- statement
CREATE TABLE m_job (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, session_id TEXT NOT NULL, actor TEXT NOT NULL, space_id TEXT,
 agent_id TEXT NOT NULL, version INTEGER NOT NULL, basis_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('queued','running','succeeded','failed','cancelled','unknown','waiting','needs_input','confirm','ready','interaction_required','enterprise_pending','receipt','rejected')),
 revision INTEGER NOT NULL, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, round INTEGER NOT NULL,
 channel TEXT NOT NULL, authority_id TEXT NOT NULL, tool TEXT, last_seq INTEGER NOT NULL, first_seq INTEGER NOT NULL DEFAULT 1,
 due_ms INTEGER NOT NULL DEFAULT 0 CHECK(due_ms>=0),
 PRIMARY KEY(tenant_id,job_id), UNIQUE(tenant_id,session_id,round),
 FOREIGN KEY(tenant_id,session_id) REFERENCES m_session_binding(tenant_id,session_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,authority_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE INDEX ix_job_recipient ON m_job(tenant_id,actor,space_id,updated_ms);
-- statement
CREATE TABLE m_submission (
 tenant_id TEXT NOT NULL, actor TEXT NOT NULL, channel TEXT NOT NULL, submission_id TEXT NOT NULL,
 digest TEXT NOT NULL, job_id TEXT NOT NULL, receipt_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,actor,channel,submission_id), UNIQUE(tenant_id,job_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,receipt_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_job_attempt (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, attempt_id TEXT NOT NULL, attempt_no INTEGER NOT NULL CHECK(attempt_no>0),
 execution_id TEXT NOT NULL, state TEXT NOT NULL, retryable INTEGER NOT NULL CHECK(retryable IN (0,1)),
 PRIMARY KEY(tenant_id,attempt_id), UNIQUE(tenant_id,job_id,attempt_no), UNIQUE(tenant_id,execution_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id)
);
-- statement
CREATE TABLE m_task_step (
 tenant_id TEXT NOT NULL,job_id TEXT NOT NULL,step_id TEXT NOT NULL,kind TEXT NOT NULL,call_id TEXT,operation_id TEXT,
 state TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(tenant_id,job_id,step_id),UNIQUE(tenant_id,call_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id)
);
-- statement
CREATE TABLE m_job_wait (
 tenant_id TEXT NOT NULL,job_id TEXT NOT NULL,step_id TEXT NOT NULL,entered_ms INTEGER NOT NULL,
 reason TEXT NOT NULL,closed_ms INTEGER,PRIMARY KEY(tenant_id,job_id,step_id),
 FOREIGN KEY(tenant_id,job_id,step_id) REFERENCES m_task_step(tenant_id,job_id,step_id)
);
-- statement
CREATE TABLE m_task_command (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, request_id TEXT NOT NULL,
 action TEXT NOT NULL, actor TEXT NOT NULL, expected_revision INTEGER NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,job_id,action,request_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id)
);
-- statement
CREATE TABLE m_runtime_input (
 tenant_id TEXT NOT NULL,job_id TEXT NOT NULL,ordinal INTEGER NOT NULL,content_id TEXT NOT NULL,digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,job_id,ordinal),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_file_asset (
 tenant_id TEXT NOT NULL,file_id TEXT NOT NULL,actor TEXT NOT NULL,space_id TEXT,membership_epoch INTEGER NOT NULL,
 media_type TEXT NOT NULL,size_bytes INTEGER NOT NULL,digest TEXT NOT NULL,content_id TEXT NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,file_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_file_use (
 tenant_id TEXT NOT NULL,job_id TEXT NOT NULL,file_id TEXT NOT NULL,ordinal INTEGER NOT NULL,digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,job_id,file_id), UNIQUE(tenant_id,job_id,ordinal),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,file_id) REFERENCES m_file_asset(tenant_id,file_id)
);
-- statement
CREATE TABLE m_source_stream (
 tenant_id TEXT NOT NULL, stream_id TEXT NOT NULL, stream_kind TEXT NOT NULL, start_seq INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,stream_id)
);
-- statement
CREATE TABLE m_stream_attachment (
 tenant_id TEXT NOT NULL, stream_id TEXT NOT NULL, job_id TEXT NOT NULL, attached_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,stream_id,job_id),
 FOREIGN KEY(tenant_id,stream_id) REFERENCES m_source_stream(tenant_id,stream_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id)
);
-- statement
CREATE TABLE m_source_item (
 tenant_id TEXT NOT NULL, stream_id TEXT NOT NULL, source_seq INTEGER NOT NULL, kind TEXT NOT NULL, occurred_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,stream_id,source_seq),
 FOREIGN KEY(tenant_id,stream_id) REFERENCES m_source_stream(tenant_id,stream_id)
);
-- statement
CREATE TABLE m_task_event (
 tenant_id TEXT NOT NULL,job_id TEXT NOT NULL,seq INTEGER NOT NULL,attempt_id TEXT NOT NULL,type TEXT NOT NULL,occurred_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,job_id,seq),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,attempt_id) REFERENCES m_job_attempt(tenant_id,attempt_id),
 FOREIGN KEY(tenant_id,job_id,seq) REFERENCES m_source_item(tenant_id,stream_id,source_seq)
);
-- statement
CREATE TABLE m_node_stream (
 tenant_id TEXT NOT NULL, attempt_id TEXT NOT NULL, execution_id TEXT NOT NULL, request_digest TEXT NOT NULL, sent_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,attempt_id), UNIQUE(tenant_id,execution_id),
 FOREIGN KEY(tenant_id,attempt_id) REFERENCES m_job_attempt(tenant_id,attempt_id)
);
-- statement
CREATE TABLE m_node_receipt (
 tenant_id TEXT NOT NULL, attempt_id TEXT NOT NULL, answer_digest TEXT NOT NULL, received_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,attempt_id),
 FOREIGN KEY(tenant_id,attempt_id) REFERENCES m_node_stream(tenant_id,attempt_id)
);
-- statement
CREATE TABLE m_answer_snapshot (
 tenant_id TEXT NOT NULL,job_id TEXT NOT NULL,attempt_id TEXT NOT NULL,content_id TEXT NOT NULL,digest TEXT NOT NULL,
 utf16_length INTEGER NOT NULL,updated_ms INTEGER NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('partial','stream','whole','receipt')),
 PRIMARY KEY(tenant_id,job_id,attempt_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,attempt_id) REFERENCES m_job_attempt(tenant_id,attempt_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE INDEX ix_job_basis ON m_job(tenant_id,basis_id,session_id,state);
