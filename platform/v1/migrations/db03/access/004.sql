ALTER TABLE m_space ADD COLUMN source_gap TEXT;
-- statement
ALTER TABLE m_tenant_settings ADD COLUMN last_candidate INTEGER NOT NULL DEFAULT 1;
