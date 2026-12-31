DROP INDEX ix_active_hold;
-- statement
CREATE UNIQUE INDEX ix_active_hold ON m_incident_hold(tenant_id,scope,object_id,reason) WHERE released_ms IS NULL;
-- statement
CREATE INDEX ix_active_hold_page ON m_incident_hold(tenant_id,created_ms,hold_id) WHERE released_ms IS NULL;
