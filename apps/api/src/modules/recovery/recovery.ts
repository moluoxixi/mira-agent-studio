// POST /api/recovery => await recoveryApi(store, user, input, login)
// login is the server-derived session digest, never a field from the request.
// Worker: await recoveryTick(store), then await drainRecovery(store) on shutdown.
// For Store, PostgreSQL, Registry and the profile panel see recovery-ledger.ts.
import type { Action } from '@mira/domain/types'
import {
  defaultPlan,
  invalidPlan,
  planFields,
  recoveryLabels,
  type RecoveryPlan,
  type RecoveryEvent,
  type EventKind,
  type PlanField,
  type RecoveryBoard,
  type HandoverNotice,
  type StorageMode,
} from '@mira/domain/recovery'
import { allow, check, fingerprint, text, uid } from '@mira/runner/guards'
import type { Store } from '../../infrastructure/storage/store.ts'
import { appendErasure, setting, saveSetting, latestErasure } from './recovery-ledger.ts'
import { canSignIn, modeOf, type BackupSource } from './recovery-checks.ts'
import { makeBackup, expireCopies, drill, type Outcome } from './recovery-copies.ts'

type Policy = { plan: RecoveryPlan; revision: number; mode: StorageMode }
type Schedule = { nextAt?: number; cleanupAfter?: number }
type Job = 'backup' | 'drill' | 'preflight' | 'cleanup' | 'capacity' | 'faults'
type Running = { at: number; kind: Job; trigger: 'manual' | 'auto' }
type Offer = {
  id: string
  from: string
  to: string
  team: string
  access: string
  until: number
  old: string[]
}
const active = new WeakMap<Store, Promise<void>>()
const managed = () => !!process.env.MIRA_OPERATORS?.split(',').some((id) => id.trim())
const minute = 60000
function policy(store: BackupSource): Policy {
  const saved = setting<Policy>(store.db, 'policy'),
    mode = modeOf(store)
  if (saved?.mode === mode) return saved
  return { mode, plan: defaultPlan(mode), revision: saved?.revision || 0 }
}
function schedule(store: Store) {
  return setting<Schedule>(store.db, 'schedule') || {}
}
function record(store: BackupSource, kind: EventKind, result: Outcome, trigger?: 'manual' | 'auto') {
  const event: RecoveryEvent = { id: uid(), at: Date.now(), kind, ...result, trigger }
  store.db
    .prepare('INSERT INTO recoveryEvents VALUES(?,?,?,?)')
    .run(event.id, event.at, kind, JSON.stringify(event))
  // The copy catalogue is independent of this bounded operational history.
  store.db
    .prepare(
      'DELETE FROM recoveryEvents WHERE id IN (SELECT id FROM recoveryEvents WHERE kind=? ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 50)',
    )
    .run(kind)
}
function latest(store: Store, kind: EventKind) {
  const row = store.db
    .prepare('SELECT body FROM recoveryEvents WHERE kind=? ORDER BY at DESC,rowid DESC LIMIT 1')
    .get(kind)
  return row && (JSON.parse(String(row.body)) as RecoveryEvent)
}
function pending(store: Store) {
  const item = setting<Offer>(store.db, 'handover')
  if (item && item.until > Date.now()) return item
}
function board(store: Store, user: string): RecoveryBoard {
  const p = policy(store),
    now = Date.now()
  const copies = store.db
    .prepare(
      'SELECT count(*) AS n,min(expires) AS expiry,max(at) AS last FROM recoveryCopies WHERE expires>?',
    )
    .get(now)!
  const lastAt = Number(copies.last) || undefined
  const last = store.db
    .prepare(
      "SELECT json_extract(body,'$.epoch') AS stamp FROM recoveryCopies WHERE expires>? ORDER BY at DESC,rowid DESC LIMIT 1",
    )
    .get(now)
  const events = store.db
    .prepare('SELECT body FROM recoveryEvents ORDER BY at DESC,rowid DESC LIMIT 12')
    .all()
    .map((r) => JSON.parse(String(r.body)) as RecoveryEvent)
  const most: RecoveryBoard['latest'] = {}
  const alerts: string[] = []
  for (const kind of Object.keys(recoveryLabels) as EventKind[]) {
    const event = latest(store, kind)
    if (!event) continue
    most[kind] = event
    if (!event.ok || event.skipped) alerts.push(recoveryLabels[kind] + ' · ' + event.message)
  }
  const offer = pending(store)
  const nextAt = p.plan.enabled ? schedule(store).nextAt : undefined
  if (last && last.stamp !== latestErasure(store.db))
    alerts.push('最近快照之后发生了删除或撤权。旧快照禁止直接上线，请重新备份')
  if (p.plan.enabled && (!lastAt || lastAt < now - p.plan.lossMinutes * minute))
    alerts.push('最近备份超出容许丢失窗口或尚未成功，请立即备份')
  if (nextAt && nextAt + minute < now) alerts.push('自动备份已逾期，请检查调度进程')
  if (store.db.prepare('SELECT 1 FROM recoveryCopies WHERE expires<=? LIMIT 1').get(now))
    alerts.push('有到期快照等待清理，请核对清理结果')
  return {
    ...p,
    events,
    latest: most,
    alerts,
    managed: managed(),
    bound: canSignIn(store.db, user),
    handover: offer ? { name: store.account(offer.to).name, until: offer.until } : undefined,
    copies: Number(copies.n),
    oldestExpiry: Number(copies.expiry) || undefined,
    lastAt,
    nextAt,
  }
}

