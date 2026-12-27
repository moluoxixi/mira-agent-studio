import type { AgentConfig } from '@mira/contracts/agents'
import type { Member } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'
import type { Space } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import {
  searchableDocument,
  boundResources,
  isLibrary,
  libraryGrant,
  searchable,
  type PolicyLibrary,
} from '@mira/domain/knowledge'
import type { Origin, DocumentMeta } from '@mira/contracts/knowledge'
import { effectiveEdition } from '@mira/domain/policy-doc'
import { hasOriginalVersion, original, sourceState } from './policy-doc-source.ts'
import { jobResourcesVisible } from '../../domain/job-resources.ts'
import { current } from '../../domain/staff-access.ts'
import { allow, check, ids, list, required } from '../../domain/core.ts'

// Resolve all principals from the current space. Neither a client nor a harness can supply grants.
export function libraryScope(
  team: Space,
  s: Service,
  principals: string[],
  action: 'read' | 'search' | 'direct' = 'search',
): string[] | undefined {
  allow(
    isLibrary(s) &&
      !s.policy?.retired &&
      !s.conflict &&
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
      allow(e && current(e), '岗位已停用或到期')
    }
    const g = libraryGrant(s, who, action !== 'search')
    allow(
      action === 'read' ? g.level === 'read' : searchable(g.level),
      '没有该知识库的访问权限，请联系管理员',
    )
    if (g.docs) docs = docs ? docs.filter((d) => g.docs!.includes(d)) : [...g.docs]
  }
  if (s.policy?.link) {
    const source = original(s)
    allow(source.link.recipient === team.id && s.policy.scope === 'selected', '原库只支持逐人授权')
    const upstream = libraryScope(source.team, source.service, principals, action)
    docs = source.link.docs.filter((d) => (!docs || docs.includes(d)) && (!upstream || upstream.includes(d)))
  }
  allow(!docs || docs.length, '委托范围内没有共同获准的文档')
  return docs
}
export function setLibraryPolicy(team: Space, s: Service, x: Record<string, unknown>) {
  check(isLibrary(s) && (x.scope === 'team' || x.scope === 'selected'))
  const rev = s.policy?.revision || 0
  check(x.revision === rev && x.at === s.at, '授权或文档已更新，请刷新后重试', 409)
  allow(!s.policy?.link || x.scope === 'selected', '原库只支持逐人授权')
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
          docs.length &&
            docs.every((d) =>
              s.policy?.link ? original(s).link.docs.includes(d) : s.documents?.some((v) => v.id === d),
            ),
          '请选择本库中的有效文档',
        )
      return { id: person.id, level: g.level, docs }
    },
    1000,
  )
  check(new Set(grants.map((g) => g.id)).size === grants.length, '不能重复指定同一成员')
  s.policy = { ...s.policy, scope: x.scope, grants, revision: rev + 1 }
}
export function projectedLibrary(s: Service, me: Member): PolicyLibrary {
  let g = libraryGrant(s, me, true)
  const owner = me.role === 'owner' && !s.homeTeam
  let source = s
  let state: PolicyLibrary['sourceState']
  let revision = s.policy?.revision || 0
  if (s.policy?.link) {
    state = sourceState(s)
    try {
      const upstream = original(s)
      source = upstream.service
      const person = required(upstream.team.members.find((m) => m.id === me.id && !m.digital))
      const grant = libraryGrant(source, person, true)
      const docs = libraryScope(upstream.team, source, [me.id], 'direct')
      const allowed = upstream.link.docs.filter(
        (id) => (!g.docs || g.docs.includes(id)) && (!docs || docs.includes(id)),
      )
      allow(allowed.length && searchable(g.level) && s.enabled && s.allowed.length)
      g = { level: g.level === 'read' && grant.level === 'read' ? 'read' : 'search', docs: allowed }
      revision += upstream.link.rev + (source.policy?.revision || 0) + source.at
    } catch {
      g = { level: g.level === 'none' ? 'none' : 'discover' }
    }
  }
  const documents =
    g.level === 'read'
      ? source.documents?.flatMap((d) => {
          if (g.docs && !g.docs.includes(d.id)) return []
          if (d.archivedAt && (!owner || g.docs || s.policy?.link)) return []
          const rule = source.policy?.policies?.find((r) => r.doc === d.id)
          if (
            !rule ||
            (!s.homeTeam && !s.policy?.link && (owner || [rule.owner, rule.approver].includes(me.id)))
          )
            return [d]
          const current = effectiveEdition(rule)
          const last =
            current || rule.editions.filter((e) => e.decision === 'approved' && e.from <= Date.now()).at(-1)
          return last ? [last.meta] : []
        })
      : undefined
  const now = Date.now()
  const nextPolicyChange = searchable(g.level)
    ? source.policy?.policies
        ?.filter((p) => !g.docs || g.docs.includes(p.doc))
        .flatMap((p) => p.editions.filter((e) => e.decision === 'approved').flatMap((e) => [e.from, e.until]))
        .filter((at) => at > now)
        .sort((a, b) => a - b)[0]
    : undefined
  return {
    ...s,
    nextPolicyChange,
    folders: folderProjection(source, documents, owner && !g.docs && g.level === 'read' && !s.policy?.link),
    ...(state ? { sourceState: state } : {}),
    knowledgeAccess: g.level,
    knowledgeRevision: revision,
    remoteIndex: s.index?.active ?? (s.type === 'ragflow' || s.type === 'external'),
    policy: owner && s.policy ? { ...s.policy, shares: undefined, policies: undefined } : undefined,
    index: owner && g.level === 'read' && !g.docs ? s.index : undefined,
    copies: owner && g.level === 'read' && !g.docs ? s.copies : undefined,
    documents,
  }
}

