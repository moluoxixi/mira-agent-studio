import type { Alert, Grant } from '../shared/billing.ts'
import { isEditor } from '../shared/types.ts'
import { incidentTodos } from './incident.ts'
import { billingTodos } from './billing.ts'
import { caseScope } from './billing-access.ts'
import { assigned as alertOwner } from './billing-admin.ts'
import { entries } from './billing-data.ts'
import { credential } from './core.ts'
import { accessOf, assigned, getSpace, grantStatus, ownerValid, receipts } from './gateway-data.ts'
import { day, daysAhead, type Feed } from './inbox-data.ts'
import { currentGaps } from './logs-data.ts'
import { policyTodos } from './policy-doc.ts'
import { caseView, notifications, type Issue } from './quality-cases.ts'
import { rows } from './quality-data.ts'
import { policyOf, reviewerOf, reviewView, type Assessment } from './quality-review.ts'

function billing({ team, store, me, add, countOnly, now }: Feed) {
  // Collection, recovery, escalation and acknowledgements belong to COST-05.
  // Do not cause a logs sync on idle teams with no applicable rules.
  if (
    !store.db
      .prepare("SELECT 1 FROM billingEntries WHERE team=? AND kind IN ('rule','alert','grant') LIMIT 1")
      .get(team.id) &&
    !currentGaps(store, team.id).length
  )
    return
  const pending = billingTodos(store, team, me.id)
  const alerts = entries<Alert>(store, team.id, 'alert')
  const grants = entries<Grant>(store, team.id, 'grant')
  const all = new Map([...alerts, ...grants].map((a) => [a.id, a]))
  let cases: ReturnType<typeof caseScope> | undefined
  function readable(root?: string) {
    if (!root) return true
    const refs = store.db
      .prepare(
        `SELECT json_extract(body,'$.staffCase') AS id FROM billingCalls
      WHERE team=? AND root=? AND json_extract(body,'$.staffCase') IS NOT NULL
      UNION SELECT json_extract(body,'$.staffCase') FROM runs WHERE team=? AND
      coalesce(json_extract(body,'$.job'),json_extract(body,'$.trace'),id)=? AND json_extract(body,'$.staffCase') IS NOT NULL`,
      )
      .all(team.id, root, team.id, root)
    return refs.every((r) => (cases ??= caseScope(store, team, me)).canRead(String(r.id)))
  }
  for (const t of pending) {
    const record = all.get(t.id)
    if (!record || t.owner !== me.id || !readable(record.root)) continue
    const path =
      record.scope === 'platform' && 'state' in record && me.role !== 'owner'
        ? 'usage/platform/' + t.id
        : t.path
    add({
      key: 'billing/' + t.id,
      category: 'billing',
      title: credential.test(t.title) ? '运营告警' : t.title,
      at: t.at,
      due: t.due || undefined,
      action: t.action,
      path,
    })
  }
  if (countOnly) return
  for (const a of alerts) {
    const at = a.recovered || a.resolved || a.ack
    if (!at || at < now - 30 * day || alertOwner(team, a).id !== me.id || !readable(a.root)) continue
    add({
      key: 'billing/' + a.id,
      category: 'billing',
      status: 'done',
      title: a.recovered ? '运营告警已恢复' : a.resolved ? '运营告警已解决' : '运营告警已确认',
      at,
      action: '查看处置记录',
      path: 'usage/alerts/' + a.id,
    })
  }
  for (const g of grants) {
    if (
      g.state === 'pending' ||
      (me.role !== 'owner' && g.user !== me.id) ||
      !readable(g.root) ||
      (g.decided || g.until) < now - 30 * day
    )
      continue
    add({
      key: 'billing/' + g.id,
      category: 'billing',
      status: 'done',
      title: '临时提额' + { approved: '已批准', rejected: '已驳回', expired: '已到期' }[g.state],
      at: g.decided || g.until,
      action: '查看额度记录',
      path: 'usage/grants/' + g.id,
    })
  }
}

function quality(feed: Feed) {
  const { store, team, me, add } = feed
  for (const n of notifications(feed)) {
    add({
      key: 'quality/notice/' + n.id,
      category: 'quality',
      title: '回答质量处理结果',
      status: 'notice',
      at: n.at,
      read: !!n.read,
      qualityNotice: n.id,
      action: '查看通知',
      path: 'quality/feedback/' + n.id,
    })
  }
  if (!isEditor(me.role)) return
  for (const issue of rows<Issue>(store, team.id, 'case')) {
    if (issue.private || issue.status === 'closed' || issue.status === 'rejected') continue
    if (issue.assignee && issue.assignee !== me.id) continue
    const v = caseView(feed, issue)
    if (!v?.manage) continue
    add({
      key: 'quality/case/' + v.id,
      category: 'quality',
      title: v.status === 'accepted' ? '纠错待回归验证' : '反馈待核实',
      revision: v.rev,
      at: v.at,
      action: '核对反馈',
      path: 'quality/feedback/' + v.id,
    })
  }
  for (const review of rows<Assessment>(store, team.id, 'assessment')) {
    const p = policyOf(feed, review.agent)
    if (reviewerOf(feed, p)?.id !== me.id) continue
    const v = reviewView(feed, review)
    if (!v?.canReview || (v.verdict && !v.pending)) continue
    add({
      key: 'quality/assessment/' + v.id,
      category: 'quality',
      title: v.pending ? '评审分歧待裁定' : '回答待人工抽查',
      revision: v.accessStamp + '/' + v.pending,
      at: v.at,
      action: v.pending ? '提交裁定' : '查看脱敏样本',
      path: 'quality/review/' + v.id,
    })
  }
}

