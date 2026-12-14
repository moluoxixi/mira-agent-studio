import type { DatabaseSync } from 'node:sqlite'
import type { Action, Space } from '../shared/types.ts'
import { defaultPlan, type RecoveryPlan, type StorageMode } from '../shared/recovery.ts'
import { logKinds } from '../shared/logs.ts'
import {
  defaultRetention,
  holdReasons,
  retentionKinds,
  retentionScopes,
  type RetentionKind,
  type RetentionPolicy,
  type RetentionSetting,
  type RetentionView,
} from '../shared/retention.ts'
import { allow, check, fingerprint, number, required, text } from './core.ts'
import type { Store } from './store.ts'
import { appendErasure, setting } from './recovery-ledger.ts'
import { planRetention, processPending } from './retention-plan.ts'

export { eraseConversation, memberDeparted, documentRemoved } from './retention-plan.ts'

// Store constructor: initRetention(db). Postgres: ...retentionTables.
// Worker: include tickRetention(store) in the set of writes requiring a flush.
// POST /api/retention: retentionApi(store,user,input). Business.vue: <RetentionPanel />.
export const retentionTables = ['retentionPolicies', 'retentionPending'] as const
export function initRetention(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS retentionPolicies(
      team TEXT NOT NULL,kind TEXT NOT NULL,due INTEGER,body TEXT NOT NULL,PRIMARY KEY(team,kind));
    CREATE INDEX IF NOT EXISTS retention_due ON retentionPolicies(due) WHERE due IS NOT NULL;
    CREATE TABLE IF NOT EXISTS retentionPending(
      team TEXT NOT NULL,id TEXT NOT NULL,due INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS retention_pending ON retentionPending(due);
  `)
}
const day = 86_400_000
function saved(store: Store, team: string, kind: RetentionKind): RetentionSetting {
  const row = store.db.prepare('SELECT body FROM retentionPolicies WHERE team=? AND kind=?').get(team, kind)
  return row ? JSON.parse(String(row.body)) : defaultRetention(kind)
}
function write(store: Store, team: string, value: RetentionSetting) {
  store.db
    .prepare(
      `INSERT INTO retentionPolicies VALUES (?,?,?,?)
    ON CONFLICT(team,kind) DO UPDATE SET due=excluded.due, body=excluded.body`,
    )
    .run(team, value.kind, value.due ?? null, JSON.stringify(value))
}
function view(store: Store, team: string): RetentionView {
  const logs = store.db
    .prepare("SELECT kind,json_extract(body,'$.days') AS days FROM logPolicies WHERE team=?")
    .all(team)
  const days = Object.keys(logKinds).map((k) => Number(logs.find((r) => r.kind === k)?.days ?? 90))
  const storage = store.control?.info()
  const mode = storage ? 'central' : 'sqlite'
  const recovery = setting<{ mode: StorageMode; plan: RecoveryPlan }>(store.db, 'policy')
  const backup = recovery?.mode === mode ? recovery.plan : defaultPlan(mode)
  const now = Date.now()
  return {
    policies: retentionKinds.map((k) => {
      const p = saved(store, team, k)
      if (p.hold && p.hold.until <= now) delete p.hold
      return p
    }),
    logDays: [Math.min(...days), Math.max(...days)],
    backupDays: backup.keepDays,
    secureDelete: store.db.prepare('PRAGMA secure_delete').get()?.secure_delete === 1,
    managedKey: !!storage || Object.hasOwn(process.env, 'MIRA_MASTER_KEY'),
    central: !!storage,
    objects: !!storage?.objects,
    pendingObjects: !!storage?.cleanup,
  }
}
function parsePolicy(store: Store, team: string, raw: RetentionPolicy, now: number) {
  check(raw && retentionKinds.includes(raw.kind), '请选择有效的资料类别')
  const previous = saved(store, team, raw.kind)
  check(raw.revision === previous.revision, '策略已变化，请刷新后重新预览', 409)
  check(typeof raw.automatic === 'boolean' && typeof raw.keepPinned === 'boolean', '请选择清理方式')
  check(!raw.keepPinned || raw.kind === 'chat' || raw.kind === 'memory', '该类别不支持置顶例外')
  const policy: RetentionPolicy = {
    kind: raw.kind,
    revision: previous.revision,
    days: number(raw.days, 3650),
    automatic: raw.automatic,
    keepPinned: raw.keepPinned,
  }
  if (raw.hold !== undefined) {
    const h = raw.hold
    check(h && typeof h.reason === 'string' && Object.hasOwn(holdReasons, h.reason), '请选择暂停清理的原因')
    check(
      Number.isSafeInteger(h.until) && h.until > now && h.until <= now + 365 * day,
      '暂停截止时间须在未来 365 天内',
    )
    policy.hold = { until: h.until, reason: h.reason }
  }
  return { policy, previous }
}

function apply(
  store: Store,
  team: Space,
  by: string,
  now: number,
  previous: RetentionSetting,
  policy: RetentionPolicy,
  plan: ReturnType<typeof planRetention>,
  mode: 'automatic' | 'apply' | 'save',
) {
  const clean = mode !== 'save'
  if (clean) plan.execute()
  const next: RetentionSetting = {
    ...policy,
    revision: previous.revision + 1,
    due: policy.automatic ? Math.max(now + day, policy.hold?.until || 0) : undefined,
    last: clean ? { ...plan.result, at: now } : previous.last,
  }
  write(store, team.id, next)
  store.audit(team.id, {
    at: now,
    by,
    action: mode === 'automatic' ? '自动清理到期资料' : clean ? '确认清理到期资料' : '调整保留策略',
    target: retentionScopes[policy.kind].name,
    detail: [
      '策略 v' + next.revision,
      previous.days + ' → ' + next.days + ' 天',
      next.automatic ? '自动' : '手动',
      next.keepPinned ? '保留置顶' : '',
      next.hold ? holdReasons[next.hold.reason] + '至 ' + new Date(next.hold.until).toISOString() : '',
      clean ? '处理 ' + plan.result.count + ' 项' : '',
    ]
      .filter(Boolean)
      .join(' · '),
  })
  if (clean && plan.ids.length) appendErasure(store.db, team.id, policy.kind, plan.ids)
}

export function retentionApi(store: Store, user: string, x: Action): RetentionView {
  const run = (): RetentionView => {
    const { team, me } = store.space(user, text(x.team))
    allow(
      me.role === 'owner' &&
        !me.digital &&
        store.db.prepare('SELECT 1 FROM memberships WHERE team=? AND user=?').get(team.id, user),
      '仅团队管理员可核对保留策略',
    )
    if (x.op === 'list') return view(store, team.id)
    check(['preview', 'save', 'apply'].includes(x.op), '未知的数据保留操作')
    const now = Date.now()
    const { policy, previous } = parsePolicy(store, team.id, x.policy, now)
    const at = x.op === 'preview' ? now : number(x.at, now, 0)
    check(now - at <= 600000, '预览已超过 10 分钟，请重新预览', 409)
    const plan = planRetention(store, team, policy, at)
    const token = fingerprint([team.id, user, me.access, policy, plan.result, plan.ids])
    if (x.op === 'preview')
      return { ...view(store, team.id), preview: { ...plan.result, token, cutoff: at - policy.days * day } }
    check(x.token === token, '数据或策略已变化，请重新预览', 409)
    check(x.confirmed === true, '请先确认预览和处理范围')
    if (x.op === 'apply') check(plan.result.count > 0, '没有可以处理的到期资料，请重新预览', 409)
    apply(store, team, me.id, now, previous, policy, plan, x.op as 'apply' | 'save')
    return view(store, team.id)
  }
  return store.db.isTransaction ? run() : store.atomic(run)
}

// Never infer consent from the suggested periods. Only explicitly configured
// policies acquire due dates. Limit the number of teams per worker iteration.
export function tickRetention(store: Store, now = Date.now()): boolean {
  const db = store.db
  const inside = db.isTransaction
  const run = (fn: () => void) => (inside ? fn() : store.atomic(fn))
  let dirty = false
  const pending = db
    .prepare('SELECT team,id,body FROM retentionPending WHERE due<=? ORDER BY due,rowid LIMIT 16')
    .all(now)
  for (const row of pending) {
    try {
      run(() => processPending(store, String(row.team), String(row.id), String(row.body), now))
    } catch (error) {
      if (inside) throw error
      run(() => {
        db.prepare('UPDATE retentionPending SET due=? WHERE team=? AND id=?').run(
          now + 3600000,
          row.team,
          row.id,
        )
        store.audit(String(row.team), {
          by: '系统',
          at: now,
          action: '延后清理失败',
          target: '已撤权资料',
          detail: '已回滚，1 小时后重试',
        })
      })
    }
    dirty = true
  }
  const rows = db
    .prepare('SELECT team,kind FROM retentionPolicies WHERE due<=? ORDER BY due,rowid LIMIT 4')
    .all(now)
  for (const row of rows) {
    const teamId = String(row.team),
      kind = row.kind as RetentionKind
    try {
      run(() => {
        const previous = saved(store, teamId, kind)
        if (!previous.automatic || !previous.due || previous.due > now) return
        const team = JSON.parse(
          String(required(db.prepare('SELECT body FROM spaces WHERE id=?').get(teamId)).body),
        ) as Space
        const { policy } = parsePolicy(
          store,
          teamId,
          { ...previous, hold: previous.hold && previous.hold.until > now ? previous.hold : undefined },
          now,
        )
        const plan = planRetention(store, team, policy, now)
        apply(store, team, '系统', now, previous, policy, plan, 'automatic')
      })
    } catch (error) {
      if (inside) throw error
      // The failed transaction was rolled back. Record only a bounded retry
      // time, never the failing row or its contents, and let other teams run.
      run(() => {
        const previous = saved(store, teamId, kind)
        write(store, teamId, { ...previous, failed: now, due: now + 3600000 })
        store.audit(teamId, {
          by: '系统',
          at: now,
          action: '自动清理失败',
          target: retentionScopes[kind].name,
          detail: '已回滚，1 小时后重试',
        })
      })
    }
    dirty = true
  }
  return dirty
}