export function sourcesAvailable(
  team: Space,
  origins: Origin[],
  ids: string[],
  use: 'history' | 'current' = 'current',
) {
  try {
    const checked = new Map<string, string[] | undefined>()
    for (const ref of origins) {
      const s = required(team.services.find((b) => b.id === ref.library))
      if (!checked.has(s.id)) checked.set(s.id, libraryScope(team, s, ids))
      const docs = checked.get(s.id)
      if (ref.doc && docs && !docs.includes(ref.doc)) return false
      if (ref.external) {
        if ((s.type !== 'ragflow' && s.type !== 'external') || s.source + '@' + s.at !== ref.external)
          return false
      } else {
        if (
          ref.link !== s.policy?.link ||
          !ref.doc ||
          !ref.version ||
          !Number.isSafeInteger(ref.version) ||
          ref.version < 1
        )
          return false
        const upstream = s.policy?.link ? original(s) : undefined
        if (upstream && use === 'history' && !hasOriginalVersion(s, upstream.link, ref.doc, ref.version))
          return false
        const source = upstream?.service ?? s
        const doc = source.documents?.find((d) => d.id === ref.doc)
        if (!doc || doc.v < ref.version || doc.archivedAt || (use === 'current' && !searchableDocument(doc)))
          return false
        const rule = source.policy?.policies?.find((r) => r.doc === ref.doc)
        if (use === 'current') {
          const edition = rule && effectiveEdition(rule)
          if ((rule ? edition?.v : doc.v) !== ref.version) return false
          if (
            edition &&
            (ref.scope !== edition.scope || ref.topic !== edition.topic || ref.part !== String(edition.part))
          )
            return false
        } else if (
          rule &&
          !rule.editions.some((e) => e.v === ref.version && e.decision === 'approved' && e.from <= Date.now())
        )
          return false
      }
    }
    return true
  } catch {
    return false
  }
}

export function jobSourcesCurrent(team: Space, j: WorkItem, viewer?: string) {
  return jobSourcesVisible(team, j, viewer, 'current')
}

export function jobSourcesVisible(
  team: Space,
  j: WorkItem,
  viewer?: string,
  use: 'history' | 'current' = 'history',
) {
  if (!jobResourcesVisible(team, j, viewer)) return false
  if (team.id !== j.team) return false
  if (j.origins)
    return sourcesAvailable(
      team,
      jobOrigins(j),
      [j.owner, ...(j.assignment?.lane === 'personal' ? [j.assignment.by] : []), ...(viewer ? [viewer] : [])],
      use,
    )
  // Before provenance existed, a copied passage or delegated answer cannot be checked safely.
  if (j.evidence?.length || j.collaborators?.length || jobOrigins(j).length) return false
  const config = team.agents.find((a) => a.id === j.agent)?.releases.find((r) => r.v === j.v)?.config
  if (!config) return !j.answer
  return (
    !config.links?.length &&
    !boundResources(config).some((b) => {
      const s = team.services.find((s) => s.id === b.id)
      return !s || isLibrary(s)
    })
  )
}

export function jobOrigins(j: WorkItem) {
  const files = [
    ...(j.evidence || []),
    ...(j.collaborators || []),
    ...(j.artifacts || []),
    ...(j.progress?.steps.flatMap((s) => s.result || []) || []),
  ]
  const refs = mergeOrigins(
    j.origins,
    files.flatMap((r) => (r.origin ? [r.origin] : [])),
    j.progress?.steps.flatMap((s) => s.origins || []),
    j.policyVerification?.findings.flatMap((f) => f.citations),
  )
  return mergeOrigins(
    refs.map(({ library, doc, version, part, scope, topic, link, external }) => ({
      library,
      doc,
      version,
      part,
      scope,
      topic,
      link,
      external,
    })),
  )
}

export function mergeOrigins(...sources: (Origin[] | undefined)[]) {
  const unique = new Map<string, Origin>()
  for (const refs of sources) for (const ref of refs || []) unique.set(JSON.stringify(ref), ref)
  return [...unique.values()]
}

// Local policy revisions are already part of the pinned employee grant.
// Keep live effective edition changes and the original cross-team source here.
export function policyStamp(team: Space, config: AgentConfig, depth = 0, pinned = false): number[] {
  const revs = boundResources(config).flatMap((b) => {
    const s = team.services.find((s) => s.id === b.id)
    const upstream = s?.policy?.link ? original(s) : undefined
    const source = upstream?.service || s
    return [
      ...(upstream ? [upstream.service.at, upstream.link.rev, upstream.service.policy?.revision || 0] : []),
      ...(source?.policy?.policies?.map((p) => effectiveEdition(p)?.v || 0) || []),
      ...(s?.policy && !pinned ? [s.policy.revision] : []),
      ...(s?.index ? [s.index.at, Number(s.index.active)] : []),
    ]
  })
  if (depth < 2)
    for (const l of config.links || []) {
      const cfg = team.agents.find((s) => s.id === l.id)?.releases.find((r) => r.v === l.v)?.config
      if (cfg) revs.push(...policyStamp(team, cfg, depth + 1, pinned))
    }
  return revs
}

function folderProjection(s: Service, docs?: DocumentMeta[], full = false) {
  if (full) return s.folders
  if (!docs?.length || !s.folders) return undefined
  const byId = new Map(s.folders.map((f) => [f.id, f]))
  const visible = new Set<string>()
  for (const d of docs) {
    let id = d.folder
    while (id && !visible.has(id)) {
      visible.add(id)
      id = byId.get(id)?.parent
    }
  }
  return s.folders.filter((f) => visible.has(f.id))
}

export {
  librarySpace,
  readLink,
  sourceOf,
  sourceDenied,
  policyText,
  type SourceLink,
  original,
  bindPolicySources,
} from './policy-doc-source.ts'
