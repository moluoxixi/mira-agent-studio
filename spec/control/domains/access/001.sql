CREATE TABLE m_member (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), member_id TEXT NOT NULL,
 issuer_key TEXT NOT NULL, subject_key TEXT NOT NULL, identity_epoch INTEGER NOT NULL DEFAULT 1,
 active INTEGER NOT NULL CHECK(active IN(0,1)), node INTEGER NOT NULL CHECK(node IN(0,1)),
 PRIMARY KEY(tenant_id,member_id), UNIQUE(tenant_id,issuer_key,subject_key)
);
-- statement
CREATE TABLE m_principal (
 tenant_id TEXT NOT NULL, principal_id TEXT NOT NULL, member_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,principal_id), UNIQUE(tenant_id,member_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_iam_binding (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), binding_id TEXT NOT NULL,
 issuer_key TEXT NOT NULL, epoch INTEGER NOT NULL CHECK(epoch>0), active INTEGER NOT NULL CHECK(active IN(0,1)),
 PRIMARY KEY(tenant_id,binding_id)
);
-- statement
CREATE UNIQUE INDEX uq_iam_active ON m_iam_binding(tenant_id) WHERE active=1;
-- statement
CREATE TABLE m_signin_attempt (
 tenant_id TEXT NOT NULL,binding_id TEXT NOT NULL,state_hash TEXT NOT NULL UNIQUE,
 browser_hash TEXT NOT NULL,nonce_hash TEXT NOT NULL,content_id TEXT NOT NULL,
 expires_ms INTEGER NOT NULL,claimed_ms INTEGER,
 PRIMARY KEY(tenant_id,state_hash),
 FOREIGN KEY(tenant_id,binding_id) REFERENCES m_iam_binding(tenant_id,binding_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_login_session (
 tenant_id TEXT NOT NULL,member_id TEXT NOT NULL,session_id TEXT NOT NULL UNIQUE,
 binding_id TEXT NOT NULL,identity_epoch INTEGER NOT NULL,token_hash TEXT NOT NULL UNIQUE,
 sid_hash TEXT,expires_ms INTEGER NOT NULL,revoked_ms INTEGER,
 PRIMARY KEY(tenant_id,session_id),
 FOREIGN KEY(tenant_id,binding_id) REFERENCES m_iam_binding(tenant_id,binding_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE INDEX ix_session_logout ON m_login_session(tenant_id,binding_id,sid_hash);
-- statement
CREATE TABLE m_membership_barrier (
 tenant_id TEXT NOT NULL,member_id TEXT NOT NULL,source TEXT NOT NULL,revision INTEGER NOT NULL,
 event_id TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(tenant_id,source,event_id),
 UNIQUE(tenant_id,source,member_id,revision),
 FOREIGN KEY(tenant_id,member_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_tenant_settings (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES m_tenant(tenant_id),
 space_mode TEXT NOT NULL DEFAULT 'manual' CHECK(space_mode IN('manual','push')),
 mode_epoch INTEGER NOT NULL DEFAULT 1,settings_rev INTEGER NOT NULL DEFAULT 1,
 model_settings_rev INTEGER NOT NULL DEFAULT 1,default_model_id TEXT,default_model_ver INTEGER,
 checkpoint_seq INTEGER NOT NULL DEFAULT 0,valid_until INTEGER NOT NULL DEFAULT 0,
 gap TEXT,pending_epoch INTEGER,manifest_ref TEXT,
 CHECK((default_model_id IS NULL)=(default_model_ver IS NULL)),
 FOREIGN KEY(tenant_id,manifest_ref) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_space (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),space_id TEXT NOT NULL,
 name TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('active','unclaimed','disabled')),
 revision INTEGER NOT NULL DEFAULT 1,external_id TEXT,source_rev INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,space_id),UNIQUE(tenant_id,external_id)
);
-- statement
CREATE TABLE m_space_member (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,member_id TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN('member','developer','manager','owner')),
 membership_epoch INTEGER NOT NULL CHECK(membership_epoch>0),active INTEGER NOT NULL CHECK(active IN(0,1)),
 PRIMARY KEY(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE UNIQUE INDEX uq_space_owner ON m_space_member(tenant_id,space_id) WHERE role='owner' AND active=1;
-- statement
CREATE TABLE m_access_policy (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),policy_id TEXT NOT NULL,policy_rev INTEGER NOT NULL,
 resource_kind TEXT NOT NULL,resource_id TEXT NOT NULL,action TEXT NOT NULL,state TEXT NOT NULL,
 PRIMARY KEY(tenant_id,policy_id,policy_rev)
);
-- statement
CREATE TABLE m_resource_grantee (
 tenant_id TEXT NOT NULL,grant_id TEXT NOT NULL,grant_rev INTEGER NOT NULL,policy_id TEXT NOT NULL,policy_rev INTEGER NOT NULL,
 target_kind TEXT NOT NULL,target_id TEXT NOT NULL CHECK(length(target_id)>0),state TEXT NOT NULL,
 valid_from INTEGER NOT NULL,expires_ms INTEGER NOT NULL CHECK(expires_ms>valid_from),
 PRIMARY KEY(tenant_id,grant_id,grant_rev),
 FOREIGN KEY(tenant_id,policy_id,policy_rev) REFERENCES m_access_policy(tenant_id,policy_id,policy_rev)
);
-- statement
CREATE TABLE m_platform_audit (
 event_id TEXT PRIMARY KEY NOT NULL,action TEXT NOT NULL,digest TEXT NOT NULL,occurred_ms INTEGER NOT NULL
);
-- statement
CREATE TABLE m_audit_event (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),actor TEXT NOT NULL,action TEXT NOT NULL,
 request_id TEXT NOT NULL,digest TEXT NOT NULL,receipt BLOB NOT NULL,receipt_hash TEXT NOT NULL,
 occurred_ms INTEGER NOT NULL,PRIMARY KEY(tenant_id,actor,action,request_id)
);
-- statement
CREATE TABLE m_recovery_action (
 installation_id TEXT NOT NULL REFERENCES m_installation(installation_id),
 position INTEGER NOT NULL CHECK(position>0),event_hash TEXT NOT NULL,chain_hash TEXT NOT NULL,
 PRIMARY KEY(installation_id,position)
);
