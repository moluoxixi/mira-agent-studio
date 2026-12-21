import { allowedAtResume } from '@mira/domain/execution'
import type { Action, Space } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Member } from '@mira/contracts/identity'
import type { ImpactChange, ImpactItem } from '@mira/contracts/impact'
import { environmentsOf } from '@mira/domain/execution'
import { boundResources, isLibrary } from '@mira/domain/knowledge'
import { businessStamp, stopCoversPost } from '../operations/public.ts'
import { egressStamp } from '../connections/public.ts'
import {
  capabilityStamp,
  credential,
  definition,
  environmentStamp,
  fingerprint,
  trialHash,
} from '../../domain/core.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

export function label(value: string | undefined, fallback: string) {
  return value && !credential.test(value) && !/https?:\/\/|[\r\n]/i.test(value)
    ? value.slice(0, 100)
    : fallback
}
export function ownerName(space: Space, id?: string) {
  return label(space.members.find((m) => m.id === id && !m.digital)?.name, '无人负责')
}
export const opNames: Record<string, string> = {
  'service.update': '调整服务授权',
  'service.sync': '刷新工具定义',
  'kb.save': '更新知识文档',
  'kb.remove': '删除知识文档',
  'kb.policy': '调整知识授权',
  'model.update': '调整模型授权',
  'skill.save': '调整 Skill 授权',
  'skill.toggle': '调整 Skill 状态',
  'connector.save': '更新连接',
  'connector.toggle': '切换连接状态',
  'connector.remove': '移除连接',
  'member.update': '更改成员角色',
  'member.remove': '移除成员',
  'team.transfer': '移交团队管理权限',
  'agent.transfer': '移交助手负责人',
  'review.absence': '调整审批代理',
  profile: '更新岗位授权',
  handover: '交接岗位',
  status: '变更岗位状态',
  save: '调整运行环境',
  disable: '收回操作授权',
  rule: '调整操作授权',
  stop: '紧急停用',
  resume: '恢复授权',
  revoke: '批量回收权限',
  review: '批量复核权限',
}
const state = (enabled?: boolean) => (enabled ? '已启用' : '已停用')
const personKey = (m: Member) => fingerprint([m.role, m.access])
const vkey = (id: string, v?: number | null) => id + '/' + (v ?? 'draft')
// Match Staff.handle's selector for each operation. Extra form fields must
// never move the impact check to an employee other than the one being edited.
const staffTarget = (x: Action) => String((x.op === 'status' ? x.staff : x.id) ?? '').trim()

