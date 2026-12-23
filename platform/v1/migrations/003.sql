-- statement
CREATE TABLE m_document_copy (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  doc_id TEXT NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96 AND instr(doc_id, char(0))=0),
  doc_ver INTEGER NOT NULL CHECK (doc_ver>0),
  connection_id TEXT NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER NOT NULL CHECK (conn_rev>0),
  remote_doc TEXT CHECK (length(remote_doc) BETWEEN 1 AND 192 AND length(CAST(remote_doc AS BLOB))<=512 AND instr(remote_doc, char(0))=0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL CHECK (state IN ('queued', 'indexed', 'verified', 'failed', 'deleting', 'erased')),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, doc_id, doc_ver, connection_id, conn_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id, doc_ver) REFERENCES m_document_version (tenant_id, doc_id, doc_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('verified','erased') OR proof_ref IS NOT NULL)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_document_copy_01 ON m_document_copy (tenant_id, connection_id, conn_rev, remote_doc) WHERE remote_doc IS NOT NULL;
-- statement
CREATE INDEX ix_document_copy_02 ON m_document_copy (tenant_id, state, changed_ms);
-- statement
CREATE INDEX ix_document_copy_03 ON m_document_copy (tenant_id, connection_id, conn_rev);
