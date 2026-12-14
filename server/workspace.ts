import {
  captureProof,
  validateProof,
  reviewers,
  availableForReview,
  refreshCapabilities,
  updateGrants,
} from './releases.ts'
import { cleanQuestion } from './quality.ts'
import { isLibrary, libraryGrant } from '../shared/knowledge.ts'
import { projectedLibrary } from './library-access.ts'
import { permitted } from './access.ts'
import {
  canPublish,
  isEditor,
  last,
  liveOf,
  roles,
  serving,
  type TestProof,
  type Space,
  type Agent,
  type Action,
  type Member,
  type Model,
  type Run,
  type Service,
  type Audit,
} from '../shared/types.ts'
import {
  allow,
  canUse,
  audience,
  check,
  cleanConfig,
  trialHash,
  grantList,
  ids,
  number,
  required,
  resolveConfig,
  text,
  uid,
  list,
} from './core.ts'
import { visible as employeeVisible } from './staff-policy.ts'
import { setQuota } from './usage.ts'
import { changeSkill, projectSkills, revokeSkillGrants } from './skill-management.ts'
import { documentService } from './mcp.ts'

type Change = {
  team: Space
  me: Member
  providers: Model[]
  discovered?: Service
  runs: Run[]
  origin?: string
}
export function change({ team, me, providers, discovered, runs, origin }: Change, input: Action) {
  let { op, id } = input
  const now = Date.now()
  const owner = permitted(me, team.id, 'workspace', 'administer'),
    publisher = permitted(me, team.id, 'agent', 'publish')
  const audit = (action: string, target: string, detail = '', result?: string) => {
    const event: Audit = { at: now, by: me.name, action, target, detail }
    return { event, result }
  }
  allow(permitted(me, team.id, 'workspace', 'edit'))
  if (op === 'agent.save') {
    const config = cleanConfig(input.config)
    resolveConfig(team, config, providers, me.id, 'save', { path: id ? [id] : [], count: { n: 0 } })
    if (id) {
      const a = agent()
      checkRev(a)
      a.draft = config
      a.updated = now
      a.rev++
      return audit('保存草稿', config.name, '第 ' + a.rev + ' 次保存', a.id)
    }
    check(team.agents.length < 250, '当前空间最多可保存 250 个 Agent')
    const newId = uid()
    team.agents.unshift({
      id: newId,
      draft: config,
      live: null,
      rev: 1,
      releases: [],
      updated: now,
      created: now,
      owner: me.id,
    })
    return audit('创建 Agent', config.name, '', newId)
  }
  function agent() {
    return required(team.agents.find((a) => a.id === id))
  }
  function checkRev(a: Agent) {
    if (input.releaseRev !== undefined)
      check(input.releaseRev === (a.releaseRev || 0), '线上版本已变化，请刷新后核对发布范围', 409)
    check(input.rev === a.rev, '配置已更新，请刷新后再操作', 409)
  }
  if (op === 'agent.checks') {
    const a = agent()
    checkRev(a)
    check((a.checkRev || 0) === input.checkRev, '其他成员已更新测试集，请刷新重试', 409)
    a.checks = list(input.checks, cleanQuestion, 100)
    a.checkRev = (a.checkRev || 0) + 1
    return audit('更新测试集', a.draft.name, a.checks.length + ' 个问题', a.id)
  }
  if (op === 'agent.restoreDraft') {
    const a = agent()
    checkRev(a)
    const r = required(a.releases.find((r) => r.v === input.v))
    resolveConfig(team, r.config, providers, me.id, 'save', { path: [a.id], count: { n: 0 } })
    a.draft = structuredClone(r.config)
    a.rev++
    a.updated = now
    return audit('从历史版本恢复草稿', a.draft.name, 'v' + r.v, a.id)
  }
  if (op === 'agent.delete') {
    const a = agent()
    checkRev(a)
    allow(owner || me.id === a.owner)
    check(a.releases.length === 0, '有发布记录的 Agent 请使用下架功能')
    team.agents = team.agents.filter((a) => a.id !== id)
    return audit('删除草稿', a.draft.name)
  }
  function pilotGroup(a: Agent) {
    if (!input.pilot?.length) return
    const group = ids(input.pilot, 100)
    check(
      a.live &&
        !a.pilot &&
        group.length &&
        group.every(
          (id) =>
            team.members.some((m) => m.id === id && !m.digital && canUse(a, m)) &&
            (a.owner === id ||
              input.audience === 'team' ||
              (input.audience === 'selected' && Array.isArray(input.members) && input.members.includes(id))),
        ),
      '试点成员须同时拥有现行和待发布版本的使用权，请先结束已有试点',
    )
    return group
  }
  if (op === 'agent.stopPilot') {
    allow(publisher)
    const a = agent()
    checkRev(a)
    check(a.pilot && a.pilot.v === input.v, '试点版本已变更，请刷新重试', 409)
    delete a.pilot
    a.releaseRev = (a.releaseRev || 0) + 1
    return audit('停止试点', a.draft.name, '恢复原线上版本', a.id)
  }
  if (op === 'agent.review') {
    const a = agent()
    checkRev(a)
    const original = input.v ? required(a.releases.find((r) => r.v === input.v)) : undefined
    check(!original || a.live !== original.v, '此版本正在使用')
    const config = original?.config || a.draft
    resolveConfig(team, config, providers, me.id, 'review', { path: [a.id], count: { n: 0 } })
    const visibility = audience(team, input.members, input.audience)
    const hash = trialHash(team, config, a.id)
    team.reviews ??= []
    check(!team.reviews.some((r) => r.agent === a.id && r.status === 'pending'), '此 Agent 已有待审核申请')
    const proof = captureProof(team, a, config, runs)
    validateProof(team, a, hash, proof)
    const choices = reviewers(team, me.id, config)
    const assigned = input.reviewer ? choices.find((m) => m.id === input.reviewer) : choices[0]
    check(assigned, '没有合格的另一位审核人，请先在团队成员中分配发布人并核对 Skill 发布权')
    const key = uid()
    team.reviews.unshift({
      id: key,
      by: me.name,
      user: me.id,
      at: now,
      name: config.name,
      agent: a.id,
      rev: a.rev,
      hash,
      checkRev: a.checkRev || 0,
      proof,
      assigned: assigned.id,
      deadline: now + (team.reviewHours || 24) * 3600000,
      releaseRev: a.releaseRev || 0,
      pilot: pilotGroup(a),
      ...visibility,
      note: text(input.note, 240, 0),
      restore: original?.v,
      status: 'pending',
    })
    return audit('提交发布审核', config.name, original ? '回滚 v' + original.v : '草稿 r' + a.rev, key)
  }
  let approved: TestProof | undefined
  if (op === 'review.decide') {
    const review = required(team.reviews?.find((r) => r.id === id))
    check(review.status === 'pending', '申请已处理或已失效', 409)
    check(['withdrawn', 'approved', 'rejected'].includes(input.status))
    if (input.status === 'withdrawn') allow(review.user === me.id, '仅申请人可以撤回')
    else {
      allow(publisher)
      allow(review.user !== me.id && availableForReview(team, me), '需要另一位在岗发布人或管理员审核')
      allow(review.assigned === me.id, '此申请已转交，请由当前指派的审核人处理')
      allow(review.deadline && review.deadline > now, '审核时限已到，请刷新后由当前指派的审核人处理')
    }
    review.status = input.status
    review.reason = text(input.reason || '', 240, review.status === 'rejected' ? 1 : 0)
    review.reviewer = me.name
    review.decided = now
    if (input.status !== 'approved')
      return audit(input.status === 'rejected' ? '驳回发布申请' : '撤回发布申请', review.name)
    const a = required(team.agents.find((a) => a.id === review.agent))
    const cfg = review.restore ? required(a.releases.find((r) => r.v === review.restore)).config : a.draft
    allow(
      team.members.some((m) => m.id === review.user && isEditor(m.role)),
      '申请人的权限已变化',
    )
    check(
      a.rev === review.rev &&
        (a.checkRev || 0) === review.checkRev &&
        trialHash(team, cfg, a.id) === review.hash,
      '配置已变动，请重新申请',
      409,
    )
    approved = required(review.proof, '旧申请缺少锁定的试跑依据，请重新提交')
    input = {
      op: review.restore ? 'agent.rollback' : 'agent.publish',
      id: a.id,
      rev: a.rev,
      v: review.restore,
      releaseRev: review.releaseRev,
      pilot: review.pilot,
      audience: review.audience,
      members: review.members,
      note: review.note,
    }
    op = input.op
    id = a.id
  }
  if (['agent.publish', 'agent.rollback', 'agent.offline'].includes(op)) {
    allow(publisher, '请联系团队发布人或管理员')
    const a = agent()
    checkRev(a)
    if (op === 'agent.offline') {
      check(a.live, '当前没有上线版本')
      a.live = null
      delete a.pilot
      a.updated = now
      a.releaseRev = (a.releaseRev || 0) + 1
      return audit('下架 Agent', a.draft.name)
    }
    const original = op === 'agent.rollback' ? required(a.releases.find((r) => r.v === input.v)) : undefined
    check(!original || original.v !== a.live, '此版本正在使用')
    const config = original?.config || a.draft
    allow(!team.requireReview || approved, '请提交申请，由另一位发布人审核上线')
    resolveConfig(team, config, providers, me.id, 'publish', { path: [a.id], count: { n: 0 } })
    const v = a.releases.length + 1
    const permissions = audience(team, input.members, input.audience)
    const hash = trialHash(team, config, a.id)
    const proof = approved || captureProof(team, a, config, runs)
    validateProof(team, a, hash, proof)
    const pilot = pilotGroup(a)
    if (original)
      allow(
        permissions.members.every((id) => !a.revoked?.includes(id)),
        '已撤销的成员不可随回滚恢复授权',
      )
    // A rollback creates a new immutable release without reviving previous permissions.
    a.releases.push({
      v,
      config,
      at: now,
      by: me.name,
      note: text(input.note, 240, 0),
      ...permissions,
      restored: original?.v,
      runId: proof.runId,
      score: proof.score,
      proof,
    })
    if (pilot) a.pilot = { v, members: pilot }
    else {
      if (!original) delete a.revoked
      delete a.pilot
      a.live = v
    }
    a.updated = now
    a.releaseRev = (a.releaseRev || 0) + 1
    return audit(
      (approved ? '审核通过 · ' : '') + (original ? '回滚版本' : '发布 Agent'),
      config.name,
      (original ? 'v' + original.v + ' → ' : '') + 'v' + v,
      a.id,
    )
  }
  if (op === 'prompt.save' || op === 'prompt.delete') {
    const p = id ? required(team.prompts?.find((p) => p.id === id)) : undefined
    if (p) {
      allow(p.owner === me.id || (p.scope === 'team' && owner))
      check(input.v === last(p.versions).v, '提示词已有新版本，请刷新', 409)
    }
    if (op === 'prompt.delete') {
      const item = required(p)
      team.prompts = team.prompts?.filter((x) => x.id !== item.id)
      return audit('删除提示词模板', item.scope === 'team' ? item.name : '个人模板')
    }
    const name = text(input.name, 40),
      scope = input.scope === 'team' ? 'team' : 'personal'
    const v = { v: (p?.versions.length || 0) + 1, at: now, by: me.name, body: text(input.body, 6000) }
    const pid = p?.id || uid()
    team.prompts ??= []
    if (p) {
      check(p.scope !== 'team' || scope === 'team', '团队模板不能直接设为个人模板')
      p.versions.push(v)
      p.scope = scope
      p.name = name
    } else team.prompts.unshift({ id: pid, name, owner: me.id, scope, versions: [v] })
    return audit('保存角色提示词', scope === 'team' ? name : '个人模板', 'v' + v.v, pid)
  }
  if (op === 'skill.save' || op === 'skill.toggle') {
    const { skill, action } = changeSkill(team, me, input, now, origin)
    const target =
      skill.scope === 'team' ? skill.name : skill.scope === 'personal' ? '个人 Skill' : '专属 Skill'
    return op === 'skill.save'
      ? audit(action, target, 'v' + last(skill.versions).v, skill.id)
      : audit(action, target)
  }
  allow(owner, '仅管理员可以执行此操作')
  if (op === 'quota.save' || op === 'quota.remove')
    return audit(op === 'quota.save' ? '设置运行配额' : '移除运行配额', setQuota(team, providers, input))
  if (op === 'review.absence') {
    const person = required(
      team.members.find(
        (m) =>
          m.id === input.id &&
          !m.digital &&
          (canPublish(m.role) || team.business?.rules.some((r) => r.approvers.includes(m.id))),
      ),
    )
    const substitutes = (team.absences || []).filter((a) => a.user !== person.id && a.until > now)
    if (input.until) {
      const until = number(input.until, now + 366 * 86400000, now + 1000)
      const delegate = required(
        team.members.find(
          (m) =>
            m.id === input.delegate &&
            m.id !== person.id &&
            !m.digital &&
            !team.absences?.some((a) => a.user === m.id && a.until > now) &&
            (availableForReview(team, m) || team.business?.rules.some((r) => r.approvers.includes(m.id))),
        ),
        '请先分配另一位在岗审批人',
      )
      substitutes.push({ user: person.id, until, delegate: delegate.id })
    }
    team.absences = substitutes
    return audit(
      input.until ? '设置休假代理' : '结束休假',
      person.name,
      input.until ? '按原审批范围重新分配' : '重新参与分配',
    )
  }
  if (op === 'policy.update') {
    if (input.review || input.approveTasks)
      check(
        team.members.filter((m) => availableForReview(team, m)).length >= 2,
        '缺少另一位审核人，请先在团队成员中邀请或指定一位在岗发布人',
      )
    team.reviewHours = number(input.reviewHours ?? team.reviewHours ?? 24, 720)
    team.requireReview = input.review === true
    team.requireTests = input.tests === true
    team.approveTasks = input.approveTasks === true
    return audit(
      '调整审核规则',
      team.name,
      [
        team.requireReview ? '双人发布' : '允许直接发布',
        team.requireTests ? '必须通过测试' : '测试可选',
        team.approveTasks ? '任务需审批' : '常规任务可直接执行',
      ].join(' · '),
    )
  }
  if (op === 'service.document') {
    const name = text(input.name, 40),
      description = text(input.description, 140, 0),
      content = text(input.content, 5000)
    check(!team.services.some((s) => s.name === name), '已有同名资料，请更换名称')
    check(team.services.length < 64, '每个团队最多接入 64 项服务')
    const service = documentService(name, description || '团队只读资料', content)
    team.services.unshift(service)
    return audit('创建只读资料', name, 'v1', service.id)
  }
  if (op === 'service.add' || op === 'service.sync') {
    const found = required(discovered)
    const old = team.services.find((s) => s.source === found.source)
    if (old) {
      check(op === 'service.sync' && old.id === id, '此服务已接入')
      check(!isLibrary(old), '知识库授权请在知识库页面维护')
      refreshCapabilities(old, found)
      old.offersSkills = found.offersSkills
      old.allowSkills = !!old.allowSkills && !!old.offersSkills
      old.at = Math.max(now, old.at + 1)
      return audit('刷新 MCP 能力', found.name, '新增能力默认未授权', old.id)
    }
    check(op === 'service.add')
    check(team.services.length < 64, '每个团队最多接入 64 项服务')
    if (isLibrary(found))
      found.policy = { scope: 'selected', grants: [{ id: me.id, level: 'read' }], revision: 0 }
    team.services.unshift(found)
    return audit('登记 MCP 服务', found.name, '等待授权', found.id)
  }
  if (op === 'service.update') {
    const s = required(team.services.find((s) => s.id === id))
    check(s.capabilities.length || s.offersSkills, '该服务不在当前授权名单，请联系平台管理员检查登记信息')
    check(input.at === s.at, '服务已更新，请刷新重试', 409)
    if (s.document && input.content !== undefined) {
      const content = text(input.content, 5000)
      if (content !== s.document.text) s.document = { text: content, version: s.document.version + 1 }
    }
    if (input.allowSkills) allow(s.type === 'http' && s.offersSkills, '该服务未声明 Skills 扩展')
    if (typeof input.allowSkills === 'boolean') s.allowSkills = input.allowSkills
    updateGrants(
      s,
      grantList(s, input.allowed),
      input.enabled === true,
      typeof input.approval === 'boolean' ? input.approval : s.approval,
    )
    s.at = Math.max(now, s.at + 1)
    return audit(
      s.enabled ? '配置 MCP 授权' : '停用 MCP',
      s.name,
      s.allowed.length +
        ' 项授权' +
        (s.allowSkills ? ' · 允许导入 Skill' : '') +
        (s.document ? ' · 资料 v' + s.document.version : ''),
    )
  }
  if (op === 'team.update') {
    team.name = text(input.name, 30)
    team.budget = number(input.budget, 10000)
    return audit('更新团队设置', team.name, '每日 ' + team.budget + ' 次')
  }
  if (op === 'model.update') {
    const active = ids(input.models)
    check(
      active.includes(input.defaultModel) && active.every((id) => providers.some((m) => m.id === id)),
      '请保留一个默认模型',
    )
    team.models = active
    team.defaultModel = input.defaultModel
    return audit('修改模型配置', team.name, active.length + ' 个模型已启用')
  }
  if (op === 'team.transfer') {
    const next = required(team.members.find((m) => m.id === id))
    check(next.id !== me.id && next.role === 'publisher', '只可移交给团队现有发布人')
    next.access = uid()
    me.access = uid()
    next.role = 'owner'
    me.role = 'publisher'
    return audit('移交团队管理权限', team.name, me.name + ' → ' + next.name)
  }
  if (op === 'member.update' || op === 'member.remove') {
    const other = required(team.members.find((m) => m.id === id))
    allow(!other.digital, '请在数字员工页面管理岗位和停用交接')
    check(other.id !== me.id && other.role !== 'owner', '不能修改管理员本人的权限')
    if (op === 'member.remove') {
      check(
        !team.employees?.some((e) => e.manager === id && e.status !== 'retired'),
        '请先为该成员负责的数字员工更换主管',
      )
      for (const e of team.employees || []) e.dispatchers = e.dispatchers.filter((u) => u !== id)
      for (const s of team.services)
        if (s.policy?.grants.some((g) => g.id === id)) {
          s.policy.grants = s.policy.grants.filter((g) => g.id !== id)
          s.policy.revision++
        }
      team.members = team.members.filter((m) => m.id !== id)
      for (const a of team.agents) {
        if (liveOf(a)?.members.includes(id)) {
          a.revoked = [...new Set([...(a.revoked || []), id])]
          a.rev++
        }
      }
      for (const a of team.agents)
        if (a.owner === id) {
          a.owner = me.id
          a.rev++
        }
      revokeSkillGrants(team.skills, other.id, me.id)
      for (const p of team.prompts || []) if (p.owner === id && p.scope === 'team') p.owner = me.id
      team.quotas = team.quotas?.filter((q) => q.scope !== 'member' || q.id !== id)
      return audit('移除成员', other.name, '该成员的团队资源由管理员接管')
    }
    check(['publisher', 'editor', 'member'].includes(input.role))
    if (input.role === 'member') revokeSkillGrants(team.skills, other.id)
    other.role = input.role
    other.access = uid()
    return audit('更改角色', other.name, roles[other.role])
  }
  if (op === 'agent.transfer') {
    const a = agent()
    checkRev(a)
    const next = required(team.members.find((m) => m.id === input.owner && isEditor(m.role)))
    a.owner = next.id
    a.rev++
    return audit('移交负责人', a.draft.name, next.name)
  }
  check(false, '未知的操作')
}

