import { smallJson } from '../../infrastructure/upstream.ts'
import { jobsQueries } from './repository.generated.ts'
import { createHmac } from 'node:crypto'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { current as consent, terminalEnabled } from '../inbox/public.ts'
import { allow, check, uid } from '@mira/runner/guards'
import type { WorkItem } from '@mira/domain/web'
import { terminalJob } from '@mira/domain/job-events'
import type { DeliveryState } from '@mira/contracts/jobs/events'
import { headOf } from '../job-events/public.ts'

type Intent = {
  id: string
  team: string
  user: string
  job: string
  attempt: number
  terminal: string
  stamp: string
  state: DeliveryState
  tries: number
  due: number
  updated: number
}
type Read = (user: string, team: string, id: string) => WorkItem
export function queueTerminal(store: Workspace, j: WorkItem, previous?: WorkItem) {
  if (
    !terminalEnabled() ||
    !terminalJob(j.status) ||
    previous?.status === j.status ||
    j.assignment ||
    j.caller
  )
    return
  let c
  try {
    c = consent(store, j.team, j.owner)
  } catch {
    return
  }
  if (!c.ready) return
  check(store.db.isTransaction, '缺少任务结束事务', 500)
  jobsQueries(store.db).addTerminalNotices({
    id: uid(),
    team: j.team,
    user: j.owner,
    job: j.id,
    attempt: j.attempt,
    seq: headOf(store.db, j.team, j.id),
    terminal: j.status,
    stamp: c.stamp,
    due: Date.now(),
    updated: Date.now(),
  })
}
function permitted(store: Workspace, read: Read, row: Intent) {
  const c = consent(store, row.team, row.user)
  allow(terminalEnabled() && c.ready && c.stamp === row.stamp && c.endpoint?.recipient)
  const item = read(row.user, row.team, row.job)
  allow(item.status === row.terminal && item.attempt === row.attempt)
  return c.endpoint
}
export function deliveryState(store: Workspace, item: WorkItem) {
  return jobsQueries(store.db).getTerminalNoticesByTeamUserJob({
    team: item.team,
    user: item.owner,
    job: item.id,
    attempt: item.attempt,
  }) as Pick<Intent, 'id' | 'state' | 'tries' | 'due' | 'updated'> | undefined
}
export function requestCheck(store: Workspace, read: Read, item: WorkItem, id: string) {
  const row = jobsQueries(store.db).getTerminalNoticesByTeamUserJobForRequestCheck({
    team: item.team,
    user: item.owner,
    job: item.id,
    attempt: item.attempt,
    id,
  }) as Intent | undefined
  allow(row)
  permitted(store, read, row)
  check(row.state === 'manual' && row.updated + 30000 <= Date.now(), '请在上次核对 30 秒后再查', 409)
  jobsQueries(store.db).updateTerminalNoticesStateDueById({
    due: Date.now(),
    updated: Date.now(),
    id: row.id,
  })
}
// Notify only. Unknown delivery requires a receipt lookup. Only an explicit
// negative answer from the same recipient allows another idempotent attempt.
async function send(store: Workspace, read: Read, r: Intent, now: number) {
  const query = r.state !== 'waiting'
  const locked = jobsQueries(store.db).updateTerminalNoticesStateTriesByIdStateTries({
    updated: now,
    due: now + 60000,
    id: r.id,
    state: r.state,
    tries: r.tries,
  })
  if (!locked.changes) return
  await store.control?.flush()
  let state: DeliveryState = 'blocked'
  try {
    const ep = permitted(store, read, r)
    const body = JSON.stringify({
      id: r.id,
      recipient: ep.recipient,
      template: query ? 'mira.terminal.lookup' : 'mira.terminal',
      ...(query ? {} : { status: r.terminal }),
    })
    const at = String(Date.now())
    state = 'query'
    const response = await fetch(ep.url, {
      method: 'POST',
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': query ? 'lookup-' + r.id + '-' + r.tries : r.id,
        'X-Mira-Time': at,
        'X-Mira-Signature': createHmac('sha256', ep.key)
          .update(at + '.' + body)
          .digest('hex'),
      },
    })
    if (response.ok) {
      const reply = await smallJson(response, 4096)
      if (reply.id === r.id && reply.accepted === true) state = 'done'
      else if (reply.id === r.id && reply.accepted === false) state = 'waiting'
    } else await response.body?.cancel()
  } catch {}
  if ((state === 'query' || state === 'waiting') && r.tries >= 5) state = 'manual'
  const due = now + Math.min(30 * 60000, 15000 * 2 ** Math.min(r.tries, 7))
  jobsQueries(store.db).updateTerminalNoticesStateUpdatedByIdStateTries({
    state,
    updated: Date.now(),
    due,
    id: r.id,
    tries: r.tries + 1,
  })
  await store.control?.flush()
}
const active = new WeakSet<Workspace>()
export async function tickTerminal(store: Workspace, read: Read, now = Date.now()) {
  if (active.has(store)) return
  active.add(store)
  try {
    const db = store.db
    jobsQueries(db).updateTerminalNoticesStateByState({ due: now })
    jobsQueries(db).removeTerminalNoticesByState({ updated: now - 30 * 86400000 })
    const rows = jobsQueries(db).listTerminalNoticesByState({ due: now }) as Intent[]
    await Promise.all(rows.map((r) => send(store, read, r, now)))
  } finally {
    active.delete(store)
  }
}
