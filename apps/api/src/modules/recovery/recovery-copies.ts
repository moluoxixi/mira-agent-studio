import { basename, resolve } from 'node:path'
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { RecoveryCheck, RecoveryEvent, RecoveryPlan, StorageMode } from '@mira/domain/recovery'
import { Store } from '../../infrastructure/storage/store.ts'
import { tables } from '../../infrastructure/storage/tables.ts'
import { archiveProjection, restoreProjection } from '../../infrastructure/storage/central-backup.ts'
import { backupData, checksum, restoreData } from '../../infrastructure/storage/backup.ts'
import { check, digest, uid, AppError } from '@mira/runner/guards'
import { checkRecoveryGuard, latestErasure } from './recovery-ledger.ts'
import {
  canSignIn,
  currentChecks,
  databasePath,
  modeOf,
  profile,
  schemaOf,
  verifyDrill,
  verifyKeys,
  type Inventory,
  type BackupSource,
} from './recovery-checks.ts'

type Copy = {
  epoch: string
  mode: StorageMode
  root: string
  name: string
  sha: string
  manifest?: string
  original: Inventory
  schema: string
  profile: string
}
type Candidate = { id: string; at: number; expires: number; copy: Copy }
export type Outcome = Omit<RecoveryEvent, 'id' | 'at' | 'kind' | 'trigger'>
const root = () => resolve(process.env.MIRA_BACKUP_DIR || 'backups')
const day = 86400000
export function candidates(store: Store, now: number, expired = false): Candidate[] {
  const condition = expired
    ? "expires<=? ORDER BY COALESCE(json_extract(body,'$.heldAt'),0),expires LIMIT 32"
    : 'expires>? ORDER BY at DESC,rowid DESC'
  return store.db
    .prepare('SELECT * FROM recoveryCopies WHERE ' + condition)
    .all(now)
    .map((r) => ({
      id: String(r.id),
      at: Number(r.at),
      expires: Number(r.expires),
      copy: JSON.parse(String(r.body)),
    }))
}
// Resolve only server-created random names under this deployment's current
// root. A relocated volume, symlink or modified entry requires manual review.
function pathOf(c: Copy) {
  const folder = root()
  check(digest(folder) === c.root && lstatSync(folder).isDirectory(), '备份目录已变化，请核对原位置')
  check(
    c.mode === 'central'
      ? /^mira-central-[0-9a-f]{32}\.mira$/.test(c.name)
      : /^mira-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[\w-]{6}$/.test(c.name),
    '备份编号异常',
  )
  return resolve(folder, c.name)
}
async function verifyFile(copy: Copy) {
  const path = pathOf(copy)
  if (copy.mode === 'central') {
    check(lstatSync(path).isFile() && (await checksum(path)) === copy.sha, '中心快照已损坏')
  } else {
    check(lstatSync(path).isDirectory(), '快照目录异常')
    const db = resolve(path, 'mira.sqlite'),
      manifest = resolve(path, 'manifest.json')
    check(
      lstatSync(db).isFile() &&
        lstatSync(manifest).isFile() &&
        (await checksum(db)) === copy.sha &&
        (await checksum(manifest)) === copy.manifest,
      '本机快照已损坏',
    )
  }
  return path
}
export async function makeBackup(store: BackupSource, p: RecoveryPlan) {
  const mode = modeOf(store),
    folder = root(),
    source = databasePath(store.db)
  check(!existsSync(folder) || lstatSync(folder).isDirectory(), '备份目录无效')
  check(store.db.prepare('SELECT 1 FROM accounts LIMIT 1').get(), '没有可恢复的账号')
  const base = { mode, root: digest(folder), schema: schemaOf(store.db, tables), profile: profile(mode) }
  verifyKeys(store.db, source, !!store.control)
  const expires = Date.now() + p.keepDays * day
  let copy: Copy,
    at: number,
    count: number | undefined,
    requiresKey = false
  if (store.control) {
    const image = await archiveProjection(store, folder, expires)
    at = image.at
    count = image.count
    copy = {
      ...base,
      epoch: image.epoch,
      name: basename(image.file),
      sha: await checksum(image.file),
      original: image.original,
    }
  } else {
    check(source, '当前为临时内存库，无法创建本机文件快照')
    const image = await backupData(source, folder, expires)
    at = Date.parse(image.created)
    requiresKey = image.requiresKey
    copy = {
      ...base,
      epoch: image.epoch,
      name: basename(image.dir),
      sha: image.sha256,
      original: image.original,
      manifest: image.manifest,
    }
  }
  try {
    store.db
      .prepare('INSERT INTO recoveryCopies VALUES(?,?,?,?)')
      .run(uid(), at, expires, JSON.stringify(copy))
  } catch (error) {
    // Do not leave an untracked data copy when catalogue registration fails.
    await removeOwned(copy)
    throw error
  }
  const current = copy.epoch === latestErasure(store.db)
  const outcome: Outcome = {
    ok: current,
    message: !current
      ? '备份期间发生删除或撤权，请重新备份'
      : mode === 'central'
        ? '中心加密快照已写入，包含已加载的对象内容'
        : '本机快照已写入，数据库完整性检查通过',
    snapshotAt: at,
    expires,
  }
  return { outcome, location: resolve(folder, copy.name), count, requiresKey }
}

