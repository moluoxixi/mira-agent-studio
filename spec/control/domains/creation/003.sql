CREATE TABLE m_matching_plan (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, actor TEXT NOT NULL, creation_id TEXT NOT NULL,
 requirement_revision INTEGER NOT NULL CHECK(requirement_revision>0), plan_id TEXT NOT NULL,
 creation_revision INTEGER NOT NULL, draft_revision INTEGER NOT NULL CHECK(draft_revision>=0),
 identity_epoch INTEGER NOT NULL, membership_epoch INTEGER NOT NULL,
 content_id TEXT NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,actor,creation_id,requirement_revision),
 UNIQUE(tenant_id,space_id,actor,plan_id),
 FOREIGN KEY(tenant_id,space_id,actor,creation_id,creation_revision)
   REFERENCES m_creation(tenant_id,space_id,actor,creation_id,revision),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
) STRICT;
-- statement
CREATE INDEX ix_matching_recent ON m_matching_plan
 (tenant_id,space_id,actor,created_ms DESC,requirement_revision DESC,plan_id);
