import type { DatabaseSync } from 'node:sqlite'
import { isPending, type InboxCount, type InboxItem } from '@mira/domain/inbox'
import type { Member } from '@mira/contracts/identity'
import type { Space } from '@mira/domain/types'
import { allow, fingerprint } from '@mira/runner/guards'
import { privateScope } from '../staff/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

export function initInbox(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inboxReceipts(
      team TEXT NOT NULL, user TEXT NOT NULL, scope TEXT NOT NULL,
      event TEXT NOT NULL, stamp TEXT NOT NULL, seen INTEGER NOT NULL,
      PRIMARY KEY(team,user,scope,event)
    );
    CREATE TABLE IF NOT EXISTS inboxHandovers(
      id TEXT PRIMARY KEY, team TEXT NOT NULL, user TEXT NOT NULL, scope TEXT NOT NULL,
      nonce TEXT NOT NULL, updated INTEGER NOT NULL, expires INTEGER NOT NULL, body TEXT NOT NULL,
      UNIQUE(team,user,scope,nonce)
    );
    CREATE INDEX IF NOT EXISTS inbox_expiry ON inboxHandovers(expires);
  `)
}

// Called from the existing 30 s worker cycle. Expiry is also checked on
// every read. A stopped worker never extends access or approves work.
export function tickInbox(store: Store, now = Date.now()) {
  if (!store.db.prepare('SELECT 1 FROM inboxHandovers WHERE expires<=? LIMIT 1').get(now)) return false
  return store.atomic(() => {
    const expired = store.db
      .prepare('SELECT team,user,scope,id FROM inboxHandovers WHERE expires<=?')
      .all(now)
    for (const row of expired)
      forgetHandover(store, String(row.team), String(row.user), String(row.scope), String(row.id))
    return store.db.prepare('DELETE FROM inboxHandovers WHERE expires<=?').run(now).changes > 0
  })
}

export function forgetHandover(store: Store, team: string, user: string, scope: string, id: string) {
  store.db
    .prepare('DELETE FROM inboxReceipts WHERE team=? AND user=? AND scope=? AND event=?')
    .run(team, user, scope, fingerprint([team, scope, 'handover/' + id]))
}

export type InboxContext = {
  store: Store
  team: Space
  me: Member
  scope: string
  conversationAccess: string
  now: number
}
export function inboxContext(store: Store, user: string, teamId: string): InboxContext {
  const { team, me } = store.space(user, teamId)
  allow(
    !me.digital && store.db.prepare('SELECT 1 FROM memberships WHERE team=? AND user=?').get(team.id, user),
  )
  return {
    store,
    team,
    me,
    scope: privateScope(me),
    conversationAccess: fingerprint([me.id, me.access, me.role]),
    now: Date.now(),
  }
}

export type Candidate = Pick<InboxItem, 'category' | 'title' | 'action' | 'at' | 'due'> & {
  key: string
  path: string
  revision?: string | number
  status?: InboxItem['status']
  owner?: string
  qualityNotice?: string
  impactNotice?: string
  read?: boolean
}
export type Delivery = Pick<Candidate, 'path' | 'qualityNotice' | 'impactNotice'> & {
  event: string
  item: InboxItem
}
export const day = 86_400_000
export const daysAhead = 7 * day
export function collect(ctx: InboxContext, countOnly: boolean) {
  const { store, me, team, scope, now } = ctx
  const read = new Map(
    store.db
      .prepare('SELECT event,stamp FROM inboxReceipts WHERE team=? AND user=? AND scope=?')
      .all(team.id, me.id, scope)
      .map((row) => [String(row.event), String(row.stamp)]),
  )
  const items = new Map<string, Delivery>()
  function add(c: Candidate) {
    const status = c.status || (c.due && c.due <= now ? 'overdue' : 'todo')
    const silent = status === 'progress' || status === 'done'
    if (countOnly && silent) return
    // Domain ids, conversation ids and paths do not leave the server on list.
    // Reassignment, expiry and a new round invalidate the old click target.
    const event = fingerprint([team.id, scope, c.key])
    const id = fingerprint([event, status, c.revision, c.due, c.path])
    const unread = !silent && !(c.read ?? read.get(event) === id)
    const item: InboxItem = {
      id,
      category: c.category,
      title: c.title,
      status,
      action: c.action,
      owner: c.owner || me.name,
      at: c.at || undefined,
      due: c.due || undefined,
      unread,
    }
    items.set(event, {
      event,
      item,
      path: c.path,
      qualityNotice: c.qualityNotice,
      impactNotice: c.impactNotice,
    })
  }
  return { ...ctx, add, countOnly, items, guide: !read.has('guide') }
}
export type Feed = ReturnType<typeof collect>
export function markSeen(ctx: InboxContext, event: string, stamp: string) {
  ctx.store.db
    .prepare(
      `INSERT INTO inboxReceipts VALUES(?,?,?,?,?,?)
    ON CONFLICT(team,user,scope,event) DO UPDATE SET stamp=excluded.stamp,seen=excluded.seen`,
    )
    .run(ctx.team.id, ctx.me.id, ctx.scope, event, stamp, ctx.now)
}
export function counts(feed: Feed): InboxCount {
  let pending = 0,
    overdue = 0,
    unread = 0
  for (const { item } of feed.items.values()) {
    if (item.unread) unread++
    if (isPending(item)) pending++
    if (item.status === 'overdue') overdue++
  }
  return { pending, overdue, unread }
}
