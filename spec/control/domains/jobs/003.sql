CREATE TABLE m_job_recipient (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
 delivery_id TEXT NOT NULL, recipient TEXT, identity_epoch INTEGER, membership_epoch INTEGER,
 created_ms INTEGER NOT NULL,
 PRIMARY KEY (tenant_id,job_id,revision), UNIQUE (tenant_id,delivery_id),
 FOREIGN KEY (tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY (tenant_id,recipient) REFERENCES m_member(tenant_id,member_id),
 CHECK ((recipient IS NULL AND identity_epoch IS NULL AND membership_epoch IS NULL)
   OR (recipient IS NOT NULL AND identity_epoch IS NOT NULL AND identity_epoch>0
       AND membership_epoch IS NOT NULL AND membership_epoch>0))
);
-- statement
CREATE INDEX ix_job_delivery_inbox ON m_job_recipient(tenant_id,recipient,delivery_id);
