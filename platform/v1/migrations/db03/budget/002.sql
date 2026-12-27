ALTER TABLE m_price_version ADD COLUMN rate_e8 INTEGER NOT NULL DEFAULT 1 CHECK(rate_e8>=0);
-- statement
ALTER TABLE m_price_version ADD COLUMN valid_from INTEGER NOT NULL DEFAULT 0;
-- statement
ALTER TABLE m_price_version ADD COLUMN valid_until INTEGER NOT NULL DEFAULT 9007199254740991;
-- statement
ALTER TABLE m_price_version ADD COLUMN source_ref TEXT;
-- statement
ALTER TABLE m_metered_call ADD COLUMN request_digest TEXT;
-- statement
ALTER TABLE m_metered_call ADD COLUMN send_deadline INTEGER;
-- statement
ALTER TABLE m_metered_call ADD COLUMN purpose_group TEXT;
-- statement
ALTER TABLE m_budget_rule ADD COLUMN dimension TEXT NOT NULL DEFAULT 'tenant'
 CHECK(dimension IN('tenant','space','member','purpose'));
-- statement
ALTER TABLE m_budget_rule ADD COLUMN subject TEXT;
-- statement
ALTER TABLE m_budget_rule ADD COLUMN period TEXT NOT NULL DEFAULT 'lifetime' CHECK(period IN('day','month','lifetime'));
-- statement
CREATE TABLE m_budget_exception (
 tenant_id TEXT NOT NULL, exception_id TEXT NOT NULL, rule_rev INTEGER NOT NULL,
 applicant TEXT NOT NULL, reviewer TEXT, purpose TEXT NOT NULL, amount_e8 INTEGER NOT NULL CHECK(amount_e8>0),
 state TEXT NOT NULL CHECK(state IN('pending','approved','rejected')),revision INTEGER NOT NULL,
 expires_ms INTEGER NOT NULL, requested_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,exception_id),
 FOREIGN KEY(tenant_id,rule_rev) REFERENCES m_budget_rule(tenant_id,revision),
 FOREIGN KEY(tenant_id,applicant) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,reviewer) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_cost_baseline (
 tenant_id TEXT NOT NULL, baseline_id TEXT NOT NULL, purpose TEXT NOT NULL,
 amount_e8 INTEGER NOT NULL CHECK(amount_e8>=0),start_ms INTEGER NOT NULL,end_ms INTEGER NOT NULL,
 samples INTEGER NOT NULL CHECK(samples>0),operator TEXT NOT NULL,recorded_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,baseline_id), CHECK(start_ms<end_ms),
 FOREIGN KEY(tenant_id,operator) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_alert_rule (
 tenant_id TEXT NOT NULL,rule_rev INTEGER NOT NULL,threshold INTEGER NOT NULL CHECK(threshold BETWEEN 1 AND 100),
 PRIMARY KEY(tenant_id,rule_rev), FOREIGN KEY(tenant_id,rule_rev) REFERENCES m_budget_rule(tenant_id,revision)
);
-- statement
CREATE TABLE m_usage_alert (
 tenant_id TEXT NOT NULL,alert_id TEXT NOT NULL,rule_rev INTEGER NOT NULL,origin_ref TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('limit','threshold','overrun','unpriced')),created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,alert_id),UNIQUE(tenant_id,rule_rev,origin_ref,kind),
 FOREIGN KEY(tenant_id,rule_rev) REFERENCES m_alert_rule(tenant_id,rule_rev)
);
-- statement
CREATE TABLE m_usage_metric (
 tenant_id TEXT NOT NULL,origin_key TEXT NOT NULL,report_rev INTEGER NOT NULL,metric TEXT NOT NULL,
 quantity INTEGER NOT NULL CHECK(quantity>=0),unit TEXT NOT NULL,
 PRIMARY KEY(tenant_id,origin_key,report_rev,metric),
 FOREIGN KEY(tenant_id,origin_key,report_rev) REFERENCES m_usage_report(tenant_id,origin_key,revision)
);
-- statement
CREATE TABLE m_settlement_item (
 tenant_id TEXT NOT NULL,origin_key TEXT NOT NULL,report_rev INTEGER NOT NULL,payer TEXT NOT NULL,
 price_rev INTEGER NOT NULL,rule_rev INTEGER NOT NULL,delta_e8 INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,origin_key,report_rev),
 FOREIGN KEY(tenant_id,origin_key) REFERENCES m_settlement(tenant_id,origin_key),
 FOREIGN KEY(tenant_id,origin_key,report_rev) REFERENCES m_usage_report(tenant_id,origin_key,revision),
 FOREIGN KEY(tenant_id,payer) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,rule_rev) REFERENCES m_budget_rule(tenant_id,revision)
);
-- statement
CREATE INDEX ix_call_scope ON m_metered_call(tenant_id,reserved_ms,purpose,payer,space_id);