function validSession(store: Store, user: string, login?: string) {
  allow(
    login &&
      store.db
        .prepare('SELECT 1 FROM sessions WHERE digest=? AND user=? AND expires>?')
        .get(login, user, Date.now()),
    '请重新登录后确认',
  )
}
function membership(store: Store, from: string, to: string, team: string) {
  const space = store.space(from, team)
  const next = space.team.members.find((m) => m.id === to && !m.digital)
  allow(
    next && from !== to && canSignIn(store.db, from) && canSignIn(store.db, to),
    '请选择同一团队内已绑定登录方式的其他成员，双方都需可登录',
  )
  return fingerprint([space.me.access, next.access, store.account(to).login])
}
function notice(store: Store, user: string, login?: string): { offer?: HandoverNotice } {
  const o = pending(store)
  if (!o || o.to !== user || managed()) return {}
  validSession(store, user, login)
  allow(
    store.registry.operator(o.from) && membership(store, o.from, user, o.team) === o.access,
    '交接资格已变化，请联系管理员重新发起',
  )
  return { offer: { id: o.id, until: o.until, fresh: !o.old.includes(fingerprint([o.id, login])) } }
}
function handover(store: Store, user: string, x: Action, login?: string) {
  check(!managed(), '已有部署管理员名单，请由部署负责人调整名单并重启')
  validSession(store, user, login)
  const db = store.db
  if (x.op === 'accept') {
    const o = pending(store)
    allow(
      o && o.to === user && o.id === x.id && x.confirm === true && notice(store, user, login).offer?.fresh,
      '交接已失效或登录早于申请，请重新登录后确认',
    )
    saveSetting(db, 'operator', user)
    allow(
      store.registry.operator(user) && !store.registry.operator(o.from),
      '管理员权限切换未生效，请核对部署配置',
    )
    db.prepare("DELETE FROM recoverySettings WHERE id='handover'").run()
    db.prepare('DELETE FROM sessions WHERE user=? OR (user=? AND digest<>?)').run(o.from, user, login!)
    record(store, 'handover', { ok: true, message: '接任者已重新登录并确认，原管理员平台权限和旧会话已撤销' })
    appendErasure(db, o.team, 'operator', [o.from])
    return
  }
  if (x.op === 'cancel') {
    db.prepare("DELETE FROM recoverySettings WHERE id='handover'").run()
    record(store, 'handover', { ok: true, message: '原管理员已撤回交接' })
    return
  }
  check(!pending(store), '已有待确认交接，请先撤回或等待到期', 409)
  const team = text(x.team),
    to = text(x.id),
    id = uid()
  const access = membership(store, user, to, team)
  check(x.confirm === true, '请核对接任者并确认交接')
  const old = db
    .prepare('SELECT digest FROM sessions WHERE user=? AND expires>?')
    .all(to, Date.now())
    .map((row) => fingerprint([id, row.digest]))
  saveSetting(db, 'handover', {
    id,
    from: user,
    to,
    team,
    access,
    old,
    until: Date.now() + 15 * minute,
  } satisfies Offer)
  record(store, 'handover', { ok: true, message: '已发起交接，接任者须在 15 分钟内重新登录确认' })
}

function savePolicy(store: Store, x: Action) {
  const p = policy(store)
  check(x.revision === p.revision, '计划已变更，请刷新后再保存', 409)
  const why = invalidPlan(x.plan)
  check(!why, why)
  // Do not persist arbitrary request fields or caller-selected filesystem paths.
  const plan = defaultPlan(p.mode)
  plan.enabled = x.plan.enabled
  for (const field of Object.keys(planFields) as PlanField[]) plan[field] = x.plan[field]
  saveSetting(store.db, 'policy', { ...p, plan, revision: p.revision + 1 })
  const next = schedule(store)
  if (plan.enabled) {
    const prior = Number(store.db.prepare('SELECT MAX(at) AS at FROM recoveryCopies').get()?.at)
    next.nextAt = prior ? prior + plan.intervalMinutes * minute : Date.now()
  } else delete next.nextAt
  saveSetting(store.db, 'schedule', next)
  record(store, 'policy', {
    ok: true,
    message:
      (plan.enabled ? '自动备份间隔 ' + plan.intervalMinutes + ' 分钟' : '自动备份已关闭') +
      '，新快照保留 ' +
      plan.keepDays +
      ' 天',
  })
}

