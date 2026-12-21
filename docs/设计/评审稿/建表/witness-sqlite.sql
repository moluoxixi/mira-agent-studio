-- Mira · 2026-12-21 · 仅供汪伦评审和隔离空库验证，禁止在现有安装执行。无升级或回填动作。
-- 独立故障域的见证库。禁止与控制库一起恢复。SQLite · 2 张。
-- 未批准的可选模块不因建表而启用。参见同目录上层的《全平台数据库设计》和逐表字典。
PRAGMA foreign_keys = ON;
PRAGMA recursive_triggers = ON;
BEGIN;

-- 18 · 独立故障域中一条可重放核实的事实。控制库备份后仍可能发生发单、停用和删除。
CREATE TABLE m_witness_entry (
  ledger_id TEXT NOT NULL CHECK (length(ledger_id) BETWEEN 1 AND 96 AND instr(ledger_id, char(0))=0),
  seq INTEGER NOT NULL CHECK (seq>0),
  entry_key TEXT NOT NULL CHECK (length(entry_key) BETWEEN 1 AND 192 AND length(CAST(entry_key AS BLOB))<=512 AND instr(entry_key, char(0))=0),
  installation_id TEXT NOT NULL CHECK (length(installation_id) BETWEEN 1 AND 96 AND instr(installation_id, char(0))=0),
  writer_epoch INTEGER NOT NULL CHECK (writer_epoch>0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64 AND instr(kind, char(0))=0),
  original_key TEXT NOT NULL CHECK (length(original_key) BETWEEN 1 AND 192 AND length(CAST(original_key AS BLOB))<=512 AND instr(original_key, char(0))=0),
  payload_ref TEXT NOT NULL CHECK (length(payload_ref) BETWEEN 1 AND 256 AND length(CAST(payload_ref AS BLOB))<=512 AND instr(payload_ref, char(0))=0),
  prev_hash TEXT NOT NULL CHECK (length(prev_hash)=64 AND prev_hash NOT GLOB '*[^0-9a-f]*'),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (ledger_id, seq),
  CONSTRAINT uq_witness_entry_01 UNIQUE (ledger_id, entry_key)
) STRICT;
CREATE INDEX ix_witness_entry_02 ON m_witness_entry (ledger_id, scope_hash, original_key);
CREATE TRIGGER guard_witness_entry_update BEFORE UPDATE ON m_witness_entry FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_witness_entry'); END;
CREATE TRIGGER guard_witness_entry_delete BEFORE DELETE ON m_witness_entry FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_witness_entry'); END;

-- 18 · 一个经独立核验的备份或停写截止点。只看最新条目无法识别末尾缺段。
CREATE TABLE m_witness_cut (
  ledger_id TEXT NOT NULL CHECK (length(ledger_id) BETWEEN 1 AND 96 AND instr(ledger_id, char(0))=0),
  cut_no INTEGER NOT NULL CHECK (cut_no>0),
  through_seq INTEGER NOT NULL CHECK (through_seq>0),
  kind TEXT NOT NULL CHECK (kind IN ('backup', 'freeze', 'restore')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (ledger_id, cut_no),
  FOREIGN KEY (ledger_id, through_seq) REFERENCES m_witness_entry (ledger_id, seq) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE TRIGGER guard_witness_cut_update BEFORE UPDATE ON m_witness_cut FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_witness_cut'); END;
CREATE TRIGGER guard_witness_cut_delete BEFORE DELETE ON m_witness_cut FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_witness_cut'); END;

COMMIT;
