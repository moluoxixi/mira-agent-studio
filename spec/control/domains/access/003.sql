ALTER TABLE m_tenant_settings ADD COLUMN identity_gap INTEGER NOT NULL DEFAULT 0 CHECK(identity_gap>=0);
-- statement
ALTER TABLE m_tenant_settings ADD COLUMN identity_frozen INTEGER NOT NULL DEFAULT 0 CHECK(identity_frozen IN(0,1));
-- statement
ALTER TABLE m_member ADD COLUMN identity_denied INTEGER NOT NULL DEFAULT 0 CHECK(identity_denied IN(0,1));
-- statement
ALTER TABLE m_member ADD COLUMN application_denied INTEGER NOT NULL DEFAULT 0 CHECK(application_denied IN(0,1));
-- statement
ALTER TABLE m_membership_barrier RENAME TO previous_barrier;
-- statement
CREATE TABLE m_membership_barrier (
 tenant_id TEXT NOT NULL,member_id TEXT NOT NULL,source TEXT NOT NULL,revision INTEGER NOT NULL,
 event_id TEXT NOT NULL,digest TEXT NOT NULL,sequence INTEGER,scope TEXT NOT NULL DEFAULT 'identity',
 PRIMARY KEY(tenant_id,source,event_id), UNIQUE(tenant_id,source,scope,member_id,revision),
 FOREIGN KEY(tenant_id,member_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
INSERT INTO m_membership_barrier SELECT *, 'identity' FROM previous_barrier;
-- statement
DROP TABLE previous_barrier;
-- statement
CREATE UNIQUE INDEX uq_iam_sequence ON m_membership_barrier(tenant_id,source,sequence) WHERE sequence IS NOT NULL;
