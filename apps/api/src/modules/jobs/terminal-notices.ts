import type { DatabaseSync } from 'node:sqlite'
import { createHmac } from 'node:crypto'
import type { Store } from '../../infrastructure/storage/store.ts'
import { current as consent, terminalEnabled } from '../inbox/public.ts'
import { allow, check, uid } from '@mira/runner/guards'
import { smallJson } from '../connections/public.ts'
import type { WorkItem } from '@mira/domain/web'
import { terminalJob } from '@mira/domain/job-events'
import type { DeliveryState } from '@mira/contracts/jobs/events'
import { headOf } from './job-events.ts'

export function initTerminal(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS terminalNotices(
    id TEXT PRIMARY KEY,team TEXT,user TEXT,job TEXT,attempt INTEGER,seq INTEGER,terminal TEXT,stamp TEXT,
    state TEXT,tries INTEGER,due INTEGER,updated INTEGER,UNIQUE(team,job,seq));
    CREATE INDEX IF NOT EXISTS due_terminal ON terminalNotices(state,due);
    CREATE TRIGGER IF NOT EXISTS erase_terminal AFTER DELETE ON jobs BEGIN DELETE FROM terminalNotices WHERE job=OLD.id;END;`)
}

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
export function queueTerminal(store: Store, j: WorkItem, previous?: WorkItem) {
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
  store.db
    .prepare("INSERT OR IGNORE INTO terminalNotices VALUES(?,?,?,?,?,?,?,?,'waiting',0,?,?)")
    .run(
      uid(),
      j.team,
      j.owner,
      j.id,
      j.attempt,
      headOf(store.db, j.team, j.id),
      j.status,
      c.stamp,
      Date.now(),
      Date.now(),
    )
}
function permitted(store: Store, read: Read, row: Intent) {
  const c = consent(store, row.team, row.user)
  allow(terminalEnabled() && c.ready && c.stamp === row.stamp && c.endpoint?.recipient)
  const item = read(row.user, row.team, row.job)
  allow(item.status === row.terminal && item.attempt === row.attempt)
  return c.endpoint
}
export function deliveryState(store: Store, item: WorkItem) {
  return store.db
    .prepare(
      'SELECT id,state,tries,due,updated FROM terminalNotices WHERE team=? AND user=? AND job=? AND attempt=? ORDER BY seq DESC LIMIT 1',
    )
    .get(item.team, item.owner, item.id, item.attempt) as
    Pick<Intent, 'id' | 'state' | 'tries' | 'due' | 'updated'> | undefined
}
export function requestCheck(store: Store, read: Read, item: WorkItem, id: string) {
  const row = store.db
    .prepare('SELECT * FROM terminalNotices WHERE team=? AND user=? AND job=? AND attempt=? AND id=?')
    .get(item.team, item.owner, item.id, item.attempt, id) as Intent | undefined
  allow(row)
  permitted(store, read, row)
  check(row.state === 'manual' && row.updated + 30000 <= Date.now(), '请在上次核对 30 秒后再查', 409)
  store.db
    .prepare("UPDATE terminalNotices SET state='query',due=?,updated=? WHERE id=?")
    .run(Date.now(), Date.now(), row.id)
}
// Notify only. Unknown delivery requires a receipt lookup. Only an explicit
// negative answer from the same recipient allows another idempotent attempt.
async function send(store: Store, read: Read, r: Intent, now: number) {
  const query = r.state !== 'waiting'
  const locked = store.db
    .prepare(
      "UPDATE terminalNotices SET state='sending',tries=tries+1,updated=?,due=? WHERE id=? AND state=? AND tries=?",
    )
    .run(now, now + 60000, r.id, r.state, r.tries)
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
  store.db
    .prepare("UPDATE terminalNotices SET state=?,updated=?,due=? WHERE id=? AND state='sending' AND tries=?")
    .run(state, Date.now(), due, r.id, r.tries + 1)
  await store.control?.flush()
}
const active = new WeakSet<Store>()
export async function tickTerminal(store: Store, read: Read, now = Date.now()) {
  if (active.has(store)) return
  active.add(store)
  try {
    const db = store.db
    db.prepare("UPDATE terminalNotices SET state='query' WHERE state='sending' AND due<=?").run(now)
    db.prepare("DELETE FROM terminalNotices WHERE updated<? AND state IN ('blocked','done')").run(
      now - 30 * 86400000,
    )
    const rows = db
      .prepare(
        "SELECT * FROM terminalNotices WHERE state IN ('waiting','query') AND due<=? ORDER BY due LIMIT 8",
      )
      .all(now) as Intent[]
    await Promise.all(rows.map((r) => send(store, read, r, now)))
  } finally {
    active.delete(store)
  }
}
