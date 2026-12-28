CREATE INDEX ix_catalog_offer_load ON m_catalog_item(tenant_id) WHERE state='approved';
