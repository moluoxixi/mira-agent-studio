CREATE TABLE m_installation (
  installation_id TEXT PRIMARY KEY NOT NULL,
  backend TEXT NOT NULL CHECK(backend IN ('java','hono')),
  format_no INTEGER NOT NULL CHECK(format_no = 3),
  dialect TEXT NOT NULL CHECK(dialect = 'sqlite'),
  verifier_ref TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('serving','frozen')),
  writer_epoch INTEGER NOT NULL CHECK(writer_epoch > 0),
  recovery_point INTEGER NOT NULL CHECK(recovery_point >= 0),
  capabilities TEXT NOT NULL,
  baseline TEXT NOT NULL,
  installed_ms INTEGER NOT NULL
);
-- statement
CREATE UNIQUE INDEX uq_installation_single ON m_installation((1));
-- statement
CREATE TABLE m_tenant (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  identity_epoch INTEGER NOT NULL DEFAULT 1 CHECK(identity_epoch > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
-- statement
CREATE TABLE m_platform_content (
  content_id TEXT PRIMARY KEY NOT NULL,
  purpose TEXT NOT NULL,
  digest TEXT NOT NULL,
  payload BLOB NOT NULL,
  created_ms INTEGER NOT NULL
);
-- statement
CREATE TABLE m_tenant_content (
  tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id),
  content_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  digest TEXT NOT NULL,
  payload BLOB NOT NULL,
  created_ms INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,content_id)
);
