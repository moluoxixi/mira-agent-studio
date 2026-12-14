import { closedPostSkill } from '../shared/impact-pins.ts'
import { distributedSkillVersion } from './skill-distribution-reference.ts'
import { environmentsOf } from '../shared/execution.ts'
import { skillMatchesAgent, skillRight } from '../shared/skill-access.ts'
import { isLibrary, libraryGrant, searchable } from '../shared/knowledge.ts'
import { createHash, randomBytes } from 'node:crypto'
import {
  liveOf,
  serving,
  type Capability,
  type AgentConfig,
  type Space,
  type Agent,
  type Member,
  type Release,
  type Service,
  type Model,
  type SkillVersion,
} from '../shared/types.ts'

export class AppError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
export function check(condition: unknown, message = '请检查输入内容', status = 400): asserts condition {
  if (!condition) throw new AppError(message, status)
}
export function allow(condition: unknown, message = '当前账号无权执行此操作'): asserts condition {
  check(condition, message, 403)
}
export function required<T>(item: T | undefined | null, message = '找不到这个项目，请刷新后重试'): T {
  check(item != null, message, 404)
  return item
}
export const uid = () => randomBytes(12).toString('base64url')
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export const fingerprint = (obj: unknown) => digest(JSON.stringify(obj))
// Stable binding identity and effective permissions are independent of the discovery clock.
export function definition(cap: Capability) {
  const canonical = JSON.stringify([cap.kind, cap.name, cap.desc, cap.schema, cap.readOnly], (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  )
  return digest(canonical)
}
export function capabilityStamp(service: Service, id: string) {
  const cap = service.capabilities.find((c) => c.id === id)
  return [
    service.id,
    service.source,
    service.connectionRev,
    service.enabled,
    !!service.approval,
    id,
    cap && definition(cap),
    service.allowed.includes(id),
    service.grantsRev?.[id] || 0,
    service.document?.version,
    service.knowledgeRevision,
    service.policy,
    service.index,
    service.documents?.map((d) => [d.id, d.v]),
  ]
}
export function environmentStamp(space: Space, config: AgentConfig) {
  const e = environmentsOf(space).find((e) => e.id === (config.environment || 'standard'))
  return e && [e.id, e.engine, e.sandbox, e.image, e.steps, e.enabled, e.allowTools, e.allowExternal]
}
// Pin the policy applicable to this Agent. Removing another Agent must not
// invalidate this one's grants. Existing unrestricted releases retain their hash.
export function trialHash(space: Space, config: AgentConfig, agentId: string, depth = 0): string {
  return fingerprint([
    config,
    environmentStamp(space, config),
    space.models.includes(config.model),
    ...config.skills.flatMap(({ id }) => {
      const s = space.skills.find((skill) => skill.id === id)
      return [
        [
          id,
          s?.enabled,
          s?.scope,
          s?.scope === 'restricted' && skillMatchesAgent(s, agentId),
          s?.employeeIds || [],
          ...(s?.distribution?.mode === 'reference' ? [s.distribution.id] : []),
        ],
      ]
    }),
    ...(space.modelStamps?.[config.model] ? [space.modelStamps[config.model]] : []),
    config.services.map((b) => {
      const service = space.services.find((s) => s.id === b.id)
      return service ? b.caps.map((id) => capabilityStamp(service, id)) : null
    }),
    ...(config.links || []).map((l) => {
      const a = space.agents.find((a) => a.id === l.id)
      const r = a && liveOf(a)
      return r && depth < 2
        ? [r.v, trialHash(space, r.config, l.id, depth + 1)]
        : space.directory?.find((d) => d.id === l.id)?.v || null
    }),
  ])
}
export const text = (s: unknown, max = 64, min = 1) => {
  check(
    typeof s === 'string' && s.trim().length >= min && s.trim().length <= max,
    '请输入 ' + min + ' 至 ' + max + ' 个字符',
  )
  return s.trim()
}
export const number = (s: unknown, max: number, min = 1) => {
  check(typeof s === 'number' && Number.isInteger(s) && s >= min && s <= max, '数值超出可选范围')
  return s
}
export const list = <T>(v: unknown, map: (item: any) => T, max = 24): T[] => {
  check(Array.isArray(v) && v.length <= max, '列表格式或数量不正确')
  const result = v.map((x) => {
    check(x != null)
    return map(x)
  })
  check(new Set(result.map((r: any) => r.id ?? r)).size === result.length, '不能重复选择同一项目')
  return result
}
export const ids = (x: unknown, max = 100) => list(x, (s) => text(s, 300), max)
export function cleanConfig(c: any): AgentConfig {
  check(c && typeof c === 'object')
  check(
    c.execution === undefined || ['answer', 'auto', 'flow'].includes(c.execution),
    '请选择问答、自主或流程模式',
  )
  return {
    ...(c.execution ? { execution: c.execution } : {}),
    ...(c.environment ? { environment: text(c.environment) } : {}),
    ...(c.approve ? { approve: true } : {}),
    name: text(c.name, 36),
    icon: number(c.icon, 11, 0),
    description: text(c.description, 180, 0),
    prompt: text(c.prompt, 6000, 0),
    model: text(c.model, 120),
    skills: list(c.skills, (s) => ({ id: text(s.id), v: number(s.v, 10000) }), 12),
    services: list(c.services, (s) => ({ id: text(s.id), caps: ids(s.caps, 20) }), 10),
    starter: text(c.starter, 500, 0),
    ...(c.links !== undefined
      ? {
          links: list(
            c.links,
            (v) => ({
              id: text(v.id),
              v: number(v.v, Number.MAX_SAFE_INTEGER),
              brief: text(v.brief, 320),
              ...(v.review === true && c.execution === 'flow' ? { review: true } : {}),
            }),
            2,
          ),
        }
      : {}),
  }
}
export function canUse(a: Agent, member: Member, r = serving(a, member.id)) {
  return (
    !!r &&
    (a.owner === member.id ||
      (!a.revoked?.includes(member.id) && (r.audience === 'team' || r.members.includes(member.id))))
  )
}
// Defense in depth for imports and older versions. A Skill can be sent to a
// model, so credentials must stay on the server even for a private draft.
export const credential =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\beyJ[\w-]{6,}\.[\w-]+\.[\w-]+|\bbearer\s+[\w.~/+-]{12,}|\bsk-[\w-]{16,}|\b(?:api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[\w.~/+-]{10,}/i
export function validateSkillText(v: Pick<SkillVersion, 'content' | 'description' | 'files'>, name: string) {
  const fields = [name, v.description, v.content, ...(v.files || []).flatMap((f) => [f.name, f.text])]
  check(!fields.some((field) => credential.test(field)), 'Skill 疑似含有访问凭据，请移除密钥或令牌后重试')
}

type SkillLink = AgentConfig['skills'][number]
type Resolution = {
  path: string[]
  count: { n: number }
  post?: string
  parentSkills?: SkillLink[]
}
export function resolveConfig(
  space: Space,
  config: AgentConfig,
  providers: Model[],
  who: string,
  mode: 'save' | 'test' | 'review' | 'publish' | 'live',
  graph: Resolution = { path: [], count: { n: 0 } },
) {
  const live = mode === 'live',
    strict = mode !== 'save'
  const model = required(
    providers.find((p) => p.id === config.model),
    '找不到选择的模型',
  )
  if (strict) {
    check(config.prompt.length, '请先填写角色提示词')
    check(
      model.ready && space.models.includes(config.model),
      '模型未启用或尚未就绪，请联系管理员检查模型配置',
    )
  }
  const profile = required(
    environmentsOf(space).find((e) => e.id === (config.environment || 'standard')),
    '运行环境不存在',
  )
  if (strict) {
    allow(profile.enabled, '运行环境已停用，请联系管理员')
    if (config.execution === 'auto' || config.execution === 'flow') {
      allow(model.provider === 'local' || profile.allowExternal, '此运行环境未获外部模型授权')
      check(profile.steps >= 2, '自主和流程模式至少需要两轮模型调用')
    }
  }
  const member = required(space.members.find((m) => m.id === who))
  const skills = config.skills.flatMap((link) => {
    const s = required(
      space.skills.find((s) => s.id === link.id),
      'Skill 已移除，请重新选择',
    )
    if (closedPostSkill(s)) return []
    if (!live)
      allow(skillRight(s, member, mode === 'publish' ? 'publish' : 'bind'), '没有该 Skill 的绑定或发布权限')
    allow(skillMatchesAgent(s, graph.path.at(-1)), '该 Agent 未获此 Skill 授权，请移除绑定或联系负责人')
    if (strict) check(s.enabled, '绑定的 Skill 已停用，请联系负责人')
    if (mode === 'review' || mode === 'publish' || live)
      check(s.scope !== 'personal', '请先为个人 Skill 设置共享范围，或在发布前移除')
    const version = distributedSkillVersion(
      s,
      required(
        s.versions.find((v) => v.v === link.v),
        '找不到指定的 Skill 版本',
      ),
    )
    if (s.scope === 'restricted') {
      // Only a server-issued post assignment can select an employee's methods.
      // A skipped method must not prevent other employees from using the Agent.
      if (
        s.employeeIds?.length &&
        !(live && member.digital && graph.post === who && s.employeeIds.includes(who))
      )
        return []
      if (graph.parentSkills && !graph.parentSkills.some((p) => p.id === s.id && p.v === link.v)) return []
    }
    validateSkillText(version, s.name)
    return [{ ...version, name: s.name, id: s.id }]
  })
  const bindings = config.services.map((link) => {
    if (strict) check(link.caps.length, '请选择至少一项 MCP 能力')
    const service = required(
      space.services.find((s) => s.id === link.id),
      '该 MCP 服务已移除',
    )
    if (isLibrary(service))
      allow(searchable(libraryGrant(service, member).level), '没有该知识库的检索权限，请联系管理员')
    if (strict) check(service.enabled, 'MCP 服务已停用，无法核实外部资料')
    check(link.caps.length > 0, '请至少选择一项 MCP 能力，或移除该服务')
    const caps = link.caps.map((id) => {
      allow(service.allowed.includes(id), 'MCP 能力未授权或已撤销，请重新选择')
      return required(
        service.capabilities.find((c) => c.id === id),
        'MCP 能力已变动，请重新选择',
      )
    })
    return { service, caps }
  })
  for (const link of config.links || []) {
    check(!graph.path.includes(link.id), '协作关系存在循环，请移除重复的 Agent')
    check(graph.path.length < 3 && ++graph.count.n <= 4, '每次最多协作两层，共四个子任务')
    const ext = space.directory?.find((d) => d.id === link.id && d.external)
    if (ext) {
      check(ext.v === link.v, '协作连接已更新，请重新绑定')
      continue
    }
    const agent = required(
      space.agents.find((a) => a.id === link.id),
      '协作 Agent 不存在或连接已停用',
    )
    allow(canUse(agent, member), '无法使用协作 Agent，请核对上线状态和当前账号权限')
    const r = liveOf(agent)!
    check(r.v === link.v, '协作 Agent 已发布新版本，请更新绑定后再试')
    if (strict) {
      const libraries = r.config.services.filter((b) =>
        space.services.some((s) => s.id === b.id && isLibrary(s)),
      )
      allow(
        libraries.every((b) => config.services.some((parent) => parent.id === b.id && parent.caps.length)),
        '子任务不能使用上级 Agent 未授权的知识库',
      )
      resolveConfig(space, r.config, providers, who, 'live', {
        path: [...graph.path, link.id],
        count: graph.count,
        post: graph.post,
        parentSkills: skills,
      })
    }
  }
  return { model, skills, bindings }
}
export function grantList(s: Service, value: unknown) {
  const selected = ids(value)
  check(
    selected.every((id) => s.capabilities.some((c) => c.id === id)),
    '请选择已发现的 MCP 能力',
  )
  return selected
}
export const audience = (space: Space, selection: any, scope: any): Pick<Release, 'audience' | 'members'> => {
  check(['private', 'team', 'selected'].includes(scope), '请选择发布范围')
  const members = scope === 'selected' ? ids(selection) : []
  check(scope !== 'selected' || members.length > 0, '请选择至少一位成员')
  check(
    members.every((id) => space.members.some((m) => m.id === id)),
    '发布范围中有成员已离开团队，请调整范围',
  )
  return { audience: scope, members }
}
