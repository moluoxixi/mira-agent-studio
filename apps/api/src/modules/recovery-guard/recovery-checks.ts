import {
  beginWrite,
  checkUpgradeProbe,
  createUpgradeProbe,
  foreignKeyCheck,
  hasUpgradeProbe,
  integrityCheck,
  mainFile,
  rollbackWrite,
  tableExists,
  tableInfo,
} from '../../infrastructure/storage/schema.ts'
import { recoveryGuardQueries } from './repository.generated.ts'
import { createHash } from 'node:crypto'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import type { Space } from '@mira/domain/types'
import type { RecoveryCheck, StorageMode } from '@mira/domain/recovery'
import { check, fingerprint } from '@mira/runner/guards'
import { Registry, targets } from '../connections/public.ts'
import { setting, recoveryOperator } from './recovery-ledger.ts'
import { recoveryTables } from '../../infrastructure/storage/tables.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

export function databasePath(db: Connection) {
  return String(mainFile(db)?.file || '')
}
function hasTable(db: Connection, table: string) {
  return !!tableExists(db, table)
}
export function modeOf(store: Pick<Workspace, 'control'>): StorageMode {
  return store.control ? 'central' : 'sqlite'
}
export function profile(mode: StorageMode) {
  const env = process.env
  return fingerprint([
    mode,
    env.MIRA_ORIGIN,
    env.MIRA_REQUIRE_LOGIN,
    env.MIRA_OIDC_ISSUER,
    env.MIRA_OIDC_CLIENT_ID,
    env.MIRA_STORAGE_ID,
    env.MIRA_S3_BUCKET,
    env.MIRA_REDIS_HOST,
    env.MIRA_OPERATORS,
    targets().sort(),
  ])
}
export function canSignIn(db: Connection, user: string) {
  const row = recoveryGuardQueries(db).getAccountsLoginSecretById({ id: user })
  if (!row?.login) return false
  if (String(row.login).startsWith('sso/'))
    return !!(
      process.env.MIRA_OIDC_ISSUER &&
      process.env.MIRA_OIDC_CLIENT_ID &&
      recoveryGuardQueries(db).hasFederationByIssuerUser({ issuer: process.env.MIRA_OIDC_ISSUER, user })
    )
  return typeof row.secret === 'string' && /^[\w-]+:[0-9a-f]{128}$/.test(row.secret)
}
export function verifyKeys(db: Connection, source: string, central: boolean) {
  if (central || process.env.MIRA_MASTER_KEY)
    check(Buffer.from(process.env.MIRA_MASTER_KEY || '', 'base64').byteLength === 32, '请检查主密钥')
  // A fresh registry deliberately bypasses a running process's cached key.
  new Registry(db, source || ':memory:', recoveryOperator).verifySecrets()
}

// Only one-way summaries are persisted. UIs receive the outcome, never private
// task IDs, prompts, principals, business amounts, credentials or the hashes.
export function inventory(db: Connection) {
  const groups = [
    '成员与登录',
    '授权与连接',
    '未发布草稿',
    '已发布版本',
    '账单',
    '记忆',
    '待办',
    '业务回执',
    '知识原文',
  ]
  const hashes = groups.map(() => createHash('sha256'))
  function add(index: number, value: unknown) {
    hashes[index].update(JSON.stringify(value) + '\n')
  }
  for (const row of recoveryGuardQueries(db).scanAccounts({})) add(0, row)
  for (const row of recoveryGuardQueries(db).scanMembershipsUserTeam({})) add(0, row)
  for (const row of recoveryGuardQueries(db).scanFederation({})) add(0, row)
  for (const row of recoveryGuardQueries(db).scanConnections({})) add(1, row)
  for (const row of recoveryGuardQueries(db).scanBillingEntries({})) add(4, row)
  for (const row of recoveryGuardQueries(db).scanStaffMemories({})) add(5, row)
  for (const row of recoveryGuardQueries(db).scanDocuments({})) add(8, row)
  for (const row of recoveryGuardQueries(db).scanGatewayReceipts({})) add(7, row)
  for (const row of recoveryGuardQueries(db).scanSpacesBody({})) {
    const t = JSON.parse(String(row.body)) as Space
    add(0, [t.id, t.members])
    add(1, [t.id, t.business, t.egress, t.models, t.services, t.employees, t.skills, t.environments])
    for (const a of t.agents) {
      add(2, [t.id, a.id, a.rev, a.draft, a.checks])
      add(3, [t.id, a.id, a.live, a.pilot, a.releases, a.revoked])
    }
  }
  // Pending charges, outstanding deliveries and execution state deliberately
  // change during recovery. Compare stable facts and check suspension separately.
  for (const row of recoveryGuardQueries(db).scanBillingCalls({})) {
    const b = JSON.parse(String(row.body))
    add(
      4,
      ['running', 'reserved', 'void'].includes(b.status) || b.pending
        ? [row.team, row.id, row.run, row.root, row.at, b.kind, b.service, b.price]
        : row,
    )
  }
  for (const row of recoveryGuardQueries(db).scanJobs({})) {
    const b = JSON.parse(String(row.body))
    add(6, [
      row.id,
      row.team,
      row.user,
      row.session,
      b.created,
      b.messageId,
      b.agent,
      b.v,
      b.text,
      b.files,
      b.answer,
      b.operation,
      b.progress?.steps?.map((s: Record<string, unknown>) => [
        s.id,
        s.remoteId,
        s.status === 'done' ? s.result : null,
      ]),
    ])
  }
  for (const row of recoveryGuardQueries(db).scanOperations({})) {
    const o = JSON.parse(String(row.body))
    if (o.state === 'sending') o.state = 'unknown'
    add(7, [row.id, row.team, row.job, row.request, o])
  }
  if (hasTable(db, 'noticeDeliveries')) {
    for (const row of recoveryGuardQueries(db).scanNoticeDeliveries({})) {
      add(7, ['notice', { ...row, status: row.status === 'sending' ? 'unknown' : row.status }])
    }
  }
  if (hasTable(db, 'terminalNotices')) {
    for (const row of recoveryGuardQueries(db).scanTerminalNotices({}))
      add(7, ['terminal', { ...row, state: row.state === 'done' ? 'done' : 'blocked' }])
  }
  return Object.fromEntries(groups.map((name, i) => [name, hashes[i].digest('hex')]))
}
export type Inventory = ReturnType<typeof inventory>

