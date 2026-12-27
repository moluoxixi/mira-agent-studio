CREATE TABLE m_inbox_record (
 tenant_id TEXT NOT NULL,source TEXT NOT NULL,mode_epoch INTEGER NOT NULL CHECK(mode_epoch>0),
 event_id TEXT NOT NULL,event_type TEXT NOT NULL,external_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 part INTEGER NOT NULL CHECK(part>0),digest TEXT NOT NULL,fact_digest TEXT NOT NULL,content_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN('pending','blocked','applied','conflict')),
 reason TEXT,received_ms INTEGER NOT NULL,applied_ms INTEGER,notify_pending INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,source,mode_epoch,event_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE INDEX ix_space_position ON m_inbox_record(tenant_id,source,mode_epoch,external_id,revision,part);
-- statement
CREATE INDEX ix_space_pending ON m_inbox_record(tenant_id,source,mode_epoch,status,revision);
