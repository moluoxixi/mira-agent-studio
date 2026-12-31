CREATE TABLE m_staff (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,staff_id TEXT NOT NULL,principal_id TEXT NOT NULL,
 title TEXT NOT NULL,supervisor TEXT NOT NULL,supervisor_epoch INTEGER NOT NULL,supervisor_membership INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('trial','active','paused','retired')),
 hired_case TEXT,revision INTEGER NOT NULL CHECK(revision>0),created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,staff_id),UNIQUE(tenant_id,principal_id),UNIQUE(tenant_id,space_id,staff_id),
 FOREIGN KEY(tenant_id,space_id,principal_id) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,space_id,supervisor) REFERENCES m_space_member(tenant_id,space_id,member_id)
);
-- statement
CREATE TABLE m_staff_assignment (
 tenant_id TEXT NOT NULL,assignment_id TEXT NOT NULL,staff_id TEXT NOT NULL,space_id TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('position','delegated')),principal_id TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL,membership_epoch INTEGER NOT NULL,supervisor TEXT NOT NULL,
 basis_id TEXT NOT NULL,agent_id TEXT NOT NULL,version INTEGER NOT NULL,grant_rev INTEGER NOT NULL,
 contract_hash TEXT NOT NULL,creator TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 state TEXT NOT NULL CHECK(state IN ('current','superseded','revoked')),
 valid_from INTEGER NOT NULL,expires_ms INTEGER NOT NULL CHECK(expires_ms>valid_from),
 PRIMARY KEY(tenant_id,assignment_id),UNIQUE(tenant_id,staff_id,assignment_id),
 FOREIGN KEY(tenant_id,space_id,staff_id) REFERENCES m_staff(tenant_id,space_id,staff_id),
 FOREIGN KEY(tenant_id,space_id,principal_id) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,space_id,supervisor) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,space_id,creator) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id)
);
-- statement
CREATE UNIQUE INDEX uq_staff_assignment ON m_staff_assignment(tenant_id,staff_id,mode,principal_id,agent_id) WHERE state='current';
-- statement
CREATE TABLE m_staff_case (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,staff_id TEXT NOT NULL,case_id TEXT NOT NULL,
 assignment_id TEXT NOT NULL,initiator TEXT NOT NULL,private_owner TEXT,trial INTEGER NOT NULL CHECK(trial IN(0,1)),
 state TEXT NOT NULL CHECK(state IN ('working','review','waiting','failed','human','closed','cancelled')),
 revision INTEGER NOT NULL CHECK(revision>0),due_ms INTEGER NOT NULL,created_ms INTEGER NOT NULL,
 updated_ms INTEGER NOT NULL,verified_job TEXT,verified_by TEXT,verified_digest TEXT,
 PRIMARY KEY(tenant_id,case_id),UNIQUE(tenant_id,staff_id,case_id),
 FOREIGN KEY(tenant_id,space_id,staff_id) REFERENCES m_staff(tenant_id,space_id,staff_id),
 FOREIGN KEY(tenant_id,staff_id,assignment_id) REFERENCES m_staff_assignment(tenant_id,staff_id,assignment_id),
 FOREIGN KEY(tenant_id,initiator) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,private_owner) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,verified_job) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,verified_by) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE INDEX ix_staff_case ON m_staff_case(tenant_id,space_id,staff_id,state,due_ms);
-- statement
CREATE TABLE m_case_job (
 tenant_id TEXT NOT NULL,staff_id TEXT NOT NULL,case_id TEXT NOT NULL,round INTEGER NOT NULL CHECK(round>0),
 job_id TEXT NOT NULL,assignment_id TEXT NOT NULL,memory_selection TEXT NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,case_id,round),UNIQUE(tenant_id,job_id),
 FOREIGN KEY(tenant_id,staff_id,case_id) REFERENCES m_staff_case(tenant_id,staff_id,case_id),
 FOREIGN KEY(tenant_id,staff_id,assignment_id) REFERENCES m_staff_assignment(tenant_id,staff_id,assignment_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,memory_selection) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_case_action (
 tenant_id TEXT NOT NULL,case_id TEXT NOT NULL,action_id TEXT NOT NULL,actor TEXT NOT NULL,
 action TEXT NOT NULL,job_id TEXT,content_id TEXT NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,action_id),
 FOREIGN KEY(tenant_id,case_id) REFERENCES m_staff_case(tenant_id,case_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE INDEX ix_case_action ON m_case_action(tenant_id,case_id,created_ms);
-- statement
CREATE TABLE m_staff_memory (
 tenant_id TEXT NOT NULL,staff_id TEXT NOT NULL,memory_id TEXT NOT NULL,revision INTEGER NOT NULL,
 private_owner TEXT,actor TEXT NOT NULL,pinned INTEGER NOT NULL CHECK(pinned IN(0,1)),
 state TEXT NOT NULL CHECK(state IN ('current','past','deleted')),content_id TEXT NOT NULL,changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,staff_id,memory_id,revision),FOREIGN KEY(tenant_id,staff_id) REFERENCES m_staff(tenant_id,staff_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,private_owner) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE UNIQUE INDEX uq_current_memory ON m_staff_memory(tenant_id,staff_id,memory_id) WHERE state='current';
-- statement
CREATE INDEX ix_staff_memory ON m_staff_memory(tenant_id,staff_id,private_owner,state,pinned,changed_ms);
-- statement
CREATE TABLE m_staff_trigger (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,staff_id TEXT NOT NULL,plan_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),assignment_id TEXT NOT NULL,author TEXT NOT NULL,recipient TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('daily','weekdays','weekly','event')),source TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),effective_ms INTEGER NOT NULL,superseded_ms INTEGER,
 next_due INTEGER,last_slot INTEGER,last_decision TEXT,body_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,plan_id,revision),UNIQUE(tenant_id,staff_id,plan_id,revision),
 FOREIGN KEY(tenant_id,space_id,staff_id) REFERENCES m_staff(tenant_id,space_id,staff_id),
 FOREIGN KEY(tenant_id,staff_id,assignment_id) REFERENCES m_staff_assignment(tenant_id,staff_id,assignment_id),
 FOREIGN KEY(tenant_id,author) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,recipient) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,body_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE UNIQUE INDEX uq_staff_trigger ON m_staff_trigger(tenant_id,plan_id) WHERE superseded_ms IS NULL;
-- statement
CREATE INDEX ix_staff_due ON m_staff_trigger(tenant_id,enabled,next_due) WHERE superseded_ms IS NULL;
-- statement
CREATE TABLE m_trigger_receipt (
 tenant_id TEXT NOT NULL,staff_id TEXT NOT NULL,plan_id TEXT NOT NULL,plan_revision INTEGER NOT NULL,
 source TEXT NOT NULL,event_ref TEXT NOT NULL,operation_key TEXT NOT NULL,input_digest TEXT NOT NULL,
 case_id TEXT NOT NULL,job_id TEXT NOT NULL,due_ms INTEGER NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,staff_id,plan_id,source,event_ref),UNIQUE(tenant_id,case_id),
 FOREIGN KEY(tenant_id,staff_id,plan_id,plan_revision) REFERENCES m_staff_trigger(tenant_id,staff_id,plan_id,revision),
 FOREIGN KEY(tenant_id,staff_id,case_id) REFERENCES m_staff_case(tenant_id,staff_id,case_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id)
);
