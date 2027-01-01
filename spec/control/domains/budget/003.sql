ALTER TABLE m_budget_rule ADD COLUMN resource_kind TEXT CHECK(resource_kind IS NULL OR resource_kind IN('agent','job','model','staff'));
-- statement
ALTER TABLE m_metered_call ADD COLUMN scoped_agent TEXT;
-- statement
ALTER TABLE m_metered_call ADD COLUMN scoped_root TEXT;
-- statement
ALTER TABLE m_metered_call ADD COLUMN scoped_model TEXT;
-- statement
ALTER TABLE m_metered_call ADD COLUMN scoped_job TEXT;
-- statement
ALTER TABLE m_metered_call ADD COLUMN scoped_staff TEXT;
-- statement
CREATE INDEX ix_baseline_history ON m_cost_baseline(tenant_id,recorded_ms DESC,baseline_id);
-- statement
CREATE INDEX ix_budget_application_history ON m_budget_exception(tenant_id,requested_ms DESC,exception_id);