function gateway({ store, team, me, now, add }: Feed) {
  if (!isEditor(me.role)) return
  const s = getSpace(store, team.id)
  const reviewer = me.role === 'owner' || assigned(s, me, 'reviewers')
  const apps = new Map(s.apps.map((a) => [a.id, a]))
  for (const g of s.grants) {
    const app = apps.get(g.app)
    if (!app || app.disabled || !ownerValid(team.members, app.owner, app.access)) continue
    const status = grantStatus(s, g, app, team.members, now)
    const own = app.owner === me.id && app.access === accessOf(me)
    const info = {
      key: 'gateway/' + g.id,
      at: g.at,
      due: g.expires,
      path: 'gateway/grants/' + g.id,
      revision: g.revision,
    }
    if (reviewer && !own && me.id !== g.applicant && status === '待审批') {
      add({ ...info, category: 'approval', title: '应用接入待复核', action: '审批授权范围' })
    } else if (
      own &&
      g.state === 'active' &&
      (status === '生效中' || status === '已到期' || status === '版本已下线')
    ) {
      const retire = s.versions.find((v) => v.version === g.version)?.retire
      if (g.version !== s.current && g.expires > now && retire) {
        add({
          ...info,
          category: 'access',
          title: '接入版本需要迁移',
          path: 'gateway/versions/' + g.id,
          due: Math.min(retire, g.expires),
          action: '核对版本迁移',
        })
      } else if (g.expires <= now + daysAhead) {
        add({
          ...info,
          category: 'access',
          title: '应用授权' + (g.expires <= now ? '已到期' : '即将到期'),
          action: '核对并申请续期',
        })
      }
    }
  }
  if (!assigned(s, me, 'approvers')) return
  for (const r of receipts(store, team.id)) {
    if (r.status !== 'pending' || r.expires <= now) continue
    const grant = s.grants.find((g) => g.id === r.grant)
    const app = apps.get(r.app)
    if (
      !grant ||
      !app ||
      r.revision !== grant.revision ||
      app.owner === me.id ||
      grant.applicant === me.id ||
      grantStatus(s, grant, app, team.members, now) !== '生效中'
    )
      continue
    add({
      key: 'gateway/order/' + r.id,
      category: 'approval',
      title: '应用调价待审批',
      at: r.at,
      due: r.expires,
      action: '核对调价',
      path: 'gateway/orders/' + r.id,
    })
  }
}

export function serviceTodos(feed: Feed) {
  const { store, team, me, add, now } = feed
  billing(feed)
  for (const item of incidentTodos(store, team, me)) add(item)
  for (const t of policyTodos(store, me.id, team.id)) {
    if (t.owner !== me.id) continue
    const type = t.id.split('/')[1]
    // Neither the topic nor a source document's name is notification text.
    const title =
      type === 'approval'
        ? '制度待审核'
        : type === 'renew'
          ? '制度待更新'
          : type === 'memory'
            ? '关联记忆待复核'
            : '制度依据待补录'
    add({ key: t.id, category: 'knowledge', title, action: t.action, due: t.due, path: t.route })
  }
  quality(feed)
  gateway(feed)
  if (me.role !== 'owner') return
  for (const r of team.business?.rules || []) {
    if (!r.enabled || r.until > now + daysAhead) continue
    add({
      key: 'rule/' + r.service + '/' + r.tool,
      category: 'access',
      due: r.until,
      revision: r.revision,
      title: '业务操作授权' + (r.until <= now ? '已到期' : '即将到期'),
      action: '复核操作授权',
      path: 'business/rules',
    })
  }
  for (const r of team.egress?.rules || []) {
    if (!r.enabled || r.until > now + daysAhead) continue
    add({
      key: 'outbound/' + r.target,
      category: 'access',
      due: r.until,
      revision: r.revision,
      title: '外发授权' + (r.until <= now ? '已到期' : '即将到期'),
      action: '复核接收范围',
      path: 'business/outbound',
    })
  }
  for (const s of team.business?.stops || []) {
    add({
      key: 'stop/' + s.kind + '/' + s.key,
      category: 'access',
      at: s.at,
      revision: s.at,
      title: '业务已紧急停用',
      action: '查看停用范围',
      path: 'business/pause',
    })
  }
}
