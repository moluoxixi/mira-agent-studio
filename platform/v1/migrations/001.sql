-- statement
CREATE TABLE m_installation (
  installation_id TEXT NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96 AND instr(installation_id, char(0))=0),
  format_no INTEGER NOT NULL CHECK (format_no>0),
  writer_epoch INTEGER NOT NULL DEFAULT 1 CHECK (writer_epoch>0),
  verifier_ref TEXT NOT NULL CHECK (length(verifier_ref) BETWEEN 1 AND 256 AND length(CAST(verifier_ref AS BLOB))<=512 AND instr(verifier_ref, char(0))=0),
  state TEXT NOT NULL DEFAULT 'staging' CHECK (state IN ('staging', 'serving', 'frozen', 'retired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (installation_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_installation_01 ON m_installation (state) WHERE state='serving';
-- statement
CREATE TRIGGER guard_installation_update BEFORE UPDATE ON m_installation FOR EACH ROW
  WHEN (OLD.installation_id IS NOT NEW.installation_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_installation'); END;
-- statement
CREATE TRIGGER guard_installation_delete BEFORE DELETE ON m_installation FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_installation'); END;
-- statement
CREATE TABLE m_account (
  account_id TEXT NOT NULL CHECK (length(account_id) BETWEEN 1 AND 96 AND instr(account_id, char(0))=0),
  login_key TEXT CHECK (length(login_key)=64 AND login_key NOT GLOB '*[^0-9a-f]*'),
  local_ref TEXT CHECK (length(local_ref) BETWEEN 1 AND 256 AND length(CAST(local_ref AS BLOB))<=512 AND instr(local_ref, char(0))=0),
  display_ref TEXT NOT NULL CHECK (length(display_ref) BETWEEN 1 AND 256 AND length(CAST(display_ref AS BLOB))<=512 AND instr(display_ref, char(0))=0),
  access_rev INTEGER NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'active', 'blocked', 'closed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  fid_issuer_key TEXT CHECK (length(fid_issuer_key)=64 AND fid_issuer_key NOT GLOB '*[^0-9a-f]*'),
  fid_subject_key TEXT CHECK (length(fid_subject_key)=64 AND fid_subject_key NOT GLOB '*[^0-9a-f]*'),
  fid_claim_ref TEXT CHECK (length(fid_claim_ref) BETWEEN 1 AND 256 AND length(CAST(fid_claim_ref AS BLOB))<=512 AND instr(fid_claim_ref, char(0))=0),
  fid_created_ms INTEGER CHECK (fid_created_ms>=0),
  fid_rev INTEGER CHECK (fid_rev>0),
  fid_changed_ms INTEGER CHECK (fid_changed_ms>=0),
  PRIMARY KEY (account_id),
  CONSTRAINT uq_account_03 UNIQUE (fid_issuer_key, fid_subject_key),
  CHECK ((fid_issuer_key IS NULL AND fid_subject_key IS NULL AND fid_claim_ref IS NULL AND fid_created_ms IS NULL AND fid_rev IS NULL AND fid_changed_ms IS NULL) OR (fid_issuer_key IS NOT NULL AND fid_subject_key IS NOT NULL AND fid_claim_ref IS NOT NULL AND fid_created_ms IS NOT NULL AND fid_rev IS NOT NULL AND fid_changed_ms IS NOT NULL))
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_account_01 ON m_account (login_key) WHERE login_key IS NOT NULL;
-- statement
CREATE INDEX ix_account_02 ON m_account (state, created_ms);
-- statement
CREATE TRIGGER guard_account_update BEFORE UPDATE ON m_account FOR EACH ROW
  WHEN (OLD.account_id IS NOT NEW.account_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_account'); END;
-- statement
CREATE TRIGGER guard_account_delete BEFORE DELETE ON m_account FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_account'); END;
-- statement
CREATE TABLE m_tenant (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  tenant_code TEXT NOT NULL CHECK (tenant_code NOT GLOB '*[^a-z0-9_-]*' AND length(tenant_code) BETWEEN 1 AND 64 AND instr(tenant_code, char(0))=0),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 256 AND instr(name, char(0))=0),
  auth_rev INTEGER NOT NULL DEFAULT 1 CHECK (auth_rev>0),
  state TEXT NOT NULL DEFAULT 'setup' CHECK (state IN ('setup', 'active', 'frozen', 'closed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id),
  CHECK (tenant_code=lower(trim(tenant_code))),
  CONSTRAINT uq_tenant_01 UNIQUE (tenant_code)
) STRICT;
-- statement
CREATE INDEX ix_tenant_02 ON m_tenant (state, created_ms);
-- statement
CREATE TRIGGER guard_tenant_update BEFORE UPDATE ON m_tenant FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.tenant_code IS NOT NEW.tenant_code)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_tenant'); END;
-- statement
CREATE TRIGGER guard_tenant_delete BEFORE DELETE ON m_tenant FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_tenant'); END;
-- statement
CREATE TABLE m_member (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  account_id TEXT CHECK (length(account_id) BETWEEN 1 AND 96 AND instr(account_id, char(0))=0),
  profile_ref TEXT NOT NULL CHECK (length(profile_ref) BETWEEN 1 AND 256 AND length(CAST(profile_ref AS BLOB))<=512 AND instr(profile_ref, char(0))=0),
  employment_rev INTEGER NOT NULL DEFAULT 1 CHECK (employment_rev>0),
  stop_rev INTEGER NOT NULL DEFAULT 0 CHECK (stop_rev>=0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'active', 'disabled', 'left')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, member_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (account_id) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR account_id IS NOT NULL)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_member_01 ON m_member (tenant_id, account_id) WHERE account_id IS NOT NULL;
-- statement
CREATE INDEX ix_member_02 ON m_member (tenant_id, state, changed_ms);
-- statement
CREATE INDEX ix_member_03 ON m_member (account_id);
-- statement
CREATE TRIGGER guard_member_update BEFORE UPDATE ON m_member FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.member_id IS NOT NEW.member_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_member'); END;
-- statement
CREATE TRIGGER guard_member_delete BEFORE DELETE ON m_member FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_member'); END;
-- statement
CREATE TABLE m_team (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  team_code TEXT NOT NULL CHECK (length(team_code) BETWEEN 1 AND 64 AND instr(team_code, char(0))=0),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 256 AND instr(name, char(0))=0),
  auth_rev INTEGER NOT NULL DEFAULT 1 CHECK (auth_rev>0),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'frozen', 'closed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_team_01 UNIQUE (tenant_id, team_code)
) STRICT;
-- statement
CREATE INDEX ix_team_02 ON m_team (tenant_id, state, name);
-- statement
CREATE TRIGGER guard_team_update BEFORE UPDATE ON m_team FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.team_code IS NOT NEW.team_code)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_team'); END;
-- statement
CREATE TRIGGER guard_team_delete BEFORE DELETE ON m_team FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_team'); END;
-- statement
CREATE TABLE m_team_member (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  access_rev INTEGER NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'suspended', 'removed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_team_member_01 ON m_team_member (tenant_id, team_id, state, changed_ms);
-- statement
CREATE INDEX ix_team_member_02 ON m_team_member (tenant_id, member_id, state);
-- statement
CREATE TABLE m_principal (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96 AND instr(principal_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('member', 'staff', 'app', 'system')),
  member_id TEXT CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  subject_key TEXT NOT NULL CHECK (length(subject_key) BETWEEN 1 AND 96 AND instr(subject_key, char(0))=0),
  access_rev INTEGER NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state TEXT NOT NULL CHECK (state IN ('active', 'blocked', 'retired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, principal_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='member' AND member_id IS NOT NULL AND subject_key=member_id) OR (kind<>'member' AND member_id IS NULL))),
  CONSTRAINT uq_principal_01 UNIQUE (tenant_id, team_id, kind, subject_key),
  CONSTRAINT uq_principal_02 UNIQUE (tenant_id, team_id, principal_id, kind)
) STRICT;
-- statement
CREATE INDEX ix_principal_03 ON m_principal (tenant_id, team_id, member_id);
-- statement
CREATE TRIGGER guard_principal_update BEFORE UPDATE ON m_principal FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.principal_id IS NOT NEW.principal_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_principal'); END;
-- statement
CREATE TRIGGER guard_principal_delete BEFORE DELETE ON m_principal FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_principal'); END;
-- statement
CREATE TABLE m_platform_content (
  content_id TEXT NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96 AND instr(content_id, char(0))=0),
  schema_code TEXT NOT NULL CHECK (length(schema_code) BETWEEN 1 AND 64 AND instr(schema_code, char(0))=0),
  format_no INTEGER NOT NULL DEFAULT 1 CHECK (format_no>0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  size_bytes INTEGER NOT NULL CHECK (size_bytes>=0),
  key_ref TEXT NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND length(CAST(key_ref AS BLOB))<=512 AND instr(key_ref, char(0))=0),
  cipher_body BLOB CHECK (length(cipher_body) BETWEEN 1 AND 262144),
  object_ref TEXT CHECK (length(object_ref) BETWEEN 1 AND 256 AND length(CAST(object_ref AS BLOB))<=512 AND instr(object_ref, char(0))=0),
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'blocked', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (content_id),
  CHECK (((state='erased' AND cipher_body IS NULL AND object_ref IS NULL) OR (state<>'erased' AND ((cipher_body IS NOT NULL AND object_ref IS NULL) OR (cipher_body IS NULL AND object_ref IS NOT NULL)))))
) STRICT;
-- statement
CREATE INDEX ix_platform_content_01 ON m_platform_content (schema_code, digest);
-- statement
CREATE TRIGGER guard_platform_content_update BEFORE UPDATE ON m_platform_content FOR EACH ROW
  WHEN (OLD.content_id IS NOT NEW.content_id OR OLD.schema_code IS NOT NEW.schema_code OR OLD.format_no IS NOT NEW.format_no OR OLD.digest IS NOT NEW.digest OR OLD.size_bytes IS NOT NEW.size_bytes)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_platform_content'); END;
-- statement
CREATE TABLE m_tenant_content (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  content_id TEXT NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96 AND instr(content_id, char(0))=0),
  schema_code TEXT NOT NULL CHECK (length(schema_code) BETWEEN 1 AND 64 AND instr(schema_code, char(0))=0),
  format_no INTEGER NOT NULL DEFAULT 1 CHECK (format_no>0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  size_bytes INTEGER NOT NULL CHECK (size_bytes>=0),
  key_ref TEXT NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND length(CAST(key_ref AS BLOB))<=512 AND instr(key_ref, char(0))=0),
  cipher_body BLOB CHECK (length(cipher_body) BETWEEN 1 AND 262144),
  object_ref TEXT CHECK (length(object_ref) BETWEEN 1 AND 256 AND length(CAST(object_ref AS BLOB))<=512 AND instr(object_ref, char(0))=0),
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'blocked', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, content_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((state='erased' AND cipher_body IS NULL AND object_ref IS NULL) OR (state<>'erased' AND ((cipher_body IS NOT NULL AND object_ref IS NULL) OR (cipher_body IS NULL AND object_ref IS NOT NULL)))))
) STRICT;
-- statement
CREATE INDEX ix_tenant_content_01 ON m_tenant_content (tenant_id, schema_code, digest);
-- statement
CREATE TRIGGER guard_tenant_content_update BEFORE UPDATE ON m_tenant_content FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.content_id IS NOT NEW.content_id OR OLD.schema_code IS NOT NEW.schema_code OR OLD.format_no IS NOT NEW.format_no OR OLD.digest IS NOT NEW.digest OR OLD.size_bytes IS NOT NEW.size_bytes)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_tenant_content'); END;
-- statement
CREATE TABLE m_content (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  content_id TEXT NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96 AND instr(content_id, char(0))=0),
  schema_code TEXT NOT NULL CHECK (length(schema_code) BETWEEN 1 AND 64 AND instr(schema_code, char(0))=0),
  format_no INTEGER NOT NULL DEFAULT 1 CHECK (format_no>0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  size_bytes INTEGER NOT NULL CHECK (size_bytes>=0),
  key_ref TEXT NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND length(CAST(key_ref AS BLOB))<=512 AND instr(key_ref, char(0))=0),
  cipher_body BLOB CHECK (length(cipher_body) BETWEEN 1 AND 262144),
  object_ref TEXT CHECK (length(object_ref) BETWEEN 1 AND 256 AND length(CAST(object_ref AS BLOB))<=512 AND instr(object_ref, char(0))=0),
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'blocked', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, content_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((state='erased' AND cipher_body IS NULL AND object_ref IS NULL) OR (state<>'erased' AND ((cipher_body IS NOT NULL AND object_ref IS NULL) OR (cipher_body IS NULL AND object_ref IS NOT NULL)))))
) STRICT;
-- statement
CREATE INDEX ix_content_01 ON m_content (tenant_id, team_id, schema_code, digest);
-- statement
CREATE INDEX ix_content_02 ON m_content (tenant_id, team_id, state, changed_ms);
-- statement
CREATE TRIGGER guard_content_update BEFORE UPDATE ON m_content FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.content_id IS NOT NEW.content_id OR OLD.schema_code IS NOT NEW.schema_code OR OLD.format_no IS NOT NEW.format_no OR OLD.digest IS NOT NEW.digest OR OLD.size_bytes IS NOT NEW.size_bytes)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_content'); END;
-- statement
CREATE TABLE m_directory_link (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  link_id TEXT NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  provider_code TEXT NOT NULL CHECK (length(provider_code) BETWEEN 1 AND 64 AND instr(provider_code, char(0))=0),
  endpoint_ref TEXT NOT NULL CHECK (length(endpoint_ref) BETWEEN 1 AND 256 AND length(CAST(endpoint_ref AS BLOB))<=512 AND instr(endpoint_ref, char(0))=0),
  secret_ref TEXT NOT NULL CHECK (length(secret_ref) BETWEEN 1 AND 256 AND length(CAST(secret_ref AS BLOB))<=512 AND instr(secret_ref, char(0))=0),
  config_rev INTEGER NOT NULL DEFAULT 1 CHECK (config_rev>0),
  plan TEXT NOT NULL CHECK (length(plan) BETWEEN 1 AND 96 AND instr(plan, char(0))=0),
  max_age_ms INTEGER NOT NULL CHECK (max_age_ms>0),
  due_ms INTEGER CHECK (due_ms>=0),
  cursor_ref TEXT CHECK (length(cursor_ref) BETWEEN 1 AND 256 AND length(CAST(cursor_ref AS BLOB))<=512 AND instr(cursor_ref, char(0))=0),
  snapshot_key TEXT CHECK (length(snapshot_key) BETWEEN 1 AND 192 AND length(CAST(snapshot_key AS BLOB))<=512 AND instr(snapshot_key, char(0))=0),
  applied_rule_rev INTEGER CHECK (applied_rule_rev>0),
  success_ms INTEGER CHECK (success_ms>=0),
  state TEXT NOT NULL DEFAULT 'test' CHECK (state IN ('test', 'authority', 'retired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, link_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, plan) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_directory_link_01 ON m_directory_link (tenant_id, state) WHERE state='authority';
-- statement
CREATE INDEX ix_directory_link_02 ON m_directory_link (tenant_id, state, due_ms);
-- statement
CREATE INDEX ix_directory_link_03 ON m_directory_link (tenant_id, plan);
-- statement
CREATE TABLE m_sync_batch (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  link_id TEXT NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  trigger_key TEXT NOT NULL CHECK (length(trigger_key) BETWEEN 1 AND 96 AND instr(trigger_key, char(0))=0),
  mode TEXT NOT NULL CHECK (mode IN ('full', 'delta')),
  config_rev INTEGER NOT NULL CHECK (config_rev>0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  stop_floor INTEGER NOT NULL CHECK (stop_floor>=0),
  snapshot_key TEXT NOT NULL CHECK (length(snapshot_key) BETWEEN 1 AND 192 AND length(CAST(snapshot_key AS BLOB))<=512 AND instr(snapshot_key, char(0))=0),
  page_count INTEGER CHECK (page_count>=0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  preview_hash TEXT CHECK (length(preview_hash)=64 AND preview_hash NOT GLOB '*[^0-9a-f]*'),
  proposal TEXT CHECK (length(proposal) BETWEEN 1 AND 96 AND instr(proposal, char(0))=0),
  approved_by TEXT CHECK (length(approved_by) BETWEEN 1 AND 96 AND instr(approved_by, char(0))=0),
  approval_ref TEXT CHECK (length(approval_ref) BETWEEN 1 AND 256 AND length(CAST(approval_ref AS BLOB))<=512 AND instr(approval_ref, char(0))=0),
  next_cursor TEXT CHECK (length(next_cursor) BETWEEN 1 AND 256 AND length(CAST(next_cursor AS BLOB))<=512 AND instr(next_cursor, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('loading', 'preview', 'approved', 'applying', 'applied', 'blocked', 'aborted')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, batch_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, approved_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, proposal) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('approved','applying','applied') OR (approval_ref IS NOT NULL AND preview_hash IS NOT NULL AND page_count IS NOT NULL)),
  CONSTRAINT uq_sync_batch_01 UNIQUE (tenant_id, link_id, batch_id),
  CONSTRAINT uq_sync_batch_02 UNIQUE (tenant_id, link_id, trigger_key)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_sync_batch_03 ON m_sync_batch (tenant_id, link_id) WHERE state IN ('loading','preview','approved','applying');
-- statement
CREATE INDEX ix_sync_batch_04 ON m_sync_batch (tenant_id, state, changed_ms);
-- statement
CREATE INDEX ix_sync_batch_05 ON m_sync_batch (tenant_id, approved_by);
-- statement
CREATE INDEX ix_sync_batch_06 ON m_sync_batch (tenant_id, proposal);
-- statement
CREATE TABLE m_sync_page (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  page_no INTEGER NOT NULL CHECK (page_no>0),
  page_key TEXT NOT NULL CHECK (length(page_key) BETWEEN 1 AND 192 AND length(CAST(page_key AS BLOB))<=512 AND instr(page_key, char(0))=0),
  payload TEXT NOT NULL CHECK (length(payload) BETWEEN 1 AND 96 AND instr(payload, char(0))=0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, batch_id, page_no),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES m_sync_batch (tenant_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payload) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_sync_page_01 UNIQUE (tenant_id, batch_id, page_key)
) STRICT;
-- statement
CREATE INDEX ix_sync_page_02 ON m_sync_page (tenant_id, payload);
-- statement
CREATE TRIGGER guard_sync_page_update BEFORE UPDATE ON m_sync_page FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_sync_page'); END;
-- statement
CREATE TABLE m_directory_object (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  object_id TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 96 AND instr(object_id, char(0))=0),
  link_id TEXT NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('org', 'group', 'person')),
  external_id TEXT NOT NULL CHECK (length(external_id) BETWEEN 1 AND 192 AND length(CAST(external_id AS BLOB))<=512 AND instr(external_id, char(0))=0),
  member_id TEXT CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  candidate_ref TEXT CHECK (length(candidate_ref) BETWEEN 1 AND 256 AND length(CAST(candidate_ref AS BLOB))<=512 AND instr(candidate_ref, char(0))=0),
  source_ver TEXT NOT NULL CHECK (length(source_ver) BETWEEN 1 AND 192 AND length(CAST(source_ver AS BLOB))<=512 AND instr(source_ver, char(0))=0),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'matched', 'conflict', 'inactive')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, object_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, batch_id) REFERENCES m_sync_batch (tenant_id, link_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (kind='person' OR member_id IS NULL),
  CONSTRAINT uq_directory_object_01 UNIQUE (tenant_id, link_id, kind, external_id),
  CONSTRAINT uq_directory_object_03 UNIQUE (tenant_id, link_id, object_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_directory_object_02 ON m_directory_object (tenant_id, link_id, member_id) WHERE member_id IS NOT NULL;
-- statement
CREATE INDEX ix_directory_object_04 ON m_directory_object (tenant_id, state, changed_ms);
-- statement
CREATE INDEX ix_directory_object_05 ON m_directory_object (tenant_id, member_id);
-- statement
CREATE TABLE m_directory_edge (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  link_id TEXT NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  from_id TEXT NOT NULL CHECK (length(from_id) BETWEEN 1 AND 96 AND instr(from_id, char(0))=0),
  relation TEXT NOT NULL CHECK (relation IN ('parent', 'department', 'group')),
  to_id TEXT NOT NULL CHECK (length(to_id) BETWEEN 1 AND 96 AND instr(to_id, char(0))=0),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, link_id, from_id, relation, to_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, from_id) REFERENCES m_directory_object (tenant_id, link_id, object_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, to_id) REFERENCES m_directory_object (tenant_id, link_id, object_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, batch_id) REFERENCES m_sync_batch (tenant_id, link_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (from_id<>to_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_directory_edge_01 ON m_directory_edge (tenant_id, link_id, from_id) WHERE relation='parent' AND enabled=1;
-- statement
CREATE INDEX ix_directory_edge_02 ON m_directory_edge (tenant_id, link_id, to_id, relation, enabled);
-- statement
CREATE TABLE m_membership_barrier (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  stop_rev INTEGER NOT NULL CHECK (stop_rev>0),
  link_id TEXT CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  source_ver TEXT CHECK (length(source_ver) BETWEEN 1 AND 192 AND length(CAST(source_ver AS BLOB))<=512 AND instr(source_ver, char(0))=0),
  decision TEXT NOT NULL CHECK (decision IN ('disable', 'reinstate')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  reviewed_by TEXT CHECK (length(reviewed_by) BETWEEN 1 AND 96 AND instr(reviewed_by, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, member_id, stop_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (decision<>'reinstate' OR reviewed_by IS NOT NULL)
) STRICT;
-- statement
CREATE INDEX ix_membership_barrier_01 ON m_membership_barrier (tenant_id, link_id, created_ms);
-- statement
CREATE INDEX ix_membership_barrier_02 ON m_membership_barrier (tenant_id, reviewed_by);
-- statement
CREATE TRIGGER guard_membership_barrier_update BEFORE UPDATE ON m_membership_barrier FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_membership_barrier'); END;
-- statement
CREATE TRIGGER guard_membership_barrier_delete BEFORE DELETE ON m_membership_barrier FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_membership_barrier'); END;
-- statement
CREATE TABLE m_connection (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  connection_id TEXT NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 64 AND instr(code, char(0))=0),
  purpose TEXT NOT NULL CHECK (purpose IN ('responses', 'chat', 'mcp', 'business', 'knowledge', 'index', 'a2a', 'notify', 'model')),
  subject_hash TEXT NOT NULL CHECK (length(subject_hash)=64 AND subject_hash NOT GLOB '*[^0-9a-f]*'),
  access_rev INTEGER NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state TEXT NOT NULL CHECK (state IN ('draft', 'active', 'blocked', 'retired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, connection_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_connection_01 UNIQUE (tenant_id, code)
) STRICT;
-- statement
CREATE INDEX ix_connection_02 ON m_connection (tenant_id, purpose, state);
-- statement
CREATE TABLE m_connection_version (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  connection_id TEXT NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER NOT NULL CHECK (conn_rev>0),
  endpoint_ref TEXT NOT NULL CHECK (length(endpoint_ref) BETWEEN 1 AND 256 AND length(CAST(endpoint_ref AS BLOB))<=512 AND instr(endpoint_ref, char(0))=0),
  secret_ref TEXT CHECK (length(secret_ref) BETWEEN 1 AND 256 AND length(CAST(secret_ref AS BLOB))<=512 AND instr(secret_ref, char(0))=0),
  auth_mode TEXT NOT NULL CHECK (length(auth_mode) BETWEEN 1 AND 64 AND instr(auth_mode, char(0))=0),
  settings TEXT NOT NULL CHECK (length(settings) BETWEEN 1 AND 96 AND instr(settings, char(0))=0),
  receiver_key TEXT NOT NULL CHECK (length(receiver_key)=64 AND receiver_key NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, connection_id, conn_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id) REFERENCES m_connection (tenant_id, connection_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, settings) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_connection_version_01 ON m_connection_version (tenant_id, receiver_key, created_ms);
-- statement
CREATE INDEX ix_connection_version_02 ON m_connection_version (tenant_id, settings);
-- statement
CREATE TRIGGER guard_connection_version_update BEFORE UPDATE ON m_connection_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_connection_version'); END;
-- statement
CREATE TABLE m_kb_package (
  backend TEXT NOT NULL CHECK (backend IN ('java', 'nest')),
  product TEXT NOT NULL CHECK (length(product) BETWEEN 1 AND 64 AND instr(product, char(0))=0),
  package_ver TEXT NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64 AND instr(package_ver, char(0))=0),
  contract_ver TEXT NOT NULL CHECK (length(contract_ver) BETWEEN 1 AND 64 AND instr(contract_ver, char(0))=0),
  capabilities TEXT NOT NULL CHECK (length(capabilities) BETWEEN 1 AND 96 AND instr(capabilities, char(0))=0),
  build_hash TEXT NOT NULL CHECK (length(build_hash)=64 AND build_hash NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL CHECK (state IN ('installed', 'enabled', 'disabled', 'retired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (backend, product, package_ver),
  FOREIGN KEY (capabilities) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_kb_package_01 ON m_kb_package (backend, product) WHERE state='enabled';
-- statement
CREATE INDEX ix_kb_package_02 ON m_kb_package (capabilities);
-- statement
CREATE TABLE m_kb_binding (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  binding_id TEXT NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96 AND instr(binding_id, char(0))=0),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96 AND instr(request_id, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  product TEXT NOT NULL CHECK (length(product) BETWEEN 1 AND 64 AND instr(product, char(0))=0),
  mode TEXT NOT NULL CHECK (mode IN ('managed', 'direct', 'api')),
  owner_team TEXT NOT NULL CHECK (length(owner_team) BETWEEN 1 AND 96 AND instr(owner_team, char(0))=0),
  origin_hash TEXT NOT NULL CHECK (length(origin_hash)=64 AND origin_hash NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, owner_team) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_kb_binding_01 UNIQUE (tenant_id, binding_id),
  CONSTRAINT uq_kb_binding_02 UNIQUE (origin_hash)
) STRICT;
-- statement
CREATE INDEX ix_kb_binding_03 ON m_kb_binding (tenant_id, owner_team);
-- statement
CREATE TRIGGER guard_kb_binding_update BEFORE UPDATE ON m_kb_binding FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_binding'); END;
-- statement
CREATE TRIGGER guard_kb_binding_delete BEFORE DELETE ON m_kb_binding FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_binding'); END;
-- statement
CREATE TABLE m_kb_scope (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  binding_id TEXT NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96 AND instr(binding_id, char(0))=0),
  scope_kind TEXT NOT NULL CHECK (length(scope_kind) BETWEEN 1 AND 64 AND instr(scope_kind, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, scope_hash),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_kb_scope_01 UNIQUE (scope_hash)
) STRICT;
-- statement
CREATE INDEX ix_kb_scope_02 ON m_kb_scope (tenant_id, binding_id);
-- statement
CREATE TRIGGER guard_kb_scope_update BEFORE UPDATE ON m_kb_scope FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_scope'); END;
-- statement
CREATE TRIGGER guard_kb_scope_delete BEFORE DELETE ON m_kb_scope FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_scope'); END;
-- statement
CREATE TABLE m_kb_access (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  binding_id TEXT NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96 AND instr(binding_id, char(0))=0),
  connection_id TEXT CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER CHECK (conn_rev>0),
  backend TEXT NOT NULL CHECK (backend IN ('java', 'nest')),
  product TEXT NOT NULL CHECK (length(product) BETWEEN 1 AND 64 AND instr(product, char(0))=0),
  package_ver TEXT NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64 AND instr(package_ver, char(0))=0),
  route TEXT NOT NULL CHECK (route IN ('local', 'managed_index', 'direct', 'api')),
  access_level TEXT NOT NULL CHECK (access_level IN ('document', 'whole')),
  scope_rev INTEGER NOT NULL DEFAULT 1 CHECK (scope_rev>0),
  guarantee_ref TEXT CHECK (length(guarantee_ref) BETWEEN 1 AND 256 AND length(CAST(guarantee_ref AS BLOB))<=512 AND instr(guarantee_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('ready', 'offline', 'blocked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, binding_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (backend, product, package_ver) REFERENCES m_kb_package (backend, product, package_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((route='local' AND connection_id IS NULL AND conn_rev IS NULL) OR (route<>'local' AND connection_id IS NOT NULL AND conn_rev IS NOT NULL))),
  CHECK (access_level<>'whole' OR state<>'ready' OR guarantee_ref IS NOT NULL)
) STRICT;
-- statement
CREATE INDEX ix_kb_access_01 ON m_kb_access (tenant_id, state, changed_ms);
-- statement
CREATE INDEX ix_kb_access_02 ON m_kb_access (tenant_id, connection_id, conn_rev);
-- statement
CREATE INDEX ix_kb_access_03 ON m_kb_access (backend, product, package_ver);
-- statement
CREATE TRIGGER guard_kb_access_update BEFORE UPDATE ON m_kb_access FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.binding_id IS NOT NEW.binding_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_access'); END;
-- statement
CREATE TABLE m_kb_folder (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  folder_id TEXT NOT NULL CHECK (length(folder_id) BETWEEN 1 AND 96 AND instr(folder_id, char(0))=0),
  binding_id TEXT NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96 AND instr(binding_id, char(0))=0),
  parent_id TEXT CHECK (length(parent_id) BETWEEN 1 AND 96 AND instr(parent_id, char(0))=0),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60 AND instr(name, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, folder_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES m_kb_folder (tenant_id, folder_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (parent_id IS NULL OR parent_id<>folder_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_kb_folder_01 ON m_kb_folder (tenant_id, parent_id, name) WHERE parent_id IS NOT NULL;
-- statement
CREATE UNIQUE INDEX uq_kb_folder_02 ON m_kb_folder (tenant_id, name) WHERE parent_id IS NULL;
-- statement
CREATE INDEX ix_kb_folder_03 ON m_kb_folder (tenant_id, binding_id);
-- statement
CREATE INDEX ix_kb_folder_04 ON m_kb_folder (tenant_id, parent_id);
-- statement
CREATE TABLE m_document (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  doc_id TEXT NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96 AND instr(doc_id, char(0))=0),
  binding_id TEXT NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96 AND instr(binding_id, char(0))=0),
  folder_id TEXT CHECK (length(folder_id) BETWEEN 1 AND 96 AND instr(folder_id, char(0))=0),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND instr(name, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('draft', 'active', 'disabled', 'archived', 'trash', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, doc_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, folder_id) REFERENCES m_kb_folder (tenant_id, folder_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_document_01 ON m_document (tenant_id, name) WHERE state<>'erased';
-- statement
CREATE INDEX ix_document_02 ON m_document (tenant_id, folder_id, state);
-- statement
CREATE INDEX ix_document_03 ON m_document (tenant_id, binding_id);
-- statement
CREATE TABLE m_document_version (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  doc_id TEXT NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96 AND instr(doc_id, char(0))=0),
  doc_ver INTEGER NOT NULL CHECK (doc_ver>0),
  editor TEXT NOT NULL CHECK (length(editor) BETWEEN 1 AND 96 AND instr(editor, char(0))=0),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 96 AND instr(body, char(0))=0),
  original_id TEXT CHECK (length(original_id) BETWEEN 1 AND 96 AND instr(original_id, char(0))=0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  segment_count INTEGER NOT NULL CHECK (segment_count>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, doc_id, doc_ver),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id) REFERENCES m_document (tenant_id, doc_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, editor) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, original_id) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, body) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_document_version_01 ON m_document_version (tenant_id, digest, created_ms);
-- statement
CREATE INDEX ix_document_version_02 ON m_document_version (tenant_id, editor);
-- statement
CREATE INDEX ix_document_version_03 ON m_document_version (tenant_id, original_id);
-- statement
CREATE INDEX ix_document_version_04 ON m_document_version (tenant_id, body);
-- statement
CREATE TRIGGER guard_document_version_update BEFORE UPDATE ON m_document_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_document_version'); END;
-- statement
CREATE TABLE m_knowledge_grant (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  grant_id TEXT NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96 AND instr(grant_id, char(0))=0),
  binding_id TEXT NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96 AND instr(binding_id, char(0))=0),
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96 AND instr(principal_id, char(0))=0),
  level_code TEXT NOT NULL CHECK (level_code IN ('whole', 'document')),
  doc_id TEXT CHECK (length(doc_id) BETWEEN 1 AND 96 AND instr(doc_id, char(0))=0),
  scope_rev INTEGER NOT NULL CHECK (scope_rev>0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  expires_ms INTEGER CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('active', 'suspended', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, grant_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, principal_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id) REFERENCES m_document (tenant_id, doc_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((level_code='whole' AND doc_id IS NULL) OR (level_code='document' AND doc_id IS NOT NULL)))
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_knowledge_grant_01 ON m_knowledge_grant (tenant_id, team_id, principal_id, doc_id) WHERE level_code='document' AND state='active';
-- statement
CREATE UNIQUE INDEX uq_knowledge_grant_02 ON m_knowledge_grant (tenant_id, team_id, principal_id) WHERE level_code='whole' AND state='active';
-- statement
CREATE INDEX ix_knowledge_grant_03 ON m_knowledge_grant (tenant_id, team_id, binding_id, state);
-- statement
CREATE INDEX ix_knowledge_grant_04 ON m_knowledge_grant (tenant_id, team_id, principal_id);
-- statement
CREATE INDEX ix_knowledge_grant_05 ON m_knowledge_grant (tenant_id, binding_id);
-- statement
CREATE INDEX ix_knowledge_grant_06 ON m_knowledge_grant (tenant_id, doc_id);
-- statement
CREATE TABLE m_sandbox_template (
  template_id TEXT NOT NULL CHECK (length(template_id) BETWEEN 1 AND 96 AND instr(template_id, char(0))=0),
  template_ver TEXT NOT NULL CHECK (length(template_ver) BETWEEN 1 AND 64 AND instr(template_ver, char(0))=0),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 64 AND instr(provider, char(0))=0),
  region TEXT NOT NULL CHECK (length(region) BETWEEN 1 AND 64 AND instr(region, char(0))=0),
  account_scope TEXT NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96 AND instr(account_scope, char(0))=0),
  provider_template TEXT NOT NULL CHECK (length(provider_template) BETWEEN 1 AND 192 AND length(CAST(provider_template AS BLOB))<=512 AND instr(provider_template, char(0))=0),
  image_digest TEXT NOT NULL CHECK (length(image_digest)=64 AND image_digest NOT GLOB '*[^0-9a-f]*'),
  startup TEXT NOT NULL CHECK (length(startup) BETWEEN 1 AND 96 AND instr(startup, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (template_id, template_ver),
  FOREIGN KEY (startup) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_sandbox_template_01 UNIQUE (provider, account_scope, region, provider_template, template_ver)
) STRICT;
-- statement
CREATE INDEX ix_sandbox_template_02 ON m_sandbox_template (startup);
-- statement
CREATE TRIGGER guard_sandbox_template_update BEFORE UPDATE ON m_sandbox_template FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_sandbox_template'); END;
-- statement
CREATE TABLE m_runtime_suite (
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  template_id TEXT NOT NULL CHECK (length(template_id) BETWEEN 1 AND 96 AND instr(template_id, char(0))=0),
  template_ver TEXT NOT NULL CHECK (length(template_ver) BETWEEN 1 AND 64 AND instr(template_ver, char(0))=0),
  adapter_code TEXT NOT NULL CHECK (length(adapter_code) BETWEEN 1 AND 64 AND instr(adapter_code, char(0))=0),
  adapter_ver TEXT NOT NULL CHECK (length(adapter_ver) BETWEEN 1 AND 64 AND instr(adapter_ver, char(0))=0),
  channel_code TEXT NOT NULL CHECK (length(channel_code) BETWEEN 1 AND 64 AND instr(channel_code, char(0))=0),
  channel_ver TEXT NOT NULL CHECK (length(channel_ver) BETWEEN 1 AND 64 AND instr(channel_ver, char(0))=0),
  harness_code TEXT NOT NULL CHECK (length(harness_code) BETWEEN 1 AND 64 AND instr(harness_code, char(0))=0),
  harness_ver TEXT NOT NULL CHECK (length(harness_ver) BETWEEN 1 AND 64 AND instr(harness_ver, char(0))=0),
  protocol_ver TEXT NOT NULL CHECK (length(protocol_ver) BETWEEN 1 AND 64 AND instr(protocol_ver, char(0))=0),
  storage_mode TEXT NOT NULL CHECK (storage_mode IN ('volume', 'copy')),
  recovery_ver TEXT NOT NULL CHECK (length(recovery_ver) BETWEEN 1 AND 64 AND instr(recovery_ver, char(0))=0),
  declaration_hash TEXT NOT NULL CHECK (length(declaration_hash)=64 AND declaration_hash NOT GLOB '*[^0-9a-f]*'),
  suite_hash TEXT NOT NULL CHECK (length(suite_hash)=64 AND suite_hash NOT GLOB '*[^0-9a-f]*'),
  signed_spec TEXT NOT NULL CHECK (length(signed_spec) BETWEEN 1 AND 96 AND instr(signed_spec, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (suite_id, suite_ver),
  FOREIGN KEY (template_id, template_ver) REFERENCES m_sandbox_template (template_id, template_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (signed_spec) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_runtime_suite_01 ON m_runtime_suite (harness_code, template_id, suite_ver);
-- statement
CREATE INDEX ix_runtime_suite_02 ON m_runtime_suite (suite_hash);
-- statement
CREATE INDEX ix_runtime_suite_03 ON m_runtime_suite (template_id, template_ver);
-- statement
CREATE INDEX ix_runtime_suite_04 ON m_runtime_suite (signed_spec);
-- statement
CREATE TRIGGER guard_runtime_suite_update BEFORE UPDATE ON m_runtime_suite FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_runtime_suite'); END;
-- statement
CREATE TABLE m_suite_check (
  check_id TEXT NOT NULL CHECK (length(check_id) BETWEEN 1 AND 96 AND instr(check_id, char(0))=0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  backend TEXT NOT NULL CHECK (backend IN ('java', 'nest')),
  backend_build TEXT NOT NULL CHECK (length(backend_build) BETWEEN 1 AND 192 AND length(CAST(backend_build AS BLOB))<=512 AND instr(backend_build, char(0))=0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  policy_ok INTEGER NOT NULL CHECK (policy_ok IN (0,1)),
  allocation_ok INTEGER NOT NULL CHECK (allocation_ok IN (0,1)),
  hello_ok INTEGER NOT NULL CHECK (hello_ok IN (0,1)),
  execution_ok INTEGER NOT NULL CHECK (execution_ok IN (0,1)),
  cleanup_ok INTEGER NOT NULL CHECK (cleanup_ok IN (0,1)),
  recovery TEXT NOT NULL CHECK (recovery IN ('unverified', 'pass', 'fail')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (check_id),
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_suite_check_01 UNIQUE (suite_id, suite_ver, check_id)
) STRICT;
-- statement
CREATE INDEX ix_suite_check_02 ON m_suite_check (suite_id, suite_ver, backend, scope_hash, created_ms);
-- statement
CREATE TRIGGER guard_suite_check_update BEFORE UPDATE ON m_suite_check FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_suite_check'); END;
-- statement
CREATE TABLE m_suite_release (
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  release_no INTEGER NOT NULL CHECK (release_no>0),
  check_id TEXT NOT NULL CHECK (length(check_id) BETWEEN 1 AND 96 AND instr(check_id, char(0))=0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  action TEXT NOT NULL CHECK (action IN ('publish', 'retire', 'revoke')),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (suite_id, suite_ver, release_no),
  FOREIGN KEY (suite_id, suite_ver, check_id) REFERENCES m_suite_check (suite_id, suite_ver, check_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (actor) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_suite_release_01 ON m_suite_release (scope_hash, created_ms);
-- statement
CREATE INDEX ix_suite_release_02 ON m_suite_release (actor);
-- statement
CREATE TRIGGER guard_suite_release_update BEFORE UPDATE ON m_suite_release FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_suite_release'); END;
-- statement
CREATE TABLE m_allowed_suite (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  limits TEXT NOT NULL CHECK (length(limits) BETWEEN 1 AND 96 AND instr(limits, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'blocked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, suite_id, suite_ver),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, limits) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_allowed_suite_01 ON m_allowed_suite (tenant_id, state, changed_ms);
-- statement
CREATE INDEX ix_allowed_suite_02 ON m_allowed_suite (suite_id, suite_ver);
-- statement
CREATE INDEX ix_allowed_suite_03 ON m_allowed_suite (tenant_id, limits);
-- statement
CREATE TABLE m_environment (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  environment_id TEXT NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96 AND instr(environment_id, char(0))=0),
  env_ver INTEGER NOT NULL CHECK (env_ver>0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 256 AND instr(name, char(0))=0),
  step_limit INTEGER NOT NULL CHECK (step_limit>0),
  policy TEXT NOT NULL CHECK (length(policy) BETWEEN 1 AND 96 AND instr(policy, char(0))=0),
  policy_hash TEXT NOT NULL CHECK (length(policy_hash)=64 AND policy_hash NOT GLOB '*[^0-9a-f]*'),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, environment_id, env_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, suite_id, suite_ver) REFERENCES m_allowed_suite (tenant_id, suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_environment_01 UNIQUE (tenant_id, team_id, environment_id, env_ver, suite_id, suite_ver)
) STRICT;
-- statement
CREATE INDEX ix_environment_02 ON m_environment (tenant_id, team_id, suite_id, suite_ver, created_ms);
-- statement
CREATE INDEX ix_environment_03 ON m_environment (tenant_id, suite_id, suite_ver);
-- statement
CREATE INDEX ix_environment_04 ON m_environment (tenant_id, team_id, policy);
-- statement
CREATE TRIGGER guard_environment_update BEFORE UPDATE ON m_environment FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_environment'); END;
-- statement
CREATE TABLE m_environment_access (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  environment_id TEXT NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96 AND instr(environment_id, char(0))=0),
  env_ver INTEGER NOT NULL CHECK (env_ver>0),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  state TEXT NOT NULL CHECK (state IN ('available', 'retired', 'revoked')),
  auth_ref TEXT NOT NULL CHECK (length(auth_ref) BETWEEN 1 AND 256 AND length(CAST(auth_ref AS BLOB))<=512 AND instr(auth_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, environment_id, env_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, environment_id, env_ver) REFERENCES m_environment (tenant_id, team_id, environment_id, env_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (is_default=0 OR state='available')
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_environment_access_01 ON m_environment_access (tenant_id, team_id, is_default) WHERE is_default=1;
-- statement
CREATE INDEX ix_environment_access_02 ON m_environment_access (tenant_id, team_id, state, changed_ms);
-- statement
CREATE TABLE m_model_config (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  model_id TEXT NOT NULL CHECK (length(model_id) BETWEEN 1 AND 96 AND instr(model_id, char(0))=0),
  model_ver INTEGER NOT NULL CHECK (model_ver>0),
  provider_model TEXT NOT NULL CHECK (length(provider_model) BETWEEN 1 AND 192 AND length(CAST(provider_model AS BLOB))<=512 AND instr(provider_model, char(0))=0),
  connection_id TEXT CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER CHECK (conn_rev>0),
  mode TEXT NOT NULL CHECK (mode IN ('local', 'remote')),
  context_tokens INTEGER NOT NULL CHECK (context_tokens>0),
  config TEXT NOT NULL CHECK (length(config) BETWEEN 1 AND 96 AND instr(config, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, model_id, model_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, config) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((mode='local' AND connection_id IS NULL AND conn_rev IS NULL) OR (mode='remote' AND connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
) STRICT;
-- statement
CREATE INDEX ix_model_config_01 ON m_model_config (tenant_id, team_id, connection_id, conn_rev);
-- statement
CREATE INDEX ix_model_config_02 ON m_model_config (tenant_id, connection_id, conn_rev);
-- statement
CREATE INDEX ix_model_config_03 ON m_model_config (tenant_id, team_id, config);
-- statement
CREATE TRIGGER guard_model_config_update BEFORE UPDATE ON m_model_config FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_model_config'); END;
-- statement
CREATE TABLE m_agent (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_code TEXT NOT NULL CHECK (length(agent_code) BETWEEN 1 AND 64 AND instr(agent_code, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  release_rev INTEGER NOT NULL DEFAULT 1 CHECK (release_rev>0),
  check_rev INTEGER NOT NULL DEFAULT 1 CHECK (check_rev>0),
  state TEXT NOT NULL CHECK (state IN ('editing', 'live', 'offline', 'archived')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  dr_editor TEXT CHECK (length(dr_editor) BETWEEN 1 AND 96 AND instr(dr_editor, char(0))=0),
  dr_base_ver INTEGER CHECK (dr_base_ver>0),
  dr_name TEXT CHECK (length(dr_name) BETWEEN 1 AND 36 AND instr(dr_name, char(0))=0),
  dr_config TEXT CHECK (length(dr_config) BETWEEN 1 AND 96 AND instr(dr_config, char(0))=0),
  dr_draft_hash TEXT CHECK (length(dr_draft_hash)=64 AND dr_draft_hash NOT GLOB '*[^0-9a-f]*'),
  dr_created_ms INTEGER CHECK (dr_created_ms>=0),
  dr_rev INTEGER CHECK (dr_rev>0),
  dr_changed_ms INTEGER CHECK (dr_changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_agent_01 UNIQUE (tenant_id, team_id, agent_code),
  FOREIGN KEY (tenant_id, team_id, dr_editor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, dr_config) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((dr_editor IS NULL AND dr_base_ver IS NULL AND dr_name IS NULL AND dr_config IS NULL AND dr_draft_hash IS NULL AND dr_created_ms IS NULL AND dr_rev IS NULL AND dr_changed_ms IS NULL) OR (dr_editor IS NOT NULL AND dr_name IS NOT NULL AND dr_config IS NOT NULL AND dr_draft_hash IS NOT NULL AND dr_created_ms IS NOT NULL AND dr_rev IS NOT NULL AND dr_changed_ms IS NOT NULL))
) STRICT;
-- statement
CREATE INDEX ix_agent_02 ON m_agent (tenant_id, team_id, owner_id, state);
-- statement
CREATE TRIGGER guard_agent_update BEFORE UPDATE ON m_agent FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.agent_id IS NOT NEW.agent_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_agent'); END;
-- statement
CREATE TRIGGER guard_agent_delete BEFORE DELETE ON m_agent FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_agent'); END;
-- statement
CREATE INDEX ix_agent_03 ON m_agent(tenant_id,team_id,dr_config);
-- statement
CREATE INDEX ix_agent_04 ON m_agent(tenant_id,team_id,dr_editor);
-- statement
CREATE TABLE m_review_request (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  review_id TEXT NOT NULL CHECK (length(review_id) BETWEEN 1 AND 96 AND instr(review_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'pilot', 'rollback', 'rule', 'asset', 'transfer', 'site', 'staff')),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96 AND instr(target_id, char(0))=0),
  target_rev INTEGER NOT NULL CHECK (target_rev>0),
  basis_hash TEXT NOT NULL CHECK (length(basis_hash)=64 AND basis_hash NOT GLOB '*[^0-9a-f]*'),
  requester TEXT NOT NULL CHECK (length(requester) BETWEEN 1 AND 96 AND instr(requester, char(0))=0),
  reviewer TEXT CHECK (length(reviewer) BETWEEN 1 AND 96 AND instr(reviewer, char(0))=0),
  audience TEXT NOT NULL CHECK (length(audience) BETWEEN 1 AND 96 AND instr(audience, char(0))=0),
  decision_ref TEXT CHECK (length(decision_ref) BETWEEN 1 AND 256 AND length(CAST(decision_ref AS BLOB))<=512 AND instr(decision_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'withdrawn', 'invalid')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, review_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, requester) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, reviewer) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, audience) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (reviewer IS NULL OR reviewer<>requester),
  CHECK (state NOT IN ('approved','rejected') OR decision_ref IS NOT NULL)
) STRICT;
-- statement
CREATE INDEX ix_review_request_01 ON m_review_request (tenant_id, team_id, reviewer, state, created_ms);
-- statement
CREATE INDEX ix_review_request_02 ON m_review_request (tenant_id, team_id, kind, target_id, target_rev);
-- statement
CREATE INDEX ix_review_request_03 ON m_review_request (tenant_id, team_id, requester);
-- statement
CREATE INDEX ix_review_request_04 ON m_review_request (tenant_id, team_id, audience);
-- statement
CREATE TABLE m_agent_release (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  source_rev INTEGER NOT NULL CHECK (source_rev>0),
  copied_ver INTEGER CHECK (copied_ver>0),
  review_id TEXT CHECK (length(review_id) BETWEEN 1 AND 96 AND instr(review_id, char(0))=0),
  model_id TEXT NOT NULL CHECK (length(model_id) BETWEEN 1 AND 96 AND instr(model_id, char(0))=0),
  model_ver INTEGER NOT NULL CHECK (model_ver>0),
  environment_id TEXT NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96 AND instr(environment_id, char(0))=0),
  env_ver INTEGER NOT NULL CHECK (env_ver>0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  use_kb INTEGER NOT NULL DEFAULT 0 CHECK (use_kb IN (0,1)),
  spec TEXT NOT NULL CHECK (length(spec) BETWEEN 1 AND 96 AND instr(spec, char(0))=0),
  release_hash TEXT NOT NULL CHECK (length(release_hash)=64 AND release_hash NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id, agent_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, review_id) REFERENCES m_review_request (tenant_id, team_id, review_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, model_id, model_ver) REFERENCES m_model_config (tenant_id, team_id, model_id, model_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, environment_id, env_ver, suite_id, suite_ver) REFERENCES m_environment (tenant_id, team_id, environment_id, env_ver, suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (copied_ver IS NULL OR copied_ver<agent_ver),
  CONSTRAINT uq_agent_release_01 UNIQUE (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver)
) STRICT;
-- statement
CREATE INDEX ix_agent_release_02 ON m_agent_release (tenant_id, team_id, environment_id, env_ver, created_ms);
-- statement
CREATE INDEX ix_agent_release_03 ON m_agent_release (tenant_id, team_id, model_id, model_ver);
-- statement
CREATE INDEX ix_agent_release_04 ON m_agent_release (tenant_id, team_id, review_id);
-- statement
CREATE INDEX ix_agent_release_05 ON m_agent_release (tenant_id, team_id, spec);
-- statement
CREATE TRIGGER guard_agent_release_update BEFORE UPDATE ON m_agent_release FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_agent_release'); END;
-- statement
CREATE TABLE m_audit_event (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  event_id TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96 AND instr(event_id, char(0))=0),
  team_id TEXT CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  actor_key TEXT NOT NULL CHECK (length(actor_key) BETWEEN 1 AND 192 AND length(CAST(actor_key AS BLOB))<=512 AND instr(actor_key, char(0))=0),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96 AND instr(request_id, char(0))=0),
  action_code TEXT NOT NULL CHECK (length(action_code) BETWEEN 1 AND 64 AND instr(action_code, char(0))=0),
  target_kind TEXT NOT NULL CHECK (length(target_kind) BETWEEN 1 AND 64 AND instr(target_kind, char(0))=0),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  before_rev INTEGER CHECK (before_rev>=0),
  after_rev INTEGER CHECK (after_rev>=0),
  result TEXT NOT NULL CHECK (result IN ('allowed', 'denied', 'failed', 'unknown')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, event_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_audit_event_01 ON m_audit_event (tenant_id, team_id, target_kind, target_key, created_ms);
-- statement
CREATE INDEX ix_audit_event_02 ON m_audit_event (tenant_id, request_id);
-- statement
CREATE TRIGGER guard_audit_event_update BEFORE UPDATE ON m_audit_event FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_audit_event'); END;
-- statement
CREATE TABLE m_conversation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  channel TEXT NOT NULL CHECK (length(channel) BETWEEN 1 AND 64 AND instr(channel, char(0))=0),
  title_id TEXT CHECK (length(title_id) BETWEEN 1 AND 96 AND instr(title_id, char(0))=0),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order>=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  binding_hash TEXT NOT NULL CHECK (length(binding_hash)=64 AND binding_hash NOT GLOB '*[^0-9a-f]*'),
  current_round INTEGER NOT NULL DEFAULT 0 CHECK (current_round>=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'readonly', 'archived')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, session_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, title_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (current_round<=100),
  CONSTRAINT uq_conversation_01 UNIQUE (tenant_id, team_id, session_id, agent_id, agent_ver)
) STRICT;
-- statement
CREATE INDEX ix_conversation_02 ON m_conversation (tenant_id, team_id, owner_id, state, pinned, sort_order, changed_ms);
-- statement
CREATE INDEX ix_conversation_03 ON m_conversation (tenant_id, team_id, agent_id, agent_ver);
-- statement
CREATE INDEX ix_conversation_04 ON m_conversation (tenant_id, team_id, title_id);
-- statement
CREATE TRIGGER guard_conversation_update BEFORE UPDATE ON m_conversation FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.session_id IS NOT NEW.session_id OR OLD.owner_id IS NOT NEW.owner_id OR OLD.channel IS NOT NEW.channel OR OLD.agent_id IS NOT NEW.agent_id OR OLD.agent_ver IS NOT NEW.agent_ver OR OLD.binding_hash IS NOT NEW.binding_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_conversation'); END;
-- statement
CREATE TABLE m_session_binding (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  path_id TEXT NOT NULL CHECK (length(path_id) BETWEEN 1 AND 96 AND instr(path_id, char(0))=0),
  parent_path TEXT CHECK (length(parent_path) BETWEEN 1 AND 96 AND instr(parent_path, char(0))=0),
  link_id TEXT CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  environment_id TEXT NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96 AND instr(environment_id, char(0))=0),
  env_ver INTEGER NOT NULL CHECK (env_ver>0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  declaration_hash TEXT NOT NULL CHECK (length(declaration_hash)=64 AND declaration_hash NOT GLOB '*[^0-9a-f]*'),
  suite_hash TEXT NOT NULL CHECK (length(suite_hash)=64 AND suite_hash NOT GLOB '*[^0-9a-f]*'),
  auth_rev INTEGER NOT NULL CHECK (auth_rev>0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, session_id, path_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id) REFERENCES m_conversation (tenant_id, team_id, session_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, parent_path) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((parent_path IS NULL AND link_id IS NULL AND path_id='root') OR (parent_path IS NOT NULL AND link_id IS NOT NULL AND path_id<>parent_path AND path_id<>'root'))),
  CONSTRAINT uq_session_binding_03 UNIQUE (tenant_id, team_id, session_id, path_id, agent_id, agent_ver)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_session_binding_01 ON m_session_binding (tenant_id, team_id, session_id) WHERE parent_path IS NULL;
-- statement
CREATE UNIQUE INDEX uq_session_binding_02 ON m_session_binding (tenant_id, team_id, session_id, parent_path, link_id) WHERE parent_path IS NOT NULL;
-- statement
CREATE INDEX ix_session_binding_04 ON m_session_binding (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver);
-- statement
CREATE TRIGGER guard_session_binding_update BEFORE UPDATE ON m_session_binding FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_session_binding'); END;
-- statement
CREATE TABLE m_job (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  round_no INTEGER NOT NULL CHECK (round_no>0),
  entry_path TEXT NOT NULL DEFAULT 'root' CHECK (length(entry_path) BETWEEN 1 AND 96 AND instr(entry_path, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  current_attempt INTEGER NOT NULL DEFAULT 1 CHECK (current_attempt>0),
  next_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_seq>0),
  auth_rev INTEGER NOT NULL CHECK (auth_rev>0),
  context_set TEXT NOT NULL CHECK (length(context_set) BETWEEN 1 AND 96 AND instr(context_set, char(0))=0),
  closed_ms INTEGER CHECK (closed_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, agent_id, agent_ver) REFERENCES m_conversation (tenant_id, team_id, session_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, entry_path, agent_id, agent_ver) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, context_set) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (entry_path='root' AND round_no<=100),
  CONSTRAINT uq_job_01 UNIQUE (tenant_id, team_id, session_id, round_no),
  CONSTRAINT uq_job_03 UNIQUE (tenant_id, team_id, session_id, job_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_job_02 ON m_job (tenant_id, team_id, session_id) WHERE closed_ms IS NULL;
-- statement
CREATE INDEX ix_job_04 ON m_job (tenant_id, team_id, agent_id, created_ms);
-- statement
CREATE INDEX ix_job_05 ON m_job (tenant_id, team_id, context_set);
-- statement
CREATE TRIGGER guard_job_update BEFORE UPDATE ON m_job FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.job_id IS NOT NEW.job_id OR OLD.session_id IS NOT NEW.session_id OR OLD.round_no IS NOT NEW.round_no OR OLD.entry_path IS NOT NEW.entry_path OR OLD.agent_id IS NOT NEW.agent_id OR OLD.agent_ver IS NOT NEW.agent_ver)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_job'); END;
-- statement
CREATE TABLE m_job_attempt (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  state TEXT NOT NULL CHECK (state IN ('scheduled', 'queued', 'leasing', 'running', 'finalizing', 'unknown', 'approval', 'paused', 'done', 'error', 'cancelled', 'rejected')),
  due_ms INTEGER CHECK (due_ms>=0),
  stop_requested INTEGER NOT NULL DEFAULT 0 CHECK (stop_requested IN (0,1)),
  claimed_ms INTEGER CHECK (claimed_ms>=0),
  successor INTEGER CHECK (successor>0),
  finished_ms INTEGER CHECK (finished_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  dc_path_kind TEXT CHECK (dc_path_kind IN ('unclaimed', 'executed')),
  dc_proof_ref TEXT CHECK (length(dc_proof_ref) BETWEEN 1 AND 256 AND length(CAST(dc_proof_ref AS BLOB))<=512 AND instr(dc_proof_ref, char(0))=0),
  dc_final_seq INTEGER CHECK (dc_final_seq>0),
  dc_created_ms INTEGER CHECK (dc_created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (successor IS NULL OR (successor=attempt+1 AND finished_ms IS NOT NULL)),
  CHECK (state NOT IN ('done','error','cancelled','rejected') OR finished_ms IS NOT NULL),
  CHECK (dc_path_kind<>'unclaimed' OR state<>'done'),
  CHECK ((dc_path_kind IS NULL AND dc_proof_ref IS NULL AND dc_final_seq IS NULL AND dc_created_ms IS NULL AND NOT (state IN ('done','error','cancelled','rejected'))) OR (dc_path_kind IS NOT NULL AND dc_proof_ref IS NOT NULL AND dc_final_seq IS NOT NULL AND dc_created_ms IS NOT NULL AND state IN ('done','error','cancelled','rejected') AND finished_ms IS NOT NULL AND successor IS NULL))
) STRICT;
-- statement
CREATE INDEX ix_job_attempt_01 ON m_job_attempt (tenant_id, team_id, state, due_ms, job_id);
-- statement
CREATE INDEX ix_job_attempt_02 ON m_job_attempt (state, due_ms, tenant_id, team_id);
-- statement
CREATE TRIGGER lock_job_attempt BEFORE UPDATE ON m_job_attempt WHEN OLD.dc_path_kind IS NOT NULL AND (NEW.state IS NOT OLD.state OR NEW.dc_path_kind IS NOT OLD.dc_path_kind OR NEW.dc_proof_ref IS NOT OLD.dc_proof_ref OR NEW.dc_final_seq IS NOT OLD.dc_final_seq OR NEW.dc_created_ms IS NOT OLD.dc_created_ms OR NEW.finished_ms IS NOT OLD.finished_ms OR NEW.successor IS NOT OLD.successor OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.team_id IS NOT OLD.team_id OR NEW.job_id IS NOT OLD.job_id OR NEW.attempt IS NOT OLD.attempt) BEGIN SELECT RAISE(ABORT,'sealed');END;
-- statement
CREATE TABLE m_job_lease (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  lease_id TEXT NOT NULL CHECK (length(lease_id) BETWEEN 1 AND 96 AND instr(lease_id, char(0))=0),
  holder_id TEXT NOT NULL CHECK (length(holder_id) BETWEEN 1 AND 96 AND instr(holder_id, char(0))=0),
  heartbeat_ms INTEGER NOT NULL CHECK (heartbeat_ms>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  ended_ms INTEGER CHECK (ended_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt, job_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (expires_ms>heartbeat_ms),
  CHECK (ended_ms IS NULL OR ended_ms>=heartbeat_ms),
  CONSTRAINT uq_job_lease_02 UNIQUE (tenant_id, team_id, lease_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_job_lease_01 ON m_job_lease (tenant_id, team_id, job_id) WHERE ended_ms IS NULL;
-- statement
CREATE INDEX ix_job_lease_03 ON m_job_lease (tenant_id, team_id, expires_ms, job_id) WHERE ended_ms IS NULL;
-- statement
CREATE TRIGGER guard_job_lease_update BEFORE UPDATE ON m_job_lease FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.lease_id IS NOT NEW.lease_id OR OLD.holder_id IS NOT NEW.holder_id OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS NOT NEW.ended_ms))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_job_lease'); END;
-- statement
CREATE TABLE m_task_step (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  step_id TEXT NOT NULL CHECK (length(step_id) BETWEEN 1 AND 96 AND instr(step_id, char(0))=0),
  ordinal INTEGER NOT NULL CHECK (ordinal>0),
  kind TEXT NOT NULL CHECK (kind IN ('generate', 'delegate', 'tool', 'operation', 'retrieval', 'delivery')),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  result_id TEXT CHECK (length(result_id) BETWEEN 1 AND 96 AND instr(result_id, char(0))=0),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('planned', 'sent', 'accepted', 'confirmed', 'rejected', 'unknown', 'skipped')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, step_id, ordinal),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, result_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'confirmed' OR proof_ref IS NOT NULL),
  CONSTRAINT uq_task_step_03 UNIQUE (tenant_id, team_id, job_id, step_id, ordinal, kind)
) STRICT;
-- statement
CREATE INDEX ix_task_step_01 ON m_task_step (tenant_id, team_id, state, changed_ms);
-- statement
CREATE INDEX ix_task_step_02 ON m_task_step (tenant_id, team_id, result_id);
-- statement
CREATE TRIGGER guard_task_step_update BEFORE UPDATE ON m_task_step FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.job_id IS NOT NEW.job_id OR OLD.step_id IS NOT NEW.step_id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.kind IS NOT NEW.kind OR OLD.request_hash IS NOT NEW.request_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_task_step'); END;
-- statement
CREATE TABLE m_job_wait (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  wait_id TEXT NOT NULL CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  reason TEXT NOT NULL CHECK (reason IN ('approval', 'material', 'auth', 'rebuild', 'manual', 'collaboration')),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  auth_rev INTEGER NOT NULL CHECK (auth_rev>0),
  required_set TEXT NOT NULL CHECK (length(required_set) BETWEEN 1 AND 96 AND instr(required_set, char(0))=0),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL CHECK (state IN ('collecting', 'blocked', 'ready', 'consumed', 'cancelled')),
  next_attempt INTEGER CHECK (next_attempt>0),
  published_ms INTEGER CHECK (published_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, wait_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, required_set) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (next_attempt IS NULL OR (state='consumed' AND next_attempt=attempt+1)),
  CONSTRAINT uq_job_wait_01 UNIQUE (tenant_id, team_id, job_id, attempt, wait_id),
  CONSTRAINT uq_job_wait_02 UNIQUE (tenant_id, team_id, job_id, wait_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_job_wait_03 ON m_job_wait (tenant_id, team_id, job_id, next_attempt) WHERE next_attempt IS NOT NULL;
-- statement
CREATE INDEX ix_job_wait_04 ON m_job_wait (tenant_id, team_id, actor, state, changed_ms);
-- statement
CREATE INDEX ix_job_wait_05 ON m_job_wait (tenant_id, team_id, required_set);
-- statement
CREATE TRIGGER guard_job_wait_update BEFORE UPDATE ON m_job_wait FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.wait_id IS NOT NEW.wait_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.reason IS NOT NEW.reason OR OLD.actor IS NOT NEW.actor OR OLD.auth_rev IS NOT NEW.auth_rev OR OLD.manifest_hash IS NOT NEW.manifest_hash OR OLD.required_set IS NOT NEW.required_set OR (OLD.next_attempt IS NOT NULL AND OLD.next_attempt IS NOT NEW.next_attempt))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_job_wait'); END;
-- statement
CREATE TABLE m_delegation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  delegation_id TEXT NOT NULL CHECK (length(delegation_id) BETWEEN 1 AND 96 AND instr(delegation_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  step_id TEXT NOT NULL CHECK (length(step_id) BETWEEN 1 AND 96 AND instr(step_id, char(0))=0),
  ordinal INTEGER NOT NULL CHECK (ordinal>0),
  kind TEXT NOT NULL CHECK (kind IN ('local', 'remote')),
  path_id TEXT CHECK (length(path_id) BETWEEN 1 AND 96 AND instr(path_id, char(0))=0),
  connection_id TEXT CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER CHECK (conn_rev>0),
  message_id TEXT CHECK (length(message_id) BETWEEN 1 AND 192 AND length(CAST(message_id AS BLOB))<=512 AND instr(message_id, char(0))=0),
  target_hash TEXT NOT NULL CHECK (length(target_hash)=64 AND target_hash NOT GLOB '*[^0-9a-f]*'),
  payload_hash TEXT NOT NULL CHECK (length(payload_hash)=64 AND payload_hash NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL CHECK (state IN ('planned', 'sent', 'accepted', 'done', 'rejected', 'cancelled', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  step_kind TEXT NOT NULL DEFAULT 'delegate' CHECK (step_kind='delegate'),
  PRIMARY KEY (tenant_id, team_id, delegation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, step_id, ordinal, step_kind) REFERENCES m_task_step (tenant_id, team_id, job_id, step_id, ordinal, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, path_id) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='local' AND path_id IS NOT NULL AND connection_id IS NULL AND conn_rev IS NULL AND message_id IS NULL) OR (kind='remote' AND path_id IS NULL AND connection_id IS NOT NULL AND conn_rev IS NOT NULL AND message_id IS NOT NULL))),
  CONSTRAINT uq_delegation_01 UNIQUE (tenant_id, team_id, job_id, step_id, ordinal),
  CONSTRAINT uq_delegation_02 UNIQUE (tenant_id, team_id, job_id, delegation_id, path_id),
  CONSTRAINT uq_delegation_03 UNIQUE (tenant_id, team_id, session_id, delegation_id, path_id),
  CONSTRAINT uq_delegation_04 UNIQUE (tenant_id, team_id, job_id, delegation_id, kind)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_delegation_05 ON m_delegation (tenant_id, team_id, connection_id, message_id) WHERE message_id IS NOT NULL;
-- statement
CREATE INDEX ix_delegation_06 ON m_delegation (tenant_id, team_id, state, changed_ms);
-- statement
CREATE INDEX ix_delegation_07 ON m_delegation (tenant_id, connection_id, conn_rev);
-- statement
CREATE TRIGGER guard_delegation_update BEFORE UPDATE ON m_delegation FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.delegation_id IS NOT NEW.delegation_id OR OLD.session_id IS NOT NEW.session_id OR OLD.job_id IS NOT NEW.job_id OR OLD.step_id IS NOT NEW.step_id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.kind IS NOT NEW.kind OR OLD.path_id IS NOT NEW.path_id OR OLD.connection_id IS NOT NEW.connection_id OR OLD.conn_rev IS NOT NEW.conn_rev OR OLD.message_id IS NOT NEW.message_id OR OLD.target_hash IS NOT NEW.target_hash OR OLD.payload_hash IS NOT NEW.payload_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_delegation'); END;
-- statement
CREATE TABLE m_execution_run (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  parent_run TEXT CHECK (length(parent_run) BETWEEN 1 AND 96 AND instr(parent_run, char(0))=0),
  delegation_id TEXT CHECK (length(delegation_id) BETWEEN 1 AND 96 AND instr(delegation_id, char(0))=0),
  resume_wait TEXT CHECK (length(resume_wait) BETWEEN 1 AND 96 AND instr(resume_wait, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('local', 'remote')),
  path_id TEXT CHECK (length(path_id) BETWEEN 1 AND 96 AND instr(path_id, char(0))=0),
  trace_id TEXT NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96 AND instr(trace_id, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('creating', 'active', 'waiting', 'finalizing', 'released', 'failed', 'unknown', 'sent', 'accepted', 'done', 'rejected', 'cancelled')),
  outcome_ref TEXT CHECK (length(outcome_ref) BETWEEN 1 AND 256 AND length(CAST(outcome_ref AS BLOB))<=512 AND instr(outcome_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, run_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, parent_run) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, delegation_id, kind) REFERENCES m_delegation (tenant_id, team_id, job_id, delegation_id, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, delegation_id, path_id) REFERENCES m_delegation (tenant_id, team_id, job_id, delegation_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, path_id) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, resume_wait) REFERENCES m_job_wait (tenant_id, team_id, job_id, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((parent_run IS NULL AND delegation_id IS NULL AND kind='local' AND path_id='root' AND resume_wait IS NULL) OR (parent_run IS NOT NULL AND parent_run<>run_id AND delegation_id IS NOT NULL))),
  CHECK (((kind='local' AND path_id IS NOT NULL AND state IN ('creating','active','waiting','finalizing','released','failed','unknown')) OR (kind='remote' AND path_id IS NULL AND resume_wait IS NULL AND state IN ('sent','accepted','done','rejected','cancelled','unknown')))),
  CONSTRAINT uq_execution_run_02 UNIQUE (tenant_id, team_id, job_id, attempt, run_id),
  CONSTRAINT uq_execution_run_03 UNIQUE (tenant_id, team_id, run_id, delegation_id),
  CONSTRAINT uq_execution_run_04 UNIQUE (tenant_id, team_id, session_id, run_id),
  CONSTRAINT uq_execution_run_05 UNIQUE (tenant_id, team_id, run_id, kind)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_execution_run_01 ON m_execution_run (tenant_id, team_id, job_id, attempt) WHERE parent_run IS NULL;
-- statement
CREATE UNIQUE INDEX uq_execution_run_06 ON m_execution_run (tenant_id, team_id, parent_run, delegation_id) WHERE parent_run IS NOT NULL;
-- statement
CREATE UNIQUE INDEX uq_execution_run_07 ON m_execution_run (tenant_id, team_id, delegation_id) WHERE delegation_id IS NOT NULL AND resume_wait IS NULL;
-- statement
CREATE UNIQUE INDEX uq_execution_run_08 ON m_execution_run (tenant_id, team_id, delegation_id, resume_wait) WHERE resume_wait IS NOT NULL;
-- statement
CREATE INDEX ix_execution_run_09 ON m_execution_run (tenant_id, team_id, session_id, created_ms);
-- statement
CREATE TRIGGER guard_execution_run_update BEFORE UPDATE ON m_execution_run FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.run_id IS NOT NEW.run_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.session_id IS NOT NEW.session_id OR OLD.parent_run IS NOT NEW.parent_run OR OLD.delegation_id IS NOT NEW.delegation_id OR OLD.resume_wait IS NOT NEW.resume_wait OR OLD.kind IS NOT NEW.kind OR OLD.path_id IS NOT NEW.path_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_execution_run'); END;
-- statement
CREATE TABLE m_knowledge_use (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  retrieval_id TEXT NOT NULL CHECK (length(retrieval_id) BETWEEN 1 AND 96 AND instr(retrieval_id, char(0))=0),
  binding_id TEXT NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96 AND instr(binding_id, char(0))=0),
  access_rev INTEGER NOT NULL CHECK (access_rev>0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  run_id TEXT CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  connection_id TEXT CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER CHECK (conn_rev>0),
  backend TEXT NOT NULL CHECK (backend IN ('java', 'nest')),
  product TEXT NOT NULL CHECK (length(product) BETWEEN 1 AND 64 AND instr(product, char(0))=0),
  package_ver TEXT NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64 AND instr(package_ver, char(0))=0),
  purpose TEXT NOT NULL CHECK (purpose IN ('probe', 'query')),
  result TEXT NOT NULL CHECK (result IN ('blocked', 'empty', 'hit', 'unavailable', 'withheld')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, retrieval_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id) REFERENCES m_execution_run (tenant_id, team_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (backend, product, package_ver) REFERENCES m_kb_package (backend, product, package_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((connection_id IS NULL AND conn_rev IS NULL) OR (connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
) STRICT;
-- statement
CREATE INDEX ix_knowledge_use_01 ON m_knowledge_use (tenant_id, team_id, run_id, purpose, created_ms);
-- statement
CREATE INDEX ix_knowledge_use_02 ON m_knowledge_use (tenant_id, team_id, actor);
-- statement
CREATE INDEX ix_knowledge_use_03 ON m_knowledge_use (tenant_id, connection_id, conn_rev);
-- statement
CREATE INDEX ix_knowledge_use_04 ON m_knowledge_use (backend, product, package_ver);
-- statement
CREATE INDEX ix_knowledge_use_05 ON m_knowledge_use (tenant_id, binding_id);
-- statement
CREATE TABLE m_citation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  retrieval_id TEXT NOT NULL CHECK (length(retrieval_id) BETWEEN 1 AND 96 AND instr(retrieval_id, char(0))=0),
  position INTEGER NOT NULL CHECK (position>0),
  doc_id TEXT CHECK (length(doc_id) BETWEEN 1 AND 96 AND instr(doc_id, char(0))=0),
  doc_ver INTEGER CHECK (doc_ver>0),
  upstream_ref TEXT CHECK (length(upstream_ref) BETWEEN 1 AND 256 AND length(CAST(upstream_ref AS BLOB))<=512 AND instr(upstream_ref, char(0))=0),
  excerpt_id TEXT NOT NULL CHECK (length(excerpt_id) BETWEEN 1 AND 96 AND instr(excerpt_id, char(0))=0),
  grant_id TEXT NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96 AND instr(grant_id, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, retrieval_id, position),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, retrieval_id) REFERENCES m_knowledge_use (tenant_id, team_id, retrieval_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id, doc_ver) REFERENCES m_document_version (tenant_id, doc_id, doc_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, grant_id) REFERENCES m_knowledge_grant (tenant_id, team_id, grant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, excerpt_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((doc_id IS NOT NULL AND doc_ver IS NOT NULL) OR (doc_id IS NULL AND doc_ver IS NULL AND upstream_ref IS NOT NULL)))
) STRICT;
-- statement
CREATE INDEX ix_citation_01 ON m_citation (tenant_id, team_id, doc_id, doc_ver);
-- statement
CREATE INDEX ix_citation_02 ON m_citation (tenant_id, doc_id, doc_ver);
-- statement
CREATE INDEX ix_citation_03 ON m_citation (tenant_id, team_id, grant_id);
-- statement
CREATE INDEX ix_citation_04 ON m_citation (tenant_id, team_id, excerpt_id);
-- statement
CREATE TRIGGER guard_citation_update BEFORE UPDATE ON m_citation FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_citation'); END;
