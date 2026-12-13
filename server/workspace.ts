import { isLibrary, libraryGrant } from '../shared/knowledge.ts'
import { projectedLibrary } from './library-access.ts'
import { permitted } from './access.ts'
import {
  canPublish,
  isEditor,
  last,
  liveOf,
  roles,
  scoreChecks,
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
  skillVisible,
  text,
  uid,
  list,
  fingerprint,
} from './core.ts'
import { visible as employeeVisible } from './staff-policy.ts'
import { setQuota } from './usage.ts'
import { resources } from './skills.ts'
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
    check(input.rev === a.rev, '配置已更新，请刷新后再操作', 409)
  }
  if (op === 'agent.checks') {
    const a = agent()
    checkRev(a)
    check((a.checkRev || 0) === input.checkRev, '其他成员已更新测试集，请刷新重试', 409)
    a.checks = list(
      input.checks,
      (c) => {
        const include = list(c.include, (s) => text(s, 80), 10),
          exclude = list(c.exclude, (s) => text(s, 80), 10)
        check(include.length + exclude.length > 0, '请填写至少一个检查词')
        check(!include.some((s) => exclude.includes(s)), '同一个词不能设为既要包含又不能包含')
        return { id: text(c.id), question: text(c.question, 1200), include, exclude }
      },
      6,
    )
    a.checkRev = (a.checkRev || 0) + 1
    return audit('更新测试集', a.draft.name, a.checks.length + ' 个问题', a.id)
  }
  if (op === 'agent.restoreDraft') {
    const a = agent()
    checkRev(a)
    const r = required(a.releases.find((r) => r.v === input.v))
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
  if (op === 'agent.review') {
    const a = agent()
    checkRev(a)
    const original = input.v ? required(a.releases.find((r) => r.v === input.v)) : undefined
    check(!original || a.live !== original.v, '此版本正在使用')
    const config = original?.config || a.draft
    resolveConfig(team, config, providers, me.id, 'publish', { path: [a.id], count: { n: 0 } })
    const visibility = audience(team, input.members, input.audience)
    const hash = trialHash(team, config)
    team.reviews ??= []
    check(!team.reviews.some((r) => r.agent === a.id && r.status === 'pending'), '此 Agent 已有待审核申请')
    if (team.requireTests) ensureTested(a, hash)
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
      ...visibility,
      note: text(input.note, 240, 0),
      restore: original?.v,
      status: 'pending',
    })
    return audit('提交发布审核', config.name, original ? '回滚 v' + original.v : '草稿 r' + a.rev, key)
  }
  function ensureTested(a: Agent, hash: string) {
    const trials = runs.filter((r) => r.agentId === a.id && r.v === null && r.hash === hash)
    const score = scoreChecks(
      a.checks,
      trials.filter(
        (r) => r.checkStamp && a.checks?.some((c) => c.id === r.checkId && fingerprint(c) === r.checkStamp),
      ),
    )
    check(
      trials.some((r) => r.status === 'done') && (!score || (!score.failed && !score.untested)),
      '团队要求先成功试跑，并通过所有已保存的测试问题',
    )
  }
  let approved = false
  if (op === 'review.decide') {
    const review = required(team.reviews?.find((r) => r.id === id))
    check(review.status === 'pending', '申请已处理或已失效', 409)
    check(['withdrawn', 'approved', 'rejected'].includes(input.status))
    if (input.status === 'withdrawn') allow(review.user === me.id, '仅申请人可以撤回')
    else {
      allow(publisher)
      if (team.requireReview) allow(review.user !== me.id, '需要另一位发布人或管理员审核')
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
      a.rev === review.rev && (a.checkRev || 0) === review.checkRev && trialHash(team, cfg) === review.hash,
      '配置已变动，请重新申请',
      409,
    )
    approved = true
    input = {
      op: review.restore ? 'agent.rollback' : 'agent.publish',
      id: a.id,
      rev: a.rev,
      v: review.restore,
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
      a.updated = now
      a.rev++
      return audit('下架 Agent', a.draft.name)
    }
    const original = op === 'agent.rollback' ? required(a.releases.find((r) => r.v === input.v)) : undefined
    check(!original || original.v !== a.live, '此版本正在使用')
    const config = original?.config || a.draft
    allow(!team.requireReview || approved, '请提交申请，由另一位发布人审核上线')
    resolveConfig(team, config, providers, me.id, 'publish', { path: [a.id], count: { n: 0 } })
    const v = a.releases.length + 1
    const permissions = audience(team, input.members, input.audience)
    const hash = trialHash(team, config)
    if (team.requireTests) ensureTested(a, hash)
    const trials = runs.filter((r) => r.agentId === a.id && r.v === null && r.hash === hash)
    const runId = trials.find((r) => r.status === 'done')?.id
    const score = scoreChecks(
      a.checks,
      trials.filter(
        (r) => r.checkStamp && a.checks?.some((c) => c.id === r.checkId && fingerprint(c) === r.checkStamp),
      ),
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
      runId,
      score,
    })
    if (original) a.draft = structuredClone(original.config)
    delete a.revoked
    a.live = v
    a.updated = now
    a.rev++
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
  if (op.startsWith('skill.')) {
    const s = id ? required(team.skills.find((s) => s.id === id)) : undefined
    if (s) {
      allow(s.owner === me.id || (owner && s.scope === 'team'))
      check(input.v === last(s.versions).v, 'Skill 有新版本，请刷新后重试', 409)
    }
    if (op === 'skill.save') {
      const name = text(input.name, 40),
        slug = text(input.slug, 64)
      check(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug), '标识只支持小写字母、数字与单连字符')
      check(!team.skills.some((sk) => sk.id !== id && sk.slug === slug), '这个 Skill 标识已使用，请换一个')
      const scope = input.scope === 'team' ? 'team' : 'personal'
      const v = {
        v: (s?.versions.length || 0) + 1,
        description: text(input.description, 1024),
        content: text(input.content, 8000),
        files: resources(input.files),
        origin: origin || '手动编辑 / 本地导入',
        checksum: fingerprint([
          slug,
          text(input.description, 1024),
          text(input.content, 8000),
          resources(input.files),
        ]),
        at: now,
        by: me.name,
      }
      if (s) {
        check(s.scope !== 'team' || scope !== 'personal', '团队 Skill 不能直接转为个人，需停用后另存个人副本')
        check(s.name === name && s.slug === slug, '已保存的 Skill 名称和标识不能改动')
        s.versions.push(v)
        s.scope = scope
        return audit('更新 Skill', scope === 'team' ? name : '个人 Skill', 'v' + v.v, s.id)
      }
      const newId = uid()
      team.skills.unshift({ id: newId, name, slug, scope, enabled: true, versions: [v], owner: me.id })
      return audit('创建 Skill', scope === 'team' ? name : '个人 Skill', 'v1', newId)
    }
    if (op === 'skill.toggle' && s) {
      s.enabled = !s.enabled
      return audit(s.enabled ? '启用 Skill' : '停用 Skill', s.scope === 'team' ? s.name : '个人 Skill')
    }
  }
  allow(owner, '仅管理员可以执行此操作')
  if (op === 'quota.save' || op === 'quota.remove')
    return audit(op === 'quota.save' ? '设置运行配额' : '移除运行配额', setQuota(team, providers, input))
  if (op === 'policy.update') {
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
      old.allowed = old.allowed.filter((id) => found.capabilities.some((cap) => cap.id === id))
      old.capabilities = found.capabilities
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
    if (typeof input.approval === 'boolean') s.approval = input.approval
    s.enabled = input.enabled === true
    s.allowed = grantList(s, input.allowed)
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
      for (const s of team.skills) if (s.owner === id && s.scope === 'team') s.owner = me.id
      for (const p of team.prompts || []) if (p.owner === id && p.scope === 'team') p.owner = me.id
      team.quotas = team.quotas?.filter((q) => q.scope !== 'member' || q.id !== id)
      return audit('移除成员', other.name, '该成员的团队资源由管理员接管')
    }
    check(['publisher', 'editor', 'member'].includes(input.role))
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
  const accessible = new Set(space.employees?.filter((e) => employeeVisible(me, e)).map((e) => e.id))
  if (space.environments && !(operator && me.role === 'owner')) {
    space.environments = space.environments.map(({ sandbox, image, ...settings }) => settings)
  }
  space.services = space.services
    .filter((s) => !isLibrary(s) || me.role === 'owner' || libraryGrant(s, me).level !== 'none')
    .map((s) => (isLibrary(s) ? projectedLibrary(s, me) : s))
  delete space.employees
  space.members = space.members.map(({ id, name, role, digital }) => ({
    id,
    name,
    role,
    ...(digital ? { digital: true, staffVisible: accessible.has(id) } : {}),
  }))
  // Never send draft prompts, private Skill text or deployment secrets to end users.
  if (!canPublish(me.role)) space.quotas = space.quotas?.filter((q) => q.scope === 'member' && q.id === me.id)
  if (isEditor(me.role)) {
    space.prompts = space.prompts?.filter((p) => p.scope === 'team' || p.owner === me.id)
    space.skills = space.skills.filter((s) => skillVisible(s, me.id))
    return space
  }
  space.prompts = []
  space.reviews = []
  space.directory = []
  space.agents = space.agents
    .filter((a) => canUse(a, me))
    .map((a) => {
      const r = liveOf(a)!
      const config = {
        ...r.config,
        prompt: '',
        skills: [],
        links: r.config.links?.map((l) => ({ ...l, brief: '' })),
      }
      return {
        ...a,
        revoked: undefined,
        checks: undefined,
        checkRev: undefined,
        draft: config,
        releases: [{ ...r, config, note: '', members: [], score: undefined, runId: undefined }],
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
        document: undefined,
        documents: undefined,
        allowed: granted,
        capabilities: s.capabilities.filter((c) => granted.includes(c.id)),
      }
    })
  return space
}
