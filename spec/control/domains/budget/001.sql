CREATE TABLE m_budget_rule (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),revision INTEGER NOT NULL CHECK(revision>0),
 limit_e8 INTEGER NOT NULL CHECK(limit_e8>=0),currency TEXT NOT NULL,
 PRIMARY KEY(tenant_id,revision)
);
-- statement
CREATE TABLE m_budget_ledger (
 tenant_id TEXT NOT NULL PRIMARY KEY,rule_rev INTEGER NOT NULL,
 held_e8 INTEGER NOT NULL CHECK(held_e8>=0),spent_e8 INTEGER NOT NULL CHECK(spent_e8>=0),
 revision INTEGER NOT NULL DEFAULT 1,
 FOREIGN KEY(tenant_id,rule_rev) REFERENCES m_budget_rule(tenant_id,revision)
);
-- statement
CREATE TABLE m_price_version (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),purpose TEXT NOT NULL,
 revision INTEGER NOT NULL,unit TEXT NOT NULL,currency TEXT NOT NULL,
 PRIMARY KEY(tenant_id,purpose,revision)
);
-- statement
CREATE TABLE m_metered_call (
 tenant_id TEXT NOT NULL,origin_key TEXT NOT NULL,purpose TEXT NOT NULL,
 producer TEXT NOT NULL,payer TEXT NOT NULL,space_id TEXT,price_rev INTEGER NOT NULL,rule_rev INTEGER NOT NULL,
 max_e8 INTEGER NOT NULL CHECK(max_e8>=0),state TEXT NOT NULL CHECK(state IN('held','sent','settled','released')),
 reserved_ms INTEGER NOT NULL,sent_ms INTEGER,
 PRIMARY KEY(tenant_id,origin_key),
 FOREIGN KEY(tenant_id,rule_rev) REFERENCES m_budget_rule(tenant_id,revision),
 FOREIGN KEY(tenant_id,purpose,price_rev) REFERENCES m_price_version(tenant_id,purpose,revision),
 FOREIGN KEY(tenant_id,payer) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id)
);
-- statement
CREATE TABLE m_budget_hold (
 tenant_id TEXT NOT NULL REFERENCES m_budget_ledger(tenant_id),origin_key TEXT NOT NULL,amount_e8 INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,origin_key),
 FOREIGN KEY(tenant_id,origin_key) REFERENCES m_metered_call(tenant_id,origin_key)
);
-- statement
CREATE TABLE m_usage_report (
 tenant_id TEXT NOT NULL,origin_key TEXT NOT NULL,revision INTEGER NOT NULL,source TEXT NOT NULL,
 amount_e8 INTEGER NOT NULL CHECK(amount_e8>=0),received_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,origin_key,revision),UNIQUE(tenant_id,origin_key,source),
 FOREIGN KEY(tenant_id,origin_key) REFERENCES m_metered_call(tenant_id,origin_key)
);
-- statement
CREATE TABLE m_settlement (
 tenant_id TEXT NOT NULL,origin_key TEXT NOT NULL,report_rev INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,origin_key),
 FOREIGN KEY(tenant_id,origin_key,report_rev) REFERENCES m_usage_report(tenant_id,origin_key,revision)
);
-- statement
CREATE TABLE m_invoice_line (
 tenant_id TEXT NOT NULL,origin_key TEXT NOT NULL,report_rev INTEGER NOT NULL,operator TEXT NOT NULL,
 delta_e8 INTEGER NOT NULL,PRIMARY KEY(tenant_id,origin_key,report_rev),
 FOREIGN KEY(tenant_id,origin_key,report_rev) REFERENCES m_usage_report(tenant_id,origin_key,revision),
 FOREIGN KEY(tenant_id,operator) REFERENCES m_member(tenant_id,member_id)
);
