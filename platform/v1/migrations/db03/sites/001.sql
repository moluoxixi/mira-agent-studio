CREATE TABLE m_site (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,site_id TEXT NOT NULL,author TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL,membership_epoch INTEGER NOT NULL,revision INTEGER NOT NULL,current_version INTEGER NOT NULL,
 preview_version INTEGER,live_version INTEGER,state TEXT NOT NULL CHECK(state IN('draft','pending','published','withdrawn')),
 PRIMARY KEY(tenant_id,space_id,site_id),
 FOREIGN KEY(tenant_id,space_id,author) REFERENCES m_space_member(tenant_id,space_id,member_id)
);
-- statement
CREATE TABLE m_site_version (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,site_id TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),
 job_id TEXT NOT NULL,attempt_id TEXT NOT NULL,content_id TEXT NOT NULL,digest TEXT NOT NULL CHECK(length(digest)=64),
 origin TEXT NOT NULL CHECK(origin IN('draft','edit','restore')),base_version INTEGER NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,site_id,version),
 FOREIGN KEY(tenant_id,space_id,site_id) REFERENCES m_site(tenant_id,space_id,site_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES m_job(tenant_id,job_id),
 FOREIGN KEY(tenant_id,attempt_id) REFERENCES m_job_attempt(tenant_id,attempt_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_site_publication (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,site_id TEXT NOT NULL,version INTEGER NOT NULL,
 review_id TEXT NOT NULL,policy_id TEXT NOT NULL,grant_id TEXT NOT NULL,policy_rev INTEGER NOT NULL,grant_rev INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN('pending','active','rejected','withdrawn')),created_ms INTEGER NOT NULL,ended_ms INTEGER,
 PRIMARY KEY(tenant_id,review_id),
 FOREIGN KEY(tenant_id,space_id,site_id,version) REFERENCES m_site_version(tenant_id,space_id,site_id,version),
 FOREIGN KEY(tenant_id,review_id) REFERENCES m_review_request(tenant_id,review_id),
 FOREIGN KEY(tenant_id,policy_id,policy_rev) REFERENCES m_access_policy(tenant_id,policy_id,policy_rev),
 FOREIGN KEY(tenant_id,grant_id,grant_rev) REFERENCES m_resource_grantee(tenant_id,grant_id,grant_rev)
);
-- statement
CREATE UNIQUE INDEX site_single_publication ON m_site_publication(tenant_id,space_id,site_id,state)
 WHERE state IN('pending','active');
