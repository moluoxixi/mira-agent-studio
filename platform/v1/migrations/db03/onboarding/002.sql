CREATE TABLE m_onboarding_review (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, call_id TEXT NOT NULL, intent_ref TEXT NOT NULL,
 order_ref TEXT NOT NULL, expires_ms INTEGER NOT NULL CHECK(expires_ms>0),
 PRIMARY KEY(tenant_id,space_id,call_id,intent_ref),
 FOREIGN KEY(tenant_id,order_ref) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,call_id) REFERENCES m_enterprise_call(tenant_id,call_id)
) STRICT;
