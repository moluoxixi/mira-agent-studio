CREATE TABLE m_staff_skipped_slot (
 tenant_id TEXT NOT NULL,staff_id TEXT NOT NULL,plan_id TEXT NOT NULL,plan_revision INTEGER NOT NULL,
 due_ms INTEGER NOT NULL,recorded_ms INTEGER NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('earlier_slot','catchup_disabled','deadline_elapsed')),
 PRIMARY KEY(tenant_id,staff_id,plan_id,due_ms),
 FOREIGN KEY(tenant_id,staff_id,plan_id,plan_revision) REFERENCES m_staff_trigger(tenant_id,staff_id,plan_id,revision)
);
