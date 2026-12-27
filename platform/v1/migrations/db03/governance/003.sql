CREATE TABLE m_retention_policy (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),category TEXT NOT NULL,days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 3650),
 automatic INTEGER NOT NULL CHECK(automatic IN(0,1)),revision INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
 next_check_ms INTEGER NOT NULL,operator TEXT NOT NULL,
 PRIMARY KEY(tenant_id,category),FOREIGN KEY(tenant_id,operator) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_retention_work (
 tenant_id TEXT NOT NULL,work_id TEXT NOT NULL,category TEXT NOT NULL,actor TEXT NOT NULL,
 policy_rev INTEGER NOT NULL,digest TEXT NOT NULL,created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,
 completed_ms INTEGER,removed INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,work_id), FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_backup_policy (
 installation_id TEXT PRIMARY KEY NOT NULL REFERENCES m_installation(installation_id),
 automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN(0,1)),revision INTEGER NOT NULL
);
-- statement
CREATE TABLE m_backup_copy (
 installation_id TEXT NOT NULL,copy_id TEXT NOT NULL,recovery_point INTEGER NOT NULL,digest TEXT NOT NULL,
 created_ms INTEGER NOT NULL,PRIMARY KEY(installation_id,copy_id),
 FOREIGN KEY(installation_id) REFERENCES m_backup_policy(installation_id)
);
-- statement
CREATE TABLE m_recovery_run (
 installation_id TEXT NOT NULL,run_id TEXT NOT NULL,copy_id TEXT NOT NULL,target_point INTEGER NOT NULL,
 operator TEXT NOT NULL,reviewer TEXT NOT NULL,started_ms INTEGER NOT NULL,finished_ms INTEGER NOT NULL,
 pending INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN('frozen','released')),
 PRIMARY KEY(installation_id,run_id),CHECK(operator<>reviewer),
 FOREIGN KEY(installation_id,copy_id) REFERENCES m_backup_copy(installation_id,copy_id)
);
-- statement
CREATE TABLE m_object_gc (
 tenant_id TEXT NOT NULL,object_id TEXT NOT NULL,category TEXT NOT NULL,work_id TEXT NOT NULL,
 object_digest TEXT NOT NULL,removed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,category,object_id),
 FOREIGN KEY(tenant_id,work_id) REFERENCES m_retention_work(tenant_id,work_id)
);
