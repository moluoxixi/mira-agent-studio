CREATE TABLE m_catalog_term (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), space_id TEXT NOT NULL,
 term TEXT NOT NULL CHECK(length(term) BETWEEN 1 AND 64),
 definition TEXT NOT NULL CHECK(length(definition) BETWEEN 1 AND 256),
 state TEXT NOT NULL CHECK(state IN ('active','retired')), revision INTEGER NOT NULL CHECK(revision>0),
 changed_by TEXT NOT NULL, reason TEXT NOT NULL, changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,term)
) STRICT;
-- statement
CREATE TABLE m_catalog_description (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, capability_id TEXT NOT NULL,
 source_digest TEXT NOT NULL, source_revision INTEGER NOT NULL CHECK(source_revision>0),
 revision INTEGER NOT NULL CHECK(revision>0), title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 256),
 state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected')),
 proposer TEXT NOT NULL, reason TEXT NOT NULL, proposed_ms INTEGER NOT NULL,
 reviewer TEXT, decision_reason TEXT, decided_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,capability_id,revision),
 FOREIGN KEY(tenant_id,capability_id) REFERENCES m_capability(tenant_id,capability_id),
 CHECK((state='pending' AND reviewer IS NULL AND decision_reason IS NULL AND decided_ms IS NULL) OR
       (state<>'pending' AND reviewer IS NOT NULL AND reviewer<>proposer AND decision_reason IS NOT NULL AND decided_ms IS NOT NULL))
) STRICT;
-- statement
CREATE UNIQUE INDEX ux_catalog_pending ON m_catalog_description(tenant_id,space_id,capability_id,source_revision)
 WHERE state='pending';
-- statement
CREATE INDEX ix_catalog_approved ON m_catalog_description(tenant_id,space_id,capability_id,source_revision,revision DESC)
 WHERE state='approved';
-- statement
CREATE TABLE m_catalog_change (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), space_id TEXT NOT NULL,
 sequence INTEGER NOT NULL CHECK(sequence>0), kind TEXT NOT NULL CHECK(kind IN ('term','description')),
 capability_id TEXT, term TEXT, revision INTEGER NOT NULL CHECK(revision>0), changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,sequence),
 FOREIGN KEY(tenant_id,capability_id) REFERENCES m_capability(tenant_id,capability_id),
 CHECK((kind='term' AND capability_id IS NULL AND term IS NOT NULL) OR
       (kind='description' AND capability_id IS NOT NULL AND term IS NULL))
) STRICT;
-- statement
CREATE TABLE m_catalog_feedback (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), space_id TEXT NOT NULL,
 actor TEXT NOT NULL, creation_id TEXT NOT NULL, plan_id TEXT NOT NULL,
 requirement_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('tool','service','skill','knowledge','agent','soul')),
 revision INTEGER NOT NULL CHECK(revision>0), target_hash TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('scope','fields','missed')), created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,actor,creation_id,plan_id,requirement_id,kind)
) STRICT;
