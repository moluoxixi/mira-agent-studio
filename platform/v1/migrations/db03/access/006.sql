CREATE TABLE m_handover (
 tenant_id TEXT NOT NULL, handover_id TEXT NOT NULL, kind TEXT NOT NULL, resource_id TEXT NOT NULL,
 from_member TEXT NOT NULL, to_member TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
 operator TEXT NOT NULL, request_id TEXT NOT NULL, content_id TEXT NOT NULL, occurred_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,handover_id), UNIQUE(tenant_id,kind,resource_id,revision),
 UNIQUE(tenant_id,kind,operator,request_id), CHECK(from_member<>to_member),
 FOREIGN KEY(tenant_id,from_member) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,to_member) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,operator) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
