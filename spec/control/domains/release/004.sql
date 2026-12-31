CREATE INDEX ix_agent_draft_page ON m_agent_draft(tenant_id,author,changed_ms DESC,draft_id DESC,agent_id,draft_rev,archived);
-- statement
CREATE INDEX ix_agent_release_page ON m_agent_release(tenant_id,published_ms DESC,agent_id DESC,version DESC,state);
