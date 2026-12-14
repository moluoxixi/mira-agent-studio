import { libraryScope } from './library-access.ts'
import { skillRight } from '../shared/skill-access.ts'
import { availableForReview } from './releases.ts'
import {
  approveNamedCopies,
  installNamedCopy,
  namedCopyGrant,
  retireSkillListing,
} from './skill-distribution.ts'
import {
  localListing,
  portableSource,
  prepareListing,
  publicListing,
  rawSpace,
  recipientBlocked,
  skillSharingPaused,
  type Listing,
} from './skill-distribution-data.ts'
import {
  canPublish,
  isEditor,
  emptyConfig,
  last,
  liveOf,
  type Action,
  type Member,
  type Service,
  type Space,
} from '../shared/types.ts'
import { catalogLabels, type Contribution, type CatalogKind } from '../shared/web.ts'
import { allow, check, required, text, ids, uid, fingerprint, canUse, validateSkillText } from './core.ts'
import type { Store } from './store.ts'
import { change } from './workspace.ts'
import { teamSources } from './mcp.ts'

function sourceData(store: Store, team: Space, me: Member, x: Action) {
  const id = text(x.source)
  const kind: CatalogKind = x.kind
  check(Object.hasOwn(catalogLabels, kind))
  if (kind === 'skill') {
    const skill = required(
      team.skills.find((s) => s.id === id && s.enabled && s.scope === 'team'),
      '请先共享 Skill 到团队',
    )
    allow(
      !skill.distribution && skillRight(skill, me, 'export'),
      '受控引用和分发副本不能在资源广场转授，请联系来源团队',
    )
    allow(!skillSharingPaused(team, id), '此 Skill 的分享已暂停')
    const v = last(skill.versions)
    validateSkillText(v, skill.name)
    return {
      name: skill.name,
      version: v.v,
      description: v.description,
      slug: skill.slug,
      body: v.content,
      files: v.files,
    }
  }
  if (kind === 'prompt') {
    const p = required(team.prompts?.find((p) => p.id === id && p.scope === 'team'))
    const v = last(p.versions)
    return { name: p.name, version: v.v, description: text(x.description, 180), body: v.body }
  }
  if (kind === 'agent') {
    const a = required(team.agents.find((a) => a.id === id))
    allow(canUse(a, me))
    const r = liveOf(a)!
    const c = r.config
    return {
      name: c.name,
      version: r.v,
      description: c.description || '已发布 Agent 的角色模板',
      icon: c.icon,
      starter: c.starter,
      body: c.prompt,
    }
  }
  if (kind === 'mcp') {
    allow(me.role === 'owner')
    const s = required(
      team.services.find((s) => s.id === id && s.enabled && ['sample', 'http', 'ragflow'].includes(s.type)),
    )
    return {
      name: s.name,
      description: s.description || '按团队授权连接 MCP 服务',
      body: '接入后需由团队管理员单独授权可用能力。',
      version: s.at,
    }
  }
  allow(me.role === 'owner')
  const s = required(team.services.find((s) => s.documents?.some((d) => d.id === id)))
  const d = required(s.documents?.find((d) => d.id === id))
  return {
    name: d.name,
    version: d.v,
    description: text(x.description, 180),
    body: store.knowledge.read(team, me, { op: 'read', id: s.id, doc: id }).content,
  }
}

function visible(c: Contribution, team: string) {
  return c.status === 'approved' && (c.audience === 'public' || c.team === team || c.targets.includes(team))
}
function canShareDocument(store: Store, c: Contribution, team: Space, viewer: Member) {
  if (c.kind !== 'knowledge') return true
  try {
    const source = store.space(c.user, c.team).team
    const service = required(source.services.find((s) => s.documents?.some((d) => d.id === c.source)))
    // A restricted document must never be republished as an unrestricted snapshot.
    if (source.id !== team.id && (service.policy?.scope === 'selected' || service.policy?.grants.length))
      return false
    const principals = [c.user, ...(source.id === team.id ? [viewer.id] : [])]
    const docs = libraryScope(source, service, principals, 'read')
    return !docs || docs.includes(c.source)
  } catch {
    return false
  }
}
export function catalogRows(store: Store, team: Space, me: Member) {
  const list = store.db
    .prepare("SELECT body FROM catalog WHERE team=? OR status='approved' ORDER BY rowid DESC")
    .all(team.id)
    .map((r) => JSON.parse(String(r.body)) as Contribution)
  return list
    .filter((c) => c.kind !== 'skill' || (!me.digital && isEditor(me.role)))
    .filter((c) => canShareDocument(store, c, team, me))
    .filter(
      (c) =>
        (visible(c, team.id) && eligible(store, c)) ||
        (c.team === team.id &&
          (c.user === me.id || canPublish(me.role)) &&
          (c.kind !== 'skill' || team.skills.some((s) => s.id === c.source && s.scope === 'team'))),
    )
    .filter((c) => c.kind !== 'skill' || c.team === team.id || !recipientBlocked(store, c, team.id))
    .map((c) => {
      if (c.kind === 'skill' && c.team !== team.id) return publicListing(c)
      const view = c.kind === 'skill' ? localListing(c, team) : c
      if (c.team === team.id && (c.user === me.id || canPublish(me.role))) return view
      return { ...view, targets: [], note: '', reason: undefined, user: '', source: '' }
    })
}
function entry(store: Store, id: string) {
  const row = required(store.db.prepare('SELECT body FROM catalog WHERE id=?').get(text(id)))
  return JSON.parse(String(row.body)) as Contribution
}
const write = (store: Store, c: Contribution) =>
  store.db
    .prepare(
      'INSERT INTO catalog VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,body=excluded.body',
    )
    .run(c.id, c.team, c.status, JSON.stringify(c))
