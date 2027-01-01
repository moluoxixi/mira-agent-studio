ALTER TABLE m_metered_call ADD COLUMN origin_ref TEXT CHECK(origin_ref IS NULL OR length(origin_ref)=64);
-- statement
CREATE UNIQUE INDEX ix_call_origin_ref ON m_metered_call(tenant_id,origin_ref);
