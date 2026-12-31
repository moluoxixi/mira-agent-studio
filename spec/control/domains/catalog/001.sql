CREATE TABLE m_catalog_stream (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), source_installation TEXT NOT NULL,
 source_epoch TEXT NOT NULL, source_space TEXT NOT NULL,
 sequence INTEGER NOT NULL DEFAULT 0 CHECK(sequence>=0), head INTEGER NOT NULL CHECK(head>=sequence),
 state TEXT NOT NULL CHECK(state IN ('pending','gap','ready','quarantined')),
 checked_ms INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,source_installation,source_epoch,source_space)
) STRICT;
-- statement
CREATE INDEX ix_catalog_pending ON m_catalog_stream(tenant_id,state,checked_ms,source_installation,source_epoch,source_space);
-- statement
CREATE TRIGGER catalog_event_insert AFTER INSERT ON m_capability_event BEGIN
 INSERT INTO m_catalog_stream(tenant_id,source_installation,source_epoch,source_space,head,state)
 VALUES(NEW.tenant_id,NEW.source_installation,NEW.source_epoch,NEW.source_space,NEW.sequence,'pending')
 ON CONFLICT(tenant_id,source_installation,source_epoch,source_space) DO UPDATE SET
 head=max(head,excluded.head),state=CASE WHEN state='quarantined' OR NEW.sequence<=sequence THEN 'quarantined' ELSE 'pending' END;
END;
-- statement
CREATE TRIGGER catalog_event_update AFTER UPDATE ON m_capability_event BEGIN
 UPDATE m_catalog_stream SET state='quarantined' WHERE tenant_id=OLD.tenant_id AND source_installation=OLD.source_installation
 AND source_epoch=OLD.source_epoch AND source_space=OLD.source_space;
END;
-- statement
CREATE TRIGGER catalog_event_delete AFTER DELETE ON m_capability_event BEGIN
 UPDATE m_catalog_stream SET state=CASE WHEN sequence>=OLD.sequence THEN 'quarantined' ELSE 'gap' END
 WHERE tenant_id=OLD.tenant_id AND source_installation=OLD.source_installation AND source_epoch=OLD.source_epoch AND source_space=OLD.source_space;
END;
-- statement
CREATE TABLE m_catalog_load (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), family TEXT NOT NULL, position INTEGER NOT NULL CHECK(position>=0),
 finished INTEGER NOT NULL CHECK(finished IN(0,1)), PRIMARY KEY(tenant_id,family)
) STRICT;
-- statement
CREATE TABLE m_catalog_scope (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), target_space TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
 active TEXT NOT NULL, building TEXT NOT NULL, last_id TEXT NOT NULL, checked_ms INTEGER NOT NULL,
 repairing INTEGER NOT NULL CHECK(repairing=0 OR (repairing=1 AND building<>'')),
 PRIMARY KEY(tenant_id,target_space)
) STRICT;
-- statement
CREATE TABLE m_catalog_work (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), work_key TEXT NOT NULL, target_space TEXT NOT NULL,
 generation TEXT NOT NULL, processed_ms INTEGER NOT NULL, cost_e8 INTEGER NOT NULL CHECK(cost_e8>=0),
 PRIMARY KEY(tenant_id,work_key)
) STRICT;
-- statement
CREATE INDEX ix_catalog_usage ON m_catalog_work(tenant_id,target_space,generation);
-- statement
CREATE TABLE m_catalog_vector (
 tenant_id TEXT NOT NULL, work_key TEXT NOT NULL, dimensions INTEGER NOT NULL CHECK(dimensions IN (256,512,1024,2048)),
 payload BLOB NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(tenant_id,work_key),
 FOREIGN KEY(tenant_id,work_key) REFERENCES m_catalog_work(tenant_id,work_key)
) STRICT;
-- statement
CREATE TABLE m_catalog_document (
 tenant_id TEXT NOT NULL, capability_id TEXT NOT NULL, generation TEXT NOT NULL, target_space TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), description_digest TEXT NOT NULL, work_key TEXT, indexed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,capability_id,generation),
 FOREIGN KEY(tenant_id,capability_id) REFERENCES m_capability(tenant_id,capability_id),
 FOREIGN KEY(tenant_id,work_key) REFERENCES m_catalog_vector(tenant_id,work_key)
) STRICT;
-- statement
CREATE INDEX ix_catalog_rebuild ON m_catalog_document(tenant_id,target_space,generation,capability_id);
-- statement
CREATE INDEX ix_catalog_vector_use ON m_catalog_document(tenant_id,work_key);
-- statement
CREATE INDEX ix_catalog_snapshot ON m_capability(tenant_id,target_space,state,capability_id);
-- statement
CREATE TABLE m_catalog_posting (
 tenant_id TEXT NOT NULL, target_space TEXT NOT NULL, generation TEXT NOT NULL, token_hash TEXT NOT NULL, capability_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,target_space,generation,token_hash,capability_id),
 FOREIGN KEY(tenant_id,capability_id,generation) REFERENCES m_catalog_document(tenant_id,capability_id,generation) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
-- statement
CREATE INDEX ix_catalog_posting_document ON m_catalog_posting(tenant_id,capability_id,generation);
-- statement
CREATE TABLE m_catalog_cleanup (
 tenant_id TEXT NOT NULL, capability_id TEXT NOT NULL, revision INTEGER NOT NULL, generation TEXT NOT NULL,
 target_space TEXT NOT NULL, cleaned_ms INTEGER NOT NULL, PRIMARY KEY(tenant_id,capability_id,revision,generation)
) STRICT;

