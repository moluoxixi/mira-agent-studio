import { knowledgeQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'
import { allow, check, required, text, fingerprint, uid } from '../../domain/core.ts'
import { updateGrants } from '../../domain/capability-grants.ts'
import { library } from './knowledge.ts'
import { referenceCounts, requireLibraryAdmin } from './platform-library.ts'
import type { SourceLink } from '../library-access/public.ts'
import type { SourceReview } from '@mira/contracts/knowledge'

export function externalLibrary(store: Workspace, team: Space, me: Member, x: Action) {
  allow(me.role === 'owner' && !me.digital, '请选择管理团队')
  const ep = required(store.registry.get(team.id, text(x.source)), '连接不可用，请重新登记')
  check(
    ep.kind === 'knowledge-api' || (ep.kind === 'ragflow' && ep.datasets?.length === 1),
    '请选择只接入一个数据集的 RAGFlow 连接',
  )
  check(!x.sourceAt || x.sourceAt === ep.at, '来源刚刚更新，请重新核对', 409)
  check(!ep.allowIndexing, '专用索引请在自建库中配置，不能直接开放整库检索')
  check(x.confirmed === true, '请确认来源和可见范围')
  const source = library(ep.name, ep.description || '外部知识库', ep)
  if (ep.kind === 'knowledge-api') source.type = 'external'
  source.allowed = [source.capabilities[0].id]
  source.policy = { scope: 'selected', grants: [], revision: 0 }
  return source
}

// Nothing is written during impact review. Names and counts are restricted to
// the operator. Never return documents, personal grants or upstream settings.
export function reviewSource(store: Workspace, team: Space, user: string, id: string): SourceReview {
  const s = requireLibraryAdmin(store, team, user, id)
  const links = knowledgeQueries(store.db)
    .listPolicyLinksBodyByTeam({ team: team.id })
    .map((row) => JSON.parse(String(row.body)) as SourceLink)
    .filter((l) => l.library === id && !l.revoked)
  const affected: SourceReview['affected'] = []
  const revisions: unknown[] = []
  const shares = s.policy?.shares || []
  for (const row of knowledgeQueries(store.db).scanSpacesBody({})) {
    const space = JSON.parse(String(row.body)) as Space
    const ref = referenceCounts(space, id)
    const hits = new Set(ref.agents.map((a) => a.id))
    if (!hits.size && !shares.some((g) => g.team === space.id) && space.id !== team.id) continue
    affected.push({
      team: space.id,
      name: space.name,
      agents: ref.agents.map((a) => a.name),
      employees: ref.employees,
    })
    revisions.push([
      space.id,
      space.members.map((m) => [m.id, m.access]),
      space.agents.filter((a) => hits.has(a.id)).map((a) => [a.id, a.rev, a.live, a.pilot?.v]),
      ref.employees,
    ])
  }
  const archives = team.services
    .filter((k) => k.type === 'knowledge' && !k.policy?.link && k.policy?.retired)
    .map((k) => ({ id: k.id, name: k.name, count: k.documents?.length || 0, at: k.at }))
  const reason = links.length
    ? '请先在原库接入中停止未解除的跨团队联验，再更换来源'
    : s.index?.active
      ? '请先在切换检索中切回本地，并核对处理副本'
      : s.copies?.length
        ? '请先核对并清理当前库在 RAGFlow 中的处理副本，再更换来源'
        : ''
  const grants =
    (s.policy?.scope === 'selected'
      ? s.policy.grants.filter((g) => g.level !== 'discover').length
      : team.members.length) + shares.reduce((n, g) => n + g.members.length, 0)
  return {
    stamp: fingerprint([
      id,
      s.at,
      s.policy?.revision,
      s.index?.at,
      s.copies,
      links.map((l) => [l.id, l.rev]),
      archives,
      revisions,
      affected,
    ]),
    reason,
    grants,
    documents: s.documents?.length,
    affected,
    archives,
  }
}

function retire(s: Service) {
  updateGrants(s, [], false)
  s.policy = {
    ...s.policy,
    scope: 'selected',
    revision: (s.policy?.revision || 0) + 1,
    retired: true,
    grants: [],
    shares: [],
    wholeConfirmed: undefined,
  }
  s.at = Math.max(s.at + 1, Date.now())
}

// With a new authority, retire the old identity and start with no inherited
// grants. Returning to a managed archive keeps the original files, but no
// previous users, releases or upstream index are silently re-enabled.
export function replaceLibrary(store: Workspace, team: Space, me: Member, x: Action) {
  const prior = requireLibraryAdmin(store, team, me.id, x.id)
  const impact = reviewSource(store, team, me.id, x.id)
  check(x.confirmed === true && x.stamp === impact.stamp, '内容、人员或引用已变化，请重新核对全平台影响', 409)
  check(!impact.reason, impact.reason)
  let next: Service
  if (x.mode === 'restore') {
    next = required(
      team.services.find(
        (s) => s.id === x.archive && s.policy?.retired && s.type === 'knowledge' && !s.policy.link,
      ),
      '请重新选择已封存的自建库',
    )
    next.policy = {
      ...next.policy,
      retired: false,
      grants: [],
      shares: [],
      wholeConfirmed: undefined,
      scope: 'selected',
      revision: (next.policy?.revision || 0) + 1,
    }
    if (next.index) next.index.active = false
    // Agent configurations pin capability ids, independent of the task-time
    // grant counter. Restoring files must never resurrect a published binding.
    next.capabilities = next.capabilities.map((cap) => ({ ...cap, id: 'search-' + uid() }))
    next.grantsRev = {}
    updateGrants(
      next,
      next.capabilities.filter((c) => c.kind === 'resource').map((c) => c.id),
      true,
    )
    next.at = Math.max(next.at + 1, Date.now())
  } else {
    check(team.services.length < 64, '当前服务数已达上限，请先整理服务')
    if (x.mode === 'empty') {
      const created = store.knowledge.modify(team, me, { op: 'kb.create', name: x.name, scope: 'selected' })
      next = required(team.services.find((s) => s.id === created.result))
    } else {
      check(x.mode === 'external' && x.sourceAt && x.source !== prior.source, '请选择另一项已登记的知识来源')
      next = externalLibrary(store, team, me, x)
      team.services.unshift(next)
    }
  }
  retire(prior)
  // A detached read-only endpoint contains no local document originals. Drop
  // its inactive view and keep only the audit. Re-attaching issues a fresh id.
  if (!prior.documents) team.services = team.services.filter((s) => s !== prior)
  store.write(team)
  for (const item of impact.affected)
    if (item.team !== team.id)
      store.audit(item.team, {
        at: Date.now(),
        by: me.name,
        action: '平台知识来源已更换',
        target: '本团队',
        detail: '原访问范围已撤销，需重新授权和发布',
      })
  store.audit(team.id, {
    at: Date.now(),
    by: me.name,
    action: '更换全平台知识来源',
    target: next.name,
    detail: prior.name + ' → ' + next.name + ' · 已撤销旧授权，影响 ' + impact.affected.length + ' 个团队',
  })
  return next.id
}