function interrupted(store: Store) {
  const job = setting<Running>(store.db, 'running')
  if (!job) return
  store.atomic(() => {
    record(store, job.kind, { ok: false, message: '上次执行中断，结果未确认，请检查介质后重试' }, job.trigger)
    store.db.prepare("DELETE FROM recoverySettings WHERE id='running'").run()
    if (job.kind === 'backup')
      saveSetting(store.db, 'schedule', { ...schedule(store), nextAt: Date.now() + minute })
  })
}
async function perform(store: Store, kind: Job, user: string, trigger: 'manual' | 'auto') {
  interrupted(store)
  const { plan } = policy(store)
  const job: Running = { at: Date.now(), kind, trigger }
  saveSetting(store.db, 'running', job)
  let result: Outcome
  try {
    await store.control?.flush()
    if (kind === 'backup') result = (await makeBackup(store, plan)).outcome
    else if (kind === 'cleanup') result = await expireCopies(store)
    else if (kind === 'preflight' || kind === 'drill')
      result = await drill(store, user, plan, kind === 'preflight')
    else {
      const lab = await import('./recovery-exercise.ts')
      result = kind === 'capacity' ? await lab.capacity(plan) : await lab.faults()
    }
  } catch {
    result = {
      ok: false,
      message:
        kind === 'backup'
          ? '备份失败，请核对目录写入权限、可用空间、原密钥和删除记录，再重试'
          : '执行中断，请检查数据库、版本、临时空间和演练配置后重试',
    }
  }
  store.atomic(() => {
    store.db.prepare("DELETE FROM recoverySettings WHERE id='running'").run()
    record(store, kind, result, trigger)
    const next = schedule(store)
    if (kind === 'backup' && plan.enabled)
      next.nextAt = result.ok
        ? (result.snapshotAt || job.at) + plan.intervalMinutes * minute
        : Date.now() + minute
    if (kind === 'cleanup') next.cleanupAfter = result.ok ? 0 : Date.now() + 5 * minute
    saveSetting(store.db, 'schedule', next)
  })
  await store.control?.flush()
}
// A CLI snapshot follows the exact same registration and expiry rules. Its
// filesystem location stays inside the operator's terminal, never the HTTP DTO.
export async function backupCli(store: BackupSource) {
  try {
    const receipt = await makeBackup(store, policy(store).plan)
    record(store, 'backup', receipt.outcome, 'manual')
    await store.control?.flush()
    return receipt
  } catch (e) {
    record(
      store,
      'backup',
      { ok: false, message: '命令行备份失败，请检查备份介质、密钥及删除记录' },
      'manual',
    )
    throw e
  }
}
function launch(store: Store, kind: Job, user: string, trigger: 'manual' | 'auto') {
  check(!active.has(store), '已有备份或演练正在执行，请稍后重试', 409)
  const task = perform(store, kind, user, trigger).finally(() => active.delete(store))
  active.set(store, task)
  return task
}
export async function drainRecovery(store: Store) {
  await active.get(store)
}
export async function recoveryTick(store: Store) {
  if (active.has(store) || store.db.isTransaction || (store.control && !store.control.info().online)) return
  interrupted(store)
  const now = Date.now(),
    next = schedule(store)
  if (policy(store).plan.enabled && (next.nextAt || 0) <= now) await launch(store, 'backup', '', 'auto')
  if (
    !active.has(store) &&
    (next.cleanupAfter || 0) <= now &&
    store.db.prepare('SELECT 1 FROM recoveryCopies WHERE expires<=? LIMIT 1').get(now)
  )
    await launch(store, 'cleanup', '', 'auto')
}
export async function recoveryApi(store: Store, user: string, x: Action, login?: string) {
  if (x.op === 'notice') return notice(store, user, login)
  const operator = () => {
    allow(store.registry.operator(user), '仅部署管理员可查看或执行备份与演练')
    if (login !== undefined) validSession(store, user, login)
    store.space(user, text(x.team))
  }
  if (x.op !== 'accept') operator()
  if (x.op === 'board') return board(store, user)
  check(!active.has(store), '已有备份或演练正在执行，请稍后重试', 409)
  if (x.op === 'save') store.atomic(() => savePolicy(store, x))
  else if (['offer', 'cancel', 'accept'].includes(x.op)) {
    store.atomic(() => handover(store, user, x, login))
    if (x.op === 'accept') return { ok: true }
  } else {
    const kind = x.op as Job
    check(['backup', 'cleanup', 'drill', 'preflight', 'capacity', 'faults'].includes(kind), '未知的恢复操作')
    if (['backup', 'cleanup', 'drill', 'preflight'].includes(kind))
      check(x.confirm === true, '请确认后再执行')
    await launch(store, kind, user, 'manual')
  }
  operator()
  return board(store, user)
}
