// Integration: Store -> initInbox(db), storage/tables.ts -> ...inboxTables.
// POST /api/inbox after login -> inboxApi(store,user,input).
// Jobs.pump (30 s review cycle) -> tickInbox(store), flush when true.
// Mount Home.vue at #home and put <InboxBadge /> in its nav button.
// Badge calls {team, op:'count'} independently. Do not call from Store.state.
// Route contract for opening an authorized item is in shared/inbox.ts.
export { initInbox, tickInbox } from './inbox-data.ts'
import type { Action } from '@mira/domain/types'
import type { InboxBoard, InboxCount, InboxDestination } from '@mira/domain/inbox'
import { allow, check, ids, text } from '../../domain/core.ts'
import { collect, counts, inboxContext, markSeen, type Feed } from './inbox-data.ts'
import { handoverAction, handoverTodos } from './inbox-handover.ts'
import { workTodos } from './inbox-work.ts'
import { accessTodos, readImpact } from './inbox-access.ts'
import { serviceTodos } from './inbox-services.ts'
import { home } from './inbox-home.ts'
import { notifications } from '../quality/public.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

function project(feed: Feed) {
  handoverTodos(feed)
  workTodos(feed)
  serviceTodos(feed)
  accessTodos(feed)
  return feed
}
export function inboxCount(store: Workspace, user: string, teamId: string): InboxCount {
  return counts(project(collect(inboxContext(store, user, teamId), true)))
}
export function inboxApi(store: Workspace, user: string, x: Action) {
  const teamId = text(x.team)
  const context = inboxContext(store, user, teamId)
  // This endpoint consumes authorized domain events only. Clients can neither
  // publish a notice nor select its recipient, target or channel.
  allow(x.channel === undefined || x.channel === 'inbox', '仅支持本人站内提醒')
  allow(!['user', 'recipient', 'owner', 'path', 'url', 'target', 'to'].some((k) => Object.hasOwn(x, k)))
  const op = text(x.op)
  if (op.startsWith('handover.')) return handoverAction(context, x)
  if (op === 'guide.hide') {
    markSeen(context, 'guide', 'hidden')
    return { ok: true }
  }
  check(['list', 'count', 'open', 'read', 'readAll'].includes(op), '不支持的站内操作')
  const feed = project(collect(context, op === 'count'))
  if (op === 'count') return counts(feed)
  if (op === 'list') return home(feed) satisfies InboxBoard
  // Do not mark unseen arrivals read when a stale browser clicks "all".
  const wanted = new Set(op === 'readAll' ? ids(x.ids, 500) : [text(x.id)])
  const selected = [...feed.items.values()].filter(({ item }) => wanted.has(item.id))
  allow(selected.length === wanted.size, '事项已变化或当前无权查看，请刷新待办')
  store.atomic(() => {
    for (const { item, event, qualityNotice, impactNotice } of selected) {
      if (!item.unread) continue
      if (qualityNotice) notifications(context, qualityNotice)
      else if (impactNotice) readImpact(feed, impactNotice)
      else markSeen(feed, event, item.id)
      item.unread = false
    }
  })
  if (op === 'open') return { ...counts(feed), path: selected[0].path } satisfies InboxDestination
  return counts(feed)
}