async function removeOwned(copy: Copy) {
  const path = await verifyFile(copy)
  if (copy.mode === 'central') unlinkSync(path)
  else {
    // Refuse unexpected entries. Never recursively delete a backup tree.
    const names = readdirSync(path)
    check(
      names.length === 2 &&
        names.every(
          (n) => ['mira.sqlite', 'manifest.json'].includes(n) && lstatSync(resolve(path, n)).isFile(),
        ),
    )
    for (const n of names) unlinkSync(resolve(path, n))
    rmdirSync(path)
  }
}

export async function expireCopies(store: Store, now = Date.now()): Promise<Outcome> {
  let removed = 0,
    held = 0
  for (const c of candidates(store, now, true)) {
    try {
      await removeOwned(c.copy)
      store.db.prepare('DELETE FROM recoveryCopies WHERE id=?').run(c.id)
      removed++
    } catch {
      // A damaged batch must not permanently block newer expirations.
      store.db.prepare("UPDATE recoveryCopies SET body=json_set(body,'$.heldAt',?) WHERE id=?").run(now, c.id)
      held++
    }
  }
  return {
    ok: !held,
    message:
      '已清理 ' +
      removed +
      ' 份到期快照' +
      (held ? '，另有 ' + held + ' 份缺失、被改动或不可写，请核对备份介质后重试' : ''),
  }
}

async function examine(store: Store, c: Candidate, operator?: string) {
  const input = await verifyFile(c.copy)
  const mode = modeOf(store)
  check(c.copy.mode === mode, '部署方式与备份不符')
  const folder = mkdtempSync(resolve(tmpdir(), 'mira-restore-drill-'))
  let test: Store | undefined
  try {
    const target = resolve(folder, 'isolated')
    if (mode === 'sqlite') await restoreData(input, target, store.db)
    test = new Store(mode === 'sqlite' ? resolve(target, 'mira.sqlite') : ':memory:', () => [])
    test.telemetry = undefined
    if (mode === 'central') await restoreProjection(test, input, false, store.db)
    else {
      verifyKeys(test.db, databasePath(store.db), false)
      test.recoverInterruptedRuns()
      test.knowledge.rebuild()
    }
    const db = test.db
    checkRecoveryGuard(db, root(), store.db, mode === 'central')
    check(c.expires > Date.now(), '快照已到期')
    const matches = c.copy.schema === schemaOf(db, tables) && c.copy.schema === schemaOf(store.db, tables)
    const sameConfig = c.copy.profile === profile(mode)
    const checks: RecoveryCheck[] = [
      {
        label: '表结构兼容',
        ok: matches,
        detail: matches ? '快照、当前库与演练库结构一致' : '检测到表结构变化，请先验证迁移脚本',
      },
      {
        label: '部署配置',
        ok: sameConfig,
        detail: sameConfig ? '身份、队列、存储及换票配置摘要一致' : '部署配置已变化，请复核后重新备份',
      },
      { label: '删除与撤权', ok: true, detail: '快照、当前数据库和独立记录一致' },
      ...verifyDrill(db, c.copy.original),
    ]
    if (operator) {
      const login = test.registry.operator(operator) && canSignIn(db, operator)
      checks.push({
        label: '恢复后管理员登录',
        ok: login,
        detail: login ? '恢复副本的管理员账号与登录配置可用' : '请在绑定管理员登录后重新备份',
      })
    }
    return checks
  } finally {
    try {
      test?.db.close()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }
}
export async function drill(
  store: Store,
  user: string,
  p: RecoveryPlan,
  preflight: boolean,
): Promise<Outcome> {
  const start = Date.now()
  const checks = preflight ? currentChecks(store, user) : []
  let skipped = 0,
    blocked = false
  const list = candidates(store, start)
  for (const c of list) {
    try {
      if (c.copy.epoch !== latestErasure(store.db)) {
        blocked = true
        skipped++
        continue
      }
      const results = await examine(store, c, preflight ? user : undefined)
      const recoveryMs = Date.now() - start,
        lossMs = start - c.at
      const integrity = results.every((x) => x.ok)
      if (!integrity && list.length > skipped + 1) {
        skipped++
        continue
      }
      checks.push(
        ...results,
        {
          label: '数据丢失窗口',
          ok: lossMs >= 0 && lossMs <= p.lossMinutes * 60000,
          detail: '实测 ' + (lossMs / 1000).toFixed(2) + ' 秒，目标 ≤ ' + p.lossMinutes + ' 分钟',
        },
        {
          label: '隔离恢复耗时',
          ok: recoveryMs <= p.recoveryMinutes * 60000,
          detail: '实测 ' + recoveryMs + ' 毫秒，目标 ≤ ' + p.recoveryMinutes + ' 分钟',
        },
      )
      const ok = checks.every((x) => x.ok)
      return {
        ok,
        checks,
        skipped,
        recoveryMs,
        lossMs,
        snapshotAt: c.at,
        message:
          (skipped ? '已跳过 ' + skipped + ' 份不可用快照。' : '') +
          (ok
            ? preflight
              ? '升级预检通过，请另存旧版本及配置后再切换'
              : '隔离恢复通过，演练副本已清理'
            : '存在未达标项目，请暂缓升级并核对'),
      }
    } catch (e) {
      if (e instanceof AppError && e.message.includes('删除或撤权')) blocked = true
      skipped++
    }
  }
  return {
    ok: false,
    checks,
    skipped,
    recoveryMs: Date.now() - start,
    message: blocked
      ? '删除或撤权记录不一致，禁止直接上线。请从当前库重新备份，或在隔离环境人工清理并复核授权'
      : skipped
        ? '没有通过校验的快照，请检查文件、版本和原密钥后重新备份'
        : '没有未到期的受管快照，请先创建备份',
  }
}