export function projectSpace(space: Space, me: Member, operator = false) {
  const accessible = new Map(
    space.employees?.filter((e) => employeeVisible(me, e)).map((e) => [e.id, e.code]),
  )
  if (space.environments && !(operator && me.role === 'owner')) {
    space.environments = space.environments.map(({ sandbox, image, ...settings }) => settings)
  }
  space.services = space.services
    .filter((s) => !isLibrary(s) || me.role === 'owner' || libraryGrant(s, me).level !== 'none')
    .map((s) => (isLibrary(s) ? projectedLibrary(s, me) : s))
  delete space.employees
  delete space.business
  delete space.egress
  space.members = space.members.map(({ id, name, role, digital }) => ({
    id,
    name,
    role,
    ...(digital ? { digital: true, staffVisible: accessible.has(id), staffCode: accessible.get(id) } : {}),
  }))
  // Never send draft prompts, private Skill text or deployment secrets to end users.
  if (!canPublish(me.role)) space.quotas = space.quotas?.filter((q) => q.scope === 'member' && q.id === me.id)
  if (me.role !== 'owner') delete space.absences
  if (isEditor(me.role)) {
    space.reviews = space.reviews?.filter((r) => canPublish(me.role) || r.user === me.id)
    // A proof may contain legacy differences or the original test definition.
    // Read details through the scoped review endpoint, never through state.
    const summary = (proof?: TestProof) => {
      if (proof)
        proof.checks = proof.checks.map(({ id, runId, passed, required, stamp }) => ({
          id,
          runId,
          passed,
          required,
          stamp,
        }))
    }
    for (const review of space.reviews || []) summary(review.proof)
    for (const agent of space.agents) for (const release of agent.releases) summary(release.proof)
    for (const a of space.agents) if (a.pilot?.members.includes(me.id)) a.live = a.pilot.v
    space.prompts = space.prompts?.filter((p) => p.scope === 'team' || p.owner === me.id)
    space.skills = projectSkills(space.skills, me)
    return space
  }
  space.prompts = []
  space.reviews = []
  space.directory = []
  space.agents = space.agents
    .filter((a) => canUse(a, me))
    .map((a) => {
      const r = serving(a, me.id)!
      const config = {
        ...r.config,
        prompt: '',
        skills: [],
        links: r.config.links?.map((l) => ({ ...l, brief: '' })),
      }
      return {
        ...a,
        live: r.v,
        pilot: undefined,
        revoked: undefined,
        checks: undefined,
        checkRev: undefined,
        draft: config,
        releases: [
          { ...r, config, note: '', members: [], score: undefined, runId: undefined, proof: undefined },
        ],
        updated: r.at,
      }
    })
  space.members = [{ id: me.id, name: me.name, role: me.role }]
  space.skills = []
  space.services = space.services
    .filter(
      (s) =>
        (isLibrary(s) && s.knowledgeAccess !== 'none') ||
        space.agents.some((a) => a.draft.services.some((b) => b.id === s.id)),
    )
    .map((s) => {
      if (isLibrary(s)) return s
      const granted = s.allowed.filter((id) =>
        space.agents.some((a) => a.draft.services.some((b) => b.id === s.id && b.caps.includes(id))),
      )
      return {
        ...s,
        removedCaps: undefined,
        grantsRev: undefined,
        document: undefined,
        documents: undefined,
        allowed: granted,
        capabilities: s.capabilities.filter((c) => granted.includes(c.id)),
      }
    })
  return space
}
