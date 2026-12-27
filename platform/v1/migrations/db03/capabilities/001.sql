CREATE TABLE m_capability (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), capability_id TEXT NOT NULL CHECK(length(capability_id)=64),
 source_installation TEXT NOT NULL, source_epoch TEXT NOT NULL, source_space TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('service','tool','skill','soul','agent','knowledge')),
 resource_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), scope_id TEXT NOT NULL,
 target_space TEXT NOT NULL, reference_id TEXT NOT NULL, reference_version INTEGER NOT NULL CHECK(reference_version>0),
 delivery_mode TEXT NOT NULL CHECK(delivery_mode IN ('local','copy','reference','shared','deployment','knowledge','gateway')),
 title TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','revoked')),
 revision INTEGER NOT NULL CHECK(revision>0), changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,capability_id),
 UNIQUE(tenant_id,source_installation,source_space,kind,resource_id,version,scope_id)
) STRICT;
-- statement
CREATE INDEX ix_capability_scope ON m_capability(tenant_id,target_space,state,kind,capability_id);
-- statement
CREATE INDEX ix_capability_resource ON m_capability(tenant_id,source_installation,source_space,kind,resource_id,version,capability_id)
 WHERE state='active';
-- statement
CREATE TABLE m_capability_event (
 tenant_id TEXT NOT NULL, source_installation TEXT NOT NULL, source_epoch TEXT NOT NULL, source_space TEXT NOT NULL,
 sequence INTEGER NOT NULL CHECK(sequence>0), event_id TEXT NOT NULL, capability_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), kind TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('active','revoked')), occurred_ms INTEGER NOT NULL, digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,source_installation,source_epoch,source_space,sequence),
 UNIQUE(tenant_id,event_id), UNIQUE(tenant_id,capability_id,revision),
 FOREIGN KEY(tenant_id,capability_id) REFERENCES m_capability(tenant_id,capability_id)
) STRICT;
-- statement
CREATE TABLE m_capability_delivery (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), source_installation TEXT NOT NULL, source_space TEXT NOT NULL,
 source_epoch TEXT NOT NULL, sequence INTEGER NOT NULL CHECK(sequence>0), event_id TEXT NOT NULL, digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,source_installation,source_space,sequence),
 UNIQUE(tenant_id,source_installation,source_space,source_epoch,event_id)
) STRICT;
