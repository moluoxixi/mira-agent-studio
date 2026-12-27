-- A digest pins business semantics, never a permission to use the service.
CREATE TABLE m_enterprise_supply (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, binding_digest TEXT NOT NULL,
 proof_digest TEXT NOT NULL, content_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,space_id,binding_digest),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
) STRICT;
