CREATE TABLE m_test_curation (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, content_id TEXT NOT NULL,
 curator TEXT NOT NULL, curator_epoch INTEGER NOT NULL CHECK(curator_epoch>0),
 curator_membership INTEGER NOT NULL CHECK(curator_membership>0),
 PRIMARY KEY(tenant_id,agent_id,content_id),
 FOREIGN KEY(tenant_id,agent_id) REFERENCES m_agent(tenant_id,agent_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,curator) REFERENCES m_member(tenant_id,member_id)
);
