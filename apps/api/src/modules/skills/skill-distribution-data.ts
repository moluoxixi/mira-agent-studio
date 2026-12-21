import type {
  DistributionEvent,
  DistributionState,
  DistributionView,
  SkillListing,
} from '@mira/domain/skill-distribution'
import type { DistributionMode, SkillVersion } from '@mira/contracts/skills'
import { skillRight } from '@mira/domain/skill-access'
import { canPublish, isEditor, type Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import {
  allow,
  check,
  credential,
  fingerprint,
  required,
  text,
  uid,
  validateSkillText,
} from '../../domain/core.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

export type Listing = SkillListing & { sourceHash?: string; authorAccess?: string }
export type Delivery = {
  id: string
  team: string
  teamName: string
  recipient: string
  recipientName: string
  listing: string
  family: string
  name: string
  version: number
  revision: number
  state: DistributionState
  mode: DistributionMode
  purpose: string
  requester?: string
  requesterAccess?: string
  owner?: string
  ownerAccess?: string
  local?: string
  slug?: string
  upgrade?: number
  blocked?: boolean
  followUp?: DistributionView['followUp']
  outcome?: DistributionView['outcome']
  receipt?: string
  events: DistributionEvent[]
}

export function rawSpace(store: Store, id: string): Space {
  // Avoid Store.space recursion when two teams subscribe to one another.
  const row = required(store.db.prepare('SELECT body FROM spaces WHERE id=?').get(id))
  return JSON.parse(String(row.body)) as Space
}

export function listing(store: Store, id: string) {
  const row = store.db.prepare('SELECT body FROM catalog WHERE id=?').get(text(id))
  allow(row, '该 Skill 已下架或当前团队无权使用')
  return JSON.parse(String(row.body)) as Listing
}

export function currentListing(store: Store, team: string, family: string) {
  const row = store.db
    .prepare(
      "SELECT body FROM catalog WHERE team=? AND status='approved' AND json_extract(body,'$.family')=?",
    )
    .get(team, family)
  return row && (JSON.parse(String(row.body)) as Listing)
}

export function inAudience(c: Listing, recipient: string) {
  return (
    c.kind === 'skill' &&
    c.team !== recipient &&
    (c.audience === 'public' || (c.audience === 'selected' && c.targets.includes(recipient)))
  )
}

export function mayManage(m?: Member): m is Member {
  return !!m && !m.digital && canPublish(m.role)
}

export function skillSharingPaused(team: Space, id?: string) {
  return team.business?.stops.some(
    (stop) => stop.kind === 'team' || (stop.kind === 'share' && stop.key === id),
  )
}

// Only the human-reviewed, standalone instructions travel. Even a valid Skill package
// can contain private attachments, source URIs or connection-specific metadata.
const unsafe =
  /(?:\b(?:password|passwd|token|secret|authorization|api[-_ ]?key|cookie|connectionstring|dsn)\b|密码|口令|密钥|令牌)["']?\s*[:=：]|\b(?:https?|file|s3|mcp|postgres(?:ql)?|mysql|redis|ssh):\/\/|(?:^|\s)(?:~\/|\/(?:Users|home|private|var|etc)\/|[a-z]:[\\/])|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i

export function publicText(input: unknown, max: number, min = 1) {
  const value = text(input, max, min)
  check(!credential.test(value) && !unsafe.test(value), '请移除凭据、连接地址、私人路径或联系方式后再分发')
  return value
}

export function portableSource(source: Space, c: Listing) {
  const author = source.members.find((m) => m.id === c.user)
  const skill = source.skills.find((s) => s.id === c.source)
  allow(
    c.kind === 'skill' &&
      source.id === c.team &&
      author &&
      !author.digital &&
      isEditor(author.role) &&
      (!c.sourceHash || c.authorAccess === author.access) &&
      skill &&
      !skill.distribution &&
      skill.enabled &&
      skill.scope === 'team' &&
      skillRight(skill, author, 'export') &&
      !skillSharingPaused(source, skill.id),
    '来源 Skill 已停用、撤回或授权发生变化',
  )
  const v = required(
    skill.versions.find((item) => item.v === c.version),
    '来源版本不存在',
  )
  validateSkillText(v, skill.name)
  const hash = fingerprint([source.id, skill.id, skill.name, skill.slug, v.v, v.description, v.content])
  if (c.sourceHash) allow(hash === c.sourceHash, '来源内容已变化，请重新审核')
  else allow(c.body === v.content && c.description === v.description, '来源内容已变化，请重新审核')
  allow(c.name === skill.name && c.slug === skill.slug)
  const fields = [
    publicText(c.teamName, 30),
    publicText(c.name, 40),
    publicText(skill.slug, 64),
    publicText(c.summary || '', 180, 0),
    publicText(v.description, 1024),
    publicText(v.content, 8000),
  ]
  const identifiers = [
    ...source.members.flatMap((m) => [m.id, m.access, m.staffCode, m.name.length > 1 ? m.name : undefined]),
    ...(source.employees || []).map((e) => e.code),
    ...source.services
      .flatMap((s) => [s.id, s.source, ...s.capabilities.map((cap) => cap.id)])
      .filter((id) => id.length >= 6),
  ]
  check(
    !identifiers.some((id) => id && fields.some((field) => field.includes(id))),
    '请移除来源团队的人员标识、姓名或业务连接标识，接收方需另行授权',
  )
  return {
    hash,
    version: { v: v.v, description: v.description, content: v.content, by: '企业 Skill 中心', at: c.at },
  }
}

export function prepareListing(team: Space, me: Member, c: Listing, delivery: unknown, summary: unknown) {
  if (c.kind !== 'skill' || c.audience === 'team') return
  // The previous selected-team catalog contract granted a named copy on approval.
  // Preserve that explicit approval as one tracked grant per target. New forms default to requests.
  check(delivery === undefined || delivery === 'request' || delivery === 'direct', '请选择有效的分发方式')
  c.delivery = delivery ?? (c.audience === 'selected' ? 'direct' : 'request')
  check(c.delivery !== 'direct' || c.audience === 'selected', '定向副本必须指定接收团队')
  c.summary = publicText(summary || '', 180, 0)
  c.authorAccess = me.access
  c.sourceHash = portableSource(team, c).hash
  c.body = ''
  c.description = c.summary || '跨团队共享的工作方法，须由来源团队批准后接收。'
  delete c.files
}

export function publicListing(c: Listing): SkillListing {
  return {
    id: c.id,
    kind: 'skill',
    team: c.team,
    teamName: c.teamName,
    family: c.family,
    revision: c.revision,
    name: c.name,
    version: c.version,
    audience: c.audience,
    status: c.status,
    at: c.at,
    description: c.summary || '跨团队共享的工作方法，须由来源团队批准后接收。',
    delivery: c.delivery || 'request',
    targets: [],
    body: '',
    source: '',
    by: '',
    note: '',
    user: '',
  }
}

export function localListing(c: Listing, team: Space) {
  const { authorAccess: _access, sourceHash: _hash, ...view } = c
  if (c.sourceHash) {
    const source = team.skills.find((s) => s.id === c.source)
    const v = source?.versions.find((v) => v.v === c.version)
    if (source?.scope === 'team' && v) {
      view.body = v.content
      view.description = v.description
    }
  }
  return view
}

export function deliveries(store: Store, team: string, family?: string) {
  const rows = family
    ? store.db
        .prepare('SELECT body FROM skillDistributions WHERE team=? AND family=? ORDER BY rowid DESC')
        .all(team, family)
    : store.db
        .prepare('SELECT body FROM skillDistributions WHERE team=? OR recipient=? ORDER BY rowid DESC')
        .all(team, team)
  return rows.map((row) => JSON.parse(String(row.body)) as Delivery)
}

// A reader only needs the decision for their own team, never an entire list of
// other recipients (which can include their internal custody history).
export function recipientBlocked(store: Store, c: Listing, team: string) {
  return !!store.db
    .prepare(
      "SELECT 1 FROM skillDistributions WHERE recipient=? AND family=? AND team=? AND json_extract(body,'$.blocked')=1",
    )
    .get(team, c.family, c.team)
}

export function delivery(store: Store, id: string) {
  const row = store.db.prepare('SELECT body FROM skillDistributions WHERE id=?').get(text(id))
  allow(row, '当前团队无权处理此分发记录')
  return JSON.parse(String(row.body)) as Delivery
}

export function event(
  store: Store,
  d: Delivery,
  side: DistributionEvent['side'],
  action: string,
  actor?: Member,
  note?: string,
) {
  const at = Date.now()
  d.events.push({
    side,
    at,
    action,
    actor: actor?.id,
    note,
    ...(side === 'recipient' && d.followUp === 'reported' ? { outcome: d.outcome, receipt: d.receipt } : {}),
  })
  store.db
    .prepare(
      'INSERT INTO skillDistributions (id,team,recipient,family,state,body) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,body=excluded.body',
    )
    .run(d.id, d.team, d.recipient, d.family, d.state, JSON.stringify(d))
  store.touch(d.team)
  store.touch(d.recipient)
  store.audit(side === 'source' ? d.team : d.recipient, {
    at,
    by: actor?.name || '系统',
    action,
    target: d.id,
    detail: (d.mode === 'copy' ? '独立副本' : '受控引用') + ' · v' + d.version,
  })
}

export function newDelivery(c: Listing, team: Space, mode: DistributionMode, purpose: string): Delivery {
  return {
    id: uid(),
    team: c.team,
    teamName: c.teamName,
    recipient: team.id,
    recipientName: publicText(team.name, 30),
    listing: c.id,
    family: c.family,
    name: c.name,
    version: c.version,
    revision: c.revision,
    state: 'pending',
    mode,
    purpose,
    events: [],
  }
}

export function responsible(team: Space, d: Delivery) {
  return team.members.find((m) => m.id === d.owner && mayManage(m) && m.access === d.ownerAccess)
}

export function currentSource(store: Store, c: Listing, recipient: string) {
  allow(c.status === 'approved' && inAudience(c, recipient), '该版本已下架或当前团队无权使用')
  const related = deliveries(store, c.team, c.family).filter((d) => d.recipient === recipient)
  allow(!related.some((d) => d.blocked), '来源团队已撤回此团队的授权')
  const local = related.find((d) => d.mode === 'reference' && d.state === 'installed')?.local
  allow(
    !skillSharingPaused(rawSpace(store, recipient), local),
    '接收团队或此 Skill 已紧急停用，请联系管理员恢复',
  )
  const source = rawSpace(store, c.team)
  const { version } = portableSource(source, c)
  return { source, version, related }
}

// The installed versions belong to the original grant, not to the latest listing.
// A replacement can keep them alive only while the recipient is still in scope.
export function activeReference(store: Store, d: Delivery, team: Space): SkillVersion {
  allow(
    d.recipient === team.id &&
      d.state === 'installed' &&
      d.mode === 'reference' &&
      d.local &&
      !skillSharingPaused(team, d.local) &&
      responsible(team, d),
    '引用已撤回或责任人已失去资格',
  )
  const latest = currentListing(store, d.team, d.family)
  allow(latest && inAudience(latest, team.id), '来源已撤回引用授权')
  const pinned = listing(store, d.listing)
  allow(
    pinned.team === d.team &&
      pinned.family === d.family &&
      pinned.version === d.version &&
      inAudience(pinned, team.id),
  )
  const source = rawSpace(store, d.team)
  if (latest.id !== pinned.id) portableSource(source, latest)
  return portableSource(source, pinned).version
}
