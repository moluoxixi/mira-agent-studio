CREATE TABLE m_onboarding_request (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, actor TEXT NOT NULL, request_id TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL CHECK(identity_epoch>0),
 membership_epoch INTEGER NOT NULL CHECK(membership_epoch>0),
 operation TEXT NOT NULL CHECK(operation IN ('verifyTools','importTools','publishService','retireService','reviewOrder')),
 created_ms INTEGER NOT NULL CHECK(created_ms>0),
 PRIMARY KEY(tenant_id,space_id,actor,request_id),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id)
) STRICT;
