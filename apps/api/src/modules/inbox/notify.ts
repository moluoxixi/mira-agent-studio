import { privateScope } from '../../domain/core.ts'
import { smallJson } from '../../infrastructure/upstream.ts'
import { installNotify } from '../../infrastructure/storage/schema.ts'
import { inboxQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import type { Action } from '@mira/domain/types'
import type { InboxBoard } from '@mira/domain/inbox'
import type { NoticeBoard, ReceiptState } from '@mira/domain/notify'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { allow, check, fingerprint, text, uid } from '@mira/runner/guards'
import { inboxApi } from './inbox.ts'
import { inboxContext, day } from './inbox-data.ts'
import { safeUrl } from '../connections/public.ts'
import { emitEvent } from '../logs/public.ts'

export function initNotify(db: Connection) {
  installNotify(db)
}

// Recipients and destination are deployment bindings, never browser parameters.
// Scope and approval both rotate. A replacement destination requires two new consents.
function route(team: string, user: string) {
  try {
    if (!process.env.MIRA_NOTICE_URL || !process.env.MIRA_NOTICE_KEY) return
    const url = safeUrl(process.env.MIRA_NOTICE_URL, false)
    const key = process.env.MIRA_NOTICE_KEY
    if (!/^[!-~]{16,4096}$/.test(key)) return
    const targets: unknown = JSON.parse(process.env.MIRA_NOTICE_DIRECTORY || '[]')
    if (!Array.isArray(targets) || targets.length > 10000) return
    const list = targets.filter((v) => v?.team === team && v.user === user)
    const recipient = list.length === 1 && list[0].recipient
    const permitted =
      typeof recipient === 'string' &&
      /^[A-Za-z0-9_-]{3,96}$/.test(recipient) &&
      targets.filter((v) => v?.recipient === recipient).length === 1
    const stamp = fingerprint([
      ...(terminalEnabled() ? ['terminal/v1'] : []),
      url,
      key,
      targets
        .filter((v) => v?.team === team)
        .map((v) => [v.user, v.recipient])
        .sort(),
    ])
    return { url, key, recipient: permitted ? recipient : undefined, stamp, host: new URL(url).host }
  } catch {
    return
  }
}
export const terminalEnabled = () => process.env.MIRA_NOTICE_TERMINAL === '1'
export function current(store: Workspace, team: string, user: string) {
  const { scope, me, team: space } = inboxContext(store, user, team)
  const endpoint = route(team, user)
  const read = (id: string) => inboxQueries(store.db).getNoticeRoutesByTeamUser({ team, user: id })
  const tenant = read(''),
    personal = read(user)
  const enabled = !!(
    endpoint &&
    tenant &&
    Number(tenant.until) > Date.now() &&
    tenant.stamp === endpoint.stamp &&
    space.members.some((m) => m.role === 'owner' && !m.digital && privateScope(m) === tenant.scope)
  )
  const ready = !!(
    enabled &&
    personal &&
    endpoint?.recipient &&
    Number(personal.until) > Date.now() &&
    personal.scope === scope &&
    personal.stamp === tenant?.rev &&
    !space.business?.stops.some((s) => s.kind === 'team')
  )
  const stamp = fingerprint([scope, tenant?.rev, personal?.rev, endpoint?.stamp, enabled, ready])
  return { scope, me, endpoint, tenant, personal, enabled, ready, stamp }
}
const pending = (store: Workspace, team: string, user: string) =>
  (inboxApi(store, user, { team, op: 'list' }) as InboxBoard).items
    .filter((item) => item.unread && ['todo', 'overdue', 'notice'].includes(item.status))
    .map((item) => item.id)
function board(store: Workspace, team: string, user: string): NoticeBoard {
  const c = current(store, team, user)
  const records = inboxQueries(store.db).listNoticeDeliveriesByTeamUserScope({ team, user, scope: c.scope })
  const wanted = new Set(c.ready && records.length ? pending(store, team, user) : [])
  return {
    terminal: terminalEnabled() || undefined,
    ready: !!c.endpoint,
    canBind: !!c.endpoint?.recipient,
    host: c.endpoint?.host,
    teamEnabled: c.enabled,
    optedIn: c.ready,
    stamp: c.stamp,
    until: c.enabled ? Number(c.tenant?.until) : undefined,
    recent: records.map((r) => ({
      id: String(r.id),
      at: Number(r.at),
      attempts: Number(r.attempts),
      status: String(r.status) as ReceiptState,
      canRetry:
        c.stamp === r.revision &&
        ['failed', 'unknown'].includes(String(r.status)) &&
        wanted.has(String(r.item)),
    })),
  }
}
type Intent = { team: string; user: string; item: string; stamp: string; retry?: string }
async function deliver(store: Workspace, x: Intent) {
  const { team, user, item, stamp } = x
  const c = current(store, team, user)
  const endpoint = c.endpoint
  allow(
    c.ready && endpoint?.recipient && c.stamp === stamp && pending(store, team, user).includes(item),
    '提醒已失效或权限有变化，请刷新',
  )
  const id = fingerprint([team, c.scope, item])
  const changed = store.atomic(() => {
    if (x.retry) {
      allow(x.retry === id, '请选择本人待重试的提醒')
      check(
        inboxQueries(store.db).updateNoticeDeliveriesAtAttemptsByIdRevisionStatus({
          at: Date.now(),
          id,
          revision: stamp,
        }).changes === 1,
        '该提醒已经处理或授权有变化',
        409,
      )
      return true
    }
    return !!inboxQueries(store.db).addNoticeDeliveries({
      id,
      team,
      user,
      scope: c.scope,
      item,
      at: Date.now(),
      revision: stamp,
    }).changes
  })
  if (!changed) return
  let status: ReceiptState = 'blocked'
  try {
    if (store.control) await store.control.flush()
    const fresh = current(store, team, user)
    allow(fresh.ready && fresh.stamp === stamp && pending(store, team, user).includes(item))
    status = 'unknown'
    const res = await fetch(endpoint.url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + endpoint.key,
        'Idempotency-Key': id,
      },
      body: JSON.stringify({ id, recipient: endpoint.recipient, template: 'mira.inbox' }),
    })
    if (res.ok) {
      const out = await smallJson(res, 4096)
      if (out.id === id && out.accepted === true) status = 'done'
      else if (out.id === id && out.accepted === false) status = 'failed'
    } else {
      if ([400, 401, 403, 404, 422, 429].includes(res.status)) status = 'failed'
      await res.body?.cancel()
    }
  } catch {
    /* retain blocked or unknown, without logging a remote response */
  }
  store.atomic(() => {
    const updated = inboxQueries(store.db).updateNoticeDeliveriesStatusByIdRevisionStatus({
      status,
      id,
      revision: stamp,
    })
    if (!updated.changes) return
    emitEvent(store, team, {
      kind: 'audit',
      source: 'notice',
      action: 'send',
      actor: user,
      owner: user,
      call: id,
      target: 'notice',
      status: status === 'done' ? 'done' : status === 'blocked' ? 'denied' : 'error',
      fields: ['metadata'],
      delivery:
        status === 'done'
          ? 'confirmed'
          : status === 'unknown'
            ? 'unknown'
            : status === 'failed'
              ? 'unsent'
              : 'blocked',
    })
    store.touch(team)
  })
  if (store.control) await store.control.flush()
}
export function leaveNotices(store: Workspace, team: string, user: string) {
  inboxQueries(store.db).removeTerminalNoticesByTeamUser({ team, user })
  inboxQueries(store.db).removeNoticeRoutesByTeamUser({ team, user })
  inboxQueries(store.db).removeNoticeDeliveriesByTeamUser({ team, user })
}
export async function notifyApi(store: Workspace, user: string, x: Action) {
  const team = text(x.team)
  check(
    Object.keys(x).every((k) => ['op', 'team', 'stamp', 'confirm', 'id'].includes(k)),
    '不可指定提醒接收方或附加内容',
  )
  if (x.op === 'list') return board(store, team, user)
  const c = current(store, team, user)
  check(c.stamp === x.stamp, '提醒授权已变化，请重新确认', 409)
  if (x.op === 'retry') {
    const row = inboxQueries(store.db).getNoticeDeliveriesItemByIdTeamUser({
      id: text(x.id),
      team,
      user,
      scope: c.scope,
    })
    allow(row)
    await deliver(store, { team, user, item: String(row.item), stamp: c.stamp, retry: x.id })
  } else
    store.atomic(() => {
      const tenant = x.op === 'approve' || x.op === 'revoke',
        enable = x.op === 'approve' || x.op === 'optIn'
      check(tenant || x.op === 'optIn' || x.op === 'optOut')
      if (tenant) allow(c.me.role === 'owner')
      if (enable) {
        allow(x.confirm === true && c.endpoint, '请先核对部署登记的接收方并确认')
        if (!tenant) allow(c.enabled && c.endpoint.recipient, '管理员尚未批准通道或未绑定本人接收账号')
        const target = tenant ? c.endpoint.stamp : c.tenant!.rev
        const until = tenant ? Date.now() + 30 * day : Number(c.tenant!.until)
        if (tenant) inboxQueries(store.db).removeNoticeRoutesByTeam({ team })
        inboxQueries(store.db).saveNoticeRoutes({
          team,
          user: tenant ? '' : user,
          stamp: target,
          scope: c.scope,
          until,
          rev: uid(),
        })
      } else if (tenant) inboxQueries(store.db).removeNoticeRoutesByTeam({ team })
      else inboxQueries(store.db).removeNoticeRoutesByTeamUser({ team, user })
      store.audit(team, {
        at: Date.now(),
        by: c.me.name,
        action: enable ? '启用企业提醒' : '关闭企业提醒',
        target: tenant ? '团队渠道' : '本人提醒',
        detail: terminalEnabled() ? '待办及任务结束提醒模板' : '仅待办提醒模板',
      })
      store.touch(team)
    })
  return board(store, team, user)
}
const busy = new WeakSet<Workspace>()
export async function tickNotify(store: Workspace) {
  if (busy.has(store)) return
  busy.add(store)
  try {
    const now = Date.now()
    inboxQueries(store.db).updateNoticeDeliveriesStatusByStatus({ at: now - 120000 })
    if (!process.env.MIRA_NOTICE_URL) return
    const rows = inboxQueries(store.db).listNoticeRoutesTeamUser({ until: now })
    const queue: Intent[] = []
    for (const row of rows) {
      const team = String(row.team),
        user = String(row.user)
      try {
        const c = current(store, team, user)
        if (!c.ready) continue
        const seen = inboxQueries(store.db).hasNoticeDeliveriesById
        const items = pending(store, team, user).filter((i) => !seen({ id: fingerprint([team, c.scope, i]) }))
        for (const item of items.slice(0, 3)) queue.push({ team, user, item, stamp: c.stamp })
      } catch {
        /* membership or source no longer available */
      }
    }
    // Use bounded concurrency. An unread failure remains in the inbox and
    // can only be retried explicitly with the very same provider key.
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let i = 0; i < 6; i++) {
          const next = queue.shift()
          if (!next) return
          try {
            await deliver(store, next)
          } catch {
            /* stale before selection */
          }
        }
      }),
    )
  } finally {
    busy.delete(store)
  }
}
