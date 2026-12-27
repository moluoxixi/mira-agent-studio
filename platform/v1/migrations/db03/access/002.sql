ALTER TABLE m_login_session ADD COLUMN sid_ref TEXT;
-- statement
ALTER TABLE m_login_session ADD COLUMN granted TEXT NOT NULL DEFAULT '[]';
-- statement
ALTER TABLE m_login_session ADD COLUMN rights_until INTEGER NOT NULL DEFAULT 0;
-- statement
ALTER TABLE m_login_session ADD COLUMN rights_rev INTEGER NOT NULL DEFAULT 0;
-- statement
ALTER TABLE m_membership_barrier ADD COLUMN sequence INTEGER;
-- statement
CREATE UNIQUE INDEX uq_iam_sequence ON m_membership_barrier(tenant_id,source,sequence) WHERE sequence IS NOT NULL;
-- statement
ALTER TABLE m_iam_binding ADD COLUMN gap INTEGER NOT NULL DEFAULT 0 CHECK(gap IN(0,1));
