CREATE TABLE m_creation_dependency (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, dependency_id TEXT NOT NULL,
 author TEXT NOT NULL, author_epoch INTEGER NOT NULL, author_membership INTEGER NOT NULL,
 creation_id TEXT NOT NULL, creation_revision INTEGER NOT NULL, draft_revision INTEGER NOT NULL,
 plan_id TEXT NOT NULL, requirement_id TEXT NOT NULL, requirement_revision INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('tool','skill','service')),
 assignee TEXT NOT NULL, assignee_epoch INTEGER NOT NULL, assignee_membership INTEGER NOT NULL,
 scope_ref TEXT NOT NULL, scope_digest TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
 phase TEXT NOT NULL CHECK(phase IN ('assigned','requirement','submitted','returned','cancelled','declined','accepted')),
 result_ref TEXT, reason TEXT, accepted_revision INTEGER, accepted_draft INTEGER, changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,dependency_id),
 FOREIGN KEY(tenant_id,space_id,author,creation_id,creation_revision)
   REFERENCES m_creation(tenant_id,space_id,actor,creation_id,revision),
 FOREIGN KEY(tenant_id,space_id,assignee) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,scope_ref) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,result_ref) REFERENCES m_tenant_content(tenant_id,content_id),
 CHECK((phase='accepted')=(accepted_revision IS NOT NULL AND accepted_draft IS NOT NULL)),
 CHECK(phase NOT IN ('submitted','accepted') OR result_ref IS NOT NULL)
) STRICT;
-- statement
CREATE UNIQUE INDEX ix_dependency_open ON m_creation_dependency
 (tenant_id,space_id,author,creation_id,plan_id,requirement_id,kind)
 WHERE phase IN ('assigned','requirement','submitted','accepted');
-- statement
CREATE INDEX ix_dependency_author ON m_creation_dependency
 (tenant_id,space_id,author,creation_id,dependency_id);
-- statement
CREATE INDEX ix_dependency_assignee ON m_creation_dependency
 (tenant_id,space_id,assignee,dependency_id);
-- statement
CREATE UNIQUE INDEX ix_dependency_chain ON m_creation_dependency
 (tenant_id,space_id,author,creation_id,plan_id,accepted_revision) WHERE phase='accepted';
