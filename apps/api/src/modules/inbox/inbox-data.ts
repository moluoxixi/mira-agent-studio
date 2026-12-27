import { privateScope } from '../../domain/core.ts'
import { installInbox } from '../../infrastructure/storage/schema.ts'
import { inboxQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import { isPending, type InboxCount, type InboxItem } from '@mira/domain/inbox'
import type { Member } from '@mira/contracts/identity'
import type { Space } from '@mira/domain/types'
import { allow, fingerprint } from '@mira/runner/guards'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

export function initInbox(db: Connection) {
  installInbox(db)
}

// Called from the existing 30 s worker cycle. Expiry is also checked on
// every read. A stopped worker never extends access or approves work.
export function tickInbox(store: Workspace, now = Date.now()) {
  if (!inboxQueries(store.db).hasInboxHandovers({ expires: now })) return false
  return store.atomic(() => {
    const expired = inboxQueries(store.db).listInboxHandovers({ expires: now })
    for (const row of expired)
      forgetHandover(store, String(row.team), String(row.user), String(row.scope), String(row.id))
    return inboxQueries(store.db).removeInboxHandovers({ expires: now }).changes > 0
  })
}

export function forgetHandover(store: Workspace, team: string, user: string, scope: string, id: string) {
  inboxQueries(store.db).removeInboxReceiptsByTeamUserScope({
    team,
    user,
    scope,
    event: fingerprint([team, scope, 'handover/' + id]),
  })
}

export type InboxContext = {
  store: Workspace
  team: Space
  me: Member
  scope: string
  conversationAccess: string
  now: number
}
export function inboxContext(store: Workspace, user: string, teamId: string): InboxContext {
  const { team, me } = store.space(user, teamId)
  allow(!me.digital && inboxQueries(store.db).hasMembershipsByTeamUser({ team: team.id, user }))
  return {
    store,
    team,
    me,
    scope: privateScope(me),
    conversationAccess: fingerprint([me.id, me.access, me.role]),
    now: Date.now(),
  }
}

type Candidate = Pick<InboxItem, 'category' | 'title' | 'action' | 'at' | 'due'> & {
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
    inboxQueries(store.db)
      .listInboxReceiptsEventStampByTeamUserScope({ team: team.id, user: me.id, scope })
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
  inboxQueries(ctx.store.db).saveInboxReceipts({
    team: ctx.team.id,
    user: ctx.me.id,
    scope: ctx.scope,
    event,
    stamp,
    seen: ctx.now,
  })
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
