CREATE TABLE m_enterprise_call (
 tenant_id TEXT NOT NULL,call_id TEXT NOT NULL,installation_ref TEXT NOT NULL,
 space_id TEXT NOT NULL,member_id TEXT NOT NULL,identity_epoch INTEGER NOT NULL,membership_epoch INTEGER NOT NULL,
 job_id TEXT,site_request_id TEXT,step_id TEXT NOT NULL,ordinal INTEGER NOT NULL CHECK(ordinal>0),
 tool TEXT NOT NULL,action TEXT NOT NULL,input_digest TEXT NOT NULL,input_ref TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('confirmation','ready','sending','interaction_required','enterprise_pending',
 'unknown','succeeded','rejected','cancelled','failed')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 intent_ref TEXT,intent_expires_ms INTEGER NOT NULL DEFAULT 0,intent_revision INTEGER NOT NULL DEFAULT 0,
 interaction_id TEXT,interaction_round INTEGER NOT NULL DEFAULT 0,interaction_revision INTEGER NOT NULL DEFAULT 0,
 operation_id TEXT,operation_revision INTEGER NOT NULL DEFAULT 0,operation_status TEXT,receipt_ref TEXT,
 updated_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,call_id),
 CHECK((job_id IS NULL)<>(site_request_id IS NULL)),
 CHECK(site_request_id IS NULL OR (tool='stock_availability' AND action='stock.read' AND ordinal=1)),
 UNIQUE(tenant_id,installation_ref,job_id,step_id,ordinal),
 UNIQUE(tenant_id,installation_ref,space_id,member_id,site_request_id),
 FOREIGN KEY(tenant_id,space_id,member_id) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,input_ref) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,receipt_ref) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE INDEX ix_enterprise_call_origin ON m_enterprise_call(tenant_id,installation_ref,operation_id);
-- statement
CREATE TABLE m_action_confirmation (
 tenant_id TEXT NOT NULL,call_id TEXT NOT NULL,call_revision INTEGER NOT NULL,
 confirmation_id TEXT NOT NULL,member_id TEXT NOT NULL,input_digest TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN('confirm','reject')),confirmed_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,
 CHECK(expires_ms>confirmed_ms AND expires_ms-confirmed_ms<=300000),
 PRIMARY KEY(tenant_id,confirmation_id),UNIQUE(tenant_id,call_id,call_revision),
 FOREIGN KEY(tenant_id,call_id) REFERENCES m_enterprise_call(tenant_id,call_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_outbox (
 tenant_id TEXT NOT NULL,outbox_id TEXT NOT NULL,call_id TEXT NOT NULL,call_revision INTEGER NOT NULL,
 request_hash TEXT NOT NULL,session_ref TEXT NOT NULL,interaction_id TEXT NOT NULL,
 envelope_ref TEXT NOT NULL,request_id TEXT NOT NULL,command TEXT NOT NULL,
 delivery TEXT NOT NULL DEFAULT 'prepared' CHECK(delivery IN('prepared','sending','observed','uncertain','closed')),
 created_ms INTEGER NOT NULL,claimed_ms INTEGER,
 probe INTEGER NOT NULL CHECK(probe IN(0,1)),expires_ms INTEGER NOT NULL,price_e8 INTEGER NOT NULL CHECK(price_e8>=0),
 consumed_ms INTEGER,dispatch_epoch TEXT,operation_id TEXT,intent_revision INTEGER,settled_ms INTEGER,
 PRIMARY KEY(tenant_id,outbox_id),UNIQUE(tenant_id,call_id,command,request_id),UNIQUE(tenant_id,call_id,call_revision),
 UNIQUE(tenant_id,dispatch_epoch),
 CHECK((consumed_ms IS NULL)=(dispatch_epoch IS NULL)),CHECK(probe=0 OR consumed_ms IS NULL),
 FOREIGN KEY(tenant_id,call_id) REFERENCES m_enterprise_call(tenant_id,call_id),
 FOREIGN KEY(tenant_id,envelope_ref) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,session_ref) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_enterprise_event (
 tenant_id TEXT NOT NULL,installation_ref TEXT NOT NULL,event_id TEXT NOT NULL,digest TEXT NOT NULL,
 call_id TEXT NOT NULL,operation_id TEXT NOT NULL,operation_revision INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN('pending','approved','done','denied','rejected','cancelled')),
 occurred_ms INTEGER NOT NULL,received_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,installation_ref,event_id),
 UNIQUE(tenant_id,installation_ref,operation_id,operation_revision),
 FOREIGN KEY(tenant_id,call_id) REFERENCES m_enterprise_call(tenant_id,call_id)
);
