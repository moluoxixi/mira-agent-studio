CREATE TABLE m_upgrade_batch (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, batch_id TEXT NOT NULL, actor TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL, membership_epoch INTEGER NOT NULL, request_id TEXT NOT NULL,
 content_id TEXT NOT NULL, item_count INTEGER NOT NULL CHECK(item_count BETWEEN 1 AND 20),
 created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,batch_id),
 UNIQUE(tenant_id,space_id,actor,request_id),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
) STRICT;
-- statement
CREATE INDEX ix_upgrade_batches ON m_upgrade_batch(tenant_id,space_id,actor,identity_epoch,membership_epoch,created_ms DESC,batch_id DESC);
-- statement
CREATE TABLE m_upgrade_decision (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, event_id TEXT NOT NULL, agent_id TEXT NOT NULL,
 version INTEGER NOT NULL, actor TEXT NOT NULL, identity_epoch INTEGER NOT NULL, membership_epoch INTEGER NOT NULL,
 source_id TEXT NOT NULL, target_id TEXT NOT NULL, stamp TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('created','ignored')),
 reason TEXT, draft_id TEXT, draft_rev INTEGER, changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,event_id,agent_id,version),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,event_id) REFERENCES m_capability_event(tenant_id,event_id),
 FOREIGN KEY(tenant_id,source_id) REFERENCES m_capability(tenant_id,capability_id),
 FOREIGN KEY(tenant_id,target_id) REFERENCES m_capability(tenant_id,capability_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,draft_id,draft_rev) REFERENCES m_agent_draft(tenant_id,draft_id,draft_rev),
 CHECK((phase='created' AND draft_id IS NOT NULL AND draft_rev IS NOT NULL AND draft_rev>0 AND reason IS NULL)
    OR (phase='ignored' AND draft_id IS NULL AND draft_rev IS NULL AND reason IS NOT NULL AND reason IN ('not_needed','incompatible','defer')))
) STRICT;
-- statement
CREATE TABLE m_upgrade_result (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, batch_id TEXT NOT NULL, slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 19),
 phase TEXT NOT NULL CHECK(phase IN ('created','review','conflict','denied')), checked_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,batch_id,slot),
 FOREIGN KEY(tenant_id,space_id,batch_id) REFERENCES m_upgrade_batch(tenant_id,space_id,batch_id)
) STRICT;
-- statement
CREATE INDEX ix_upgrade_source ON m_capability
 (tenant_id,target_space,kind,resource_id,reference_id,source_space,source_installation,source_epoch,delivery_mode,reference_version);
-- statement
CREATE INDEX ix_upgrade_asset ON m_release_asset(tenant_id,kind,asset_id,asset_ver,agent_id,version);
-- statement
CREATE INDEX ix_upgrade_changes ON m_agent_draft(tenant_id,agent_id,changed_ms);
-- statement
CREATE UNIQUE INDEX ix_upgrade_trial ON m_upgrade_decision(tenant_id,space_id,draft_id) WHERE phase='created';
