-- Mira · 2026-12-21 · 仅供汪伦评审和隔离空库验证，禁止在现有安装执行。无升级或回填动作。
-- 独立故障域的见证库。禁止与控制库一起恢复。PostgreSQL · 2 张。
-- 未批准的可选模块不因建表而启用。参见同目录上层的《全平台数据库设计》和逐表字典。
BEGIN;

-- 评审用约束。新建空 schema 中定义，业务写入角色不拥有停用触发器的权限。
CREATE FUNCTION m_protect_fact() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  RAISE EXCEPTION 'protected fact: %', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$guard$;

-- 18 · 独立故障域中一条可重放核实的事实。控制库备份后仍可能发生发单、停用和删除。
CREATE TABLE m_witness_entry (
  ledger_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(ledger_id) BETWEEN 1 AND 96),
  seq BIGINT NOT NULL CHECK (seq>0),
  entry_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(entry_key) BETWEEN 1 AND 192 AND octet_length(entry_key)<=512),
  installation_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96),
  writer_epoch BIGINT NOT NULL CHECK (writer_epoch>0),
  scope_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  original_key VARCHAR(192) COLLATE "C" NOT NULL CHECK (length(original_key) BETWEEN 1 AND 192 AND octet_length(original_key)<=512),
  payload_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(payload_ref) BETWEEN 1 AND 256 AND octet_length(payload_ref)<=512),
  prev_hash VARCHAR(64) COLLATE "C" NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  digest VARCHAR(64) COLLATE "C" NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (ledger_id, seq),
  CONSTRAINT uq_witness_entry_01 UNIQUE (ledger_id, entry_key)
);
CREATE INDEX ix_witness_entry_02 ON m_witness_entry (ledger_id, scope_hash, original_key);
CREATE TRIGGER guard_witness_entry_update BEFORE UPDATE ON m_witness_entry FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_witness_entry_delete BEFORE DELETE ON m_witness_entry FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

-- 18 · 一个经独立核验的备份或停写截止点。只看最新条目无法识别末尾缺段。
CREATE TABLE m_witness_cut (
  ledger_id VARCHAR(96) COLLATE "C" NOT NULL CHECK (length(ledger_id) BETWEEN 1 AND 96),
  cut_no BIGINT NOT NULL CHECK (cut_no>0),
  through_seq BIGINT NOT NULL CHECK (through_seq>0),
  kind VARCHAR(64) COLLATE "C" NOT NULL CHECK (kind IN ('backup', 'freeze', 'restore')),
  proof_ref VARCHAR(256) COLLATE "C" NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND octet_length(proof_ref)<=512),
  created_ms BIGINT NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (ledger_id, cut_no),
  FOREIGN KEY (ledger_id, through_seq) REFERENCES m_witness_entry (ledger_id, seq) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TRIGGER guard_witness_cut_update BEFORE UPDATE ON m_witness_cut FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();
CREATE TRIGGER guard_witness_cut_delete BEFORE DELETE ON m_witness_cut FOR EACH ROW
  EXECUTE FUNCTION m_protect_fact();

COMMIT;
