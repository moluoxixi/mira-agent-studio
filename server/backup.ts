import { DatabaseSync, backup } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import {
  createReadStream,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  chmodSync,
} from 'node:fs'
import { check } from './core.ts'

async function checksum(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
function inspect(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const result = db.prepare('PRAGMA integrity_check').all()
    check(result.length === 1 && result[0].integrity_check === 'ok', '数据库完整性检查失败')
    check(
      db
        .prepare(
          "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('spaces','accounts','runs')",
        )
        .get()?.n === 3,
      '找不到 Mira 核心数据表',
    )
    return Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='connections'").get() &&
      db.prepare("SELECT 1 FROM connections WHERE secret<>'' LIMIT 1").get(),
    )
  } finally {
    db.close()
  }
}
async function snapshot(from: string, to: string) {
  const db = new DatabaseSync(from, { readOnly: true })
  try {
    await backup(db, to)
  } finally {
    db.close()
  }
  chmodSync(to, 0o600)
  return inspect(to)
}
// Never copy the application's master key or environment into a data snapshot.
export async function backupData(source: string, root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(resolve(root, 'mira-' + new Date().toISOString().replace(/[.:]/g, '-') + '-'))
  try {
    const target = resolve(dir, 'mira.sqlite')
    const requiresKey = await snapshot(source, target)
    const sha256 = await checksum(target)
    const info = { format: 1, created: new Date().toISOString(), requiresKey, sha256 }
    writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(info, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
    return { dir, ...info }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    throw e
  }
}
export async function verifiedSnapshot(dir: string) {
  const info = JSON.parse(readFileSync(resolve(dir, 'manifest.json'), 'utf8'))
  const input = resolve(dir, 'mira.sqlite')
  check(info.format === 1 && (await checksum(input)) === info.sha256, '快照版本或文件摘要不匹配')
  inspect(input)
  return input
}
export async function restoreData(dir: string, target: string) {
  const input = await verifiedSnapshot(dir)
  // Requiring a new directory protects both the live workspace and the original snapshot.
  mkdirSync(target, { mode: 0o700 })
  try {
    const file = resolve(target, 'mira.sqlite')
    const requiresKey = await snapshot(input, file)
    const db = new DatabaseSync(file)
    try {
      // Sessions and outstanding invitations are invalid in a recovered environment.
      db.exec('BEGIN IMMEDIATE')
      pauseRestored(db)
      db.exec('COMMIT')
    } finally {
      db.close()
    }
    inspect(file)
    return { dir: target, requiresKey }
  } catch (e) {
    rmSync(target, { recursive: true, force: true })
    throw e
  }
}

export function pauseRestored(db: DatabaseSync) {
  db.exec('DELETE FROM sessions; DELETE FROM invites;')
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='skillReceipts'").get())
    db.exec('DELETE FROM skillReceipts')
  // Previous approvals and schedules must not trigger external side effects.
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staffPlans'").get()) {
    db.exec(`
      UPDATE staffPlans SET due=NULL,body=json_set(json_remove(body,'$.eventKey','$.epoch'),'$.active',json('false'),'$.error','备份恢复，待重新启用','$.rev',json_extract(body,'$.rev')+1) WHERE due IS NOT NULL OR json_extract(body,'$.repeat')='event';
      UPDATE staffCases SET body=json_set(body,'$.status','failed','$.jobStatus','paused','$.rev',json_extract(body,'$.rev')+1) WHERE json_extract(body,'$.status')='working';
    `)
  }
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='jobs'").get()) {
    db.exec(
      "UPDATE jobs SET status='paused',body=json_set(json_remove(body,'$.approvedBy'),'$.status','paused','$.error','备份已恢复，请核对后重新运行') WHERE status IN ('approval','scheduled','queued','running'); UPDATE conversations SET body=json_set(body,'$.status','paused') WHERE json_extract(body,'$.status') IN ('approval','scheduled','queued','running');",
    )
  }
}
