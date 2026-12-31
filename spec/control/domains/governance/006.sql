CREATE TABLE m_reminder_route (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES m_tenant(tenant_id),
 receiver_ref TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),revision INTEGER NOT NULL
);
-- statement
CREATE TABLE m_reminder_consent (
 tenant_id TEXT NOT NULL,actor TEXT NOT NULL,route_revision INTEGER NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),expires_ms INTEGER NOT NULL,revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,actor),
 FOREIGN KEY(tenant_id) REFERENCES m_reminder_route(tenant_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_reminder_dispatch (
 tenant_id TEXT NOT NULL,notice_id TEXT NOT NULL,delivery_id TEXT NOT NULL,recipient TEXT NOT NULL,
 receiver_ref TEXT NOT NULL,route_revision INTEGER NOT NULL,consent_revision INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('prepared','sending','unknown','delivered','declined','missing')),
 created_ms INTEGER NOT NULL,checked_ms INTEGER,delivered_ms INTEGER,
 PRIMARY KEY(tenant_id,notice_id),UNIQUE(tenant_id,delivery_id),
 FOREIGN KEY(tenant_id,notice_id) REFERENCES m_notice_intent(tenant_id,notice_id),
 FOREIGN KEY(tenant_id,recipient) REFERENCES m_reminder_consent(tenant_id,actor),
 CHECK((state='delivered')=(delivered_ms IS NOT NULL))
);
-- statement
CREATE TABLE m_trace_export (
 tenant_id TEXT NOT NULL,export_id TEXT NOT NULL,actor TEXT NOT NULL,
 job_id TEXT NOT NULL,digest TEXT NOT NULL CHECK(length(digest)=64),created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,export_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
