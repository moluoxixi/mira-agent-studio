-- Mira · 2026-12-21 · 仅供汪伦评审和隔离空库验证，禁止在现有安装执行。无升级或回填动作。
-- 单个执行节点的独立本地日志库。SQLite · 2 张。
-- 未批准的可选模块不因建表而启用。参见同目录上层的《全平台数据库设计》和逐表字典。
PRAGMA foreign_keys = ON;
PRAGMA recursive_triggers = ON;
BEGIN;

-- 18 · 本节点的一次传输执行与本地保存窗口。控制端不能代替节点说明本地还剩哪些回复。
CREATE TABLE m_worker_journal (
  worker_id TEXT NOT NULL CHECK (length(worker_id) BETWEEN 1 AND 96 AND instr(worker_id, char(0))=0),
  scope_hash TEXT NOT NULL CHECK (length(scope_hash)=64 AND scope_hash NOT GLOB '*[^0-9a-f]*'),
  channel_epoch INTEGER NOT NULL CHECK (channel_epoch>0),
  head_seq INTEGER NOT NULL DEFAULT 0 CHECK (head_seq>=0),
  ack_seq INTEGER NOT NULL DEFAULT 0 CHECK (ack_seq>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('opening', 'open', 'closed', 'interrupted')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (worker_id),
  CHECK (ack_seq<=head_seq)
) STRICT;
CREATE INDEX ix_worker_journal_01 ON m_worker_journal (state, expires_ms);

-- 18 · 本节点一帧待确认回复。断线期间仍需顺序补送已落盘回复。
CREATE TABLE m_worker_reply (
  worker_id TEXT NOT NULL CHECK (length(worker_id) BETWEEN 1 AND 96 AND instr(worker_id, char(0))=0),
  seq INTEGER NOT NULL CHECK (seq>0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  key_ref TEXT NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 256 AND length(CAST(key_ref AS BLOB))<=512 AND instr(key_ref, char(0))=0),
  cipher_body BLOB NOT NULL CHECK (length(cipher_body) BETWEEN 1 AND 262144),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (worker_id, seq),
  FOREIGN KEY (worker_id) REFERENCES m_worker_journal (worker_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE TRIGGER guard_worker_reply_update BEFORE UPDATE ON m_worker_reply FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_worker_reply'); END;

COMMIT;
