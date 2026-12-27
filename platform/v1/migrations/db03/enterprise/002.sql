CREATE TABLE m_enterprise_receipt (
 tenant_id TEXT NOT NULL, installation_ref TEXT NOT NULL, call_id TEXT NOT NULL, operation_id TEXT NOT NULL,
 receipt_id TEXT NOT NULL, operation_revision INTEGER NOT NULL CHECK(operation_revision>0), received_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,installation_ref,receipt_id),
 UNIQUE(tenant_id,call_id), UNIQUE(tenant_id,installation_ref,operation_id),
 FOREIGN KEY(tenant_id,call_id) REFERENCES m_enterprise_call(tenant_id,call_id)
);
