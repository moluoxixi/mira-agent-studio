import { missingSkillFiles } from '@mira/domain/skill-links'
import { skillTokens } from '@mira/domain/agent-capacity'
import { skillRight } from '@mira/domain/skill-access'
import { isEditor, last, same, type Action, type Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Skill, SkillRight } from '@mira/contracts/skills'
import { allow, check, fingerprint, ids, required, text, uid, validateSkillText } from '../../domain/core.ts'
import { checkManifest, packageIndex } from './package-files.ts'
import { resources } from './skills.ts'

type Access = Pick<Skill, 'scope' | 'agentIds' | 'employeeIds' | 'grants'>
const rights: SkillRight[] = ['read', 'edit', 'bind', 'publish', 'export', 'grant']

function skillAccess(team: Space, { scope, agentIds = [], employeeIds = [], grants = {} }: Action): Access {
  check(scope === 'personal' || scope === 'team' || scope === 'restricted', '请选择有效的 Skill 使用范围')
  const agents = ids(agentIds, team.agents.length)
  const employees = ids(employeeIds, team.members.length)
  check(grants && typeof grants === 'object' && !Array.isArray(grants), 'Skill 授权格式不正确')
  const people: NonNullable<Skill['grants']> = {}
  for (const key of Object.keys(grants) as SkillRight[]) {
    check(rights.includes(key), '未知的 Skill 权限')
    const selected = ids(grants[key], team.members.length)
    check(
      selected.every((id) => team.members.some((m) => m.id === id && !m.digital && isEditor(m.role))),
      'Skill 权限只能授予本团队的真人编辑者、发布人或管理员',
    )
    if (selected.length) people[key] = selected
  }
  const hasGrants = Object.keys(people).length > 0
  if (scope !== 'restricted') {
    check(!agents.length && !employees.length && !hasGrants, '仅专属 Skill 可指定使用对象和成员权限')
    return { scope }
  }
  check(agents.length || employees.length, '请至少指定一个 Agent 或数字员工')
  check(
    agents.every((id) => team.agents.some((a) => a.id === id)),
    '请选择本团队的 Agent',
  )
  check(
    employees.every((id) => team.members.some((m) => m.id === id && m.digital)),
    '请选择本团队的数字员工',
  )
  for (const key of ['edit', 'export', 'grant'] as const)
    check(!people[key]?.some((id) => !people.read?.includes(id)), '编辑、复制导出和转授权须同时授予阅读权限')
  return {
    scope,
    ...(agents.length ? { agentIds: agents } : {}),
    ...(employees.length ? { employeeIds: employees } : {}),
    ...(hasGrants ? { grants: people } : {}),
  }
}

function sameAccess(a: Access, b: Access) {
  const equal = (x: string[] = [], y: string[] = []) =>
    x.length === y.length && x.every((id) => y.includes(id))
  return (
    a.scope === b.scope &&
    equal(a.agentIds, b.agentIds) &&
    equal(a.employeeIds, b.employeeIds) &&
    rights.every((key) => equal(a.grants?.[key], b.grants?.[key]))
  )
}

function disableIfUnmanaged(skill: Skill) {
  if (skill.scope === 'restricted' && !skill.owner && !skill.grants?.grant?.length) skill.enabled = false
}

