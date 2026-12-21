# 控制库修订定义 · PostgreSQL

[评审目录](../README.md)　·　[数据库设计](../全平台数据库设计.md)　·　[版本与验证](../验证记录.md)　·　[修订样本](../修订隔离样本.md)

**2026-12-21 · [设计决议已确认](../README.md#approval)，仅限隔离核对。** 这里逐项列出 190 张控制表的关系定义，包含条件和升级用途。用于逐表核对，未获准在现有安装运行。无生产连接、回填、授权、功能启用或迁移操作。

两种方言为同一逻辑模型的备选。独立见证和节点本地另计。只在新建、可丢弃、完全独立的空库或空 schema 核验。省去条件表需按[取舍与依赖](../数据库复审与取舍.md#db-options)调整定义，不按租户动态删表。原目录下的 control 文件保留初稿结构，不能与本版混用。

## 完整控制库定义

```sql
-- Mira · 2026-12-21 · 仅供汪伦评审和隔离空库验证，禁止在现有安装执行。无升级或回填动作。
-- 控制库，按一个独立安装库或 schema 建立。PostgreSQL · 190 张。
-- 未批准的可选模块不因建表而启用。仅用于修订评审。参见《全平台数据库设计》和逐表字典。
BEGIN;
-- 评审用约束。新建空 schema 中定义，业务写入角色不拥有停用触发器的权限。
CREATE FUNCTION m_protect_fact() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  RAISE EXCEPTION 'protected fact: %', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$guard$;

-- 域 01 · m_installation
CREATE TABLE m_installation (
  installation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96),
  format_no BIGINT NOT NULL CHECK (format_no>0),
  writer_epoch BIGINT NOT NULL DEFAULT 1 CHECK (writer_epoch>0),
  verifier_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(verifier_ref) BETWEEN 1 AND 256 AND octet_length(verifier_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'staging' CHECK (state IN ('staging', 'serving', 'frozen', 'retired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (installation_id)
);
CREATE UNIQUE INDEX uq_installation_01 ON m_installation (state) WHERE state='serving';
CREATE TRIGGER guard_installation_update BEFORE UPDATE ON m_installation FOR EACH ROW
  WHEN (OLD.installation_id IS DISTINCT FROM NEW.installation_id)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_installation_delete BEFORE DELETE ON m_installation FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 01 · m_account
CREATE TABLE m_account (
  account_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(account_id) BETWEEN 1 AND 96),
  login_key VARCHAR(64) COLLATE "C" CHECK (login_key ~ '^[0-9a-f]{64}$'),
  local_ref VARCHAR(256) COLLATE "C" CHECK (length(local_ref) BETWEEN 1 AND 256 AND octet_length(local_ref)<=512),
  display_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(display_ref) BETWEEN 1 AND 256 AND octet_length(display_ref)<=512),
  access_rev BIGINT NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'active', 'blocked', 'closed')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  fid_issuer_key VARCHAR(64) COLLATE "C" CHECK (fid_issuer_key ~ '^[0-9a-f]{64}$'),
  fid_subject_key VARCHAR(64) COLLATE "C" CHECK (fid_subject_key ~ '^[0-9a-f]{64}$'),
  fid_claim_ref VARCHAR(256) COLLATE "C" CHECK (length(fid_claim_ref) BETWEEN 1 AND 256 AND octet_length(fid_claim_ref)<=512),
  fid_created_ms BIGINT CHECK (fid_created_ms>=0),
  fid_rev BIGINT CHECK (fid_rev>0),
  fid_changed_ms BIGINT CHECK (fid_changed_ms>=0),
  PRIMARY KEY (account_id),
  CONSTRAINT uq_account_03 UNIQUE (fid_issuer_key, fid_subject_key),
  CHECK ((fid_issuer_key IS NULL AND fid_subject_key IS NULL AND fid_claim_ref IS NULL AND fid_created_ms IS NULL AND fid_rev IS NULL AND fid_changed_ms IS NULL) OR (fid_issuer_key IS NOT NULL AND fid_subject_key IS NOT NULL AND fid_claim_ref IS NOT NULL AND fid_created_ms IS NOT NULL AND fid_rev IS NOT NULL AND fid_changed_ms IS NOT NULL))
);
CREATE UNIQUE INDEX uq_account_01 ON m_account (login_key) WHERE login_key IS NOT NULL;
CREATE INDEX ix_account_02 ON m_account (state, created_ms);
CREATE TRIGGER guard_account_update BEFORE UPDATE ON m_account FOR EACH ROW
  WHEN (OLD.account_id IS DISTINCT FROM NEW.account_id)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_account_delete BEFORE DELETE ON m_account FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 01 · m_login_session
CREATE TABLE m_login_session (
  session_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  account_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(account_id) BETWEEN 1 AND 96),
  access_rev BIGINT NOT NULL CHECK (access_rev>0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  revoked_ms BIGINT CHECK (revoked_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (session_hash),
  FOREIGN KEY (account_id) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_login_session_01 ON m_login_session (account_id, expires_ms);
CREATE INDEX ix_login_session_02 ON m_login_session (expires_ms);

-- 域 01 · m_deployment_role
CREATE TABLE m_deployment_role (
  account_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(account_id) BETWEEN 1 AND 96),
  role_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (role_code IN ('operator', 'recovery', 'auditor')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('offered', 'active', 'revoked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (account_id, role_code),
  FOREIGN KEY (account_id) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_deployment_role_01 ON m_deployment_role (role_code, state);

-- 域 01 · m_tenant
CREATE TABLE m_tenant (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  tenant_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (tenant_code ~ '^[a-z0-9_-]+$' AND length(tenant_code) BETWEEN 1 AND 64),
  name VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  auth_rev BIGINT NOT NULL DEFAULT 1 CHECK (auth_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'setup' CHECK (state IN ('setup', 'active', 'frozen', 'closed')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id),
  CHECK (tenant_code=lower(trim(tenant_code))),
  CONSTRAINT uq_tenant_01 UNIQUE (tenant_code)
);
CREATE INDEX ix_tenant_02 ON m_tenant (state, created_ms);
CREATE TRIGGER guard_tenant_update BEFORE UPDATE ON m_tenant FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.tenant_code IS DISTINCT FROM NEW.tenant_code)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_tenant_delete BEFORE DELETE ON m_tenant FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 01 · m_member
CREATE TABLE m_member (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  account_id VARCHAR(96) COLLATE "C" CHECK (length(account_id) BETWEEN 1 AND 96),
  profile_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(profile_ref) BETWEEN 1 AND 256 AND octet_length(profile_ref)<=512),
  employment_rev BIGINT NOT NULL DEFAULT 1 CHECK (employment_rev>0),
  stop_rev BIGINT NOT NULL DEFAULT 0 CHECK (stop_rev>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'active', 'disabled', 'left')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, member_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (account_id) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR account_id IS NOT NULL)
);
CREATE UNIQUE INDEX uq_member_01 ON m_member (tenant_id, account_id) WHERE account_id IS NOT NULL;
CREATE INDEX ix_member_02 ON m_member (tenant_id, state, changed_ms);
CREATE INDEX ix_member_03 ON m_member (account_id);
CREATE TRIGGER guard_member_update BEFORE UPDATE ON m_member FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.member_id IS DISTINCT FROM NEW.member_id)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_member_delete BEFORE DELETE ON m_member FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 01 · m_tenant_role
CREATE TABLE m_tenant_role (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  role_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (role_code IN ('admin', 'directory', 'knowledge', 'security')),
  appointed_by VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(appointed_by) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  accepted_ms BIGINT CHECK (accepted_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('offered', 'active', 'revoked', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, member_id, role_code),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (appointed_by) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR accepted_ms IS NOT NULL)
);
CREATE INDEX ix_tenant_role_01 ON m_tenant_role (tenant_id, role_code, state);
CREATE INDEX ix_tenant_role_02 ON m_tenant_role (appointed_by);

-- 域 01 · m_team
CREATE TABLE m_team (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  team_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(team_code) BETWEEN 1 AND 64),
  name VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  auth_rev BIGINT NOT NULL DEFAULT 1 CHECK (auth_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'frozen', 'closed')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_team_01 UNIQUE (tenant_id, team_code)
);
CREATE INDEX ix_team_02 ON m_team (tenant_id, state, name);
CREATE TRIGGER guard_team_update BEFORE UPDATE ON m_team FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.team_code IS DISTINCT FROM NEW.team_code)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_team_delete BEFORE DELETE ON m_team FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 01 · m_team_member
CREATE TABLE m_team_member (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  access_rev BIGINT NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'active', 'suspended', 'removed')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_team_member_01 ON m_team_member (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_team_member_02 ON m_team_member (tenant_id, member_id, state);

-- 域 01 · m_membership_grant
CREATE TABLE m_membership_grant (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  origin VARCHAR(64) COLLATE "C" NOT NULL CHECK (origin IN ('manual', 'directory', 'invite')),
  source_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(source_id) BETWEEN 1 AND 96),
  role_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(role_code) BETWEEN 1 AND 64),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  expires_ms BIGINT CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'active', 'revoked', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id, origin, source_id, role_code),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_membership_grant_01 ON m_membership_grant (tenant_id, team_id, origin, source_id, state);

-- 域 01 · m_invitation
CREATE TABLE m_invitation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  invite_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (invite_hash ~ '^[0-9a-f]{64}$'),
  invite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(invite_id) BETWEEN 1 AND 96),
  issuer VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(issuer) BETWEEN 1 AND 96),
  role_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(role_code) BETWEEN 1 AND 64),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  claimed_by VARCHAR(96) COLLATE "C" CHECK (length(claimed_by) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'claimed', 'revoked', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, invite_hash),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, issuer) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, claimed_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'claimed' OR claimed_by IS NOT NULL),
  CONSTRAINT uq_invitation_01 UNIQUE (tenant_id, team_id, invite_id)
);
CREATE INDEX ix_invitation_02 ON m_invitation (tenant_id, team_id, state, expires_ms);
CREATE INDEX ix_invitation_03 ON m_invitation (tenant_id, team_id, issuer);
CREATE INDEX ix_invitation_04 ON m_invitation (tenant_id, claimed_by);

-- 域 01 · m_principal
CREATE TABLE m_principal (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  principal_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('member', 'staff', 'app', 'system')),
  member_id VARCHAR(96) COLLATE "C" CHECK (length(member_id) BETWEEN 1 AND 96),
  subject_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(subject_key) BETWEEN 1 AND 96),
  access_rev BIGINT NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('active', 'blocked', 'retired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, principal_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='member' AND member_id IS NOT NULL AND subject_key=member_id) OR (kind<>'member' AND member_id IS NULL))),
  CONSTRAINT uq_principal_01 UNIQUE (tenant_id, team_id, kind, subject_key),
  CONSTRAINT uq_principal_02 UNIQUE (tenant_id, team_id, principal_id, kind)
);
CREATE INDEX ix_principal_03 ON m_principal (tenant_id, team_id, member_id);
CREATE TRIGGER guard_principal_update BEFORE UPDATE ON m_principal FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.principal_id IS DISTINCT FROM NEW.principal_id)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_principal_delete BEFORE DELETE ON m_principal FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 02 · m_platform_content
CREATE TABLE m_platform_content (
  content_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96),
  schema_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(schema_code) BETWEEN 1 AND 64),
  format_no BIGINT NOT NULL DEFAULT 1 CHECK (format_no>0),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  size_bytes BIGINT NOT NULL CHECK (size_bytes>=0),
  key_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND octet_length(key_ref)<=512),
  cipher_body BYTEA CHECK (length(cipher_body) BETWEEN 1 AND 262144),
  object_ref VARCHAR(256) COLLATE "C" CHECK (length(object_ref) BETWEEN 1 AND 256 AND octet_length(object_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'blocked', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (content_id),
  CHECK (((state='erased' AND cipher_body IS NULL AND object_ref IS NULL) OR (state<>'erased' AND ((cipher_body IS NOT NULL AND object_ref IS NULL) OR (cipher_body IS NULL AND object_ref IS NOT NULL)))))
);
CREATE INDEX ix_platform_content_01 ON m_platform_content (schema_code, digest);
CREATE TRIGGER guard_platform_content_update BEFORE UPDATE ON m_platform_content FOR EACH ROW
  WHEN (OLD.content_id IS DISTINCT FROM NEW.content_id OR OLD.schema_code IS DISTINCT FROM NEW.schema_code OR OLD.format_no IS DISTINCT FROM NEW.format_no OR OLD.digest IS DISTINCT FROM NEW.digest OR OLD.size_bytes IS DISTINCT FROM NEW.size_bytes)
  EXECUTE FUNCTION m_protect_fact();

-- 域 02 · m_tenant_content
CREATE TABLE m_tenant_content (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  content_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96),
  schema_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(schema_code) BETWEEN 1 AND 64),
  format_no BIGINT NOT NULL DEFAULT 1 CHECK (format_no>0),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  size_bytes BIGINT NOT NULL CHECK (size_bytes>=0),
  key_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND octet_length(key_ref)<=512),
  cipher_body BYTEA CHECK (length(cipher_body) BETWEEN 1 AND 262144),
  object_ref VARCHAR(256) COLLATE "C" CHECK (length(object_ref) BETWEEN 1 AND 256 AND octet_length(object_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'blocked', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, content_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((state='erased' AND cipher_body IS NULL AND object_ref IS NULL) OR (state<>'erased' AND ((cipher_body IS NOT NULL AND object_ref IS NULL) OR (cipher_body IS NULL AND object_ref IS NOT NULL)))))
);
CREATE INDEX ix_tenant_content_01 ON m_tenant_content (tenant_id, schema_code, digest);
CREATE TRIGGER guard_tenant_content_update BEFORE UPDATE ON m_tenant_content FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.content_id IS DISTINCT FROM NEW.content_id OR OLD.schema_code IS DISTINCT FROM NEW.schema_code OR OLD.format_no IS DISTINCT FROM NEW.format_no OR OLD.digest IS DISTINCT FROM NEW.digest OR OLD.size_bytes IS DISTINCT FROM NEW.size_bytes)
  EXECUTE FUNCTION m_protect_fact();

-- 域 02 · m_content
CREATE TABLE m_content (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  content_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96),
  schema_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(schema_code) BETWEEN 1 AND 64),
  format_no BIGINT NOT NULL DEFAULT 1 CHECK (format_no>0),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  size_bytes BIGINT NOT NULL CHECK (size_bytes>=0),
  key_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND octet_length(key_ref)<=512),
  cipher_body BYTEA CHECK (length(cipher_body) BETWEEN 1 AND 262144),
  object_ref VARCHAR(256) COLLATE "C" CHECK (length(object_ref) BETWEEN 1 AND 256 AND octet_length(object_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'blocked', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, content_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((state='erased' AND cipher_body IS NULL AND object_ref IS NULL) OR (state<>'erased' AND ((cipher_body IS NOT NULL AND object_ref IS NULL) OR (cipher_body IS NULL AND object_ref IS NOT NULL)))))
);
CREATE INDEX ix_content_01 ON m_content (tenant_id, team_id, schema_code, digest);
CREATE INDEX ix_content_02 ON m_content (tenant_id, team_id, state, changed_ms);
CREATE TRIGGER guard_content_update BEFORE UPDATE ON m_content FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.content_id IS DISTINCT FROM NEW.content_id OR OLD.schema_code IS DISTINCT FROM NEW.schema_code OR OLD.format_no IS DISTINCT FROM NEW.format_no OR OLD.digest IS DISTINCT FROM NEW.digest OR OLD.size_bytes IS DISTINCT FROM NEW.size_bytes)
  EXECUTE FUNCTION m_protect_fact();

-- 域 02 · m_directory_link
CREATE TABLE m_directory_link (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  link_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96),
  provider_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(provider_code) BETWEEN 1 AND 64),
  endpoint_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(endpoint_ref) BETWEEN 1 AND 256 AND octet_length(endpoint_ref)<=512),
  secret_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(secret_ref) BETWEEN 1 AND 256 AND octet_length(secret_ref)<=512),
  config_rev BIGINT NOT NULL DEFAULT 1 CHECK (config_rev>0),
  plan VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(plan) BETWEEN 1 AND 96),
  max_age_ms BIGINT NOT NULL CHECK (max_age_ms>0),
  due_ms BIGINT CHECK (due_ms>=0),
  cursor_ref VARCHAR(256) COLLATE "C" CHECK (length(cursor_ref) BETWEEN 1 AND 256 AND octet_length(cursor_ref)<=512),
  snapshot_key VARCHAR(192) COLLATE "C" CHECK (length(snapshot_key) BETWEEN 1 AND 192 AND octet_length(snapshot_key)<=512),
  applied_rule_rev BIGINT CHECK (applied_rule_rev>0),
  success_ms BIGINT CHECK (success_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'test' CHECK (state IN ('test', 'authority', 'retired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, link_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, plan) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_directory_link_01 ON m_directory_link (tenant_id, state) WHERE state='authority';
CREATE INDEX ix_directory_link_02 ON m_directory_link (tenant_id, state, due_ms);
CREATE INDEX ix_directory_link_03 ON m_directory_link (tenant_id, plan);

-- 域 02 · m_sync_rule
CREATE TABLE m_sync_rule (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  link_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  role_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(role_code) BETWEEN 1 AND 64),
  selector VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(selector) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, link_id, rule_rev, rule_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, selector) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_sync_rule_01 ON m_sync_rule (tenant_id, team_id, role_code);
CREATE INDEX ix_sync_rule_02 ON m_sync_rule (tenant_id, selector);
CREATE TRIGGER guard_sync_rule_update BEFORE UPDATE ON m_sync_rule FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 02 · m_sync_batch
CREATE TABLE m_sync_batch (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  link_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96),
  trigger_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(trigger_key) BETWEEN 1 AND 96),
  mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (mode IN ('full', 'delta')),
  config_rev BIGINT NOT NULL CHECK (config_rev>0),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  stop_floor BIGINT NOT NULL CHECK (stop_floor>=0),
  snapshot_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(snapshot_key) BETWEEN 1 AND 192 AND octet_length(snapshot_key)<=512),
  page_count BIGINT CHECK (page_count>=0),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  preview_hash VARCHAR(64) COLLATE "C" CHECK (preview_hash ~ '^[0-9a-f]{64}$'),
  proposal VARCHAR(96) COLLATE "C" CHECK (length(proposal) BETWEEN 1 AND 96),
  approved_by VARCHAR(96) COLLATE "C" CHECK (length(approved_by) BETWEEN 1 AND 96),
  approval_ref VARCHAR(256) COLLATE "C" CHECK (length(approval_ref) BETWEEN 1 AND 256 AND octet_length(approval_ref)<=512),
  next_cursor VARCHAR(256) COLLATE "C" CHECK (length(next_cursor) BETWEEN 1 AND 256 AND octet_length(next_cursor)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('loading', 'preview', 'approved', 'applying', 'applied', 'blocked', 'aborted')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, batch_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, approved_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, proposal) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('approved','applying','applied') OR (approval_ref IS NOT NULL AND preview_hash IS NOT NULL AND page_count IS NOT NULL)),
  CONSTRAINT uq_sync_batch_01 UNIQUE (tenant_id, link_id, batch_id),
  CONSTRAINT uq_sync_batch_02 UNIQUE (tenant_id, link_id, trigger_key)
);
CREATE UNIQUE INDEX uq_sync_batch_03 ON m_sync_batch (tenant_id, link_id) WHERE state IN ('loading','preview','approved','applying');
CREATE INDEX ix_sync_batch_04 ON m_sync_batch (tenant_id, state, changed_ms);
CREATE INDEX ix_sync_batch_05 ON m_sync_batch (tenant_id, approved_by);
CREATE INDEX ix_sync_batch_06 ON m_sync_batch (tenant_id, proposal);

-- 域 02 · m_sync_page
CREATE TABLE m_sync_page (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  page_no BIGINT NOT NULL CHECK (page_no>0),
  page_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(page_key) BETWEEN 1 AND 192 AND octet_length(page_key)<=512),
  payload VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(payload) BETWEEN 1 AND 96),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, batch_id, page_no),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES m_sync_batch (tenant_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payload) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_sync_page_01 UNIQUE (tenant_id, batch_id, page_key)
);
CREATE INDEX ix_sync_page_02 ON m_sync_page (tenant_id, payload);
CREATE TRIGGER guard_sync_page_update BEFORE UPDATE ON m_sync_page FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 02 · m_directory_object
CREATE TABLE m_directory_object (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  object_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(object_id) BETWEEN 1 AND 96),
  link_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('org', 'group', 'person')),
  external_id VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(external_id) BETWEEN 1 AND 192 AND octet_length(external_id)<=512),
  member_id VARCHAR(96) COLLATE "C" CHECK (length(member_id) BETWEEN 1 AND 96),
  candidate_ref VARCHAR(256) COLLATE "C" CHECK (length(candidate_ref) BETWEEN 1 AND 256 AND octet_length(candidate_ref)<=512),
  source_ver VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(source_ver) BETWEEN 1 AND 192 AND octet_length(source_ver)<=512),
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'matched', 'conflict', 'inactive')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, object_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, batch_id) REFERENCES m_sync_batch (tenant_id, link_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (kind='person' OR member_id IS NULL),
  CONSTRAINT uq_directory_object_01 UNIQUE (tenant_id, link_id, kind, external_id),
  CONSTRAINT uq_directory_object_03 UNIQUE (tenant_id, link_id, object_id)
);
CREATE UNIQUE INDEX uq_directory_object_02 ON m_directory_object (tenant_id, link_id, member_id) WHERE member_id IS NOT NULL;
CREATE INDEX ix_directory_object_04 ON m_directory_object (tenant_id, state, changed_ms);
CREATE INDEX ix_directory_object_05 ON m_directory_object (tenant_id, member_id);

-- 域 02 · m_directory_edge
CREATE TABLE m_directory_edge (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  link_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96),
  from_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(from_id) BETWEEN 1 AND 96),
  relation VARCHAR(64) COLLATE "C" NOT NULL CHECK (relation IN ('parent', 'department', 'group')),
  to_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(to_id) BETWEEN 1 AND 96),
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  enabled SMALLINT NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, link_id, from_id, relation, to_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, from_id) REFERENCES m_directory_object (tenant_id, link_id, object_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, to_id) REFERENCES m_directory_object (tenant_id, link_id, object_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id, batch_id) REFERENCES m_sync_batch (tenant_id, link_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (from_id<>to_id)
);
CREATE UNIQUE INDEX uq_directory_edge_01 ON m_directory_edge (tenant_id, link_id, from_id) WHERE relation='parent' AND enabled=1;
CREATE INDEX ix_directory_edge_02 ON m_directory_edge (tenant_id, link_id, to_id, relation, enabled);

-- 域 02 · m_membership_barrier
CREATE TABLE m_membership_barrier (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  stop_rev BIGINT NOT NULL CHECK (stop_rev>0),
  link_id VARCHAR(96) COLLATE "C" CHECK (length(link_id) BETWEEN 1 AND 96),
  source_ver VARCHAR(192) COLLATE "C" CHECK (length(source_ver) BETWEEN 1 AND 192 AND octet_length(source_ver)<=512),
  decision VARCHAR(64) COLLATE "C" NOT NULL CHECK (decision IN ('disable', 'reinstate')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  reviewed_by VARCHAR(96) COLLATE "C" CHECK (length(reviewed_by) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, member_id, stop_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (decision<>'reinstate' OR reviewed_by IS NOT NULL)
);
CREATE INDEX ix_membership_barrier_01 ON m_membership_barrier (tenant_id, link_id, created_ms);
CREATE INDEX ix_membership_barrier_02 ON m_membership_barrier (tenant_id, reviewed_by);
CREATE TRIGGER guard_membership_barrier_update BEFORE UPDATE ON m_membership_barrier FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_membership_barrier_delete BEFORE DELETE ON m_membership_barrier FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_connection
CREATE TABLE m_connection (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  connection_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96),
  code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(code) BETWEEN 1 AND 64),
  purpose VARCHAR(64) COLLATE "C" NOT NULL CHECK (purpose IN ('responses', 'chat', 'mcp', 'business', 'knowledge', 'index', 'a2a', 'notify', 'model')),
  subject_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  access_rev BIGINT NOT NULL DEFAULT 1 CHECK (access_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('draft', 'active', 'blocked', 'retired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, connection_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_connection_01 UNIQUE (tenant_id, code)
);
CREATE INDEX ix_connection_02 ON m_connection (tenant_id, purpose, state);

-- 域 03 · m_connection_version
CREATE TABLE m_connection_version (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  connection_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT NOT NULL CHECK (conn_rev>0),
  endpoint_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(endpoint_ref) BETWEEN 1 AND 256 AND octet_length(endpoint_ref)<=512),
  secret_ref VARCHAR(256) COLLATE "C" CHECK (length(secret_ref) BETWEEN 1 AND 256 AND octet_length(secret_ref)<=512),
  auth_mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(auth_mode) BETWEEN 1 AND 64),
  settings VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(settings) BETWEEN 1 AND 96),
  receiver_key VARCHAR(64) COLLATE "C" NOT NULL CHECK (receiver_key ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, connection_id, conn_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id) REFERENCES m_connection (tenant_id, connection_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, settings) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_connection_version_01 ON m_connection_version (tenant_id, receiver_key, created_ms);
CREATE INDEX ix_connection_version_02 ON m_connection_version (tenant_id, settings);
CREATE TRIGGER guard_connection_version_update BEFORE UPDATE ON m_connection_version FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_connection_grant
CREATE TABLE m_connection_grant (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  connection_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT NOT NULL CHECK (conn_rev>0),
  principal_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96),
  action_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(action_code) BETWEEN 1 AND 64),
  identity_ref VARCHAR(256) COLLATE "C" CHECK (length(identity_ref) BETWEEN 1 AND 256 AND octet_length(identity_ref)<=512),
  expires_ms BIGINT CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('active', 'suspended', 'revoked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, connection_id, principal_id, action_code),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, principal_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_connection_grant_01 ON m_connection_grant (tenant_id, team_id, principal_id, state);
CREATE INDEX ix_connection_grant_02 ON m_connection_grant (tenant_id, connection_id, conn_rev);

-- 域 03 · m_access_policy
CREATE TABLE m_access_policy (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  policy_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96),
  policy_rev BIGINT NOT NULL CHECK (policy_rev>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('access', 'egress', 'freeze', 'export', 'approval', 'release')),
  target_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(target_kind) BETWEEN 1 AND 64),
  target_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96),
  rule VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule) BETWEEN 1 AND 96),
  decision VARCHAR(64) COLLATE "C" NOT NULL CHECK (decision IN ('allow', 'deny', 'suspend', 'retire')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, policy_id, policy_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, rule) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_access_policy_01 ON m_access_policy (tenant_id, team_id, target_kind, target_id, kind, policy_rev);
CREATE INDEX ix_access_policy_02 ON m_access_policy (tenant_id, team_id, rule);
CREATE TRIGGER guard_access_policy_update BEFORE UPDATE ON m_access_policy FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_kb_package
CREATE TABLE m_kb_package (
  backend VARCHAR(64) COLLATE "C" NOT NULL CHECK (backend IN ('java', 'nest')),
  product VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(product) BETWEEN 1 AND 64),
  package_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64),
  contract_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(contract_ver) BETWEEN 1 AND 64),
  capabilities VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(capabilities) BETWEEN 1 AND 96),
  build_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (build_hash ~ '^[0-9a-f]{64}$'),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('installed', 'enabled', 'disabled', 'retired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (backend, product, package_ver),
  FOREIGN KEY (capabilities) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_kb_package_01 ON m_kb_package (backend, product) WHERE state='enabled';
CREATE INDEX ix_kb_package_02 ON m_kb_package (capabilities);

-- 域 03 · m_kb_verification
CREATE TABLE m_kb_verification (
  evidence_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 96),
  backend VARCHAR(64) COLLATE "C" NOT NULL CHECK (backend IN ('java', 'nest')),
  product VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(product) BETWEEN 1 AND 64),
  package_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64),
  backend_build VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(backend_build) BETWEEN 1 AND 192 AND octet_length(backend_build)<=512),
  upstream_ver VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(upstream_ver) BETWEEN 1 AND 192 AND octet_length(upstream_ver)<=512),
  mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (mode IN ('local', 'managed_index', 'direct', 'api')),
  capability VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(capability) BETWEEN 1 AND 64),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('pass', 'fail', 'unverified')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (evidence_id),
  FOREIGN KEY (backend, product, package_ver) REFERENCES m_kb_package (backend, product, package_ver) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_kb_verification_01 ON m_kb_verification (backend, product, package_ver, mode, capability, created_ms);
CREATE TRIGGER guard_kb_verification_update BEFORE UPDATE ON m_kb_verification FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_kb_binding
CREATE TABLE m_kb_binding (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  binding_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96),
  request_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  product VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(product) BETWEEN 1 AND 64),
  mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (mode IN ('managed', 'direct', 'api')),
  owner_team VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_team) BETWEEN 1 AND 96),
  origin_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (origin_hash ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, owner_team) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_kb_binding_01 UNIQUE (tenant_id, binding_id),
  CONSTRAINT uq_kb_binding_02 UNIQUE (origin_hash)
);
CREATE INDEX ix_kb_binding_03 ON m_kb_binding (tenant_id, owner_team);
CREATE TRIGGER guard_kb_binding_update BEFORE UPDATE ON m_kb_binding FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_kb_binding_delete BEFORE DELETE ON m_kb_binding FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_kb_scope
CREATE TABLE m_kb_scope (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  binding_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96),
  scope_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(scope_kind) BETWEEN 1 AND 64),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, scope_hash),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_kb_scope_01 UNIQUE (scope_hash)
);
CREATE INDEX ix_kb_scope_02 ON m_kb_scope (tenant_id, binding_id);
CREATE TRIGGER guard_kb_scope_update BEFORE UPDATE ON m_kb_scope FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_kb_scope_delete BEFORE DELETE ON m_kb_scope FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_kb_access
CREATE TABLE m_kb_access (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  binding_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96),
  connection_id VARCHAR(96) COLLATE "C" CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT CHECK (conn_rev>0),
  backend VARCHAR(64) COLLATE "C" NOT NULL CHECK (backend IN ('java', 'nest')),
  product VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(product) BETWEEN 1 AND 64),
  package_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64),
  route VARCHAR(64) COLLATE "C" NOT NULL CHECK (route IN ('local', 'managed_index', 'direct', 'api')),
  access_level VARCHAR(64) COLLATE "C" NOT NULL CHECK (access_level IN ('document', 'whole')),
  scope_rev BIGINT NOT NULL DEFAULT 1 CHECK (scope_rev>0),
  guarantee_ref VARCHAR(256) COLLATE "C" CHECK (length(guarantee_ref) BETWEEN 1 AND 256 AND octet_length(guarantee_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('ready', 'offline', 'blocked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, binding_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (backend, product, package_ver) REFERENCES m_kb_package (backend, product, package_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((route='local' AND connection_id IS NULL AND conn_rev IS NULL) OR (route<>'local' AND connection_id IS NOT NULL AND conn_rev IS NOT NULL))),
  CHECK (access_level<>'whole' OR state<>'ready' OR guarantee_ref IS NOT NULL)
);
CREATE INDEX ix_kb_access_01 ON m_kb_access (tenant_id, state, changed_ms);
CREATE INDEX ix_kb_access_02 ON m_kb_access (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_kb_access_03 ON m_kb_access (backend, product, package_ver);
CREATE TRIGGER guard_kb_access_update BEFORE UPDATE ON m_kb_access FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.binding_id IS DISTINCT FROM NEW.binding_id)
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_kb_folder
CREATE TABLE m_kb_folder (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  folder_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(folder_id) BETWEEN 1 AND 96),
  binding_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96),
  parent_id VARCHAR(96) COLLATE "C" CHECK (length(parent_id) BETWEEN 1 AND 96),
  name VARCHAR(60) COLLATE "C" NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, folder_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES m_kb_folder (tenant_id, folder_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (parent_id IS NULL OR parent_id<>folder_id)
);
CREATE UNIQUE INDEX uq_kb_folder_01 ON m_kb_folder (tenant_id, parent_id, name) WHERE parent_id IS NOT NULL;
CREATE UNIQUE INDEX uq_kb_folder_02 ON m_kb_folder (tenant_id, name) WHERE parent_id IS NULL;
CREATE INDEX ix_kb_folder_03 ON m_kb_folder (tenant_id, binding_id);
CREATE INDEX ix_kb_folder_04 ON m_kb_folder (tenant_id, parent_id);

-- 域 03 · m_document
CREATE TABLE m_document (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  doc_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96),
  binding_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96),
  folder_id VARCHAR(96) COLLATE "C" CHECK (length(folder_id) BETWEEN 1 AND 96),
  name VARCHAR(120) COLLATE "C" NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('draft', 'active', 'disabled', 'archived', 'trash', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, doc_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, folder_id) REFERENCES m_kb_folder (tenant_id, folder_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_document_01 ON m_document (tenant_id, name) WHERE state<>'erased';
CREATE INDEX ix_document_02 ON m_document (tenant_id, folder_id, state);
CREATE INDEX ix_document_03 ON m_document (tenant_id, binding_id);

-- 域 03 · m_document_version
CREATE TABLE m_document_version (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  doc_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96),
  doc_ver BIGINT NOT NULL CHECK (doc_ver>0),
  editor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(editor) BETWEEN 1 AND 96),
  body VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(body) BETWEEN 1 AND 96),
  original_id VARCHAR(96) COLLATE "C" CHECK (length(original_id) BETWEEN 1 AND 96),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  segment_count BIGINT NOT NULL CHECK (segment_count>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, doc_id, doc_ver),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id) REFERENCES m_document (tenant_id, doc_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, editor) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, original_id) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, body) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_document_version_01 ON m_document_version (tenant_id, digest, created_ms);
CREATE INDEX ix_document_version_02 ON m_document_version (tenant_id, editor);
CREATE INDEX ix_document_version_03 ON m_document_version (tenant_id, original_id);
CREATE INDEX ix_document_version_04 ON m_document_version (tenant_id, body);
CREATE TRIGGER guard_document_version_update BEFORE UPDATE ON m_document_version FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 03 · m_document_copy
CREATE TABLE m_document_copy (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  doc_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96),
  doc_ver BIGINT NOT NULL CHECK (doc_ver>0),
  connection_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT NOT NULL CHECK (conn_rev>0),
  remote_doc VARCHAR(192) COLLATE "C" CHECK (length(remote_doc) BETWEEN 1 AND 192 AND octet_length(remote_doc)<=512),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('queued', 'indexed', 'verified', 'failed', 'deleting', 'erased')),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, doc_id, doc_ver, connection_id, conn_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id, doc_ver) REFERENCES m_document_version (tenant_id, doc_id, doc_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('verified','erased') OR proof_ref IS NOT NULL)
);
CREATE UNIQUE INDEX uq_document_copy_01 ON m_document_copy (tenant_id, connection_id, conn_rev, remote_doc) WHERE remote_doc IS NOT NULL;
CREATE INDEX ix_document_copy_02 ON m_document_copy (tenant_id, state, changed_ms);
CREATE INDEX ix_document_copy_03 ON m_document_copy (tenant_id, connection_id, conn_rev);

-- 域 03 · m_policy_issue
CREATE TABLE m_policy_issue (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  issue_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(issue_id) BETWEEN 1 AND 96),
  doc_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96),
  doc_ver BIGINT NOT NULL CHECK (doc_ver>0),
  requested_by VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 96),
  decision_ref VARCHAR(256) COLLATE "C" CHECK (length(decision_ref) BETWEEN 1 AND 256 AND octet_length(decision_ref)<=512),
  effective_ms BIGINT CHECK (effective_ms>=0),
  scope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(scope) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'approved', 'effective', 'withdrawn', 'rejected', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, issue_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id, doc_ver) REFERENCES m_document_version (tenant_id, doc_id, doc_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requested_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, scope) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_policy_issue_01 ON m_policy_issue (tenant_id, doc_id, doc_ver, state);
CREATE INDEX ix_policy_issue_02 ON m_policy_issue (tenant_id, requested_by);
CREATE INDEX ix_policy_issue_03 ON m_policy_issue (tenant_id, scope);

-- 域 03 · m_knowledge_grant
CREATE TABLE m_knowledge_grant (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  grant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96),
  binding_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96),
  principal_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96),
  level_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (level_code IN ('whole', 'document')),
  doc_id VARCHAR(96) COLLATE "C" CHECK (length(doc_id) BETWEEN 1 AND 96),
  scope_rev BIGINT NOT NULL CHECK (scope_rev>0),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  expires_ms BIGINT CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('active', 'suspended', 'revoked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, grant_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, principal_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id) REFERENCES m_document (tenant_id, doc_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((level_code='whole' AND doc_id IS NULL) OR (level_code='document' AND doc_id IS NOT NULL)))
);
CREATE UNIQUE INDEX uq_knowledge_grant_01 ON m_knowledge_grant (tenant_id, team_id, principal_id, doc_id) WHERE level_code='document' AND state='active';
CREATE UNIQUE INDEX uq_knowledge_grant_02 ON m_knowledge_grant (tenant_id, team_id, principal_id) WHERE level_code='whole' AND state='active';
CREATE INDEX ix_knowledge_grant_03 ON m_knowledge_grant (tenant_id, team_id, binding_id, state);
CREATE INDEX ix_knowledge_grant_04 ON m_knowledge_grant (tenant_id, team_id, principal_id);
CREATE INDEX ix_knowledge_grant_05 ON m_knowledge_grant (tenant_id, binding_id);
CREATE INDEX ix_knowledge_grant_06 ON m_knowledge_grant (tenant_id, doc_id);

-- 域 04 · m_sandbox_template
CREATE TABLE m_sandbox_template (
  template_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(template_id) BETWEEN 1 AND 96),
  template_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(template_ver) BETWEEN 1 AND 64),
  provider VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(provider) BETWEEN 1 AND 64),
  region VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(region) BETWEEN 1 AND 64),
  account_scope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96),
  provider_template VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(provider_template) BETWEEN 1 AND 192 AND octet_length(provider_template)<=512),
  image_digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (image_digest ~ '^[0-9a-f]{64}$'),
  startup VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(startup) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (template_id, template_ver),
  FOREIGN KEY (startup) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_sandbox_template_01 UNIQUE (provider, account_scope, region, provider_template, template_ver)
);
CREATE INDEX ix_sandbox_template_02 ON m_sandbox_template (startup);
CREATE TRIGGER guard_sandbox_template_update BEFORE UPDATE ON m_sandbox_template FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 04 · m_runtime_suite
CREATE TABLE m_runtime_suite (
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  template_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(template_id) BETWEEN 1 AND 96),
  template_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(template_ver) BETWEEN 1 AND 64),
  adapter_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(adapter_code) BETWEEN 1 AND 64),
  adapter_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(adapter_ver) BETWEEN 1 AND 64),
  channel_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(channel_code) BETWEEN 1 AND 64),
  channel_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(channel_ver) BETWEEN 1 AND 64),
  harness_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(harness_code) BETWEEN 1 AND 64),
  harness_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(harness_ver) BETWEEN 1 AND 64),
  protocol_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(protocol_ver) BETWEEN 1 AND 64),
  storage_mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (storage_mode IN ('volume', 'copy')),
  recovery_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(recovery_ver) BETWEEN 1 AND 64),
  declaration_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (declaration_hash ~ '^[0-9a-f]{64}$'),
  suite_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (suite_hash ~ '^[0-9a-f]{64}$'),
  signed_spec VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(signed_spec) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (suite_id, suite_ver),
  FOREIGN KEY (template_id, template_ver) REFERENCES m_sandbox_template (template_id, template_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (signed_spec) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_runtime_suite_01 ON m_runtime_suite (harness_code, template_id, suite_ver);
CREATE INDEX ix_runtime_suite_02 ON m_runtime_suite (suite_hash);
CREATE INDEX ix_runtime_suite_03 ON m_runtime_suite (template_id, template_ver);
CREATE INDEX ix_runtime_suite_04 ON m_runtime_suite (signed_spec);
CREATE TRIGGER guard_runtime_suite_update BEFORE UPDATE ON m_runtime_suite FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 04 · m_suite_check
CREATE TABLE m_suite_check (
  check_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(check_id) BETWEEN 1 AND 96),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  backend VARCHAR(64) COLLATE "C" NOT NULL CHECK (backend IN ('java', 'nest')),
  backend_build VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(backend_build) BETWEEN 1 AND 192 AND octet_length(backend_build)<=512),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  policy_ok SMALLINT NOT NULL CHECK (policy_ok IN (0,1)),
  allocation_ok SMALLINT NOT NULL CHECK (allocation_ok IN (0,1)),
  hello_ok SMALLINT NOT NULL CHECK (hello_ok IN (0,1)),
  execution_ok SMALLINT NOT NULL CHECK (execution_ok IN (0,1)),
  cleanup_ok SMALLINT NOT NULL CHECK (cleanup_ok IN (0,1)),
  recovery VARCHAR(64) COLLATE "C" NOT NULL CHECK (recovery IN ('unverified', 'pass', 'fail')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (check_id),
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_suite_check_01 UNIQUE (suite_id, suite_ver, check_id)
);
CREATE INDEX ix_suite_check_02 ON m_suite_check (suite_id, suite_ver, backend, scope_hash, created_ms);
CREATE TRIGGER guard_suite_check_update BEFORE UPDATE ON m_suite_check FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 04 · m_suite_release
CREATE TABLE m_suite_release (
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  release_no BIGINT NOT NULL CHECK (release_no>0),
  check_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(check_id) BETWEEN 1 AND 96),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  action VARCHAR(64) COLLATE "C" NOT NULL CHECK (action IN ('publish', 'retire', 'revoke')),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (suite_id, suite_ver, release_no),
  FOREIGN KEY (suite_id, suite_ver, check_id) REFERENCES m_suite_check (suite_id, suite_ver, check_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (actor) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_suite_release_01 ON m_suite_release (scope_hash, created_ms);
CREATE INDEX ix_suite_release_02 ON m_suite_release (actor);
CREATE TRIGGER guard_suite_release_update BEFORE UPDATE ON m_suite_release FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 04 · m_allowed_suite
CREATE TABLE m_allowed_suite (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  limits VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(limits) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'blocked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, suite_id, suite_ver),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, limits) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_allowed_suite_01 ON m_allowed_suite (tenant_id, state, changed_ms);
CREATE INDEX ix_allowed_suite_02 ON m_allowed_suite (suite_id, suite_ver);
CREATE INDEX ix_allowed_suite_03 ON m_allowed_suite (tenant_id, limits);

-- 域 04 · m_environment
CREATE TABLE m_environment (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  environment_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96),
  env_ver BIGINT NOT NULL CHECK (env_ver>0),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  name VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  step_limit BIGINT NOT NULL CHECK (step_limit>0),
  policy VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(policy) BETWEEN 1 AND 96),
  policy_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (policy_hash ~ '^[0-9a-f]{64}$'),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, environment_id, env_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, suite_id, suite_ver) REFERENCES m_allowed_suite (tenant_id, suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_environment_01 UNIQUE (tenant_id, team_id, environment_id, env_ver, suite_id, suite_ver)
);
CREATE INDEX ix_environment_02 ON m_environment (tenant_id, team_id, suite_id, suite_ver, created_ms);
CREATE INDEX ix_environment_03 ON m_environment (tenant_id, suite_id, suite_ver);
CREATE INDEX ix_environment_04 ON m_environment (tenant_id, team_id, policy);
CREATE TRIGGER guard_environment_update BEFORE UPDATE ON m_environment FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 04 · m_environment_access
CREATE TABLE m_environment_access (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  environment_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96),
  env_ver BIGINT NOT NULL CHECK (env_ver>0),
  is_default SMALLINT NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('available', 'retired', 'revoked')),
  auth_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(auth_ref) BETWEEN 1 AND 256 AND octet_length(auth_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, environment_id, env_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, environment_id, env_ver) REFERENCES m_environment (tenant_id, team_id, environment_id, env_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (is_default=0 OR state='available')
);
CREATE UNIQUE INDEX uq_environment_access_01 ON m_environment_access (tenant_id, team_id, is_default) WHERE is_default=1;
CREATE INDEX ix_environment_access_02 ON m_environment_access (tenant_id, team_id, state, changed_ms);

-- 域 04 · m_deployment_default
CREATE TABLE m_deployment_default (
  default_slot VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(default_slot) BETWEEN 1 AND 64),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  enabled SMALLINT NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (default_slot),
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_deployment_default_01 ON m_deployment_default (suite_id, suite_ver);

-- 域 05 · m_model_config
CREATE TABLE m_model_config (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  model_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(model_id) BETWEEN 1 AND 96),
  model_ver BIGINT NOT NULL CHECK (model_ver>0),
  provider_model VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(provider_model) BETWEEN 1 AND 192 AND octet_length(provider_model)<=512),
  connection_id VARCHAR(96) COLLATE "C" CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT CHECK (conn_rev>0),
  mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (mode IN ('local', 'remote')),
  context_tokens BIGINT NOT NULL CHECK (context_tokens>0),
  config VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(config) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, model_id, model_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, config) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((mode='local' AND connection_id IS NULL AND conn_rev IS NULL) OR (mode='remote' AND connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
);
CREATE INDEX ix_model_config_01 ON m_model_config (tenant_id, team_id, connection_id, conn_rev);
CREATE INDEX ix_model_config_02 ON m_model_config (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_model_config_03 ON m_model_config (tenant_id, team_id, config);
CREATE TRIGGER guard_model_config_update BEFORE UPDATE ON m_model_config FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 05 · m_soul_version
CREATE TABLE m_soul_version (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  soul_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(soul_id) BETWEEN 1 AND 96),
  soul_ver BIGINT NOT NULL CHECK (soul_ver>0),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  visibility VARCHAR(64) COLLATE "C" NOT NULL CHECK (visibility IN ('private', 'team')),
  name VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  body VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(body) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, soul_id, soul_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_soul_version_01 ON m_soul_version (tenant_id, team_id, owner_id, visibility, created_ms);
CREATE INDEX ix_soul_version_02 ON m_soul_version (tenant_id, team_id, body);
CREATE TRIGGER guard_soul_version_update BEFORE UPDATE ON m_soul_version FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 05 · m_skill_draft
CREATE TABLE m_skill_draft (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  draft_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(draft_id) BETWEEN 1 AND 96),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  skill_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 96),
  base_ver BIGINT CHECK (base_ver>0),
  manifest VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(manifest) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('editing', 'submitted', 'closed')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, draft_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, manifest) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_skill_draft_01 ON m_skill_draft (tenant_id, team_id, owner_id, state, changed_ms);
CREATE INDEX ix_skill_draft_02 ON m_skill_draft (tenant_id, team_id, manifest);

-- 域 05 · m_skill_version
CREATE TABLE m_skill_version (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  skill_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 96),
  skill_ver BIGINT NOT NULL CHECK (skill_ver>0),
  draft_id VARCHAR(96) COLLATE "C" CHECK (length(draft_id) BETWEEN 1 AND 96),
  manifest_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  definition VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(definition) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  draft_rev BIGINT CHECK (draft_rev>0),
  source_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (source_kind IN ('direct','draft','legacy-unknown')),
  PRIMARY KEY (tenant_id, team_id, skill_id, skill_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, definition) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_skill_version_01 UNIQUE (tenant_id, team_id, draft_id),
  CHECK ((source_kind='draft' AND draft_id IS NOT NULL AND draft_rev IS NOT NULL) OR (source_kind IN ('direct','legacy-unknown') AND draft_id IS NULL AND draft_rev IS NULL))
);
CREATE INDEX ix_skill_version_02 ON m_skill_version (tenant_id, team_id, definition);
CREATE TRIGGER guard_skill_version_update BEFORE UPDATE ON m_skill_version FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 05 · m_skill_file
CREATE TABLE m_skill_file (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  skill_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 96),
  skill_ver BIGINT NOT NULL CHECK (skill_ver>0),
  path_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (path_hash ~ '^[0-9a-f]{64}$'),
  path_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(path_ref) BETWEEN 1 AND 256 AND octet_length(path_ref)<=512),
  content_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96),
  usage_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (usage_kind IN ('prompt', 'reference', 'original')),
  media VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(media) BETWEEN 1 AND 64),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, skill_id, skill_ver, path_hash),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, skill_id, skill_ver) REFERENCES m_skill_version (tenant_id, team_id, skill_id, skill_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, content_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_skill_file_01 ON m_skill_file (tenant_id, team_id, content_id, usage_kind);
CREATE TRIGGER guard_skill_file_update BEFORE UPDATE ON m_skill_file FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 05 · m_skill_receipt
CREATE TABLE m_skill_receipt (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  receipt_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  origin VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(origin) BETWEEN 1 AND 64),
  file_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  content_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('ready', 'used', 'expired', 'revoked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, receipt_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, content_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_skill_receipt_01 ON m_skill_receipt (tenant_id, team_id, actor, state, expires_ms);
CREATE INDEX ix_skill_receipt_02 ON m_skill_receipt (tenant_id, team_id, content_id);

-- 域 05 · m_tool_definition
CREATE TABLE m_tool_definition (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  tool_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96),
  tool_ver BIGINT NOT NULL CHECK (tool_ver>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('managed', 'upstream', 'example')),
  method_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(method_code) BETWEEN 1 AND 64),
  connection_id VARCHAR(96) COLLATE "C" CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT CHECK (conn_rev>0),
  risk VARCHAR(64) COLLATE "C" NOT NULL CHECK (risk IN ('read', 'write', 'high')),
  mapping VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(mapping) BETWEEN 1 AND 96),
  definition_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (definition_hash ~ '^[0-9a-f]{64}$'),
  approved SMALLINT NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, tool_id, tool_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, mapping) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='example' AND connection_id IS NULL AND conn_rev IS NULL) OR (kind<>'example' AND connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
);
CREATE INDEX ix_tool_definition_01 ON m_tool_definition (tenant_id, team_id, connection_id, conn_rev, approved);
CREATE INDEX ix_tool_definition_02 ON m_tool_definition (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_tool_definition_03 ON m_tool_definition (tenant_id, team_id, mapping);
CREATE TRIGGER guard_tool_definition_update BEFORE UPDATE ON m_tool_definition FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 05 · m_service_version
CREATE TABLE m_service_version (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  service_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(service_id) BETWEEN 1 AND 96),
  service_ver BIGINT NOT NULL CHECK (service_ver>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('managed', 'upstream')),
  name VARCHAR(48) COLLATE "C" NOT NULL CHECK (length(name) BETWEEN 1 AND 48),
  description VARCHAR(180) COLLATE "C" CHECK (length(description) BETWEEN 1 AND 180),
  spec_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (spec_hash ~ '^[0-9a-f]{64}$'),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, service_id, service_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_service_version_01 ON m_service_version (tenant_id, team_id, name, created_ms);
CREATE TRIGGER guard_service_version_update BEFORE UPDATE ON m_service_version FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 05 · m_service_tool
CREATE TABLE m_service_tool (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  service_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(service_id) BETWEEN 1 AND 96),
  service_ver BIGINT NOT NULL CHECK (service_ver>0),
  tool_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96),
  tool_ver BIGINT NOT NULL CHECK (tool_ver>0),
  position BIGINT NOT NULL CHECK (position>0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, service_id, service_ver, tool_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, service_id, service_ver) REFERENCES m_service_version (tenant_id, team_id, service_id, service_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_service_tool_01 UNIQUE (tenant_id, team_id, service_id, service_ver, position)
);
CREATE INDEX ix_service_tool_02 ON m_service_tool (tenant_id, team_id, tool_id, tool_ver);
CREATE TRIGGER guard_service_tool_update BEFORE UPDATE ON m_service_tool FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 05 · m_asset_access
CREATE TABLE m_asset_access (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('soul', 'skill', 'model', 'tool', 'service')),
  asset_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96),
  asset_ver BIGINT NOT NULL CHECK (asset_ver>0),
  name_key VARCHAR(64) COLLATE "C" NOT NULL CHECK (name_key ~ '^[0-9a-f]{64}$'),
  access_rev BIGINT NOT NULL CHECK (access_rev>0),
  policy_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96),
  policy_rev BIGINT NOT NULL CHECK (policy_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('draft', 'active', 'blocked', 'retired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, kind, asset_id, asset_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy_id, policy_rev) REFERENCES m_access_policy (tenant_id, team_id, policy_id, policy_rev) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_asset_access_01 ON m_asset_access (tenant_id, team_id, name_key) WHERE kind='service' AND state='active';
CREATE INDEX ix_asset_access_02 ON m_asset_access (tenant_id, team_id, kind, state, changed_ms);
CREATE INDEX ix_asset_access_03 ON m_asset_access (tenant_id, team_id, policy_id, policy_rev);

-- 域 05 · m_external_access
CREATE TABLE m_external_access (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  grant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96),
  app_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(app_id) BETWEEN 1 AND 96),
  service_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(service_id) BETWEEN 1 AND 96),
  service_ver BIGINT NOT NULL CHECK (service_ver>0),
  identity_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(identity_ref) BETWEEN 1 AND 256 AND octet_length(identity_ref)<=512),
  requester VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(requester) BETWEEN 1 AND 96),
  reviewer VARCHAR(96) COLLATE "C" CHECK (length(reviewer) BETWEEN 1 AND 96),
  scope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(scope) BETWEEN 1 AND 96),
  daily_limit BIGINT NOT NULL CHECK (daily_limit>0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'active', 'revoked', 'rejected', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, grant_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, app_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, service_id, service_ver) REFERENCES m_service_version (tenant_id, team_id, service_id, service_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, requester) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, reviewer) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, scope) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (reviewer IS NULL OR reviewer<>requester),
  CHECK (state<>'active' OR reviewer IS NOT NULL),
  CHECK (daily_limit<=1000 AND expires_ms>created_ms AND expires_ms-created_ms<=7776000000)
);
CREATE INDEX ix_external_access_01 ON m_external_access (tenant_id, team_id, app_id, service_id, service_ver, state);
CREATE INDEX ix_external_access_02 ON m_external_access (tenant_id, team_id, service_id, service_ver);
CREATE INDEX ix_external_access_03 ON m_external_access (tenant_id, team_id, requester);
CREATE INDEX ix_external_access_04 ON m_external_access (tenant_id, team_id, reviewer);
CREATE INDEX ix_external_access_05 ON m_external_access (tenant_id, team_id, scope);

-- 域 05 · m_gateway_call
CREATE TABLE m_gateway_call (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  gateway_call_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(gateway_call_id) BETWEEN 1 AND 96),
  grant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96),
  request_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  tool_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96),
  tool_ver BIGINT NOT NULL CHECK (tool_ver>0),
  utc_day BIGINT NOT NULL CHECK (utc_day>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('reserved', 'sent', 'done', 'denied', 'unknown')),
  receipt_ref VARCHAR(256) COLLATE "C" CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND octet_length(receipt_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, gateway_call_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, grant_id) REFERENCES m_external_access (tenant_id, team_id, grant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_gateway_call_01 UNIQUE (tenant_id, team_id, grant_id, request_id)
);
CREATE INDEX ix_gateway_call_02 ON m_gateway_call (tenant_id, team_id, grant_id, utc_day, state);
CREATE INDEX ix_gateway_call_03 ON m_gateway_call (tenant_id, team_id, tool_id, tool_ver);

-- 域 06 · m_agent
CREATE TABLE m_agent (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(agent_code) BETWEEN 1 AND 64),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  release_rev BIGINT NOT NULL DEFAULT 1 CHECK (release_rev>0),
  check_rev BIGINT NOT NULL DEFAULT 1 CHECK (check_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('editing', 'live', 'offline', 'archived')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  dr_editor VARCHAR(96) COLLATE "C" CHECK (length(dr_editor) BETWEEN 1 AND 96),
  dr_base_ver BIGINT CHECK (dr_base_ver>0),
  dr_name VARCHAR(36) COLLATE "C" CHECK (length(dr_name) BETWEEN 1 AND 36),
  dr_config VARCHAR(96) COLLATE "C" CHECK (length(dr_config) BETWEEN 1 AND 96),
  dr_draft_hash VARCHAR(64) COLLATE "C" CHECK (dr_draft_hash ~ '^[0-9a-f]{64}$'),
  dr_created_ms BIGINT CHECK (dr_created_ms>=0),
  dr_rev BIGINT CHECK (dr_rev>0),
  dr_changed_ms BIGINT CHECK (dr_changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_agent_01 UNIQUE (tenant_id, team_id, agent_code),
  FOREIGN KEY (tenant_id, team_id, dr_editor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, dr_config) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((dr_editor IS NULL AND dr_base_ver IS NULL AND dr_name IS NULL AND dr_config IS NULL AND dr_draft_hash IS NULL AND dr_created_ms IS NULL AND dr_rev IS NULL AND dr_changed_ms IS NULL) OR (dr_editor IS NOT NULL AND dr_name IS NOT NULL AND dr_config IS NOT NULL AND dr_draft_hash IS NOT NULL AND dr_created_ms IS NOT NULL AND dr_rev IS NOT NULL AND dr_changed_ms IS NOT NULL))
);
CREATE INDEX ix_agent_02 ON m_agent (tenant_id, team_id, owner_id, state);
CREATE TRIGGER guard_agent_update BEFORE UPDATE ON m_agent FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.agent_id IS DISTINCT FROM NEW.agent_id)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_agent_delete BEFORE DELETE ON m_agent FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE INDEX ix_agent_03 ON m_agent(tenant_id,team_id,dr_config);
CREATE INDEX ix_agent_04 ON m_agent(tenant_id,team_id,dr_editor);

-- 域 06 · m_review_request
CREATE TABLE m_review_request (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  review_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(review_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('agent', 'pilot', 'rollback', 'rule', 'asset', 'transfer', 'site', 'staff')),
  target_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96),
  target_rev BIGINT NOT NULL CHECK (target_rev>0),
  basis_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (basis_hash ~ '^[0-9a-f]{64}$'),
  requester VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(requester) BETWEEN 1 AND 96),
  reviewer VARCHAR(96) COLLATE "C" CHECK (length(reviewer) BETWEEN 1 AND 96),
  audience VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(audience) BETWEEN 1 AND 96),
  decision_ref VARCHAR(256) COLLATE "C" CHECK (length(decision_ref) BETWEEN 1 AND 256 AND octet_length(decision_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'withdrawn', 'invalid')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, review_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, requester) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, reviewer) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, audience) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (reviewer IS NULL OR reviewer<>requester),
  CHECK (state NOT IN ('approved','rejected') OR decision_ref IS NOT NULL)
);
CREATE INDEX ix_review_request_01 ON m_review_request (tenant_id, team_id, reviewer, state, created_ms);
CREATE INDEX ix_review_request_02 ON m_review_request (tenant_id, team_id, kind, target_id, target_rev);
CREATE INDEX ix_review_request_03 ON m_review_request (tenant_id, team_id, requester);
CREATE INDEX ix_review_request_04 ON m_review_request (tenant_id, team_id, audience);

-- 域 06 · m_agent_release
CREATE TABLE m_agent_release (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  source_rev BIGINT NOT NULL CHECK (source_rev>0),
  copied_ver BIGINT CHECK (copied_ver>0),
  review_id VARCHAR(96) COLLATE "C" CHECK (length(review_id) BETWEEN 1 AND 96),
  model_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(model_id) BETWEEN 1 AND 96),
  model_ver BIGINT NOT NULL CHECK (model_ver>0),
  environment_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96),
  env_ver BIGINT NOT NULL CHECK (env_ver>0),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  use_kb SMALLINT NOT NULL DEFAULT 0 CHECK (use_kb IN (0,1)),
  spec VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(spec) BETWEEN 1 AND 96),
  release_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (release_hash ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id, agent_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, review_id) REFERENCES m_review_request (tenant_id, team_id, review_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, model_id, model_ver) REFERENCES m_model_config (tenant_id, team_id, model_id, model_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, environment_id, env_ver, suite_id, suite_ver) REFERENCES m_environment (tenant_id, team_id, environment_id, env_ver, suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (copied_ver IS NULL OR copied_ver<agent_ver),
  CONSTRAINT uq_agent_release_01 UNIQUE (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver)
);
CREATE INDEX ix_agent_release_02 ON m_agent_release (tenant_id, team_id, environment_id, env_ver, created_ms);
CREATE INDEX ix_agent_release_03 ON m_agent_release (tenant_id, team_id, model_id, model_ver);
CREATE INDEX ix_agent_release_04 ON m_agent_release (tenant_id, team_id, review_id);
CREATE INDEX ix_agent_release_05 ON m_agent_release (tenant_id, team_id, spec);
CREATE TRIGGER guard_agent_release_update BEFORE UPDATE ON m_agent_release FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 06 · m_release_asset
CREATE TABLE m_release_asset (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('soul', 'skill', 'tool', 'service')),
  asset_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96),
  asset_ver BIGINT NOT NULL CHECK (asset_ver>0),
  slot_no BIGINT NOT NULL CHECK (slot_no>0),
  binding VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id, agent_ver, kind, asset_id, slot_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, kind, asset_id, asset_ver) REFERENCES m_asset_access (tenant_id, team_id, kind, asset_id, asset_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, binding) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_release_asset_01 UNIQUE (tenant_id, team_id, agent_id, agent_ver, kind, slot_no)
);
CREATE INDEX ix_release_asset_02 ON m_release_asset (tenant_id, team_id, kind, asset_id, asset_ver);
CREATE INDEX ix_release_asset_03 ON m_release_asset (tenant_id, team_id, binding);
CREATE TRIGGER guard_release_asset_update BEFORE UPDATE ON m_release_asset FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 06 · m_collaboration_link
CREATE TABLE m_collaboration_link (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  link_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('local', 'remote')),
  target_id VARCHAR(96) COLLATE "C" CHECK (length(target_id) BETWEEN 1 AND 96),
  target_ver BIGINT CHECK (target_ver>0),
  connection_id VARCHAR(96) COLLATE "C" CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT CHECK (conn_rev>0),
  required_flag SMALLINT NOT NULL CHECK (required_flag IN (0,1)),
  contract VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(contract) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id, agent_ver, link_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, target_id, target_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, contract) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='local' AND target_id IS NOT NULL AND target_ver IS NOT NULL AND connection_id IS NULL AND conn_rev IS NULL) OR (kind='remote' AND target_id IS NULL AND target_ver IS NULL AND connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
);
CREATE INDEX ix_collaboration_link_01 ON m_collaboration_link (tenant_id, team_id, target_id, target_ver);
CREATE INDEX ix_collaboration_link_02 ON m_collaboration_link (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_collaboration_link_03 ON m_collaboration_link (tenant_id, team_id, contract);
CREATE TRIGGER guard_collaboration_link_update BEFORE UPDATE ON m_collaboration_link FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 06 · m_release_scope
CREATE TABLE m_release_scope (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  scope_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  lane VARCHAR(64) COLLATE "C" NOT NULL CHECK (lane IN ('live', 'pilot')),
  audience VARCHAR(64) COLLATE "C" NOT NULL CHECK (audience IN ('owner', 'team', 'list')),
  policy VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(policy) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'closed', 'revoked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, scope_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_release_scope_01 ON m_release_scope (tenant_id, team_id, agent_id, lane) WHERE state='open';
CREATE INDEX ix_release_scope_02 ON m_release_scope (tenant_id, team_id, agent_id, agent_ver, state);
CREATE INDEX ix_release_scope_03 ON m_release_scope (tenant_id, team_id, policy);

-- 域 06 · m_catalog_item
CREATE TABLE m_catalog_item (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  item_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(item_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('agent', 'soul', 'skill', 'mcp', 'legacy_knowledge', 'site')),
  source_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(source_id) BETWEEN 1 AND 96),
  source_ver BIGINT NOT NULL CHECK (source_ver>0),
  offer VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(offer) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('offered', 'blocked', 'withdrawn')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, item_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, offer) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_catalog_item_01 UNIQUE (tenant_id, team_id, item_id, kind)
);
CREATE INDEX ix_catalog_item_02 ON m_catalog_item (tenant_id, team_id, kind, state, created_ms);
CREATE INDEX ix_catalog_item_03 ON m_catalog_item (tenant_id, team_id, offer);

-- 域 06 · m_transfer
CREATE TABLE m_transfer (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  transfer_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(transfer_id) BETWEEN 1 AND 96),
  item_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(item_id) BETWEEN 1 AND 96),
  recipient_team VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(recipient_team) BETWEEN 1 AND 96),
  recipient_member VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(recipient_member) BETWEEN 1 AND 96),
  command_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(command_id) BETWEEN 1 AND 96),
  mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (mode IN ('reference', 'copy', 'instructions')),
  review_id VARCHAR(96) COLLATE "C" CHECK (length(review_id) BETWEEN 1 AND 96),
  target_id VARCHAR(96) COLLATE "C" CHECK (length(target_id) BETWEEN 1 AND 96),
  receipt_ref VARCHAR(256) COLLATE "C" CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND octet_length(receipt_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('requested', 'approved', 'delivered', 'rejected', 'revoked', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, transfer_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, item_id) REFERENCES m_catalog_item (tenant_id, team_id, item_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recipient_team) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recipient_team, recipient_member) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, review_id) REFERENCES m_review_request (tenant_id, team_id, review_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'delivered' OR receipt_ref IS NOT NULL),
  CONSTRAINT uq_transfer_01 UNIQUE (tenant_id, team_id, item_id, recipient_team, command_id)
);
CREATE INDEX ix_transfer_02 ON m_transfer (tenant_id, recipient_team, state);
CREATE INDEX ix_transfer_03 ON m_transfer (tenant_id, recipient_team, recipient_member);
CREATE INDEX ix_transfer_04 ON m_transfer (tenant_id, team_id, review_id);

-- 域 07 · m_conversation
CREATE TABLE m_conversation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  channel VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(channel) BETWEEN 1 AND 64),
  title_id VARCHAR(96) COLLATE "C" CHECK (length(title_id) BETWEEN 1 AND 96),
  pinned SMALLINT NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  sort_order BIGINT NOT NULL DEFAULT 0 CHECK (sort_order>=0),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  binding_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (binding_hash ~ '^[0-9a-f]{64}$'),
  current_round BIGINT NOT NULL DEFAULT 0 CHECK (current_round>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'readonly', 'archived')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, session_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, title_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (current_round<=100),
  CONSTRAINT uq_conversation_01 UNIQUE (tenant_id, team_id, session_id, agent_id, agent_ver)
);
CREATE INDEX ix_conversation_02 ON m_conversation (tenant_id, team_id, owner_id, state, pinned, sort_order, changed_ms);
CREATE INDEX ix_conversation_03 ON m_conversation (tenant_id, team_id, agent_id, agent_ver);
CREATE INDEX ix_conversation_04 ON m_conversation (tenant_id, team_id, title_id);
CREATE TRIGGER guard_conversation_update BEFORE UPDATE ON m_conversation FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.owner_id IS DISTINCT FROM NEW.owner_id OR OLD.channel IS DISTINCT FROM NEW.channel OR OLD.agent_id IS DISTINCT FROM NEW.agent_id OR OLD.agent_ver IS DISTINCT FROM NEW.agent_ver OR OLD.binding_hash IS DISTINCT FROM NEW.binding_hash)
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_session_binding
CREATE TABLE m_session_binding (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  path_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(path_id) BETWEEN 1 AND 96),
  parent_path VARCHAR(96) COLLATE "C" CHECK (length(parent_path) BETWEEN 1 AND 96),
  link_id VARCHAR(96) COLLATE "C" CHECK (length(link_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  environment_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(environment_id) BETWEEN 1 AND 96),
  env_ver BIGINT NOT NULL CHECK (env_ver>0),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  declaration_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (declaration_hash ~ '^[0-9a-f]{64}$'),
  suite_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (suite_hash ~ '^[0-9a-f]{64}$'),
  auth_rev BIGINT NOT NULL CHECK (auth_rev>0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, session_id, path_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id) REFERENCES m_conversation (tenant_id, team_id, session_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, parent_path) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((parent_path IS NULL AND link_id IS NULL AND path_id='root') OR (parent_path IS NOT NULL AND link_id IS NOT NULL AND path_id<>parent_path AND path_id<>'root'))),
  CONSTRAINT uq_session_binding_03 UNIQUE (tenant_id, team_id, session_id, path_id, agent_id, agent_ver)
);
CREATE UNIQUE INDEX uq_session_binding_01 ON m_session_binding (tenant_id, team_id, session_id) WHERE parent_path IS NULL;
CREATE UNIQUE INDEX uq_session_binding_02 ON m_session_binding (tenant_id, team_id, session_id, parent_path, link_id) WHERE parent_path IS NOT NULL;
CREATE INDEX ix_session_binding_04 ON m_session_binding (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver);
CREATE TRIGGER guard_session_binding_update BEFORE UPDATE ON m_session_binding FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_job
CREATE TABLE m_job (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  round_no BIGINT NOT NULL CHECK (round_no>0),
  entry_path VARCHAR(96) COLLATE "C" NOT NULL DEFAULT 'root' CHECK (length(entry_path) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  current_attempt BIGINT NOT NULL DEFAULT 1 CHECK (current_attempt>0),
  next_seq BIGINT NOT NULL DEFAULT 1 CHECK (next_seq>0),
  auth_rev BIGINT NOT NULL CHECK (auth_rev>0),
  context_set VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(context_set) BETWEEN 1 AND 96),
  closed_ms BIGINT CHECK (closed_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, agent_id, agent_ver) REFERENCES m_conversation (tenant_id, team_id, session_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, entry_path, agent_id, agent_ver) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, context_set) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (entry_path='root' AND round_no<=100),
  CONSTRAINT uq_job_01 UNIQUE (tenant_id, team_id, session_id, round_no),
  CONSTRAINT uq_job_03 UNIQUE (tenant_id, team_id, session_id, job_id)
);
CREATE UNIQUE INDEX uq_job_02 ON m_job (tenant_id, team_id, session_id) WHERE closed_ms IS NULL;
CREATE INDEX ix_job_04 ON m_job (tenant_id, team_id, agent_id, created_ms);
CREATE INDEX ix_job_05 ON m_job (tenant_id, team_id, context_set);
CREATE TRIGGER guard_job_update BEFORE UPDATE ON m_job FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.round_no IS DISTINCT FROM NEW.round_no OR OLD.entry_path IS DISTINCT FROM NEW.entry_path OR OLD.agent_id IS DISTINCT FROM NEW.agent_id OR OLD.agent_ver IS DISTINCT FROM NEW.agent_ver)
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_submission
CREATE TABLE m_submission (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  channel VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(channel) BETWEEN 1 AND 64),
  submission_id VARCHAR(128) COLLATE "C" NOT NULL CHECK (length(submission_id) BETWEEN 1 AND 128),
  platform_seq BIGINT NOT NULL DEFAULT 0 CHECK (platform_seq>=0),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  contract_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(contract_ver) BETWEEN 1 AND 64),
  request_body VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(request_body) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, channel, submission_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, request_body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (platform_seq=0),
  CONSTRAINT uq_submission_01 UNIQUE (tenant_id, team_id, job_id)
);
CREATE INDEX ix_submission_02 ON m_submission (tenant_id, team_id, session_id, created_ms);
CREATE INDEX ix_submission_03 ON m_submission (tenant_id, team_id, request_body);
CREATE TRIGGER guard_submission_update BEFORE UPDATE ON m_submission FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_inbound_message
CREATE TABLE m_inbound_message (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  connection_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT NOT NULL CHECK (conn_rev>0),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  message_id VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(message_id) BETWEEN 1 AND 192 AND octet_length(message_id)<=512),
  context_id VARCHAR(192) COLLATE "C" CHECK (length(context_id) BETWEEN 1 AND 192 AND octet_length(context_id)<=512),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  public_task VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(public_task) BETWEEN 1 AND 192 AND octet_length(public_task)<=512),
  terminal_ref VARCHAR(256) COLLATE "C" CHECK (length(terminal_ref) BETWEEN 1 AND 256 AND octet_length(terminal_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, connection_id, agent_id, message_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_inbound_message_01 UNIQUE (tenant_id, team_id, public_task),
  CONSTRAINT uq_inbound_message_02 UNIQUE (tenant_id, team_id, job_id)
);
CREATE INDEX ix_inbound_message_03 ON m_inbound_message (tenant_id, team_id, agent_id, agent_ver);
CREATE INDEX ix_inbound_message_04 ON m_inbound_message (tenant_id, connection_id, conn_rev);
CREATE TRIGGER guard_inbound_message_update BEFORE UPDATE ON m_inbound_message FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.actor IS DISTINCT FROM NEW.actor OR OLD.connection_id IS DISTINCT FROM NEW.connection_id OR OLD.agent_id IS DISTINCT FROM NEW.agent_id OR OLD.message_id IS DISTINCT FROM NEW.message_id OR OLD.conn_rev IS DISTINCT FROM NEW.conn_rev OR OLD.agent_ver IS DISTINCT FROM NEW.agent_ver OR OLD.context_id IS DISTINCT FROM NEW.context_id OR OLD.request_hash IS DISTINCT FROM NEW.request_hash OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.public_task IS DISTINCT FROM NEW.public_task OR (OLD.terminal_ref IS NOT NULL AND OLD.terminal_ref IS DISTINCT FROM NEW.terminal_ref))
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_job_attempt
CREATE TABLE m_job_attempt (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('scheduled', 'queued', 'leasing', 'running', 'finalizing', 'unknown', 'approval', 'paused', 'done', 'error', 'cancelled', 'rejected')),
  due_ms BIGINT CHECK (due_ms>=0),
  stop_requested SMALLINT NOT NULL DEFAULT 0 CHECK (stop_requested IN (0,1)),
  claimed_ms BIGINT CHECK (claimed_ms>=0),
  successor BIGINT CHECK (successor>0),
  finished_ms BIGINT CHECK (finished_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  dc_path_kind VARCHAR(64) COLLATE "C" CHECK (dc_path_kind IN ('unclaimed', 'executed')),
  dc_proof_ref VARCHAR(256) COLLATE "C" CHECK (length(dc_proof_ref) BETWEEN 1 AND 256 AND octet_length(dc_proof_ref)<=512),
  dc_final_seq BIGINT CHECK (dc_final_seq>0),
  dc_created_ms BIGINT CHECK (dc_created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (successor IS NULL OR (successor=attempt+1 AND finished_ms IS NOT NULL)),
  CHECK (state NOT IN ('done','error','cancelled','rejected') OR finished_ms IS NOT NULL),
  CHECK (dc_path_kind<>'unclaimed' OR state<>'done'),
  CHECK ((dc_path_kind IS NULL AND dc_proof_ref IS NULL AND dc_final_seq IS NULL AND dc_created_ms IS NULL AND NOT (state IN ('done','error','cancelled','rejected'))) OR (dc_path_kind IS NOT NULL AND dc_proof_ref IS NOT NULL AND dc_final_seq IS NOT NULL AND dc_created_ms IS NOT NULL AND state IN ('done','error','cancelled','rejected') AND finished_ms IS NOT NULL AND successor IS NULL))
);
CREATE INDEX ix_job_attempt_01 ON m_job_attempt (tenant_id, team_id, state, due_ms, job_id);
CREATE INDEX ix_job_attempt_02 ON m_job_attempt (state, due_ms, tenant_id, team_id);
CREATE TRIGGER lock_job_attempt BEFORE UPDATE ON m_job_attempt FOR EACH ROW WHEN (OLD.dc_path_kind IS NOT NULL AND (NEW.state IS DISTINCT FROM OLD.state OR NEW.dc_path_kind IS DISTINCT FROM OLD.dc_path_kind OR NEW.dc_proof_ref IS DISTINCT FROM OLD.dc_proof_ref OR NEW.dc_final_seq IS DISTINCT FROM OLD.dc_final_seq OR NEW.dc_created_ms IS DISTINCT FROM OLD.dc_created_ms OR NEW.finished_ms IS DISTINCT FROM OLD.finished_ms OR NEW.successor IS DISTINCT FROM OLD.successor OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.team_id IS DISTINCT FROM OLD.team_id OR NEW.job_id IS DISTINCT FROM OLD.job_id OR NEW.attempt IS DISTINCT FROM OLD.attempt)) EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_job_lease
CREATE TABLE m_job_lease (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  job_epoch BIGINT NOT NULL CHECK (job_epoch>0),
  lease_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(lease_id) BETWEEN 1 AND 96),
  holder_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(holder_id) BETWEEN 1 AND 96),
  heartbeat_ms BIGINT NOT NULL CHECK (heartbeat_ms>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  ended_ms BIGINT CHECK (ended_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt, job_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (expires_ms>heartbeat_ms),
  CHECK (ended_ms IS NULL OR ended_ms>=heartbeat_ms),
  CONSTRAINT uq_job_lease_02 UNIQUE (tenant_id, team_id, lease_id)
);
CREATE UNIQUE INDEX uq_job_lease_01 ON m_job_lease (tenant_id, team_id, job_id) WHERE ended_ms IS NULL;
CREATE INDEX ix_job_lease_03 ON m_job_lease (tenant_id, team_id, expires_ms, job_id) WHERE ended_ms IS NULL;
CREATE TRIGGER guard_job_lease_update BEFORE UPDATE ON m_job_lease FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.job_epoch IS DISTINCT FROM NEW.job_epoch OR OLD.lease_id IS DISTINCT FROM NEW.lease_id OR OLD.holder_id IS DISTINCT FROM NEW.holder_id OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS DISTINCT FROM NEW.ended_ms))
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_task_step
CREATE TABLE m_task_step (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  step_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(step_id) BETWEEN 1 AND 96),
  ordinal BIGINT NOT NULL CHECK (ordinal>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('generate', 'delegate', 'tool', 'operation', 'retrieval', 'delivery')),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  result_id VARCHAR(96) COLLATE "C" CHECK (length(result_id) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('planned', 'sent', 'accepted', 'confirmed', 'rejected', 'unknown', 'skipped')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, step_id, ordinal),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, result_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'confirmed' OR proof_ref IS NOT NULL),
  CONSTRAINT uq_task_step_03 UNIQUE (tenant_id, team_id, job_id, step_id, ordinal, kind)
);
CREATE INDEX ix_task_step_01 ON m_task_step (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_task_step_02 ON m_task_step (tenant_id, team_id, result_id);
CREATE TRIGGER guard_task_step_update BEFORE UPDATE ON m_task_step FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.step_id IS DISTINCT FROM NEW.step_id OR OLD.ordinal IS DISTINCT FROM NEW.ordinal OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.request_hash IS DISTINCT FROM NEW.request_hash)
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_job_wait
CREATE TABLE m_job_wait (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  wait_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(wait_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  reason VARCHAR(64) COLLATE "C" NOT NULL CHECK (reason IN ('approval', 'material', 'auth', 'rebuild', 'manual', 'collaboration')),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  auth_rev BIGINT NOT NULL CHECK (auth_rev>0),
  required_set VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(required_set) BETWEEN 1 AND 96),
  manifest_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('collecting', 'blocked', 'ready', 'consumed', 'cancelled')),
  next_attempt BIGINT CHECK (next_attempt>0),
  published_ms BIGINT CHECK (published_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, wait_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, required_set) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (next_attempt IS NULL OR (state='consumed' AND next_attempt=attempt+1)),
  CONSTRAINT uq_job_wait_01 UNIQUE (tenant_id, team_id, job_id, attempt, wait_id),
  CONSTRAINT uq_job_wait_02 UNIQUE (tenant_id, team_id, job_id, wait_id)
);
CREATE UNIQUE INDEX uq_job_wait_03 ON m_job_wait (tenant_id, team_id, job_id, next_attempt) WHERE next_attempt IS NOT NULL;
CREATE INDEX ix_job_wait_04 ON m_job_wait (tenant_id, team_id, actor, state, changed_ms);
CREATE INDEX ix_job_wait_05 ON m_job_wait (tenant_id, team_id, required_set);
CREATE TRIGGER guard_job_wait_update BEFORE UPDATE ON m_job_wait FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.wait_id IS DISTINCT FROM NEW.wait_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.reason IS DISTINCT FROM NEW.reason OR OLD.actor IS DISTINCT FROM NEW.actor OR OLD.auth_rev IS DISTINCT FROM NEW.auth_rev OR OLD.manifest_hash IS DISTINCT FROM NEW.manifest_hash OR OLD.required_set IS DISTINCT FROM NEW.required_set OR (OLD.next_attempt IS NOT NULL AND OLD.next_attempt IS DISTINCT FROM NEW.next_attempt))
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_approval_request
CREATE TABLE m_approval_request (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  approval_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(approval_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  wait_id VARCHAR(96) COLLATE "C" CHECK (length(wait_id) BETWEEN 1 AND 96),
  step_id VARCHAR(96) COLLATE "C" CHECK (length(step_id) BETWEEN 1 AND 96),
  ordinal BIGINT CHECK (ordinal>0),
  stage_no BIGINT NOT NULL CHECK (stage_no>0),
  applicant VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(applicant) BETWEEN 1 AND 96),
  assignee VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(assignee) BETWEEN 1 AND 96),
  basis_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (basis_hash ~ '^[0-9a-f]{64}$'),
  basis VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(basis) BETWEEN 1 AND 96),
  opened_ms BIGINT NOT NULL CHECK (opened_ms>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'reassigned', 'expired', 'cancelled', 'invalid')),
  decided_ms BIGINT CHECK (decided_ms>=0),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, approval_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, attempt, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, step_id, ordinal) REFERENCES m_task_step (tenant_id, team_id, job_id, step_id, ordinal) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, applicant) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, assignee) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, basis) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (applicant<>assignee AND expires_ms>opened_ms),
  CHECK (((step_id IS NULL AND ordinal IS NULL) OR (step_id IS NOT NULL AND ordinal IS NOT NULL))),
  CHECK (state NOT IN ('approved','rejected') OR (proof_ref IS NOT NULL AND decided_ms IS NOT NULL AND decided_ms>=opened_ms AND decided_ms<expires_ms)),
  CONSTRAINT uq_approval_request_01 UNIQUE (tenant_id, team_id, job_id, approval_id)
);
CREATE INDEX ix_approval_request_02 ON m_approval_request (tenant_id, team_id, assignee, state, expires_ms);
CREATE INDEX ix_approval_request_03 ON m_approval_request (tenant_id, team_id, job_id, attempt, stage_no);
CREATE INDEX ix_approval_request_04 ON m_approval_request (tenant_id, team_id, applicant);
CREATE INDEX ix_approval_request_05 ON m_approval_request (tenant_id, team_id, basis);
CREATE TRIGGER guard_approval_request_update BEFORE UPDATE ON m_approval_request FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.approval_id IS DISTINCT FROM NEW.approval_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.wait_id IS DISTINCT FROM NEW.wait_id OR OLD.step_id IS DISTINCT FROM NEW.step_id OR OLD.ordinal IS DISTINCT FROM NEW.ordinal OR OLD.stage_no IS DISTINCT FROM NEW.stage_no OR OLD.applicant IS DISTINCT FROM NEW.applicant OR OLD.assignee IS DISTINCT FROM NEW.assignee OR OLD.basis_hash IS DISTINCT FROM NEW.basis_hash OR OLD.basis IS DISTINCT FROM NEW.basis OR OLD.opened_ms IS DISTINCT FROM NEW.opened_ms OR OLD.expires_ms IS DISTINCT FROM NEW.expires_ms)
  EXECUTE FUNCTION m_protect_fact();

-- 域 07 · m_task_command
CREATE TABLE m_task_command (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  command_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(command_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  action VARCHAR(64) COLLATE "C" NOT NULL CHECK (action IN ('approve', 'reject', 'retry', 'resume', 'rebuild', 'cancel', 'supply', 'stop')),
  wait_id VARCHAR(96) COLLATE "C" CHECK (length(wait_id) BETWEEN 1 AND 96),
  approval_id VARCHAR(96) COLLATE "C" CHECK (length(approval_id) BETWEEN 1 AND 96),
  expected_rev BIGINT NOT NULL CHECK (expected_rev>0),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  result_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(result_ref) BETWEEN 1 AND 256 AND octet_length(result_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, command_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, approval_id) REFERENCES m_approval_request (tenant_id, team_id, job_id, approval_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (action NOT IN ('approve','reject') OR approval_id IS NOT NULL)
);
CREATE INDEX ix_task_command_01 ON m_task_command (tenant_id, team_id, job_id, attempt, created_ms);
CREATE TRIGGER guard_task_command_update BEFORE UPDATE ON m_task_command FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 08 · m_delegation
CREATE TABLE m_delegation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  delegation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(delegation_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  step_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(step_id) BETWEEN 1 AND 96),
  ordinal BIGINT NOT NULL CHECK (ordinal>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('local', 'remote')),
  path_id VARCHAR(96) COLLATE "C" CHECK (length(path_id) BETWEEN 1 AND 96),
  connection_id VARCHAR(96) COLLATE "C" CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT CHECK (conn_rev>0),
  message_id VARCHAR(192) COLLATE "C" CHECK (length(message_id) BETWEEN 1 AND 192 AND octet_length(message_id)<=512),
  target_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (target_hash ~ '^[0-9a-f]{64}$'),
  payload_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('planned', 'sent', 'accepted', 'done', 'rejected', 'cancelled', 'unknown')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  step_kind VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'delegate' CHECK (step_kind='delegate'),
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
);
CREATE UNIQUE INDEX uq_delegation_05 ON m_delegation (tenant_id, team_id, connection_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX ix_delegation_06 ON m_delegation (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_delegation_07 ON m_delegation (tenant_id, connection_id, conn_rev);
CREATE TRIGGER guard_delegation_update BEFORE UPDATE ON m_delegation FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.delegation_id IS DISTINCT FROM NEW.delegation_id OR OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.step_id IS DISTINCT FROM NEW.step_id OR OLD.ordinal IS DISTINCT FROM NEW.ordinal OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.path_id IS DISTINCT FROM NEW.path_id OR OLD.connection_id IS DISTINCT FROM NEW.connection_id OR OLD.conn_rev IS DISTINCT FROM NEW.conn_rev OR OLD.message_id IS DISTINCT FROM NEW.message_id OR OLD.target_hash IS DISTINCT FROM NEW.target_hash OR OLD.payload_hash IS DISTINCT FROM NEW.payload_hash)
  EXECUTE FUNCTION m_protect_fact();

-- 域 08 · m_execution_run
CREATE TABLE m_execution_run (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  job_epoch BIGINT NOT NULL CHECK (job_epoch>0),
  parent_run VARCHAR(96) COLLATE "C" CHECK (length(parent_run) BETWEEN 1 AND 96),
  delegation_id VARCHAR(96) COLLATE "C" CHECK (length(delegation_id) BETWEEN 1 AND 96),
  resume_wait VARCHAR(96) COLLATE "C" CHECK (length(resume_wait) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('local', 'remote')),
  path_id VARCHAR(96) COLLATE "C" CHECK (length(path_id) BETWEEN 1 AND 96),
  trace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('creating', 'active', 'waiting', 'finalizing', 'released', 'failed', 'unknown', 'sent', 'accepted', 'done', 'rejected', 'cancelled')),
  outcome_ref VARCHAR(256) COLLATE "C" CHECK (length(outcome_ref) BETWEEN 1 AND 256 AND octet_length(outcome_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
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
);
CREATE UNIQUE INDEX uq_execution_run_01 ON m_execution_run (tenant_id, team_id, job_id, attempt) WHERE parent_run IS NULL;
CREATE UNIQUE INDEX uq_execution_run_06 ON m_execution_run (tenant_id, team_id, parent_run, delegation_id) WHERE parent_run IS NOT NULL;
CREATE UNIQUE INDEX uq_execution_run_07 ON m_execution_run (tenant_id, team_id, delegation_id) WHERE delegation_id IS NOT NULL AND resume_wait IS NULL;
CREATE UNIQUE INDEX uq_execution_run_08 ON m_execution_run (tenant_id, team_id, delegation_id, resume_wait) WHERE resume_wait IS NOT NULL;
CREATE INDEX ix_execution_run_09 ON m_execution_run (tenant_id, team_id, session_id, created_ms);
CREATE TRIGGER guard_execution_run_update BEFORE UPDATE ON m_execution_run FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.run_id IS DISTINCT FROM NEW.run_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.job_epoch IS DISTINCT FROM NEW.job_epoch OR OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.parent_run IS DISTINCT FROM NEW.parent_run OR OLD.delegation_id IS DISTINCT FROM NEW.delegation_id OR OLD.resume_wait IS DISTINCT FROM NEW.resume_wait OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.path_id IS DISTINCT FROM NEW.path_id)
  EXECUTE FUNCTION m_protect_fact();

-- 域 08 · m_delegation_receipt
CREATE TABLE m_delegation_receipt (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  delegation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(delegation_id) BETWEEN 1 AND 96),
  receipt_id VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 192 AND octet_length(receipt_id)<=512),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  remote_task VARCHAR(192) COLLATE "C" CHECK (length(remote_task) BETWEEN 1 AND 192 AND octet_length(remote_task)<=512),
  context_id VARCHAR(192) COLLATE "C" CHECK (length(context_id) BETWEEN 1 AND 192 AND octet_length(context_id)<=512),
  result_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (result_kind IN ('accepted', 'result', 'rejected', 'cancelled', 'unknown')),
  body_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  result_id VARCHAR(96) COLLATE "C" CHECK (length(result_id) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, delegation_id, receipt_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, delegation_id) REFERENCES m_delegation (tenant_id, team_id, delegation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id, delegation_id) REFERENCES m_execution_run (tenant_id, team_id, run_id, delegation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, result_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_delegation_receipt_01 ON m_delegation_receipt (tenant_id, team_id, remote_task, created_ms);
CREATE INDEX ix_delegation_receipt_02 ON m_delegation_receipt (tenant_id, team_id, run_id, delegation_id);
CREATE INDEX ix_delegation_receipt_03 ON m_delegation_receipt (tenant_id, team_id, result_id);
CREATE TRIGGER guard_delegation_receipt_update BEFORE UPDATE ON m_delegation_receipt FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 08 · m_finish_intent
CREATE TABLE m_finish_intent (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  job_epoch BIGINT NOT NULL CHECK (job_epoch>0),
  wait_id VARCHAR(96) COLLATE "C" CHECK (length(wait_id) BETWEEN 1 AND 96),
  reason VARCHAR(64) COLLATE "C" NOT NULL CHECK (reason IN ('complete', 'approval', 'pause', 'cancel', 'reject', 'failure', 'revoke')),
  progress VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(progress) BETWEEN 1 AND 96),
  save_state VARCHAR(64) COLLATE "C" NOT NULL CHECK (save_state IN ('pending', 'committed', 'gap', 'unneeded')),
  save_ref VARCHAR(256) COLLATE "C" CHECK (length(save_ref) BETWEEN 1 AND 256 AND octet_length(save_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, run_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, attempt, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, progress) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (save_state='pending' OR save_ref IS NOT NULL)
);
CREATE INDEX ix_finish_intent_01 ON m_finish_intent (tenant_id, team_id, save_state, changed_ms);
CREATE INDEX ix_finish_intent_02 ON m_finish_intent (tenant_id, team_id, job_id, attempt, run_id);
CREATE INDEX ix_finish_intent_03 ON m_finish_intent (tenant_id, team_id, progress);
CREATE TRIGGER guard_finish_intent_update BEFORE UPDATE ON m_finish_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.run_id IS DISTINCT FROM NEW.run_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.job_epoch IS DISTINCT FROM NEW.job_epoch OR OLD.wait_id IS DISTINCT FROM NEW.wait_id OR OLD.reason IS DISTINCT FROM NEW.reason OR OLD.progress IS DISTINCT FROM NEW.progress)
  EXECUTE FUNCTION m_protect_fact();

-- 域 09 · m_execution_node
CREATE TABLE m_execution_node (
  node_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96),
  boot_epoch BIGINT NOT NULL CHECK (boot_epoch>0),
  protocol_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(protocol_ver) BETWEEN 1 AND 64),
  identity_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(identity_ref) BETWEEN 1 AND 256 AND octet_length(identity_ref)<=512),
  slots BIGINT NOT NULL CHECK (slots>=0),
  heartbeat_ms BIGINT NOT NULL CHECK (heartbeat_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('starting', 'ready', 'draining', 'offline')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (node_id)
);
CREATE INDEX ix_execution_node_01 ON m_execution_node (state, heartbeat_ms);

-- 域 09 · m_pool_item
CREATE TABLE m_pool_item (
  pool_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(pool_id) BETWEEN 1 AND 96),
  pool_request VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(pool_request) BETWEEN 1 AND 96),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  account_scope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96),
  region VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(region) BETWEEN 1 AND 64),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  allocation_ref VARCHAR(256) COLLATE "C" CHECK (length(allocation_ref) BETWEEN 1 AND 256 AND octet_length(allocation_ref)<=512),
  units BIGINT NOT NULL CHECK (units>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('requested', 'ready', 'claimed', 'releasing', 'released', 'unknown')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (pool_id),
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_pool_item_01 UNIQUE (pool_request)
);
CREATE INDEX ix_pool_item_02 ON m_pool_item (suite_id, suite_ver, state);

-- 域 09 · m_provider_resource
CREATE TABLE m_provider_resource (
  resource_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(resource_key) BETWEEN 1 AND 96),
  purpose VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'formal' CHECK (purpose IN ('formal', 'test')),
  provider VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(provider) BETWEEN 1 AND 64),
  account_scope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96),
  region VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(region) BETWEEN 1 AND 64),
  provider_receipt VARCHAR(64) COLLATE "C" NOT NULL CHECK (provider_receipt ~ '^[0-9a-f]{64}$'),
  provider_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(provider_ref) BETWEEN 1 AND 256 AND octet_length(provider_ref)<=512),
  pool_id VARCHAR(96) COLLATE "C" CHECK (length(pool_id) BETWEEN 1 AND 96),
  stopped_ref VARCHAR(256) COLLATE "C" CHECK (length(stopped_ref) BETWEEN 1 AND 256 AND octet_length(stopped_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (resource_key),
  FOREIGN KEY (pool_id) REFERENCES m_pool_item (pool_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_provider_resource_01 UNIQUE (resource_key, purpose),
  CONSTRAINT uq_provider_resource_02 UNIQUE (resource_key, purpose, provider, account_scope, region),
  CONSTRAINT uq_provider_resource_03 UNIQUE (resource_key, provider_receipt),
  CONSTRAINT uq_provider_resource_04 UNIQUE (provider, account_scope, region, provider_receipt)
);
CREATE UNIQUE INDEX uq_provider_resource_05 ON m_provider_resource (pool_id) WHERE pool_id IS NOT NULL;
CREATE INDEX ix_provider_resource_06 ON m_provider_resource (pool_id);
CREATE TRIGGER guard_provider_resource_update BEFORE UPDATE ON m_provider_resource FOR EACH ROW
  WHEN (OLD.resource_key IS DISTINCT FROM NEW.resource_key OR OLD.purpose IS DISTINCT FROM NEW.purpose OR OLD.provider IS DISTINCT FROM NEW.provider OR OLD.account_scope IS DISTINCT FROM NEW.account_scope OR OLD.region IS DISTINCT FROM NEW.region OR OLD.provider_receipt IS DISTINCT FROM NEW.provider_receipt OR OLD.provider_ref IS DISTINCT FROM NEW.provider_ref OR OLD.pool_id IS DISTINCT FROM NEW.pool_id OR (OLD.stopped_ref IS NOT NULL AND OLD.stopped_ref IS DISTINCT FROM NEW.stopped_ref))
  EXECUTE FUNCTION m_protect_fact();

-- 域 09 · m_runtime_instance
CREATE TABLE m_runtime_instance (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'local' CHECK (kind IN ('local', 'remote')),
  node_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96),
  boot_epoch BIGINT NOT NULL CHECK (boot_epoch>0),
  allocation_id VARCHAR(64) COLLATE "C" NOT NULL CHECK (allocation_id ~ '^[0-9a-f]{64}$'),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  provider VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(provider) BETWEEN 1 AND 64),
  account_scope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96),
  region VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(region) BETWEEN 1 AND 64),
  pool_id VARCHAR(96) COLLATE "C" CHECK (length(pool_id) BETWEEN 1 AND 96),
  resource_key VARCHAR(96) COLLATE "C" CHECK (length(resource_key) BETWEEN 1 AND 96),
  purpose VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'formal' CHECK (purpose IN ('formal', 'test')),
  binding_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (binding_hash ~ '^[0-9a-f]{64}$'),
  image_digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (image_digest ~ '^[0-9a-f]{64}$'),
  auth_ref VARCHAR(256) COLLATE "C" CHECK (length(auth_ref) BETWEEN 1 AND 256 AND octet_length(auth_ref)<=512),
  cleanup_due_ms BIGINT NOT NULL CHECK (cleanup_due_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'creating' CHECK (state IN ('creating', 'active', 'finalizing', 'releasing', 'released', 'cleanup-pending', 'failed')),
  negative_ref VARCHAR(256) COLLATE "C" CHECK (length(negative_ref) BETWEEN 1 AND 256 AND octet_length(negative_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id, kind) REFERENCES m_execution_run (tenant_id, team_id, run_id, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (node_id) REFERENCES m_execution_node (node_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (pool_id) REFERENCES m_pool_item (pool_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (resource_key, purpose, provider, account_scope, region) REFERENCES m_provider_resource (resource_key, purpose, provider, account_scope, region) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (kind='local' AND purpose='formal'),
  CHECK (state NOT IN ('active','releasing','released') OR resource_key IS NOT NULL),
  CHECK (state<>'failed' OR (negative_ref IS NOT NULL AND resource_key IS NULL)),
  CONSTRAINT uq_runtime_instance_01 UNIQUE (tenant_id, team_id, run_id),
  CONSTRAINT uq_runtime_instance_02 UNIQUE (tenant_id, team_id, allocation_id),
  CONSTRAINT uq_runtime_instance_05 UNIQUE (tenant_id, team_id, instance_id, resource_key),
  CONSTRAINT uq_runtime_instance_06 UNIQUE (tenant_id, team_id, instance_id, run_id)
);
CREATE UNIQUE INDEX uq_runtime_instance_03 ON m_runtime_instance (resource_key) WHERE resource_key IS NOT NULL;
CREATE UNIQUE INDEX uq_runtime_instance_04 ON m_runtime_instance (pool_id) WHERE pool_id IS NOT NULL;
CREATE INDEX ix_runtime_instance_07 ON m_runtime_instance (tenant_id, team_id, state, cleanup_due_ms);
CREATE INDEX ix_runtime_instance_08 ON m_runtime_instance (resource_key, purpose, provider, account_scope, region);
CREATE INDEX ix_runtime_instance_09 ON m_runtime_instance (node_id);
CREATE INDEX ix_runtime_instance_10 ON m_runtime_instance (pool_id);
CREATE TRIGGER guard_runtime_instance_update BEFORE UPDATE ON m_runtime_instance FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.instance_id IS DISTINCT FROM NEW.instance_id OR OLD.run_id IS DISTINCT FROM NEW.run_id OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.allocation_id IS DISTINCT FROM NEW.allocation_id OR OLD.request_hash IS DISTINCT FROM NEW.request_hash OR OLD.provider IS DISTINCT FROM NEW.provider OR OLD.account_scope IS DISTINCT FROM NEW.account_scope OR OLD.region IS DISTINCT FROM NEW.region OR OLD.pool_id IS DISTINCT FROM NEW.pool_id OR OLD.purpose IS DISTINCT FROM NEW.purpose OR OLD.binding_hash IS DISTINCT FROM NEW.binding_hash OR (OLD.resource_key IS NOT NULL AND OLD.resource_key IS DISTINCT FROM NEW.resource_key))
  EXECUTE FUNCTION m_protect_fact();

-- 域 09 · m_instance_lease
CREATE TABLE m_instance_lease (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  instance_epoch BIGINT NOT NULL CHECK (instance_epoch>0),
  lease_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(lease_id) BETWEEN 1 AND 96),
  holder_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(holder_id) BETWEEN 1 AND 96),
  heartbeat_ms BIGINT NOT NULL CHECK (heartbeat_ms>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  ended_ms BIGINT CHECK (ended_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id, instance_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (expires_ms>heartbeat_ms),
  CHECK (ended_ms IS NULL OR ended_ms>=heartbeat_ms),
  CONSTRAINT uq_instance_lease_02 UNIQUE (tenant_id, team_id, lease_id)
);
CREATE UNIQUE INDEX uq_instance_lease_01 ON m_instance_lease (tenant_id, team_id, instance_id) WHERE ended_ms IS NULL;
CREATE INDEX ix_instance_lease_03 ON m_instance_lease (tenant_id, team_id, expires_ms, instance_id) WHERE ended_ms IS NULL;
CREATE TRIGGER guard_instance_lease_update BEFORE UPDATE ON m_instance_lease FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.instance_id IS DISTINCT FROM NEW.instance_id OR OLD.instance_epoch IS DISTINCT FROM NEW.instance_epoch OR OLD.lease_id IS DISTINCT FROM NEW.lease_id OR OLD.holder_id IS DISTINCT FROM NEW.holder_id OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS DISTINCT FROM NEW.ended_ms))
  EXECUTE FUNCTION m_protect_fact();

-- 域 09 · m_resource_observation
CREATE TABLE m_resource_observation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  observation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(observation_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  request_id VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(request_id) BETWEEN 1 AND 192 AND octet_length(request_id)<=512),
  observed_ms BIGINT NOT NULL CHECK (observed_ms>=0),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('assigned', 'unallocated', 'running', 'paused', 'terminated', 'not_found', 'multiple', 'unknown')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  body_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, observation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_resource_observation_01 UNIQUE (tenant_id, team_id, instance_id, request_id, body_hash)
);
CREATE INDEX ix_resource_observation_02 ON m_resource_observation (tenant_id, team_id, instance_id, observed_ms);
CREATE TRIGGER guard_resource_observation_update BEFORE UPDATE ON m_resource_observation FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 09 · m_release_intent
CREATE TABLE m_release_intent (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  provider_receipt VARCHAR(64) COLLATE "C" NOT NULL CHECK (provider_receipt ~ '^[0-9a-f]{64}$'),
  resource_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(resource_key) BETWEEN 1 AND 96),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  instance_epoch BIGINT NOT NULL CHECK (instance_epoch>0),
  request_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96),
  mounted SMALLINT NOT NULL CHECK (mounted IN (0,1)),
  writer_stop_ref VARCHAR(256) COLLATE "C" CHECK (length(writer_stop_ref) BETWEEN 1 AND 256 AND octet_length(writer_stop_ref)<=512),
  detach_ref VARCHAR(256) COLLATE "C" CHECK (length(detach_ref) BETWEEN 1 AND 256 AND octet_length(detach_ref)<=512),
  terminate_ref VARCHAR(256) COLLATE "C" CHECK (length(terminate_ref) BETWEEN 1 AND 256 AND octet_length(terminate_ref)<=512),
  local_ref VARCHAR(256) COLLATE "C" CHECK (length(local_ref) BETWEEN 1 AND 256 AND octet_length(local_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('prepared', 'sent', 'unknown', 'proved')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id, provider_receipt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, run_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, resource_key) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id, resource_key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (resource_key, provider_receipt) REFERENCES m_provider_resource (resource_key, provider_receipt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id) REFERENCES m_finish_intent (tenant_id, team_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'proved' OR (terminate_ref IS NOT NULL AND local_ref IS NOT NULL AND (mounted=0 OR (writer_stop_ref IS NOT NULL AND detach_ref IS NOT NULL)))),
  CONSTRAINT uq_release_intent_01 UNIQUE (tenant_id, team_id, instance_id),
  CONSTRAINT uq_release_intent_02 UNIQUE (tenant_id, team_id, request_id)
);
CREATE INDEX ix_release_intent_03 ON m_release_intent (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_release_intent_04 ON m_release_intent (tenant_id, team_id, run_id);
CREATE INDEX ix_release_intent_05 ON m_release_intent (resource_key, provider_receipt);
CREATE TRIGGER guard_release_intent_update BEFORE UPDATE ON m_release_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.instance_id IS DISTINCT FROM NEW.instance_id OR OLD.provider_receipt IS DISTINCT FROM NEW.provider_receipt OR OLD.resource_key IS DISTINCT FROM NEW.resource_key OR OLD.run_id IS DISTINCT FROM NEW.run_id OR OLD.instance_epoch IS DISTINCT FROM NEW.instance_epoch OR OLD.request_id IS DISTINCT FROM NEW.request_id OR OLD.mounted IS DISTINCT FROM NEW.mounted)
  EXECUTE FUNCTION m_protect_fact();

-- 域 09 · m_idle_observation
CREATE TABLE m_idle_observation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  probe_no BIGINT NOT NULL CHECK (probe_no>0),
  instance_epoch BIGINT NOT NULL CHECK (instance_epoch>0),
  boot_epoch BIGINT NOT NULL CHECK (boot_epoch>0),
  idle_key VARCHAR(192) COLLATE "C" CHECK (length(idle_key) BETWEEN 1 AND 192 AND octet_length(idle_key)<=512),
  pending BIGINT CHECK (pending>=0),
  active_jobs BIGINT CHECK (active_jobs>=0),
  maintenance SMALLINT CHECK (maintenance IN (0,1)),
  input_rev BIGINT NOT NULL CHECK (input_rev>0),
  status VARCHAR(64) COLLATE "C" NOT NULL CHECK (status IN ('idle', 'busy', 'unknown')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id, probe_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (status<>'idle' OR (idle_key IS NOT NULL AND pending IS NOT NULL AND pending=0 AND active_jobs IS NOT NULL AND active_jobs=0 AND maintenance IS NOT NULL AND maintenance=0))
);
CREATE INDEX ix_idle_observation_01 ON m_idle_observation (tenant_id, team_id, status, created_ms);
CREATE TRIGGER guard_idle_observation_update BEFORE UPDATE ON m_idle_observation FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 09 · m_pause_guard
CREATE TABLE m_pause_guard (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  guard_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(guard_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  probe_no BIGINT NOT NULL CHECK (probe_no>0),
  idle_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(idle_key) BETWEEN 1 AND 192 AND octet_length(idle_key)<=512),
  input_rev BIGINT NOT NULL CHECK (input_rev>0),
  binding_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (binding_hash ~ '^[0-9a-f]{64}$'),
  guard_ref VARCHAR(256) COLLATE "C" CHECK (length(guard_ref) BETWEEN 1 AND 256 AND octet_length(guard_ref)<=512),
  snapshot_ref VARCHAR(256) COLLATE "C" CHECK (length(snapshot_ref) BETWEEN 1 AND 256 AND octet_length(snapshot_ref)<=512),
  log_end BIGINT CHECK (log_end>=0),
  covered_end BIGINT CHECK (covered_end>=0),
  pause_request VARCHAR(96) COLLATE "C" CHECK (length(pause_request) BETWEEN 1 AND 96),
  provider_ref VARCHAR(256) COLLATE "C" CHECK (length(provider_ref) BETWEEN 1 AND 256 AND octet_length(provider_ref)<=512),
  release_ref VARCHAR(256) COLLATE "C" CHECK (length(release_ref) BETWEEN 1 AND 256 AND octet_length(release_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('preparing', 'guarded', 'requested', 'paused', 'unknown', 'releasing', 'closed')),
  due_ms BIGINT NOT NULL CHECK (due_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, guard_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, probe_no) REFERENCES m_idle_observation (tenant_id, team_id, instance_id, probe_no) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('requested','paused') OR (guard_ref IS NOT NULL AND snapshot_ref IS NOT NULL AND log_end IS NOT NULL AND covered_end IS NOT NULL AND covered_end=log_end AND pause_request IS NOT NULL)),
  CHECK (state<>'paused' OR provider_ref IS NOT NULL),
  CHECK (state<>'closed' OR release_ref IS NOT NULL)
);
CREATE UNIQUE INDEX uq_pause_guard_01 ON m_pause_guard (tenant_id, team_id, instance_id) WHERE state<>'closed';
CREATE INDEX ix_pause_guard_02 ON m_pause_guard (tenant_id, team_id, state, due_ms);
CREATE INDEX ix_pause_guard_03 ON m_pause_guard (tenant_id, team_id, instance_id, probe_no);

-- 域 10 · m_workspace
CREATE TABLE m_workspace (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  path_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(path_id) BETWEEN 1 AND 96),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  delegation_id VARCHAR(96) COLLATE "C" CHECK (length(delegation_id) BETWEEN 1 AND 96),
  writer_epoch BIGINT NOT NULL DEFAULT 0 CHECK (writer_epoch>=0),
  retention_until BIGINT CHECK (retention_until>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('new', 'open', 'blocked', 'retiring', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, path_id) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, delegation_id, path_id) REFERENCES m_delegation (tenant_id, team_id, session_id, delegation_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((path_id='root' AND delegation_id IS NULL) OR (path_id<>'root' AND delegation_id IS NOT NULL)))
);
CREATE UNIQUE INDEX uq_workspace_01 ON m_workspace (tenant_id, team_id, session_id) WHERE path_id='root';
CREATE UNIQUE INDEX uq_workspace_02 ON m_workspace (tenant_id, team_id, delegation_id) WHERE delegation_id IS NOT NULL;
CREATE INDEX ix_workspace_03 ON m_workspace (tenant_id, team_id, state, retention_until);
CREATE INDEX ix_workspace_04 ON m_workspace (tenant_id, team_id, session_id, delegation_id, path_id);
CREATE INDEX ix_workspace_05 ON m_workspace (tenant_id, team_id, owner_id);
CREATE TRIGGER guard_workspace_update BEFORE UPDATE ON m_workspace FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id OR OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.path_id IS DISTINCT FROM NEW.path_id OR OLD.owner_id IS DISTINCT FROM NEW.owner_id OR OLD.delegation_id IS DISTINCT FROM NEW.delegation_id)
  EXECUTE FUNCTION m_protect_fact();

-- 域 10 · m_storage_copy
CREATE TABLE m_storage_copy (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  copy_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('volume', 'working', 'candidate', 'snapshot', 'native')),
  identity_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (identity_hash ~ '^[0-9a-f]{64}$'),
  location_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(location_ref) BETWEEN 1 AND 256 AND octet_length(location_ref)<=512),
  size_bytes BIGINT NOT NULL CHECK (size_bytes>=0),
  immutable SMALLINT NOT NULL CHECK (immutable IN (0,1)),
  digest VARCHAR(64) COLLATE "C" CHECK (digest ~ '^[0-9a-f]{64}$'),
  delete_ref VARCHAR(256) COLLATE "C" CHECK (length(delete_ref) BETWEEN 1 AND 256 AND octet_length(delete_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('reserved', 'writing', 'ready', 'quarantined', 'deleting', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, copy_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id) REFERENCES m_workspace (tenant_id, team_id, workspace_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'erased' OR delete_ref IS NOT NULL),
  CONSTRAINT uq_storage_copy_01 UNIQUE (identity_hash),
  CONSTRAINT uq_storage_copy_02 UNIQUE (tenant_id, team_id, workspace_id, copy_id)
);
CREATE INDEX ix_storage_copy_03 ON m_storage_copy (tenant_id, team_id, workspace_id, state, changed_ms);

-- 域 10 · m_mount_request
CREATE TABLE m_mount_request (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  mount_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  copy_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96),
  source_ver BIGINT CHECK (source_ver>0),
  attach_mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (attach_mode IN ('create', 'attach')),
  access_mode VARCHAR(64) COLLATE "C" NOT NULL CHECK (access_mode IN ('rw', 'ro')),
  path_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(path_ref) BETWEEN 1 AND 256 AND octet_length(path_ref)<=512),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('prepared', 'attached', 'unknown', 'invalidated', 'failed')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, mount_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, copy_id) REFERENCES m_storage_copy (tenant_id, team_id, workspace_id, copy_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('attached','invalidated') OR proof_ref IS NOT NULL),
  CONSTRAINT uq_mount_request_01 UNIQUE (tenant_id, team_id, workspace_id, mount_id),
  CONSTRAINT uq_mount_request_02 UNIQUE (tenant_id, team_id, workspace_id, mount_id, instance_id),
  CONSTRAINT uq_mount_request_03 UNIQUE (tenant_id, team_id, instance_id, workspace_id)
);
CREATE INDEX ix_mount_request_04 ON m_mount_request (tenant_id, team_id, state, changed_ms);
CREATE TRIGGER guard_mount_request_update BEFORE UPDATE ON m_mount_request FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.mount_id IS DISTINCT FROM NEW.mount_id OR OLD.instance_id IS DISTINCT FROM NEW.instance_id OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id OR OLD.copy_id IS DISTINCT FROM NEW.copy_id OR OLD.source_ver IS DISTINCT FROM NEW.source_ver OR OLD.attach_mode IS DISTINCT FROM NEW.attach_mode OR OLD.access_mode IS DISTINCT FROM NEW.access_mode OR OLD.path_ref IS DISTINCT FROM NEW.path_ref OR OLD.request_hash IS DISTINCT FROM NEW.request_hash)
  EXECUTE FUNCTION m_protect_fact();

-- 域 10 · m_writer_grant
CREATE TABLE m_writer_grant (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  writer_epoch BIGINT NOT NULL CHECK (writer_epoch>0),
  mount_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  job_epoch BIGINT NOT NULL CHECK (job_epoch>0),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  instance_epoch BIGINT NOT NULL CHECK (instance_epoch>0),
  isolation VARCHAR(64) COLLATE "C" NOT NULL CHECK (isolation IN ('exclusive', 'private_copy')),
  fence_ref VARCHAR(256) COLLATE "C" CHECK (length(fence_ref) BETWEEN 1 AND 256 AND octet_length(fence_ref)<=512),
  ended_ms BIGINT CHECK (ended_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('reserved', 'active', 'revoked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id, writer_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, mount_id, instance_id) REFERENCES m_mount_request (tenant_id, team_id, workspace_id, mount_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR (fence_ref IS NOT NULL AND ended_ms IS NULL)),
  CHECK (((state='revoked' AND ended_ms IS NOT NULL) OR (state<>'revoked' AND ended_ms IS NULL)))
);
CREATE UNIQUE INDEX uq_writer_grant_01 ON m_writer_grant (tenant_id, team_id, workspace_id) WHERE ended_ms IS NULL;
CREATE INDEX ix_writer_grant_02 ON m_writer_grant (tenant_id, team_id, instance_id, state);
CREATE INDEX ix_writer_grant_03 ON m_writer_grant (tenant_id, team_id, job_id, attempt, job_epoch);
CREATE TRIGGER guard_writer_grant_update BEFORE UPDATE ON m_writer_grant FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id OR OLD.writer_epoch IS DISTINCT FROM NEW.writer_epoch OR OLD.mount_id IS DISTINCT FROM NEW.mount_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.job_epoch IS DISTINCT FROM NEW.job_epoch OR OLD.instance_id IS DISTINCT FROM NEW.instance_id OR OLD.instance_epoch IS DISTINCT FROM NEW.instance_epoch OR OLD.isolation IS DISTINCT FROM NEW.isolation OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS DISTINCT FROM NEW.ended_ms))
  EXECUTE FUNCTION m_protect_fact();

-- 域 10 · m_checkpoint
CREATE TABLE m_checkpoint (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  checkpoint_ver BIGINT NOT NULL CHECK (checkpoint_ver>0),
  parent_ver BIGINT CHECK (parent_ver>0),
  copy_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96),
  writer_epoch BIGINT NOT NULL CHECK (writer_epoch>0),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  auth_rev BIGINT NOT NULL CHECK (auth_rev>0),
  format_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(format_ver) BETWEEN 1 AND 64),
  history_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (history_kind IN ('none', 'empty', 'prior', 'native', 'rebuilt')),
  native_ref VARCHAR(256) COLLATE "C" CHECK (length(native_ref) BETWEEN 1 AND 256 AND octet_length(native_ref)<=512),
  manifest_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  manifest VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(manifest) BETWEEN 1 AND 96),
  commit_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(commit_key) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id, checkpoint_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, parent_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, copy_id) REFERENCES m_storage_copy (tenant_id, team_id, workspace_id, copy_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, writer_epoch) REFERENCES m_writer_grant (tenant_id, team_id, workspace_id, writer_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id) REFERENCES m_execution_run (tenant_id, team_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, manifest) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (parent_ver IS NULL OR parent_ver<checkpoint_ver),
  CHECK (history_kind='none' OR native_ref IS NOT NULL),
  CONSTRAINT uq_checkpoint_01 UNIQUE (tenant_id, team_id, workspace_id, commit_key),
  CONSTRAINT uq_checkpoint_02 UNIQUE (tenant_id, team_id, workspace_id, copy_id)
);
CREATE INDEX ix_checkpoint_03 ON m_checkpoint (tenant_id, team_id, run_id, created_ms);
CREATE INDEX ix_checkpoint_04 ON m_checkpoint (tenant_id, team_id, manifest);
CREATE TRIGGER guard_checkpoint_update BEFORE UPDATE ON m_checkpoint FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 10 · m_workspace_head
CREATE TABLE m_workspace_head (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  checkpoint_ver BIGINT NOT NULL CHECK (checkpoint_ver>0),
  usable SMALLINT NOT NULL DEFAULT 1 CHECK (usable IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT
);

-- 域 10 · m_wait_evidence
CREATE TABLE m_wait_evidence (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  wait_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(wait_id) BETWEEN 1 AND 96),
  path_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(path_id) BETWEEN 1 AND 96),
  item_no BIGINT NOT NULL CHECK (item_no>0),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  delegation_id VARCHAR(96) COLLATE "C" CHECK (length(delegation_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('checkpoint', 'no_generation', 'result', 'operation', 'approval')),
  workspace_id VARCHAR(96) COLLATE "C" CHECK (length(workspace_id) BETWEEN 1 AND 96),
  checkpoint_ver BIGINT CHECK (checkpoint_ver>0),
  result_id VARCHAR(96) COLLATE "C" CHECK (length(result_id) BETWEEN 1 AND 96),
  step_id VARCHAR(96) COLLATE "C" CHECK (length(step_id) BETWEEN 1 AND 96),
  ordinal BIGINT CHECK (ordinal>0),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, wait_id, path_id, item_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, delegation_id) REFERENCES m_delegation (tenant_id, team_id, delegation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, result_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, step_id, ordinal) REFERENCES m_task_step (tenant_id, team_id, job_id, step_id, ordinal) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((workspace_id IS NULL AND checkpoint_ver IS NULL) OR (workspace_id IS NOT NULL AND checkpoint_ver IS NOT NULL))),
  CHECK (kind<>'checkpoint' OR checkpoint_ver IS NOT NULL),
  CHECK (kind<>'result' OR result_id IS NOT NULL),
  CHECK (((step_id IS NULL AND ordinal IS NULL) OR (step_id IS NOT NULL AND ordinal IS NOT NULL)))
);
CREATE INDEX ix_wait_evidence_01 ON m_wait_evidence (tenant_id, team_id, workspace_id, checkpoint_ver);
CREATE INDEX ix_wait_evidence_02 ON m_wait_evidence (tenant_id, team_id, job_id, step_id, ordinal);
CREATE INDEX ix_wait_evidence_03 ON m_wait_evidence (tenant_id, team_id, delegation_id);
CREATE INDEX ix_wait_evidence_04 ON m_wait_evidence (tenant_id, team_id, result_id);
CREATE TRIGGER guard_wait_evidence_update BEFORE UPDATE ON m_wait_evidence FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 10 · m_restore_check
CREATE TABLE m_restore_check (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  restore_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(restore_id) BETWEEN 1 AND 96),
  mount_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  checkpoint_ver BIGINT CHECK (checkpoint_ver>0),
  purpose VARCHAR(64) COLLATE "C" NOT NULL CHECK (purpose IN ('resume', 'next_question', 'rebuild', 'inspect')),
  auth_rev BIGINT NOT NULL CHECK (auth_rev>0),
  engine_pos VARCHAR(256) COLLATE "C" CHECK (length(engine_pos) BETWEEN 1 AND 256 AND octet_length(engine_pos)<=512),
  confirmation_ref VARCHAR(256) COLLATE "C" CHECK (length(confirmation_ref) BETWEEN 1 AND 256 AND octet_length(confirmation_ref)<=512),
  gateway_hash VARCHAR(64) COLLATE "C" CHECK (gateway_hash ~ '^[0-9a-f]{64}$'),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('pass', 'gap', 'denied', 'incompatible')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, restore_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, mount_id) REFERENCES m_mount_request (tenant_id, team_id, workspace_id, mount_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (purpose<>'rebuild' OR result<>'pass' OR confirmation_ref IS NOT NULL)
);
CREATE INDEX ix_restore_check_01 ON m_restore_check (tenant_id, team_id, workspace_id, created_ms);
CREATE TRIGGER guard_restore_check_update BEFORE UPDATE ON m_restore_check FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 10 · m_workspace_hold
CREATE TABLE m_workspace_hold (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  workspace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96),
  checkpoint_ver BIGINT NOT NULL CHECK (checkpoint_ver>0),
  hold_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(hold_id) BETWEEN 1 AND 96),
  wait_id VARCHAR(96) COLLATE "C" CHECK (length(wait_id) BETWEEN 1 AND 96),
  notify_ms BIGINT NOT NULL CHECK (notify_ms>=0),
  until_ms BIGINT NOT NULL CHECK (until_ms>=0),
  reserved_bytes BIGINT NOT NULL CHECK (reserved_bytes>=0),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('active', 'notified', 'released', 'blocked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id, checkpoint_ver, hold_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, wait_id) REFERENCES m_job_wait (tenant_id, team_id, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (notify_ms<=until_ms)
);
CREATE INDEX ix_workspace_hold_01 ON m_workspace_hold (tenant_id, team_id, state, notify_ms);
CREATE INDEX ix_workspace_hold_02 ON m_workspace_hold (tenant_id, team_id, wait_id);

-- 域 11 · m_source_stream
CREATE TABLE m_source_stream (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  stream_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  origin_run VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(origin_run) BETWEEN 1 AND 96),
  source_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64),
  log_key VARCHAR(64) COLLATE "C" NOT NULL CHECK (log_key ~ '^[0-9a-f]{64}$'),
  generation BIGINT NOT NULL CHECK (generation>0),
  filter_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(filter_ver) BETWEEN 1 AND 64),
  first_seq BIGINT NOT NULL CHECK (first_seq>=0),
  covered_seq BIGINT CHECK (covered_seq>=0),
  report_ack BIGINT CHECK (report_ack>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'gapped', 'sealed', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id) REFERENCES m_conversation (tenant_id, team_id, session_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, origin_run) REFERENCES m_execution_run (tenant_id, team_id, session_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (covered_seq IS NULL OR covered_seq>=first_seq),
  CHECK (report_ack IS NULL OR (covered_seq IS NOT NULL AND report_ack>=first_seq AND report_ack<=covered_seq)),
  CONSTRAINT uq_source_stream_01 UNIQUE (tenant_id, team_id, session_id, source_code, stream_id),
  CONSTRAINT uq_source_stream_02 UNIQUE (tenant_id, team_id, session_id, stream_id),
  CONSTRAINT uq_source_stream_03 UNIQUE (tenant_id, team_id, session_id, source_code, log_key, generation)
);
CREATE INDEX ix_source_stream_04 ON m_source_stream (tenant_id, team_id, state, changed_ms);
CREATE TRIGGER guard_source_stream_update BEFORE UPDATE ON m_source_stream FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.stream_id IS DISTINCT FROM NEW.stream_id OR OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.origin_run IS DISTINCT FROM NEW.origin_run OR OLD.source_code IS DISTINCT FROM NEW.source_code OR OLD.log_key IS DISTINCT FROM NEW.log_key OR OLD.generation IS DISTINCT FROM NEW.generation OR OLD.filter_ver IS DISTINCT FROM NEW.filter_ver OR OLD.first_seq IS DISTINCT FROM NEW.first_seq)
  EXECUTE FUNCTION m_protect_fact();

-- 域 11 · m_stream_attachment
CREATE TABLE m_stream_attachment (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  source_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64),
  transport_epoch BIGINT NOT NULL CHECK (transport_epoch>0),
  stream_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" CHECK (length(instance_id) BETWEEN 1 AND 96),
  job_epoch BIGINT NOT NULL CHECK (job_epoch>0),
  instance_epoch BIGINT CHECK (instance_epoch>0),
  anchor_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(anchor_ref) BETWEEN 1 AND 256 AND octet_length(anchor_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, run_id, source_code, transport_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, run_id) REFERENCES m_execution_run (tenant_id, team_id, session_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, source_code, stream_id) REFERENCES m_source_stream (tenant_id, team_id, session_id, source_code, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, run_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((instance_id IS NULL AND instance_epoch IS NULL) OR (instance_id IS NOT NULL AND instance_epoch IS NOT NULL))),
  CONSTRAINT uq_stream_attachment_01 UNIQUE (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id)
);
CREATE INDEX ix_stream_attachment_02 ON m_stream_attachment (tenant_id, team_id, session_id, source_code, stream_id);
CREATE INDEX ix_stream_attachment_03 ON m_stream_attachment (tenant_id, team_id, instance_id, run_id);
CREATE TRIGGER guard_stream_attachment_update BEFORE UPDATE ON m_stream_attachment FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 11 · m_source_item
CREATE TABLE m_source_item (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  stream_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96),
  raw_seq BIGINT NOT NULL CHECK (raw_seq>=0),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  source_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64),
  transport_epoch BIGINT NOT NULL CHECK (transport_epoch>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('event', 'filtered')),
  event_key VARCHAR(192) COLLATE "C" CHECK (length(event_key) BETWEEN 1 AND 192 AND octet_length(event_key)<=512),
  event_type VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(event_type) BETWEEN 1 AND 64),
  turn_no BIGINT CHECK (turn_no>=0),
  source_ms BIGINT NOT NULL CHECK (source_ms>=0),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  body_id VARCHAR(96) COLLATE "C" CHECK (length(body_id) BETWEEN 1 AND 96),
  filter_ref VARCHAR(256) COLLATE "C" CHECK (length(filter_ref) BETWEEN 1 AND 256 AND octet_length(filter_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id, raw_seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id) REFERENCES m_stream_attachment (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='event' AND body_id IS NOT NULL AND filter_ref IS NULL) OR (kind='filtered' AND filter_ref IS NOT NULL AND body_id IS NULL AND event_key IS NULL))),
  CONSTRAINT uq_source_item_02 UNIQUE (tenant_id, team_id, stream_id, raw_seq, kind)
);
CREATE UNIQUE INDEX uq_source_item_01 ON m_source_item (tenant_id, team_id, stream_id, event_key) WHERE event_key IS NOT NULL;
CREATE INDEX ix_source_item_03 ON m_source_item (tenant_id, team_id, run_id, source_ms);
CREATE INDEX ix_source_item_04 ON m_source_item (tenant_id, team_id, body_id);
CREATE TRIGGER guard_source_item_update BEFORE UPDATE ON m_source_item FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 11 · m_node_stream
CREATE TABLE m_node_stream (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  node_stream_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(node_stream_id) BETWEEN 1 AND 96),
  instance_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96),
  instance_epoch BIGINT NOT NULL CHECK (instance_epoch>0),
  node_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96),
  worker_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(worker_key) BETWEEN 1 AND 96),
  connection_epoch BIGINT NOT NULL CHECK (connection_epoch>0),
  ack_seq BIGINT NOT NULL DEFAULT 0 CHECK (ack_seq>=0),
  highest_seq BIGINT NOT NULL DEFAULT 0 CHECK (highest_seq>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, node_stream_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (node_id) REFERENCES m_execution_node (node_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (ack_seq<=highest_seq),
  CONSTRAINT uq_node_stream_01 UNIQUE (tenant_id, team_id, node_id, worker_key, connection_epoch)
);
CREATE INDEX ix_node_stream_02 ON m_node_stream (tenant_id, team_id, expires_ms, ack_seq);
CREATE INDEX ix_node_stream_03 ON m_node_stream (tenant_id, team_id, instance_id, instance_epoch);
CREATE INDEX ix_node_stream_04 ON m_node_stream (node_id);

-- 域 11 · m_node_receipt
CREATE TABLE m_node_receipt (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  node_stream_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(node_stream_id) BETWEEN 1 AND 96),
  node_seq BIGINT NOT NULL CHECK (node_seq>0),
  payload_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, node_stream_id, node_seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, node_stream_id) REFERENCES m_node_stream (tenant_id, team_id, node_stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_node_receipt_01 ON m_node_receipt (tenant_id, team_id, created_ms);
CREATE TRIGGER guard_node_receipt_update BEFORE UPDATE ON m_node_receipt FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 11 · m_task_event
CREATE TABLE m_task_event (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  seq BIGINT NOT NULL CHECK (seq>0),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  event_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(event_key) BETWEEN 1 AND 192 AND octet_length(event_key)<=512),
  event_type VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(event_type) BETWEEN 1 AND 64),
  stream_id VARCHAR(96) COLLATE "C" CHECK (length(stream_id) BETWEEN 1 AND 96),
  raw_seq BIGINT CHECK (raw_seq>=0),
  detail VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(detail) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, raw_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, detail) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((stream_id IS NULL AND raw_seq IS NULL) OR (stream_id IS NOT NULL AND raw_seq IS NOT NULL))),
  CONSTRAINT uq_task_event_01 UNIQUE (tenant_id, team_id, job_id, event_key)
);
CREATE INDEX ix_task_event_02 ON m_task_event (tenant_id, team_id, created_ms, job_id);
CREATE INDEX ix_task_event_03 ON m_task_event (tenant_id, team_id, stream_id, raw_seq);
CREATE INDEX ix_task_event_04 ON m_task_event (tenant_id, team_id, detail);
CREATE TRIGGER guard_task_event_update BEFORE UPDATE ON m_task_event FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 11 · m_answer_snapshot
CREATE TABLE m_answer_snapshot (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  body_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(body_id) BETWEEN 1 AND 96),
  utf16_end BIGINT NOT NULL CHECK (utf16_end>=0),
  prefix_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (prefix_hash ~ '^[0-9a-f]{64}$'),
  updated_ms BIGINT NOT NULL CHECK (updated_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('partial', 'delivered', 'blocked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_answer_snapshot_01 ON m_answer_snapshot (tenant_id, team_id, state, updated_ms);
CREATE INDEX ix_answer_snapshot_02 ON m_answer_snapshot (tenant_id, team_id, body_id);

-- 域 11 · m_runtime_turn
CREATE TABLE m_runtime_turn (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  stream_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96),
  turn_no BIGINT NOT NULL CHECK (turn_no>=0),
  start_seq BIGINT CHECK (start_seq>=0),
  end_seq BIGINT CHECK (end_seq>=0),
  snapshot_id VARCHAR(96) COLLATE "C" CHECK (length(snapshot_id) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('partial', 'ended', 'verified', 'gap')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id, turn_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id) REFERENCES m_source_stream (tenant_id, team_id, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, start_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, end_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, snapshot_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'verified' OR (start_seq IS NOT NULL AND end_seq IS NOT NULL AND start_seq<=end_seq))
);
CREATE INDEX ix_runtime_turn_01 ON m_runtime_turn (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_runtime_turn_02 ON m_runtime_turn (tenant_id, team_id, snapshot_id);

-- 域 11 · m_outbox
CREATE TABLE m_outbox (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  outbox_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(outbox_id) BETWEEN 1 AND 96),
  topic VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(topic) BETWEEN 1 AND 64),
  aggregate_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(aggregate_key) BETWEEN 1 AND 192 AND octet_length(aggregate_key)<=512),
  version_no BIGINT NOT NULL CHECK (version_no>0),
  destination VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(destination) BETWEEN 1 AND 64),
  body_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  envelope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(envelope) BETWEEN 1 AND 96),
  due_ms BIGINT NOT NULL CHECK (due_ms>=0),
  lock_until BIGINT CHECK (lock_until>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('ready', 'inflight', 'acked', 'unknown', 'quarantined')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, outbox_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, envelope) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_outbox_01 UNIQUE (tenant_id, team_id, topic, aggregate_key, version_no, destination)
);
CREATE INDEX ix_outbox_02 ON m_outbox (state, due_ms, tenant_id, team_id);
CREATE INDEX ix_outbox_03 ON m_outbox (tenant_id, team_id, envelope);
CREATE TRIGGER guard_outbox_update BEFORE UPDATE ON m_outbox FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.outbox_id IS DISTINCT FROM NEW.outbox_id OR OLD.topic IS DISTINCT FROM NEW.topic OR OLD.aggregate_key IS DISTINCT FROM NEW.aggregate_key OR OLD.version_no IS DISTINCT FROM NEW.version_no OR OLD.destination IS DISTINCT FROM NEW.destination OR OLD.body_hash IS DISTINCT FROM NEW.body_hash OR OLD.envelope IS DISTINCT FROM NEW.envelope)
  EXECUTE FUNCTION m_protect_fact();

-- 域 11 · m_inbox_record
CREATE TABLE m_inbox_record (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  consumer VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(consumer) BETWEEN 1 AND 64),
  producer VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(producer) BETWEEN 1 AND 64),
  outbox_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(outbox_id) BETWEEN 1 AND 96),
  body_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  effect_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(effect_key) BETWEEN 1 AND 192 AND octet_length(effect_key)<=512),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, consumer, producer, outbox_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_inbox_record_01 ON m_inbox_record (tenant_id, team_id, effect_key, created_ms);
CREATE TRIGGER guard_inbox_record_update BEFORE UPDATE ON m_inbox_record FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 12 · m_staff
CREATE TABLE m_staff (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'staff' CHECK (kind IN ('member', 'staff', 'app', 'system')),
  employee_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(employee_code) BETWEEN 1 AND 64),
  supervisor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(supervisor) BETWEEN 1 AND 96),
  profile VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(profile) BETWEEN 1 AND 96),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('trial', 'active', 'paused')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, kind) REFERENCES m_principal (tenant_id, team_id, principal_id, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, supervisor) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, profile) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (kind='staff'),
  CONSTRAINT uq_staff_01 UNIQUE (tenant_id, team_id, employee_code)
);
CREATE INDEX ix_staff_02 ON m_staff (tenant_id, team_id, supervisor, state);
CREATE INDEX ix_staff_03 ON m_staff (tenant_id, team_id, profile);
CREATE TRIGGER guard_staff_update BEFORE UPDATE ON m_staff FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.staff_id IS DISTINCT FROM NEW.staff_id)
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_staff_delete BEFORE DELETE ON m_staff FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 12 · m_staff_assignment
CREATE TABLE m_staff_assignment (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  dependency_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (dependency_hash ~ '^[0-9a-f]{64}$'),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  trial_ref VARCHAR(256) COLLATE "C" CHECK (length(trial_ref) BETWEEN 1 AND 256 AND octet_length(trial_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('testing', 'active', 'blocked', 'revoked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, agent_id, agent_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id) REFERENCES m_staff (tenant_id, team_id, staff_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR trial_ref IS NOT NULL)
);
CREATE INDEX ix_staff_assignment_01 ON m_staff_assignment (tenant_id, team_id, agent_id, agent_ver, state);

-- 域 12 · m_staff_case
CREATE TABLE m_staff_case (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  case_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  lane VARCHAR(64) COLLATE "C" NOT NULL CHECK (lane IN ('position', 'personal', 'trial')),
  personal_owner VARCHAR(96) COLLATE "C" CHECK (length(personal_owner) BETWEEN 1 AND 96),
  initiator VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(initiator) BETWEEN 1 AND 96),
  nonce VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(nonce) BETWEEN 1 AND 96),
  parent_case VARCHAR(96) COLLATE "C" CHECK (length(parent_case) BETWEEN 1 AND 96),
  due_ms BIGINT NOT NULL CHECK (due_ms>=0),
  alarm_ms BIGINT CHECK (alarm_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('offered', 'working', 'review', 'waiting', 'failed', 'human', 'closed', 'cancelled')),
  brief VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(brief) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, case_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id) REFERENCES m_staff (tenant_id, team_id, staff_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, personal_owner) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, initiator) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, parent_case) REFERENCES m_staff_case (tenant_id, team_id, case_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, brief) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((lane='personal' AND personal_owner IS NOT NULL) OR (lane<>'personal' AND personal_owner IS NULL))),
  CHECK (parent_case IS NULL OR parent_case<>case_id),
  CONSTRAINT uq_staff_case_01 UNIQUE (tenant_id, team_id, staff_id, lane, initiator, nonce),
  CONSTRAINT uq_staff_case_02 UNIQUE (tenant_id, team_id, staff_id, case_id)
);
CREATE INDEX ix_staff_case_03 ON m_staff_case (tenant_id, team_id, staff_id, state, alarm_ms);
CREATE INDEX ix_staff_case_04 ON m_staff_case (tenant_id, team_id, personal_owner);
CREATE INDEX ix_staff_case_05 ON m_staff_case (tenant_id, team_id, initiator);
CREATE INDEX ix_staff_case_06 ON m_staff_case (tenant_id, team_id, parent_case);
CREATE INDEX ix_staff_case_07 ON m_staff_case (tenant_id, team_id, brief);

-- 域 12 · m_case_job
CREATE TABLE m_case_job (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  case_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96),
  round_no BIGINT NOT NULL CHECK (round_no>0),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  cited_job VARCHAR(96) COLLATE "C" CHECK (length(cited_job) BETWEEN 1 AND 96),
  excerpt_chars BIGINT NOT NULL DEFAULT 0 CHECK (excerpt_chars>=0),
  selection VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(selection) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, case_id, round_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, case_id) REFERENCES m_staff_case (tenant_id, team_id, staff_id, case_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, agent_id, agent_ver) REFERENCES m_staff_assignment (tenant_id, team_id, staff_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, cited_job) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, selection) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (excerpt_chars<=1500 AND (cited_job IS NOT NULL OR excerpt_chars=0)),
  CONSTRAINT uq_case_job_01 UNIQUE (tenant_id, team_id, job_id)
);
CREATE INDEX ix_case_job_02 ON m_case_job (tenant_id, team_id, staff_id, agent_id, agent_ver);
CREATE INDEX ix_case_job_03 ON m_case_job (tenant_id, team_id, cited_job);
CREATE INDEX ix_case_job_04 ON m_case_job (tenant_id, team_id, selection);
CREATE TRIGGER guard_case_job_update BEFORE UPDATE ON m_case_job FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 12 · m_case_action
CREATE TABLE m_case_action (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  case_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96),
  action_no BIGINT NOT NULL CHECK (action_no>0),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  action VARCHAR(64) COLLATE "C" NOT NULL CHECK (action IN ('accept', 'return', 'review', 'handoff', 'takeover', 'close', 'reopen', 'cancel')),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('pass', 'fail', 'pending', 'na')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, case_id, action_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, case_id) REFERENCES m_staff_case (tenant_id, team_id, case_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_case_action_01 ON m_case_action (tenant_id, team_id, actor, created_ms);
CREATE TRIGGER guard_case_action_update BEFORE UPDATE ON m_case_action FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 12 · m_staff_memory
CREATE TABLE m_staff_memory (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  memory_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(memory_id) BETWEEN 1 AND 96),
  memory_ver BIGINT NOT NULL CHECK (memory_ver>0),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  private_owner VARCHAR(96) COLLATE "C" CHECK (length(private_owner) BETWEEN 1 AND 96),
  body_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(body_id) BETWEEN 1 AND 96),
  pinned SMALLINT NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('current', 'replaced', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, memory_id, memory_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id) REFERENCES m_staff (tenant_id, team_id, staff_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, private_owner) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_staff_memory_01 ON m_staff_memory (tenant_id, team_id, memory_id) WHERE state='current';
CREATE INDEX ix_staff_memory_02 ON m_staff_memory (tenant_id, team_id, staff_id, private_owner, state, pinned, changed_ms);
CREATE INDEX ix_staff_memory_03 ON m_staff_memory (tenant_id, team_id, private_owner);
CREATE INDEX ix_staff_memory_04 ON m_staff_memory (tenant_id, team_id, body_id);

-- 域 12 · m_staff_trigger
CREATE TABLE m_staff_trigger (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('calendar', 'event')),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  spec VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(spec) BETWEEN 1 AND 96),
  hours BIGINT NOT NULL CHECK (hours>0),
  next_due BIGINT CHECK (next_due>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('active', 'paused', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, rule_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, agent_id, agent_ver) REFERENCES m_staff_assignment (tenant_id, team_id, staff_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (hours<=744 AND (kind<>'calendar' OR state<>'active' OR next_due IS NOT NULL))
);
CREATE INDEX ix_staff_trigger_01 ON m_staff_trigger (tenant_id, team_id, state, next_due);
CREATE INDEX ix_staff_trigger_02 ON m_staff_trigger (tenant_id, team_id, spec);

-- 域 12 · m_trigger_receipt
CREATE TABLE m_trigger_receipt (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  event_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96),
  reference_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(reference_id) BETWEEN 1 AND 96),
  case_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96),
  receipt_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND octet_length(receipt_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, rule_id, event_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, rule_id) REFERENCES m_staff_trigger (tenant_id, team_id, staff_id, rule_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, case_id) REFERENCES m_staff_case (tenant_id, team_id, staff_id, case_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_trigger_receipt_01 ON m_trigger_receipt (tenant_id, team_id, case_id, created_ms);
CREATE TRIGGER guard_trigger_receipt_update BEFORE UPDATE ON m_trigger_receipt FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_price_version
CREATE TABLE m_price_version (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  price_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(price_id) BETWEEN 1 AND 96),
  price_ver BIGINT NOT NULL CHECK (price_ver>0),
  subject_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96),
  currency VARCHAR(3) COLLATE "C" NOT NULL CHECK (length(currency) BETWEEN 1 AND 3),
  rates VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rates) BETWEEN 1 AND 96),
  valid_from BIGINT NOT NULL CHECK (valid_from>=0),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, price_id, price_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, rates) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_price_version_01 ON m_price_version (tenant_id, team_id, subject_id, valid_from);
CREATE INDEX ix_price_version_02 ON m_price_version (tenant_id, team_id, rates);
CREATE TRIGGER guard_price_version_update BEFORE UPDATE ON m_price_version FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_budget_rule
CREATE TABLE m_budget_rule (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  team_id VARCHAR(96) COLLATE "C" CHECK (length(team_id) BETWEEN 1 AND 96),
  subject_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (subject_kind IN ('tenant', 'team', 'member', 'staff', 'agent', 'model', 'application')),
  subject_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96),
  period VARCHAR(64) COLLATE "C" NOT NULL CHECK (period IN ('minute', 'day', 'month', 'job', 'live')),
  timezone VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  metric VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(metric) BETWEEN 1 AND 64),
  unit_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (unit_code IN ('token', 'call', 'e8', 'slot', 'byte')),
  limit_value BIGINT NOT NULL CHECK (limit_value>=0),
  enabled SMALLINT NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, rule_id, rule_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (subject_kind='tenant' OR team_id IS NOT NULL)
);
CREATE INDEX ix_budget_rule_01 ON m_budget_rule (tenant_id, subject_kind, subject_id, metric, rule_rev);
CREATE INDEX ix_budget_rule_02 ON m_budget_rule (tenant_id, team_id);
CREATE TRIGGER guard_budget_rule_update BEFORE UPDATE ON m_budget_rule FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_budget_ledger
CREATE TABLE m_budget_ledger (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  window_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND octet_length(window_key)<=512),
  used_units BIGINT NOT NULL DEFAULT 0 CHECK (used_units>=0),
  reserved_units BIGINT NOT NULL DEFAULT 0 CHECK (reserved_units>=0),
  extra_units BIGINT NOT NULL DEFAULT 0 CHECK (extra_units>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, rule_id, rule_rev, window_key),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id, rule_rev) REFERENCES m_budget_rule (tenant_id, rule_id, rule_rev) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_budget_ledger_01 ON m_budget_ledger (tenant_id, window_key, changed_ms);

-- 域 13 · m_budget_exception
CREATE TABLE m_budget_exception (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  change_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(change_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  window_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND octet_length(window_key)<=512),
  requester VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(requester) BETWEEN 1 AND 96),
  reviewer VARCHAR(96) COLLATE "C" CHECK (length(reviewer) BETWEEN 1 AND 96),
  extra_units BIGINT NOT NULL CHECK (extra_units>0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'revoked')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, change_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id, rule_rev, window_key) REFERENCES m_budget_ledger (tenant_id, rule_id, rule_rev, window_key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requester) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, reviewer) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_budget_exception_01 ON m_budget_exception (tenant_id, state, expires_ms);
CREATE INDEX ix_budget_exception_02 ON m_budget_exception (tenant_id, rule_id, rule_rev, window_key);
CREATE INDEX ix_budget_exception_03 ON m_budget_exception (tenant_id, requester);
CREATE INDEX ix_budget_exception_04 ON m_budget_exception (tenant_id, reviewer);

-- 域 13 · m_capacity_claim
CREATE TABLE m_capacity_claim (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  claim_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(claim_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  dimension VARCHAR(64) COLLATE "C" NOT NULL CHECK (dimension IN ('concurrency', 'node', 'provider', 'storage')),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  claim_no BIGINT NOT NULL CHECK (claim_no>0),
  units BIGINT NOT NULL CHECK (units>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('held', 'used', 'unknown', 'released')),
  release_ref VARCHAR(256) COLLATE "C" CHECK (length(release_ref) BETWEEN 1 AND 256 AND octet_length(release_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, claim_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'released' OR release_ref IS NOT NULL),
  CONSTRAINT uq_capacity_claim_01 UNIQUE (tenant_id, team_id, dimension, target_key, claim_no)
);
CREATE INDEX ix_capacity_claim_02 ON m_capacity_claim (tenant_id, dimension, state, team_id);

-- 域 13 · m_cost_baseline
CREATE TABLE m_cost_baseline (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  staff_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96),
  baseline_ver BIGINT NOT NULL CHECK (baseline_ver>0),
  sample_from BIGINT NOT NULL CHECK (sample_from>=0),
  sample_to BIGINT NOT NULL CHECK (sample_to>=0),
  sample_count BIGINT NOT NULL CHECK (sample_count>0),
  duration_ms BIGINT NOT NULL CHECK (duration_ms>=0),
  reviewed_ms BIGINT NOT NULL CHECK (reviewed_ms>=0),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, baseline_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id) REFERENCES m_staff (tenant_id, team_id, staff_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (sample_from<sample_to)
);
CREATE TRIGGER guard_cost_baseline_update BEFORE UPDATE ON m_cost_baseline FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_alert_rule
CREATE TABLE m_alert_rule (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  subject_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  spec VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(spec) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, rule_id, rule_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_alert_rule_01 ON m_alert_rule (tenant_id, team_id, subject_id, rule_rev);
CREATE INDEX ix_alert_rule_02 ON m_alert_rule (tenant_id, team_id, owner_id);
CREATE INDEX ix_alert_rule_03 ON m_alert_rule (tenant_id, team_id, spec);
CREATE TRIGGER guard_alert_rule_update BEFORE UPDATE ON m_alert_rule FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_usage_alert
CREATE TABLE m_usage_alert (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  alert_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(alert_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  window_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND octet_length(window_key)<=512),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'claimed', 'acknowledged', 'resolved')),
  evidence_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 256 AND octet_length(evidence_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, alert_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, rule_id, rule_rev) REFERENCES m_alert_rule (tenant_id, team_id, rule_id, rule_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_usage_alert_01 UNIQUE (tenant_id, team_id, rule_id, rule_rev, window_key)
);
CREATE INDEX ix_usage_alert_02 ON m_usage_alert (tenant_id, team_id, owner_id, state, changed_ms);

-- 域 14 · m_file_asset
CREATE TABLE m_file_asset (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  asset_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96),
  asset_ver BIGINT NOT NULL CHECK (asset_ver>0),
  uploader VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(uploader) BETWEEN 1 AND 96),
  name_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(name_ref) BETWEEN 1 AND 256 AND octet_length(name_ref)<=512),
  media VARCHAR(128) COLLATE "C" NOT NULL CHECK (length(media) BETWEEN 1 AND 128),
  size_bytes BIGINT NOT NULL CHECK (size_bytes>=0),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  original_id VARCHAR(96) COLLATE "C" CHECK (length(original_id) BETWEEN 1 AND 96),
  text_id VARCHAR(96) COLLATE "C" CHECK (length(text_id) BETWEEN 1 AND 96),
  origin_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (origin_hash ~ '^[0-9a-f]{64}$'),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, asset_id, asset_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, uploader) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, original_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, text_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (original_id IS NOT NULL OR text_id IS NOT NULL)
);
CREATE INDEX ix_file_asset_01 ON m_file_asset (tenant_id, team_id, uploader, origin_hash, digest);
CREATE INDEX ix_file_asset_02 ON m_file_asset (tenant_id, team_id, original_id);
CREATE INDEX ix_file_asset_03 ON m_file_asset (tenant_id, team_id, text_id);
CREATE TRIGGER guard_file_asset_update BEFORE UPDATE ON m_file_asset FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 14 · m_file_use
CREATE TABLE m_file_use (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  use_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(use_id) BETWEEN 1 AND 96),
  asset_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96),
  asset_ver BIGINT NOT NULL CHECK (asset_ver>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('chat', 'skill', 'task', 'result', 'assessment', 'site', 'operation')),
  target_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96),
  slot_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(slot_key) BETWEEN 1 AND 192 AND octet_length(slot_key)<=512),
  policy_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96),
  policy_rev BIGINT NOT NULL CHECK (policy_rev>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('active', 'revoked', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, use_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, asset_id, asset_ver) REFERENCES m_file_asset (tenant_id, team_id, asset_id, asset_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy_id, policy_rev) REFERENCES m_access_policy (tenant_id, team_id, policy_id, policy_rev) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_file_use_01 ON m_file_use (tenant_id, team_id, kind, target_id, slot_key) WHERE state='active';
CREATE INDEX ix_file_use_02 ON m_file_use (tenant_id, team_id, asset_id, asset_ver, state);
CREATE INDEX ix_file_use_03 ON m_file_use (tenant_id, team_id, policy_id, policy_rev);

-- 域 14 · m_knowledge_use
CREATE TABLE m_knowledge_use (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  retrieval_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(retrieval_id) BETWEEN 1 AND 96),
  binding_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(binding_id) BETWEEN 1 AND 96),
  access_rev BIGINT NOT NULL CHECK (access_rev>0),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  run_id VARCHAR(96) COLLATE "C" CHECK (length(run_id) BETWEEN 1 AND 96),
  connection_id VARCHAR(96) COLLATE "C" CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT CHECK (conn_rev>0),
  backend VARCHAR(64) COLLATE "C" NOT NULL CHECK (backend IN ('java', 'nest')),
  product VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(product) BETWEEN 1 AND 64),
  package_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64),
  purpose VARCHAR(64) COLLATE "C" NOT NULL CHECK (purpose IN ('probe', 'query')),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('blocked', 'empty', 'hit', 'unavailable', 'withheld')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, retrieval_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES m_kb_binding (tenant_id, binding_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id) REFERENCES m_execution_run (tenant_id, team_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (backend, product, package_ver) REFERENCES m_kb_package (backend, product, package_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((connection_id IS NULL AND conn_rev IS NULL) OR (connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
);
CREATE INDEX ix_knowledge_use_01 ON m_knowledge_use (tenant_id, team_id, run_id, purpose, created_ms);
CREATE INDEX ix_knowledge_use_02 ON m_knowledge_use (tenant_id, team_id, actor);
CREATE INDEX ix_knowledge_use_03 ON m_knowledge_use (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_knowledge_use_04 ON m_knowledge_use (backend, product, package_ver);
CREATE INDEX ix_knowledge_use_05 ON m_knowledge_use (tenant_id, binding_id);

-- 域 14 · m_citation
CREATE TABLE m_citation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  retrieval_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(retrieval_id) BETWEEN 1 AND 96),
  position BIGINT NOT NULL CHECK (position>0),
  doc_id VARCHAR(96) COLLATE "C" CHECK (length(doc_id) BETWEEN 1 AND 96),
  doc_ver BIGINT CHECK (doc_ver>0),
  upstream_ref VARCHAR(256) COLLATE "C" CHECK (length(upstream_ref) BETWEEN 1 AND 256 AND octet_length(upstream_ref)<=512),
  excerpt_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(excerpt_id) BETWEEN 1 AND 96),
  grant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, retrieval_id, position),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, retrieval_id) REFERENCES m_knowledge_use (tenant_id, team_id, retrieval_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id, doc_ver) REFERENCES m_document_version (tenant_id, doc_id, doc_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, grant_id) REFERENCES m_knowledge_grant (tenant_id, team_id, grant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, excerpt_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((doc_id IS NOT NULL AND doc_ver IS NOT NULL) OR (doc_id IS NULL AND doc_ver IS NULL AND upstream_ref IS NOT NULL)))
);
CREATE INDEX ix_citation_01 ON m_citation (tenant_id, team_id, doc_id, doc_ver);
CREATE INDEX ix_citation_02 ON m_citation (tenant_id, doc_id, doc_ver);
CREATE INDEX ix_citation_03 ON m_citation (tenant_id, team_id, grant_id);
CREATE INDEX ix_citation_04 ON m_citation (tenant_id, team_id, excerpt_id);
CREATE TRIGGER guard_citation_update BEFORE UPDATE ON m_citation FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 14 · m_lineage
CREATE TABLE m_lineage (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  source_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(source_kind) BETWEEN 1 AND 64),
  source_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND octet_length(source_key)<=512),
  target_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(target_kind) BETWEEN 1 AND 64),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  policy_rev BIGINT NOT NULL CHECK (policy_rev>0),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, source_kind, source_key, target_kind, target_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (source_kind<>target_kind OR source_key<>target_key)
);
CREATE INDEX ix_lineage_01 ON m_lineage (tenant_id, team_id, target_kind, target_key);
CREATE TRIGGER guard_lineage_update BEFORE UPDATE ON m_lineage FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 14 · m_intake
CREATE TABLE m_intake (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  intake_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(intake_id) BETWEEN 1 AND 96),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  agent_ver BIGINT NOT NULL CHECK (agent_ver>0),
  expected_count BIGINT NOT NULL DEFAULT 13 CHECK (expected_count>0),
  manifest_hash VARCHAR(64) COLLATE "C" CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  job_id VARCHAR(96) COLLATE "C" CHECK (length(job_id) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('collecting', 'frozen', 'submitted', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, intake_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'submitted' OR (job_id IS NOT NULL AND manifest_hash IS NOT NULL))
);
CREATE UNIQUE INDEX uq_intake_01 ON m_intake (tenant_id, team_id, job_id) WHERE job_id IS NOT NULL;
CREATE INDEX ix_intake_02 ON m_intake (tenant_id, team_id, owner_id, state, changed_ms);
CREATE INDEX ix_intake_03 ON m_intake (tenant_id, team_id, agent_id, agent_ver);
CREATE INDEX ix_intake_04 ON m_intake (tenant_id, team_id, job_id);

-- 域 14 · m_intake_line
CREATE TABLE m_intake_line (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  intake_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(intake_id) BETWEEN 1 AND 96),
  line_no BIGINT NOT NULL CHECK (line_no>0),
  line_rev BIGINT NOT NULL CHECK (line_rev>0),
  batch_no BIGINT NOT NULL CHECK (batch_no>0),
  batch_slot BIGINT NOT NULL CHECK (batch_slot>0),
  asset_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96),
  asset_ver BIGINT NOT NULL CHECK (asset_ver>0),
  source_ver_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (source_ver_hash ~ '^[0-9a-f]{64}$'),
  summary_id VARCHAR(96) COLLATE "C" CHECK (length(summary_id) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('saved', 'ready', 'missing', 'blocked', 'replaced')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, intake_id, line_no, line_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, intake_id) REFERENCES m_intake (tenant_id, team_id, intake_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, asset_id, asset_ver) REFERENCES m_file_asset (tenant_id, team_id, asset_id, asset_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, summary_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (batch_slot<=12 AND (state<>'ready' OR summary_id IS NOT NULL))
);
CREATE UNIQUE INDEX uq_intake_line_01 ON m_intake_line (tenant_id, team_id, intake_id, line_no) WHERE state<>'replaced';
CREATE UNIQUE INDEX uq_intake_line_02 ON m_intake_line (tenant_id, team_id, intake_id, source_ver_hash) WHERE state<>'replaced';
CREATE UNIQUE INDEX uq_intake_line_03 ON m_intake_line (tenant_id, team_id, intake_id, batch_no, batch_slot) WHERE state<>'replaced';
CREATE INDEX ix_intake_line_04 ON m_intake_line (tenant_id, team_id, asset_id, asset_ver);
CREATE INDEX ix_intake_line_05 ON m_intake_line (tenant_id, team_id, summary_id);

-- 域 14 · m_intake_confirmation
CREATE TABLE m_intake_confirmation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  intake_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(intake_id) BETWEEN 1 AND 96),
  manifest_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  confirmation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(confirmation_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, intake_id, manifest_hash, confirmation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, intake_id) REFERENCES m_intake (tenant_id, team_id, intake_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_intake_confirmation_01 ON m_intake_confirmation (tenant_id, team_id, job_id, created_ms);
CREATE INDEX ix_intake_confirmation_02 ON m_intake_confirmation (tenant_id, team_id, actor);
CREATE TRIGGER guard_intake_confirmation_update BEFORE UPDATE ON m_intake_confirmation FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 14 · m_site
CREATE TABLE m_site (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  site_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  draft_ver BIGINT CHECK (draft_ver>0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('private', 'blocked', 'archived')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, site_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_site_01 ON m_site (tenant_id, team_id, owner_id, state, changed_ms);

-- 域 14 · m_site_version
CREATE TABLE m_site_version (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  site_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96),
  site_ver BIGINT NOT NULL CHECK (site_ver>0),
  package_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(package_id) BETWEEN 1 AND 96),
  package_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (package_hash ~ '^[0-9a-f]{64}$'),
  config_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (config_hash ~ '^[0-9a-f]{64}$'),
  manifest VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(manifest) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, site_id, site_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, site_id) REFERENCES m_site (tenant_id, team_id, site_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, package_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, manifest) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_site_version_01 ON m_site_version (tenant_id, team_id, package_hash, config_hash);
CREATE INDEX ix_site_version_02 ON m_site_version (tenant_id, team_id, package_id);
CREATE INDEX ix_site_version_03 ON m_site_version (tenant_id, team_id, manifest);
CREATE TRIGGER guard_site_version_update BEFORE UPDATE ON m_site_version FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 14 · m_site_edit
CREATE TABLE m_site_edit (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  edit_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(edit_id) BETWEEN 1 AND 96),
  site_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96),
  base_ver BIGINT NOT NULL CHECK (base_ver>0),
  job_id VARCHAR(96) COLLATE "C" CHECK (length(job_id) BETWEEN 1 AND 96),
  preview_hash VARCHAR(64) COLLATE "C" CHECK (preview_hash ~ '^[0-9a-f]{64}$'),
  config_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (config_hash ~ '^[0-9a-f]{64}$'),
  draft_ref VARCHAR(256) COLLATE "C" CHECK (length(draft_ref) BETWEEN 1 AND 256 AND octet_length(draft_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('editing', 'preview', 'applied', 'saved', 'conflict', 'discarded')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, edit_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, site_id, base_ver) REFERENCES m_site_version (tenant_id, team_id, site_id, site_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_site_edit_01 ON m_site_edit (tenant_id, team_id, site_id, state, changed_ms);
CREATE INDEX ix_site_edit_02 ON m_site_edit (tenant_id, team_id, job_id);

-- 域 14 · m_site_publication
CREATE TABLE m_site_publication (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  publication_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(publication_id) BETWEEN 1 AND 96),
  site_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96),
  site_ver BIGINT NOT NULL CHECK (site_ver>0),
  audience VARCHAR(64) COLLATE "C" NOT NULL CHECK (audience IN ('private', 'space', 'anonymous')),
  channel_key VARCHAR(64) COLLATE "C" NOT NULL CHECK (channel_key ~ '^[0-9a-f]{64}$'),
  recipient_team VARCHAR(96) COLLATE "C" CHECK (length(recipient_team) BETWEEN 1 AND 96),
  sample_id VARCHAR(96) COLLATE "C" CHECK (length(sample_id) BETWEEN 1 AND 96),
  link_hash VARCHAR(64) COLLATE "C" CHECK (link_hash ~ '^[0-9a-f]{64}$'),
  expires_ms BIGINT CHECK (expires_ms>=0),
  review_id VARCHAR(96) COLLATE "C" CHECK (length(review_id) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('live', 'withdrawn', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, publication_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, site_id, site_ver) REFERENCES m_site_version (tenant_id, team_id, site_id, site_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recipient_team) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, sample_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, review_id) REFERENCES m_review_request (tenant_id, team_id, review_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (audience<>'anonymous' OR (sample_id IS NOT NULL AND link_hash IS NOT NULL AND expires_ms IS NOT NULL)),
  CHECK (audience<>'space' OR recipient_team IS NOT NULL)
);
CREATE UNIQUE INDEX uq_site_publication_01 ON m_site_publication (tenant_id, team_id, channel_key) WHERE state='live';
CREATE INDEX ix_site_publication_02 ON m_site_publication (tenant_id, team_id, site_id, site_ver, state);
CREATE INDEX ix_site_publication_03 ON m_site_publication (tenant_id, team_id, sample_id);
CREATE INDEX ix_site_publication_04 ON m_site_publication (tenant_id, team_id, review_id);
CREATE INDEX ix_site_publication_05 ON m_site_publication (tenant_id, recipient_team);

-- 域 15 · m_team_settings
CREATE TABLE m_team_settings (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  default_model VARCHAR(96) COLLATE "C" CHECK (length(default_model) BETWEEN 1 AND 96),
  model_ver BIGINT CHECK (model_ver>0),
  review_hours BIGINT NOT NULL CHECK (review_hours>0),
  require_tests SMALLINT NOT NULL CHECK (require_tests IN (0,1)),
  review_required SMALLINT NOT NULL CHECK (review_required IN (0,1)),
  approve_tasks SMALLINT NOT NULL CHECK (approve_tasks IN (0,1)),
  preferences VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(preferences) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, default_model, model_ver) REFERENCES m_model_config (tenant_id, team_id, model_id, model_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, preferences) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((default_model IS NULL AND model_ver IS NULL) OR (default_model IS NOT NULL AND model_ver IS NOT NULL)))
);
CREATE INDEX ix_team_settings_01 ON m_team_settings (tenant_id, team_id, default_model, model_ver);
CREATE INDEX ix_team_settings_02 ON m_team_settings (tenant_id, team_id, preferences);

-- 域 15 · m_absence
CREATE TABLE m_absence (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  from_ms BIGINT NOT NULL CHECK (from_ms>=0),
  until_ms BIGINT NOT NULL CHECK (until_ms>=0),
  delegate_id VARCHAR(96) COLLATE "C" CHECK (length(delegate_id) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('scheduled', 'active', 'revoked', 'expired')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id, from_ms),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, delegate_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (from_ms<until_ms AND (delegate_id IS NULL OR delegate_id<>member_id))
);
CREATE INDEX ix_absence_01 ON m_absence (tenant_id, team_id, state, until_ms);
CREATE INDEX ix_absence_02 ON m_absence (tenant_id, team_id, delegate_id);

-- 域 15 · m_tool_draft
CREATE TABLE m_tool_draft (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  draft_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(draft_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  tool_id VARCHAR(96) COLLATE "C" CHECK (length(tool_id) BETWEEN 1 AND 96),
  tool_ver BIGINT CHECK (tool_ver>0),
  spec VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(spec) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('editing', 'confirmed', 'discarded')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, draft_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((tool_id IS NULL AND tool_ver IS NULL) OR (tool_id IS NOT NULL AND tool_ver IS NOT NULL)))
);
CREATE INDEX ix_tool_draft_01 ON m_tool_draft (tenant_id, team_id, actor, state, changed_ms);
CREATE INDEX ix_tool_draft_02 ON m_tool_draft (tenant_id, team_id, tool_id, tool_ver);
CREATE INDEX ix_tool_draft_03 ON m_tool_draft (tenant_id, team_id, spec);

-- 域 15 · m_agent_card
CREATE TABLE m_agent_card (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  card_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(card_id) BETWEEN 1 AND 96),
  card_ver BIGINT NOT NULL CHECK (card_ver>0),
  connection_id VARCHAR(96) COLLATE "C" CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT CHECK (conn_rev>0),
  data_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(data_id) BETWEEN 1 AND 96),
  origin_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (origin_hash ~ '^[0-9a-f]{64}$'),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, card_id, card_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, data_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((connection_id IS NULL AND conn_rev IS NULL) OR (connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
);
CREATE INDEX ix_agent_card_01 ON m_agent_card (tenant_id, team_id, connection_id, conn_rev, created_ms);
CREATE INDEX ix_agent_card_02 ON m_agent_card (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_agent_card_03 ON m_agent_card (tenant_id, team_id, data_id);
CREATE TRIGGER guard_agent_card_update BEFORE UPDATE ON m_agent_card FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 15 · m_test_sample
CREATE TABLE m_test_sample (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  sample_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(sample_id) BETWEEN 1 AND 96),
  sample_ver BIGINT NOT NULL CHECK (sample_ver>0),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  check_rev BIGINT NOT NULL CHECK (check_rev>0),
  required_flag SMALLINT NOT NULL CHECK (required_flag IN (0,1)),
  sample_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (sample_hash ~ '^[0-9a-f]{64}$'),
  definition VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(definition) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, sample_id, sample_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, definition) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_test_sample_01 ON m_test_sample (tenant_id, team_id, agent_id, check_rev);
CREATE INDEX ix_test_sample_02 ON m_test_sample (tenant_id, team_id, definition);
CREATE TRIGGER guard_test_sample_update BEFORE UPDATE ON m_test_sample FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 15 · m_test_run
CREATE TABLE m_test_run (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  test_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(test_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('draft', 'sample', 'probe', 'assessment', 'environment', 'editor')),
  agent_id VARCHAR(96) COLLATE "C" CHECK (length(agent_id) BETWEEN 1 AND 96),
  draft_rev BIGINT CHECK (draft_rev>0),
  sample_id VARCHAR(96) COLLATE "C" CHECK (length(sample_id) BETWEEN 1 AND 96),
  sample_ver BIGINT CHECK (sample_ver>0),
  proof_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (proof_hash ~ '^[0-9a-f]{64}$'),
  binding_ref VARCHAR(256) COLLATE "C" CHECK (length(binding_ref) BETWEEN 1 AND 256 AND octet_length(binding_ref)<=512),
  result_ref VARCHAR(256) COLLATE "C" CHECK (length(result_ref) BETWEEN 1 AND 256 AND octet_length(result_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('queued', 'running', 'passed', 'failed', 'unverified', 'cancelled')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, test_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, sample_id, sample_ver) REFERENCES m_test_sample (tenant_id, team_id, sample_id, sample_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((sample_id IS NULL AND sample_ver IS NULL) OR (sample_id IS NOT NULL AND sample_ver IS NOT NULL)))
);
CREATE INDEX ix_test_run_01 ON m_test_run (tenant_id, team_id, agent_id, draft_rev, created_ms);
CREATE INDEX ix_test_run_02 ON m_test_run (tenant_id, team_id, sample_id, sample_ver);
CREATE INDEX ix_test_run_03 ON m_test_run (tenant_id, team_id, actor);

-- 域 15 · m_test_allocation
CREATE TABLE m_test_allocation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  test_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(test_id) BETWEEN 1 AND 96),
  resource_no BIGINT NOT NULL CHECK (resource_no>0),
  suite_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96),
  suite_ver VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64),
  allocation_id VARCHAR(64) COLLATE "C" NOT NULL CHECK (allocation_id ~ '^[0-9a-f]{64}$'),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  resource_key VARCHAR(96) COLLATE "C" CHECK (length(resource_key) BETWEEN 1 AND 96),
  purpose VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'test' CHECK (purpose IN ('formal', 'test')),
  holder VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(holder) BETWEEN 1 AND 96),
  lease_epoch BIGINT NOT NULL CHECK (lease_epoch>0),
  lease_until BIGINT NOT NULL CHECK (lease_until>=0),
  close_ref VARCHAR(256) COLLATE "C" CHECK (length(close_ref) BETWEEN 1 AND 256 AND octet_length(close_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('creating', 'active', 'finalizing', 'releasing', 'released', 'cleanup-pending', 'failed')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, test_id, resource_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, test_id) REFERENCES m_test_run (tenant_id, team_id, test_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (resource_key, purpose) REFERENCES m_provider_resource (resource_key, purpose) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (purpose='test'),
  CHECK (state NOT IN ('released','failed') OR close_ref IS NOT NULL),
  CONSTRAINT uq_test_allocation_01 UNIQUE (tenant_id, team_id, allocation_id)
);
CREATE UNIQUE INDEX uq_test_allocation_02 ON m_test_allocation (resource_key) WHERE resource_key IS NOT NULL;
CREATE INDEX ix_test_allocation_03 ON m_test_allocation (tenant_id, team_id, state, lease_until);
CREATE INDEX ix_test_allocation_04 ON m_test_allocation (suite_id, suite_ver);
CREATE INDEX ix_test_allocation_05 ON m_test_allocation (resource_key, purpose);

-- 域 15 · m_answer_feedback
CREATE TABLE m_answer_feedback (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  rating VARCHAR(64) COLLATE "C" NOT NULL CHECK (rating IN ('good', 'bad', 'cleared')),
  note_id VARCHAR(96) COLLATE "C" CHECK (length(note_id) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt, actor),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_answer_snapshot (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, note_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_answer_feedback_01 ON m_answer_feedback (tenant_id, team_id, rating, changed_ms);
CREATE INDEX ix_answer_feedback_02 ON m_answer_feedback (tenant_id, team_id, actor);
CREATE INDEX ix_answer_feedback_03 ON m_answer_feedback (tenant_id, team_id, note_id);

-- 域 15 · m_quality_case
CREATE TABLE m_quality_case (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  quality_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(quality_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT CHECK (attempt>0),
  test_id VARCHAR(96) COLLATE "C" CHECK (length(test_id) BETWEEN 1 AND 96),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  due_ms BIGINT CHECK (due_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'assessing', 'retest', 'resolved', 'closed')),
  material VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(material) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, quality_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, test_id) REFERENCES m_test_run (tenant_id, team_id, test_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, material) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((job_id IS NOT NULL AND attempt IS NOT NULL) OR (job_id IS NULL AND attempt IS NULL AND test_id IS NOT NULL)))
);
CREATE INDEX ix_quality_case_01 ON m_quality_case (tenant_id, team_id, owner_id, state, due_ms);
CREATE INDEX ix_quality_case_02 ON m_quality_case (tenant_id, team_id, job_id, attempt);
CREATE INDEX ix_quality_case_03 ON m_quality_case (tenant_id, team_id, agent_id);
CREATE INDEX ix_quality_case_04 ON m_quality_case (tenant_id, team_id, test_id);
CREATE INDEX ix_quality_case_05 ON m_quality_case (tenant_id, team_id, material);

-- 域 15 · m_assessment
CREATE TABLE m_assessment (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  quality_id VARCHAR(96) COLLATE "C" CHECK (length(quality_id) BETWEEN 1 AND 96),
  assessment_no BIGINT NOT NULL CHECK (assessment_no>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('rule', 'human', 'ai', 'final')),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  verdict VARCHAR(64) COLLATE "C" NOT NULL CHECK (verdict IN ('pass', 'fail', 'unknown')),
  evidence VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(evidence) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  assessment_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(assessment_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT CHECK (attempt>0),
  answer_rev BIGINT CHECK (answer_rev>0),
  test_id VARCHAR(96) COLLATE "C" CHECK (length(test_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  round_no BIGINT NOT NULL CHECK (round_no>0),
  PRIMARY KEY (tenant_id, team_id, assessment_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, quality_id) REFERENCES m_quality_case (tenant_id, team_id, quality_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, evidence) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_answer_snapshot (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, test_id) REFERENCES m_test_run (tenant_id, team_id, test_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((job_id IS NOT NULL AND attempt IS NOT NULL AND answer_rev IS NOT NULL AND test_id IS NULL) OR (job_id IS NULL AND attempt IS NULL AND answer_rev IS NULL AND test_id IS NOT NULL))
);
CREATE INDEX ix_assessment_01 ON m_assessment (tenant_id, team_id, kind, verdict, created_ms);
CREATE INDEX ix_assessment_02 ON m_assessment (tenant_id, team_id, actor);
CREATE INDEX ix_assessment_03 ON m_assessment (tenant_id, team_id, evidence);
CREATE TRIGGER guard_assessment_update BEFORE UPDATE ON m_assessment FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE INDEX ix_assessment_04 ON m_assessment (tenant_id, team_id, quality_id);
CREATE UNIQUE INDEX uq_assessment_05 ON m_assessment (tenant_id, team_id, job_id, attempt, answer_rev, rule_rev, round_no, assessment_no) WHERE job_id IS NOT NULL;
CREATE UNIQUE INDEX uq_assessment_06 ON m_assessment (tenant_id, team_id, test_id, rule_rev, round_no, assessment_no) WHERE test_id IS NOT NULL;

-- 域 15 · m_verify_batch
CREATE TABLE m_verify_batch (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  quality_id VARCHAR(96) COLLATE "C" CHECK (length(quality_id) BETWEEN 1 AND 96),
  source_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  planned BIGINT NOT NULL CHECK (planned>0),
  checked BIGINT NOT NULL DEFAULT 0 CHECK (checked>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('running', 'partial', 'complete', 'blocked')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  job_id VARCHAR(96) COLLATE "C" CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT CHECK (attempt>0),
  answer_rev BIGINT CHECK (answer_rev>0),
  test_id VARCHAR(96) COLLATE "C" CHECK (length(test_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  round_no BIGINT NOT NULL CHECK (round_no>0),
  scan_manifest VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(scan_manifest) BETWEEN 1 AND 96),
  PRIMARY KEY (tenant_id, team_id, batch_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, quality_id) REFERENCES m_quality_case (tenant_id, team_id, quality_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (planned<=1000 AND checked<=planned AND (state<>'complete' OR checked=planned)),
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_answer_snapshot (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, test_id) REFERENCES m_test_run (tenant_id, team_id, test_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((job_id IS NOT NULL AND attempt IS NOT NULL AND answer_rev IS NOT NULL AND test_id IS NULL) OR (job_id IS NULL AND attempt IS NULL AND answer_rev IS NULL AND test_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, team_id, scan_manifest) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_verify_batch_01 ON m_verify_batch (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_verify_batch_02 ON m_verify_batch (tenant_id, team_id, quality_id);
CREATE INDEX ix_verify_batch_03 ON m_verify_batch (tenant_id, team_id, scan_manifest);
CREATE UNIQUE INDEX uq_verify_batch_04 ON m_verify_batch (tenant_id, team_id, job_id, attempt, answer_rev, source_hash, rule_rev, round_no) WHERE job_id IS NOT NULL;
CREATE UNIQUE INDEX uq_verify_batch_05 ON m_verify_batch (tenant_id, team_id, test_id, source_hash, rule_rev, round_no) WHERE test_id IS NOT NULL;
CREATE TRIGGER lock_verify_batch BEFORE UPDATE ON m_verify_batch FOR EACH ROW WHEN (NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.team_id IS DISTINCT FROM OLD.team_id OR NEW.batch_id IS DISTINCT FROM OLD.batch_id OR NEW.quality_id IS DISTINCT FROM OLD.quality_id OR NEW.job_id IS DISTINCT FROM OLD.job_id OR NEW.attempt IS DISTINCT FROM OLD.attempt OR NEW.answer_rev IS DISTINCT FROM OLD.answer_rev OR NEW.test_id IS DISTINCT FROM OLD.test_id OR NEW.rule_rev IS DISTINCT FROM OLD.rule_rev OR NEW.round_no IS DISTINCT FROM OLD.round_no OR NEW.source_hash IS DISTINCT FROM OLD.source_hash OR NEW.planned IS DISTINCT FROM OLD.planned) EXECUTE FUNCTION m_protect_fact();

-- 域 15 · m_verify_fact
CREATE TABLE m_verify_fact (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  row_no BIGINT NOT NULL CHECK (row_no>0),
  field_key VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(field_key) BETWEEN 1 AND 64),
  original_row BIGINT NOT NULL CHECK (original_row>0),
  evidence_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 96),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('verified', 'mismatch', 'unknown')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  file_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(file_key) BETWEEN 1 AND 96),
  sheet_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(sheet_key) BETWEEN 1 AND 96),
  PRIMARY KEY (tenant_id, team_id, batch_id, file_key, sheet_key, original_row, field_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, batch_id) REFERENCES m_verify_batch (tenant_id, team_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, evidence_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_verify_fact_01 ON m_verify_fact (tenant_id, team_id, batch_id, result, row_no);
CREATE INDEX ix_verify_fact_02 ON m_verify_fact (tenant_id, team_id, evidence_id);
CREATE TRIGGER guard_verify_fact_update BEFORE UPDATE ON m_verify_fact FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 16 · m_change_impact
CREATE TABLE m_change_impact (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  change_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(change_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  target_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96),
  before_rev BIGINT NOT NULL CHECK (before_rev>0),
  form_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (form_hash ~ '^[0-9a-f]{64}$'),
  impact_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (impact_hash ~ '^[0-9a-f]{64}$'),
  preview VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(preview) BETWEEN 1 AND 96),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('preview', 'applied', 'stale', 'aborted')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, change_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, preview) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_change_impact_01 ON m_change_impact (tenant_id, team_id, kind, target_id, created_ms);
CREATE INDEX ix_change_impact_02 ON m_change_impact (tenant_id, team_id, actor);
CREATE INDEX ix_change_impact_03 ON m_change_impact (tenant_id, team_id, preview);

-- 域 16 · m_impact_review
CREATE TABLE m_impact_review (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  review_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(review_id) BETWEEN 1 AND 96),
  change_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(change_id) BETWEEN 1 AND 96),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  owner_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96),
  due_ms BIGINT NOT NULL CHECK (due_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'retained', 'revoked', 'expired')),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, review_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, change_id) REFERENCES m_change_impact (tenant_id, team_id, change_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_impact_review_01 UNIQUE (tenant_id, team_id, change_id, target_key)
);
CREATE INDEX ix_impact_review_02 ON m_impact_review (tenant_id, team_id, owner_id, state, due_ms);

-- 域 16 · m_inbox_seen
CREATE TABLE m_inbox_seen (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  scope_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(scope_key) BETWEEN 1 AND 192 AND octet_length(scope_key)<=512),
  event_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(event_key) BETWEEN 1 AND 192 AND octet_length(event_key)<=512),
  stamp BIGINT NOT NULL CHECK (stamp>0),
  seen_ms BIGINT NOT NULL CHECK (seen_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id, scope_key, event_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_inbox_seen_01 ON m_inbox_seen (tenant_id, team_id, member_id, seen_ms);

-- 域 16 · m_handover
CREATE TABLE m_handover (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  handover_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(handover_id) BETWEEN 1 AND 96),
  from_member VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(from_member) BETWEEN 1 AND 96),
  to_member VARCHAR(96) COLLATE "C" CHECK (length(to_member) BETWEEN 1 AND 96),
  nonce VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(nonce) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('sheet', 'staff', 'approval')),
  body VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(body) BETWEEN 1 AND 96),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('preview', 'confirmed', 'expired', 'cancelled')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, handover_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, from_member) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, to_member) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_handover_01 UNIQUE (tenant_id, team_id, from_member, nonce)
);
CREATE INDEX ix_handover_02 ON m_handover (tenant_id, team_id, state, expires_ms);
CREATE INDEX ix_handover_03 ON m_handover (tenant_id, team_id, to_member);
CREATE INDEX ix_handover_04 ON m_handover (tenant_id, team_id, body);

-- 域 16 · m_notification_route
CREATE TABLE m_notification_route (
  route_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  endpoint_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(endpoint_ref) BETWEEN 1 AND 256 AND octet_length(endpoint_ref)<=512),
  secret_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(secret_ref) BETWEEN 1 AND 256 AND octet_length(secret_ref)<=512),
  enabled SMALLINT NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (route_id)
);

-- 域 16 · m_team_route
CREATE TABLE m_team_route (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  route_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96),
  enabled SMALLINT NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, route_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (route_id) REFERENCES m_notification_route (route_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_team_route_01 ON m_team_route (route_id);

-- 域 16 · m_notification_consent
CREATE TABLE m_notification_consent (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  route_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  recipient_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(recipient_ref) BETWEEN 1 AND 256 AND octet_length(recipient_ref)<=512),
  consent SMALLINT NOT NULL CHECK (consent IN (0,1)),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, route_id, member_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, route_id) REFERENCES m_team_route (tenant_id, team_id, route_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_notification_consent_01 ON m_notification_consent (tenant_id, team_id, member_id, expires_ms);

-- 域 16 · m_notice_intent
CREATE TABLE m_notice_intent (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  notice_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(notice_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('terminal', 'wait', 'impact', 'quality', 'expiry', 'budget', 'incident', 'handover')),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  stamp BIGINT NOT NULL CHECK (stamp>0),
  member_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT CHECK (attempt>0),
  due_ms BIGINT NOT NULL CHECK (due_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('ready', 'sent', 'blocked', 'unknown')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, notice_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((job_id IS NULL AND attempt IS NULL AND kind<>'terminal') OR (job_id IS NOT NULL AND attempt IS NOT NULL))),
  CONSTRAINT uq_notice_intent_01 UNIQUE (tenant_id, team_id, kind, target_key, stamp, member_id)
);
CREATE UNIQUE INDEX uq_notice_intent_02 ON m_notice_intent (tenant_id, team_id, job_id, attempt, member_id) WHERE kind='terminal';
CREATE INDEX ix_notice_intent_03 ON m_notice_intent (tenant_id, team_id, member_id, state, due_ms);
CREATE INDEX ix_notice_intent_04 ON m_notice_intent (tenant_id, team_id, job_id, attempt);
CREATE TRIGGER guard_notice_intent_update BEFORE UPDATE ON m_notice_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.notice_id IS DISTINCT FROM NEW.notice_id OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.target_key IS DISTINCT FROM NEW.target_key OR OLD.stamp IS DISTINCT FROM NEW.stamp OR OLD.member_id IS DISTINCT FROM NEW.member_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt)
  EXECUTE FUNCTION m_protect_fact();

-- 域 16 · m_notice_delivery
CREATE TABLE m_notice_delivery (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  notice_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(notice_id) BETWEEN 1 AND 96),
  route_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96),
  delivery_no BIGINT NOT NULL CHECK (delivery_no>0),
  request_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(request_key) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('sending', 'delivered', 'blocked', 'undelivered', 'unknown')),
  receipt_ref VARCHAR(256) COLLATE "C" CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND octet_length(receipt_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, notice_id, route_id, delivery_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, notice_id) REFERENCES m_notice_intent (tenant_id, team_id, notice_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (route_id) REFERENCES m_notification_route (route_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_notice_delivery_01 UNIQUE (tenant_id, team_id, route_id, request_key)
);
CREATE INDEX ix_notice_delivery_02 ON m_notice_delivery (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_notice_delivery_03 ON m_notice_delivery (route_id);

-- 域 16 · m_export_job
CREATE TABLE m_export_job (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  export_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(export_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  policy_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96),
  policy_rev BIGINT NOT NULL CHECK (policy_rev>0),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  artifact_id VARCHAR(96) COLLATE "C" CHECK (length(artifact_id) BETWEEN 1 AND 96),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  receiver_ref VARCHAR(256) COLLATE "C" CHECK (length(receiver_ref) BETWEEN 1 AND 256 AND octet_length(receiver_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('requested', 'ready', 'blocked', 'expired', 'erased')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, export_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy_id, policy_rev) REFERENCES m_access_policy (tenant_id, team_id, policy_id, policy_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, artifact_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_export_job_01 ON m_export_job (tenant_id, team_id, actor, state, expires_ms);
CREATE INDEX ix_export_job_02 ON m_export_job (tenant_id, team_id, policy_id, policy_rev);
CREATE INDEX ix_export_job_03 ON m_export_job (tenant_id, team_id, artifact_id);

-- 域 16 · m_platform_audit
CREATE TABLE m_platform_audit (
  event_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96),
  actor_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(actor_key) BETWEEN 1 AND 192 AND octet_length(actor_key)<=512),
  action_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(action_code) BETWEEN 1 AND 64),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('allowed', 'denied', 'failed', 'unknown')),
  trace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (event_id)
);
CREATE INDEX ix_platform_audit_01 ON m_platform_audit (action_code, created_ms);
CREATE TRIGGER guard_platform_audit_update BEFORE UPDATE ON m_platform_audit FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 16 · m_audit_event
CREATE TABLE m_audit_event (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  event_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" CHECK (length(team_id) BETWEEN 1 AND 96),
  actor_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(actor_key) BETWEEN 1 AND 192 AND octet_length(actor_key)<=512),
  request_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96),
  action_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(action_code) BETWEEN 1 AND 64),
  target_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(target_kind) BETWEEN 1 AND 64),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  before_rev BIGINT CHECK (before_rev>=0),
  after_rev BIGINT CHECK (after_rev>=0),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('allowed', 'denied', 'failed', 'unknown')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, event_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_audit_event_01 ON m_audit_event (tenant_id, team_id, target_kind, target_key, created_ms);
CREATE INDEX ix_audit_event_02 ON m_audit_event (tenant_id, request_id);
CREATE TRIGGER guard_audit_event_update BEFORE UPDATE ON m_audit_event FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 17 · m_log_policy
CREATE TABLE m_log_policy (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  category VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(category) BETWEEN 1 AND 64),
  min_level VARCHAR(64) COLLATE "C" NOT NULL CHECK (min_level IN ('trace', 'debug', 'info', 'warn', 'error')),
  days BIGINT NOT NULL DEFAULT 90 CHECK (days>0),
  action VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'archive' CHECK (action IN ('archive', 'purge', 'retain')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, category),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

-- 域 17 · m_log_batch
CREATE TABLE m_log_batch (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  category VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(category) BETWEEN 1 AND 64),
  until_ms BIGINT NOT NULL CHECK (until_ms>=0),
  preview_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (preview_hash ~ '^[0-9a-f]{64}$'),
  position_key VARCHAR(192) COLLATE "C" CHECK (length(position_key) BETWEEN 1 AND 192 AND octet_length(position_key)<=512),
  archive_ref VARCHAR(256) COLLATE "C" CHECK (length(archive_ref) BETWEEN 1 AND 256 AND octet_length(archive_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('preview', 'running', 'verified', 'failed', 'done')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, batch_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, category) REFERENCES m_log_policy (tenant_id, team_id, category) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_log_batch_01 ON m_log_batch (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_log_batch_02 ON m_log_batch (tenant_id, team_id, category);

-- 域 17 · m_log_event
CREATE TABLE m_log_event (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  event_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96),
  category VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(category) BETWEEN 1 AND 64),
  source_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND octet_length(source_key)<=512),
  trace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96),
  level_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (level_code IN ('trace', 'debug', 'info', 'warn', 'error')),
  result_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(result_code) BETWEEN 1 AND 64),
  details VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(details) BETWEEN 1 AND 96),
  batch_id VARCHAR(96) COLLATE "C" CHECK (length(batch_id) BETWEEN 1 AND 96),
  storage VARCHAR(64) COLLATE "C" NOT NULL CHECK (storage IN ('hot', 'archived', 'redacted')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, event_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, batch_id) REFERENCES m_log_batch (tenant_id, team_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, details) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_log_event_01 UNIQUE (tenant_id, team_id, category, source_key)
);
CREATE INDEX ix_log_event_02 ON m_log_event (tenant_id, team_id, category, level_code, created_ms);
CREATE INDEX ix_log_event_03 ON m_log_event (tenant_id, team_id, trace_id, created_ms);
CREATE INDEX ix_log_event_04 ON m_log_event (tenant_id, team_id, batch_id);
CREATE INDEX ix_log_event_05 ON m_log_event (tenant_id, team_id, details);

-- 域 17 · m_log_gap
CREATE TABLE m_log_gap (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  gap_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(gap_id) BETWEEN 1 AND 96),
  source_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64),
  since_ms BIGINT NOT NULL CHECK (since_ms>=0),
  dropped BIGINT NOT NULL CHECK (dropped>=0),
  recovered_ms BIGINT CHECK (recovered_ms>=0),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, gap_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_log_gap_01 ON m_log_gap (tenant_id, team_id, source_code) WHERE recovered_ms IS NULL;

-- 域 17 · m_scan_cursor
CREATE TABLE m_scan_cursor (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  scope_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(scope_key) BETWEEN 1 AND 192 AND octet_length(scope_key)<=512),
  cursor_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(cursor_key) BETWEEN 1 AND 192 AND octet_length(cursor_key)<=512),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  scanned_ms BIGINT NOT NULL CHECK (scanned_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, scope_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_scan_cursor_01 ON m_scan_cursor (tenant_id, team_id, scanned_ms);

-- 域 17 · m_incident
CREATE TABLE m_incident (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  incident_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(incident_id) BETWEEN 1 AND 96),
  scope_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(scope_key) BETWEEN 1 AND 192 AND octet_length(scope_key)<=512),
  assignee VARCHAR(96) COLLATE "C" CHECK (length(assignee) BETWEEN 1 AND 96),
  reviewer VARCHAR(96) COLLATE "C" CHECK (length(reviewer) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('open', 'claimed', 'review', 'approved', 'restored', 'followup', 'closed')),
  decision_ref VARCHAR(256) COLLATE "C" CHECK (length(decision_ref) BETWEEN 1 AND 256 AND octet_length(decision_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, incident_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, assignee) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, reviewer) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (assignee IS NULL OR reviewer IS NULL OR assignee<>reviewer)
);
CREATE INDEX ix_incident_01 ON m_incident (tenant_id, team_id, scope_key, state, changed_ms);
CREATE INDEX ix_incident_02 ON m_incident (tenant_id, team_id, assignee, state);
CREATE INDEX ix_incident_03 ON m_incident (tenant_id, team_id, reviewer);

-- 域 17 · m_incident_fact
CREATE TABLE m_incident_fact (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  incident_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(incident_id) BETWEEN 1 AND 96),
  fact_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(fact_id) BETWEEN 1 AND 96),
  source_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND octet_length(source_key)<=512),
  observed_ms BIGINT NOT NULL CHECK (observed_ms>=0),
  delivery VARCHAR(64) COLLATE "C" NOT NULL CHECK (delivery IN ('delivered', 'blocked', 'unknown', 'na')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, incident_id, fact_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, incident_id) REFERENCES m_incident (tenant_id, team_id, incident_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_incident_fact_01 UNIQUE (tenant_id, team_id, incident_id, source_key, proof_ref)
);
CREATE INDEX ix_incident_fact_02 ON m_incident_fact (tenant_id, team_id, source_key, observed_ms);
CREATE TRIGGER guard_incident_fact_update BEFORE UPDATE ON m_incident_fact FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 17 · m_incident_hold
CREATE TABLE m_incident_hold (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  incident_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(incident_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('access', 'evidence', 'export', 'deletion')),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  boundary_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(boundary_ref) BETWEEN 1 AND 256 AND octet_length(boundary_ref)<=512),
  released_ms BIGINT CHECK (released_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, incident_id, kind, target_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, incident_id) REFERENCES m_incident (tenant_id, team_id, incident_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_incident_hold_01 ON m_incident_hold (tenant_id, team_id, kind, target_key, released_ms);

-- 域 17 · m_retention_policy
CREATE TABLE m_retention_policy (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  category VARCHAR(64) COLLATE "C" NOT NULL CHECK (category IN ('chat', 'attachment', 'memory', 'knowledge', 'business', 'sample', 'receipt')),
  days BIGINT NOT NULL CHECK (days>0),
  mode VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'manual', 'daily')),
  next_due BIGINT CHECK (next_due>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, category),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (days<=3650)
);
CREATE INDEX ix_retention_policy_01 ON m_retention_policy (tenant_id, team_id, mode, next_due);

-- 域 17 · m_retention_work
CREATE TABLE m_retention_work (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  work_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(work_id) BETWEEN 1 AND 96),
  category VARCHAR(64) COLLATE "C" NOT NULL CHECK (category IN ('chat', 'attachment', 'memory', 'knowledge', 'business', 'sample', 'receipt')),
  target_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND octet_length(target_key)<=512),
  copy_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (copy_kind IN ('row', 'index', 'object', 'backup', 'external')),
  preview_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (preview_hash ~ '^[0-9a-f]{64}$'),
  preview_until BIGINT NOT NULL CHECK (preview_until>=0),
  due_ms BIGINT NOT NULL CHECK (due_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('preview', 'held', 'ready', 'unknown', 'proved')),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, work_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, category) REFERENCES m_retention_policy (tenant_id, team_id, category) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'proved' OR proof_ref IS NOT NULL),
  CONSTRAINT uq_retention_work_01 UNIQUE (tenant_id, team_id, category, target_key, copy_kind, preview_hash)
);
CREATE INDEX ix_retention_work_02 ON m_retention_work (tenant_id, team_id, state, due_ms);

-- 域 18 · m_migration_batch
CREATE TABLE m_migration_batch (
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  installation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96),
  from_format VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(from_format) BETWEEN 1 AND 64),
  target_format VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(target_format) BETWEEN 1 AND 64),
  boundary_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(boundary_ref) BETWEEN 1 AND 256 AND octet_length(boundary_ref)<=512),
  last_key VARCHAR(192) COLLATE "C" CHECK (length(last_key) BETWEEN 1 AND 192 AND octet_length(last_key)<=512),
  summary_ref VARCHAR(256) COLLATE "C" CHECK (length(summary_ref) BETWEEN 1 AND 256 AND octet_length(summary_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('planned', 'copying', 'blocked', 'checked', 'switched', 'rolled_back')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (batch_id),
  FOREIGN KEY (installation_id) REFERENCES m_installation (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_migration_batch_01 ON m_migration_batch (state, changed_ms);
CREATE INDEX ix_migration_batch_02 ON m_migration_batch (installation_id);

-- 域 18 · m_migration_map
CREATE TABLE m_migration_map (
  batch_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96),
  source_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(source_kind) BETWEEN 1 AND 64),
  source_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND octet_length(source_key)<=512),
  source_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  target_tenant VARCHAR(96) COLLATE "C" CHECK (length(target_tenant) BETWEEN 1 AND 96),
  target_team VARCHAR(96) COLLATE "C" CHECK (length(target_team) BETWEEN 1 AND 96),
  mapping_ref VARCHAR(256) COLLATE "C" CHECK (length(mapping_ref) BETWEEN 1 AND 256 AND octet_length(mapping_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('pending', 'conflict', 'mapped', 'readonly', 'excluded')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (batch_id, source_kind, source_key),
  FOREIGN KEY (batch_id) REFERENCES m_migration_batch (batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (target_tenant) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (target_team IS NULL OR target_tenant IS NOT NULL)
);
CREATE INDEX ix_migration_map_01 ON m_migration_map (batch_id, state);
CREATE INDEX ix_migration_map_02 ON m_migration_map (target_tenant);

-- 域 18 · m_backup_policy
CREATE TABLE m_backup_policy (
  installation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96),
  destination_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(destination_ref) BETWEEN 1 AND 256 AND octet_length(destination_ref)<=512),
  guard_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(guard_ref) BETWEEN 1 AND 256 AND octet_length(guard_ref)<=512),
  key_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND octet_length(key_ref)<=512),
  plan VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(plan) BETWEEN 1 AND 96),
  next_due BIGINT CHECK (next_due>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (installation_id),
  FOREIGN KEY (installation_id) REFERENCES m_installation (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (plan) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (destination_ref<>guard_ref)
);
CREATE INDEX ix_backup_policy_01 ON m_backup_policy (next_due);
CREATE INDEX ix_backup_policy_02 ON m_backup_policy (plan);

-- 域 18 · m_backup_copy
CREATE TABLE m_backup_copy (
  backup_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(backup_id) BETWEEN 1 AND 96),
  installation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96),
  snapshot_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(snapshot_ref) BETWEEN 1 AND 256 AND octet_length(snapshot_ref)<=512),
  manifest_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  control_mark VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(control_mark) BETWEEN 1 AND 192 AND octet_length(control_mark)<=512),
  witness_seq BIGINT NOT NULL CHECK (witness_seq>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('creating', 'verified', 'expired', 'revoked', 'erased')),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (backup_id),
  FOREIGN KEY (installation_id) REFERENCES m_backup_policy (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_backup_copy_01 UNIQUE (installation_id, snapshot_ref)
);
CREATE INDEX ix_backup_copy_02 ON m_backup_copy (state, expires_ms);

-- 域 18 · m_recovery_run
CREATE TABLE m_recovery_run (
  recovery_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(recovery_id) BETWEEN 1 AND 96),
  backup_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(backup_id) BETWEEN 1 AND 96),
  target_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96),
  boundary_seq BIGINT NOT NULL CHECK (boundary_seq>=0),
  fence_ref VARCHAR(256) COLLATE "C" CHECK (length(fence_ref) BETWEEN 1 AND 256 AND octet_length(fence_ref)<=512),
  result_ref VARCHAR(256) COLLATE "C" CHECK (length(result_ref) BETWEEN 1 AND 256 AND octet_length(result_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('isolated', 'checking', 'blocked', 'approved', 'active', 'discarded')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (recovery_id),
  FOREIGN KEY (backup_id) REFERENCES m_backup_copy (backup_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('approved','active') OR (fence_ref IS NOT NULL AND result_ref IS NOT NULL))
);
CREATE INDEX ix_recovery_run_01 ON m_recovery_run (state, changed_ms);
CREATE INDEX ix_recovery_run_02 ON m_recovery_run (backup_id);

-- 域 18 · m_recovery_action
CREATE TABLE m_recovery_action (
  action_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(action_id) BETWEEN 1 AND 96),
  installation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  original_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(original_key) BETWEEN 1 AND 192 AND octet_length(original_key)<=512),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  witness_seq BIGINT CHECK (witness_seq>=0),
  result VARCHAR(64) COLLATE "C" NOT NULL CHECK (result IN ('pending', 'witnessed', 'gap', 'resolved')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (action_id),
  FOREIGN KEY (installation_id) REFERENCES m_installation (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_recovery_action_01 ON m_recovery_action (installation_id, witness_seq) WHERE witness_seq IS NOT NULL;
CREATE INDEX ix_recovery_action_02 ON m_recovery_action (scope_hash, original_key, created_ms);
CREATE INDEX ix_recovery_action_03 ON m_recovery_action (installation_id);
CREATE TRIGGER guard_recovery_action_update BEFORE UPDATE ON m_recovery_action FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 18 · m_object_gc
CREATE TABLE m_object_gc (
  gc_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(gc_id) BETWEEN 1 AND 96),
  object_key VARCHAR(64) COLLATE "C" NOT NULL CHECK (object_key ~ '^[0-9a-f]{64}$'),
  object_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(object_ref) BETWEEN 1 AND 256 AND octet_length(object_ref)<=512),
  due_ms BIGINT NOT NULL CHECK (due_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('waiting', 'checking', 'unknown', 'erased')),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (gc_id),
  CHECK (state<>'erased' OR proof_ref IS NOT NULL),
  CONSTRAINT uq_object_gc_01 UNIQUE (object_key)
);
CREATE INDEX ix_object_gc_02 ON m_object_gc (state, due_ms);

-- 域 05 · m_business_grant
CREATE TABLE m_business_grant (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  grant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96),
  grant_rev BIGINT NOT NULL CHECK (grant_rev>0),
  principal_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96),
  agent_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96),
  tool_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96),
  tool_ver BIGINT NOT NULL CHECK (tool_ver>0),
  risk VARCHAR(64) COLLATE "C" NOT NULL CHECK (risk IN ('read', 'write', 'high')),
  scope VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(scope) BETWEEN 1 AND 96),
  valid_from BIGINT NOT NULL CHECK (valid_from>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  action VARCHAR(64) COLLATE "C" NOT NULL CHECK (action IN ('grant', 'revoke', 'suspend')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, grant_id, grant_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, principal_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, scope) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (expires_ms>valid_from AND expires_ms-valid_from<=31622400000)
);
CREATE INDEX ix_business_grant_01 ON m_business_grant (tenant_id, team_id, principal_id, agent_id, tool_id, grant_rev);
CREATE INDEX ix_business_grant_02 ON m_business_grant (tenant_id, team_id, tool_id, tool_ver);
CREATE INDEX ix_business_grant_03 ON m_business_grant (tenant_id, team_id, agent_id);
CREATE INDEX ix_business_grant_04 ON m_business_grant (tenant_id, team_id, scope);
CREATE TRIGGER guard_business_grant_update BEFORE UPDATE ON m_business_grant FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 08 · m_operation
CREATE TABLE m_operation (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  operation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  step_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(step_id) BETWEEN 1 AND 96),
  ordinal BIGINT NOT NULL CHECK (ordinal>0),
  grant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96),
  grant_rev BIGINT NOT NULL CHECK (grant_rev>0),
  connection_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96),
  conn_rev BIGINT NOT NULL CHECK (conn_rev>0),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  request_body VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(request_body) BETWEEN 1 AND 96),
  compensation_for VARCHAR(96) COLLATE "C" CHECK (length(compensation_for) BETWEEN 1 AND 96),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('sending', 'accepted', 'done', 'denied', 'invalid', 'unavailable', 'unknown')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  step_kind VARCHAR(64) COLLATE "C" NOT NULL DEFAULT 'operation' CHECK (step_kind='operation'),
  PRIMARY KEY (tenant_id, team_id, operation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, step_id, ordinal, step_kind) REFERENCES m_task_step (tenant_id, team_id, job_id, step_id, ordinal, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, grant_id, grant_rev) REFERENCES m_business_grant (tenant_id, team_id, grant_id, grant_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, compensation_for) REFERENCES m_operation (tenant_id, team_id, operation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, request_body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (compensation_for IS NULL OR compensation_for<>operation_id),
  CONSTRAINT uq_operation_01 UNIQUE (tenant_id, team_id, job_id, step_id, ordinal),
  CONSTRAINT uq_operation_02 UNIQUE (tenant_id, team_id, job_id, operation_id)
);
CREATE INDEX ix_operation_03 ON m_operation (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_operation_04 ON m_operation (tenant_id, team_id, grant_id, grant_rev);
CREATE INDEX ix_operation_05 ON m_operation (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_operation_06 ON m_operation (tenant_id, team_id, compensation_for);
CREATE INDEX ix_operation_07 ON m_operation (tenant_id, team_id, request_body);
CREATE TRIGGER guard_operation_update BEFORE UPDATE ON m_operation FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.operation_id IS DISTINCT FROM NEW.operation_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.step_id IS DISTINCT FROM NEW.step_id OR OLD.ordinal IS DISTINCT FROM NEW.ordinal OR OLD.request_hash IS DISTINCT FROM NEW.request_hash)
  EXECUTE FUNCTION m_protect_fact();

-- 域 08 · m_operation_dispatch
CREATE TABLE m_operation_dispatch (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  operation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 96),
  dispatch_no BIGINT NOT NULL CHECK (dispatch_no>0),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  job_epoch BIGINT NOT NULL CHECK (job_epoch>0),
  approval_id VARCHAR(96) COLLATE "C" CHECK (length(approval_id) BETWEEN 1 AND 96),
  dispatch_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (dispatch_hash ~ '^[0-9a-f]{64}$'),
  send_ref VARCHAR(256) COLLATE "C" CHECK (length(send_ref) BETWEEN 1 AND 256 AND octet_length(send_ref)<=512),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('prepared', 'inflight', 'known_unsent', 'confirmed', 'unknown')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, operation_id, dispatch_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, operation_id) REFERENCES m_operation (tenant_id, team_id, job_id, operation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, approval_id) REFERENCES m_approval_request (tenant_id, team_id, job_id, approval_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_operation_dispatch_01 ON m_operation_dispatch (tenant_id, team_id, operation_id) WHERE state IN ('prepared','inflight','unknown');
CREATE INDEX ix_operation_dispatch_02 ON m_operation_dispatch (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_operation_dispatch_03 ON m_operation_dispatch (tenant_id, team_id, job_id, attempt, run_id);
CREATE TRIGGER guard_operation_dispatch_update BEFORE UPDATE ON m_operation_dispatch FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.operation_id IS DISTINCT FROM NEW.operation_id OR OLD.dispatch_no IS DISTINCT FROM NEW.dispatch_no OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.run_id IS DISTINCT FROM NEW.run_id OR OLD.job_epoch IS DISTINCT FROM NEW.job_epoch OR OLD.approval_id IS DISTINCT FROM NEW.approval_id OR OLD.dispatch_hash IS DISTINCT FROM NEW.dispatch_hash)
  EXECUTE FUNCTION m_protect_fact();

-- 域 08 · m_operation_receipt
CREATE TABLE m_operation_receipt (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  operation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 96),
  receipt_id VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 192 AND octet_length(receipt_id)<=512),
  dispatch_no BIGINT NOT NULL CHECK (dispatch_no>0),
  source VARCHAR(64) COLLATE "C" NOT NULL CHECK (source IN ('business', 'query', 'manual')),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('accepted', 'done', 'denied', 'invalid', 'unavailable', 'unknown')),
  external_key VARCHAR(192) COLLATE "C" CHECK (length(external_key) BETWEEN 1 AND 192 AND octet_length(external_key)<=512),
  body_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  delivered VARCHAR(96) COLLATE "C" CHECK (length(delivered) BETWEEN 1 AND 96),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, operation_id, receipt_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, operation_id, dispatch_no) REFERENCES m_operation_dispatch (tenant_id, team_id, operation_id, dispatch_no) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, delivered) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ix_operation_receipt_01 ON m_operation_receipt (tenant_id, team_id, external_key, created_ms);
CREATE INDEX ix_operation_receipt_02 ON m_operation_receipt (tenant_id, team_id, delivered);
CREATE TRIGGER guard_operation_receipt_update BEFORE UPDATE ON m_operation_receipt FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_metered_call
CREATE TABLE m_metered_call (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  call_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96),
  producer VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(producer) BETWEEN 1 AND 64),
  origin_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(origin_key) BETWEEN 1 AND 192 AND octet_length(origin_key)<=512),
  trace_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT CHECK (attempt>0),
  run_id VARCHAR(96) COLLATE "C" CHECK (length(run_id) BETWEEN 1 AND 96),
  test_id VARCHAR(96) COLLATE "C" CHECK (length(test_id) BETWEEN 1 AND 96),
  gateway_call_id VARCHAR(96) COLLATE "C" CHECK (length(gateway_call_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  purpose VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(purpose) BETWEEN 1 AND 64),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('model', 'mcp', 'knowledge', 'delegation', 'storage', 'compute')),
  subject_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96),
  price_id VARCHAR(96) COLLATE "C" CHECK (length(price_id) BETWEEN 1 AND 96),
  price_ver BIGINT CHECK (price_ver>0),
  authority VARCHAR(64) COLLATE "C" NOT NULL CHECK (authority IN ('gateway', 'runtime', 'provider', 'manual')),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('reserved', 'running', 'void', 'succeeded', 'failed', 'unknown')),
  started_ms BIGINT CHECK (started_ms>=0),
  ended_ms BIGINT CHECK (ended_ms>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, call_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, test_id) REFERENCES m_test_run (tenant_id, team_id, test_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, gateway_call_id) REFERENCES m_gateway_call (tenant_id, team_id, gateway_call_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, price_id, price_ver) REFERENCES m_price_version (tenant_id, team_id, price_id, price_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((job_id IS NULL AND attempt IS NULL AND run_id IS NULL) OR (job_id IS NOT NULL AND attempt IS NOT NULL AND run_id IS NOT NULL))),
  CHECK (((price_id IS NULL AND price_ver IS NULL) OR (price_id IS NOT NULL AND price_ver IS NOT NULL))),
  CHECK (((run_id IS NOT NULL AND test_id IS NULL AND gateway_call_id IS NULL) OR (run_id IS NULL AND test_id IS NOT NULL AND gateway_call_id IS NULL) OR (run_id IS NULL AND test_id IS NULL AND gateway_call_id IS NOT NULL) OR (run_id IS NULL AND test_id IS NULL AND gateway_call_id IS NULL AND kind IN ('storage','compute')))),
  CONSTRAINT uq_metered_call_01 UNIQUE (tenant_id, team_id, producer, origin_key),
  CONSTRAINT uq_metered_call_02 UNIQUE (tenant_id, team_id, call_id, authority)
);
CREATE INDEX ix_metered_call_03 ON m_metered_call (tenant_id, team_id, job_id, created_ms);
CREATE INDEX ix_metered_call_04 ON m_metered_call (tenant_id, team_id, actor, created_ms);
CREATE INDEX ix_metered_call_05 ON m_metered_call (tenant_id, team_id, price_id, price_ver);
CREATE INDEX ix_metered_call_06 ON m_metered_call (tenant_id, team_id, test_id);
CREATE INDEX ix_metered_call_07 ON m_metered_call (tenant_id, team_id, gateway_call_id);
CREATE TRIGGER guard_metered_call_update BEFORE UPDATE ON m_metered_call FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.call_id IS DISTINCT FROM NEW.call_id OR OLD.producer IS DISTINCT FROM NEW.producer OR OLD.origin_key IS DISTINCT FROM NEW.origin_key OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.run_id IS DISTINCT FROM NEW.run_id OR OLD.actor IS DISTINCT FROM NEW.actor OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.authority IS DISTINCT FROM NEW.authority)
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_usage_report
CREATE TABLE m_usage_report (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  report_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96),
  call_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96),
  source VARCHAR(64) COLLATE "C" NOT NULL CHECK (source IN ('gateway', 'runtime', 'provider', 'manual')),
  source_ref VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 192 AND octet_length(source_ref)<=512),
  stream_id VARCHAR(96) COLLATE "C" CHECK (length(stream_id) BETWEEN 1 AND 96),
  raw_seq BIGINT CHECK (raw_seq>=0),
  item_kind VARCHAR(64) COLLATE "C" CHECK (item_kind IN ('event', 'filtered')),
  body_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, report_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id) REFERENCES m_metered_call (tenant_id, team_id, call_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, raw_seq, item_kind) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((stream_id IS NULL AND raw_seq IS NULL AND item_kind IS NULL) OR (stream_id IS NOT NULL AND raw_seq IS NOT NULL AND item_kind IS NOT NULL AND item_kind='event'))),
  CONSTRAINT uq_usage_report_01 UNIQUE (tenant_id, team_id, source, source_ref, call_id),
  CONSTRAINT uq_usage_report_03 UNIQUE (tenant_id, team_id, call_id, source, report_id)
);
CREATE UNIQUE INDEX uq_usage_report_02 ON m_usage_report (tenant_id, team_id, stream_id, raw_seq, call_id) WHERE stream_id IS NOT NULL;
CREATE INDEX ix_usage_report_04 ON m_usage_report (tenant_id, team_id, call_id, created_ms);
CREATE INDEX ix_usage_report_05 ON m_usage_report (tenant_id, team_id, stream_id, raw_seq, item_kind);
CREATE TRIGGER guard_usage_report_update BEFORE UPDATE ON m_usage_report FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_usage_metric
CREATE TABLE m_usage_metric (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  report_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96),
  metric VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(metric) BETWEEN 1 AND 64),
  quantity BIGINT NOT NULL CHECK (quantity>=0),
  unit_code VARCHAR(64) COLLATE "C" NOT NULL CHECK (unit_code IN ('token', 'call', 'ms', 'byte', 'byte_ms', 'unit')),
  class VARCHAR(64) COLLATE "C" NOT NULL CHECK (class IN ('part', 'total', 'included')),
  estimated SMALLINT NOT NULL DEFAULT 0 CHECK (estimated IN (0,1)),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, report_id, metric),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, report_id) REFERENCES m_usage_report (tenant_id, team_id, report_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (metric<>'total_tokens' OR class='total'),
  CHECK (metric<>'calls' OR unit_code='call'),
  CONSTRAINT uq_usage_metric_01 UNIQUE (tenant_id, team_id, report_id, metric, class)
);
CREATE INDEX ix_usage_metric_02 ON m_usage_metric (tenant_id, team_id, metric, created_ms);
CREATE TRIGGER guard_usage_metric_update BEFORE UPDATE ON m_usage_metric FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_settlement
CREATE TABLE m_settlement (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  call_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96),
  authority VARCHAR(64) COLLATE "C" NOT NULL CHECK (authority IN ('gateway', 'runtime', 'provider', 'manual')),
  report_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96),
  basis VARCHAR(64) COLLATE "C" NOT NULL CHECK (basis IN ('parts', 'total', 'flat')),
  basis_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (basis_hash ~ '^[0-9a-f]{64}$'),
  certainty VARCHAR(64) COLLATE "C" NOT NULL CHECK (certainty IN ('actual', 'estimated', 'unpriced', 'free')),
  currency VARCHAR(3) COLLATE "C" NOT NULL CHECK (length(currency) BETWEEN 1 AND 3),
  amount_e8 BIGINT CHECK (amount_e8>=0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, call_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, authority) REFERENCES m_metered_call (tenant_id, team_id, call_id, authority) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, authority, report_id) REFERENCES m_usage_report (tenant_id, team_id, call_id, source, report_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((certainty='unpriced' AND amount_e8 IS NULL) OR (certainty<>'unpriced' AND amount_e8 IS NOT NULL))),
  CHECK (certainty<>'free' OR amount_e8=0),
  CONSTRAINT uq_settlement_01 UNIQUE (tenant_id, team_id, report_id),
  CONSTRAINT uq_settlement_02 UNIQUE (tenant_id, team_id, call_id, report_id, basis)
);
CREATE INDEX ix_settlement_03 ON m_settlement (tenant_id, team_id, certainty, created_ms);
CREATE TRIGGER guard_settlement_update BEFORE UPDATE ON m_settlement FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_settlement_item
CREATE TABLE m_settlement_item (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  call_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96),
  report_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96),
  metric VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(metric) BETWEEN 1 AND 64),
  basis VARCHAR(64) COLLATE "C" NOT NULL CHECK (basis IN ('parts', 'total', 'flat')),
  class VARCHAR(64) COLLATE "C" NOT NULL CHECK (class IN ('part', 'total', 'included')),
  unit_price_e8 BIGINT CHECK (unit_price_e8>=0),
  denominator BIGINT NOT NULL CHECK (denominator>0),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, call_id, metric),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, report_id, basis) REFERENCES m_settlement (tenant_id, team_id, call_id, report_id, basis) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, report_id, metric, class) REFERENCES m_usage_metric (tenant_id, team_id, report_id, metric, class) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((basis='parts' AND class='part') OR (basis='total' AND class='total') OR (basis='flat' AND class='part' AND metric='calls')))
);
CREATE UNIQUE INDEX uq_settlement_item_01 ON m_settlement_item (tenant_id, team_id, basis, call_id) WHERE basis IN ('total','flat');
CREATE INDEX ix_settlement_item_02 ON m_settlement_item (tenant_id, team_id, report_id, metric, class);
CREATE TRIGGER guard_settlement_item_update BEFORE UPDATE ON m_settlement_item FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_invoice_line
CREATE TABLE m_invoice_line (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  invoice_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(invoice_id) BETWEEN 1 AND 96),
  line_no BIGINT NOT NULL CHECK (line_no>0),
  call_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96),
  receipt_id VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 192 AND octet_length(receipt_id)<=512),
  predecessor VARCHAR(192) COLLATE "C" CHECK (length(predecessor) BETWEEN 1 AND 192 AND octet_length(predecessor)<=512),
  currency VARCHAR(3) COLLATE "C" NOT NULL CHECK (length(currency) BETWEEN 1 AND 3),
  before_e8 BIGINT CHECK (before_e8>=0),
  after_e8 BIGINT NOT NULL CHECK (after_e8>=0),
  delta_e8 BIGINT,
  reviewer VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(reviewer) BETWEEN 1 AND 96),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, invoice_id, line_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id) REFERENCES m_metered_call (tenant_id, team_id, call_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, reviewer) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, predecessor) REFERENCES m_invoice_line (tenant_id, team_id, call_id, receipt_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (line_no<=500 AND (predecessor IS NULL OR predecessor<>receipt_id)),
  CHECK (((before_e8 IS NULL AND delta_e8 IS NULL) OR (before_e8 IS NOT NULL AND delta_e8 IS NOT NULL AND delta_e8=after_e8-before_e8))),
  CONSTRAINT uq_invoice_line_01 UNIQUE (tenant_id, team_id, call_id, receipt_id)
);
CREATE UNIQUE INDEX uq_invoice_line_02 ON m_invoice_line (tenant_id, team_id, call_id) WHERE predecessor IS NULL;
CREATE UNIQUE INDEX uq_invoice_line_03 ON m_invoice_line (tenant_id, team_id, call_id, predecessor) WHERE predecessor IS NOT NULL;
CREATE INDEX ix_invoice_line_04 ON m_invoice_line (tenant_id, team_id, reviewer);
CREATE TRIGGER guard_invoice_line_update BEFORE UPDATE ON m_invoice_line FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 域 13 · m_budget_hold
CREATE TABLE m_budget_hold (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  hold_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(hold_id) BETWEEN 1 AND 96),
  rule_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96),
  rule_rev BIGINT NOT NULL CHECK (rule_rev>0),
  window_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND octet_length(window_key)<=512),
  call_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96),
  hold_no BIGINT NOT NULL CHECK (hold_no>0),
  reserved_units BIGINT NOT NULL CHECK (reserved_units>=0),
  used_units BIGINT CHECK (used_units>=0),
  expires_ms BIGINT NOT NULL CHECK (expires_ms>=0),
  state VARCHAR(64) COLLATE "C" NOT NULL CHECK (state IN ('reserved', 'inflight', 'charged', 'void', 'unknown')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, hold_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id, rule_rev, window_key) REFERENCES m_budget_ledger (tenant_id, rule_id, rule_rev, window_key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id) REFERENCES m_metered_call (tenant_id, team_id, call_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'charged' OR used_units IS NOT NULL),
  CONSTRAINT uq_budget_hold_01 UNIQUE (tenant_id, team_id, call_id, rule_id, hold_no)
);
CREATE UNIQUE INDEX uq_budget_hold_02 ON m_budget_hold (tenant_id, team_id, call_id, rule_id) WHERE state<>'void';
CREATE INDEX ix_budget_hold_03 ON m_budget_hold (tenant_id, team_id, state, expires_ms);
CREATE INDEX ix_budget_hold_04 ON m_budget_hold (tenant_id, rule_id, rule_rev, window_key);
CREATE TRIGGER guard_budget_hold_update BEFORE UPDATE ON m_budget_hold FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.hold_id IS DISTINCT FROM NEW.hold_id OR OLD.rule_id IS DISTINCT FROM NEW.rule_id OR OLD.rule_rev IS DISTINCT FROM NEW.rule_rev OR OLD.window_key IS DISTINCT FROM NEW.window_key OR OLD.call_id IS DISTINCT FROM NEW.call_id OR OLD.hold_no IS DISTINCT FROM NEW.hold_no OR OLD.reserved_units IS DISTINCT FROM NEW.reserved_units)
  EXECUTE FUNCTION m_protect_fact();

-- 域 11 · m_runtime_input
CREATE TABLE m_runtime_input (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  input_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(input_id) BETWEEN 1 AND 96),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  attempt BIGINT NOT NULL CHECK (attempt>0),
  run_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96),
  actor VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 96),
  input_kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (input_kind IN ('primary', 'supplement', 'followup')),
  intent_key VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(intent_key) BETWEEN 1 AND 96),
  request_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  input_body VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(input_body) BETWEEN 1 AND 96),
  legacy_seq BIGINT NOT NULL DEFAULT 0 CHECK (legacy_seq>=0),
  queue_state VARCHAR(64) COLLATE "C" NOT NULL CHECK (queue_state IN ('prepared', 'sent', 'accepted', 'refused', 'unknown')),
  message_id VARCHAR(192) COLLATE "C" CHECK (length(message_id) BETWEEN 1 AND 192 AND octet_length(message_id)<=512),
  proof_ref VARCHAR(256) COLLATE "C" CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  rev BIGINT NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms BIGINT NOT NULL CHECK (changed_ms>=0),
  cons_stream_id VARCHAR(96) COLLATE "C" CHECK (length(cons_stream_id) BETWEEN 1 AND 96),
  cons_turn_no BIGINT CHECK (cons_turn_no>=0),
  cons_message_seq BIGINT CHECK (cons_message_seq>=0),
  cons_proof_ref VARCHAR(256) COLLATE "C" CHECK (length(cons_proof_ref) BETWEEN 1 AND 256 AND octet_length(cons_proof_ref)<=512),
  cons_created_ms BIGINT CHECK (cons_created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, input_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, input_body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (legacy_seq=0),
  CHECK (queue_state<>'accepted' OR (message_id IS NOT NULL AND proof_ref IS NOT NULL)),
  CONSTRAINT uq_runtime_input_01 UNIQUE (tenant_id, team_id, job_id, actor, intent_key),
  CONSTRAINT uq_runtime_input_02 UNIQUE (tenant_id, team_id, job_id, input_id),
  FOREIGN KEY (tenant_id, team_id, cons_stream_id, cons_turn_no) REFERENCES m_runtime_turn (tenant_id, team_id, stream_id, turn_no) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, cons_stream_id, cons_message_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_runtime_input_07 UNIQUE (tenant_id, team_id, cons_stream_id, cons_message_seq),
  CHECK ((cons_stream_id IS NULL AND cons_turn_no IS NULL AND cons_message_seq IS NULL AND cons_proof_ref IS NULL AND cons_created_ms IS NULL) OR (cons_stream_id IS NOT NULL AND cons_turn_no IS NOT NULL AND cons_message_seq IS NOT NULL AND cons_proof_ref IS NOT NULL AND cons_created_ms IS NOT NULL AND queue_state='accepted'))
);
CREATE UNIQUE INDEX uq_runtime_input_03 ON m_runtime_input (tenant_id, team_id, run_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX ix_runtime_input_04 ON m_runtime_input (tenant_id, team_id, job_id, queue_state, created_ms);
CREATE INDEX ix_runtime_input_05 ON m_runtime_input (tenant_id, team_id, actor);
CREATE INDEX ix_runtime_input_06 ON m_runtime_input (tenant_id, team_id, input_body);
CREATE TRIGGER guard_runtime_input_update BEFORE UPDATE ON m_runtime_input FOR EACH ROW
  WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.input_id IS DISTINCT FROM NEW.input_id OR OLD.job_id IS DISTINCT FROM NEW.job_id OR OLD.attempt IS DISTINCT FROM NEW.attempt OR OLD.run_id IS DISTINCT FROM NEW.run_id OR OLD.actor IS DISTINCT FROM NEW.actor OR OLD.input_kind IS DISTINCT FROM NEW.input_kind OR OLD.intent_key IS DISTINCT FROM NEW.intent_key OR OLD.request_hash IS DISTINCT FROM NEW.request_hash OR OLD.input_body IS DISTINCT FROM NEW.input_body OR (OLD.message_id IS NOT NULL AND OLD.message_id IS DISTINCT FROM NEW.message_id))
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER lock_runtime_input BEFORE UPDATE ON m_runtime_input FOR EACH ROW WHEN (OLD.cons_stream_id IS NOT NULL AND (NEW.cons_stream_id IS DISTINCT FROM OLD.cons_stream_id OR NEW.cons_turn_no IS DISTINCT FROM OLD.cons_turn_no OR NEW.cons_message_seq IS DISTINCT FROM OLD.cons_message_seq OR NEW.cons_proof_ref IS DISTINCT FROM OLD.cons_proof_ref OR NEW.cons_created_ms IS DISTINCT FROM OLD.cons_created_ms OR NEW.proof_ref IS DISTINCT FROM OLD.proof_ref OR NEW.queue_state IS DISTINCT FROM OLD.queue_state)) EXECUTE FUNCTION m_protect_fact();
CREATE INDEX ix_runtime_input_08 ON m_runtime_input(tenant_id,team_id,cons_stream_id,cons_turn_no);

-- 域 11 · m_history_item
CREATE TABLE m_history_item (
  tenant_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96),
  team_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96),
  session_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96),
  history_no BIGINT NOT NULL CHECK (history_no>0),
  input_id VARCHAR(96) COLLATE "C" CHECK (length(input_id) BETWEEN 1 AND 96),
  stream_id VARCHAR(96) COLLATE "C" CHECK (length(stream_id) BETWEEN 1 AND 96),
  raw_seq BIGINT CHECK (raw_seq>=0),
  job_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('submission', 'input', 'event', 'answer')),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  answer_attempt BIGINT CHECK (answer_attempt>0),
  answer_rev BIGINT CHECK (answer_rev>0),
  PRIMARY KEY (tenant_id, team_id, session_id, history_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, input_id) REFERENCES m_runtime_input (tenant_id, team_id, job_id, input_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, stream_id) REFERENCES m_source_stream (tenant_id, team_id, session_id, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, raw_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='input' AND input_id IS NOT NULL AND stream_id IS NULL AND raw_seq IS NULL) OR (kind='event' AND input_id IS NULL AND stream_id IS NOT NULL AND raw_seq IS NOT NULL) OR (kind IN ('submission','answer') AND input_id IS NULL AND stream_id IS NULL AND raw_seq IS NULL))),
  FOREIGN KEY (tenant_id, team_id, job_id, answer_attempt) REFERENCES m_answer_snapshot (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((kind='answer' AND answer_attempt IS NOT NULL AND answer_rev IS NOT NULL) OR (kind<>'answer' AND answer_attempt IS NULL AND answer_rev IS NULL))
);
CREATE UNIQUE INDEX uq_history_item_01 ON m_history_item (tenant_id, team_id, job_id) WHERE kind='submission';
CREATE UNIQUE INDEX uq_history_item_02 ON m_history_item (tenant_id, team_id, session_id, input_id) WHERE input_id IS NOT NULL;
CREATE UNIQUE INDEX uq_history_item_03 ON m_history_item (tenant_id, team_id, session_id, stream_id, raw_seq) WHERE stream_id IS NOT NULL;
CREATE INDEX ix_history_item_04 ON m_history_item (tenant_id, team_id, job_id, input_id);
CREATE INDEX ix_history_item_05 ON m_history_item (tenant_id, team_id, stream_id, raw_seq);
CREATE TRIGGER guard_history_item_update BEFORE UPDATE ON m_history_item FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE UNIQUE INDEX uq_history_item_06 ON m_history_item (tenant_id, team_id, job_id) WHERE kind='answer';
COMMIT;
```
