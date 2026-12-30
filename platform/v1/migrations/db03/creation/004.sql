-- Keep existing matching plans and dependencies linked while replacing the batch check.
PRAGMA defer_foreign_keys=ON;
-- statement
CREATE TEMP TABLE creation_backup AS SELECT * FROM m_creation;
-- statement
DROP TABLE m_creation;
-- statement
CREATE TABLE m_creation (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, actor TEXT NOT NULL, creation_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), identity_epoch INTEGER NOT NULL, membership_epoch INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('agent','skill','mcp')),
 phase TEXT NOT NULL CHECK(phase IN('editing','reserved','generating','completed','cancelled')),
 content_id TEXT NOT NULL, draft_id TEXT, batch INTEGER, origin_key TEXT, changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,actor,creation_id,revision),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,origin_key) REFERENCES m_metered_call(tenant_id,origin_key),
 CHECK((kind<>'agent' OR draft_id IS NOT NULL) AND (kind<>'mcp' OR (draft_id IS NULL)=(batch IS NULL))),
 CHECK((origin_key IS NULL)=(batch IS NULL)),
 CHECK(batch IS NULL OR (batch>0 AND batch<=revision AND draft_id IS NOT NULL)),
 CHECK(phase='cancelled' OR (phase='editing')=(origin_key IS NULL))
);
-- statement
INSERT INTO m_creation SELECT * FROM creation_backup;
-- statement
DROP TABLE creation_backup;
-- statement
CREATE UNIQUE INDEX ix_creation_reservation ON m_creation(tenant_id,origin_key)
 WHERE batch=revision;
