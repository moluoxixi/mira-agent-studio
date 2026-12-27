import { inboxQueries } from './repository.generated.ts'
import type { InboxBoard, InboxLink, InboxItem } from '@mira/domain/inbox'
import { isEditor, liveOf, serving } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import { canUse, credential } from '../../domain/core.ts'
import { counts, type Feed } from './inbox-data.ts'
import { visible } from '../../domain/staff-access.ts'

const order: Record<InboxItem['status'], number> = { overdue: 0, todo: 1, notice: 2, progress: 3, done: 4 }
function sortItems(a: InboxItem, b: InboxItem) {
  return (
    order[a.status] - order[b.status] ||
    (order[a.status] < 2 ? (a.due || Infinity) - (b.due || Infinity) : 0) ||
    Number(b.unread) - Number(a.unread) ||
    (b.at || 0) - (a.at || 0) ||
    a.id.localeCompare(b.id)
  )
}
export function home(feed: Feed): InboxBoard {
  const { store, team, me, items, guide, now } = feed
  const links: InboxLink[] = []
  const roles: string[] = []
  const add = (label: string, path: string, detail: string) => links.push({ label, path, detail })
  const staff = (team.employees || [])
    .filter((e) => visible(me, e) && e.status !== 'retired')
    .map((e) => ({
      id: e.id,
      name: credential.test(e.name) ? '数字员工' : e.name,
      code: e.code,
      manager: e.manager === me.id,
    }))
  if (store.registry.operator(me.id)) {
    roles.push('平台管理员')
    const db = store.control?.info()
    const health = !db ? '本机存储' : db.online ? '中心存储在线' : '中心存储异常'
    add('系统健康', 'platform', health + ' · 查看队列与隔离自检')
    add('运行监控', 'usage/monitor', '查看服务状态和调用失败')
  }
  if (me.role === 'owner') {
    roles.push('团队管理员')
    add('团队与权限', 'team', '管理成员、角色与团队设置')
    add('用量与预算', 'usage/budget', '查看限额和预算使用情况')
    add('操作授权', 'business/rules', '核对审批资格、范围与期限')
    add('授权复核', 'business/impact', '检查岗位授权和变更记录')
    add('外发范围', 'business/outbound', '核对接收方和允许的字段')
    add('紧急停用', 'business/pause', '暂停或恢复指定范围')
  }
  if (staff.some((e) => e.manager)) {
    roles.push('主管')
    add('员工事项', 'staff/' + staff.find((e) => e.manager)!.id + '/' + team.id, '处理异常、验收交付与交接')
  }
  if (isEditor(me.role)) {
    roles.push('创建者')
    const chosen = team.agents.find((a) => a.owner === me.id) || team.agents[0]
    add('测试与复测', chosen ? 'quality/' + chosen.id : 'quality', '维护题库，核对发布依据')
    add('发布审核', 'reviews', '查看申请与当前处理人')
    add('创建助手', 'edit/new', '开始编写草稿')
  }
  roles.push('员工')
  add('办理进度', 'tasks', '查看任务和历史结果')
  add('业务回执', 'business', '查单与核对未结操作')
  if (me.role === 'owner') add('日志中心', 'logs', '按事件核对授权与处置记录')
  // Rank usable publications by the viewer's own conversations only.
  const used = new Map(
    inboxQueries(store.db)
      .listConversationsAgentUsesByTeamUser({
        team: team.id,
        user: me.id,
        conversationAccess: feed.conversationAccess,
      })
      .map((r) => [String(r.agent), Number(r.uses)]),
  )
  function requiresApproval(config: AgentConfig, seen = new Set<string>()): boolean {
    if (team.approveTasks || config.approve) return true
    return (config.links || []).some(({ id }) => {
      if (seen.has(id)) return false
      seen.add(id)
      const child = team.agents.find((a) => a.id === id)
      const cfg = child && liveOf(child)?.config
      return !!cfg && requiresApproval(cfg, seen)
    })
  }
  const assistants = team.agents
    .filter((a) => canUse(a, me))
    .sort((a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0) || b.updated - a.updated)
    .slice(0, 5)
    .map((a) => {
      const config = serving(a, me.id)!.config
      return {
        id: a.id,
        name: credential.test(config.name) ? '已发布助手' : config.name,
        icon: config.icon,
        sample: !!a.sample,
        approval: requiresApproval(config),
      }
    })
  return {
    ...counts(feed),
    items: [...items.values()].map((d) => d.item).sort(sortItems),
    roles,
    links,
    assistants,
    staff,
    guide,
    unbound: !store.account(me.id).login,
    asOf: now,
  }
}