function serviceChanges(a: Space, b: Space, x: Action): ImpactChange[] {
  const s = a.services.find((s) => s.id === x.id),
    t = b.services.find((s) => s.id === x.id)
  if (!s || !t) return []
  const result: ImpactChange[] = []
  const name = label(s.name, '团队服务')
  if (isLibrary(s)) {
    if (x.op === 'kb.policy')
      result.push({
        target: name,
        before: '授权 v' + (s.policy?.revision ?? 0),
        after: '授权 v' + (t.policy?.revision ?? 0),
      })
    else if (x.op === 'kb.save' || x.op === 'kb.remove')
      result.push({
        target: name,
        before: x.doc ? '文档 v' + x.v : '未添加',
        after: x.op === 'kb.remove' ? '已移除' : '文档 v' + ((x.v || 0) + 1),
      })
    if (x.op.startsWith('kb.')) return result
  }
  for (const id of new Set([...s.capabilities, ...t.capabilities].map((c) => c.id))) {
    const old = s.capabilities.find((c) => c.id === id),
      next = t.capabilities.find((c) => c.id === id)
    if (fingerprint(capabilityStamp(s, id)) === fingerprint(capabilityStamp(t, id))) continue
    const info = (r: typeof s, c: typeof old) =>
      !c
        ? '未登记'
        : [
            !r.enabled ? '已停用' : r.allowed.includes(id) ? '已授权' : '未授权',
            r.approval ? '需审批' : '常规审批',
            r.document ? '资料 v' + r.document.version : '定义 ' + definition(c).slice(0, 10),
            '授权 v' + (r.grantsRev?.[id] || 0),
          ].join(' · ')
    result.push({
      target: name + ' · ' + label((next || old)?.name, '服务能力'),
      before: info(s, old),
      after: info(t, next),
    })
  }
  return result
}
function changesFor(a: Space, b: Space, x: Action, title: string): ImpactChange[] {
  const rev = (n?: number) => '版本 ' + (n || 0)
  const single = (target: string, before: string, after: string) => [{ target, before, after }]
  if (x.op.startsWith('kb.') || x.op.startsWith('service.')) return serviceChanges(a, b, x)
  if (x.op === 'model.update') {
    return [...new Set([...a.models, ...b.models])]
      .filter((id) => a.models.includes(id) !== b.models.includes(id))
      .map((id) => ({
        target: label(id, '模型'),
        before: state(a.models.includes(id)),
        after: state(b.models.includes(id)),
      }))
  }
  if (x.op === 'save' && !x.target) {
    const env = environmentsOf(a).find((e) => e.id === x.id),
      next = environmentsOf(b).find((e) => e.id === x.id)
    if (!env || !next) return []
    const info = (e: typeof env) =>
      [
        rev(e.revision),
        state(e.enabled),
        e.steps + ' 轮',
        e.enforceAll ? '全部调用' : '旧版自动调用',
        e.allowTools ? '允许工具' : '限制工具',
        e.allowExternal ? '允许外连' : '限制外连',
      ].join(' · ')
    return single(label(env.name, '运行环境'), info(env), info(next))
  }
  if (x.op.startsWith('skill.')) {
    const s = a.skills.find((s) => s.id === x.id),
      t = b.skills.find((s) => s.id === x.id)
    if (!s || !t) return []
    const info = (v: typeof s) =>
      [
        state(v.enabled),
        rev(v.versions.at(-1)?.v),
        v.scope === 'restricted' ? '专属' : v.scope === 'team' ? '团队' : '个人',
      ].join(' · ')
    return single(s.scope === 'team' ? label(s.name, '团队 Skill') : '专属 Skill', info(s), info(t))
  }
  if (x.op.startsWith('connector.'))
    return single('已登记连接', rev(x.at), 'connector.remove' === x.op ? '已移除' : '已更新')
  if (['disable', 'rule', 'stop', 'resume', 'save'].includes(x.op)) {
    const old = x.target ? a.egress : a.business,
      next = x.target ? b.egress : b.business
    return single(title, rev(old?.revision), rev(next?.revision))
  }
  if (['profile', 'handover', 'status'].includes(x.op)) {
    const e = a.employees?.find((e) => e.id === staffTarget(x))
    return e ? single('工号 ' + e.code, rev(e.rev), rev(e.rev + 1)) : []
  }
  const m = a.members.find((m) => m.id === x.id)
  if (x.op.startsWith('member.') || x.op === 'team.transfer') {
    const role = (m?: Member) =>
      m ? { owner: '管理员', publisher: '发布人', editor: '编辑者', member: '使用者' }[m.role] : '已移除'
    return single(label(m?.name, '团队成员'), role(m), role(b.members.find((m) => m.id === x.id)))
  }
  return single(title, '原授权', '重新核对')
}

