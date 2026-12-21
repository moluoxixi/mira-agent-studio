-- Mira · 2026-12-21 · 仅供汪伦评审和隔离空库验证，禁止在现有安装执行。无升级或回填动作。
-- 控制库，按一个独立安装库或 schema 建立。SQLite · 194 张。
-- 未批准的可选模块不因建表而启用。参见同目录上层的《全平台数据库设计》和逐表字典。
PRAGMA foreign_keys = ON;
PRAGMA recursive_triggers = ON;
BEGIN;

-- 01 · 一个隔离安装的格式与写入代次。标识当前数据格式及唯一调度方。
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
CREATE UNIQUE INDEX uq_installation_01 ON m_installation (state) WHERE state='serving';
CREATE TRIGGER guard_installation_update BEFORE UPDATE ON m_installation FOR EACH ROW
  WHEN (OLD.installation_id IS NOT NEW.installation_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_installation'); END;
CREATE TRIGGER guard_installation_delete BEFORE DELETE ON m_installation FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_installation'); END;

-- 01 · 一个核验过的登录账号。同一账号可分别加入多个租户。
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
  PRIMARY KEY (account_id)
) STRICT;
CREATE UNIQUE INDEX uq_account_01 ON m_account (login_key) WHERE login_key IS NOT NULL;
CREATE INDEX ix_account_02 ON m_account (state, created_ms);
CREATE TRIGGER guard_account_update BEFORE UPDATE ON m_account FOR EACH ROW
  WHEN (OLD.account_id IS NOT NEW.account_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_account'); END;
CREATE TRIGGER guard_account_delete BEFORE DELETE ON m_account FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_account'); END;

-- 01 · 一对已验证的签发者与主体。隔离不同签发者下同名主体。
CREATE TABLE m_federation_identity (
  issuer_key TEXT NOT NULL CHECK (length(issuer_key)=64 AND issuer_key NOT GLOB '*[^0-9a-f]*'),
  subject_key TEXT NOT NULL CHECK (length(subject_key)=64 AND subject_key NOT GLOB '*[^0-9a-f]*'),
  account_id TEXT NOT NULL CHECK (length(account_id) BETWEEN 1 AND 96 AND instr(account_id, char(0))=0),
  claim_ref TEXT NOT NULL CHECK (length(claim_ref) BETWEEN 1 AND 256 AND length(CAST(claim_ref AS BLOB))<=512 AND instr(claim_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (issuer_key, subject_key),
  FOREIGN KEY (account_id) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_federation_identity_01 UNIQUE (account_id)
) STRICT;

-- 01 · 一次登录授予的可撤销会话。登录时效独立于业务对话。
CREATE TABLE m_login_session (
  session_hash TEXT NOT NULL CHECK (length(session_hash)=64 AND session_hash NOT GLOB '*[^0-9a-f]*'),
  account_id TEXT NOT NULL CHECK (length(account_id) BETWEEN 1 AND 96 AND instr(account_id, char(0))=0),
  access_rev INTEGER NOT NULL CHECK (access_rev>0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  revoked_ms INTEGER CHECK (revoked_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (session_hash),
  FOREIGN KEY (account_id) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_login_session_01 ON m_login_session (account_id, expires_ms);
CREATE INDEX ix_login_session_02 ON m_login_session (expires_ms);

-- 01 · 一个账号的部署职责。首任命和应急补位在团队存在前发生。
CREATE TABLE m_deployment_role (
  account_id TEXT NOT NULL CHECK (length(account_id) BETWEEN 1 AND 96 AND instr(account_id, char(0))=0),
  role_code TEXT NOT NULL CHECK (role_code IN ('operator', 'recovery', 'auditor')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('offered', 'active', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (account_id, role_code),
  FOREIGN KEY (account_id) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_deployment_role_01 ON m_deployment_role (role_code, state);

-- 01 · 一个独立客户及永久编码。企业边界先于团队和目录存在。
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
CREATE INDEX ix_tenant_02 ON m_tenant (state, created_ms);
CREATE TRIGGER guard_tenant_update BEFORE UPDATE ON m_tenant FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.tenant_code IS NOT NEW.tenant_code)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_tenant'); END;
CREATE TRIGGER guard_tenant_delete BEFORE DELETE ON m_tenant FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_tenant'); END;

-- 01 · 一个企业人员与可空登录关联。目录先到或账号先到都可独立处理。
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
CREATE UNIQUE INDEX uq_member_01 ON m_member (tenant_id, account_id) WHERE account_id IS NOT NULL;
CREATE INDEX ix_member_02 ON m_member (tenant_id, state, changed_ms);
CREATE INDEX ix_member_03 ON m_member (account_id);
CREATE TRIGGER guard_member_update BEFORE UPDATE ON m_member FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.member_id IS NOT NEW.member_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_member'); END;
CREATE TRIGGER guard_member_delete BEFORE DELETE ON m_member FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_member'); END;

-- 01 · 一份企业职责及接受状态。没有团队也能任命首位管理员。
CREATE TABLE m_tenant_role (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  role_code TEXT NOT NULL CHECK (role_code IN ('admin', 'directory', 'knowledge', 'security')),
  appointed_by TEXT NOT NULL CHECK (length(appointed_by) BETWEEN 1 AND 96 AND instr(appointed_by, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  accepted_ms INTEGER CHECK (accepted_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('offered', 'active', 'revoked', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, member_id, role_code),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, member_id) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (appointed_by) REFERENCES m_account (account_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR accepted_ms IS NOT NULL)
) STRICT;
CREATE INDEX ix_tenant_role_01 ON m_tenant_role (tenant_id, role_code, state);
CREATE INDEX ix_tenant_role_02 ON m_tenant_role (appointed_by);

-- 01 · 一个面向业务的协作团队。不同部门可共同组成团队。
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
CREATE INDEX ix_team_02 ON m_team (tenant_id, state, name);
CREATE TRIGGER guard_team_update BEFORE UPDATE ON m_team FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.team_code IS NOT NEW.team_code)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_team'); END;
CREATE TRIGGER guard_team_delete BEFORE DELETE ON m_team FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_team'); END;

-- 01 · 成员在指定团队的有效资格。合并多种准入来源后只保留一份执行判定。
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
CREATE INDEX ix_team_member_01 ON m_team_member (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_team_member_02 ON m_team_member (tenant_id, member_id, state);

-- 01 · 成员获得一个团队角色的一条来源。人工邀请和目录规则独立到期。
CREATE TABLE m_membership_grant (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  origin TEXT NOT NULL CHECK (origin IN ('manual', 'directory', 'invite')),
  source_id TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 96 AND instr(source_id, char(0))=0),
  role_code TEXT NOT NULL CHECK (length(role_code) BETWEEN 1 AND 64 AND instr(role_code, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  expires_ms INTEGER CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'revoked', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id, origin, source_id, role_code),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_membership_grant_01 ON m_membership_grant (tenant_id, team_id, origin, source_id, state);

-- 01 · 一次限定团队和角色的邀请。认领令牌有独立时效且只消费一次。
CREATE TABLE m_invitation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  invite_hash TEXT NOT NULL CHECK (length(invite_hash)=64 AND invite_hash NOT GLOB '*[^0-9a-f]*'),
  invite_id TEXT NOT NULL CHECK (length(invite_id) BETWEEN 1 AND 96 AND instr(invite_id, char(0))=0),
  issuer TEXT NOT NULL CHECK (length(issuer) BETWEEN 1 AND 96 AND instr(issuer, char(0))=0),
  role_code TEXT NOT NULL CHECK (length(role_code) BETWEEN 1 AND 64 AND instr(role_code, char(0))=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  claimed_by TEXT CHECK (length(claimed_by) BETWEEN 1 AND 96 AND instr(claimed_by, char(0))=0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'claimed', 'revoked', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, invite_hash),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, issuer) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, claimed_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'claimed' OR claimed_by IS NOT NULL),
  CONSTRAINT uq_invitation_01 UNIQUE (tenant_id, team_id, invite_id)
) STRICT;
CREATE INDEX ix_invitation_02 ON m_invitation (tenant_id, team_id, state, expires_ms);
CREATE INDEX ix_invitation_03 ON m_invitation (tenant_id, team_id, issuer);
CREATE INDEX ix_invitation_04 ON m_invitation (tenant_id, claimed_by);

-- 01 · 一名可执行操作的人、岗位或服务主体。权限、提交与调用共享统一的受托身份。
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
CREATE INDEX ix_principal_03 ON m_principal (tenant_id, team_id, member_id);
CREATE TRIGGER guard_principal_update BEFORE UPDATE ON m_principal FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.principal_id IS NOT NEW.principal_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_principal'); END;
CREATE TRIGGER guard_principal_delete BEFORE DELETE ON m_principal FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_principal'); END;

-- 02 · 一份平台级受保护材料的不可变版本。模板、证据与配置可重复引用但不带客户数据。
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
CREATE INDEX ix_platform_content_01 ON m_platform_content (schema_code, digest);
CREATE TRIGGER guard_platform_content_update BEFORE UPDATE ON m_platform_content FOR EACH ROW
  WHEN (OLD.content_id IS NOT NEW.content_id OR OLD.schema_code IS NOT NEW.schema_code OR OLD.format_no IS NOT NEW.format_no OR OLD.digest IS NOT NEW.digest OR OLD.size_bytes IS NOT NEW.size_bytes)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_platform_content'); END;

-- 02 · 一份仅企业管理员域可读取的受控内容。目录快照与知识连接配置可先于团队存在。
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
CREATE INDEX ix_tenant_content_01 ON m_tenant_content (tenant_id, schema_code, digest);
CREATE TRIGGER guard_tenant_content_update BEFORE UPDATE ON m_tenant_content FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.content_id IS NOT NEW.content_id OR OLD.schema_code IS NOT NEW.schema_code OR OLD.format_no IS NOT NEW.format_no OR OLD.digest IS NOT NEW.digest OR OLD.size_bytes IS NOT NEW.size_bytes)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_tenant_content'); END;

-- 02 · 一份团队隔离的正文、文件或证据载荷。同一文件可能出现在多个任务、版本和授权中。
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
CREATE INDEX ix_content_01 ON m_content (tenant_id, team_id, schema_code, digest);
CREATE INDEX ix_content_02 ON m_content (tenant_id, team_id, state, changed_ms);
CREATE TRIGGER guard_content_update BEFORE UPDATE ON m_content FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.content_id IS NOT NEW.content_id OR OLD.schema_code IS NOT NEW.schema_code OR OLD.format_no IS NOT NEW.format_no OR OLD.digest IS NOT NEW.digest OR OLD.size_bytes IS NOT NEW.size_bytes)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_content'); END;

-- 02 · 一条企业目录连接及其成功水位。测试连接可多条，授权写入方首期只有一个。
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
CREATE UNIQUE INDEX uq_directory_link_01 ON m_directory_link (tenant_id, state) WHERE state='authority';
CREATE INDEX ix_directory_link_02 ON m_directory_link (tenant_id, state, due_ms);
CREATE INDEX ix_directory_link_03 ON m_directory_link (tenant_id, plan);

-- 02 · 一版规则中将一个目录范围映射到团队角色的一项。部门可映射多个团队，同团队也有多条准入规则。
CREATE TABLE m_sync_rule (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  link_id TEXT NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  role_code TEXT NOT NULL CHECK (length(role_code) BETWEEN 1 AND 64 AND instr(role_code, char(0))=0),
  selector TEXT NOT NULL CHECK (length(selector) BETWEEN 1 AND 96 AND instr(selector, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, link_id, rule_rev, rule_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, link_id) REFERENCES m_directory_link (tenant_id, link_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, selector) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_sync_rule_01 ON m_sync_rule (tenant_id, team_id, role_code);
CREATE INDEX ix_sync_rule_02 ON m_sync_rule (tenant_id, selector);
CREATE TRIGGER guard_sync_rule_update BEFORE UPDATE ON m_sync_rule FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_sync_rule'); END;

-- 02 · 一次有排他权的手工或定时同步。拉取、预览和正式生效分阶段。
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
CREATE UNIQUE INDEX uq_sync_batch_03 ON m_sync_batch (tenant_id, link_id) WHERE state IN ('loading','preview','approved','applying');
CREATE INDEX ix_sync_batch_04 ON m_sync_batch (tenant_id, state, changed_ms);
CREATE INDEX ix_sync_batch_05 ON m_sync_batch (tenant_id, approved_by);
CREATE INDEX ix_sync_batch_06 ON m_sync_batch (tenant_id, proposal);

-- 02 · 一次批次中已校验的一页。核对完整性并支持逐页断点恢复。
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
CREATE INDEX ix_sync_page_02 ON m_sync_page (tenant_id, payload);
CREATE TRIGGER guard_sync_page_update BEFORE UPDATE ON m_sync_page FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_sync_page'); END;

-- 02 · 一个来源目录对象的稳定映射。人、部门、群组可复用同样的外部编号。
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
CREATE UNIQUE INDEX uq_directory_object_02 ON m_directory_object (tenant_id, link_id, member_id) WHERE member_id IS NOT NULL;
CREATE INDEX ix_directory_object_04 ON m_directory_object (tenant_id, state, changed_ms);
CREATE INDEX ix_directory_object_05 ON m_directory_object (tenant_id, member_id);

-- 02 · 部门层级、人员隶属或群组成员的一条关系。人员可以兼岗或加入多个组。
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
CREATE UNIQUE INDEX uq_directory_edge_01 ON m_directory_edge (tenant_id, link_id, from_id) WHERE relation='parent' AND enabled=1;
CREATE INDEX ix_directory_edge_02 ON m_directory_edge (tenant_id, link_id, to_id, relation, enabled);

-- 02 · 一次独立停用或经复核复职的凭证。普通批次失败时紧急停用仍需生效。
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
CREATE INDEX ix_membership_barrier_01 ON m_membership_barrier (tenant_id, link_id, created_ms);
CREATE INDEX ix_membership_barrier_02 ON m_membership_barrier (tenant_id, reviewed_by);
CREATE TRIGGER guard_membership_barrier_update BEFORE UPDATE ON m_membership_barrier FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_membership_barrier'); END;
CREATE TRIGGER guard_membership_barrier_delete BEFORE DELETE ON m_membership_barrier FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_membership_barrier'); END;

-- 03 · 一个有明确用途的逻辑连接。稳定身份与端点、密钥轮换周期不同。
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
CREATE INDEX ix_connection_02 ON m_connection (tenant_id, purpose, state);

-- 03 · 一版不可变的连接配置。调用、知识引用和发件均须找回当时的配置。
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
CREATE INDEX ix_connection_version_01 ON m_connection_version (tenant_id, receiver_key, created_ms);
CREATE INDEX ix_connection_version_02 ON m_connection_version (tenant_id, settings);
CREATE TRIGGER guard_connection_version_update BEFORE UPDATE ON m_connection_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_connection_version'); END;

-- 03 · 一个团队主体对连接某一动作的许可。共享连接与个人业务身份要分离。
CREATE TABLE m_connection_grant (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  connection_id TEXT NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER NOT NULL CHECK (conn_rev>0),
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96 AND instr(principal_id, char(0))=0),
  action_code TEXT NOT NULL CHECK (length(action_code) BETWEEN 1 AND 64 AND instr(action_code, char(0))=0),
  identity_ref TEXT CHECK (length(identity_ref) BETWEEN 1 AND 256 AND length(CAST(identity_ref AS BLOB))<=512 AND instr(identity_ref, char(0))=0),
  expires_ms INTEGER CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('active', 'suspended', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, connection_id, principal_id, action_code),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, principal_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_connection_grant_01 ON m_connection_grant (tenant_id, team_id, principal_id, state);
CREATE INDEX ix_connection_grant_02 ON m_connection_grant (tenant_id, connection_id, conn_rev);

-- 03 · 一版团队访问、外发或紧急暂停策略。允许范围和禁止范围可独立于资产更新。
CREATE TABLE m_access_policy (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  policy_id TEXT NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96 AND instr(policy_id, char(0))=0),
  policy_rev INTEGER NOT NULL CHECK (policy_rev>0),
  kind TEXT NOT NULL CHECK (kind IN ('access', 'egress', 'freeze', 'export', 'approval', 'release')),
  target_kind TEXT NOT NULL CHECK (length(target_kind) BETWEEN 1 AND 64 AND instr(target_kind, char(0))=0),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96 AND instr(target_id, char(0))=0),
  rule TEXT NOT NULL CHECK (length(rule) BETWEEN 1 AND 96 AND instr(rule, char(0))=0),
  decision TEXT NOT NULL CHECK (decision IN ('allow', 'deny', 'suspend', 'retire')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, policy_id, policy_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, rule) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_access_policy_01 ON m_access_policy (tenant_id, team_id, target_kind, target_id, kind, policy_rev);
CREATE INDEX ix_access_policy_02 ON m_access_policy (tenant_id, team_id, rule);
CREATE TRIGGER guard_access_policy_update BEFORE UPDATE ON m_access_policy FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_access_policy'); END;

-- 03 · 某后端的一版知识适配包。同一产品两端兼容性可不同。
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
CREATE UNIQUE INDEX uq_kb_package_01 ON m_kb_package (backend, product) WHERE state='enabled';
CREATE INDEX ix_kb_package_02 ON m_kb_package (capabilities);

-- 03 · 一次特定产品模式和后端构建的能力实测。整库、文档过滤和托管索引有不同证据。
CREATE TABLE m_kb_verification (
  evidence_id TEXT NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 96 AND instr(evidence_id, char(0))=0),
  backend TEXT NOT NULL CHECK (backend IN ('java', 'nest')),
  product TEXT NOT NULL CHECK (length(product) BETWEEN 1 AND 64 AND instr(product, char(0))=0),
  package_ver TEXT NOT NULL CHECK (length(package_ver) BETWEEN 1 AND 64 AND instr(package_ver, char(0))=0),
  backend_build TEXT NOT NULL CHECK (length(backend_build) BETWEEN 1 AND 192 AND length(CAST(backend_build AS BLOB))<=512 AND instr(backend_build, char(0))=0),
  upstream_ver TEXT NOT NULL CHECK (length(upstream_ver) BETWEEN 1 AND 192 AND length(CAST(upstream_ver AS BLOB))<=512 AND instr(upstream_ver, char(0))=0),
  mode TEXT NOT NULL CHECK (mode IN ('local', 'managed_index', 'direct', 'api')),
  capability TEXT NOT NULL CHECK (length(capability) BETWEEN 1 AND 64 AND instr(capability, char(0))=0),
  result TEXT NOT NULL CHECK (result IN ('pass', 'fail', 'unverified')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (evidence_id),
  FOREIGN KEY (backend, product, package_ver) REFERENCES m_kb_package (backend, product, package_ver) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_kb_verification_01 ON m_kb_verification (backend, product, package_ver, mode, capability, created_ms);
CREATE TRIGGER guard_kb_verification_update BEFORE UPDATE ON m_kb_verification FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_verification'); END;

-- 03 · 一家租户首次启用的唯一知识源。绑定生命周期长于连接和停启状态。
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
CREATE INDEX ix_kb_binding_03 ON m_kb_binding (tenant_id, owner_team);
CREATE TRIGGER guard_kb_binding_update BEFORE UPDATE ON m_kb_binding FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_binding'); END;
CREATE TRIGGER guard_kb_binding_delete BEFORE DELETE ON m_kb_binding FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_binding'); END;

-- 03 · 一个不可再分的上游可读范围占位。同一来源可能有别名、代理和部分重叠授权。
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
CREATE INDEX ix_kb_scope_02 ON m_kb_scope (tenant_id, binding_id);
CREATE TRIGGER guard_kb_scope_update BEFORE UPDATE ON m_kb_scope FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_scope'); END;
CREATE TRIGGER guard_kb_scope_delete BEFORE DELETE ON m_kb_scope FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_scope'); END;

-- 03 · 固定来源当前使用的同源访问配置。区分来源身份和可停启的访问路径。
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
CREATE INDEX ix_kb_access_01 ON m_kb_access (tenant_id, state, changed_ms);
CREATE INDEX ix_kb_access_02 ON m_kb_access (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_kb_access_03 ON m_kb_access (backend, product, package_ver);
CREATE TRIGGER guard_kb_access_update BEFORE UPDATE ON m_kb_access FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.binding_id IS NOT NEW.binding_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_kb_access'); END;

-- 03 · 托管库的一层目录。同级唯一与父子关系独立于文档。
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
CREATE UNIQUE INDEX uq_kb_folder_01 ON m_kb_folder (tenant_id, parent_id, name) WHERE parent_id IS NOT NULL;
CREATE UNIQUE INDEX uq_kb_folder_02 ON m_kb_folder (tenant_id, name) WHERE parent_id IS NULL;
CREATE INDEX ix_kb_folder_03 ON m_kb_folder (tenant_id, binding_id);
CREATE INDEX ix_kb_folder_04 ON m_kb_folder (tenant_id, parent_id);

-- 03 · 一个有稳定身份的托管文档。目录、展示名和可用状态可变。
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
CREATE UNIQUE INDEX uq_document_01 ON m_document (tenant_id, name) WHERE state<>'erased';
CREATE INDEX ix_document_02 ON m_document (tenant_id, folder_id, state);
CREATE INDEX ix_document_03 ON m_document (tenant_id, binding_id);

-- 03 · 一份文档的固定正文与来源。政策发布、引用和索引副本钉住同版。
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
CREATE INDEX ix_document_version_01 ON m_document_version (tenant_id, digest, created_ms);
CREATE INDEX ix_document_version_02 ON m_document_version (tenant_id, editor);
CREATE INDEX ix_document_version_03 ON m_document_version (tenant_id, original_id);
CREATE INDEX ix_document_version_04 ON m_document_version (tenant_id, body);
CREATE TRIGGER guard_document_version_update BEFORE UPDATE ON m_document_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_document_version'); END;

-- 03 · 一个本地版本在一个专用索引上的映射。切回本地后远程副本可能仍在。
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
CREATE UNIQUE INDEX uq_document_copy_01 ON m_document_copy (tenant_id, connection_id, conn_rev, remote_doc) WHERE remote_doc IS NOT NULL;
CREATE INDEX ix_document_copy_02 ON m_document_copy (tenant_id, state, changed_ms);
CREATE INDEX ix_document_copy_03 ON m_document_copy (tenant_id, connection_id, conn_rev);

-- 03 · 一次制度特定版本的审核发布。文档存在和制度生效时间不同。
CREATE TABLE m_policy_issue (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  issue_id TEXT NOT NULL CHECK (length(issue_id) BETWEEN 1 AND 96 AND instr(issue_id, char(0))=0),
  doc_id TEXT NOT NULL CHECK (length(doc_id) BETWEEN 1 AND 96 AND instr(doc_id, char(0))=0),
  doc_ver INTEGER NOT NULL CHECK (doc_ver>0),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 96 AND instr(requested_by, char(0))=0),
  decision_ref TEXT CHECK (length(decision_ref) BETWEEN 1 AND 256 AND length(CAST(decision_ref AS BLOB))<=512 AND instr(decision_ref, char(0))=0),
  effective_ms INTEGER CHECK (effective_ms>=0),
  scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 96 AND instr(scope, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'effective', 'withdrawn', 'rejected', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, issue_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, doc_id, doc_ver) REFERENCES m_document_version (tenant_id, doc_id, doc_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requested_by) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, scope) REFERENCES m_tenant_content (tenant_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_policy_issue_01 ON m_policy_issue (tenant_id, doc_id, doc_ver, state);
CREATE INDEX ix_policy_issue_02 ON m_policy_issue (tenant_id, requested_by);
CREATE INDEX ix_policy_issue_03 ON m_policy_issue (tenant_id, scope);

-- 03 · 接收团队的一条文档或整库访问授权。跨团队显式授权与当前人员资格要同时成立。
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
CREATE UNIQUE INDEX uq_knowledge_grant_01 ON m_knowledge_grant (tenant_id, team_id, principal_id, doc_id) WHERE level_code='document' AND state='active';
CREATE UNIQUE INDEX uq_knowledge_grant_02 ON m_knowledge_grant (tenant_id, team_id, principal_id) WHERE level_code='whole' AND state='active';
CREATE INDEX ix_knowledge_grant_03 ON m_knowledge_grant (tenant_id, team_id, binding_id, state);
CREATE INDEX ix_knowledge_grant_04 ON m_knowledge_grant (tenant_id, team_id, principal_id);
CREATE INDEX ix_knowledge_grant_05 ON m_knowledge_grant (tenant_id, binding_id);
CREATE INDEX ix_knowledge_grant_06 ON m_knowledge_grant (tenant_id, doc_id);

-- 04 · 一个沙箱模板的固定构建。云端同名模板可能原地更新。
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
CREATE INDEX ix_sandbox_template_02 ON m_sandbox_template (startup);
CREATE TRIGGER guard_sandbox_template_update BEFORE UPDATE ON m_sandbox_template FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_sandbox_template'); END;

-- 04 · 一版沙箱、执行通道和 Harness 组合。策略和执行协议可独立变化。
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
CREATE INDEX ix_runtime_suite_01 ON m_runtime_suite (harness_code, template_id, suite_ver);
CREATE INDEX ix_runtime_suite_02 ON m_runtime_suite (suite_hash);
CREATE INDEX ix_runtime_suite_03 ON m_runtime_suite (template_id, template_ver);
CREATE INDEX ix_runtime_suite_04 ON m_runtime_suite (signed_spec);
CREATE TRIGGER guard_runtime_suite_update BEFORE UPDATE ON m_runtime_suite FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_runtime_suite'); END;

-- 04 · 一次特定后端及存储条件的整格验证。基础五项和销毁恢复要各有结论。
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
CREATE INDEX ix_suite_check_02 ON m_suite_check (suite_id, suite_ver, backend, scope_hash, created_ms);
CREATE TRIGGER guard_suite_check_update BEFORE UPDATE ON m_suite_check FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_suite_check'); END;

-- 04 · 一次发布、撤回或同版再发布决定。套件内容不可变，准入可变化。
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
CREATE INDEX ix_suite_release_01 ON m_suite_release (scope_hash, created_ms);
CREATE INDEX ix_suite_release_02 ON m_suite_release (actor);
CREATE TRIGGER guard_suite_release_update BEFORE UPDATE ON m_suite_release FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_suite_release'); END;

-- 04 · 租户对套件的一份可用范围。部署发布不自动授予所有客户。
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
CREATE INDEX ix_allowed_suite_01 ON m_allowed_suite (tenant_id, state, changed_ms);
CREATE INDEX ix_allowed_suite_02 ON m_allowed_suite (suite_id, suite_ver);
CREATE INDEX ix_allowed_suite_03 ON m_allowed_suite (tenant_id, limits);

-- 04 · 一套确定的团队策略及组合版本。同模板可有多种工具和网络限制。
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
CREATE INDEX ix_environment_02 ON m_environment (tenant_id, team_id, suite_id, suite_ver, created_ms);
CREATE INDEX ix_environment_03 ON m_environment (tenant_id, suite_id, suite_ver);
CREATE INDEX ix_environment_04 ON m_environment (tenant_id, team_id, policy);
CREATE TRIGGER guard_environment_update BEFORE UPDATE ON m_environment FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_environment'); END;

-- 04 · 环境版本当前可选、停用或默认状态。默认值只补草稿空项，不能修改绑定。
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
CREATE UNIQUE INDEX uq_environment_access_01 ON m_environment_access (tenant_id, team_id, is_default) WHERE is_default=1;
CREATE INDEX ix_environment_access_02 ON m_environment_access (tenant_id, team_id, state, changed_ms);

-- 04 · 部署提供的草稿推荐组合。新团队可能还未配置本地默认。
CREATE TABLE m_deployment_default (
  default_slot TEXT NOT NULL CHECK (length(default_slot) BETWEEN 1 AND 64 AND instr(default_slot, char(0))=0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (default_slot),
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_deployment_default_01 ON m_deployment_default (suite_id, suite_ver);

-- 05 · 一个模型的固定参数与价格来源。同一服务可暴露多个模型和上下文限制。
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
CREATE INDEX ix_model_config_01 ON m_model_config (tenant_id, team_id, connection_id, conn_rev);
CREATE INDEX ix_model_config_02 ON m_model_config (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_model_config_03 ON m_model_config (tenant_id, team_id, config);
CREATE TRIGGER guard_model_config_update BEFORE UPDATE ON m_model_config FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_model_config'); END;

-- 05 · 一份独立角色正文的历史版本。个人复制和团队引用有不同授权。
CREATE TABLE m_soul_version (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  soul_id TEXT NOT NULL CHECK (length(soul_id) BETWEEN 1 AND 96 AND instr(soul_id, char(0))=0),
  soul_ver INTEGER NOT NULL CHECK (soul_ver>0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'team')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 256 AND instr(name, char(0))=0),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 96 AND instr(body, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, soul_id, soul_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_soul_version_01 ON m_soul_version (tenant_id, team_id, owner_id, visibility, created_ms);
CREATE INDEX ix_soul_version_02 ON m_soul_version (tenant_id, team_id, body);
CREATE TRIGGER guard_soul_version_update BEFORE UPDATE ON m_soul_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_soul_version'); END;

-- 05 · 一个编辑者正在准备的技能包。未提交编辑和正式资源必须分开。
CREATE TABLE m_skill_draft (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  draft_id TEXT NOT NULL CHECK (length(draft_id) BETWEEN 1 AND 96 AND instr(draft_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  skill_id TEXT NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 96 AND instr(skill_id, char(0))=0),
  base_ver INTEGER CHECK (base_ver>0),
  manifest TEXT NOT NULL CHECK (length(manifest) BETWEEN 1 AND 96 AND instr(manifest, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('editing', 'submitted', 'closed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, draft_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, manifest) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_skill_draft_01 ON m_skill_draft (tenant_id, team_id, owner_id, state, changed_ms);
CREATE INDEX ix_skill_draft_02 ON m_skill_draft (tenant_id, team_id, manifest);

-- 05 · 一版已核准的技能说明与文件清单。不同版本可被不同发布同时引用。
CREATE TABLE m_skill_version (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  skill_id TEXT NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 96 AND instr(skill_id, char(0))=0),
  skill_ver INTEGER NOT NULL CHECK (skill_ver>0),
  draft_id TEXT NOT NULL CHECK (length(draft_id) BETWEEN 1 AND 96 AND instr(draft_id, char(0))=0),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  definition TEXT NOT NULL CHECK (length(definition) BETWEEN 1 AND 96 AND instr(definition, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, skill_id, skill_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, draft_id) REFERENCES m_skill_draft (tenant_id, team_id, draft_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, definition) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_skill_version_01 UNIQUE (tenant_id, team_id, draft_id)
) STRICT;
CREATE INDEX ix_skill_version_02 ON m_skill_version (tenant_id, team_id, definition);
CREATE TRIGGER guard_skill_version_update BEFORE UPDATE ON m_skill_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_skill_version'); END;

-- 05 · 一个技能版本中的一个规范文件位置。同内容可放在不同路径且用途各异。
CREATE TABLE m_skill_file (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  skill_id TEXT NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 96 AND instr(skill_id, char(0))=0),
  skill_ver INTEGER NOT NULL CHECK (skill_ver>0),
  path_hash TEXT NOT NULL CHECK (length(path_hash)=64 AND path_hash NOT GLOB '*[^0-9a-f]*'),
  path_ref TEXT NOT NULL CHECK (length(path_ref) BETWEEN 1 AND 256 AND length(CAST(path_ref AS BLOB))<=512 AND instr(path_ref, char(0))=0),
  content_id TEXT NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96 AND instr(content_id, char(0))=0),
  usage_kind TEXT NOT NULL CHECK (usage_kind IN ('prompt', 'reference', 'original')),
  media TEXT NOT NULL CHECK (length(media) BETWEEN 1 AND 64 AND instr(media, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, skill_id, skill_ver, path_hash),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, skill_id, skill_ver) REFERENCES m_skill_version (tenant_id, team_id, skill_id, skill_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, content_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_skill_file_01 ON m_skill_file (tenant_id, team_id, content_id, usage_kind);
CREATE TRIGGER guard_skill_file_update BEFORE UPDATE ON m_skill_file FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_skill_file'); END;

-- 05 · 一次上传、导入或交接材料的短期领取凭据。临时凭据先于草稿或发布出现。
CREATE TABLE m_skill_receipt (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  receipt_id TEXT NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 96 AND instr(receipt_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  origin TEXT NOT NULL CHECK (length(origin) BETWEEN 1 AND 64 AND instr(origin, char(0))=0),
  file_hash TEXT NOT NULL CHECK (length(file_hash)=64 AND file_hash NOT GLOB '*[^0-9a-f]*'),
  content_id TEXT NOT NULL CHECK (length(content_id) BETWEEN 1 AND 96 AND instr(content_id, char(0))=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('ready', 'used', 'expired', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, receipt_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, content_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_skill_receipt_01 ON m_skill_receipt (tenant_id, team_id, actor, state, expires_ms);
CREATE INDEX ix_skill_receipt_02 ON m_skill_receipt (tenant_id, team_id, content_id);

-- 05 · 一个接口映射或发现能力的固定定义。上游协议与人工说明会分别更新。
CREATE TABLE m_tool_definition (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  tool_id TEXT NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96 AND instr(tool_id, char(0))=0),
  tool_ver INTEGER NOT NULL CHECK (tool_ver>0),
  kind TEXT NOT NULL CHECK (kind IN ('managed', 'upstream', 'example')),
  method_code TEXT NOT NULL CHECK (length(method_code) BETWEEN 1 AND 64 AND instr(method_code, char(0))=0),
  connection_id TEXT CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER CHECK (conn_rev>0),
  risk TEXT NOT NULL CHECK (risk IN ('read', 'write', 'high')),
  mapping TEXT NOT NULL CHECK (length(mapping) BETWEEN 1 AND 96 AND instr(mapping, char(0))=0),
  definition_hash TEXT NOT NULL CHECK (length(definition_hash)=64 AND definition_hash NOT GLOB '*[^0-9a-f]*'),
  approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, tool_id, tool_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, mapping) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='example' AND connection_id IS NULL AND conn_rev IS NULL) OR (kind<>'example' AND connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
) STRICT;
CREATE INDEX ix_tool_definition_01 ON m_tool_definition (tenant_id, team_id, connection_id, conn_rev, approved);
CREATE INDEX ix_tool_definition_02 ON m_tool_definition (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_tool_definition_03 ON m_tool_definition (tenant_id, team_id, mapping);
CREATE TRIGGER guard_tool_definition_update BEFORE UPDATE ON m_tool_definition FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_tool_definition'); END;

-- 05 · 一版组合服务或上游发现清单。工具映射版本与服务版本独立。
CREATE TABLE m_service_version (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  service_id TEXT NOT NULL CHECK (length(service_id) BETWEEN 1 AND 96 AND instr(service_id, char(0))=0),
  service_ver INTEGER NOT NULL CHECK (service_ver>0),
  kind TEXT NOT NULL CHECK (kind IN ('managed', 'upstream')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 48 AND instr(name, char(0))=0),
  description TEXT CHECK (length(description) BETWEEN 1 AND 180 AND instr(description, char(0))=0),
  spec_hash TEXT NOT NULL CHECK (length(spec_hash)=64 AND spec_hash NOT GLOB '*[^0-9a-f]*'),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, service_id, service_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_service_version_01 ON m_service_version (tenant_id, team_id, name, created_ms);
CREATE TRIGGER guard_service_version_update BEFORE UPDATE ON m_service_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_service_version'); END;

-- 05 · 一版服务对一个精确工具版本的引用。一个工具能被多个服务复用。
CREATE TABLE m_service_tool (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  service_id TEXT NOT NULL CHECK (length(service_id) BETWEEN 1 AND 96 AND instr(service_id, char(0))=0),
  service_ver INTEGER NOT NULL CHECK (service_ver>0),
  tool_id TEXT NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96 AND instr(tool_id, char(0))=0),
  tool_ver INTEGER NOT NULL CHECK (tool_ver>0),
  position INTEGER NOT NULL CHECK (position>0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, service_id, service_ver, tool_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, service_id, service_ver) REFERENCES m_service_version (tenant_id, team_id, service_id, service_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_service_tool_01 UNIQUE (tenant_id, team_id, service_id, service_ver, position)
) STRICT;
CREATE INDEX ix_service_tool_02 ON m_service_tool (tenant_id, team_id, tool_id, tool_ver);
CREATE TRIGGER guard_service_tool_update BEFORE UPDATE ON m_service_tool FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_service_tool'); END;

-- 05 · 一版资产的独立启停与授权修订。发布内容不可变但访问可紧急暂停。
CREATE TABLE m_asset_access (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('soul', 'skill', 'model', 'tool', 'service')),
  asset_id TEXT NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96 AND instr(asset_id, char(0))=0),
  asset_ver INTEGER NOT NULL CHECK (asset_ver>0),
  name_key TEXT NOT NULL CHECK (length(name_key)=64 AND name_key NOT GLOB '*[^0-9a-f]*'),
  access_rev INTEGER NOT NULL CHECK (access_rev>0),
  policy_id TEXT NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96 AND instr(policy_id, char(0))=0),
  policy_rev INTEGER NOT NULL CHECK (policy_rev>0),
  state TEXT NOT NULL CHECK (state IN ('draft', 'active', 'blocked', 'retired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, kind, asset_id, asset_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy_id, policy_rev) REFERENCES m_access_policy (tenant_id, team_id, policy_id, policy_rev) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX uq_asset_access_01 ON m_asset_access (tenant_id, team_id, name_key) WHERE kind='service' AND state='active';
CREATE INDEX ix_asset_access_02 ON m_asset_access (tenant_id, team_id, kind, state, changed_ms);
CREATE INDEX ix_asset_access_03 ON m_asset_access (tenant_id, team_id, policy_id, policy_rev);

-- 05 · 一个外部应用对确定服务版本的一次授权申请。外部受众、代理身份和内部权限不一致。
CREATE TABLE m_external_access (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  grant_id TEXT NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96 AND instr(grant_id, char(0))=0),
  app_id TEXT NOT NULL CHECK (length(app_id) BETWEEN 1 AND 96 AND instr(app_id, char(0))=0),
  service_id TEXT NOT NULL CHECK (length(service_id) BETWEEN 1 AND 96 AND instr(service_id, char(0))=0),
  service_ver INTEGER NOT NULL CHECK (service_ver>0),
  identity_ref TEXT NOT NULL CHECK (length(identity_ref) BETWEEN 1 AND 256 AND length(CAST(identity_ref AS BLOB))<=512 AND instr(identity_ref, char(0))=0),
  requester TEXT NOT NULL CHECK (length(requester) BETWEEN 1 AND 96 AND instr(requester, char(0))=0),
  reviewer TEXT CHECK (length(reviewer) BETWEEN 1 AND 96 AND instr(reviewer, char(0))=0),
  scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 96 AND instr(scope, char(0))=0),
  daily_limit INTEGER NOT NULL CHECK (daily_limit>0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'revoked', 'rejected', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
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
) STRICT;
CREATE INDEX ix_external_access_01 ON m_external_access (tenant_id, team_id, app_id, service_id, service_ver, state);
CREATE INDEX ix_external_access_02 ON m_external_access (tenant_id, team_id, service_id, service_ver);
CREATE INDEX ix_external_access_03 ON m_external_access (tenant_id, team_id, requester);
CREATE INDEX ix_external_access_04 ON m_external_access (tenant_id, team_id, reviewer);
CREATE INDEX ix_external_access_05 ON m_external_access (tenant_id, team_id, scope);

-- 05 · 一次外部 MCP 业务查询的受理。日计数和终止凭据独立于普通 Agent 任务。
CREATE TABLE m_gateway_call (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  gateway_call_id TEXT NOT NULL CHECK (length(gateway_call_id) BETWEEN 1 AND 96 AND instr(gateway_call_id, char(0))=0),
  grant_id TEXT NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96 AND instr(grant_id, char(0))=0),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96 AND instr(request_id, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  tool_id TEXT NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96 AND instr(tool_id, char(0))=0),
  tool_ver INTEGER NOT NULL CHECK (tool_ver>0),
  utc_day INTEGER NOT NULL CHECK (utc_day>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'sent', 'done', 'denied', 'unknown')),
  receipt_ref TEXT CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND length(CAST(receipt_ref AS BLOB))<=512 AND instr(receipt_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, gateway_call_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, grant_id) REFERENCES m_external_access (tenant_id, team_id, grant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_gateway_call_01 UNIQUE (tenant_id, team_id, grant_id, request_id)
) STRICT;
CREATE INDEX ix_gateway_call_02 ON m_gateway_call (tenant_id, team_id, grant_id, utc_day, state);
CREATE INDEX ix_gateway_call_03 ON m_gateway_call (tenant_id, team_id, tool_id, tool_ver);

-- 06 · 一个有稳定身份的团队助手。草稿、试点和正式版共享同一归属。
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
  PRIMARY KEY (tenant_id, team_id, agent_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_agent_01 UNIQUE (tenant_id, team_id, agent_code)
) STRICT;
CREATE INDEX ix_agent_02 ON m_agent (tenant_id, team_id, owner_id, state);
CREATE TRIGGER guard_agent_update BEFORE UPDATE ON m_agent FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.agent_id IS NOT NEW.agent_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_agent'); END;
CREATE TRIGGER guard_agent_delete BEFORE DELETE ON m_agent FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_agent'); END;

-- 06 · 助手当前一份可编辑配置。草稿可暂缺模型或环境。
CREATE TABLE m_agent_draft (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  editor TEXT NOT NULL CHECK (length(editor) BETWEEN 1 AND 96 AND instr(editor, char(0))=0),
  base_ver INTEGER CHECK (base_ver>0),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 36 AND instr(name, char(0))=0),
  config TEXT NOT NULL CHECK (length(config) BETWEEN 1 AND 96 AND instr(config, char(0))=0),
  draft_hash TEXT NOT NULL CHECK (length(draft_hash)=64 AND draft_hash NOT GLOB '*[^0-9a-f]*'),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, editor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, config) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_agent_draft_01 ON m_agent_draft (tenant_id, team_id, editor, changed_ms);
CREATE INDEX ix_agent_draft_02 ON m_agent_draft (tenant_id, team_id, config);

-- 06 · 一次配置、制度外授权、试点或发布审批。审批轮次和被审配置的生命期不同。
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
CREATE INDEX ix_review_request_01 ON m_review_request (tenant_id, team_id, reviewer, state, created_ms);
CREATE INDEX ix_review_request_02 ON m_review_request (tenant_id, team_id, kind, target_id, target_rev);
CREATE INDEX ix_review_request_03 ON m_review_request (tenant_id, team_id, requester);
CREATE INDEX ix_review_request_04 ON m_review_request (tenant_id, team_id, audience);

-- 06 · 一个不可变的助手发布版本。执行必须锁定模型和完整环境。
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
CREATE INDEX ix_agent_release_02 ON m_agent_release (tenant_id, team_id, environment_id, env_ver, created_ms);
CREATE INDEX ix_agent_release_03 ON m_agent_release (tenant_id, team_id, model_id, model_ver);
CREATE INDEX ix_agent_release_04 ON m_agent_release (tenant_id, team_id, review_id);
CREATE INDEX ix_agent_release_05 ON m_agent_release (tenant_id, team_id, spec);
CREATE TRIGGER guard_agent_release_update BEFORE UPDATE ON m_agent_release FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_agent_release'); END;

-- 06 · 发布清单中一个位置的资产引用。相同技能或工具可被多个版本复用。
CREATE TABLE m_release_asset (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  kind TEXT NOT NULL CHECK (kind IN ('soul', 'skill', 'tool', 'service')),
  asset_id TEXT NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96 AND instr(asset_id, char(0))=0),
  asset_ver INTEGER NOT NULL CHECK (asset_ver>0),
  slot_no INTEGER NOT NULL CHECK (slot_no>0),
  binding TEXT NOT NULL CHECK (length(binding) BETWEEN 1 AND 96 AND instr(binding, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id, agent_ver, kind, asset_id, slot_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, kind, asset_id, asset_ver) REFERENCES m_asset_access (tenant_id, team_id, kind, asset_id, asset_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, binding) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_release_asset_01 UNIQUE (tenant_id, team_id, agent_id, agent_ver, kind, slot_no)
) STRICT;
CREATE INDEX ix_release_asset_02 ON m_release_asset (tenant_id, team_id, kind, asset_id, asset_ver);
CREATE INDEX ix_release_asset_03 ON m_release_asset (tenant_id, team_id, binding);
CREATE TRIGGER guard_release_asset_update BEFORE UPDATE ON m_release_asset FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_release_asset'); END;

-- 06 · 一个助手发布版本中的一条协作路径边。受托方版本和自身绑定独立。
CREATE TABLE m_collaboration_link (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  link_id TEXT NOT NULL CHECK (length(link_id) BETWEEN 1 AND 96 AND instr(link_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('local', 'remote')),
  target_id TEXT CHECK (length(target_id) BETWEEN 1 AND 96 AND instr(target_id, char(0))=0),
  target_ver INTEGER CHECK (target_ver>0),
  connection_id TEXT CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER CHECK (conn_rev>0),
  required_flag INTEGER NOT NULL CHECK (required_flag IN (0,1)),
  contract TEXT NOT NULL CHECK (length(contract) BETWEEN 1 AND 96 AND instr(contract, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, agent_id, agent_ver, link_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, target_id, target_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, contract) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='local' AND target_id IS NOT NULL AND target_ver IS NOT NULL AND connection_id IS NULL AND conn_rev IS NULL) OR (kind='remote' AND target_id IS NULL AND target_ver IS NULL AND connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
) STRICT;
CREATE INDEX ix_collaboration_link_01 ON m_collaboration_link (tenant_id, team_id, target_id, target_ver);
CREATE INDEX ix_collaboration_link_02 ON m_collaboration_link (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_collaboration_link_03 ON m_collaboration_link (tenant_id, team_id, contract);
CREATE TRIGGER guard_collaboration_link_update BEFORE UPDATE ON m_collaboration_link FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_collaboration_link'); END;

-- 06 · 一次线上、试点或下架后保留的使用范围。范围和配置可独立变化。
CREATE TABLE m_release_scope (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  scope_id TEXT NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 96 AND instr(scope_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  lane TEXT NOT NULL CHECK (lane IN ('live', 'pilot')),
  audience TEXT NOT NULL CHECK (audience IN ('owner', 'team', 'list')),
  policy TEXT NOT NULL CHECK (length(policy) BETWEEN 1 AND 96 AND instr(policy, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, scope_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX uq_release_scope_01 ON m_release_scope (tenant_id, team_id, agent_id, lane) WHERE state='open';
CREATE INDEX ix_release_scope_02 ON m_release_scope (tenant_id, team_id, agent_id, agent_ver, state);
CREATE INDEX ix_release_scope_03 ON m_release_scope (tenant_id, team_id, policy);

-- 06 · 一个可申请的团队资源上架快照。展示内容只含获准携带部分。
CREATE TABLE m_catalog_item (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  item_id TEXT NOT NULL CHECK (length(item_id) BETWEEN 1 AND 96 AND instr(item_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'soul', 'skill', 'mcp', 'legacy_knowledge', 'site')),
  source_id TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 96 AND instr(source_id, char(0))=0),
  source_ver INTEGER NOT NULL CHECK (source_ver>0),
  offer TEXT NOT NULL CHECK (length(offer) BETWEEN 1 AND 96 AND instr(offer, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('offered', 'blocked', 'withdrawn')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, item_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, offer) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_catalog_item_01 UNIQUE (tenant_id, team_id, item_id, kind)
) STRICT;
CREATE INDEX ix_catalog_item_02 ON m_catalog_item (tenant_id, team_id, kind, state, created_ms);
CREATE INDEX ix_catalog_item_03 ON m_catalog_item (tenant_id, team_id, offer);

-- 06 · 一次从来源团队到接收团队的授权交付。受控引用与独立副本撤销责任不同。
CREATE TABLE m_transfer (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  transfer_id TEXT NOT NULL CHECK (length(transfer_id) BETWEEN 1 AND 96 AND instr(transfer_id, char(0))=0),
  item_id TEXT NOT NULL CHECK (length(item_id) BETWEEN 1 AND 96 AND instr(item_id, char(0))=0),
  recipient_team TEXT NOT NULL CHECK (length(recipient_team) BETWEEN 1 AND 96 AND instr(recipient_team, char(0))=0),
  recipient_member TEXT NOT NULL CHECK (length(recipient_member) BETWEEN 1 AND 96 AND instr(recipient_member, char(0))=0),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 96 AND instr(command_id, char(0))=0),
  mode TEXT NOT NULL CHECK (mode IN ('reference', 'copy', 'instructions')),
  review_id TEXT CHECK (length(review_id) BETWEEN 1 AND 96 AND instr(review_id, char(0))=0),
  target_id TEXT CHECK (length(target_id) BETWEEN 1 AND 96 AND instr(target_id, char(0))=0),
  receipt_ref TEXT CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND length(CAST(receipt_ref AS BLOB))<=512 AND instr(receipt_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('requested', 'approved', 'delivered', 'rejected', 'revoked', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, transfer_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, item_id) REFERENCES m_catalog_item (tenant_id, team_id, item_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recipient_team) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recipient_team, recipient_member) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, review_id) REFERENCES m_review_request (tenant_id, team_id, review_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'delivered' OR receipt_ref IS NOT NULL),
  CONSTRAINT uq_transfer_01 UNIQUE (tenant_id, team_id, item_id, recipient_team, command_id)
) STRICT;
CREATE INDEX ix_transfer_02 ON m_transfer (tenant_id, recipient_team, state);
CREATE INDEX ix_transfer_03 ON m_transfer (tenant_id, recipient_team, recipient_member);
CREATE INDEX ix_transfer_04 ON m_transfer (tenant_id, team_id, review_id);

-- 07 · 一个连续的业务对话及入口版本。对话可含多项独立提问，登录退出不结束业务。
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
CREATE INDEX ix_conversation_02 ON m_conversation (tenant_id, team_id, owner_id, state, pinned, sort_order, changed_ms);
CREATE INDEX ix_conversation_03 ON m_conversation (tenant_id, team_id, agent_id, agent_ver);
CREATE INDEX ix_conversation_04 ON m_conversation (tenant_id, team_id, title_id);
CREATE TRIGGER guard_conversation_update BEFORE UPDATE ON m_conversation FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.session_id IS NOT NEW.session_id OR OLD.owner_id IS NOT NEW.owner_id OR OLD.channel IS NOT NEW.channel OR OLD.agent_id IS NOT NEW.agent_id OR OLD.agent_ver IS NOT NEW.agent_ver OR OLD.binding_hash IS NOT NEW.binding_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_conversation'); END;

-- 07 · 会话中入口或一个本地协作路径的完整绑定。A 与 B 可各用不同的沙箱和引擎。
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
CREATE UNIQUE INDEX uq_session_binding_01 ON m_session_binding (tenant_id, team_id, session_id) WHERE parent_path IS NULL;
CREATE UNIQUE INDEX uq_session_binding_02 ON m_session_binding (tenant_id, team_id, session_id, parent_path, link_id) WHERE parent_path IS NOT NULL;
CREATE INDEX ix_session_binding_04 ON m_session_binding (tenant_id, team_id, agent_id, agent_ver, environment_id, env_ver, suite_id, suite_ver);
CREATE TRIGGER guard_session_binding_update BEFORE UPDATE ON m_session_binding FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_session_binding'); END;

-- 07 · 一次正式提问、直接调用或入站委托形成的任务。同任务可有多次尝试，对话可继续提问。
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
CREATE UNIQUE INDEX uq_job_02 ON m_job (tenant_id, team_id, session_id) WHERE closed_ms IS NULL;
CREATE INDEX ix_job_04 ON m_job (tenant_id, team_id, agent_id, created_ms);
CREATE INDEX ix_job_05 ON m_job (tenant_id, team_id, context_set);
CREATE TRIGGER guard_job_update BEFORE UPDATE ON m_job FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.job_id IS NOT NEW.job_id OR OLD.session_id IS NOT NEW.session_id OR OLD.round_no IS NOT NEW.round_no OR OLD.entry_path IS NOT NEW.entry_path OR OLD.agent_id IS NOT NEW.agent_id OR OLD.agent_ver IS NOT NEW.agent_ver)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_job'); END;

-- 07 · 平台一次正式提交的持久回查记录。离线重试早于或晚于缓存失效均要返回原号。
CREATE TABLE m_submission (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  channel TEXT NOT NULL CHECK (length(channel) BETWEEN 1 AND 64 AND instr(channel, char(0))=0),
  submission_id TEXT NOT NULL CHECK (length(submission_id) BETWEEN 1 AND 128 AND instr(submission_id, char(0))=0),
  platform_seq INTEGER NOT NULL DEFAULT 0 CHECK (platform_seq>=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  contract_ver TEXT NOT NULL CHECK (length(contract_ver) BETWEEN 1 AND 64 AND instr(contract_ver, char(0))=0),
  request_body TEXT NOT NULL CHECK (length(request_body) BETWEEN 1 AND 96 AND instr(request_body, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, channel, submission_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, request_body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (platform_seq=0),
  CONSTRAINT uq_submission_01 UNIQUE (tenant_id, team_id, job_id)
) STRICT;
CREATE INDEX ix_submission_02 ON m_submission (tenant_id, team_id, session_id, created_ms);
CREATE INDEX ix_submission_03 ON m_submission (tenant_id, team_id, request_body);
CREATE TRIGGER guard_submission_update BEFORE UPDATE ON m_submission FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_submission'); END;

-- 07 · 一个授权的入站 A2A 消息及回读的外部结果。外部上下文与本地父运行没有从属关系。
CREATE TABLE m_inbound_message (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  connection_id TEXT NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER NOT NULL CHECK (conn_rev>0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  message_id TEXT NOT NULL CHECK (length(message_id) BETWEEN 1 AND 192 AND length(CAST(message_id AS BLOB))<=512 AND instr(message_id, char(0))=0),
  context_id TEXT CHECK (length(context_id) BETWEEN 1 AND 192 AND length(CAST(context_id AS BLOB))<=512 AND instr(context_id, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  public_task TEXT NOT NULL CHECK (length(public_task) BETWEEN 1 AND 192 AND length(CAST(public_task AS BLOB))<=512 AND instr(public_task, char(0))=0),
  terminal_ref TEXT CHECK (length(terminal_ref) BETWEEN 1 AND 256 AND length(CAST(terminal_ref AS BLOB))<=512 AND instr(terminal_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, connection_id, agent_id, message_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_inbound_message_01 UNIQUE (tenant_id, team_id, public_task),
  CONSTRAINT uq_inbound_message_02 UNIQUE (tenant_id, team_id, job_id)
) STRICT;
CREATE INDEX ix_inbound_message_03 ON m_inbound_message (tenant_id, team_id, agent_id, agent_ver);
CREATE INDEX ix_inbound_message_04 ON m_inbound_message (tenant_id, connection_id, conn_rev);
CREATE TRIGGER guard_inbound_message_update BEFORE UPDATE ON m_inbound_message FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.actor IS NOT NEW.actor OR OLD.connection_id IS NOT NEW.connection_id OR OLD.agent_id IS NOT NEW.agent_id OR OLD.message_id IS NOT NEW.message_id OR OLD.conn_rev IS NOT NEW.conn_rev OR OLD.agent_ver IS NOT NEW.agent_ver OR OLD.context_id IS NOT NEW.context_id OR OLD.request_hash IS NOT NEW.request_hash OR OLD.job_id IS NOT NEW.job_id OR OLD.public_task IS NOT NEW.public_task OR (OLD.terminal_ref IS NOT NULL AND OLD.terminal_ref IS NOT NEW.terminal_ref))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_inbound_message'); END;

-- 07 · 任务的一次可领取尝试及状态投影。排队、待审、续办和结案不总有运行。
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
  PRIMARY KEY (tenant_id, team_id, job_id, attempt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (successor IS NULL OR (successor=attempt+1 AND finished_ms IS NOT NULL)),
  CHECK (state NOT IN ('done','error','cancelled','rejected') OR finished_ms IS NOT NULL)
) STRICT;
CREATE INDEX ix_job_attempt_01 ON m_job_attempt (tenant_id, team_id, state, due_ms, job_id);
CREATE INDEX ix_job_attempt_02 ON m_job_attempt (state, due_ms, tenant_id, team_id);

-- 07 · 一次任务持有权的代次记录。失联接管需要保留旧意图的签发归属。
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
CREATE UNIQUE INDEX uq_job_lease_01 ON m_job_lease (tenant_id, team_id, job_id) WHERE ended_ms IS NULL;
CREATE INDEX ix_job_lease_03 ON m_job_lease (tenant_id, team_id, expires_ms, job_id) WHERE ended_ms IS NULL;
CREATE TRIGGER guard_job_lease_update BEFORE UPDATE ON m_job_lease FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.lease_id IS NOT NEW.lease_id OR OLD.holder_id IS NOT NEW.holder_id OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS NOT NEW.ended_ms))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_job_lease'); END;

-- 07 · 某任务内稳定步骤的第几次独立业务意图。跨尝试保存已办进度及同文新意图。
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
  CHECK (state<>'confirmed' OR proof_ref IS NOT NULL)
) STRICT;
CREATE INDEX ix_task_step_01 ON m_task_step (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_task_step_02 ON m_task_step (tenant_id, team_id, result_id);
CREATE TRIGGER guard_task_step_update BEFORE UPDATE ON m_task_step FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.job_id IS NOT NEW.job_id OR OLD.step_id IS NOT NEW.step_id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.kind IS NOT NEW.kind OR OLD.request_hash IS NOT NEW.request_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_task_step'); END;

-- 07 · 一次尝试内一个真实等待及其清单版本。同一委托可先补件再审批。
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
CREATE UNIQUE INDEX uq_job_wait_03 ON m_job_wait (tenant_id, team_id, job_id, next_attempt) WHERE next_attempt IS NOT NULL;
CREATE INDEX ix_job_wait_04 ON m_job_wait (tenant_id, team_id, actor, state, changed_ms);
CREATE INDEX ix_job_wait_05 ON m_job_wait (tenant_id, team_id, required_set);
CREATE TRIGGER guard_job_wait_update BEFORE UPDATE ON m_job_wait FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.wait_id IS NOT NEW.wait_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.reason IS NOT NEW.reason OR OLD.actor IS NOT NEW.actor OR OLD.auth_rev IS NOT NEW.auth_rev OR OLD.manifest_hash IS NOT NEW.manifest_hash OR OLD.required_set IS NOT NEW.required_set OR (OLD.next_attempt IS NOT NULL AND OLD.next_attempt IS NOT NEW.next_attempt))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_job_wait'); END;

-- 07 · 某次送审的一道环节及一次决定。相同内容和相同人再次送审也需新编号。
CREATE TABLE m_approval_request (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  approval_id TEXT NOT NULL CHECK (length(approval_id) BETWEEN 1 AND 96 AND instr(approval_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  wait_id TEXT CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  step_id TEXT CHECK (length(step_id) BETWEEN 1 AND 96 AND instr(step_id, char(0))=0),
  ordinal INTEGER CHECK (ordinal>0),
  stage_no INTEGER NOT NULL CHECK (stage_no>0),
  applicant TEXT NOT NULL CHECK (length(applicant) BETWEEN 1 AND 96 AND instr(applicant, char(0))=0),
  assignee TEXT NOT NULL CHECK (length(assignee) BETWEEN 1 AND 96 AND instr(assignee, char(0))=0),
  basis_hash TEXT NOT NULL CHECK (length(basis_hash)=64 AND basis_hash NOT GLOB '*[^0-9a-f]*'),
  basis TEXT NOT NULL CHECK (length(basis) BETWEEN 1 AND 96 AND instr(basis, char(0))=0),
  opened_ms INTEGER NOT NULL CHECK (opened_ms>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'reassigned', 'expired', 'cancelled', 'invalid')),
  decided_ms INTEGER CHECK (decided_ms>=0),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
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
) STRICT;
CREATE INDEX ix_approval_request_02 ON m_approval_request (tenant_id, team_id, assignee, state, expires_ms);
CREATE INDEX ix_approval_request_03 ON m_approval_request (tenant_id, team_id, job_id, attempt, stage_no);
CREATE INDEX ix_approval_request_04 ON m_approval_request (tenant_id, team_id, applicant);
CREATE INDEX ix_approval_request_05 ON m_approval_request (tenant_id, team_id, basis);
CREATE TRIGGER guard_approval_request_update BEFORE UPDATE ON m_approval_request FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.approval_id IS NOT NEW.approval_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.wait_id IS NOT NEW.wait_id OR OLD.step_id IS NOT NEW.step_id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.stage_no IS NOT NEW.stage_no OR OLD.applicant IS NOT NEW.applicant OR OLD.assignee IS NOT NEW.assignee OR OLD.basis_hash IS NOT NEW.basis_hash OR OLD.basis IS NOT NEW.basis OR OLD.opened_ms IS NOT NEW.opened_ms OR OLD.expires_ms IS NOT NEW.expires_ms)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_approval_request'); END;

-- 07 · 一次停止、重试、重建、批准或补料命令的确定处理结果。页面重试与新的办理动作必须区分。
CREATE TABLE m_task_command (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 96 AND instr(command_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  action TEXT NOT NULL CHECK (action IN ('approve', 'reject', 'retry', 'resume', 'rebuild', 'cancel', 'supply', 'stop')),
  wait_id TEXT CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  approval_id TEXT CHECK (length(approval_id) BETWEEN 1 AND 96 AND instr(approval_id, char(0))=0),
  expected_rev INTEGER NOT NULL CHECK (expected_rev>0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  result_ref TEXT NOT NULL CHECK (length(result_ref) BETWEEN 1 AND 256 AND length(CAST(result_ref AS BLOB))<=512 AND instr(result_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, command_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, approval_id) REFERENCES m_approval_request (tenant_id, team_id, job_id, approval_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (action NOT IN ('approve','reject') OR approval_id IS NOT NULL)
) STRICT;
CREATE INDEX ix_task_command_01 ON m_task_command (tenant_id, team_id, job_id, attempt, created_ms);
CREATE TRIGGER guard_task_command_update BEFORE UPDATE ON m_task_command FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_task_command'); END;

-- 07 · 一次真正结束尝试的唯一最终决定。未领取取消和已运行收尾证据不同。
CREATE TABLE m_attempt_decision (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  result TEXT NOT NULL CHECK (result IN ('done', 'error', 'cancelled', 'rejected')),
  path_kind TEXT NOT NULL CHECK (path_kind IN ('unclaimed', 'executed')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  final_seq INTEGER NOT NULL CHECK (final_seq>0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (path_kind<>'unclaimed' OR result<>'done')
) STRICT;
CREATE INDEX ix_attempt_decision_01 ON m_attempt_decision (tenant_id, team_id, result, created_ms);
CREATE TRIGGER guard_attempt_decision_update BEFORE UPDATE ON m_attempt_decision FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_attempt_decision'); END;

-- 08 · 一个稳定步骤与序次对应的一笔委托。委托结果可跨越父运行的生命周期。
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
  PRIMARY KEY (tenant_id, team_id, delegation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, step_id, ordinal) REFERENCES m_task_step (tenant_id, team_id, job_id, step_id, ordinal) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, path_id) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='local' AND path_id IS NOT NULL AND connection_id IS NULL AND conn_rev IS NULL AND message_id IS NULL) OR (kind='remote' AND path_id IS NULL AND connection_id IS NOT NULL AND conn_rev IS NOT NULL AND message_id IS NOT NULL))),
  CONSTRAINT uq_delegation_01 UNIQUE (tenant_id, team_id, job_id, step_id, ordinal),
  CONSTRAINT uq_delegation_02 UNIQUE (tenant_id, team_id, job_id, delegation_id, path_id),
  CONSTRAINT uq_delegation_03 UNIQUE (tenant_id, team_id, session_id, delegation_id, path_id),
  CONSTRAINT uq_delegation_04 UNIQUE (tenant_id, team_id, job_id, delegation_id, kind)
) STRICT;
CREATE UNIQUE INDEX uq_delegation_05 ON m_delegation (tenant_id, team_id, connection_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX ix_delegation_06 ON m_delegation (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_delegation_07 ON m_delegation (tenant_id, connection_id, conn_rev);
CREATE TRIGGER guard_delegation_update BEFORE UPDATE ON m_delegation FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.delegation_id IS NOT NEW.delegation_id OR OLD.session_id IS NOT NEW.session_id OR OLD.job_id IS NOT NEW.job_id OR OLD.step_id IS NOT NEW.step_id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.kind IS NOT NEW.kind OR OLD.path_id IS NOT NEW.path_id OR OLD.connection_id IS NOT NEW.connection_id OR OLD.conn_rev IS NOT NEW.conn_rev OR OLD.message_id IS NOT NEW.message_id OR OLD.target_hash IS NOT NEW.target_hash OR OLD.payload_hash IS NOT NEW.payload_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_delegation'); END;

-- 08 · 一次根执行、团队内子执行或远端子执行。尝试、运行树与委托业务键各有基数。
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
CREATE UNIQUE INDEX uq_execution_run_01 ON m_execution_run (tenant_id, team_id, job_id, attempt) WHERE parent_run IS NULL;
CREATE UNIQUE INDEX uq_execution_run_06 ON m_execution_run (tenant_id, team_id, parent_run, delegation_id) WHERE parent_run IS NOT NULL;
CREATE UNIQUE INDEX uq_execution_run_07 ON m_execution_run (tenant_id, team_id, delegation_id) WHERE delegation_id IS NOT NULL AND resume_wait IS NULL;
CREATE UNIQUE INDEX uq_execution_run_08 ON m_execution_run (tenant_id, team_id, delegation_id, resume_wait) WHERE resume_wait IS NOT NULL;
CREATE INDEX ix_execution_run_09 ON m_execution_run (tenant_id, team_id, session_id, created_ms);
CREATE TRIGGER guard_execution_run_update BEFORE UPDATE ON m_execution_run FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.run_id IS NOT NEW.run_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.session_id IS NOT NEW.session_id OR OLD.parent_run IS NOT NEW.parent_run OR OLD.delegation_id IS NOT NEW.delegation_id OR OLD.resume_wait IS NOT NEW.resume_wait OR OLD.kind IS NOT NEW.kind OR OLD.path_id IS NOT NEW.path_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_execution_run'); END;

-- 08 · 一次受理、同步结果、远端查单或取消证明。受理不代表最终成功，迟到结果也要留下原归属。
CREATE TABLE m_delegation_receipt (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  delegation_id TEXT NOT NULL CHECK (length(delegation_id) BETWEEN 1 AND 96 AND instr(delegation_id, char(0))=0),
  receipt_id TEXT NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 192 AND length(CAST(receipt_id AS BLOB))<=512 AND instr(receipt_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  remote_task TEXT CHECK (length(remote_task) BETWEEN 1 AND 192 AND length(CAST(remote_task AS BLOB))<=512 AND instr(remote_task, char(0))=0),
  context_id TEXT CHECK (length(context_id) BETWEEN 1 AND 192 AND length(CAST(context_id AS BLOB))<=512 AND instr(context_id, char(0))=0),
  result_kind TEXT NOT NULL CHECK (result_kind IN ('accepted', 'result', 'rejected', 'cancelled', 'unknown')),
  body_hash TEXT NOT NULL CHECK (length(body_hash)=64 AND body_hash NOT GLOB '*[^0-9a-f]*'),
  result_id TEXT CHECK (length(result_id) BETWEEN 1 AND 96 AND instr(result_id, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, delegation_id, receipt_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, delegation_id) REFERENCES m_delegation (tenant_id, team_id, delegation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id, delegation_id) REFERENCES m_execution_run (tenant_id, team_id, run_id, delegation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, result_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_delegation_receipt_01 ON m_delegation_receipt (tenant_id, team_id, remote_task, created_ms);
CREATE INDEX ix_delegation_receipt_02 ON m_delegation_receipt (tenant_id, team_id, run_id, delegation_id);
CREATE INDEX ix_delegation_receipt_03 ON m_delegation_receipt (tenant_id, team_id, result_id);
CREATE TRIGGER guard_delegation_receipt_update BEFORE UPDATE ON m_delegation_receipt FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_delegation_receipt'); END;

-- 08 · 一次运行收尾前固定的原因、位置和原代次。接管人要核旧意图但不能伪造旧租约。
CREATE TABLE m_finish_intent (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  wait_id TEXT CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  reason TEXT NOT NULL CHECK (reason IN ('complete', 'approval', 'pause', 'cancel', 'reject', 'failure', 'revoke')),
  progress TEXT NOT NULL CHECK (length(progress) BETWEEN 1 AND 96 AND instr(progress, char(0))=0),
  save_state TEXT NOT NULL CHECK (save_state IN ('pending', 'committed', 'gap', 'unneeded')),
  save_ref TEXT CHECK (length(save_ref) BETWEEN 1 AND 256 AND length(CAST(save_ref AS BLOB))<=512 AND instr(save_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, run_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, attempt, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, progress) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (save_state='pending' OR save_ref IS NOT NULL)
) STRICT;
CREATE INDEX ix_finish_intent_01 ON m_finish_intent (tenant_id, team_id, save_state, changed_ms);
CREATE INDEX ix_finish_intent_02 ON m_finish_intent (tenant_id, team_id, job_id, attempt, run_id);
CREATE INDEX ix_finish_intent_03 ON m_finish_intent (tenant_id, team_id, progress);
CREATE TRIGGER guard_finish_intent_update BEFORE UPDATE ON m_finish_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.run_id IS NOT NEW.run_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.wait_id IS NOT NEW.wait_id OR OLD.reason IS NOT NEW.reason OR OLD.progress IS NOT NEW.progress)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_finish_intent'); END;

-- 09 · 一个可识别的执行节点。进程重启与资源身份不同步。
CREATE TABLE m_execution_node (
  node_id TEXT NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96 AND instr(node_id, char(0))=0),
  boot_epoch INTEGER NOT NULL CHECK (boot_epoch>0),
  protocol_ver TEXT NOT NULL CHECK (length(protocol_ver) BETWEEN 1 AND 64 AND instr(protocol_ver, char(0))=0),
  identity_ref TEXT NOT NULL CHECK (length(identity_ref) BETWEEN 1 AND 256 AND length(CAST(identity_ref AS BLOB))<=512 AND instr(identity_ref, char(0))=0),
  slots INTEGER NOT NULL CHECK (slots>=0),
  heartbeat_ms INTEGER NOT NULL CHECK (heartbeat_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('starting', 'ready', 'draining', 'offline')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (node_id)
) STRICT;
CREATE INDEX ix_execution_node_01 ON m_execution_node (state, heartbeat_ms);

-- 09 · 一份不含客户资料的预热池申请和责任。预热可能在任务前占用实际资源。
CREATE TABLE m_pool_item (
  pool_id TEXT NOT NULL CHECK (length(pool_id) BETWEEN 1 AND 96 AND instr(pool_id, char(0))=0),
  pool_request TEXT NOT NULL CHECK (length(pool_request) BETWEEN 1 AND 96 AND instr(pool_request, char(0))=0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  account_scope TEXT NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96 AND instr(account_scope, char(0))=0),
  region TEXT NOT NULL CHECK (length(region) BETWEEN 1 AND 64 AND instr(region, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  allocation_ref TEXT CHECK (length(allocation_ref) BETWEEN 1 AND 256 AND length(CAST(allocation_ref AS BLOB))<=512 AND instr(allocation_ref, char(0))=0),
  units INTEGER NOT NULL CHECK (units>0),
  state TEXT NOT NULL CHECK (state IN ('requested', 'ready', 'claimed', 'releasing', 'released', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (pool_id),
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_pool_item_01 UNIQUE (pool_request)
) STRICT;
CREATE INDEX ix_pool_item_02 ON m_pool_item (suite_id, suite_ver, state);

-- 09 · 一个提供方物理资源的跨团队唯一归属凭证。池转交和直接分配都需排除双占。
CREATE TABLE m_provider_resource (
  resource_key TEXT NOT NULL CHECK (length(resource_key) BETWEEN 1 AND 96 AND instr(resource_key, char(0))=0),
  purpose TEXT NOT NULL DEFAULT 'formal' CHECK (purpose IN ('formal', 'test')),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 64 AND instr(provider, char(0))=0),
  account_scope TEXT NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96 AND instr(account_scope, char(0))=0),
  region TEXT NOT NULL CHECK (length(region) BETWEEN 1 AND 64 AND instr(region, char(0))=0),
  provider_receipt TEXT NOT NULL CHECK (length(provider_receipt)=64 AND provider_receipt NOT GLOB '*[^0-9a-f]*'),
  provider_ref TEXT NOT NULL CHECK (length(provider_ref) BETWEEN 1 AND 256 AND length(CAST(provider_ref AS BLOB))<=512 AND instr(provider_ref, char(0))=0),
  pool_id TEXT CHECK (length(pool_id) BETWEEN 1 AND 96 AND instr(pool_id, char(0))=0),
  stopped_ref TEXT CHECK (length(stopped_ref) BETWEEN 1 AND 256 AND length(CAST(stopped_ref AS BLOB))<=512 AND instr(stopped_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (resource_key),
  FOREIGN KEY (pool_id) REFERENCES m_pool_item (pool_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_provider_resource_01 UNIQUE (resource_key, purpose),
  CONSTRAINT uq_provider_resource_02 UNIQUE (resource_key, purpose, provider, account_scope, region),
  CONSTRAINT uq_provider_resource_03 UNIQUE (resource_key, provider_receipt),
  CONSTRAINT uq_provider_resource_04 UNIQUE (provider, account_scope, region, provider_receipt)
) STRICT;
CREATE UNIQUE INDEX uq_provider_resource_05 ON m_provider_resource (pool_id) WHERE pool_id IS NOT NULL;
CREATE INDEX ix_provider_resource_06 ON m_provider_resource (pool_id);
CREATE TRIGGER guard_provider_resource_update BEFORE UPDATE ON m_provider_resource FOR EACH ROW
  WHEN (OLD.resource_key IS NOT NEW.resource_key OR OLD.purpose IS NOT NEW.purpose OR OLD.provider IS NOT NEW.provider OR OLD.account_scope IS NOT NEW.account_scope OR OLD.region IS NOT NEW.region OR OLD.provider_receipt IS NOT NEW.provider_receipt OR OLD.provider_ref IS NOT NEW.provider_ref OR OLD.pool_id IS NOT NEW.pool_id OR (OLD.stopped_ref IS NOT NULL AND OLD.stopped_ref IS NOT NEW.stopped_ref))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_provider_resource'); END;

-- 09 · 一个本地运行的不可转借逻辑实例。换实例要能追溯旧会话、任务和原绑定。
CREATE TABLE m_runtime_instance (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  kind TEXT NOT NULL DEFAULT 'local' CHECK (kind IN ('local', 'remote')),
  node_id TEXT NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96 AND instr(node_id, char(0))=0),
  boot_epoch INTEGER NOT NULL CHECK (boot_epoch>0),
  allocation_id TEXT NOT NULL CHECK (length(allocation_id)=64 AND allocation_id NOT GLOB '*[^0-9a-f]*'),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 64 AND instr(provider, char(0))=0),
  account_scope TEXT NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96 AND instr(account_scope, char(0))=0),
  region TEXT NOT NULL CHECK (length(region) BETWEEN 1 AND 64 AND instr(region, char(0))=0),
  pool_id TEXT CHECK (length(pool_id) BETWEEN 1 AND 96 AND instr(pool_id, char(0))=0),
  resource_key TEXT CHECK (length(resource_key) BETWEEN 1 AND 96 AND instr(resource_key, char(0))=0),
  purpose TEXT NOT NULL DEFAULT 'formal' CHECK (purpose IN ('formal', 'test')),
  binding_hash TEXT NOT NULL CHECK (length(binding_hash)=64 AND binding_hash NOT GLOB '*[^0-9a-f]*'),
  image_digest TEXT NOT NULL CHECK (length(image_digest)=64 AND image_digest NOT GLOB '*[^0-9a-f]*'),
  auth_ref TEXT CHECK (length(auth_ref) BETWEEN 1 AND 256 AND length(CAST(auth_ref AS BLOB))<=512 AND instr(auth_ref, char(0))=0),
  cleanup_due_ms INTEGER NOT NULL CHECK (cleanup_due_ms>=0),
  state TEXT NOT NULL DEFAULT 'creating' CHECK (state IN ('creating', 'active', 'finalizing', 'releasing', 'released', 'cleanup-pending', 'failed')),
  negative_ref TEXT CHECK (length(negative_ref) BETWEEN 1 AND 256 AND length(CAST(negative_ref AS BLOB))<=512 AND instr(negative_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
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
) STRICT;
CREATE UNIQUE INDEX uq_runtime_instance_03 ON m_runtime_instance (resource_key) WHERE resource_key IS NOT NULL;
CREATE UNIQUE INDEX uq_runtime_instance_04 ON m_runtime_instance (pool_id) WHERE pool_id IS NOT NULL;
CREATE INDEX ix_runtime_instance_07 ON m_runtime_instance (tenant_id, team_id, state, cleanup_due_ms);
CREATE INDEX ix_runtime_instance_08 ON m_runtime_instance (resource_key, purpose, provider, account_scope, region);
CREATE INDEX ix_runtime_instance_09 ON m_runtime_instance (node_id);
CREATE INDEX ix_runtime_instance_10 ON m_runtime_instance (pool_id);
CREATE TRIGGER guard_runtime_instance_update BEFORE UPDATE ON m_runtime_instance FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.run_id IS NOT NEW.run_id OR OLD.kind IS NOT NEW.kind OR OLD.allocation_id IS NOT NEW.allocation_id OR OLD.request_hash IS NOT NEW.request_hash OR OLD.provider IS NOT NEW.provider OR OLD.account_scope IS NOT NEW.account_scope OR OLD.region IS NOT NEW.region OR OLD.pool_id IS NOT NEW.pool_id OR OLD.purpose IS NOT NEW.purpose OR OLD.binding_hash IS NOT NEW.binding_hash OR (OLD.resource_key IS NOT NULL AND OLD.resource_key IS NOT NEW.resource_key))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_runtime_instance'); END;

-- 09 · 一次实例操作权的独立代次。子运行共享任务代次但不共享实例租约。
CREATE TABLE m_instance_lease (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  lease_id TEXT NOT NULL CHECK (length(lease_id) BETWEEN 1 AND 96 AND instr(lease_id, char(0))=0),
  holder_id TEXT NOT NULL CHECK (length(holder_id) BETWEEN 1 AND 96 AND instr(holder_id, char(0))=0),
  heartbeat_ms INTEGER NOT NULL CHECK (heartbeat_ms>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  ended_ms INTEGER CHECK (ended_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id, instance_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (expires_ms>heartbeat_ms),
  CHECK (ended_ms IS NULL OR ended_ms>=heartbeat_ms),
  CONSTRAINT uq_instance_lease_02 UNIQUE (tenant_id, team_id, lease_id)
) STRICT;
CREATE UNIQUE INDEX uq_instance_lease_01 ON m_instance_lease (tenant_id, team_id, instance_id) WHERE ended_ms IS NULL;
CREATE INDEX ix_instance_lease_03 ON m_instance_lease (tenant_id, team_id, expires_ms, instance_id) WHERE ended_ms IS NULL;
CREATE TRIGGER guard_instance_lease_update BEFORE UPDATE ON m_instance_lease FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.instance_epoch IS NOT NEW.instance_epoch OR OLD.lease_id IS NOT NEW.lease_id OR OLD.holder_id IS NOT NEW.holder_id OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS NOT NEW.ended_ms))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_instance_lease'); END;

-- 09 · 一次提供方创建、观察、终止或未分配证据。请求回包、查询与实际停止可能顺序颠倒。
CREATE TABLE m_resource_observation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  observation_id TEXT NOT NULL CHECK (length(observation_id) BETWEEN 1 AND 96 AND instr(observation_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 192 AND length(CAST(request_id AS BLOB))<=512 AND instr(request_id, char(0))=0),
  observed_ms INTEGER NOT NULL CHECK (observed_ms>=0),
  result TEXT NOT NULL CHECK (result IN ('assigned', 'unallocated', 'running', 'paused', 'terminated', 'not_found', 'multiple', 'unknown')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  body_hash TEXT NOT NULL CHECK (length(body_hash)=64 AND body_hash NOT GLOB '*[^0-9a-f]*'),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, observation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_resource_observation_01 UNIQUE (tenant_id, team_id, instance_id, request_id, body_hash)
) STRICT;
CREATE INDEX ix_resource_observation_02 ON m_resource_observation (tenant_id, team_id, instance_id, observed_ms);
CREATE TRIGGER guard_resource_observation_update BEFORE UPDATE ON m_resource_observation FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_resource_observation'); END;

-- 09 · 一份按原物理身份去重的清理责任。提供方终止、停写、挂载失效和本地清理可分别未决。
CREATE TABLE m_release_intent (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  provider_receipt TEXT NOT NULL CHECK (length(provider_receipt)=64 AND provider_receipt NOT GLOB '*[^0-9a-f]*'),
  resource_key TEXT NOT NULL CHECK (length(resource_key) BETWEEN 1 AND 96 AND instr(resource_key, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96 AND instr(request_id, char(0))=0),
  mounted INTEGER NOT NULL CHECK (mounted IN (0,1)),
  writer_stop_ref TEXT CHECK (length(writer_stop_ref) BETWEEN 1 AND 256 AND length(CAST(writer_stop_ref AS BLOB))<=512 AND instr(writer_stop_ref, char(0))=0),
  detach_ref TEXT CHECK (length(detach_ref) BETWEEN 1 AND 256 AND length(CAST(detach_ref AS BLOB))<=512 AND instr(detach_ref, char(0))=0),
  terminate_ref TEXT CHECK (length(terminate_ref) BETWEEN 1 AND 256 AND length(CAST(terminate_ref AS BLOB))<=512 AND instr(terminate_ref, char(0))=0),
  local_ref TEXT CHECK (length(local_ref) BETWEEN 1 AND 256 AND length(CAST(local_ref AS BLOB))<=512 AND instr(local_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('prepared', 'sent', 'unknown', 'proved')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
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
) STRICT;
CREATE INDEX ix_release_intent_03 ON m_release_intent (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_release_intent_04 ON m_release_intent (tenant_id, team_id, run_id);
CREATE INDEX ix_release_intent_05 ON m_release_intent (resource_key, provider_receipt);
CREATE TRIGGER guard_release_intent_update BEFORE UPDATE ON m_release_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.provider_receipt IS NOT NEW.provider_receipt OR OLD.resource_key IS NOT NEW.resource_key OR OLD.run_id IS NOT NEW.run_id OR OLD.instance_epoch IS NOT NEW.instance_epoch OR OLD.request_id IS NOT NEW.request_id OR OLD.mounted IS NOT NEW.mounted)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_release_intent'); END;

-- 09 · 一次执行端空闲探测的可验证快照。前台结束仍有后台任务或维护工作。
CREATE TABLE m_idle_observation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  probe_no INTEGER NOT NULL CHECK (probe_no>0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  boot_epoch INTEGER NOT NULL CHECK (boot_epoch>0),
  idle_key TEXT CHECK (length(idle_key) BETWEEN 1 AND 192 AND length(CAST(idle_key AS BLOB))<=512 AND instr(idle_key, char(0))=0),
  pending INTEGER CHECK (pending>=0),
  active_jobs INTEGER CHECK (active_jobs>=0),
  maintenance INTEGER CHECK (maintenance IN (0,1)),
  input_rev INTEGER NOT NULL CHECK (input_rev>0),
  status TEXT NOT NULL CHECK (status IN ('idle', 'busy', 'unknown')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id, probe_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (status<>'idle' OR (idle_key IS NOT NULL AND pending IS NOT NULL AND pending=0 AND active_jobs IS NOT NULL AND active_jobs=0 AND maintenance IS NOT NULL AND maintenance=0))
) STRICT;
CREATE INDEX ix_idle_observation_01 ON m_idle_observation (tenant_id, team_id, status, created_ms);
CREATE TRIGGER guard_idle_observation_update BEFORE UPDATE ON m_idle_observation FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_idle_observation'); END;

-- 09 · 一次限定空闲期的临时暂停保护和备份。执行端锁、提供方暂停和解除保护是不同结果。
CREATE TABLE m_pause_guard (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  guard_id TEXT NOT NULL CHECK (length(guard_id) BETWEEN 1 AND 96 AND instr(guard_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  probe_no INTEGER NOT NULL CHECK (probe_no>0),
  idle_key TEXT NOT NULL CHECK (length(idle_key) BETWEEN 1 AND 192 AND length(CAST(idle_key AS BLOB))<=512 AND instr(idle_key, char(0))=0),
  input_rev INTEGER NOT NULL CHECK (input_rev>0),
  binding_hash TEXT NOT NULL CHECK (length(binding_hash)=64 AND binding_hash NOT GLOB '*[^0-9a-f]*'),
  guard_ref TEXT CHECK (length(guard_ref) BETWEEN 1 AND 256 AND length(CAST(guard_ref AS BLOB))<=512 AND instr(guard_ref, char(0))=0),
  snapshot_ref TEXT CHECK (length(snapshot_ref) BETWEEN 1 AND 256 AND length(CAST(snapshot_ref AS BLOB))<=512 AND instr(snapshot_ref, char(0))=0),
  log_end INTEGER CHECK (log_end>=0),
  covered_end INTEGER CHECK (covered_end>=0),
  pause_request TEXT CHECK (length(pause_request) BETWEEN 1 AND 96 AND instr(pause_request, char(0))=0),
  provider_ref TEXT CHECK (length(provider_ref) BETWEEN 1 AND 256 AND length(CAST(provider_ref AS BLOB))<=512 AND instr(provider_ref, char(0))=0),
  release_ref TEXT CHECK (length(release_ref) BETWEEN 1 AND 256 AND length(CAST(release_ref AS BLOB))<=512 AND instr(release_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('preparing', 'guarded', 'requested', 'paused', 'unknown', 'releasing', 'closed')),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, guard_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, probe_no) REFERENCES m_idle_observation (tenant_id, team_id, instance_id, probe_no) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('requested','paused') OR (guard_ref IS NOT NULL AND snapshot_ref IS NOT NULL AND log_end IS NOT NULL AND covered_end IS NOT NULL AND covered_end=log_end AND pause_request IS NOT NULL)),
  CHECK (state<>'paused' OR provider_ref IS NOT NULL),
  CHECK (state<>'closed' OR release_ref IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX uq_pause_guard_01 ON m_pause_guard (tenant_id, team_id, instance_id) WHERE state<>'closed';
CREATE INDEX ix_pause_guard_02 ON m_pause_guard (tenant_id, team_id, state, due_ms);
CREATE INDEX ix_pause_guard_03 ON m_pause_guard (tenant_id, team_id, instance_id, probe_no);

-- 10 · 会话入口或原委托独享的持久工作区。实例寿命比工作文件和历史短。
CREATE TABLE m_workspace (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  path_id TEXT NOT NULL CHECK (length(path_id) BETWEEN 1 AND 96 AND instr(path_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  delegation_id TEXT CHECK (length(delegation_id) BETWEEN 1 AND 96 AND instr(delegation_id, char(0))=0),
  writer_epoch INTEGER NOT NULL DEFAULT 0 CHECK (writer_epoch>=0),
  retention_until INTEGER CHECK (retention_until>=0),
  state TEXT NOT NULL CHECK (state IN ('new', 'open', 'blocked', 'retiring', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, path_id) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, delegation_id, path_id) REFERENCES m_delegation (tenant_id, team_id, session_id, delegation_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((path_id='root' AND delegation_id IS NULL) OR (path_id<>'root' AND delegation_id IS NOT NULL)))
) STRICT;
CREATE UNIQUE INDEX uq_workspace_01 ON m_workspace (tenant_id, team_id, session_id) WHERE path_id='root';
CREATE UNIQUE INDEX uq_workspace_02 ON m_workspace (tenant_id, team_id, delegation_id) WHERE delegation_id IS NOT NULL;
CREATE INDEX ix_workspace_03 ON m_workspace (tenant_id, team_id, state, retention_until);
CREATE INDEX ix_workspace_04 ON m_workspace (tenant_id, team_id, session_id, delegation_id, path_id);
CREATE INDEX ix_workspace_05 ON m_workspace (tenant_id, team_id, owner_id);
CREATE TRIGGER guard_workspace_update BEFORE UPDATE ON m_workspace FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.session_id IS NOT NEW.session_id OR OLD.path_id IS NOT NEW.path_id OR OLD.owner_id IS NOT NEW.owner_id OR OLD.delegation_id IS NOT NEW.delegation_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_workspace'); END;

-- 10 · 一个实际可核验的卷、隔离副本、候选或快照。活动盘与不可变提交不能视为同一份字节。
CREATE TABLE m_storage_copy (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  copy_id TEXT NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96 AND instr(copy_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('volume', 'working', 'candidate', 'snapshot', 'native')),
  identity_hash TEXT NOT NULL CHECK (length(identity_hash)=64 AND identity_hash NOT GLOB '*[^0-9a-f]*'),
  location_ref TEXT NOT NULL CHECK (length(location_ref) BETWEEN 1 AND 256 AND length(CAST(location_ref AS BLOB))<=512 AND instr(location_ref, char(0))=0),
  size_bytes INTEGER NOT NULL CHECK (size_bytes>=0),
  immutable INTEGER NOT NULL CHECK (immutable IN (0,1)),
  digest TEXT CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  delete_ref TEXT CHECK (length(delete_ref) BETWEEN 1 AND 256 AND length(CAST(delete_ref AS BLOB))<=512 AND instr(delete_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'writing', 'ready', 'quarantined', 'deleting', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, copy_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id) REFERENCES m_workspace (tenant_id, team_id, workspace_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'erased' OR delete_ref IS NOT NULL),
  CONSTRAINT uq_storage_copy_01 UNIQUE (identity_hash),
  CONSTRAINT uq_storage_copy_02 UNIQUE (tenant_id, team_id, workspace_id, copy_id)
) STRICT;
CREATE INDEX ix_storage_copy_03 ON m_storage_copy (tenant_id, team_id, workspace_id, state, changed_ms);

-- 10 · 一笔附卷创建或追加挂载的受控请求。创建可能成功但挂载未明。
CREATE TABLE m_mount_request (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  mount_id TEXT NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96 AND instr(mount_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  copy_id TEXT NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96 AND instr(copy_id, char(0))=0),
  source_ver INTEGER CHECK (source_ver>0),
  attach_mode TEXT NOT NULL CHECK (attach_mode IN ('create', 'attach')),
  access_mode TEXT NOT NULL CHECK (access_mode IN ('rw', 'ro')),
  path_ref TEXT NOT NULL CHECK (length(path_ref) BETWEEN 1 AND 256 AND length(CAST(path_ref AS BLOB))<=512 AND instr(path_ref, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('prepared', 'attached', 'unknown', 'invalidated', 'failed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, mount_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, copy_id) REFERENCES m_storage_copy (tenant_id, team_id, workspace_id, copy_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('attached','invalidated') OR proof_ref IS NOT NULL),
  CONSTRAINT uq_mount_request_01 UNIQUE (tenant_id, team_id, workspace_id, mount_id),
  CONSTRAINT uq_mount_request_02 UNIQUE (tenant_id, team_id, workspace_id, mount_id, instance_id),
  CONSTRAINT uq_mount_request_03 UNIQUE (tenant_id, team_id, instance_id, workspace_id)
) STRICT;
CREATE INDEX ix_mount_request_04 ON m_mount_request (tenant_id, team_id, state, changed_ms);
CREATE TRIGGER guard_mount_request_update BEFORE UPDATE ON m_mount_request FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.mount_id IS NOT NEW.mount_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.copy_id IS NOT NEW.copy_id OR OLD.source_ver IS NOT NEW.source_ver OR OLD.attach_mode IS NOT NEW.attach_mode OR OLD.access_mode IS NOT NEW.access_mode OR OLD.path_ref IS NOT NEW.path_ref OR OLD.request_hash IS NOT NEW.request_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_mount_request'); END;

-- 10 · 一份可被明确废止的工作区提交权。接管可只换一条租约仍要隔离旧写者。
CREATE TABLE m_writer_grant (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  writer_epoch INTEGER NOT NULL CHECK (writer_epoch>0),
  mount_id TEXT NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96 AND instr(mount_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  isolation TEXT NOT NULL CHECK (isolation IN ('exclusive', 'private_copy')),
  fence_ref TEXT CHECK (length(fence_ref) BETWEEN 1 AND 256 AND length(CAST(fence_ref AS BLOB))<=512 AND instr(fence_ref, char(0))=0),
  ended_ms INTEGER CHECK (ended_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'active', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id, writer_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, mount_id, instance_id) REFERENCES m_mount_request (tenant_id, team_id, workspace_id, mount_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR (fence_ref IS NOT NULL AND ended_ms IS NULL)),
  CHECK (((state='revoked' AND ended_ms IS NOT NULL) OR (state<>'revoked' AND ended_ms IS NULL)))
) STRICT;
CREATE UNIQUE INDEX uq_writer_grant_01 ON m_writer_grant (tenant_id, team_id, workspace_id) WHERE ended_ms IS NULL;
CREATE INDEX ix_writer_grant_02 ON m_writer_grant (tenant_id, team_id, instance_id, state);
CREATE INDEX ix_writer_grant_03 ON m_writer_grant (tenant_id, team_id, job_id, attempt, job_epoch);
CREATE TRIGGER guard_writer_grant_update BEFORE UPDATE ON m_writer_grant FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.writer_epoch IS NOT NEW.writer_epoch OR OLD.mount_id IS NOT NEW.mount_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.instance_id IS NOT NEW.instance_id OR OLD.instance_epoch IS NOT NEW.instance_epoch OR OLD.isolation IS NOT NEW.isolation OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS NOT NEW.ended_ms))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_writer_grant'); END;

-- 10 · 一份经回读核准并已提交的不可变恢复点。候选副本可能写到一半，不能当成已提交版本。
CREATE TABLE m_checkpoint (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER NOT NULL CHECK (checkpoint_ver>0),
  parent_ver INTEGER CHECK (parent_ver>0),
  copy_id TEXT NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96 AND instr(copy_id, char(0))=0),
  writer_epoch INTEGER NOT NULL CHECK (writer_epoch>0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  auth_rev INTEGER NOT NULL CHECK (auth_rev>0),
  format_ver TEXT NOT NULL CHECK (length(format_ver) BETWEEN 1 AND 64 AND instr(format_ver, char(0))=0),
  history_kind TEXT NOT NULL CHECK (history_kind IN ('none', 'empty', 'prior', 'native', 'rebuilt')),
  native_ref TEXT CHECK (length(native_ref) BETWEEN 1 AND 256 AND length(CAST(native_ref AS BLOB))<=512 AND instr(native_ref, char(0))=0),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  manifest TEXT NOT NULL CHECK (length(manifest) BETWEEN 1 AND 96 AND instr(manifest, char(0))=0),
  commit_key TEXT NOT NULL CHECK (length(commit_key) BETWEEN 1 AND 96 AND instr(commit_key, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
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
) STRICT;
CREATE INDEX ix_checkpoint_03 ON m_checkpoint (tenant_id, team_id, run_id, created_ms);
CREATE INDEX ix_checkpoint_04 ON m_checkpoint (tenant_id, team_id, manifest);
CREATE TRIGGER guard_checkpoint_update BEFORE UPDATE ON m_checkpoint FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_checkpoint'); END;

-- 10 · 一个工作区当前核准的版本指针。历史版本和可用指针可独立封锁。
CREATE TABLE m_workspace_head (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER NOT NULL CHECK (checkpoint_ver>0),
  usable INTEGER NOT NULL DEFAULT 1 CHECK (usable IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

-- 10 · 本次等待某路径上的一份实际必需凭据。A、B 分别提交，可有结果无新生成。
CREATE TABLE m_wait_evidence (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  wait_id TEXT NOT NULL CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  path_id TEXT NOT NULL CHECK (length(path_id) BETWEEN 1 AND 96 AND instr(path_id, char(0))=0),
  item_no INTEGER NOT NULL CHECK (item_no>0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  delegation_id TEXT CHECK (length(delegation_id) BETWEEN 1 AND 96 AND instr(delegation_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('checkpoint', 'no_generation', 'result', 'operation', 'approval')),
  workspace_id TEXT CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER CHECK (checkpoint_ver>0),
  result_id TEXT CHECK (length(result_id) BETWEEN 1 AND 96 AND instr(result_id, char(0))=0),
  step_id TEXT CHECK (length(step_id) BETWEEN 1 AND 96 AND instr(step_id, char(0))=0),
  ordinal INTEGER CHECK (ordinal>0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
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
) STRICT;
CREATE INDEX ix_wait_evidence_01 ON m_wait_evidence (tenant_id, team_id, workspace_id, checkpoint_ver);
CREATE INDEX ix_wait_evidence_02 ON m_wait_evidence (tenant_id, team_id, job_id, step_id, ordinal);
CREATE INDEX ix_wait_evidence_03 ON m_wait_evidence (tenant_id, team_id, delegation_id);
CREATE INDEX ix_wait_evidence_04 ON m_wait_evidence (tenant_id, team_id, result_id);
CREATE TRIGGER guard_wait_evidence_update BEFORE UPDATE ON m_wait_evidence FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_wait_evidence'); END;

-- 10 · 一次挂载恢复、原生续接或经确认重建的核验结论。盘可读与模型实际获得获准历史是两件事。
CREATE TABLE m_restore_check (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  restore_id TEXT NOT NULL CHECK (length(restore_id) BETWEEN 1 AND 96 AND instr(restore_id, char(0))=0),
  mount_id TEXT NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96 AND instr(mount_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER CHECK (checkpoint_ver>0),
  purpose TEXT NOT NULL CHECK (purpose IN ('resume', 'next_question', 'rebuild', 'inspect')),
  auth_rev INTEGER NOT NULL CHECK (auth_rev>0),
  engine_pos TEXT CHECK (length(engine_pos) BETWEEN 1 AND 256 AND length(CAST(engine_pos AS BLOB))<=512 AND instr(engine_pos, char(0))=0),
  confirmation_ref TEXT CHECK (length(confirmation_ref) BETWEEN 1 AND 256 AND length(CAST(confirmation_ref AS BLOB))<=512 AND instr(confirmation_ref, char(0))=0),
  gateway_hash TEXT CHECK (length(gateway_hash)=64 AND gateway_hash NOT GLOB '*[^0-9a-f]*'),
  result TEXT NOT NULL CHECK (result IN ('pass', 'gap', 'denied', 'incompatible')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, restore_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, mount_id) REFERENCES m_mount_request (tenant_id, team_id, workspace_id, mount_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (purpose<>'rebuild' OR result<>'pass' OR confirmation_ref IS NOT NULL)
) STRICT;
CREATE INDEX ix_restore_check_01 ON m_restore_check (tenant_id, team_id, workspace_id, created_ms);
CREATE TRIGGER guard_restore_check_update BEFORE UPDATE ON m_restore_check FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_restore_check'); END;

-- 10 · 一个必要版本的一段有限保留责任。审批时间、保留期限和容量不同步。
CREATE TABLE m_workspace_hold (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER NOT NULL CHECK (checkpoint_ver>0),
  hold_id TEXT NOT NULL CHECK (length(hold_id) BETWEEN 1 AND 96 AND instr(hold_id, char(0))=0),
  wait_id TEXT CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  notify_ms INTEGER NOT NULL CHECK (notify_ms>=0),
  until_ms INTEGER NOT NULL CHECK (until_ms>=0),
  reserved_bytes INTEGER NOT NULL CHECK (reserved_bytes>=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('active', 'notified', 'released', 'blocked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id, checkpoint_ver, hold_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, wait_id) REFERENCES m_job_wait (tenant_id, team_id, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (notify_ms<=until_ms)
) STRICT;
CREATE INDEX ix_workspace_hold_01 ON m_workspace_hold (tenant_id, team_id, state, notify_ms);
CREATE INDEX ix_workspace_hold_02 ON m_workspace_hold (tenant_id, team_id, wait_id);

-- 11 · 一条经认证的日志谱系及当前确认位置。同名原生会话可在换进程后延续旧日志或开启新流。
CREATE TABLE m_source_stream (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  origin_run TEXT NOT NULL CHECK (length(origin_run) BETWEEN 1 AND 96 AND instr(origin_run, char(0))=0),
  source_code TEXT NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64 AND instr(source_code, char(0))=0),
  log_key TEXT NOT NULL CHECK (length(log_key)=64 AND log_key NOT GLOB '*[^0-9a-f]*'),
  generation INTEGER NOT NULL CHECK (generation>0),
  filter_ver TEXT NOT NULL CHECK (length(filter_ver) BETWEEN 1 AND 64 AND instr(filter_ver, char(0))=0),
  first_seq INTEGER NOT NULL CHECK (first_seq>=0),
  covered_seq INTEGER CHECK (covered_seq>=0),
  report_ack INTEGER CHECK (report_ack>=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'gapped', 'sealed', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id) REFERENCES m_conversation (tenant_id, team_id, session_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, origin_run) REFERENCES m_execution_run (tenant_id, team_id, session_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (covered_seq IS NULL OR covered_seq>=first_seq),
  CHECK (report_ack IS NULL OR (covered_seq IS NOT NULL AND report_ack>=first_seq AND report_ack<=covered_seq)),
  CONSTRAINT uq_source_stream_01 UNIQUE (tenant_id, team_id, session_id, source_code, stream_id),
  CONSTRAINT uq_source_stream_02 UNIQUE (tenant_id, team_id, session_id, stream_id),
  CONSTRAINT uq_source_stream_03 UNIQUE (tenant_id, team_id, session_id, source_code, log_key, generation)
) STRICT;
CREATE INDEX ix_source_stream_04 ON m_source_stream (tenant_id, team_id, state, changed_ms);
CREATE TRIGGER guard_source_stream_update BEFORE UPDATE ON m_source_stream FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.stream_id IS NOT NEW.stream_id OR OLD.session_id IS NOT NEW.session_id OR OLD.origin_run IS NOT NEW.origin_run OR OLD.source_code IS NOT NEW.source_code OR OLD.log_key IS NOT NEW.log_key OR OLD.generation IS NOT NEW.generation OR OLD.filter_ver IS NOT NEW.filter_ver OR OLD.first_seq IS NOT NEW.first_seq)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_source_stream'); END;

-- 11 · 某运行和可选实例对一条已核日志的读取授权。同一日志重挂可更换传输连接。
CREATE TABLE m_stream_attachment (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  source_code TEXT NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64 AND instr(source_code, char(0))=0),
  transport_epoch INTEGER NOT NULL CHECK (transport_epoch>0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  instance_id TEXT CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  instance_epoch INTEGER CHECK (instance_epoch>0),
  anchor_ref TEXT NOT NULL CHECK (length(anchor_ref) BETWEEN 1 AND 256 AND length(CAST(anchor_ref AS BLOB))<=512 AND instr(anchor_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, run_id, source_code, transport_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, run_id) REFERENCES m_execution_run (tenant_id, team_id, session_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, source_code, stream_id) REFERENCES m_source_stream (tenant_id, team_id, session_id, source_code, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, run_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((instance_id IS NULL AND instance_epoch IS NULL) OR (instance_id IS NOT NULL AND instance_epoch IS NOT NULL))),
  CONSTRAINT uq_stream_attachment_01 UNIQUE (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id)
) STRICT;
CREATE INDEX ix_stream_attachment_02 ON m_stream_attachment (tenant_id, team_id, session_id, source_code, stream_id);
CREATE INDEX ix_stream_attachment_03 ON m_stream_attachment (tenant_id, team_id, instance_id, run_id);
CREATE TRIGGER guard_stream_attachment_update BEFORE UPDATE ON m_stream_attachment FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_stream_attachment'); END;

-- 11 · 一条已入账的原始事件或一个被可靠证明过滤的位置。同一位置只允许一种解释，缺口由行缺失表示。
CREATE TABLE m_source_item (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  raw_seq INTEGER NOT NULL CHECK (raw_seq>=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  source_code TEXT NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64 AND instr(source_code, char(0))=0),
  transport_epoch INTEGER NOT NULL CHECK (transport_epoch>0),
  kind TEXT NOT NULL CHECK (kind IN ('event', 'filtered')),
  event_key TEXT CHECK (length(event_key) BETWEEN 1 AND 192 AND length(CAST(event_key AS BLOB))<=512 AND instr(event_key, char(0))=0),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 64 AND instr(event_type, char(0))=0),
  turn_no INTEGER CHECK (turn_no>=0),
  source_ms INTEGER NOT NULL CHECK (source_ms>=0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  body_id TEXT CHECK (length(body_id) BETWEEN 1 AND 96 AND instr(body_id, char(0))=0),
  filter_ref TEXT CHECK (length(filter_ref) BETWEEN 1 AND 256 AND length(CAST(filter_ref AS BLOB))<=512 AND instr(filter_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id, raw_seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id) REFERENCES m_stream_attachment (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='event' AND body_id IS NOT NULL AND filter_ref IS NULL) OR (kind='filtered' AND filter_ref IS NOT NULL AND body_id IS NULL AND event_key IS NULL))),
  CONSTRAINT uq_source_item_02 UNIQUE (tenant_id, team_id, stream_id, raw_seq, kind)
) STRICT;
CREATE UNIQUE INDEX uq_source_item_01 ON m_source_item (tenant_id, team_id, stream_id, event_key) WHERE event_key IS NOT NULL;
CREATE INDEX ix_source_item_03 ON m_source_item (tenant_id, team_id, run_id, source_ms);
CREATE INDEX ix_source_item_04 ON m_source_item (tenant_id, team_id, body_id);
CREATE TRIGGER guard_source_item_update BEFORE UPDATE ON m_source_item FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_source_item'); END;

-- 11 · 控制端对一次节点执行传输的连续确认。节点可以清理已确认回复，来源原始日志另计。
CREATE TABLE m_node_stream (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  node_stream_id TEXT NOT NULL CHECK (length(node_stream_id) BETWEEN 1 AND 96 AND instr(node_stream_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  node_id TEXT NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96 AND instr(node_id, char(0))=0),
  worker_key TEXT NOT NULL CHECK (length(worker_key) BETWEEN 1 AND 96 AND instr(worker_key, char(0))=0),
  connection_epoch INTEGER NOT NULL CHECK (connection_epoch>0),
  ack_seq INTEGER NOT NULL DEFAULT 0 CHECK (ack_seq>=0),
  highest_seq INTEGER NOT NULL DEFAULT 0 CHECK (highest_seq>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, node_stream_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (node_id) REFERENCES m_execution_node (node_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (ack_seq<=highest_seq),
  CONSTRAINT uq_node_stream_01 UNIQUE (tenant_id, team_id, node_id, worker_key, connection_epoch)
) STRICT;
CREATE INDEX ix_node_stream_02 ON m_node_stream (tenant_id, team_id, expires_ms, ack_seq);
CREATE INDEX ix_node_stream_03 ON m_node_stream (tenant_id, team_id, instance_id, instance_epoch);
CREATE INDEX ix_node_stream_04 ON m_node_stream (node_id);

-- 11 · 节点传输中一个已持久化的回复位置。乱序到达时要保留尚不能确认的记录。
CREATE TABLE m_node_receipt (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  node_stream_id TEXT NOT NULL CHECK (length(node_stream_id) BETWEEN 1 AND 96 AND instr(node_stream_id, char(0))=0),
  node_seq INTEGER NOT NULL CHECK (node_seq>0),
  payload_hash TEXT NOT NULL CHECK (length(payload_hash)=64 AND payload_hash NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, node_stream_id, node_seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, node_stream_id) REFERENCES m_node_stream (tenant_id, team_id, node_stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_node_receipt_01 ON m_node_receipt (tenant_id, team_id, created_ms);
CREATE TRIGGER guard_node_receipt_update BEFORE UPDATE ON m_node_receipt FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_node_receipt'); END;

-- 11 · 一个可供任务 SSE 补读的完整进度事件。同任务多次尝试沿用递增序列。
CREATE TABLE m_task_event (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  seq INTEGER NOT NULL CHECK (seq>0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 192 AND length(CAST(event_key AS BLOB))<=512 AND instr(event_key, char(0))=0),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 64 AND instr(event_type, char(0))=0),
  stream_id TEXT CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  raw_seq INTEGER CHECK (raw_seq>=0),
  detail TEXT NOT NULL CHECK (length(detail) BETWEEN 1 AND 96 AND instr(detail, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, raw_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, detail) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((stream_id IS NULL AND raw_seq IS NULL) OR (stream_id IS NOT NULL AND raw_seq IS NOT NULL))),
  CONSTRAINT uq_task_event_01 UNIQUE (tenant_id, team_id, job_id, event_key)
) STRICT;
CREATE INDEX ix_task_event_02 ON m_task_event (tenant_id, team_id, created_ms, job_id);
CREATE INDEX ix_task_event_03 ON m_task_event (tenant_id, team_id, stream_id, raw_seq);
CREATE INDEX ix_task_event_04 ON m_task_event (tenant_id, team_id, detail);
CREATE TRIGGER guard_task_event_update BEFORE UPDATE ON m_task_event FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_task_event'); END;

-- 11 · 一次尝试的已保存正文前缀与交付状态。正文偏移与任务事件并非同一条流。
CREATE TABLE m_answer_snapshot (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  body_id TEXT NOT NULL CHECK (length(body_id) BETWEEN 1 AND 96 AND instr(body_id, char(0))=0),
  utf16_end INTEGER NOT NULL CHECK (utf16_end>=0),
  prefix_hash TEXT NOT NULL CHECK (length(prefix_hash)=64 AND prefix_hash NOT GLOB '*[^0-9a-f]*'),
  updated_ms INTEGER NOT NULL CHECK (updated_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('partial', 'delivered', 'blocked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_answer_snapshot_01 ON m_answer_snapshot (tenant_id, team_id, state, updated_ms);
CREATE INDEX ix_answer_snapshot_02 ON m_answer_snapshot (tenant_id, team_id, body_id);

-- 11 · 一次平台向某个已授权执行通道的输入意图。正式受理、内部投递、引擎入队和办成都有独立凭证。
CREATE TABLE m_runtime_input (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  input_id TEXT NOT NULL CHECK (length(input_id) BETWEEN 1 AND 96 AND instr(input_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  input_kind TEXT NOT NULL CHECK (input_kind IN ('primary', 'supplement', 'followup')),
  intent_key TEXT NOT NULL CHECK (length(intent_key) BETWEEN 1 AND 96 AND instr(intent_key, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  input_body TEXT NOT NULL CHECK (length(input_body) BETWEEN 1 AND 96 AND instr(input_body, char(0))=0),
  legacy_seq INTEGER NOT NULL DEFAULT 0 CHECK (legacy_seq>=0),
  queue_state TEXT NOT NULL CHECK (queue_state IN ('prepared', 'sent', 'accepted', 'refused', 'unknown')),
  message_id TEXT CHECK (length(message_id) BETWEEN 1 AND 192 AND length(CAST(message_id AS BLOB))<=512 AND instr(message_id, char(0))=0),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, input_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, input_body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (legacy_seq=0),
  CHECK (queue_state<>'accepted' OR (message_id IS NOT NULL AND proof_ref IS NOT NULL)),
  CONSTRAINT uq_runtime_input_01 UNIQUE (tenant_id, team_id, job_id, actor, intent_key),
  CONSTRAINT uq_runtime_input_02 UNIQUE (tenant_id, team_id, job_id, input_id)
) STRICT;
CREATE UNIQUE INDEX uq_runtime_input_03 ON m_runtime_input (tenant_id, team_id, run_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX ix_runtime_input_04 ON m_runtime_input (tenant_id, team_id, job_id, queue_state, created_ms);
CREATE INDEX ix_runtime_input_05 ON m_runtime_input (tenant_id, team_id, actor);
CREATE INDEX ix_runtime_input_06 ON m_runtime_input (tenant_id, team_id, input_body);
CREATE TRIGGER guard_runtime_input_update BEFORE UPDATE ON m_runtime_input FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.input_id IS NOT NEW.input_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.run_id IS NOT NEW.run_id OR OLD.actor IS NOT NEW.actor OR OLD.input_kind IS NOT NEW.input_kind OR OLD.intent_key IS NOT NEW.intent_key OR OLD.request_hash IS NOT NEW.request_hash OR OLD.input_body IS NOT NEW.input_body OR (OLD.message_id IS NOT NULL AND OLD.message_id IS NOT NEW.message_id))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_runtime_input'); END;

-- 11 · 同一日志下的一轮引擎执行。一个引擎轮次可有多条输入与多帧输出。
CREATE TABLE m_runtime_turn (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  turn_no INTEGER NOT NULL CHECK (turn_no>=0),
  start_seq INTEGER CHECK (start_seq>=0),
  end_seq INTEGER CHECK (end_seq>=0),
  snapshot_id TEXT CHECK (length(snapshot_id) BETWEEN 1 AND 96 AND instr(snapshot_id, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('partial', 'ended', 'verified', 'gap')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id, turn_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id) REFERENCES m_source_stream (tenant_id, team_id, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, start_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, end_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, snapshot_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'verified' OR (start_seq IS NOT NULL AND end_seq IS NOT NULL AND start_seq<=end_seq))
) STRICT;
CREATE INDEX ix_runtime_turn_01 ON m_runtime_turn (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_runtime_turn_02 ON m_runtime_turn (tenant_id, team_id, snapshot_id);

-- 11 · 一个已证明属于指定轮次的输入。B 可排队到下一轮，也可与 A 合轮。
CREATE TABLE m_turn_input (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  turn_no INTEGER NOT NULL CHECK (turn_no>=0),
  input_id TEXT NOT NULL CHECK (length(input_id) BETWEEN 1 AND 96 AND instr(input_id, char(0))=0),
  message_seq INTEGER NOT NULL CHECK (message_seq>=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id, turn_no, input_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, turn_no) REFERENCES m_runtime_turn (tenant_id, team_id, stream_id, turn_no) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, input_id) REFERENCES m_runtime_input (tenant_id, team_id, input_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, message_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_turn_input_01 UNIQUE (tenant_id, team_id, input_id),
  CONSTRAINT uq_turn_input_02 UNIQUE (tenant_id, team_id, stream_id, message_seq)
) STRICT;
CREATE TRIGGER guard_turn_input_update BEFORE UPDATE ON m_turn_input FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_turn_input'); END;

-- 11 · 一条可分页查看的历史条目。展示顺序可包含多个平台输入以及后来补齐的事件。
CREATE TABLE m_history_item (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  history_no INTEGER NOT NULL CHECK (history_no>0),
  input_id TEXT CHECK (length(input_id) BETWEEN 1 AND 96 AND instr(input_id, char(0))=0),
  stream_id TEXT CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  raw_seq INTEGER CHECK (raw_seq>=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('submission', 'input', 'event', 'answer')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, session_id, history_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, input_id) REFERENCES m_runtime_input (tenant_id, team_id, job_id, input_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, stream_id) REFERENCES m_source_stream (tenant_id, team_id, session_id, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, raw_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='input' AND input_id IS NOT NULL AND stream_id IS NULL AND raw_seq IS NULL) OR (kind='event' AND input_id IS NULL AND stream_id IS NOT NULL AND raw_seq IS NOT NULL) OR (kind IN ('submission','answer') AND input_id IS NULL AND stream_id IS NULL AND raw_seq IS NULL)))
) STRICT;
CREATE UNIQUE INDEX uq_history_item_01 ON m_history_item (tenant_id, team_id, job_id) WHERE kind='submission';
CREATE UNIQUE INDEX uq_history_item_02 ON m_history_item (tenant_id, team_id, session_id, input_id) WHERE input_id IS NOT NULL;
CREATE UNIQUE INDEX uq_history_item_03 ON m_history_item (tenant_id, team_id, session_id, stream_id, raw_seq) WHERE stream_id IS NOT NULL;
CREATE INDEX ix_history_item_04 ON m_history_item (tenant_id, team_id, job_id, input_id);
CREATE INDEX ix_history_item_05 ON m_history_item (tenant_id, team_id, stream_id, raw_seq);
CREATE TRIGGER guard_history_item_update BEFORE UPDATE ON m_history_item FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_history_item'); END;

-- 11 · 本库提交后需要可靠传递的一份事件或动作意图。跨服务无法共用本地事务。
CREATE TABLE m_outbox (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  outbox_id TEXT NOT NULL CHECK (length(outbox_id) BETWEEN 1 AND 96 AND instr(outbox_id, char(0))=0),
  topic TEXT NOT NULL CHECK (length(topic) BETWEEN 1 AND 64 AND instr(topic, char(0))=0),
  aggregate_key TEXT NOT NULL CHECK (length(aggregate_key) BETWEEN 1 AND 192 AND length(CAST(aggregate_key AS BLOB))<=512 AND instr(aggregate_key, char(0))=0),
  version_no INTEGER NOT NULL CHECK (version_no>0),
  destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 64 AND instr(destination, char(0))=0),
  body_hash TEXT NOT NULL CHECK (length(body_hash)=64 AND body_hash NOT GLOB '*[^0-9a-f]*'),
  envelope TEXT NOT NULL CHECK (length(envelope) BETWEEN 1 AND 96 AND instr(envelope, char(0))=0),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  lock_until INTEGER CHECK (lock_until>=0),
  state TEXT NOT NULL CHECK (state IN ('ready', 'inflight', 'acked', 'unknown', 'quarantined')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, outbox_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, envelope) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_outbox_01 UNIQUE (tenant_id, team_id, topic, aggregate_key, version_no, destination)
) STRICT;
CREATE INDEX ix_outbox_02 ON m_outbox (state, due_ms, tenant_id, team_id);
CREATE INDEX ix_outbox_03 ON m_outbox (tenant_id, team_id, envelope);
CREATE TRIGGER guard_outbox_update BEFORE UPDATE ON m_outbox FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.outbox_id IS NOT NEW.outbox_id OR OLD.topic IS NOT NEW.topic OR OLD.aggregate_key IS NOT NEW.aggregate_key OR OLD.version_no IS NOT NEW.version_no OR OLD.destination IS NOT NEW.destination OR OLD.body_hash IS NOT NEW.body_hash OR OLD.envelope IS NOT NEW.envelope)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_outbox'); END;

-- 11 · 消费方对一份上游事件的事务内去重凭据。消息确认可晚于本地写入。
CREATE TABLE m_inbox_record (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  consumer TEXT NOT NULL CHECK (length(consumer) BETWEEN 1 AND 64 AND instr(consumer, char(0))=0),
  producer TEXT NOT NULL CHECK (length(producer) BETWEEN 1 AND 64 AND instr(producer, char(0))=0),
  outbox_id TEXT NOT NULL CHECK (length(outbox_id) BETWEEN 1 AND 96 AND instr(outbox_id, char(0))=0),
  body_hash TEXT NOT NULL CHECK (length(body_hash)=64 AND body_hash NOT GLOB '*[^0-9a-f]*'),
  effect_key TEXT NOT NULL CHECK (length(effect_key) BETWEEN 1 AND 192 AND length(CAST(effect_key AS BLOB))<=512 AND instr(effect_key, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, consumer, producer, outbox_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_inbox_record_01 ON m_inbox_record (tenant_id, team_id, effect_key, created_ms);
CREATE TRIGGER guard_inbox_record_update BEFORE UPDATE ON m_inbox_record FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_inbox_record'); END;

-- 12 · 一个数字员工工号及主管责任。岗位独立于真人登录和助手配置。
CREATE TABLE m_staff (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  kind TEXT NOT NULL DEFAULT 'staff' CHECK (kind IN ('member', 'staff', 'app', 'system')),
  employee_code TEXT NOT NULL CHECK (length(employee_code) BETWEEN 1 AND 64 AND instr(employee_code, char(0))=0),
  supervisor TEXT NOT NULL CHECK (length(supervisor) BETWEEN 1 AND 96 AND instr(supervisor, char(0))=0),
  profile TEXT NOT NULL CHECK (length(profile) BETWEEN 1 AND 96 AND instr(profile, char(0))=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('trial', 'active', 'paused')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, kind) REFERENCES m_principal (tenant_id, team_id, principal_id, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, supervisor) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, profile) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (kind='staff'),
  CONSTRAINT uq_staff_01 UNIQUE (tenant_id, team_id, employee_code)
) STRICT;
CREATE INDEX ix_staff_02 ON m_staff (tenant_id, team_id, supervisor, state);
CREATE INDEX ix_staff_03 ON m_staff (tenant_id, team_id, profile);
CREATE TRIGGER guard_staff_update BEFORE UPDATE ON m_staff FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.staff_id IS NOT NEW.staff_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_staff'); END;
CREATE TRIGGER guard_staff_delete BEFORE DELETE ON m_staff FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_staff'); END;

-- 12 · 岗位获准使用的一个确定助手版本。先建工号后授予多个能力。
CREATE TABLE m_staff_assignment (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  dependency_hash TEXT NOT NULL CHECK (length(dependency_hash)=64 AND dependency_hash NOT GLOB '*[^0-9a-f]*'),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  trial_ref TEXT CHECK (length(trial_ref) BETWEEN 1 AND 256 AND length(CAST(trial_ref AS BLOB))<=512 AND instr(trial_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('testing', 'active', 'blocked', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, agent_id, agent_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id) REFERENCES m_staff (tenant_id, team_id, staff_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR trial_ref IS NOT NULL)
) STRICT;
CREATE INDEX ix_staff_assignment_01 ON m_staff_assignment (tenant_id, team_id, agent_id, agent_ver, state);

-- 12 · 一个可多轮派工的员工事项。办理阶段与一次任务结果不一致。
CREATE TABLE m_staff_case (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  case_id TEXT NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96 AND instr(case_id, char(0))=0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  lane TEXT NOT NULL CHECK (lane IN ('position', 'personal', 'trial')),
  personal_owner TEXT CHECK (length(personal_owner) BETWEEN 1 AND 96 AND instr(personal_owner, char(0))=0),
  initiator TEXT NOT NULL CHECK (length(initiator) BETWEEN 1 AND 96 AND instr(initiator, char(0))=0),
  nonce TEXT NOT NULL CHECK (length(nonce) BETWEEN 1 AND 96 AND instr(nonce, char(0))=0),
  parent_case TEXT CHECK (length(parent_case) BETWEEN 1 AND 96 AND instr(parent_case, char(0))=0),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  alarm_ms INTEGER CHECK (alarm_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('offered', 'working', 'review', 'waiting', 'failed', 'human', 'closed', 'cancelled')),
  brief TEXT NOT NULL CHECK (length(brief) BETWEEN 1 AND 96 AND instr(brief, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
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
) STRICT;
CREATE INDEX ix_staff_case_03 ON m_staff_case (tenant_id, team_id, staff_id, state, alarm_ms);
CREATE INDEX ix_staff_case_04 ON m_staff_case (tenant_id, team_id, personal_owner);
CREATE INDEX ix_staff_case_05 ON m_staff_case (tenant_id, team_id, initiator);
CREATE INDEX ix_staff_case_06 ON m_staff_case (tenant_id, team_id, parent_case);
CREATE INDEX ix_staff_case_07 ON m_staff_case (tenant_id, team_id, brief);

-- 12 · 一次实际派工与独立正式任务的关联。同事项后续派工不等于原任务重试。
CREATE TABLE m_case_job (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  case_id TEXT NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96 AND instr(case_id, char(0))=0),
  round_no INTEGER NOT NULL CHECK (round_no>0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  cited_job TEXT CHECK (length(cited_job) BETWEEN 1 AND 96 AND instr(cited_job, char(0))=0),
  excerpt_chars INTEGER NOT NULL DEFAULT 0 CHECK (excerpt_chars>=0),
  selection TEXT NOT NULL CHECK (length(selection) BETWEEN 1 AND 96 AND instr(selection, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, case_id, round_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, case_id) REFERENCES m_staff_case (tenant_id, team_id, staff_id, case_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, agent_id, agent_ver) REFERENCES m_staff_assignment (tenant_id, team_id, staff_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, cited_job) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, selection) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (excerpt_chars<=1500 AND (cited_job IS NOT NULL OR excerpt_chars=0)),
  CONSTRAINT uq_case_job_01 UNIQUE (tenant_id, team_id, job_id)
) STRICT;
CREATE INDEX ix_case_job_02 ON m_case_job (tenant_id, team_id, staff_id, agent_id, agent_ver);
CREATE INDEX ix_case_job_03 ON m_case_job (tenant_id, team_id, cited_job);
CREATE INDEX ix_case_job_04 ON m_case_job (tenant_id, team_id, selection);
CREATE TRIGGER guard_case_job_update BEFORE UPDATE ON m_case_job FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_case_job'); END;

-- 12 · 一次接单、协办、交付核验、接管或重开。事项可反复进入人工复核。
CREATE TABLE m_case_action (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  case_id TEXT NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96 AND instr(case_id, char(0))=0),
  action_no INTEGER NOT NULL CHECK (action_no>0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  action TEXT NOT NULL CHECK (action IN ('accept', 'return', 'review', 'handoff', 'takeover', 'close', 'reopen', 'cancel')),
  result TEXT NOT NULL CHECK (result IN ('pass', 'fail', 'pending', 'na')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, case_id, action_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, case_id) REFERENCES m_staff_case (tenant_id, team_id, case_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_case_action_01 ON m_case_action (tenant_id, team_id, actor, created_ms);
CREATE TRIGGER guard_case_action_update BEFORE UPDATE ON m_case_action FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_case_action'); END;

-- 12 · 岗位或个人一条记忆的具体版本。私有记忆和岗位交接范围不同。
CREATE TABLE m_staff_memory (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  memory_id TEXT NOT NULL CHECK (length(memory_id) BETWEEN 1 AND 96 AND instr(memory_id, char(0))=0),
  memory_ver INTEGER NOT NULL CHECK (memory_ver>0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  private_owner TEXT CHECK (length(private_owner) BETWEEN 1 AND 96 AND instr(private_owner, char(0))=0),
  body_id TEXT NOT NULL CHECK (length(body_id) BETWEEN 1 AND 96 AND instr(body_id, char(0))=0),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  state TEXT NOT NULL CHECK (state IN ('current', 'replaced', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, memory_id, memory_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id) REFERENCES m_staff (tenant_id, team_id, staff_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, private_owner) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX uq_staff_memory_01 ON m_staff_memory (tenant_id, team_id, memory_id) WHERE state='current';
CREATE INDEX ix_staff_memory_02 ON m_staff_memory (tenant_id, team_id, staff_id, private_owner, state, pinned, changed_ms);
CREATE INDEX ix_staff_memory_03 ON m_staff_memory (tenant_id, team_id, private_owner);
CREATE INDEX ix_staff_memory_04 ON m_staff_memory (tenant_id, team_id, body_id);

-- 12 · 一条周期计划或入站业务事件规则。规则批准不代表每次触发都仍有资格。
CREATE TABLE m_staff_trigger (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('calendar', 'event')),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  spec TEXT NOT NULL CHECK (length(spec) BETWEEN 1 AND 96 AND instr(spec, char(0))=0),
  hours INTEGER NOT NULL CHECK (hours>0),
  next_due INTEGER CHECK (next_due>=0),
  state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, rule_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, agent_id, agent_ver) REFERENCES m_staff_assignment (tenant_id, team_id, staff_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (hours<=744 AND (kind<>'calendar' OR state<>'active' OR next_due IS NOT NULL))
) STRICT;
CREATE INDEX ix_staff_trigger_01 ON m_staff_trigger (tenant_id, team_id, state, next_due);
CREATE INDEX ix_staff_trigger_02 ON m_staff_trigger (tenant_id, team_id, spec);

-- 12 · 一个业务事件或一个计划槽位的受理回执。同号重投与新的不同业务必须区分。
CREATE TABLE m_trigger_receipt (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  event_id TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96 AND instr(event_id, char(0))=0),
  reference_id TEXT NOT NULL CHECK (length(reference_id) BETWEEN 1 AND 96 AND instr(reference_id, char(0))=0),
  case_id TEXT NOT NULL CHECK (length(case_id) BETWEEN 1 AND 96 AND instr(case_id, char(0))=0),
  receipt_ref TEXT NOT NULL CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND length(CAST(receipt_ref AS BLOB))<=512 AND instr(receipt_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, rule_id, event_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, rule_id) REFERENCES m_staff_trigger (tenant_id, team_id, staff_id, rule_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id, case_id) REFERENCES m_staff_case (tenant_id, team_id, staff_id, case_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_trigger_receipt_01 ON m_trigger_receipt (tenant_id, team_id, case_id, created_ms);
CREATE TRIGGER guard_trigger_receipt_update BEFORE UPDATE ON m_trigger_receipt FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_trigger_receipt'); END;

-- 13 · 一次可追溯的价格表发布。模型、远程工具与存储单位不同。
CREATE TABLE m_price_version (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  price_id TEXT NOT NULL CHECK (length(price_id) BETWEEN 1 AND 96 AND instr(price_id, char(0))=0),
  price_ver INTEGER NOT NULL CHECK (price_ver>0),
  subject_id TEXT NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96 AND instr(subject_id, char(0))=0),
  currency TEXT NOT NULL CHECK (length(currency) BETWEEN 1 AND 3 AND instr(currency, char(0))=0),
  rates TEXT NOT NULL CHECK (length(rates) BETWEEN 1 AND 96 AND instr(rates, char(0))=0),
  valid_from INTEGER NOT NULL CHECK (valid_from>=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, price_id, price_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, rates) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_price_version_01 ON m_price_version (tenant_id, team_id, subject_id, valid_from);
CREATE INDEX ix_price_version_02 ON m_price_version (tenant_id, team_id, rates);
CREATE TRIGGER guard_price_version_update BEFORE UPDATE ON m_price_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_price_version'); END;

-- 13 · 一个有版本的企业、团队或主体约束。同一请求必须同时满足不同层级和周期。
CREATE TABLE m_budget_rule (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  team_id TEXT CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('tenant', 'team', 'member', 'staff', 'agent', 'model', 'application')),
  subject_id TEXT NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96 AND instr(subject_id, char(0))=0),
  period TEXT NOT NULL CHECK (period IN ('minute', 'day', 'month', 'job', 'live')),
  timezone TEXT NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64 AND instr(timezone, char(0))=0),
  metric TEXT NOT NULL CHECK (length(metric) BETWEEN 1 AND 64 AND instr(metric, char(0))=0),
  unit_code TEXT NOT NULL CHECK (unit_code IN ('token', 'call', 'e8', 'slot', 'byte')),
  limit_value INTEGER NOT NULL CHECK (limit_value>=0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, rule_id, rule_rev),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (subject_kind='tenant' OR team_id IS NOT NULL)
) STRICT;
CREATE INDEX ix_budget_rule_01 ON m_budget_rule (tenant_id, subject_kind, subject_id, metric, rule_rev);
CREATE INDEX ix_budget_rule_02 ON m_budget_rule (tenant_id, team_id);
CREATE TRIGGER guard_budget_rule_update BEFORE UPDATE ON m_budget_rule FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_budget_rule'); END;

-- 13 · 一项规则在一个周期的已用与预留计数。并发核准需要可锁定余额。
CREATE TABLE m_budget_ledger (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  window_key TEXT NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND length(CAST(window_key AS BLOB))<=512 AND instr(window_key, char(0))=0),
  used_units INTEGER NOT NULL DEFAULT 0 CHECK (used_units>=0),
  reserved_units INTEGER NOT NULL DEFAULT 0 CHECK (reserved_units>=0),
  extra_units INTEGER NOT NULL DEFAULT 0 CHECK (extra_units>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, rule_id, rule_rev, window_key),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id, rule_rev) REFERENCES m_budget_rule (tenant_id, rule_id, rule_rev) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_budget_ledger_01 ON m_budget_ledger (tenant_id, window_key, changed_ms);

-- 13 · 一次有截止期的临时加额审批。临时额度只在批准周期有效。
CREATE TABLE m_budget_exception (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  change_id TEXT NOT NULL CHECK (length(change_id) BETWEEN 1 AND 96 AND instr(change_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  window_key TEXT NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND length(CAST(window_key AS BLOB))<=512 AND instr(window_key, char(0))=0),
  requester TEXT NOT NULL CHECK (length(requester) BETWEEN 1 AND 96 AND instr(requester, char(0))=0),
  reviewer TEXT CHECK (length(reviewer) BETWEEN 1 AND 96 AND instr(reviewer, char(0))=0),
  extra_units INTEGER NOT NULL CHECK (extra_units>0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'revoked')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, change_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id, rule_rev, window_key) REFERENCES m_budget_ledger (tenant_id, rule_id, rule_rev, window_key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requester) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, reviewer) REFERENCES m_member (tenant_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_budget_exception_01 ON m_budget_exception (tenant_id, state, expires_ms);
CREATE INDEX ix_budget_exception_02 ON m_budget_exception (tenant_id, rule_id, rule_rev, window_key);
CREATE INDEX ix_budget_exception_03 ON m_budget_exception (tenant_id, requester);
CREATE INDEX ix_budget_exception_04 ON m_budget_exception (tenant_id, reviewer);

-- 13 · 一个可独立归还的并发、节点、云占用或存储名额。节点释放不表示云已终止，卷销毁另有证据。
CREATE TABLE m_capacity_claim (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  claim_id TEXT NOT NULL CHECK (length(claim_id) BETWEEN 1 AND 96 AND instr(claim_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  dimension TEXT NOT NULL CHECK (dimension IN ('concurrency', 'node', 'provider', 'storage')),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  claim_no INTEGER NOT NULL CHECK (claim_no>0),
  units INTEGER NOT NULL CHECK (units>0),
  state TEXT NOT NULL CHECK (state IN ('held', 'used', 'unknown', 'released')),
  release_ref TEXT CHECK (length(release_ref) BETWEEN 1 AND 256 AND length(CAST(release_ref AS BLOB))<=512 AND instr(release_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, claim_id),
  FOREIGN KEY (tenant_id) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'released' OR release_ref IS NOT NULL),
  CONSTRAINT uq_capacity_claim_01 UNIQUE (tenant_id, team_id, dimension, target_key, claim_no)
) STRICT;
CREATE INDEX ix_capacity_claim_02 ON m_capacity_claim (tenant_id, dimension, state, team_id);

-- 13 · 岗位人工成本或时间的一版核准基准。节约时间需要独立于模型账单的依据。
CREATE TABLE m_cost_baseline (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  staff_id TEXT NOT NULL CHECK (length(staff_id) BETWEEN 1 AND 96 AND instr(staff_id, char(0))=0),
  baseline_ver INTEGER NOT NULL CHECK (baseline_ver>0),
  sample_from INTEGER NOT NULL CHECK (sample_from>=0),
  sample_to INTEGER NOT NULL CHECK (sample_to>=0),
  sample_count INTEGER NOT NULL CHECK (sample_count>0),
  duration_ms INTEGER NOT NULL CHECK (duration_ms>=0),
  reviewed_ms INTEGER NOT NULL CHECK (reviewed_ms>=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, staff_id, baseline_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, staff_id) REFERENCES m_staff (tenant_id, team_id, staff_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (sample_from<sample_to)
) STRICT;
CREATE TRIGGER guard_cost_baseline_update BEFORE UPDATE ON m_cost_baseline FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_cost_baseline'); END;

-- 13 · 一版消费、失败率或可用性告警规则。告警阈值与硬预算的解除条件不同。
CREATE TABLE m_alert_rule (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  subject_id TEXT NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96 AND instr(subject_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  spec TEXT NOT NULL CHECK (length(spec) BETWEEN 1 AND 96 AND instr(spec, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, rule_id, rule_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_alert_rule_01 ON m_alert_rule (tenant_id, team_id, subject_id, rule_rev);
CREATE INDEX ix_alert_rule_02 ON m_alert_rule (tenant_id, team_id, owner_id);
CREATE INDEX ix_alert_rule_03 ON m_alert_rule (tenant_id, team_id, spec);
CREATE TRIGGER guard_alert_rule_update BEFORE UPDATE ON m_alert_rule FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_alert_rule'); END;

-- 13 · 一段窗口触发的用量告警。告警需独立认领、转交和恢复证据。
CREATE TABLE m_usage_alert (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  alert_id TEXT NOT NULL CHECK (length(alert_id) BETWEEN 1 AND 96 AND instr(alert_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  window_key TEXT NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND length(CAST(window_key AS BLOB))<=512 AND instr(window_key, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'claimed', 'acknowledged', 'resolved')),
  evidence_ref TEXT NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 256 AND length(CAST(evidence_ref AS BLOB))<=512 AND instr(evidence_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, alert_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, rule_id, rule_rev) REFERENCES m_alert_rule (tenant_id, team_id, rule_id, rule_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_usage_alert_01 UNIQUE (tenant_id, team_id, rule_id, rule_rev, window_key)
) STRICT;
CREATE INDEX ix_usage_alert_02 ON m_usage_alert (tenant_id, team_id, owner_id, state, changed_ms);

-- 14 · 一份正式材料的特定不可变版。原件、抽取文本和工作区草稿有不同授予范围。
CREATE TABLE m_file_asset (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  asset_id TEXT NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96 AND instr(asset_id, char(0))=0),
  asset_ver INTEGER NOT NULL CHECK (asset_ver>0),
  uploader TEXT NOT NULL CHECK (length(uploader) BETWEEN 1 AND 96 AND instr(uploader, char(0))=0),
  name_ref TEXT NOT NULL CHECK (length(name_ref) BETWEEN 1 AND 256 AND length(CAST(name_ref AS BLOB))<=512 AND instr(name_ref, char(0))=0),
  media TEXT NOT NULL CHECK (length(media) BETWEEN 1 AND 128 AND instr(media, char(0))=0),
  size_bytes INTEGER NOT NULL CHECK (size_bytes>=0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  original_id TEXT CHECK (length(original_id) BETWEEN 1 AND 96 AND instr(original_id, char(0))=0),
  text_id TEXT CHECK (length(text_id) BETWEEN 1 AND 96 AND instr(text_id, char(0))=0),
  origin_hash TEXT NOT NULL CHECK (length(origin_hash)=64 AND origin_hash NOT GLOB '*[^0-9a-f]*'),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, asset_id, asset_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, uploader) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, original_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, text_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (original_id IS NOT NULL OR text_id IS NOT NULL)
) STRICT;
CREATE INDEX ix_file_asset_01 ON m_file_asset (tenant_id, team_id, uploader, origin_hash, digest);
CREATE INDEX ix_file_asset_02 ON m_file_asset (tenant_id, team_id, original_id);
CREATE INDEX ix_file_asset_03 ON m_file_asset (tenant_id, team_id, text_id);
CREATE TRIGGER guard_file_asset_update BEFORE UPDATE ON m_file_asset FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_file_asset'); END;

-- 14 · 某版材料在一个业务对象具体位置的使用和下载边界。同一原件可被不同用途引用。
CREATE TABLE m_file_use (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  use_id TEXT NOT NULL CHECK (length(use_id) BETWEEN 1 AND 96 AND instr(use_id, char(0))=0),
  asset_id TEXT NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96 AND instr(asset_id, char(0))=0),
  asset_ver INTEGER NOT NULL CHECK (asset_ver>0),
  kind TEXT NOT NULL CHECK (kind IN ('chat', 'skill', 'task', 'result', 'assessment', 'site', 'operation')),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96 AND instr(target_id, char(0))=0),
  slot_key TEXT NOT NULL CHECK (length(slot_key) BETWEEN 1 AND 192 AND length(CAST(slot_key AS BLOB))<=512 AND instr(slot_key, char(0))=0),
  policy_id TEXT NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96 AND instr(policy_id, char(0))=0),
  policy_rev INTEGER NOT NULL CHECK (policy_rev>0),
  state TEXT NOT NULL CHECK (state IN ('active', 'revoked', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, use_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, asset_id, asset_ver) REFERENCES m_file_asset (tenant_id, team_id, asset_id, asset_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy_id, policy_rev) REFERENCES m_access_policy (tenant_id, team_id, policy_id, policy_rev) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX uq_file_use_01 ON m_file_use (tenant_id, team_id, kind, target_id, slot_key) WHERE state='active';
CREATE INDEX ix_file_use_02 ON m_file_use (tenant_id, team_id, asset_id, asset_ver, state);
CREATE INDEX ix_file_use_03 ON m_file_use (tenant_id, team_id, policy_id, policy_rev);

-- 14 · 一次查询当时的来源、权限和交付结论。无权、无命中和外部故障必须可区分。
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
CREATE INDEX ix_knowledge_use_01 ON m_knowledge_use (tenant_id, team_id, run_id, purpose, created_ms);
CREATE INDEX ix_knowledge_use_02 ON m_knowledge_use (tenant_id, team_id, actor);
CREATE INDEX ix_knowledge_use_03 ON m_knowledge_use (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_knowledge_use_04 ON m_knowledge_use (backend, product, package_ver);
CREATE INDEX ix_knowledge_use_05 ON m_knowledge_use (tenant_id, binding_id);

-- 14 · 一次检索中一个获准的可追溯片段。直接接入不一定提供可读原文或版本。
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
CREATE INDEX ix_citation_01 ON m_citation (tenant_id, team_id, doc_id, doc_ver);
CREATE INDEX ix_citation_02 ON m_citation (tenant_id, doc_id, doc_ver);
CREATE INDEX ix_citation_03 ON m_citation (tenant_id, team_id, grant_id);
CREATE INDEX ix_citation_04 ON m_citation (tenant_id, team_id, excerpt_id);
CREATE TRIGGER guard_citation_update BEFORE UPDATE ON m_citation FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_citation'); END;

-- 14 · 一个来源版本对一份派生物的依赖边。摘要、草稿、审批预览、导出可能多跳引用。
CREATE TABLE m_lineage (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  source_kind TEXT NOT NULL CHECK (length(source_kind) BETWEEN 1 AND 64 AND instr(source_kind, char(0))=0),
  source_key TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND length(CAST(source_key AS BLOB))<=512 AND instr(source_key, char(0))=0),
  target_kind TEXT NOT NULL CHECK (length(target_kind) BETWEEN 1 AND 64 AND instr(target_kind, char(0))=0),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  policy_rev INTEGER NOT NULL CHECK (policy_rev>0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, source_kind, source_key, target_kind, target_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (source_kind<>target_kind OR source_key<>target_key)
) STRICT;
CREATE INDEX ix_lineage_01 ON m_lineage (tenant_id, team_id, target_kind, target_key);
CREATE TRIGGER guard_lineage_update BEFORE UPDATE ON m_lineage FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_lineage'); END;

-- 14 · 一份分批接收的专项准备单。准备期间尚无正式任务。
CREATE TABLE m_intake (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  intake_id TEXT NOT NULL CHECK (length(intake_id) BETWEEN 1 AND 96 AND instr(intake_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  agent_ver INTEGER NOT NULL CHECK (agent_ver>0),
  expected_count INTEGER NOT NULL DEFAULT 13 CHECK (expected_count>0),
  manifest_hash TEXT CHECK (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  job_id TEXT CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('collecting', 'frozen', 'submitted', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, intake_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id, agent_ver) REFERENCES m_agent_release (tenant_id, team_id, agent_id, agent_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'submitted' OR (job_id IS NOT NULL AND manifest_hash IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX uq_intake_01 ON m_intake (tenant_id, team_id, job_id) WHERE job_id IS NOT NULL;
CREATE INDEX ix_intake_02 ON m_intake (tenant_id, team_id, owner_id, state, changed_ms);
CREATE INDEX ix_intake_03 ON m_intake (tenant_id, team_id, agent_id, agent_ver);
CREATE INDEX ix_intake_04 ON m_intake (tenant_id, team_id, job_id);

-- 14 · 准备单某一原件位置的一版材料及核验结果。补件、替换与重新摘要只影响原行。
CREATE TABLE m_intake_line (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  intake_id TEXT NOT NULL CHECK (length(intake_id) BETWEEN 1 AND 96 AND instr(intake_id, char(0))=0),
  line_no INTEGER NOT NULL CHECK (line_no>0),
  line_rev INTEGER NOT NULL CHECK (line_rev>0),
  batch_no INTEGER NOT NULL CHECK (batch_no>0),
  batch_slot INTEGER NOT NULL CHECK (batch_slot>0),
  asset_id TEXT NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 96 AND instr(asset_id, char(0))=0),
  asset_ver INTEGER NOT NULL CHECK (asset_ver>0),
  source_ver_hash TEXT NOT NULL CHECK (length(source_ver_hash)=64 AND source_ver_hash NOT GLOB '*[^0-9a-f]*'),
  summary_id TEXT CHECK (length(summary_id) BETWEEN 1 AND 96 AND instr(summary_id, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('saved', 'ready', 'missing', 'blocked', 'replaced')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, intake_id, line_no, line_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, intake_id) REFERENCES m_intake (tenant_id, team_id, intake_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, asset_id, asset_ver) REFERENCES m_file_asset (tenant_id, team_id, asset_id, asset_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, summary_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (batch_slot<=12 AND (state<>'ready' OR summary_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX uq_intake_line_01 ON m_intake_line (tenant_id, team_id, intake_id, line_no) WHERE state<>'replaced';
CREATE UNIQUE INDEX uq_intake_line_02 ON m_intake_line (tenant_id, team_id, intake_id, source_ver_hash) WHERE state<>'replaced';
CREATE UNIQUE INDEX uq_intake_line_03 ON m_intake_line (tenant_id, team_id, intake_id, batch_no, batch_slot) WHERE state<>'replaced';
CREATE INDEX ix_intake_line_04 ON m_intake_line (tenant_id, team_id, asset_id, asset_ver);
CREATE INDEX ix_intake_line_05 ON m_intake_line (tenant_id, team_id, summary_id);

-- 14 · 一次对完整原件及摘要清单的明确确认。冻结提交与确认生成报表发生在不同时间。
CREATE TABLE m_intake_confirmation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  intake_id TEXT NOT NULL CHECK (length(intake_id) BETWEEN 1 AND 96 AND instr(intake_id, char(0))=0),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  confirmation_id TEXT NOT NULL CHECK (length(confirmation_id) BETWEEN 1 AND 96 AND instr(confirmation_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, intake_id, manifest_hash, confirmation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, intake_id) REFERENCES m_intake (tenant_id, team_id, intake_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_intake_confirmation_01 ON m_intake_confirmation (tenant_id, team_id, job_id, created_ms);
CREATE INDEX ix_intake_confirmation_02 ON m_intake_confirmation (tenant_id, team_id, actor);
CREATE TRIGGER guard_intake_confirmation_update BEFORE UPDATE ON m_intake_confirmation FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_intake_confirmation'); END;

-- 14 · 拟议中的一项私有网页资产。作者、草稿与多个空间发布地址的生命周期不同。
CREATE TABLE m_site (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  site_id TEXT NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96 AND instr(site_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  draft_ver INTEGER CHECK (draft_ver>0),
  state TEXT NOT NULL CHECK (state IN ('private', 'blocked', 'archived')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, site_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_site_01 ON m_site (tenant_id, team_id, owner_id, state, changed_ms);

-- 14 · 拟议中一份可重新编辑的网页包。源稿、素材和访问配置须按同版核验。
CREATE TABLE m_site_version (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  site_id TEXT NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96 AND instr(site_id, char(0))=0),
  site_ver INTEGER NOT NULL CHECK (site_ver>0),
  package_id TEXT NOT NULL CHECK (length(package_id) BETWEEN 1 AND 96 AND instr(package_id, char(0))=0),
  package_hash TEXT NOT NULL CHECK (length(package_hash)=64 AND package_hash NOT GLOB '*[^0-9a-f]*'),
  config_hash TEXT NOT NULL CHECK (length(config_hash)=64 AND config_hash NOT GLOB '*[^0-9a-f]*'),
  manifest TEXT NOT NULL CHECK (length(manifest) BETWEEN 1 AND 96 AND instr(manifest, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, site_id, site_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, site_id) REFERENCES m_site (tenant_id, team_id, site_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, package_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, manifest) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_site_version_01 ON m_site_version (tenant_id, team_id, package_hash, config_hash);
CREATE INDEX ix_site_version_02 ON m_site_version (tenant_id, team_id, package_id);
CREATE INDEX ix_site_version_03 ON m_site_version (tenant_id, team_id, manifest);
CREATE TRIGGER guard_site_version_update BEFORE UPDATE ON m_site_version FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_site_version'); END;

-- 14 · 拟议中的一次人工或云端编辑和预览。预览、应用、保存和发布可独立中断。
CREATE TABLE m_site_edit (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  edit_id TEXT NOT NULL CHECK (length(edit_id) BETWEEN 1 AND 96 AND instr(edit_id, char(0))=0),
  site_id TEXT NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96 AND instr(site_id, char(0))=0),
  base_ver INTEGER NOT NULL CHECK (base_ver>0),
  job_id TEXT CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  preview_hash TEXT CHECK (length(preview_hash)=64 AND preview_hash NOT GLOB '*[^0-9a-f]*'),
  config_hash TEXT NOT NULL CHECK (length(config_hash)=64 AND config_hash NOT GLOB '*[^0-9a-f]*'),
  draft_ref TEXT CHECK (length(draft_ref) BETWEEN 1 AND 256 AND length(CAST(draft_ref AS BLOB))<=512 AND instr(draft_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('editing', 'preview', 'applied', 'saved', 'conflict', 'discarded')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, edit_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, site_id, base_ver) REFERENCES m_site_version (tenant_id, team_id, site_id, site_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id) REFERENCES m_job (tenant_id, team_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_site_edit_01 ON m_site_edit (tenant_id, team_id, site_id, state, changed_ms);
CREATE INDEX ix_site_edit_02 ON m_site_edit (tenant_id, team_id, job_id);

-- 14 · 拟议中一个固定受众入口的一次选版。多个空间和匿名样张可独立启停。
CREATE TABLE m_site_publication (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  publication_id TEXT NOT NULL CHECK (length(publication_id) BETWEEN 1 AND 96 AND instr(publication_id, char(0))=0),
  site_id TEXT NOT NULL CHECK (length(site_id) BETWEEN 1 AND 96 AND instr(site_id, char(0))=0),
  site_ver INTEGER NOT NULL CHECK (site_ver>0),
  audience TEXT NOT NULL CHECK (audience IN ('private', 'space', 'anonymous')),
  channel_key TEXT NOT NULL CHECK (length(channel_key)=64 AND channel_key NOT GLOB '*[^0-9a-f]*'),
  recipient_team TEXT CHECK (length(recipient_team) BETWEEN 1 AND 96 AND instr(recipient_team, char(0))=0),
  sample_id TEXT CHECK (length(sample_id) BETWEEN 1 AND 96 AND instr(sample_id, char(0))=0),
  link_hash TEXT CHECK (length(link_hash)=64 AND link_hash NOT GLOB '*[^0-9a-f]*'),
  expires_ms INTEGER CHECK (expires_ms>=0),
  review_id TEXT CHECK (length(review_id) BETWEEN 1 AND 96 AND instr(review_id, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('live', 'withdrawn', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, publication_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, site_id, site_ver) REFERENCES m_site_version (tenant_id, team_id, site_id, site_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recipient_team) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, sample_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, review_id) REFERENCES m_review_request (tenant_id, team_id, review_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (audience<>'anonymous' OR (sample_id IS NOT NULL AND link_hash IS NOT NULL AND expires_ms IS NOT NULL)),
  CHECK (audience<>'space' OR recipient_team IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX uq_site_publication_01 ON m_site_publication (tenant_id, team_id, channel_key) WHERE state='live';
CREATE INDEX ix_site_publication_02 ON m_site_publication (tenant_id, team_id, site_id, site_ver, state);
CREATE INDEX ix_site_publication_03 ON m_site_publication (tenant_id, team_id, sample_id);
CREATE INDEX ix_site_publication_04 ON m_site_publication (tenant_id, team_id, review_id);
CREATE INDEX ix_site_publication_05 ON m_site_publication (tenant_id, recipient_team);

-- 15 · 团队现行协作设置。团队默认值与每份发布的绑定不同。
CREATE TABLE m_team_settings (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  default_model TEXT CHECK (length(default_model) BETWEEN 1 AND 96 AND instr(default_model, char(0))=0),
  model_ver INTEGER CHECK (model_ver>0),
  review_hours INTEGER NOT NULL CHECK (review_hours>0),
  require_tests INTEGER NOT NULL CHECK (require_tests IN (0,1)),
  review_required INTEGER NOT NULL CHECK (review_required IN (0,1)),
  approve_tasks INTEGER NOT NULL CHECK (approve_tasks IN (0,1)),
  preferences TEXT NOT NULL CHECK (length(preferences) BETWEEN 1 AND 96 AND instr(preferences, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, default_model, model_ver) REFERENCES m_model_config (tenant_id, team_id, model_id, model_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, preferences) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((default_model IS NULL AND model_ver IS NULL) OR (default_model IS NOT NULL AND model_ver IS NOT NULL)))
) STRICT;
CREATE INDEX ix_team_settings_01 ON m_team_settings (tenant_id, team_id, default_model, model_ver);
CREATE INDEX ix_team_settings_02 ON m_team_settings (tenant_id, team_id, preferences);

-- 15 · 一个成员一段不在岗和待办代办安排。临时代办与永久人员交接范围不同。
CREATE TABLE m_absence (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  from_ms INTEGER NOT NULL CHECK (from_ms>=0),
  until_ms INTEGER NOT NULL CHECK (until_ms>=0),
  delegate_id TEXT CHECK (length(delegate_id) BETWEEN 1 AND 96 AND instr(delegate_id, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('scheduled', 'active', 'revoked', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id, from_ms),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, delegate_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (from_ms<until_ms AND (delegate_id IS NULL OR delegate_id<>member_id))
) STRICT;
CREATE INDEX ix_absence_01 ON m_absence (tenant_id, team_id, state, until_ms);
CREATE INDEX ix_absence_02 ON m_absence (tenant_id, team_id, delegate_id);

-- 15 · 一项待确认的接口定义及疑问。AI 或文档解析可产生未决问题。
CREATE TABLE m_tool_draft (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  draft_id TEXT NOT NULL CHECK (length(draft_id) BETWEEN 1 AND 96 AND instr(draft_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  tool_id TEXT CHECK (length(tool_id) BETWEEN 1 AND 96 AND instr(tool_id, char(0))=0),
  tool_ver INTEGER CHECK (tool_ver>0),
  spec TEXT NOT NULL CHECK (length(spec) BETWEEN 1 AND 96 AND instr(spec, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('editing', 'confirmed', 'discarded')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, draft_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, spec) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((tool_id IS NULL AND tool_ver IS NULL) OR (tool_id IS NOT NULL AND tool_ver IS NOT NULL)))
) STRICT;
CREATE INDEX ix_tool_draft_01 ON m_tool_draft (tenant_id, team_id, actor, state, changed_ms);
CREATE INDEX ix_tool_draft_02 ON m_tool_draft (tenant_id, team_id, tool_id, tool_ver);
CREATE INDEX ix_tool_draft_03 ON m_tool_draft (tenant_id, team_id, spec);

-- 15 · 一个本地可发现或远端 Agent 卡片快照。远端能力描述会变且不代表授权。
CREATE TABLE m_agent_card (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  card_id TEXT NOT NULL CHECK (length(card_id) BETWEEN 1 AND 96 AND instr(card_id, char(0))=0),
  card_ver INTEGER NOT NULL CHECK (card_ver>0),
  connection_id TEXT CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER CHECK (conn_rev>0),
  data_id TEXT NOT NULL CHECK (length(data_id) BETWEEN 1 AND 96 AND instr(data_id, char(0))=0),
  origin_hash TEXT NOT NULL CHECK (length(origin_hash)=64 AND origin_hash NOT GLOB '*[^0-9a-f]*'),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, card_id, card_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, data_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((connection_id IS NULL AND conn_rev IS NULL) OR (connection_id IS NOT NULL AND conn_rev IS NOT NULL)))
) STRICT;
CREATE INDEX ix_agent_card_01 ON m_agent_card (tenant_id, team_id, connection_id, conn_rev, created_ms);
CREATE INDEX ix_agent_card_02 ON m_agent_card (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_agent_card_03 ON m_agent_card (tenant_id, team_id, data_id);
CREATE TRIGGER guard_agent_card_update BEFORE UPDATE ON m_agent_card FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_agent_card'); END;

-- 15 · 一条版本化题目或回归样例。题库修订与 Agent 草稿修订独立。
CREATE TABLE m_test_sample (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  sample_id TEXT NOT NULL CHECK (length(sample_id) BETWEEN 1 AND 96 AND instr(sample_id, char(0))=0),
  sample_ver INTEGER NOT NULL CHECK (sample_ver>0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  check_rev INTEGER NOT NULL CHECK (check_rev>0),
  required_flag INTEGER NOT NULL CHECK (required_flag IN (0,1)),
  sample_hash TEXT NOT NULL CHECK (length(sample_hash)=64 AND sample_hash NOT GLOB '*[^0-9a-f]*'),
  definition TEXT NOT NULL CHECK (length(definition) BETWEEN 1 AND 96 AND instr(definition, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, sample_id, sample_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, definition) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_test_sample_01 ON m_test_sample (tenant_id, team_id, agent_id, check_rev);
CREATE INDEX ix_test_sample_02 ON m_test_sample (tenant_id, team_id, definition);
CREATE TRIGGER guard_test_sample_update BEFORE UPDATE ON m_test_sample FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_test_sample'); END;

-- 15 · 一次与正式对话隔离的试跑、探测、评测或 AI 辅助。有些模型调用没有业务任务和正式发布。
CREATE TABLE m_test_run (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  test_id TEXT NOT NULL CHECK (length(test_id) BETWEEN 1 AND 96 AND instr(test_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'sample', 'probe', 'assessment', 'environment', 'editor')),
  agent_id TEXT CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  draft_rev INTEGER CHECK (draft_rev>0),
  sample_id TEXT CHECK (length(sample_id) BETWEEN 1 AND 96 AND instr(sample_id, char(0))=0),
  sample_ver INTEGER CHECK (sample_ver>0),
  proof_hash TEXT NOT NULL CHECK (length(proof_hash)=64 AND proof_hash NOT GLOB '*[^0-9a-f]*'),
  binding_ref TEXT CHECK (length(binding_ref) BETWEEN 1 AND 256 AND length(CAST(binding_ref AS BLOB))<=512 AND instr(binding_ref, char(0))=0),
  result_ref TEXT CHECK (length(result_ref) BETWEEN 1 AND 256 AND length(CAST(result_ref AS BLOB))<=512 AND instr(result_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'passed', 'failed', 'unverified', 'cancelled')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, test_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, sample_id, sample_ver) REFERENCES m_test_sample (tenant_id, team_id, sample_id, sample_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((sample_id IS NULL AND sample_ver IS NULL) OR (sample_id IS NOT NULL AND sample_ver IS NOT NULL)))
) STRICT;
CREATE INDEX ix_test_run_01 ON m_test_run (tenant_id, team_id, agent_id, draft_rev, created_ms);
CREATE INDEX ix_test_run_02 ON m_test_run (tenant_id, team_id, sample_id, sample_ver);
CREATE INDEX ix_test_run_03 ON m_test_run (tenant_id, team_id, actor);

-- 15 · 一次隔离试验临时资源的独立申请和回收。试跑也可能创建失联沙箱且没有正式 run。
CREATE TABLE m_test_allocation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  test_id TEXT NOT NULL CHECK (length(test_id) BETWEEN 1 AND 96 AND instr(test_id, char(0))=0),
  resource_no INTEGER NOT NULL CHECK (resource_no>0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  allocation_id TEXT NOT NULL CHECK (length(allocation_id)=64 AND allocation_id NOT GLOB '*[^0-9a-f]*'),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  resource_key TEXT CHECK (length(resource_key) BETWEEN 1 AND 96 AND instr(resource_key, char(0))=0),
  purpose TEXT NOT NULL DEFAULT 'test' CHECK (purpose IN ('formal', 'test')),
  holder TEXT NOT NULL CHECK (length(holder) BETWEEN 1 AND 96 AND instr(holder, char(0))=0),
  lease_epoch INTEGER NOT NULL CHECK (lease_epoch>0),
  lease_until INTEGER NOT NULL CHECK (lease_until>=0),
  close_ref TEXT CHECK (length(close_ref) BETWEEN 1 AND 256 AND length(CAST(close_ref AS BLOB))<=512 AND instr(close_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('creating', 'active', 'finalizing', 'releasing', 'released', 'cleanup-pending', 'failed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, test_id, resource_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, test_id) REFERENCES m_test_run (tenant_id, team_id, test_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (resource_key, purpose) REFERENCES m_provider_resource (resource_key, purpose) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (purpose='test'),
  CHECK (state NOT IN ('released','failed') OR close_ref IS NOT NULL),
  CONSTRAINT uq_test_allocation_01 UNIQUE (tenant_id, team_id, allocation_id)
) STRICT;
CREATE UNIQUE INDEX uq_test_allocation_02 ON m_test_allocation (resource_key) WHERE resource_key IS NOT NULL;
CREATE INDEX ix_test_allocation_03 ON m_test_allocation (tenant_id, team_id, state, lease_until);
CREATE INDEX ix_test_allocation_04 ON m_test_allocation (suite_id, suite_ver);
CREATE INDEX ix_test_allocation_05 ON m_test_allocation (resource_key, purpose);

-- 15 · 一个回答接收人的当前主观评价。评价可清除且与正确性无关。
CREATE TABLE m_answer_feedback (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  rating TEXT NOT NULL CHECK (rating IN ('good', 'bad', 'cleared')),
  note_id TEXT CHECK (length(note_id) BETWEEN 1 AND 96 AND instr(note_id, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt, actor),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_answer_snapshot (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, note_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_answer_feedback_01 ON m_answer_feedback (tenant_id, team_id, rating, changed_ms);
CREATE INDEX ix_answer_feedback_02 ON m_answer_feedback (tenant_id, team_id, actor);
CREATE INDEX ix_answer_feedback_03 ON m_answer_feedback (tenant_id, team_id, note_id);

-- 15 · 一次回答、规则或复测问题的处置单。多次复核和复测归于同一问题。
CREATE TABLE m_quality_case (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  quality_id TEXT NOT NULL CHECK (length(quality_id) BETWEEN 1 AND 96 AND instr(quality_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  job_id TEXT CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER CHECK (attempt>0),
  test_id TEXT CHECK (length(test_id) BETWEEN 1 AND 96 AND instr(test_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  due_ms INTEGER CHECK (due_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'assessing', 'retest', 'resolved', 'closed')),
  material TEXT NOT NULL CHECK (length(material) BETWEEN 1 AND 96 AND instr(material, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, quality_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, test_id) REFERENCES m_test_run (tenant_id, team_id, test_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, material) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((job_id IS NOT NULL AND attempt IS NOT NULL) OR (job_id IS NULL AND attempt IS NULL AND test_id IS NOT NULL)))
) STRICT;
CREATE INDEX ix_quality_case_01 ON m_quality_case (tenant_id, team_id, owner_id, state, due_ms);
CREATE INDEX ix_quality_case_02 ON m_quality_case (tenant_id, team_id, job_id, attempt);
CREATE INDEX ix_quality_case_03 ON m_quality_case (tenant_id, team_id, agent_id);
CREATE INDEX ix_quality_case_04 ON m_quality_case (tenant_id, team_id, test_id);
CREATE INDEX ix_quality_case_05 ON m_quality_case (tenant_id, team_id, material);

-- 15 · 一次规则、人工、AI 或最终裁定。多路结果可并存且含不可核验。
CREATE TABLE m_assessment (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  quality_id TEXT NOT NULL CHECK (length(quality_id) BETWEEN 1 AND 96 AND instr(quality_id, char(0))=0),
  assessment_no INTEGER NOT NULL CHECK (assessment_no>0),
  kind TEXT NOT NULL CHECK (kind IN ('rule', 'human', 'ai', 'final')),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'fail', 'unknown')),
  evidence TEXT NOT NULL CHECK (length(evidence) BETWEEN 1 AND 96 AND instr(evidence, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, quality_id, assessment_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, quality_id) REFERENCES m_quality_case (tenant_id, team_id, quality_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, evidence) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_assessment_01 ON m_assessment (tenant_id, team_id, kind, verdict, created_ms);
CREATE INDEX ix_assessment_02 ON m_assessment (tenant_id, team_id, actor);
CREATE INDEX ix_assessment_03 ON m_assessment (tenant_id, team_id, evidence);
CREATE TRIGGER guard_assessment_update BEFORE UPDATE ON m_assessment FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_assessment'); END;

-- 15 · 一次按清单核对原始字段的批量运行。未检查的行不能算正确。
CREATE TABLE m_verify_batch (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  quality_id TEXT NOT NULL CHECK (length(quality_id) BETWEEN 1 AND 96 AND instr(quality_id, char(0))=0),
  source_hash TEXT NOT NULL CHECK (length(source_hash)=64 AND source_hash NOT GLOB '*[^0-9a-f]*'),
  planned INTEGER NOT NULL CHECK (planned>0),
  checked INTEGER NOT NULL DEFAULT 0 CHECK (checked>=0),
  state TEXT NOT NULL CHECK (state IN ('running', 'partial', 'complete', 'blocked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, batch_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, quality_id) REFERENCES m_quality_case (tenant_id, team_id, quality_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (planned<=1000 AND checked<=planned AND (state<>'complete' OR checked=planned))
) STRICT;
CREATE INDEX ix_verify_batch_01 ON m_verify_batch (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_verify_batch_02 ON m_verify_batch (tenant_id, team_id, quality_id);

-- 15 · 一项表格原行或单据字段的确定性核对证据。同编号不同值须逐字段报告。
CREATE TABLE m_verify_fact (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  row_no INTEGER NOT NULL CHECK (row_no>0),
  field_key TEXT NOT NULL CHECK (length(field_key) BETWEEN 1 AND 64 AND instr(field_key, char(0))=0),
  original_row INTEGER NOT NULL CHECK (original_row>0),
  evidence_id TEXT NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 96 AND instr(evidence_id, char(0))=0),
  result TEXT NOT NULL CHECK (result IN ('verified', 'mismatch', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, batch_id, row_no, field_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, batch_id) REFERENCES m_verify_batch (tenant_id, team_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, evidence_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_verify_fact_01 ON m_verify_fact (tenant_id, team_id, batch_id, result, row_no);
CREATE INDEX ix_verify_fact_02 ON m_verify_fact (tenant_id, team_id, evidence_id);
CREATE TRIGGER guard_verify_fact_update BEFORE UPDATE ON m_verify_fact FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_verify_fact'); END;

-- 16 · 一次变更的预览和实际影响基线。资源依赖可能在用户确认前改变。
CREATE TABLE m_change_impact (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  change_id TEXT NOT NULL CHECK (length(change_id) BETWEEN 1 AND 96 AND instr(change_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64 AND instr(kind, char(0))=0),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96 AND instr(target_id, char(0))=0),
  before_rev INTEGER NOT NULL CHECK (before_rev>0),
  form_hash TEXT NOT NULL CHECK (length(form_hash)=64 AND form_hash NOT GLOB '*[^0-9a-f]*'),
  impact_hash TEXT NOT NULL CHECK (length(impact_hash)=64 AND impact_hash NOT GLOB '*[^0-9a-f]*'),
  preview TEXT NOT NULL CHECK (length(preview) BETWEEN 1 AND 96 AND instr(preview, char(0))=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('preview', 'applied', 'stale', 'aborted')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, change_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, preview) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_change_impact_01 ON m_change_impact (tenant_id, team_id, kind, target_id, created_ms);
CREATE INDEX ix_change_impact_02 ON m_change_impact (tenant_id, team_id, actor);
CREATE INDEX ix_change_impact_03 ON m_change_impact (tenant_id, team_id, preview);

-- 16 · 一项受影响权限的复核责任。一个变化可派生多位经办人和期限。
CREATE TABLE m_impact_review (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  review_id TEXT NOT NULL CHECK (length(review_id) BETWEEN 1 AND 96 AND instr(review_id, char(0))=0),
  change_id TEXT NOT NULL CHECK (length(change_id) BETWEEN 1 AND 96 AND instr(change_id, char(0))=0),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'retained', 'revoked', 'expired')),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, review_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, change_id) REFERENCES m_change_impact (tenant_id, team_id, change_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_impact_review_01 UNIQUE (tenant_id, team_id, change_id, target_key)
) STRICT;
CREATE INDEX ix_impact_review_02 ON m_impact_review (tenant_id, team_id, owner_id, state, due_ms);

-- 16 · 一个成员对具体待办修订的已读位置。看过与办理完成互相独立。
CREATE TABLE m_inbox_seen (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  scope_key TEXT NOT NULL CHECK (length(scope_key) BETWEEN 1 AND 192 AND length(CAST(scope_key AS BLOB))<=512 AND instr(scope_key, char(0))=0),
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 192 AND length(CAST(event_key AS BLOB))<=512 AND instr(event_key, char(0))=0),
  stamp INTEGER NOT NULL CHECK (stamp>0),
  seen_ms INTEGER NOT NULL CHECK (seen_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, member_id, scope_key, event_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_inbox_seen_01 ON m_inbox_seen (tenant_id, team_id, member_id, seen_ms);

-- 16 · 一份限时交接核对表或岗位交接预览。原行与人工补充必须能分别复查。
CREATE TABLE m_handover (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  handover_id TEXT NOT NULL CHECK (length(handover_id) BETWEEN 1 AND 96 AND instr(handover_id, char(0))=0),
  from_member TEXT NOT NULL CHECK (length(from_member) BETWEEN 1 AND 96 AND instr(from_member, char(0))=0),
  to_member TEXT CHECK (length(to_member) BETWEEN 1 AND 96 AND instr(to_member, char(0))=0),
  nonce TEXT NOT NULL CHECK (length(nonce) BETWEEN 1 AND 96 AND instr(nonce, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('sheet', 'staff', 'approval')),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 96 AND instr(body, char(0))=0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('preview', 'confirmed', 'expired', 'cancelled')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, handover_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, from_member) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, to_member) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_handover_01 UNIQUE (tenant_id, team_id, from_member, nonce)
) STRICT;
CREATE INDEX ix_handover_02 ON m_handover (tenant_id, team_id, state, expires_ms);
CREATE INDEX ix_handover_03 ON m_handover (tenant_id, team_id, to_member);
CREATE INDEX ix_handover_04 ON m_handover (tenant_id, team_id, body);

-- 16 · 部署已登记的一条通知发送通路。外发通道凭据由部署方管理。
CREATE TABLE m_notification_route (
  route_id TEXT NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96 AND instr(route_id, char(0))=0),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64 AND instr(kind, char(0))=0),
  endpoint_ref TEXT NOT NULL CHECK (length(endpoint_ref) BETWEEN 1 AND 256 AND length(CAST(endpoint_ref AS BLOB))<=512 AND instr(endpoint_ref, char(0))=0),
  secret_ref TEXT NOT NULL CHECK (length(secret_ref) BETWEEN 1 AND 256 AND length(CAST(secret_ref AS BLOB))<=512 AND instr(secret_ref, char(0))=0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (route_id)
) STRICT;

-- 16 · 一个团队对部署提醒通路的独立开关。团队整体禁用不应依赖逐个成员修改同意记录。
CREATE TABLE m_team_route (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  route_id TEXT NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96 AND instr(route_id, char(0))=0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, route_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (route_id) REFERENCES m_notification_route (route_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_team_route_01 ON m_team_route (route_id);

-- 16 · 某团队成员对一条通知路线的同意。团队启用和本人同意需同时满足。
CREATE TABLE m_notification_consent (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  route_id TEXT NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96 AND instr(route_id, char(0))=0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  recipient_ref TEXT NOT NULL CHECK (length(recipient_ref) BETWEEN 1 AND 256 AND length(CAST(recipient_ref AS BLOB))<=512 AND instr(recipient_ref, char(0))=0),
  consent INTEGER NOT NULL CHECK (consent IN (0,1)),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, route_id, member_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, route_id) REFERENCES m_team_route (tenant_id, team_id, route_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_notification_consent_01 ON m_notification_consent (tenant_id, team_id, member_id, expires_ms);

-- 16 · 针对一个具体目标状态和收件人的通知意图。业务已经提交，实际通知可能晚到或失联。
CREATE TABLE m_notice_intent (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  notice_id TEXT NOT NULL CHECK (length(notice_id) BETWEEN 1 AND 96 AND instr(notice_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('terminal', 'wait', 'impact', 'quality', 'expiry', 'budget', 'incident', 'handover')),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  stamp INTEGER NOT NULL CHECK (stamp>0),
  member_id TEXT NOT NULL CHECK (length(member_id) BETWEEN 1 AND 96 AND instr(member_id, char(0))=0),
  job_id TEXT CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER CHECK (attempt>0),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('ready', 'sent', 'blocked', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, notice_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, member_id) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((job_id IS NULL AND attempt IS NULL AND kind<>'terminal') OR (job_id IS NOT NULL AND attempt IS NOT NULL))),
  CONSTRAINT uq_notice_intent_01 UNIQUE (tenant_id, team_id, kind, target_key, stamp, member_id)
) STRICT;
CREATE UNIQUE INDEX uq_notice_intent_02 ON m_notice_intent (tenant_id, team_id, job_id, attempt, member_id) WHERE kind='terminal';
CREATE INDEX ix_notice_intent_03 ON m_notice_intent (tenant_id, team_id, member_id, state, due_ms);
CREATE INDEX ix_notice_intent_04 ON m_notice_intent (tenant_id, team_id, job_id, attempt);
CREATE TRIGGER guard_notice_intent_update BEFORE UPDATE ON m_notice_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.notice_id IS NOT NEW.notice_id OR OLD.kind IS NOT NEW.kind OR OLD.target_key IS NOT NEW.target_key OR OLD.stamp IS NOT NEW.stamp OR OLD.member_id IS NOT NEW.member_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_notice_intent'); END;

-- 16 · 一份通知某路线上的一次实际发送。业务办理与渠道送达结论不同。
CREATE TABLE m_notice_delivery (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  notice_id TEXT NOT NULL CHECK (length(notice_id) BETWEEN 1 AND 96 AND instr(notice_id, char(0))=0),
  route_id TEXT NOT NULL CHECK (length(route_id) BETWEEN 1 AND 96 AND instr(route_id, char(0))=0),
  delivery_no INTEGER NOT NULL CHECK (delivery_no>0),
  request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 1 AND 96 AND instr(request_key, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('sending', 'delivered', 'blocked', 'undelivered', 'unknown')),
  receipt_ref TEXT CHECK (length(receipt_ref) BETWEEN 1 AND 256 AND length(CAST(receipt_ref AS BLOB))<=512 AND instr(receipt_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, notice_id, route_id, delivery_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, notice_id) REFERENCES m_notice_intent (tenant_id, team_id, notice_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (route_id) REFERENCES m_notification_route (route_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_notice_delivery_01 UNIQUE (tenant_id, team_id, route_id, request_key)
) STRICT;
CREATE INDEX ix_notice_delivery_02 ON m_notice_delivery (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_notice_delivery_03 ON m_notice_delivery (route_id);

-- 16 · 一份按受众裁剪的导出及副本责任。读取权限与批量导出、再次下载不同。
CREATE TABLE m_export_job (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  export_id TEXT NOT NULL CHECK (length(export_id) BETWEEN 1 AND 96 AND instr(export_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  policy_id TEXT NOT NULL CHECK (length(policy_id) BETWEEN 1 AND 96 AND instr(policy_id, char(0))=0),
  policy_rev INTEGER NOT NULL CHECK (policy_rev>0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  artifact_id TEXT CHECK (length(artifact_id) BETWEEN 1 AND 96 AND instr(artifact_id, char(0))=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  receiver_ref TEXT CHECK (length(receiver_ref) BETWEEN 1 AND 256 AND length(CAST(receiver_ref AS BLOB))<=512 AND instr(receiver_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('requested', 'ready', 'blocked', 'expired', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, export_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, policy_id, policy_rev) REFERENCES m_access_policy (tenant_id, team_id, policy_id, policy_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, artifact_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_export_job_01 ON m_export_job (tenant_id, team_id, actor, state, expires_ms);
CREATE INDEX ix_export_job_02 ON m_export_job (tenant_id, team_id, policy_id, policy_rev);
CREATE INDEX ix_export_job_03 ON m_export_job (tenant_id, team_id, artifact_id);

-- 16 · 一个跨安装或无租户的部署动作。租户创建前和跨域拒绝也要记录。
CREATE TABLE m_platform_audit (
  event_id TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96 AND instr(event_id, char(0))=0),
  actor_key TEXT NOT NULL CHECK (length(actor_key) BETWEEN 1 AND 192 AND length(CAST(actor_key AS BLOB))<=512 AND instr(actor_key, char(0))=0),
  action_code TEXT NOT NULL CHECK (length(action_code) BETWEEN 1 AND 64 AND instr(action_code, char(0))=0),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  result TEXT NOT NULL CHECK (result IN ('allowed', 'denied', 'failed', 'unknown')),
  trace_id TEXT NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96 AND instr(trace_id, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (event_id)
) STRICT;
CREATE INDEX ix_platform_audit_01 ON m_platform_audit (action_code, created_ms);
CREATE TRIGGER guard_platform_audit_update BEFORE UPDATE ON m_platform_audit FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_platform_audit'); END;

-- 16 · 一个企业内受控的治理或业务审计事实。团队建立前的同步与停用也要留痕。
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
CREATE INDEX ix_audit_event_01 ON m_audit_event (tenant_id, team_id, target_kind, target_key, created_ms);
CREATE INDEX ix_audit_event_02 ON m_audit_event (tenant_id, request_id);
CREATE TRIGGER guard_audit_event_update BEFORE UPDATE ON m_audit_event FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_audit_event'); END;

-- 17 · 一个日志类别的级别和保留规则。运营日志与证据正文期限不同。
CREATE TABLE m_log_policy (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 64 AND instr(category, char(0))=0),
  min_level TEXT NOT NULL CHECK (min_level IN ('trace', 'debug', 'info', 'warn', 'error')),
  days INTEGER NOT NULL DEFAULT 90 CHECK (days>0),
  action TEXT NOT NULL DEFAULT 'archive' CHECK (action IN ('archive', 'purge', 'retain')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, category),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

-- 17 · 一次可重试的归档或清除批次。保存预览范围与处理中断位置。
CREATE TABLE m_log_batch (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 64 AND instr(category, char(0))=0),
  until_ms INTEGER NOT NULL CHECK (until_ms>=0),
  preview_hash TEXT NOT NULL CHECK (length(preview_hash)=64 AND preview_hash NOT GLOB '*[^0-9a-f]*'),
  position_key TEXT CHECK (length(position_key) BETWEEN 1 AND 192 AND length(CAST(position_key AS BLOB))<=512 AND instr(position_key, char(0))=0),
  archive_ref TEXT CHECK (length(archive_ref) BETWEEN 1 AND 256 AND length(CAST(archive_ref AS BLOB))<=512 AND instr(archive_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('preview', 'running', 'verified', 'failed', 'done')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, batch_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, category) REFERENCES m_log_policy (tenant_id, team_id, category) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_log_batch_01 ON m_log_batch (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_log_batch_02 ON m_log_batch (tenant_id, team_id, category);

-- 17 · 一个脱敏运行事件的稳定索引。热记录与归档保留相同事件身份。
CREATE TABLE m_log_event (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  event_id TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 96 AND instr(event_id, char(0))=0),
  category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 64 AND instr(category, char(0))=0),
  source_key TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND length(CAST(source_key AS BLOB))<=512 AND instr(source_key, char(0))=0),
  trace_id TEXT NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96 AND instr(trace_id, char(0))=0),
  level_code TEXT NOT NULL CHECK (level_code IN ('trace', 'debug', 'info', 'warn', 'error')),
  result_code TEXT NOT NULL CHECK (length(result_code) BETWEEN 1 AND 64 AND instr(result_code, char(0))=0),
  details TEXT NOT NULL CHECK (length(details) BETWEEN 1 AND 96 AND instr(details, char(0))=0),
  batch_id TEXT CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  storage TEXT NOT NULL CHECK (storage IN ('hot', 'archived', 'redacted')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, event_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, batch_id) REFERENCES m_log_batch (tenant_id, team_id, batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, details) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_log_event_01 UNIQUE (tenant_id, team_id, category, source_key)
) STRICT;
CREATE INDEX ix_log_event_02 ON m_log_event (tenant_id, team_id, category, level_code, created_ms);
CREATE INDEX ix_log_event_03 ON m_log_event (tenant_id, team_id, trace_id, created_ms);
CREATE INDEX ix_log_event_04 ON m_log_event (tenant_id, team_id, batch_id);
CREATE INDEX ix_log_event_05 ON m_log_event (tenant_id, team_id, details);

-- 17 · 一个来源的一段已知日志缺口。允许重建的投影也需声明不可完整恢复。
CREATE TABLE m_log_gap (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  gap_id TEXT NOT NULL CHECK (length(gap_id) BETWEEN 1 AND 96 AND instr(gap_id, char(0))=0),
  source_code TEXT NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64 AND instr(source_code, char(0))=0),
  since_ms INTEGER NOT NULL CHECK (since_ms>=0),
  dropped INTEGER NOT NULL CHECK (dropped>=0),
  recovered_ms INTEGER CHECK (recovered_ms>=0),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, gap_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX uq_log_gap_01 ON m_log_gap (tenant_id, team_id, source_code) WHERE recovered_ms IS NULL;

-- 17 · 一条异常规则扫描进度。多个扫描范围有不同补扫位置。
CREATE TABLE m_scan_cursor (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  scope_key TEXT NOT NULL CHECK (length(scope_key) BETWEEN 1 AND 192 AND length(CAST(scope_key AS BLOB))<=512 AND instr(scope_key, char(0))=0),
  cursor_key TEXT NOT NULL CHECK (length(cursor_key) BETWEEN 1 AND 192 AND length(CAST(cursor_key AS BLOB))<=512 AND instr(cursor_key, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  scanned_ms INTEGER NOT NULL CHECK (scanned_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, scope_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_scan_cursor_01 ON m_scan_cursor (tenant_id, team_id, scanned_ms);

-- 17 · 一件可认领、复查、恢复或继续跟进的异常。多个事实可指向同一处置过程。
CREATE TABLE m_incident (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  incident_id TEXT NOT NULL CHECK (length(incident_id) BETWEEN 1 AND 96 AND instr(incident_id, char(0))=0),
  scope_key TEXT NOT NULL CHECK (length(scope_key) BETWEEN 1 AND 192 AND length(CAST(scope_key AS BLOB))<=512 AND instr(scope_key, char(0))=0),
  assignee TEXT CHECK (length(assignee) BETWEEN 1 AND 96 AND instr(assignee, char(0))=0),
  reviewer TEXT CHECK (length(reviewer) BETWEEN 1 AND 96 AND instr(reviewer, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'claimed', 'review', 'approved', 'restored', 'followup', 'closed')),
  decision_ref TEXT CHECK (length(decision_ref) BETWEEN 1 AND 256 AND length(CAST(decision_ref AS BLOB))<=512 AND instr(decision_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, incident_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, assignee) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, reviewer) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (assignee IS NULL OR reviewer IS NULL OR assignee<>reviewer)
) STRICT;
CREATE INDEX ix_incident_01 ON m_incident (tenant_id, team_id, scope_key, state, changed_ms);
CREATE INDEX ix_incident_02 ON m_incident (tenant_id, team_id, assignee, state);
CREATE INDEX ix_incident_03 ON m_incident (tenant_id, team_id, reviewer);

-- 17 · 一件异常的一条接收、外发或核实事实。证据可能晚到且结论会反转。
CREATE TABLE m_incident_fact (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  incident_id TEXT NOT NULL CHECK (length(incident_id) BETWEEN 1 AND 96 AND instr(incident_id, char(0))=0),
  fact_id TEXT NOT NULL CHECK (length(fact_id) BETWEEN 1 AND 96 AND instr(fact_id, char(0))=0),
  source_key TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND length(CAST(source_key AS BLOB))<=512 AND instr(source_key, char(0))=0),
  observed_ms INTEGER NOT NULL CHECK (observed_ms>=0),
  delivery TEXT NOT NULL CHECK (delivery IN ('delivered', 'blocked', 'unknown', 'na')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, incident_id, fact_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, incident_id) REFERENCES m_incident (tenant_id, team_id, incident_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_incident_fact_01 UNIQUE (tenant_id, team_id, incident_id, source_key, proof_ref)
) STRICT;
CREATE INDEX ix_incident_fact_02 ON m_incident_fact (tenant_id, team_id, source_key, observed_ms);
CREATE TRIGGER guard_incident_fact_update BEFORE UPDATE ON m_incident_fact FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_incident_fact'); END;

-- 17 · 一个异常对一个范围的拦截或证据保全。多个处置可能同时限制同一对象。
CREATE TABLE m_incident_hold (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  incident_id TEXT NOT NULL CHECK (length(incident_id) BETWEEN 1 AND 96 AND instr(incident_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('access', 'evidence', 'export', 'deletion')),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  boundary_ref TEXT NOT NULL CHECK (length(boundary_ref) BETWEEN 1 AND 256 AND length(CAST(boundary_ref AS BLOB))<=512 AND instr(boundary_ref, char(0))=0),
  released_ms INTEGER CHECK (released_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, incident_id, kind, target_key),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, incident_id) REFERENCES m_incident (tenant_id, team_id, incident_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_incident_hold_01 ON m_incident_hold (tenant_id, team_id, kind, target_key, released_ms);

-- 17 · 一个原件或业务类别的清理策略。聊天、业务单、记忆、知识和回执起算点不同。
CREATE TABLE m_retention_policy (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  category TEXT NOT NULL CHECK (category IN ('chat', 'attachment', 'memory', 'knowledge', 'business', 'sample', 'receipt')),
  days INTEGER NOT NULL CHECK (days>0),
  mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'manual', 'daily')),
  next_due INTEGER CHECK (next_due>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, category),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (days<=3650)
) STRICT;
CREATE INDEX ix_retention_policy_01 ON m_retention_policy (tenant_id, team_id, mode, next_due);

-- 17 · 一次预览命中的具体清理对象或副本责任。索引、原件、外部副本和备份分开完成。
CREATE TABLE m_retention_work (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  work_id TEXT NOT NULL CHECK (length(work_id) BETWEEN 1 AND 96 AND instr(work_id, char(0))=0),
  category TEXT NOT NULL CHECK (category IN ('chat', 'attachment', 'memory', 'knowledge', 'business', 'sample', 'receipt')),
  target_key TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 192 AND length(CAST(target_key AS BLOB))<=512 AND instr(target_key, char(0))=0),
  copy_kind TEXT NOT NULL CHECK (copy_kind IN ('row', 'index', 'object', 'backup', 'external')),
  preview_hash TEXT NOT NULL CHECK (length(preview_hash)=64 AND preview_hash NOT GLOB '*[^0-9a-f]*'),
  preview_until INTEGER NOT NULL CHECK (preview_until>=0),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('preview', 'held', 'ready', 'unknown', 'proved')),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, work_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, category) REFERENCES m_retention_policy (tenant_id, team_id, category) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'proved' OR proof_ref IS NOT NULL),
  CONSTRAINT uq_retention_work_01 UNIQUE (tenant_id, team_id, category, target_key, copy_kind, preview_hash)
) STRICT;
CREATE INDEX ix_retention_work_02 ON m_retention_work (tenant_id, team_id, state, due_ms);

-- 18 · 一批源数据回填或切换的控制记录。重跑与回退需要独立于应用版本的水位。
CREATE TABLE m_migration_batch (
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  installation_id TEXT NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96 AND instr(installation_id, char(0))=0),
  from_format TEXT NOT NULL CHECK (length(from_format) BETWEEN 1 AND 64 AND instr(from_format, char(0))=0),
  target_format TEXT NOT NULL CHECK (length(target_format) BETWEEN 1 AND 64 AND instr(target_format, char(0))=0),
  boundary_ref TEXT NOT NULL CHECK (length(boundary_ref) BETWEEN 1 AND 256 AND length(CAST(boundary_ref AS BLOB))<=512 AND instr(boundary_ref, char(0))=0),
  last_key TEXT CHECK (length(last_key) BETWEEN 1 AND 192 AND length(CAST(last_key AS BLOB))<=512 AND instr(last_key, char(0))=0),
  summary_ref TEXT CHECK (length(summary_ref) BETWEEN 1 AND 256 AND length(CAST(summary_ref AS BLOB))<=512 AND instr(summary_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('planned', 'copying', 'blocked', 'checked', 'switched', 'rolled_back')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (batch_id),
  FOREIGN KEY (installation_id) REFERENCES m_installation (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_migration_batch_01 ON m_migration_batch (state, changed_ms);
CREATE INDEX ix_migration_batch_02 ON m_migration_batch (installation_id);

-- 18 · 某个旧键到新作用域及目标记录的核准映射。一个旧聚合可拆为多行且归属可能不明。
CREATE TABLE m_migration_map (
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 96 AND instr(batch_id, char(0))=0),
  source_kind TEXT NOT NULL CHECK (length(source_kind) BETWEEN 1 AND 64 AND instr(source_kind, char(0))=0),
  source_key TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 192 AND length(CAST(source_key AS BLOB))<=512 AND instr(source_key, char(0))=0),
  source_hash TEXT NOT NULL CHECK (length(source_hash)=64 AND source_hash NOT GLOB '*[^0-9a-f]*'),
  target_tenant TEXT CHECK (length(target_tenant) BETWEEN 1 AND 96 AND instr(target_tenant, char(0))=0),
  target_team TEXT CHECK (length(target_team) BETWEEN 1 AND 96 AND instr(target_team, char(0))=0),
  mapping_ref TEXT CHECK (length(mapping_ref) BETWEEN 1 AND 256 AND length(CAST(mapping_ref AS BLOB))<=512 AND instr(mapping_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'conflict', 'mapped', 'readonly', 'excluded')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (batch_id, source_kind, source_key),
  FOREIGN KEY (batch_id) REFERENCES m_migration_batch (batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (target_tenant) REFERENCES m_tenant (tenant_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (target_team IS NULL OR target_tenant IS NOT NULL)
) STRICT;
CREATE INDEX ix_migration_map_01 ON m_migration_map (batch_id, state);
CREATE INDEX ix_migration_map_02 ON m_migration_map (target_tenant);

-- 18 · 一个安装的快照计划及校验配置。外部可信删除记录必须有独立位置。
CREATE TABLE m_backup_policy (
  installation_id TEXT NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96 AND instr(installation_id, char(0))=0),
  destination_ref TEXT NOT NULL CHECK (length(destination_ref) BETWEEN 1 AND 256 AND length(CAST(destination_ref AS BLOB))<=512 AND instr(destination_ref, char(0))=0),
  guard_ref TEXT NOT NULL CHECK (length(guard_ref) BETWEEN 1 AND 256 AND length(CAST(guard_ref AS BLOB))<=512 AND instr(guard_ref, char(0))=0),
  key_ref TEXT NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND length(CAST(key_ref AS BLOB))<=512 AND instr(key_ref, char(0))=0),
  plan TEXT NOT NULL CHECK (length(plan) BETWEEN 1 AND 96 AND instr(plan, char(0))=0),
  next_due INTEGER CHECK (next_due>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (installation_id),
  FOREIGN KEY (installation_id) REFERENCES m_installation (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (plan) REFERENCES m_platform_content (content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (destination_ref<>guard_ref)
) STRICT;
CREATE INDEX ix_backup_policy_01 ON m_backup_policy (next_due);
CREATE INDEX ix_backup_policy_02 ON m_backup_policy (plan);

-- 18 · 一个已登记的快照或外部备份副本。备份可独立过期、吊销或需销毁。
CREATE TABLE m_backup_copy (
  backup_id TEXT NOT NULL CHECK (length(backup_id) BETWEEN 1 AND 96 AND instr(backup_id, char(0))=0),
  installation_id TEXT NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96 AND instr(installation_id, char(0))=0),
  snapshot_ref TEXT NOT NULL CHECK (length(snapshot_ref) BETWEEN 1 AND 256 AND length(CAST(snapshot_ref AS BLOB))<=512 AND instr(snapshot_ref, char(0))=0),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  control_mark TEXT NOT NULL CHECK (length(control_mark) BETWEEN 1 AND 192 AND length(CAST(control_mark AS BLOB))<=512 AND instr(control_mark, char(0))=0),
  witness_seq INTEGER NOT NULL CHECK (witness_seq>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('creating', 'verified', 'expired', 'revoked', 'erased')),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (backup_id),
  FOREIGN KEY (installation_id) REFERENCES m_backup_policy (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_backup_copy_01 UNIQUE (installation_id, snapshot_ref)
) STRICT;
CREATE INDEX ix_backup_copy_02 ON m_backup_copy (state, expires_ms);

-- 18 · 一次对隔离新安装的恢复核对。恢复与对外重新放行是两次决定。
CREATE TABLE m_recovery_run (
  recovery_id TEXT NOT NULL CHECK (length(recovery_id) BETWEEN 1 AND 96 AND instr(recovery_id, char(0))=0),
  backup_id TEXT NOT NULL CHECK (length(backup_id) BETWEEN 1 AND 96 AND instr(backup_id, char(0))=0),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 96 AND instr(target_id, char(0))=0),
  boundary_seq INTEGER NOT NULL CHECK (boundary_seq>=0),
  fence_ref TEXT CHECK (length(fence_ref) BETWEEN 1 AND 256 AND length(CAST(fence_ref AS BLOB))<=512 AND instr(fence_ref, char(0))=0),
  result_ref TEXT CHECK (length(result_ref) BETWEEN 1 AND 256 AND length(CAST(result_ref AS BLOB))<=512 AND instr(result_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('isolated', 'checking', 'blocked', 'approved', 'active', 'discarded')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (recovery_id),
  FOREIGN KEY (backup_id) REFERENCES m_backup_copy (backup_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('approved','active') OR (fence_ref IS NOT NULL AND result_ref IS NOT NULL))
) STRICT;
CREATE INDEX ix_recovery_run_01 ON m_recovery_run (state, changed_ms);
CREATE INDEX ix_recovery_run_02 ON m_recovery_run (backup_id);

-- 18 · 一次独立删除、停用、外发或快照核对的本地凭据。需要关联不随快照恢复的外部见证位置。
CREATE TABLE m_recovery_action (
  action_id TEXT NOT NULL CHECK (length(action_id) BETWEEN 1 AND 96 AND instr(action_id, char(0))=0),
  installation_id TEXT NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96 AND instr(installation_id, char(0))=0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  original_key TEXT NOT NULL CHECK (length(original_key) BETWEEN 1 AND 192 AND length(CAST(original_key AS BLOB))<=512 AND instr(original_key, char(0))=0),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64 AND instr(kind, char(0))=0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  witness_seq INTEGER CHECK (witness_seq>=0),
  result TEXT NOT NULL CHECK (result IN ('pending', 'witnessed', 'gap', 'resolved')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (action_id),
  FOREIGN KEY (installation_id) REFERENCES m_installation (installation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX uq_recovery_action_01 ON m_recovery_action (installation_id, witness_seq) WHERE witness_seq IS NOT NULL;
CREATE INDEX ix_recovery_action_02 ON m_recovery_action (scope_hash, original_key, created_ms);
CREATE INDEX ix_recovery_action_03 ON m_recovery_action (installation_id);
CREATE TRIGGER guard_recovery_action_update BEFORE UPDATE ON m_recovery_action FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_recovery_action'); END;

-- 18 · 一份无业务引用对象的延迟删除意图。外部对象提交与控制库提交无法原子完成。
CREATE TABLE m_object_gc (
  gc_id TEXT NOT NULL CHECK (length(gc_id) BETWEEN 1 AND 96 AND instr(gc_id, char(0))=0),
  object_key TEXT NOT NULL CHECK (length(object_key)=64 AND object_key NOT GLOB '*[^0-9a-f]*'),
  object_ref TEXT NOT NULL CHECK (length(object_ref) BETWEEN 1 AND 256 AND length(CAST(object_ref AS BLOB))<=512 AND instr(object_ref, char(0))=0),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('waiting', 'checking', 'unknown', 'erased')),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (gc_id),
  CHECK (state<>'erased' OR proof_ref IS NOT NULL),
  CONSTRAINT uq_object_gc_01 UNIQUE (object_key)
) STRICT;
CREATE INDEX ix_object_gc_02 ON m_object_gc (state, due_ms);

-- 05 · 授予具体主体和 Agent 对某版工具的业务许可。访问工具定义不等于可以下单。
CREATE TABLE m_business_grant (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  grant_id TEXT NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96 AND instr(grant_id, char(0))=0),
  grant_rev INTEGER NOT NULL CHECK (grant_rev>0),
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 96 AND instr(principal_id, char(0))=0),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 96 AND instr(agent_id, char(0))=0),
  tool_id TEXT NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 96 AND instr(tool_id, char(0))=0),
  tool_ver INTEGER NOT NULL CHECK (tool_ver>0),
  risk TEXT NOT NULL CHECK (risk IN ('read', 'write', 'high')),
  scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 96 AND instr(scope, char(0))=0),
  valid_from INTEGER NOT NULL CHECK (valid_from>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  action TEXT NOT NULL CHECK (action IN ('grant', 'revoke', 'suspend')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, grant_id, grant_rev),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, principal_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, agent_id) REFERENCES m_agent (tenant_id, team_id, agent_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, tool_id, tool_ver) REFERENCES m_tool_definition (tenant_id, team_id, tool_id, tool_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, scope) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (expires_ms>valid_from AND expires_ms-valid_from<=31622400000)
) STRICT;
CREATE INDEX ix_business_grant_01 ON m_business_grant (tenant_id, team_id, principal_id, agent_id, tool_id, grant_rev);
CREATE INDEX ix_business_grant_02 ON m_business_grant (tenant_id, team_id, tool_id, tool_ver);
CREATE INDEX ix_business_grant_03 ON m_business_grant (tenant_id, team_id, agent_id);
CREATE INDEX ix_business_grant_04 ON m_business_grant (tenant_id, team_id, scope);
CREATE TRIGGER guard_business_grant_update BEFORE UPDATE ON m_business_grant FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_business_grant'); END;

-- 08 · 一个应独立查单的外部业务动作。同一动作可多次查询或明确未达后再送。
CREATE TABLE m_operation (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  operation_id TEXT NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 96 AND instr(operation_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  step_id TEXT NOT NULL CHECK (length(step_id) BETWEEN 1 AND 96 AND instr(step_id, char(0))=0),
  ordinal INTEGER NOT NULL CHECK (ordinal>0),
  grant_id TEXT NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 96 AND instr(grant_id, char(0))=0),
  grant_rev INTEGER NOT NULL CHECK (grant_rev>0),
  connection_id TEXT NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 96 AND instr(connection_id, char(0))=0),
  conn_rev INTEGER NOT NULL CHECK (conn_rev>0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  request_body TEXT NOT NULL CHECK (length(request_body) BETWEEN 1 AND 96 AND instr(request_body, char(0))=0),
  compensation_for TEXT CHECK (length(compensation_for) BETWEEN 1 AND 96 AND instr(compensation_for, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('sending', 'accepted', 'done', 'denied', 'invalid', 'unavailable', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, operation_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, step_id, ordinal) REFERENCES m_task_step (tenant_id, team_id, job_id, step_id, ordinal) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, grant_id, grant_rev) REFERENCES m_business_grant (tenant_id, team_id, grant_id, grant_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, connection_id, conn_rev) REFERENCES m_connection_version (tenant_id, connection_id, conn_rev) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, compensation_for) REFERENCES m_operation (tenant_id, team_id, operation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, request_body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (compensation_for IS NULL OR compensation_for<>operation_id),
  CONSTRAINT uq_operation_01 UNIQUE (tenant_id, team_id, job_id, step_id, ordinal),
  CONSTRAINT uq_operation_02 UNIQUE (tenant_id, team_id, job_id, operation_id)
) STRICT;
CREATE INDEX ix_operation_03 ON m_operation (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_operation_04 ON m_operation (tenant_id, team_id, grant_id, grant_rev);
CREATE INDEX ix_operation_05 ON m_operation (tenant_id, connection_id, conn_rev);
CREATE INDEX ix_operation_06 ON m_operation (tenant_id, team_id, compensation_for);
CREATE INDEX ix_operation_07 ON m_operation (tenant_id, team_id, request_body);
CREATE TRIGGER guard_operation_update BEFORE UPDATE ON m_operation FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.operation_id IS NOT NEW.operation_id OR OLD.job_id IS NOT NEW.job_id OR OLD.step_id IS NOT NEW.step_id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.request_hash IS NOT NEW.request_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_operation'); END;

-- 08 · 同一业务号的一次获准发送意图。未送达可重试和可能已发必须分开。
CREATE TABLE m_operation_dispatch (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  operation_id TEXT NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 96 AND instr(operation_id, char(0))=0),
  dispatch_no INTEGER NOT NULL CHECK (dispatch_no>0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  approval_id TEXT CHECK (length(approval_id) BETWEEN 1 AND 96 AND instr(approval_id, char(0))=0),
  dispatch_hash TEXT NOT NULL CHECK (length(dispatch_hash)=64 AND dispatch_hash NOT GLOB '*[^0-9a-f]*'),
  send_ref TEXT CHECK (length(send_ref) BETWEEN 1 AND 256 AND length(CAST(send_ref AS BLOB))<=512 AND instr(send_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('prepared', 'inflight', 'known_unsent', 'confirmed', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, operation_id, dispatch_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, operation_id) REFERENCES m_operation (tenant_id, team_id, job_id, operation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, approval_id) REFERENCES m_approval_request (tenant_id, team_id, job_id, approval_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX uq_operation_dispatch_01 ON m_operation_dispatch (tenant_id, team_id, operation_id) WHERE state IN ('prepared','inflight','unknown');
CREATE INDEX ix_operation_dispatch_02 ON m_operation_dispatch (tenant_id, team_id, state, changed_ms);
CREATE INDEX ix_operation_dispatch_03 ON m_operation_dispatch (tenant_id, team_id, job_id, attempt, run_id);
CREATE TRIGGER guard_operation_dispatch_update BEFORE UPDATE ON m_operation_dispatch FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.operation_id IS NOT NEW.operation_id OR OLD.dispatch_no IS NOT NEW.dispatch_no OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.run_id IS NOT NEW.run_id OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.approval_id IS NOT NEW.approval_id OR OLD.dispatch_hash IS NOT NEW.dispatch_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_operation_dispatch'); END;

-- 08 · 业务方确认、拒绝、查无送达或人工补证的一条事实。原操作有多轮核对和不同权威等级。
CREATE TABLE m_operation_receipt (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  operation_id TEXT NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 96 AND instr(operation_id, char(0))=0),
  receipt_id TEXT NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 192 AND length(CAST(receipt_id AS BLOB))<=512 AND instr(receipt_id, char(0))=0),
  dispatch_no INTEGER NOT NULL CHECK (dispatch_no>0),
  source TEXT NOT NULL CHECK (source IN ('business', 'query', 'manual')),
  state TEXT NOT NULL CHECK (state IN ('accepted', 'done', 'denied', 'invalid', 'unavailable', 'unknown')),
  external_key TEXT CHECK (length(external_key) BETWEEN 1 AND 192 AND length(CAST(external_key AS BLOB))<=512 AND instr(external_key, char(0))=0),
  body_hash TEXT NOT NULL CHECK (length(body_hash)=64 AND body_hash NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  delivered TEXT CHECK (length(delivered) BETWEEN 1 AND 96 AND instr(delivered, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, operation_id, receipt_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, operation_id, dispatch_no) REFERENCES m_operation_dispatch (tenant_id, team_id, operation_id, dispatch_no) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, delivered) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_operation_receipt_01 ON m_operation_receipt (tenant_id, team_id, external_key, created_ms);
CREATE INDEX ix_operation_receipt_02 ON m_operation_receipt (tenant_id, team_id, delivered);
CREATE TRIGGER guard_operation_receipt_update BEFORE UPDATE ON m_operation_receipt FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_operation_receipt'); END;

-- 13 · 一次独立发起的模型、知识、工具、委托或资源调用。调用可先于事件且一次可有多种度量。
CREATE TABLE m_metered_call (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96 AND instr(call_id, char(0))=0),
  producer TEXT NOT NULL CHECK (length(producer) BETWEEN 1 AND 64 AND instr(producer, char(0))=0),
  origin_key TEXT NOT NULL CHECK (length(origin_key) BETWEEN 1 AND 192 AND length(CAST(origin_key AS BLOB))<=512 AND instr(origin_key, char(0))=0),
  trace_id TEXT NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 96 AND instr(trace_id, char(0))=0),
  job_id TEXT CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER CHECK (attempt>0),
  run_id TEXT CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  test_id TEXT CHECK (length(test_id) BETWEEN 1 AND 96 AND instr(test_id, char(0))=0),
  gateway_call_id TEXT CHECK (length(gateway_call_id) BETWEEN 1 AND 96 AND instr(gateway_call_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 64 AND instr(purpose, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('model', 'mcp', 'knowledge', 'delegation', 'storage', 'compute')),
  subject_id TEXT NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 96 AND instr(subject_id, char(0))=0),
  price_id TEXT CHECK (length(price_id) BETWEEN 1 AND 96 AND instr(price_id, char(0))=0),
  price_ver INTEGER CHECK (price_ver>0),
  authority TEXT NOT NULL CHECK (authority IN ('gateway', 'runtime', 'provider', 'manual')),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'running', 'void', 'succeeded', 'failed', 'unknown')),
  started_ms INTEGER CHECK (started_ms>=0),
  ended_ms INTEGER CHECK (ended_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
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
) STRICT;
CREATE INDEX ix_metered_call_03 ON m_metered_call (tenant_id, team_id, job_id, created_ms);
CREATE INDEX ix_metered_call_04 ON m_metered_call (tenant_id, team_id, actor, created_ms);
CREATE INDEX ix_metered_call_05 ON m_metered_call (tenant_id, team_id, price_id, price_ver);
CREATE INDEX ix_metered_call_06 ON m_metered_call (tenant_id, team_id, test_id);
CREATE INDEX ix_metered_call_07 ON m_metered_call (tenant_id, team_id, gateway_call_id);
CREATE TRIGGER guard_metered_call_update BEFORE UPDATE ON m_metered_call FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.call_id IS NOT NEW.call_id OR OLD.producer IS NOT NEW.producer OR OLD.origin_key IS NOT NEW.origin_key OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.run_id IS NOT NEW.run_id OR OLD.actor IS NOT NEW.actor OR OLD.kind IS NOT NEW.kind OR OLD.authority IS NOT NEW.authority)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_metered_call'); END;

-- 13 · 一个来源对一次独立调用的原始用量报告。运行时和网关可以同时上报且结论可能不同。
CREATE TABLE m_usage_report (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  report_id TEXT NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96 AND instr(report_id, char(0))=0),
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96 AND instr(call_id, char(0))=0),
  source TEXT NOT NULL CHECK (source IN ('gateway', 'runtime', 'provider', 'manual')),
  source_ref TEXT NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 192 AND length(CAST(source_ref AS BLOB))<=512 AND instr(source_ref, char(0))=0),
  stream_id TEXT CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  raw_seq INTEGER CHECK (raw_seq>=0),
  item_kind TEXT CHECK (item_kind IN ('event', 'filtered')),
  body_hash TEXT NOT NULL CHECK (length(body_hash)=64 AND body_hash NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, report_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id) REFERENCES m_metered_call (tenant_id, team_id, call_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, raw_seq, item_kind) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((stream_id IS NULL AND raw_seq IS NULL AND item_kind IS NULL) OR (stream_id IS NOT NULL AND raw_seq IS NOT NULL AND item_kind IS NOT NULL AND item_kind='event'))),
  CONSTRAINT uq_usage_report_01 UNIQUE (tenant_id, team_id, source, source_ref, call_id),
  CONSTRAINT uq_usage_report_03 UNIQUE (tenant_id, team_id, call_id, source, report_id)
) STRICT;
CREATE UNIQUE INDEX uq_usage_report_02 ON m_usage_report (tenant_id, team_id, stream_id, raw_seq, call_id) WHERE stream_id IS NOT NULL;
CREATE INDEX ix_usage_report_04 ON m_usage_report (tenant_id, team_id, call_id, created_ms);
CREATE INDEX ix_usage_report_05 ON m_usage_report (tenant_id, team_id, stream_id, raw_seq, item_kind);
CREATE TRIGGER guard_usage_report_update BEFORE UPDATE ON m_usage_report FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_usage_report'); END;

-- 13 · 一份报告中一项明确提供的指标。缓存命中、输入、输出和总量可能互相包含。
CREATE TABLE m_usage_metric (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  report_id TEXT NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96 AND instr(report_id, char(0))=0),
  metric TEXT NOT NULL CHECK (length(metric) BETWEEN 1 AND 64 AND instr(metric, char(0))=0),
  quantity INTEGER NOT NULL CHECK (quantity>=0),
  unit_code TEXT NOT NULL CHECK (unit_code IN ('token', 'call', 'ms', 'byte', 'byte_ms', 'unit')),
  class TEXT NOT NULL CHECK (class IN ('part', 'total', 'included')),
  estimated INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, report_id, metric),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, report_id) REFERENCES m_usage_report (tenant_id, team_id, report_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (metric<>'total_tokens' OR class='total'),
  CHECK (metric<>'calls' OR unit_code='call'),
  CONSTRAINT uq_usage_metric_01 UNIQUE (tenant_id, team_id, report_id, metric, class)
) STRICT;
CREATE INDEX ix_usage_metric_02 ON m_usage_metric (tenant_id, team_id, metric, created_ms);
CREATE TRIGGER guard_usage_metric_update BEFORE UPDATE ON m_usage_metric FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_usage_metric'); END;

-- 13 · 一笔调用唯一的原始结算选择。同一调用的多份报告只能选一份作账。
CREATE TABLE m_settlement (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96 AND instr(call_id, char(0))=0),
  authority TEXT NOT NULL CHECK (authority IN ('gateway', 'runtime', 'provider', 'manual')),
  report_id TEXT NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96 AND instr(report_id, char(0))=0),
  basis TEXT NOT NULL CHECK (basis IN ('parts', 'total', 'flat')),
  basis_hash TEXT NOT NULL CHECK (length(basis_hash)=64 AND basis_hash NOT GLOB '*[^0-9a-f]*'),
  certainty TEXT NOT NULL CHECK (certainty IN ('actual', 'estimated', 'unpriced', 'free')),
  currency TEXT NOT NULL CHECK (length(currency) BETWEEN 1 AND 3 AND instr(currency, char(0))=0),
  amount_e8 INTEGER CHECK (amount_e8>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, call_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, authority) REFERENCES m_metered_call (tenant_id, team_id, call_id, authority) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, authority, report_id) REFERENCES m_usage_report (tenant_id, team_id, call_id, source, report_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((certainty='unpriced' AND amount_e8 IS NULL) OR (certainty<>'unpriced' AND amount_e8 IS NOT NULL))),
  CHECK (certainty<>'free' OR amount_e8=0),
  CONSTRAINT uq_settlement_01 UNIQUE (tenant_id, team_id, report_id),
  CONSTRAINT uq_settlement_02 UNIQUE (tenant_id, team_id, call_id, report_id, basis)
) STRICT;
CREATE INDEX ix_settlement_03 ON m_settlement (tenant_id, team_id, certainty, created_ms);
CREATE TRIGGER guard_settlement_update BEFORE UPDATE ON m_settlement FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_settlement'); END;

-- 13 · 本次结算实际采用的一个计价指标。报告可保留未入账的总数和重叠缓存。
CREATE TABLE m_settlement_item (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96 AND instr(call_id, char(0))=0),
  report_id TEXT NOT NULL CHECK (length(report_id) BETWEEN 1 AND 96 AND instr(report_id, char(0))=0),
  metric TEXT NOT NULL CHECK (length(metric) BETWEEN 1 AND 64 AND instr(metric, char(0))=0),
  basis TEXT NOT NULL CHECK (basis IN ('parts', 'total', 'flat')),
  class TEXT NOT NULL CHECK (class IN ('part', 'total', 'included')),
  unit_price_e8 INTEGER CHECK (unit_price_e8>=0),
  denominator INTEGER NOT NULL CHECK (denominator>0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, call_id, metric),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, report_id, basis) REFERENCES m_settlement (tenant_id, team_id, call_id, report_id, basis) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, report_id, metric, class) REFERENCES m_usage_metric (tenant_id, team_id, report_id, metric, class) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((basis='parts' AND class='part') OR (basis='total' AND class='total') OR (basis='flat' AND class='part' AND metric='calls')))
) STRICT;
CREATE UNIQUE INDEX uq_settlement_item_01 ON m_settlement_item (tenant_id, team_id, basis, call_id) WHERE basis IN ('total','flat');
CREATE INDEX ix_settlement_item_02 ON m_settlement_item (tenant_id, team_id, report_id, metric, class);
CREATE TRIGGER guard_settlement_item_update BEFORE UPDATE ON m_settlement_item FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_settlement_item'); END;

-- 13 · 一批供应商账单中的一项匹配或更正。供应商晚到与原估算必须并存。
CREATE TABLE m_invoice_line (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  invoice_id TEXT NOT NULL CHECK (length(invoice_id) BETWEEN 1 AND 96 AND instr(invoice_id, char(0))=0),
  line_no INTEGER NOT NULL CHECK (line_no>0),
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96 AND instr(call_id, char(0))=0),
  receipt_id TEXT NOT NULL CHECK (length(receipt_id) BETWEEN 1 AND 192 AND length(CAST(receipt_id AS BLOB))<=512 AND instr(receipt_id, char(0))=0),
  predecessor TEXT CHECK (length(predecessor) BETWEEN 1 AND 192 AND length(CAST(predecessor AS BLOB))<=512 AND instr(predecessor, char(0))=0),
  currency TEXT NOT NULL CHECK (length(currency) BETWEEN 1 AND 3 AND instr(currency, char(0))=0),
  before_e8 INTEGER CHECK (before_e8>=0),
  after_e8 INTEGER NOT NULL CHECK (after_e8>=0),
  delta_e8 INTEGER,
  reviewer TEXT NOT NULL CHECK (length(reviewer) BETWEEN 1 AND 96 AND instr(reviewer, char(0))=0),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, invoice_id, line_no),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id) REFERENCES m_metered_call (tenant_id, team_id, call_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, reviewer) REFERENCES m_team_member (tenant_id, team_id, member_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id, predecessor) REFERENCES m_invoice_line (tenant_id, team_id, call_id, receipt_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (line_no<=500 AND (predecessor IS NULL OR predecessor<>receipt_id)),
  CHECK (((before_e8 IS NULL AND delta_e8 IS NULL) OR (before_e8 IS NOT NULL AND delta_e8 IS NOT NULL AND delta_e8=after_e8-before_e8))),
  CONSTRAINT uq_invoice_line_01 UNIQUE (tenant_id, team_id, call_id, receipt_id)
) STRICT;
CREATE UNIQUE INDEX uq_invoice_line_02 ON m_invoice_line (tenant_id, team_id, call_id) WHERE predecessor IS NULL;
CREATE UNIQUE INDEX uq_invoice_line_03 ON m_invoice_line (tenant_id, team_id, call_id, predecessor) WHERE predecessor IS NOT NULL;
CREATE INDEX ix_invoice_line_04 ON m_invoice_line (tenant_id, team_id, reviewer);
CREATE TRIGGER guard_invoice_line_update BEFORE UPDATE ON m_invoice_line FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_invoice_line'); END;

-- 13 · 一次调用在一条规则下的可回查预留。一笔调用可能同时占团队、岗位和根任务预算。
CREATE TABLE m_budget_hold (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  hold_id TEXT NOT NULL CHECK (length(hold_id) BETWEEN 1 AND 96 AND instr(hold_id, char(0))=0),
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 96 AND instr(rule_id, char(0))=0),
  rule_rev INTEGER NOT NULL CHECK (rule_rev>0),
  window_key TEXT NOT NULL CHECK (length(window_key) BETWEEN 1 AND 192 AND length(CAST(window_key AS BLOB))<=512 AND instr(window_key, char(0))=0),
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 96 AND instr(call_id, char(0))=0),
  hold_no INTEGER NOT NULL CHECK (hold_no>0),
  reserved_units INTEGER NOT NULL CHECK (reserved_units>=0),
  used_units INTEGER CHECK (used_units>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'inflight', 'charged', 'void', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, hold_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id, rule_rev, window_key) REFERENCES m_budget_ledger (tenant_id, rule_id, rule_rev, window_key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, call_id) REFERENCES m_metered_call (tenant_id, team_id, call_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'charged' OR used_units IS NOT NULL),
  CONSTRAINT uq_budget_hold_01 UNIQUE (tenant_id, team_id, call_id, rule_id, hold_no)
) STRICT;
CREATE UNIQUE INDEX uq_budget_hold_02 ON m_budget_hold (tenant_id, team_id, call_id, rule_id) WHERE state<>'void';
CREATE INDEX ix_budget_hold_03 ON m_budget_hold (tenant_id, team_id, state, expires_ms);
CREATE INDEX ix_budget_hold_04 ON m_budget_hold (tenant_id, rule_id, rule_rev, window_key);
CREATE TRIGGER guard_budget_hold_update BEFORE UPDATE ON m_budget_hold FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.hold_id IS NOT NEW.hold_id OR OLD.rule_id IS NOT NEW.rule_id OR OLD.rule_rev IS NOT NEW.rule_rev OR OLD.window_key IS NOT NEW.window_key OR OLD.call_id IS NOT NEW.call_id OR OLD.hold_no IS NOT NEW.hold_no OR OLD.reserved_units IS NOT NEW.reserved_units)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_budget_hold'); END;

COMMIT;