export function schemaOf(db: Connection, tables: readonly string[]) {
  return fingerprint(
    [...new Set([...tables, ...recoveryTables])].sort().map((t) => {
      const fields = tableInfo(db, t)
      check(fields.length, '缺少数据表')
      return [t, fields]
    }),
  )
}
function safeCheck(label: string, passed: string, failed: string, fn: () => unknown): RecoveryCheck {
  try {
    if (fn()) return { label, ok: true, detail: passed }
  } catch {
    /* Do not expose raw database, connection or filesystem errors. */
  }
  return { label, ok: false, detail: failed }
}
export function currentChecks(store: Workspace, user: string): RecoveryCheck[] {
  const db = store.db
  return [
    safeCheck(
      '管理员登录与交接',
      '当前管理员已绑定登录，未发现待确认交接',
      '绑定可用账号，核对登录配置并完成或撤回交接',
      () =>
        store.registry.operator(user) &&
        canSignIn(db, user) &&
        !(Number(setting<{ until: number }>(db, 'handover')?.until) > Date.now()),
    ),
    safeCheck('原密钥可用性', '当前密钥可验证全部加密连接，未复制密钥', '恢复原密钥并重新检查连接', () => {
      verifyKeys(db, databasePath(db), !!store.control)
      return true
    }),
    safeCheck(
      '数据库完整性',
      '完整性与外键检查通过',
      '检查存储完整性，暂缓升级',
      () =>
        integrityCheck(db)?.integrity_check === 'ok' &&
        !foreignKeyCheck(db) &&
        (!store.control || store.control.info().online),
    ),
    safeCheck(
      '在途操作',
      '无执行中任务和送达待查记录',
      '暂停派单，先在任务中心和业务回执核对在途操作',
      () =>
        !recoveryGuardQueries(db).hasJobsByStatus({}) &&
        !recoveryGuardQueries(db).hasRuns({}) &&
        (!hasTable(db, 'noticeDeliveries') || !recoveryGuardQueries(db).hasNoticeDeliveriesByStatus({})) &&
        (!hasTable(db, 'terminalNotices') || !recoveryGuardQueries(db).hasTerminalNoticesByState({})) &&
        (!hasTable(db, 'jobLeases') || !recoveryGuardQueries(db).hasJobLeases({ until: Date.now() })) &&
        !recoveryGuardQueries(db).hasOperations({}),
    ),
  ]
}

export function verifyDrill(db: Connection, original: Inventory): RecoveryCheck[] {
  const copy = inventory(db)
  const checks = Object.keys(copy).map((label) => ({
    label,
    ok: copy[label] === original[label],
    detail: copy[label] === original[label] ? '快照摘要一致' : '内容不一致，请隔离核对',
  }))
  if (hasTable(db, 'noticeRoutes'))
    checks.push(
      safeCheck(
        '消息接收授权',
        '团队与个人须重新授权，已保留投递结果',
        '存在旧授权或未冻结的投递，禁止上线',
        () =>
          !recoveryGuardQueries(db).getVerifyDrill({}) &&
          (!hasTable(db, 'terminalNotices') ||
            !recoveryGuardQueries(db).hasTerminalNoticesByStateForVerifyDrill({})),
      ),
    )
  if (hasTable(db, 'jobEvents')) {
    checks.push(
      safeCheck(
        '任务进度与执行权',
        '保留的事件编号连续，归属一致，旧执行权已清除',
        '发现任务进度断号、归属不一致或仍可执行的旧租约，请核对原快照',
        () =>
          !recoveryGuardQueries(db).hasJobEvents({}) &&
          !recoveryGuardQueries(db).hasJobEventsById({}) &&
          (!hasTable(db, 'jobLeases') || !recoveryGuardQueries(db).hasJobLeasesForVerifyDrill({})),
      ),
    )
  }
  checks.push(
    safeCheck(
      '待办与授权冻结',
      '登录、邀请、派单、计划及定期评审均已停止',
      '发现可执行待办，禁止上线',
      () => !recoveryGuardQueries(db).getVerifyDrillForVerifyDrill({}),
    ),
  )
  checks.push(
    safeCheck(
      '升级中断回退',
      '在隔离副本中回滚试迁移，原数据摘要未变，未启动派单',
      '事务回退核对失败，保留原版本',
      () => {
        beginWrite(db)
        try {
          createUpgradeProbe(db)
          check(checkUpgradeProbe(db))
        } finally {
          rollbackWrite(db)
        }
        return !hasUpgradeProbe(db) && fingerprint(inventory(db)) === fingerprint(copy)
      },
    ),
  )
  return checks
}
