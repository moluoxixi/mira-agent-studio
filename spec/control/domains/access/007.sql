ALTER TABLE m_recovery_action ADD COLUMN journal BLOB;
-- statement
ALTER TABLE m_recovery_action ADD COLUMN journal_hash TEXT;