export type Analysis = {
  title: string
  items: ImpactItem[]
  owners: Map<string, ImpactItem[]>
  changes: ImpactChange[]
  tokens: unknown[]
  codes: Set<string>
  pause: Set<string>
}
export function analysis(title: string, changes: ImpactChange[] = []): Analysis {
  return { title, changes, items: [], owners: new Map(), tokens: [], codes: new Set(), pause: new Set() }
}
export function addImpact(
  report: Analysis,
  item: ImpactItem,
  recipients: (string | undefined)[],
  stamp: unknown,
) {
  report.items.push(item)
  report.tokens.push([item.kind, item.id, stamp])
  for (const id of new Set(recipients))
    if (id) {
      const items = report.owners.get(id) || []
      items.push(item)
      report.owners.set(id, items)
    }
}
// Use the same service, release and environment resolution as actual execution.
// Never use the discovery timestamp as a version. Business and external grants
// are evaluated separately because they are not part of the draft trial hash.
function policy(t: Space, id: string, c: AgentConfig, depth = 0): string {
  const dependencies = [
    'connection/' + c.model,
    ...c.skills.map((s) => 'share/' + s.id),
    ...boundResources(c).flatMap((b) => {
      const source = t.services.find((s) => s.id === b.id)?.index?.source
      return source ? ['connection/' + source] : []
    }),
    ...(c.links || []).flatMap((l) => ['connection/' + l.id, 'agent/' + l.id]),
  ]
  return fingerprint([
    businessStamp(t, id, '', c.services, dependencies),
    egressStamp(t, id, c),
    depth < 2 &&
      (c.links || []).map((link) => {
        const linked = t.agents.find((a) => a.id === link.id)?.releases.find((r) => r.v === link.v)
        return linked && policy(t, link.id, linked.config, depth + 1)
      }),
  ])
}
export function planReferences(store: Store, team: string) {
  return store.db
    .prepare(
      `SELECT id,employee,json_extract(body,'$.agent') AS agent,
    json_extract(body,'$.by') AS actor,json_extract(body,'$.rev') AS rev
    FROM staffPlans WHERE team=? AND json_extract(body,'$.active')=1 ORDER BY id`,
    )
    .all(team)
}
export type SelectedImpact = {
  employees: Set<string>
  changes: ImpactChange[]
  tokens: unknown[]
  resources: Map<string, Set<string>>
  whole: Set<string>
}
export function collectImpact(
  store: Store,
  before: Space,
  after: Space,
  x: Action,
  selection?: SelectedImpact,
  plans?: ReturnType<typeof planReferences>,
) {
  const title = x.target && ['save', 'disable'].includes(x.op) ? '调整外发授权' : opNames[x.op]
  const result = analysis(title, selection?.changes || changesFor(before, after, x, title))
  const staffChange = ['profile', 'handover', 'status'].includes(x.op)
  const staffId = staffChange
    ? staffTarget(x)
    : ['stop', 'resume'].includes(x.op) && x.kind === 'staff'
      ? x.key
      : undefined
  const absence = x.op === 'review.absence' ? x.id : undefined
  const people = new Set(
    before.members
      .filter((m) => {
        if (m.digital || selection) return false
        const n = after.members.find((n) => n.id === m.id)
        return !n || personKey(m) !== personKey(n)
      })
      .map((m) => m.id),
  )
  const changed = new Set<string>(),
    invalidTrials = new Map<string, string>()
  const relevantStaff = new Set<string>(),
    wholePost = new Set<string>()
  const staffAgents = new Set<string>()
  const actorScope = new Map(before.members.map((m) => [m.id, personKey(m)]))
  if (selection) result.tokens.push(selection.tokens)
  const affectedStaff = (id: string) => staffId === id || !!selection?.employees.has(id)
  for (const agent of before.agents) {
    const versions = [{ v: null, config: agent.draft, members: [] as string[] }, ...agent.releases]
    for (const { config, v, members } of versions) {
      const key = vkey(agent.id, v)
      const byPerson =
        people.has(agent.owner) ||
        members.some((id) => people.has(id)) ||
        (x.op === 'agent.transfer' && x.id === agent.id)
      const hash = trialHash(before, config, agent.id)
      const stale = hash !== trialHash(after, config, agent.id)
      const prior = policy(before, agent.id, config)
      const rules = !selection && prior !== policy(after, agent.id, config)
      const specific = selection && [...selection.resources.values()].some((ids) => ids.has(key))
      if (!stale && !rules && !byPerson && !specific) continue
      if (stale || rules) changed.add(key)
      if (stale) invalidTrials.set(key, hash)
      const name = label(config.name, '助手') + (v === null ? ' · 草稿 r' + agent.rev : ' · v' + v)
      const action = stale
        ? v === null
          ? '需重新试跑'
          : '需重新授权或重测'
        : byPerson
          ? '核对负责人和使用范围'
          : '核对授权范围'
      addImpact(
        result,
        { kind: 'version', id: key, name, action },
        [agent.owner, after.agents.find((a) => a.id === agent.id)?.owner],
        [
          hash,
          prior,
          agent.owner,
          agent.rev,
          agent.live,
          agent.releaseRev,
          members,
          agent.checkRev,
          x.op === 'service.sync' ? trialHash(after, config, agent.id) : undefined,
          x.op === 'save' && !x.target ? environmentStamp(after, config) : undefined,
        ],
      )
    }
  }
  for (const e of before.employees || []) {
    const full = affectedStaff(e.id) || people.has(e.manager) || e.dispatchers.some((id) => people.has(id))
    const agents = e.agents.filter(
      (pin) =>
        !selection &&
        changed.has(vkey(pin.id, pin.v)) &&
        (!['stop', 'resume'].includes(x.op) ||
          stopCoversPost(before, e.id, pin.id, { kind: x.kind, key: x.key })),
    )
    if (!full && !agents.length) continue
    relevantStaff.add(e.id)
    if (affectedStaff(e.id) && (!selection || selection.whole.has(e.id))) wholePost.add(e.id)
    for (const p of agents) staffAgents.add(e.id + '/' + p.id)
    result.codes.add(e.code)
    const next = after.employees?.find((n) => n.id === e.id)
    addImpact(
      result,
      {
        kind: 'employee',
        id: e.id,
        name: e.code + ' · ' + label(e.name, '数字员工'),
        action: staffChange ? '需核对岗位与交接' : selection ? '核对回收后的岗位权限' : '需重新核对岗位授权',
      },
      [e.manager, next?.manager, staffChange ? x.manager : undefined],
      [
        e.rev,
        e.manager,
        e.status,
        e.agents,
        e.until,
        !!e.until && e.until <= Date.now(),
        actorScope.get(e.manager),
      ],
    )
  }
  for (const review of before.reviews || []) {
    if (review.status !== 'pending') continue
    const current = after.reviews?.find((r) => r.id === review.id)
    if (
      !changed.has(vkey(review.agent, review.restore)) &&
      !people.has(review.user) &&
      !review.members.some((i) => people.has(i)) &&
      !(review.assigned && (people.has(review.assigned) || review.assigned === absence)) &&
      current?.status === 'pending' &&
      current.assigned === review.assigned
    )
      continue
    addImpact(
      result,
      {
        kind: 'review',
        id: review.id,
        name: '发布申请 · ' + label(review.name, '助手'),
        action: current?.status === 'expired' ? '已失效，需重测并重新提交' : '需核对审批资格与授权',
      },
      [review.user, review.assigned, current?.assigned],
      [review.hash, review.rev, review.assigned, review.proof?.runId, current?.assigned],
    )
  }
  if (!changed.size && !people.size && !relevantStaff.size && !absence) return result
  const hitsStaff = (id: string, agent: string, v?: number) =>
    wholePost.has(id) ||
    staffAgents.has(id + '/' + agent) ||
    !!selection?.resources
      ?.get(id)
      ?.has(
        vkey(agent, v ?? before.employees?.find((e) => e.id === id)?.agents.find((a) => a.id === agent)?.v),
      )
  // Only metadata is selected. Job arguments, assignment instructions, private
  // commissions, plan titles, event secrets and approval content stay in place.
  for (const p of plans ?? planReferences(store, before.id)) {
    const id = String(p.id),
      staff = String(p.employee),
      actor = String(p.actor)
    if (!hitsStaff(staff, String(p.agent)) && !people.has(actor)) continue
    const e = before.employees?.find((e) => e.id === staff)
    if (e) result.codes.add(e.code)
    const pause = !['resume', 'handover'].includes(x.op)
    if (pause) result.pause.add(id)
    addImpact(
      result,
      {
        kind: 'plan',
        id,
        name: (e?.code || '岗位') + ' · 计划 ' + id.slice(-8),
        action: pause ? '暂停，核对授权后手动启用' : '核对计划授权',
      },
      [actor, e?.manager],
      [p.rev, staff, p.agent, actor],
    )
  }
  for (const j of store.db
    .prepare(
      `SELECT id,user,status,json_extract(body,'$.agent') AS agent,
    json_extract(body,'$.v') AS v,json_extract(body,'$.assignedReviewer') AS reviewer,
    json_extract(body,'$.assignment.by') AS actor,json_extract(body,'$.attempt') AS attempt,
    json_extract(body,'$.resourceStamp') AS stamp,json_extract(body,'$.environments') AS environments
    FROM jobs WHERE team=? AND status IN ('approval','scheduled','queued','running','paused')
    AND (json_extract(body,'$.assignment') IS NULL OR json_extract(body,'$.assignment.lane')='post')
    ORDER BY id`,
    )
    .iterate(before.id)) {
    const agent = String(j.agent),
      id = String(j.id),
      user = String(j.user),
      reviewer = j.reviewer ? String(j.reviewer) : undefined
    if (j.actor && selection && !hitsStaff(user, agent, Number(j.v))) continue
    if (
      j.actor &&
      ['stop', 'resume'].includes(x.op) &&
      !stopCoversPost(before, user, agent, { kind: x.kind, key: x.key })
    )
      continue
    if (
      !changed.has(vkey(agent, Number(j.v))) &&
      !people.has(user) &&
      !people.has(String(j.actor)) &&
      !(reviewer && (people.has(reviewer) || reviewer === absence)) &&
      !hitsStaff(user, agent, Number(j.v))
    )
      continue
    const e = before.employees?.find((e) => e.id === user)
    const approval = j.status === 'approval'
    let action = approval ? '重新核对审批与授权' : '复核权限，受限步骤需暂停'
    if (x.op === 'save' && !x.target && j.environments) {
      const saved = (JSON.parse(String(j.environments)) as Space['environments'])?.find((e) => e.id === x.id)
      const env = environmentsOf(after).find((e) => e.id === x.id)
      if (saved && env && allowedAtResume(saved, env)) action = '沿用已锁定的环境版本'
    }
    addImpact(
      result,
      {
        kind: approval ? 'review' : 'job',
        id,
        name: (approval ? '任务审批' : '任务') + ' · ' + id.slice(-8),
        action,
      },
      [e?.manager || user, reviewer],
      [j.status, j.attempt, user, agent, j.v, j.stamp, reviewer],
    )
  }
  if (invalidTrials.size || people.size || changed.size)
    for (const r of store.db
      .prepare(
        `SELECT id,
    json_extract(body,'$.agentId') AS agent,json_extract(body,'$.user') AS actor,
    json_extract(body,'$.hash') AS hash,json_extract(body,'$.rev') AS rev,json_extract(body,'$.v') AS v,
    json_extract(body,'$.qualityVersion') AS pinned,
    json_extract(body,'$.status') AS status FROM runs WHERE team=?
    AND json_extract(body,'$.staffCase') IS NULL AND json_extract(body,'$.job') IS NULL
    AND json_extract(body,'$.commissionedBy') IS NULL
    AND (json_extract(body,'$.v') IS NULL OR json_extract(body,'$.status') IN ('running','waiting'))
    ORDER BY id`,
      )
      .iterate(before.id)) {
      const agent = before.agents.find((a) => a.id === r.agent)
      const draft = r.v == null
      if (!agent) continue
      const version = r.pinned == null ? null : Number(r.pinned)
      const k = vkey(agent.id, draft ? version : Number(r.v))
      if (!(draft ? invalidTrials.has(k) : changed.has(k)) && !people.has(String(r.actor))) continue
      if (draft) {
        if (version === null && r.rev !== agent.rev) continue
        const cfg = version === null ? agent.draft : agent.releases.find((rel) => rel.v === version)?.config
        if (!cfg || r.hash !== (invalidTrials.get(k) ?? trialHash(before, cfg, agent.id))) continue
      }
      const id = String(r.id)
      addImpact(
        result,
        {
          kind: draft ? 'trial' : 'job',
          id,
          name: (draft ? '试跑' : '运行') + ' · ' + id.slice(-8),
          action: draft ? '需重新试跑' : '重新核对执行权限',
        },
        [String(r.actor), agent.owner],
        [r.status, r.hash, r.rev, r.actor],
      )
    }
  return result
}
