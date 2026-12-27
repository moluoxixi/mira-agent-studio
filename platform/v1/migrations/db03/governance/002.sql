CREATE TABLE m_log_policy (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES m_tenant(tenant_id),retention_days INTEGER NOT NULL CHECK(retention_days BETWEEN 1 AND 3650),
 archive INTEGER NOT NULL CHECK(archive IN(0,1)),revision INTEGER NOT NULL
);
-- statement
CREATE TABLE m_log_batch (
 tenant_id TEXT NOT NULL REFERENCES m_log_policy(tenant_id),batch_id TEXT NOT NULL,
 scanned_ms INTEGER NOT NULL,operator TEXT NOT NULL,PRIMARY KEY(tenant_id,batch_id),
 FOREIGN KEY(tenant_id,operator) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_log_event (
 tenant_id TEXT NOT NULL,batch_id TEXT NOT NULL,trace_id TEXT NOT NULL,category TEXT NOT NULL,occurred_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,trace_id), FOREIGN KEY(tenant_id,batch_id) REFERENCES m_log_batch(tenant_id,batch_id)
);
-- statement
CREATE TABLE m_log_gap (
 tenant_id TEXT NOT NULL,trace_id TEXT NOT NULL,expected_count INTEGER NOT NULL,observed_count INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,trace_id), FOREIGN KEY(tenant_id,trace_id) REFERENCES m_log_event(tenant_id,trace_id)
);
-- statement
CREATE TABLE m_scan_cursor (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),scope TEXT NOT NULL,scanned_ms INTEGER NOT NULL,
 batch_id TEXT NOT NULL, PRIMARY KEY(tenant_id,scope),
 FOREIGN KEY(tenant_id,batch_id) REFERENCES m_log_batch(tenant_id,batch_id)
);
-- statement
CREATE TABLE m_change_impact (
 tenant_id TEXT NOT NULL,impact_id TEXT NOT NULL,trace_id TEXT NOT NULL,source_ref TEXT NOT NULL,
 PRIMARY KEY(tenant_id,impact_id),UNIQUE(tenant_id,trace_id),
 FOREIGN KEY(tenant_id,trace_id) REFERENCES m_log_event(tenant_id,trace_id),
 FOREIGN KEY(tenant_id,source_ref) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_impact_review (
 tenant_id TEXT NOT NULL,impact_id TEXT NOT NULL,revision INTEGER NOT NULL,reviewer TEXT NOT NULL,
 decision TEXT NOT NULL,occurred_ms INTEGER NOT NULL,PRIMARY KEY(tenant_id,impact_id,revision),
 FOREIGN KEY(tenant_id,reviewer) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,impact_id) REFERENCES m_change_impact(tenant_id,impact_id)
);
-- statement
CREATE TABLE m_incident (
 tenant_id TEXT NOT NULL,incident_id TEXT NOT NULL,impact_id TEXT NOT NULL,owner TEXT NOT NULL,
 revision INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN('open','assigned','resolved')),updated_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,incident_id),UNIQUE(tenant_id,impact_id),
 FOREIGN KEY(tenant_id,owner) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,impact_id) REFERENCES m_change_impact(tenant_id,impact_id)
);
-- statement
CREATE TABLE m_incident_fact (
 tenant_id TEXT NOT NULL,incident_id TEXT NOT NULL,revision INTEGER NOT NULL,actor TEXT NOT NULL,
 decision TEXT NOT NULL,occurred_ms INTEGER NOT NULL,PRIMARY KEY(tenant_id,incident_id,revision),
 FOREIGN KEY(tenant_id,incident_id) REFERENCES m_incident(tenant_id,incident_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_incident_hold (
 tenant_id TEXT NOT NULL,hold_id TEXT NOT NULL,scope TEXT NOT NULL,object_id TEXT NOT NULL,actor TEXT NOT NULL,
 reason TEXT NOT NULL,created_ms INTEGER NOT NULL,released_ms INTEGER,released_by TEXT,revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,hold_id),CHECK((released_ms IS NULL)=(released_by IS NULL)),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,released_by) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE UNIQUE INDEX ix_active_hold ON m_incident_hold(tenant_id,scope,object_id) WHERE released_ms IS NULL;
-- statement
CREATE TABLE m_notification_route (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),channel TEXT NOT NULL CHECK(channel='inbox'),
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,channel)
);
-- statement
CREATE TABLE m_notification_consent (
 tenant_id TEXT NOT NULL,actor TEXT NOT NULL,channel TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
 revision INTEGER NOT NULL, PRIMARY KEY(tenant_id,actor,channel),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,channel) REFERENCES m_notification_route(tenant_id,channel)
);
-- statement
CREATE TABLE m_notice_intent (
 tenant_id TEXT NOT NULL,notice_id TEXT NOT NULL,recipient TEXT NOT NULL,incident_id TEXT NOT NULL,
 incident_rev INTEGER NOT NULL,created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,notice_id),UNIQUE(tenant_id,incident_id,incident_rev,recipient),
 FOREIGN KEY(tenant_id,recipient) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,incident_id) REFERENCES m_incident(tenant_id,incident_id)
);
-- statement
CREATE TABLE m_inbox_seen (
 tenant_id TEXT NOT NULL,notice_id TEXT NOT NULL,recipient TEXT NOT NULL,seen_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,notice_id,recipient),
 FOREIGN KEY(tenant_id,recipient) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,notice_id) REFERENCES m_notice_intent(tenant_id,notice_id)
);
-- statement
CREATE TABLE m_notice_delivery (
 tenant_id TEXT NOT NULL,notice_id TEXT NOT NULL,channel TEXT NOT NULL,delivery_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('unknown','delivered')),delivered_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,notice_id,channel),UNIQUE(tenant_id,delivery_id),
 FOREIGN KEY(tenant_id,notice_id) REFERENCES m_notice_intent(tenant_id,notice_id),
 FOREIGN KEY(tenant_id,channel) REFERENCES m_notification_route(tenant_id,channel)
);
-- statement
CREATE TABLE m_export_job (
 tenant_id TEXT NOT NULL,export_id TEXT NOT NULL,actor TEXT NOT NULL,incident_id TEXT NOT NULL,
 content_id TEXT NOT NULL,created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,retired_ms INTEGER,
 PRIMARY KEY(tenant_id,export_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,incident_id) REFERENCES m_incident(tenant_id,incident_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