// In the same transaction as narrowing access, retire every install link and
// pending request. Sharing with the team later cannot revive external access.
export function withdrawSkill(store: Store, team: Space, id: string, by: string) {
  const rows = store.db
    .prepare("SELECT body FROM catalog WHERE team=? AND status IN ('pending','approved')")
    .all(team.id)
  for (const row of rows) {
    const c = JSON.parse(String(row.body)) as Contribution
    if (c.kind !== 'skill' || c.source !== id) continue
    retireSkillListing(store, c)
    c.status = c.status === 'approved' ? 'removed' : 'withdrawn'
    c.reviewer = by
    c.reason = 'Skill 已停用或收窄使用范围'
    c.decided = Date.now()
    write(store, c)
  }
}
function eligible(store: Store, c: Contribution) {
  if (c.status !== 'approved') return false
  try {
    if (c.kind === 'skill' && c.audience !== 'team') {
      portableSource(rawSpace(store, c.team), c)
      return true
    }
    const { team, me } = store.space(c.user, c.team)
    if (!isEditor(me.role)) return false
    if (c.kind === 'skill')
      return (
        team.skills.some(
          (s) =>
            s.id === c.source &&
            s.enabled &&
            s.scope === 'team' &&
            !s.distribution &&
            skillRight(s, me, 'export'),
        ) && !skillSharingPaused(team, c.source)
      )
    if (c.kind === 'agent') return team.agents.some((a) => a.id === c.source && !!a.live && canUse(a, me))
    if (c.kind === 'knowledge')
      return team.services.some((s) => s.enabled && s.documents?.some((d) => d.id === c.source))
    if (c.kind === 'mcp') return team.services.some((s) => s.id === c.source && s.enabled)
    return team.prompts?.some((p) => p.id === c.source && p.scope === 'team') === true
  } catch {
    return false
  }
}
export function sourceForInstall(store: Store, team: Space, me: Member, id: string) {
  const c = entry(store, id)
  allow(visible(c, team.id) && eligible(store, c) && canShareDocument(store, c, team, me))
  if (c.kind === 'skill' && c.team !== team.id) namedCopyGrant(store, team, me, c)
  if (c.kind !== 'mcp') return
  allow(me.role === 'owner')
  const other = store.space(c.user, c.team).team
  const source = required(other.services.find((s) => s.id === c.source)).source
  const mapper = (team: string, s: string) => {
    const ep = store.registry.list(team).find((e) => e.id === s && e.enabled)
    return ep ? fingerprint([ep.kind, ep.url, ep.datasets]) : s
  }
  const key = mapper(c.team, source)
  const registered = teamSources(team.id, store.registry.sources(team.id)).find(
    (s) => mapper(team.id, s.id) === key,
  )
  return required(registered, '尚未为本团队登记这个来源，请平台管理员先分配连接').id
}
export function editCatalog(store: Store, team: Space, me: Member, x: Action, discovered?: Service) {
  allow(!me.digital && isEditor(me.role))
  const at = Date.now()
  const log = (action: string, c: Contribution, result?: string) => {
    store.audit(team.id, {
      at,
      by: me.name,
      action,
      target: c.name,
      detail: catalogLabels[c.kind] + ' · 第 ' + c.revision + ' 版',
    })
    return result || c.id
  }
  if (x.op === 'catalog.submit') {
    const source = text(x.source),
      kind = x.kind as CatalogKind
    const snapshot = sourceData(store, team, me, x)
    check(snapshot.version === x.version, '来源版本已变化，请重新预览', 409)
    const family = fingerprint([team.id, kind, source])
    const versions = store.db
      .prepare('SELECT body FROM catalog WHERE team=?')
      .all(team.id)
      .map((r) => JSON.parse(String(r.body)) as Contribution)
      .filter((c) => c.family === family)
    check(!versions.some((c) => c.status === 'pending'), '此资源已有待审核申请')
    check(['team', 'selected', 'public'].includes(x.audience), '请选择可见范围')
    const targets = x.audience === 'selected' ? ids(x.targets) : []
    if (x.audience === 'selected')
      check(
        targets.length &&
          targets.every((t) => t !== team.id && store.db.prepare('SELECT 1 FROM spaces WHERE id=?').get(t)),
        '请填写有效的其他团队 ID',
      )
    const c: Listing = {
      ...snapshot,
      id: uid(),
      team: team.id,
      teamName: team.name,
      by: me.name,
      user: me.id,
      source,
      kind,
      at,
      family,
      revision: versions.length + 1,
      status: 'pending',
      note: text(x.note || '', 240, 0),
      audience: x.audience,
      targets,
    }
    if (kind === 'skill') {
      check(
        team.members.some((m) => availableForReview(team, m) && (!team.requireReview || m.id !== me.id)),
        '没有合格的审核人，请先分配其他发布人',
      )
      prepareListing(team, me, c, x.delivery, x.summary)
    }
    write(store, c)
    return log('提交资源共享', c)
  }
  const c = entry(store, x.id)
  if (x.op === 'catalog.install') {
    allow(
      visible(c, team.id) && eligible(store, c) && canShareDocument(store, c, team, me),
      '资源已下架或当前团队无权使用',
    )
    if (c.kind === 'skill' && team.id !== c.team)
      return log('接收定向独立副本', c, installNamedCopy(store, team, me, c, x))
    const snapshot = c.kind === 'skill' ? localListing(c, team) : c
    let input: Action
    const scope = x.scope === 'team' ? 'team' : 'personal'
    if (c.kind === 'knowledge') {
      const result = store.knowledge.modify(team, me, {
        op: 'kb.save',
        id: x.library,
        content: c.body,
        name: x.name || c.name,
      })
      return log('导入知识文档', c, result.result)
    }
    if (c.kind === 'mcp') {
      const source = sourceForInstall(store, team, me, c.id)
      allow(discovered && discovered.source === source)
      input = { op: 'service.add' }
    } else if (c.kind === 'agent') {
      input = {
        op: 'agent.save',
        config: {
          ...emptyConfig(team.defaultModel),
          name: x.name || c.name,
          description: c.description,
          starter: c.starter,
          icon: c.icon,
          prompt: c.body,
        },
      }
    } else if (c.kind === 'prompt') input = { op: 'prompt.save', scope, body: c.body, name: x.name || c.name }
    else
      input = {
        op: 'skill.save',
        scope,
        name: x.name || c.name,
        content: snapshot.body,
        description: snapshot.description,
        files: snapshot.files,
        slug: x.slug || c.slug,
      }
    const { result } = change(
      {
        team,
        me,
        providers: store.providers(team.id),
        discovered,
        runs: [],
        origin: '资源广场 · ' + c.teamName + ' / ' + c.id,
      },
      input,
    )
    return log('从资源广场安装', c, result)
  }
  allow(c.team === team.id)
  const decision = x.status
  check(x.op === 'catalog.decide' && ['withdrawn', 'approved', 'rejected', 'removed'].includes(decision))
  if (decision === 'withdrawn') allow(c.user === me.id)
  else if (decision === 'removed') allow(c.user === me.id || canPublish(me.role))
  else {
    allow(canPublish(me.role))
    if (team.requireReview) allow(c.user !== me.id, '请由另一位发布人审核')
  }
  check(c.status === (decision === 'removed' ? 'approved' : 'pending'), '资源状态已变更，请刷新', 409)
  if (decision === 'approved') {
    const author = required(
      team.members.find((m) => m.id === c.user && isEditor(m.role)),
      '申请人已离开或权限已变化',
    )
    const current = sourceData(store, team, author, {
      op: 'check',
      source: c.source,
      kind: c.kind,
      description: c.description,
    })
    if (c.kind === 'skill') allow(availableForReview(team, me), '请由在岗发布人审核')
    check(current.version === c.version, '来源已变化，请驳回后重新提交')
    if (c.kind === 'skill' && c.audience !== 'team') portableSource(team, c)
    else check(current.body === c.body, '来源已变化，请驳回后重新提交')
    const old = store.db.prepare("SELECT body FROM catalog WHERE team=? AND status='approved'").all(team.id)
    for (const row of old) {
      const prior = JSON.parse(String(row.body)) as Contribution
      if (prior.family === c.family) {
        retireSkillListing(store, prior, me, c)
        write(store, { ...prior, status: 'removed' })
      }
    }
    approveNamedCopies(store, c, me)
  }
  if (decision === 'removed') retireSkillListing(store, c, me)
  c.status = decision
  c.decided = at
  c.reviewer = me.name
  c.reason = text(x.reason || '', 240, decision === 'rejected' ? 1 : 0)
  write(store, c)
  return log(
    decision === 'approved'
      ? '通过资源共享'
      : decision === 'rejected'
        ? '驳回资源共享'
        : decision === 'removed'
          ? '下架共享资源'
          : '撤回共享申请',
    c,
  )
}
