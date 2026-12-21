import { DatabaseSync } from 'node:sqlite'
import { spaceAvailable } from '@mira/runner/space'
import { resolve } from 'node:path'
import { check, required, allow } from '@mira/runner/guards'
import type { Reply } from '@mira/runner/worker-wire'

type Row = { id: string; scope: string; state: string; expires: number; ack: number; head: number }
// This is a bounded receipt ledger on the worker host, outside the disposable
// sandbox. It never accepts a prompt, model reply, access key, or action data.
export class WorkerLog {
  private db: DatabaseSync
  private dir: string
  constructor(dir: string) {
    this.dir = dir
    this.db = new DatabaseSync(resolve(dir, 'delivery.sqlite'))
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      PRAGMA max_page_count=16384;
      CREATE TABLE IF NOT EXISTS localRuns(id TEXT PRIMARY KEY,scope TEXT,state TEXT,expires INTEGER,ack INTEGER,head INTEGER);
      CREATE TABLE IF NOT EXISTS replies(id TEXT,seq INTEGER,body TEXT,PRIMARY KEY(id,seq));
      CREATE INDEX IF NOT EXISTS expire_local ON localRuns(expires);
      CREATE TRIGGER IF NOT EXISTS purge_frames AFTER DELETE ON localRuns BEGIN DELETE FROM replies WHERE id=OLD.id; END;
      UPDATE localRuns SET state='interrupted' WHERE state IN ('opening','active');`)
    this.sweep()
  }
  sweep(now = Date.now()) {
    this.db.prepare("DELETE FROM localRuns WHERE expires<? AND state='released'").run(now - 86400000)
  }
  start(id: string, scope: string, expires: number) {
    check(
      spaceAvailable(this.dir) &&
        Number(this.db.prepare('SELECT count(*) AS n FROM localRuns').get()?.n) < 20000,
      '执行节点暂存空间不足，请先核对投递进度',
      507,
    )
    this.db.prepare("INSERT INTO localRuns VALUES (?,?,'opening',?,0,0)").run(id, scope, expires)
  }
  find(id: string, scope: string) {
    const row = this.db.prepare('SELECT * FROM localRuns WHERE id=?').get(id) as Row | undefined
    if (row) allow(row.scope === scope)
    return row
  }
  read(id: string, scope: string) {
    return required(this.find(id, scope))
  }
  state(id: string, state: 'active' | 'released' | 'interrupted' | 'pending') {
    this.db.prepare('UPDATE localRuns SET state=? WHERE id=?').run(state, id)
  }
  record(id: string, reply: Reply) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const count = this.db
        .prepare("UPDATE localRuns SET head=? WHERE id=? AND head=? AND state='active'")
        .run(reply.seq, id, reply.seq - 1)
      check(count.changes === 1 && reply.seq <= 18, '回执次序无效', 409)
      this.db.prepare('INSERT INTO replies VALUES(?,?,?)').run(id, reply.seq, JSON.stringify(reply))
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  page(id: string, scope: string, after: number) {
    const row = this.read(id, scope)
    check(Number.isSafeInteger(after) && after >= 0 && after <= row.head, '回执游标无效', 409)
    const events = this.db
      .prepare('SELECT body FROM replies WHERE id=? AND seq>? ORDER BY seq')
      .all(id, after)
      .map((r) => JSON.parse(String(r.body)) as Reply)
    return { state: row.state, head: row.head, ack: row.ack, events }
  }
  ack(id: string, scope: string, seq: number) {
    const r = this.read(id, scope)
    check(Number.isSafeInteger(seq) && seq >= 0 && seq <= r.head, '确认游标无效', 409)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('UPDATE localRuns SET ack=max(ack,?) WHERE id=?').run(seq, id)
      this.db.prepare('DELETE FROM replies WHERE id=? AND seq<=?').run(id, seq)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return { ack: Math.max(r.ack, seq) }
  }
  close() {
    this.db.close()
  }
}
