import { recordChange } from '../../modules/jobs/public.ts'
import { DatabaseSync, backup } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import {
  createReadStream,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  chmodSync,
  lstatSync,
  readdirSync,
} from 'node:fs'
import { check } from '@mira/runner/guards'
import {
  checkRecoveryGuard,
  registerGuard,
  setting,
  saveSetting,
  assertRestoredCurrent,
  latestErasure,
  inventory,
  type Inventory,
} from '../../modules/recovery/public.ts'
import type { WorkItem } from '@mira/domain/web'
import type { Space } from '@mira/domain/types'
import { defaultPlan } from '@mira/domain/recovery'

export async function checksum(path: string) {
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
export async function backupData(
  source: string,
  root: string,
  expires = Date.now() + defaultPlan('sqlite').keepDays * 86400000,
) {
  check(lstatSync(source).isFile(), '备份源必须为本机数据库文件')
  const origin = new DatabaseSync(source)
  try {
    origin.exec('PRAGMA busy_timeout=5000')
    check(
      origin.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='recoverySettings'").get(),
      '请先用当前版本初始化恢复记录，再进行备份',
    )
    assertRestoredCurrent(origin)
    registerGuard(origin, root)
  } finally {
    origin.close()
  }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const created = new Date().toISOString()
  const dir = mkdtempSync(resolve(root, 'mira-' + created.replace(/[.:]/g, '-') + '-'))
  try {
    const target = resolve(dir, 'mira.sqlite')
    const requiresKey = await snapshot(source, target)
    const image = new DatabaseSync(target)
    let original: Inventory, epoch: string
    try {
      // Only the newly created image is changed. Bind the expiry to the
      // checksummed data and remove transient credentials before publication.
      image.exec(
        'PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; BEGIN IMMEDIATE; DELETE FROM sessions; DELETE FROM invites; DELETE FROM skillReceipts;',
      )
      saveSetting(image, 'snapshot', { created, expires })
      image.exec('COMMIT')
      original = inventory(image)
      epoch = latestErasure(image)
    } finally {
      image.close()
    }
    inspect(target)
    const sha256 = await checksum(target)
    const info = { format: 2, created, expires, requiresKey, sha256 }
    writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(info, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    })
    return { dir, ...info, original, epoch, manifest: await checksum(resolve(dir, 'manifest.json')) }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    throw e
  }
}
export async function verifiedSnapshot(dir: string) {
  const manifest = resolve(dir, 'manifest.json'),
    input = resolve(dir, 'mira.sqlite')
  check(
    lstatSync(dir).isDirectory() && lstatSync(input).isFile() && lstatSync(manifest).isFile(),
    '快照路径无效',
  )
  check(
    readdirSync(dir).every((name) => !name.startsWith('mira.sqlite-')),
    '快照存在未核实的数据库附属文件',
  )
  const info = JSON.parse(readFileSync(manifest, 'utf8'))
  check(
    info.format === 2 && (await checksum(input)) === info.sha256,
    '快照版本或文件摘要不匹配，请先隔离核对',
  )
  check(Number.isSafeInteger(info.expires) && info.expires > Date.now(), '快照已到期，禁止恢复')
  inspect(input)
  const image = new DatabaseSync(input, { readOnly: true })
  try {
    const stamp = setting<{ created: string; expires: number }>(image, 'snapshot')
    check(stamp && stamp.created === info.created && stamp.expires === info.expires, '快照清单与数据不匹配')
  } finally {
    image.close()
  }
  return input
}
export async function restoreData(dir: string, target: string, live?: DatabaseSync) {
  const input = await verifiedSnapshot(dir)
  // Requiring a new directory protects both the live workspace and the original snapshot.
  mkdirSync(target, { mode: 0o700 })
  try {
    const file = resolve(target, 'mira.sqlite')
    const requiresKey = await snapshot(input, file)
    const db = new DatabaseSync(file)
    try {
      db.exec('BEGIN IMMEDIATE')
      checkRecoveryGuard(db, dirname(dir), live)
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

function pauseJobs(db: DatabaseSync) {
  const save = db.prepare("UPDATE jobs SET status='paused',due=NULL,updated=?,body=? WHERE id=?")
  const at = Date.now()
  for (const row of db
    .prepare("SELECT id,body FROM jobs WHERE status IN ('approval','scheduled','queued','running','paused')")
    .all()) {
    const j = JSON.parse(String(row.body)) as WorkItem
    j.status = 'paused'
    j.pauseReason = 'manual'
    j.updated = at
    j.error = '已从备份恢复，请先核对业务回执、权限与执行进度，禁止重复派单'
    delete j.approvedBy
    delete j.assignedReviewer
    delete j.approvalSeal
    delete j.deadline
    for (const step of [...(j.progress?.steps || []), ...(j.actions || [])]) {
      if (step.status === 'done') continue
      if (step.status === 'ready' || step.status === 'review') step.status = 'expired'
      if (step.status === 'running' && (step.kind === 'operation' || step.kind === 'agent')) {
        step.status = 'uncertain'
        step.detail = '恢复时送达情况未知，请人工核对，勿重复派发'
      }
      delete step.proof
      delete step.approvedBy
      delete step.approvedAt
    }
    save.run(at, JSON.stringify(j), row.id)
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='jobEvents'").get())
      recordChange(db, j, JSON.parse(String(row.body)))
  }
  db.exec(
    "UPDATE conversations SET body=json_set(body,'$.status','paused') WHERE json_extract(body,'$.status') IN ('approval','scheduled','queued','running')",
  )
}

export function pauseRestored(db: DatabaseSync): void {
  if (!db.isTransaction) {
    db.exec('BEGIN IMMEDIATE')
    try {
      pauseRestored(db)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return
  }
  const has = (name: string) =>
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
  db.exec('DELETE FROM sessions; DELETE FROM invites;')
  if (has('skillReceipts')) db.exec('DELETE FROM skillReceipts')
  // Both the team and the recipient must opt in again. Receipts remain
  // durable so an uncertain delivery cannot become a fresh send.
  if (has('noticeRoutes')) db.exec('DELETE FROM noticeRoutes')
  if (has('terminalNotices')) db.exec("UPDATE terminalNotices SET state='blocked' WHERE state<>'done'")
  if (has('noticeDeliveries')) db.exec("UPDATE noticeDeliveries SET status='unknown' WHERE status='sending'")
  if (has('recoverySettings')) {
    if (setting(db, 'guard')) saveSetting(db, 'restored', true)
    db.exec(`
    DELETE FROM recoveryCopies;
    DELETE FROM recoverySettings WHERE id IN ('handover','running','schedule','snapshot');
    UPDATE recoverySettings SET body=json_set(body,'$.plan.enabled',json('false')) WHERE id='policy';
  `)
  }
  // Previous approvals and schedules must not trigger external side effects.
  if (has('staffPlans'))
    db.exec(`
    UPDATE staffPlans SET due=NULL,body=json_set(json_remove(body,'$.eventKey','$.epoch'),'$.active',json('false'),'$.error','备份恢复，待重新启用','$.rev',json_extract(body,'$.rev')+1) WHERE due IS NOT NULL OR json_extract(body,'$.repeat')='event' OR json_extract(body,'$.active')=1;
    UPDATE staffCases SET alarm=NULL,body=json_set(body,'$.status','failed','$.jobStatus','paused','$.rev',json_extract(body,'$.rev')+1) WHERE json_extract(body,'$.status')='working';
  `)
  if (has('quality'))
    db.exec(
      `UPDATE quality SET due=NULL,body=json_set(json_remove(body,'$.nextTest','$.nextReview'),'$.warning','备份恢复，定期复测和评审已暂停') WHERE kind='policy' AND due IS NOT NULL`,
    )
  if (has('operations'))
    db.exec(
      `UPDATE operations SET body=json_set(body,'$.state','unknown') WHERE json_extract(body,'$.state')='sending'`,
    )
  if (has('jobs')) pauseJobs(db)
  if (has('jobLeases')) db.exec('UPDATE jobLeases SET until=0')
  const save = db.prepare('UPDATE spaces SET body=? WHERE id=?')
  for (const row of db
    .prepare("SELECT id,body FROM spaces WHERE json_array_length(body,'$.reviews')>0")
    .all()) {
    const team = JSON.parse(String(row.body)) as Space
    for (const review of team.reviews || [])
      if (review.status === 'pending') {
        review.status = 'expired'
        review.reason = '备份恢复，请重新提交审批'
        review.decided = Date.now()
      }
    save.run(JSON.stringify(team), row.id)
  }
}
