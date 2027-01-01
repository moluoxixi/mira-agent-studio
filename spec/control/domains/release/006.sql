CREATE INDEX ix_deployment_load ON m_asset_access(tenant_id) WHERE state='active';
