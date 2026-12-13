import type { AgentConfig, Member, Service, Space } from '../shared/types.ts'
import type { WorkItem } from '../shared/web.ts'
import { isLibrary, libraryGrant, searchable, type Origin } from '../shared/knowledge.ts'
import { allow, check, ids, list, required } from './core.ts'

// Resolve all principals from the current space. Neither a client nor a harness can supply grants.
export function libraryScope(
  team: Space,
  s: Service,
  principals: string[],
  action: 'read' | 'search' | 'direct' = 'search',
) {
  allow(
    isLibrary(s) &&
      s.enabled &&
      s.allowed.some((id) => s.capabilities.some((c) => c.id === id && c.kind === 'resource')),
    '该知识库已停用或撤销授权',
  )
  allow(principals.length > 0, '缺少知识库访问身份')
  let docs: string[] | undefined
  for (const id of new Set(principals)) {
    const who = team.members.find((m) => m.id === id)
    allow(who, '当前账号已离开团队')
    if (who.digital) {
      const e = team.employees?.find((e) => e.id === id)
      allow(
        e && ['active', 'trial'].includes(e.status) && (!e.until || e.until > Date.now()),
        '岗位已停用或到期',
      )
    }
    const g = libraryGrant(s, who, action !== 'search')
    allow(
      action === 'read' ? g.level === 'read' : searchable(g.level),
      '没有该知识库的访问权限，请联系管理员',
    )
    if (g.docs) docs = docs ? docs.filter((d) => g.docs!.includes(d)) : [...g.docs]
  }
  allow(!docs || docs.length, '委托范围内没有共同获准的文档')
  return docs
}
export function setLibraryPolicy(team: Space, s: Service, x: Record<string, unknown>) {
  check(isLibrary(s) && (x.scope === 'team' || x.scope === 'selected'))
  const rev = s.policy?.revision || 0
  check(x.revision === rev && x.at === s.at, '授权或文档已更新，请刷新后重试', 409)
  const grants = list(
    x.grants,
    (g) => {
      const person = required(
        team.members.find((m) => m.id === g.id),
        '成员或岗位不存在',
      )
      check(['search', 'read', 'discover'].includes(g.level), '请选择访问级别')
      const docs = g.docs ? ids(g.docs, 200) : undefined
      if (docs)
        check(
          docs.length && docs.every((d) => s.documents?.some((v) => v.id === d)),
          '请选择本库中的有效文档',
        )
      return { id: person.id, level: g.level, docs }
    },
    1000,
  )
  s.policy = { scope: x.scope, grants, revision: rev + 1 }
}
export function projectedLibrary(s: Service, me: Member) {
  const g = libraryGrant(s, me, true)
  const owner = me.role === 'owner'
  return {
    ...s,
    knowledgeAccess: g.level,
    knowledgeRevision: s.policy?.revision || 0,
    remoteIndex: s.index?.active ?? s.type === 'ragflow',
    policy: owner ? s.policy : undefined,
    index: owner ? s.index : undefined,
    documents: owner
      ? s.documents
      : g.level === 'read'
        ? s.documents?.filter((d) => !g.docs || g.docs.includes(d.id))
        : undefined,
  }
}

export function sourcesAvailable(team: Space, origins: Origin[], ids: string[]) {
  try {
    const checked = new Map<string, string[] | undefined>()
    for (const ref of origins) {
      const s = required(team.services.find((b) => b.id === ref.library))
      if (!checked.has(s.id)) checked.set(s.id, libraryScope(team, s, ids))
      const docs = checked.get(s.id)
      if (ref.doc && docs && !docs.includes(ref.doc)) return false
      if (ref.external) {
        if (s.type !== 'ragflow' || s.source + '@' + s.at !== ref.external) return false
      } else if (ref.doc && !s.documents?.some((d) => d.id === ref.doc && d.v >= (ref.version || 1)))
        return false
    }
    return true
  } catch {
    return false
  }
}

export function jobSourcesVisible(team: Space, j: WorkItem, viewer?: string) {
  if (j.origins)
    return sourcesAvailable(team, j.origins, [
      j.owner,
      ...(j.assignment?.lane === 'personal' ? [j.assignment.by] : []),
      ...(viewer ? [viewer] : []),
    ])
  // Before provenance existed, a copied passage or delegated answer cannot be checked safely.
  if (j.evidence?.length || j.collaborators?.length) return false
  const config = team.agents.find((a) => a.id === j.agent)?.releases.find((r) => r.v === j.v)?.config
  if (!config) return !j.answer
  return (
    !config.links?.length &&
    !config.services.some((b) => {
      const s = team.services.find((s) => s.id === b.id)
      return !s || isLibrary(s)
    })
  )
}

export function mergeOrigins(...sources: (Origin[] | undefined)[]) {
  const unique = new Map<string, Origin>()
  for (const refs of sources) for (const ref of refs || []) unique.set(JSON.stringify(ref), ref)
  return [...unique.values()]
}

export function policyStamp(team: Space, config: AgentConfig, depth = 0): number[] {
  const revs = config.services.flatMap((b) => {
    const s = team.services.find((s) => s.id === b.id)
    return [
      ...(s?.policy ? [s.policy.revision] : []),
      ...(s?.index ? [s.index.at, Number(s.index.active)] : []),
    ]
  })
  if (depth < 2)
    for (const l of config.links || []) {
      const cfg = team.agents.find((s) => s.id === l.id)?.releases.find((r) => r.v === l.v)?.config
      if (cfg) revs.push(...policyStamp(team, cfg, depth + 1))
    }
  return revs
}
