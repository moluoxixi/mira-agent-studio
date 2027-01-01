CREATE TABLE m_agent_card (
 tenant_id TEXT NOT NULL, card_id TEXT NOT NULL, space_id TEXT NOT NULL, connection_id TEXT NOT NULL,
 conn_rev INTEGER NOT NULL, grant_rev INTEGER NOT NULL, name TEXT NOT NULL, app_version TEXT NOT NULL,
 digest TEXT NOT NULL, content_id TEXT NOT NULL, approved_by TEXT NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,card_id), UNIQUE(tenant_id,space_id,connection_id,conn_rev,grant_rev),
 FOREIGN KEY(tenant_id,connection_id,conn_rev) REFERENCES m_connection_version(tenant_id,connection_id,conn_rev),
 FOREIGN KEY(tenant_id,space_id,approved_by) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_inbound_message (
 tenant_id TEXT NOT NULL, channel_hash TEXT NOT NULL, message_id TEXT NOT NULL, digest TEXT NOT NULL,
 actor TEXT NOT NULL, agent_id TEXT NOT NULL, version INTEGER NOT NULL, basis_id TEXT NOT NULL, job_id TEXT NOT NULL,
 accepted_ms INTEGER NOT NULL, PRIMARY KEY(tenant_id,channel_hash,message_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
