CREATE TABLE m_intake (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,intake_id TEXT NOT NULL,author TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL,membership_epoch INTEGER NOT NULL,agent_id TEXT NOT NULL,version INTEGER NOT NULL,
 basis_id TEXT NOT NULL,grant_rev INTEGER NOT NULL,content_id TEXT NOT NULL,created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),state TEXT NOT NULL CHECK(state IN('preparing','ready','confirmed')),
 PRIMARY KEY(tenant_id,space_id,intake_id),
 FOREIGN KEY(tenant_id,space_id,author) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE INDEX intake_owner ON m_intake(tenant_id,space_id,author,created_ms);
-- statement
CREATE TABLE m_intake_line (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,intake_id TEXT NOT NULL,position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 13),
 file_id TEXT NOT NULL,digest TEXT NOT NULL CHECK(length(digest)=64),size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
 batch_revision INTEGER NOT NULL,verified_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,intake_id,position),UNIQUE(tenant_id,space_id,intake_id,file_id),
 UNIQUE(tenant_id,space_id,intake_id,digest),
 FOREIGN KEY(tenant_id,space_id,intake_id) REFERENCES m_intake(tenant_id,space_id,intake_id),
 FOREIGN KEY(tenant_id,file_id) REFERENCES m_file_asset(tenant_id,file_id)
);
-- statement
CREATE TABLE m_intake_confirmation (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,intake_id TEXT NOT NULL,revision INTEGER NOT NULL,manifest_digest TEXT NOT NULL,
 job_id TEXT NOT NULL,actor TEXT NOT NULL,confirmed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,intake_id),UNIQUE(tenant_id,job_id),
 FOREIGN KEY(tenant_id,space_id,intake_id) REFERENCES m_intake(tenant_id,space_id,intake_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