export function changeSkill(team: Space, me: Member, input: Action, now: number, origin?: string) {
  allow(!me.digital && isEditor(me.role))
  const skill = input.id ? required(team.skills.find((s) => s.id === input.id)) : undefined
  const edit = !skill || skillRight(skill, me, 'edit')
  const grant = !skill || skillRight(skill, me, 'grant')
  allow(edit || grant)
  if (skill) check(input.v === last(skill.versions).v, 'Skill 有新版本，请刷新后重试', 409)
  if (input.op === 'skill.toggle') {
    allow(skill && grant)
    skill.enabled = !skill.enabled
    return { skill, action: skill.enabled ? '启用 Skill' : '停用 Skill' }
  }
  const name = text(input.name, 40)
  const slug = text(input.slug, 64)
  check(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug), '标识只支持小写字母、数字与单连字符')
  check(!team.skills.some((s) => s.id !== skill?.id && s.slug === slug), '这个 Skill 标识已使用，请换一个')
  const access = skillAccess(team, input)
  const description = text(input.description, 1024)
  const content = text(input.content, 8000)
  const prior = skill && last(skill.versions)
  const files = resources(input.files)
  const packageFiles = packageIndex(input.packageFiles, files, prior?.packageFiles)
  const manifest = checkManifest(
    input.manifest ??
      (prior?.description === description && prior.content === content ? prior.manifest : undefined),
    slug,
    description,
    content,
  )
  const missing = missingSkillFiles(content, [...files, ...packageFiles])
  if (
    missing.length &&
    (!prior ||
      content !== prior.content ||
      !same(files, prior.files || []) ||
      !same(packageFiles, prior.packageFiles || []))
  )
    check(false, 'SKILL.md 引用了未找到的文件，请补齐或修改链接。缺少 ' + missing.join('、'))
  validateSkillText({ content, description, files }, name)
  const changed = !!skill && !sameAccess(skill, access)
  if (skill) {
    check(skill.name === name && skill.slug === slug, '已保存的 Skill 名称和标识不能改动')
    check(
      skill.scope === 'personal' || access.scope !== 'personal',
      '共享 Skill 不能直接转为个人，需停用后另存个人副本',
    )
    // Authorize both changes against the existing policy, before applying any new grants.
    if (changed) {
      allow(grant, '没有该 Skill 的转授权权限')
      check(input.confirmAccess === true, '请确认使用范围和成员权限变更，将对所有版本生效')
    }
    if (!edit) {
      const previous = last(skill.versions)
      allow(
        changed &&
          !origin &&
          description === previous.description &&
          content === previous.content &&
          same(files, previous.files || []) &&
          same(packageFiles, previous.packageFiles || []) &&
          manifest === previous.manifest,
        '没有该 Skill 的编辑权限',
      )
      origin = previous.origin
    }
  }
  const note = input.note === undefined ? '' : text(input.note, 160, 0)
  if (note) validateSkillText({ description, content: note }, name)
  const version = {
    ...(note ? { note } : {}),
    v: (skill?.versions.length || 0) + 1,
    description,
    content,
    files,
    origin: origin || '手动编辑 / 本地导入',
    ...(manifest ? { manifest } : {}),
    ...(packageFiles.length ? { packageFiles } : {}),
    checksum: fingerprint([
      slug,
      description,
      content,
      files,
      ...(manifest || packageFiles.length ? [manifest || '', packageFiles] : []),
    ]),
    at: now,
    by: me.name,
  }
  if (!skill) {
    const created: Skill = {
      id: uid(),
      name,
      slug,
      ...access,
      enabled: true,
      versions: [version],
      owner: me.id,
    }
    team.skills.unshift(created)
    return { skill: created, action: '创建 Skill' }
  }
  if (changed) {
    delete skill.agentIds
    delete skill.employeeIds
    delete skill.grants
    Object.assign(skill, access)
    disableIfUnmanaged(skill)
  }
  skill.versions.push(version)
  return { skill, action: changed ? '更新 Skill 授权' : '更新 Skill' }
}

export function revokeSkillGrants(skills: Skill[], id: string, teamSuccessor?: string) {
  for (const skill of skills) {
    if (teamSuccessor && skill.owner === id) {
      if (skill.scope === 'team') skill.owner = teamSuccessor
      // Removing a member must not reveal restricted sources to the admin or a later rejoin.
      if (skill.scope === 'restricted') skill.owner = ''
    }
    if (skill.grants) {
      for (const key of rights) {
        const members = skill.grants[key]
        if (!members?.includes(id)) continue
        const remaining = members.filter((member) => member !== id)
        if (remaining.length) skill.grants[key] = remaining
        else delete skill.grants[key]
      }
      if (!Object.keys(skill.grants).length) delete skill.grants
    }
    disableIfUnmanaged(skill)
  }
}

export function projectSkills(skills: Skill[], me: Member, indexOnly = false): Skill[] {
  return skills.flatMap((skill) => {
    if (skillRight(skill, me, 'read')) {
      if (!indexOnly) return [skill]
      const versions = skill.versions.map((r) => ({
        v: r.v,
        at: r.at,
        by: r.by,
        ...(r.note ? { note: r.note } : {}),
        description: r.description,
        content: '',
        deferred: { inputTokens: skillTokens(r) },
      }))
      return [{ ...skill, versions }]
    }
    const bind = skillRight(skill, me, 'bind')
    const publish = skillRight(skill, me, 'publish')
    if (!bind && !publish) return []
    const grants = { ...(bind ? { bind: [me.id] } : {}), ...(publish ? { publish: [me.id] } : {}) }
    // Whitelist metadata for every version. Origins may contain private source URIs.
    const versions = skill.versions.map(({ v, at, by }) => ({ v, at, by, content: '', description: '' }))
    return [{ ...skill, grants, versions }]
  })
}
