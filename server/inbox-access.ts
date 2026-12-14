import { isEditor } from '../shared/types.ts'
import type { WorkItem } from '../shared/web.ts'
import { canUse } from './core.ts'
import { jobSourcesVisible } from './library-access.ts'
import type { ImpactItem } from '../shared/impact.ts'
import { dueCount } from './impact-access.ts'
import type { Feed, InboxContext } from './inbox-data.ts'
import { day } from './inbox-data.ts'
import { postVisible } from './staff-policy.ts'

function jobPath(feed: Feed, id: string) {
  const { store, me, team } = feed
  // The count projection intentionally omits progress/history. Recheck a
  // referenced task by id so its notification counts equally in both views.
  const row = store.db
    .prepare(
      `SELECT j.body,c.agent,json_extract(c.body,'$.access') AS access
    FROM jobs j JOIN conversations c ON c.id=j.session AND c.user=j.user AND c.team=j.team
    WHERE j.id=? AND j.team=? AND j.user=?`,
    )
    .get(id, team.id, me.id)
  if (!row || row.access !== feed.conversationAccess) return
  const j = JSON.parse(String(row.body)) as WorkItem
  const a = team.agents.find((a) => a.id === j.agent)
  if (
    j.owner === me.id &&
    j.id === id &&
    !j.assignment &&
    !j.withheld &&
    a &&
    a.id === row.agent &&
    canUse(a, me) &&
    jobSourcesVisible(team, j, me.id)
  )
    return 'tasks/item/' + j.id
}

// Old impact rows can outlive the responsibility that generated them.
// Never copy a stored name or action into a reminder. The permission
// inventory is owner-only. Other people get only a current, authorized target.
function destination(feed: Feed, items: ImpactItem[]) {
  const { me, team, store } = feed
  if (me.role === 'owner') return 'business/impact'
  for (const item of items) {
    if (item.kind === 'employee') {
      const e = team.employees?.find((e) => e.id === item.id && e.manager === me.id && e.status !== 'retired')
      if (e) return 'staff/' + e.id + '/' + team.id
    }
    if (item.kind === 'plan') {
      const p = store.db
        .prepare(
          "SELECT employee,json_extract(body,'$.postGrant') AS grantId FROM staffPlans WHERE team=? AND id=?",
        )
        .get(team.id, item.id)
      const e = team.employees?.find(
        (e) => e.id === p?.employee && e.manager === me.id && e.status !== 'retired',
      )
      if (e && p && postVisible(me, e, { postGrant: p.grantId ? String(p.grantId) : undefined }))
        return 'staff/' + e.id + '/' + team.id + '/plan/' + item.id
    }
    if (item.kind === 'version' && isEditor(me.role)) {
      const a = team.agents.find((a) => a.id === item.id.split('/')[0] && a.owner === me.id)
      if (a) return 'edit/' + a.id + '/' + team.id
    }
    if (item.kind === 'trial' && isEditor(me.role)) {
      const r = store.db
        .prepare(
          "SELECT json_extract(body,'$.agentId') AS agent FROM runs WHERE team=? AND id=? AND json_extract(body,'$.user')=? AND json_extract(body,'$.staffCase') IS NULL",
        )
        .get(team.id, item.id, me.id)
      if (r && team.agents.some((a) => a.id === r.agent && a.owner === me.id)) return 'quality/' + r.agent
    }
    if (item.kind === 'job' || item.kind === 'review') {
      const approval = 'tasks/review/' + item.id
      if ([...feed.items.values()].some((d) => d.path === approval)) return approval
      if (
        isEditor(me.role) &&
        team.reviews?.some((r) => r.id === item.id && (r.user === me.id || r.assigned === me.id))
      )
        return 'reviews/' + item.id
      const task = jobPath(feed, item.id)
      if (task) return task
    }
  }
}
export function accessTodos(feed: Feed) {
  const { me, team, store, scope, now, add } = feed
  if (me.role === 'owner') {
    const due = dueCount(store, team)
    if (due)
      add({
        key: 'impact/review',
        category: 'access',
        title: due + ' 项岗位授权待复核',
        action: '核对权限清单',
        path: 'business/impact',
        revision: due,
      })
  }
  // The module's own table is the single read receipt. Never cap the unread
  // set at the permission popover's first page, including on badge requests.
  for (const r of store.db
    .prepare(
      `SELECT id,at,seen,body FROM impactNotices WHERE team=? AND user=?
      AND (seen IS NULL OR at>?) AND json_extract(body,'$.scope')=?`,
    )
    .iterate(team.id, me.id, now - 30 * day, scope)) {
    const id = String(r.id)
    const path = destination(feed, JSON.parse(String(r.body)).items)
    if (path)
      add({
        key: 'impact/' + id,
        category: 'access',
        title: '负责事项的权限或依赖已变化',
        action: me.role === 'owner' ? '核对变更记录' : '查看负责事项',
        at: Number(r.at),
        status: 'notice',
        path,
        impactNotice: id,
        read: r.seen != null,
      })
  }
}

// Equivalent to impactApi('read') inside the existing batch transaction.
// A second BEGIN IMMEDIATE would split an all-or-nothing read across sources.
export function readImpact({ store, me, team, scope, now }: InboxContext, id: string) {
  store.db
    .prepare(
      `UPDATE impactNotices SET seen=? WHERE team=? AND user=? AND id=?
    AND seen IS NULL AND json_extract(body,'$.scope')=?`,
    )
    .run(now, team.id, me.id, id, scope)
  store.touch(team.id)
}
