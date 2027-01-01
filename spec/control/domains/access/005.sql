ALTER TABLE m_recovery_action ADD COLUMN previous_hash TEXT;
-- statement
ALTER TABLE m_recovery_action ADD COLUMN kind TEXT NOT NULL DEFAULT 'change' CHECK(kind IN ('change','restriction'));
-- statement
ALTER TABLE m_recovery_action ADD COLUMN proof BLOB;
-- statement
ALTER TABLE m_recovery_action ADD COLUMN proof_hash TEXT;
