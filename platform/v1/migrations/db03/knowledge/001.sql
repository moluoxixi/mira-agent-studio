CREATE TABLE m_kb_package (
 provider TEXT NOT NULL, digest TEXT NOT NULL, installed_ms INTEGER NOT NULL, PRIMARY KEY(provider,digest)
);
-- statement
CREATE TABLE m_kb_verification (
 tenant_id TEXT NOT NULL, run_id TEXT NOT NULL, provider TEXT NOT NULL, package_digest TEXT NOT NULL,
 source_id TEXT NOT NULL, source_digest TEXT NOT NULL, expected_revision INTEGER NOT NULL, actor TEXT NOT NULL,
 space_id TEXT NOT NULL, membership_epoch INTEGER NOT NULL, grant_rev INTEGER NOT NULL, expires_ms INTEGER NOT NULL, used_ms INTEGER,
 PRIMARY KEY(tenant_id,run_id),
 FOREIGN KEY(tenant_id,run_id) REFERENCES m_test_run(tenant_id,run_id),
 FOREIGN KEY(provider,package_digest) REFERENCES m_kb_package(provider,digest),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id)
);
-- statement
CREATE TABLE m_kb_binding (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES m_tenant(tenant_id), binding_id TEXT NOT NULL,
 source_id TEXT NOT NULL, source_identity TEXT NOT NULL, source_digest TEXT NOT NULL, revision INTEGER NOT NULL,
 connection_id TEXT NOT NULL, conn_rev INTEGER NOT NULL, verification_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('ready','offline')),
 UNIQUE(tenant_id,binding_id),
 FOREIGN KEY(tenant_id,connection_id,conn_rev) REFERENCES m_connection_version(tenant_id,connection_id,conn_rev),
 FOREIGN KEY(tenant_id,verification_id) REFERENCES m_kb_verification(tenant_id,run_id)
);
-- statement
CREATE TABLE m_kb_scope (
 tenant_id TEXT NOT NULL, binding_id TEXT NOT NULL, revision INTEGER NOT NULL, space_id TEXT NOT NULL,
 expires_ms INTEGER NOT NULL, PRIMARY KEY(tenant_id,binding_id,revision,space_id),
 FOREIGN KEY(tenant_id,binding_id) REFERENCES m_kb_binding(tenant_id,binding_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id)
);
-- statement
CREATE TABLE m_kb_access (
 tenant_id TEXT NOT NULL, binding_id TEXT NOT NULL, revision INTEGER NOT NULL, actor TEXT NOT NULL,
 action TEXT NOT NULL, occurred_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,binding_id,revision),
 FOREIGN KEY(tenant_id,binding_id) REFERENCES m_kb_binding(tenant_id,binding_id),
 FOREIGN KEY(tenant_id,actor) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_knowledge_grant (
 tenant_id TEXT NOT NULL, binding_id TEXT NOT NULL, revision INTEGER NOT NULL, space_id TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('search','browse')),
 PRIMARY KEY(tenant_id,binding_id,revision,space_id,action),
 FOREIGN KEY(tenant_id,binding_id,revision,space_id) REFERENCES m_kb_scope(tenant_id,binding_id,revision,space_id)
);
-- statement
CREATE TABLE m_knowledge_use (
 tenant_id TEXT NOT NULL, use_id TEXT NOT NULL, actor TEXT NOT NULL, space_id TEXT NOT NULL, membership_epoch INTEGER NOT NULL,
 action TEXT NOT NULL, source_id TEXT NOT NULL, source_digest TEXT NOT NULL, revision INTEGER NOT NULL, grant_rev INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('sent','done','unknown','rejected','mismatch')), result_id TEXT, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,use_id),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,result_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_citation (
 tenant_id TEXT NOT NULL, citation_id TEXT NOT NULL, use_id TEXT NOT NULL, content_id TEXT NOT NULL, digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,citation_id),
 FOREIGN KEY(tenant_id,use_id) REFERENCES m_knowledge_use(tenant_id,use_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_lineage (
 tenant_id TEXT NOT NULL, citation_id TEXT NOT NULL, subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,citation_id,subject_kind,subject_id),
 FOREIGN KEY(tenant_id,citation_id) REFERENCES m_citation(tenant_id,citation_id)
);
-- statement
CREATE TABLE m_kb_folder (
 tenant_id TEXT NOT NULL, binding_id TEXT NOT NULL, folder_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,folder_id),FOREIGN KEY(tenant_id,binding_id) REFERENCES m_kb_binding(tenant_id,binding_id)
);
-- statement
CREATE TABLE m_document (
 tenant_id TEXT NOT NULL, doc_id TEXT NOT NULL, folder_id TEXT NOT NULL, remote_digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,doc_id),UNIQUE(tenant_id,folder_id,remote_digest),
 FOREIGN KEY(tenant_id,folder_id) REFERENCES m_kb_folder(tenant_id,folder_id)
);
-- statement
CREATE TABLE m_document_version (
 tenant_id TEXT NOT NULL, doc_id TEXT NOT NULL, doc_ver TEXT NOT NULL, content_id TEXT NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,doc_id,doc_ver),
 FOREIGN KEY(tenant_id,doc_id) REFERENCES m_document(tenant_id,doc_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_policy_issue (
 tenant_id TEXT NOT NULL, doc_id TEXT NOT NULL, doc_ver TEXT NOT NULL, space_id TEXT NOT NULL,
 actor TEXT NOT NULL, issued_ms INTEGER NOT NULL, revoked_ms INTEGER,
 PRIMARY KEY(tenant_id,doc_id,doc_ver,space_id),
 FOREIGN KEY(tenant_id,doc_id,doc_ver) REFERENCES m_document_version(tenant_id,doc_id,doc_ver),
 FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id)
);
