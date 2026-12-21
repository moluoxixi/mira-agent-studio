import type { DatabaseSync } from 'node:sqlite'
import type { Program } from '../operations/public.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Skill, SkillDistribution } from '@mira/contracts/skills'
import { sources } from '../../domain/skill-distribution-reference.ts'
import { skillRight } from '@mira/domain/skill-access'
import {
  copyOutcomes,
  distributionPurposes,
  type DistributionResult,
  type DistributionView,
} from '@mira/domain/skill-distribution'
import type { Store } from '../../infrastructure/storage/store.ts'
import { allow, check, fingerprint, required, text, uid } from '@mira/runner/guards'
import { changeSkill } from './skill-management.ts'
import { availableForReview } from '../agents/public.ts'
import {
  activeReference,
  currentListing,
  currentSource,
  deliveries,
  delivery,
  event,
  inAudience,
  listing,
  mayManage,
  newDelivery,
  publicText,
  rawSpace,
  responsible,
  type Delivery,
  type Listing,
} from './skill-distribution-data.ts'
export { distributedSkillVersion } from '../../domain/skill-distribution-reference.ts'

export function initSkillDistribution(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS skillDistributions(
      id TEXT PRIMARY KEY, team TEXT NOT NULL, recipient TEXT NOT NULL,
      family TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS skill_distribution_source ON skillDistributions(team,family);
    CREATE INDEX IF NOT EXISTS skill_distribution_recipient ON skillDistributions(recipient,state);
  `)
}

// runtime.ts: const controlled = protectDistributedSteps(program, team, deps.skills)
// after registerCapabilities. In emit(), recheck when controlled || origins.length
// || Date.now() - tick > 200, including between adjacent synchronous chunks.
// Auto-mode steps normally journal full results. Only the running conversation
// needs this result. Reconstruct it on resume from the newly authorized binding.
export function protectDistributedSteps(
  program: Program,
  team: Space,
  skills: { id: string; v: number; name: string; content: string }[],
) {
  const controlled = new Map(
    skills
      .filter((s) =>
        team.skills.some((local) => local.id === s.id && local.distribution?.mode === 'reference'),
      )
      .map((s) => [fingerprint([s.id, s.v]), s]),
  )
  if (!controlled.size) return false
  for (const step of program.completed) {
    if (step.kind !== 'skill') continue
    const skill = controlled.get(step.binding)
    if (!skill) continue
    Object.defineProperty(step, 'result', {
      enumerable: false,
      configurable: true,
      writable: true,
      value: [{ name: skill.name + ' v' + skill.v, text: skill.content }],
    })
  }
  for (const offer of program.offers) {
    if (offer.kind !== 'skill' || !controlled.has(offer.binding)) continue
    const execute = offer.execute
    offer.execute = (step, save) => {
      Object.defineProperty(step, 'result', { enumerable: false, configurable: true, writable: true })
      return execute(step, save)
    }
  }
  return true
}

export function bindDistributedSkills(store: Store, team: Space): Space {
  const references = new Map<string, Skill>()
  team.skills = team.skills.filter((s) => s.distribution?.mode !== 'reference')
  const rows = store.db
    .prepare("SELECT body FROM skillDistributions WHERE recipient=? AND state='installed' ORDER BY rowid")
    .all(team.id)
  for (const row of rows) {
    const d = JSON.parse(String(row.body)) as Delivery
    if (!d.local) continue
    if (d.mode === 'copy') {
      const local = team.skills.find((s) => s.id === d.local)
      if (local?.distribution?.id === d.id && (d.followUp === 'reported' || d.followUp === 'closed')) {
        local.enabled = false
        local.distribution.retired = true
      }
      continue
    }
    try {
      activeReference(store, d, team)
    } catch {
      // Fail closed for this one grant without locking out unrelated team work.
      continue
    }
    let skill = references.get(d.local)
    if (!skill) {
      skill = {
        id: d.local,
        name: d.name,
        slug: required(d.slug),
        enabled: true,
        owner: required(d.owner),
        scope: 'team',
        versions: [],
      }
      references.set(d.local, skill)
      sources.set(skill, new Map())
    }
    const entry = skill
    entry.distribution = metadata(d, entry.distribution?.id || d.id)
    entry.versions.push({
      v: d.version,
      at: d.events.at(-1)!.at,
      by: '企业 Skill 中心',
      content: '',
      description: '',
    })
    sources.get(entry)!.set(d.version, () => {
      const live = delivery(store, d.id)
      allow(live.local === entry.id && live.version === d.version)
      return activeReference(store, live, rawSpace(store, team.id))
    })
  }
  team.skills.unshift(...references.values())
  return team
}

function metadata(d: Delivery, id = d.id): SkillDistribution {
  return { id, mode: d.mode, teamName: d.teamName, version: d.version, revision: d.revision }
}

function endGrant(store: Store, d: Delivery, actor?: Member, replacement = false) {
  if (d.state === 'installed' && d.mode === 'copy') {
    if (d.followUp) return
    d.followUp = 'needed'
    event(store, d, 'source', '通知接收方处置独立副本', actor)
  } else if (['pending', 'approved', 'installed'].includes(d.state)) {
    d.state = replacement ? 'expired' : 'revoked'
    event(store, d, 'source', replacement ? '版本已替换，需重新申请' : '撤回分发授权', actor)
  }
}

// Replacing a listing expires outstanding offers. A narrower audience or a full
// withdrawal also retires every installed reference, including pinned old versions.
export function retireSkillListing(store: Store, c: Listing, actor?: Member, next?: Listing) {
  if (c.kind !== 'skill') return
  for (const d of deliveries(store, c.team, c.family)) {
    const retained = !!next && inAudience(next, d.recipient)
    if (retained && d.state === 'installed') continue
    endGrant(store, d, actor, retained)
  }
}

export function approveNamedCopies(store: Store, c: Listing, me: Member) {
  if (c.kind !== 'skill' || c.delivery !== 'direct' || c.audience !== 'selected') return
  const related = deliveries(store, c.team, c.family)
  for (const recipient of c.targets) {
    if (related.some((d) => d.recipient === recipient && d.blocked)) continue
    const d = newDelivery(c, rawSpace(store, recipient), 'copy', '来源团队定向批准')
    d.state = 'approved'
    event(store, d, 'source', '定向批准独立副本', me)
  }
}

function assertReviewer(source: Space, d: Delivery, me: Member) {
  allow(source.id === d.team && availableForReview(source, me), '请由在岗的来源团队发布人或管理员审核')
  if (source.requireReview) allow(me.id !== d.requester, '请由另一位来源团队发布人审核')
}

function request(store: Store, team: Space, me: Member, x: Action) {
  const c = listing(store, x.listing)
  const { source, related } = currentSource(store, c, team.id)
  check(c.version === x.version, '该版本已变化，请刷新后重新核对', 409)
  check(x.mode === 'reference' || x.mode === 'copy', '请选择分发方式')
  check(distributionPurposes.includes(x.purpose), '请选择申请用途')
  const granted = related.filter((d) => d.mode === x.mode)
  check(
    !granted.some(
      (d) =>
        d.state === 'pending' ||
        d.state === 'approved' ||
        (d.state === 'installed' && d.version === c.version && d.followUp !== 'closed'),
    ),
    '该版本已有申请、批准或接收记录，请刷新查看',
    409,
  )
  const previous = granted.find((d) => d.mode === 'reference' && d.state === 'installed')
  if (previous) {
    check(previous.version < c.version, '只能升级到更高的来源版本')
    check(responsible(team, previous), '请先为现有引用移交责任人')
  }
  const owner = team.members.find((m) => m.id === (x.owner || me.id))
  allow(mayManage(owner), '请指定本团队的真人发布人或管理员负责')
  check(!previous || owner.id === previous.owner, '升级沿用当前责任人，如需变更请先移交')
  check(
    source.members.some((m) => availableForReview(source, m) && (!source.requireReview || m.id !== me.id)),
    '来源团队缺少合格的审核人，请联系来源团队分配发布人',
  )
  const d = newDelivery(c, team, x.mode, x.purpose)
  d.owner = owner.id
  d.ownerAccess = owner.access
  d.requester = me.id
  d.requesterAccess = me.access
  d.upgrade = previous?.version
  event(store, d, 'recipient', previous ? '申请受控升级' : '申请团队分发', me)
  return d
}

function decide(store: Store, team: Space, me: Member, d: Delivery, x: Action) {
  assertReviewer(team, d, me)
  check(d.state === 'pending', '申请已处理，请刷新', 409)
  if (x.op === 'reject') {
    d.state = 'rejected'
    event(store, d, 'source', '驳回申请', me, publicText(x.note, 180))
    return
  }
  currentSource(store, listing(store, d.listing), d.recipient)
  const recipient = rawSpace(store, d.recipient)
  allow(
    responsible(recipient, d) &&
      recipient.members.some((m) => m.id === d.requester && m.access === d.requesterAccess && mayManage(m)),
    '接收团队申请人或责任人资格已变化，请撤销后重新申请',
  )
  check(x.confirm === true, '请核对接收团队、版本和分发方式后确认')
  d.state = 'approved'
  event(store, d, 'source', '批准团队分发', me)
}

function install(store: Store, team: Space, me: Member, d: Delivery, x: Action) {
  allow(mayManage(me) && d.recipient === team.id && d.state === 'approved', '没有可用的团队批准')
  const c = listing(store, d.listing)
  const { version, related } = currentSource(store, c, team.id)
  check(
    x.confirm === true && x.version === d.version && c.version === d.version,
    '请明确确认本次接收的版本和责任',
    409,
  )
  if (!d.owner) {
    d.owner = me.id
    d.ownerAccess = me.access
  }
  const owner = responsible(team, d)
  allow(owner, '责任人资格已变化，请先移交责任')
  const previous = related.find((r) => r.mode === 'reference' && r.state === 'installed')
  const slug = text(x.slug || c.slug, 64)
  if (d.mode === 'reference') {
    check(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug), '英文标识只支持小写字母、数字与单连字符')
    check(
      d.upgrade === previous?.version &&
        (!previous ||
          (d.version > previous.version && previous.owner === d.owner && responsible(team, previous))),
      '原引用或责任人已变化，请重新核对版本',
      409,
    )
    d.slug = previous?.slug || slug
    check(!team.skills.some((s) => s.id !== previous?.local && s.slug === d.slug), '标识已使用，请换一个')
    d.local = previous?.local || uid()
  } else {
    const { skill } = changeSkill(
      team,
      me,
      {
        op: 'skill.save',
        name: text(x.name || c.name, 40),
        slug,
        scope: 'team',
        content: version.content,
        description: version.description,
        files: [],
      },
      Date.now(),
      '企业 Skill 中心 · ' + d.teamName + ' · 源 v' + d.version + ' · 独立副本 ' + d.id,
    )
    skill.owner = owner.id
    skill.distribution = metadata(d)
    d.local = skill.id
  }
  d.state = 'installed'
  event(store, d, 'recipient', d.upgrade ? '确认升级，保留旧版绑定' : '确认接收', me)
  bindDistributedSkills(store, team)
  return required(d.local)
}

// Compatibility with the original selected-team catalog action. An approved
// per-team invitation is single use. A reference or request can never enter here.
export function namedCopyGrant(store: Store, team: Space, me: Member, c: Listing) {
  allow(c.delivery === 'direct' && mayManage(me), '请在企业 Skill 中心按团队申请和接收')
  const d = deliveries(store, c.team, c.family).find(
    (d) =>
      d.recipient === team.id &&
      d.listing === c.id &&
      !d.requester &&
      d.mode === 'copy' &&
      d.state === 'approved',
  )
  allow(d, '没有可用的定向副本批准')
  return d
}

export function installNamedCopy(store: Store, team: Space, me: Member, c: Listing, x: Action) {
  allow(x.scope === 'team', '定向副本仅可接收到本团队')
  const d = namedCopyGrant(store, team, me, c)
  return install(store, team, me, d, {
    op: 'install',
    confirm: true,
    version: c.version,
    slug: x.slug,
    name: x.name,
  })
}

function changeAccess(store: Store, team: Space, me: Member, d: Delivery, x: Action) {
  allow(d.team === team.id)
  check(x.confirm === true, '请确认接收团队和影响范围')
  const recipients = deliveries(store, d.team, d.family).filter((item) => item.recipient === d.recipient)
  const blocked = recipients.find((item) => item.blocked)
  const note = publicText(x.note, 180)
  if (x.op === 'reopen') {
    check(blocked && blocked.id === d.id, '名单已变化，请刷新', 409)
    blocked.blocked = false
    event(store, blocked, 'source', '解除限制，仅允许重新申请', me, note)
    return
  }
  check(!blocked, '已撤回这个团队的授权', 409)
  for (const item of recipients) {
    endGrant(store, item, me)
    if (item.id === d.id) {
      item.blocked = true
      event(store, item, 'source', '从接收名单移除，禁止重新申请', me, note)
    }
  }
}

function transfer(store: Store, team: Space, me: Member, d: Delivery, x: Action) {
  allow(team.id === d.recipient && ['installed', 'approved'].includes(d.state))
  allow(me.role === 'owner' || !d.owner || responsible(team, d)?.id === me.id, '请由管理员或当前责任人移交')
  check(!d.followUp || d.followUp === 'needed', '处置回执已提交，不能变更责任人')
  const owner = team.members.find((m) => m.id === x.owner)
  allow(mayManage(owner), '请指定本团队真人管理员或发布人')
  check(x.confirm === true && responsible(team, d)?.id !== owner.id, '请选择不同的责任人并确认移交')
  const group =
    d.mode === 'reference'
      ? deliveries(store, d.team, d.family).filter(
          (item) =>
            item.recipient === team.id &&
            item.mode === 'reference' &&
            ['approved', 'installed'].includes(item.state),
        )
      : [d]
  for (const item of group) {
    item.owner = owner.id
    item.ownerAccess = owner.access
    event(store, item, 'recipient', '移交分发责任', me, owner.name)
  }
  // The ledger custodian does not acquire SEC-17 edit/read permissions on a copy.
  bindDistributedSkills(store, team)
}

function followUp(store: Store, team: Space, me: Member, d: Delivery, x: Action) {
  check(d.mode === 'copy' && d.state === 'installed' && d.local, '这不是已交付的独立副本')
  if (x.op === 'report') {
    allow(d.recipient === team.id && (me.role === 'owner' || responsible(team, d)?.id === me.id))
    check(d.followUp === 'needed', '处置状态已变化，请刷新', 409)
    check(
      typeof x.outcome === 'string' && Object.hasOwn(copyOutcomes, x.outcome) && x.confirm === true,
      '请核对平台外副本去向并确认处置结果',
    )
    const skill = team.skills.find((s) => s.id === d.local)
    if (skill?.enabled) {
      allow(skillRight(skill, me, 'grant'), '请先由有转授权权限的负责人在 Skills 中心停用此副本')
      skill.enabled = false
    }
    d.outcome = x.outcome as keyof typeof copyOutcomes
    if (!responsible(team, d)) {
      d.owner = me.id
      d.ownerAccess = me.access
    }
    d.receipt = uid()
    d.followUp = 'reported'
    event(store, d, 'recipient', '提交副本处置回执', me, publicText(x.note, 180))
    return
  }
  assertReviewer(team, d, me)
  if (team.requireReview) allow(d.events.at(-1)?.actor !== me.id, '请由另一位发布人复核回执')
  check(d.followUp === 'reported' && x.confirm === true, '请先核对最新处置回执', 409)
  const note = publicText(x.note, 180)
  if (x.op === 'return') {
    d.followUp = 'needed'
    event(store, d, 'source', '退回补充处置', me, note)
  } else {
    check(
      !rawSpace(store, d.recipient).skills.some((s) => s.id === d.local && s.enabled),
      '仍有启用的团队副本，请退回接收方处理',
    )
    d.followUp = 'closed'
    event(store, d, 'source', '复核处置回执并结案', me, note)
  }
}

function board(store: Store, team: Space, me: Member): DistributionView[] {
  const all = deliveries(store, team.id)
  const latest = new Map<string, Listing | undefined>()
  const visible = new Map<string, boolean>()
  return all.map((d) => {
    const side = d.team === team.id ? 'source' : 'recipient'
    const own = side === 'recipient'
    const owner = own ? responsible(team, d) : undefined
    const local = own && d.local ? team.skills.find((s) => s.id === d.local) : undefined
    if (!latest.has(d.family)) latest.set(d.family, currentListing(store, d.team, d.family))
    const current = latest.get(d.family)
    if (!own && !visible.has(d.family)) {
      const source = listing(store, d.listing).source
      visible.set(
        d.family,
        team.skills.some((s) => s.id === source && s.scope === 'team'),
      )
    }
    const hidden = !own && !visible.get(d.family)
    return {
      id: d.id,
      listing: d.listing,
      family: d.family,
      side,
      name: hidden ? '已收回共享的 Skill' : d.name,
      teamName: own ? d.teamName : d.recipientName,
      teamId: own ? d.team : d.recipient,
      revision: d.revision,
      version: d.version,
      mode: d.mode,
      state: d.state,
      purpose: d.purpose,
      upgrade: d.upgrade,
      local:
        local &&
        (skillRight(local, me, 'read') || skillRight(local, me, 'bind') || skillRight(local, me, 'publish'))
          ? local.id
          : undefined,
      owner: owner?.id,
      ownerName: owner?.name,
      needsOwner: own && !!d.owner && !owner,
      unavailable:
        own &&
        d.state === 'installed' &&
        d.mode === 'reference' &&
        !local?.versions.some((v) => v.v === d.version),
      current: !!current && current.id === d.listing && inAudience(current, d.recipient),
      blocked: !!d.blocked,
      reviewIssue:
        !own && !availableForReview(team, me)
          ? '请由在岗的发布人审核，销假后可恢复'
          : !own &&
              team.requireReview &&
              (me.id === d.requester || (d.followUp === 'reported' && d.events.at(-1)?.actor === me.id))
            ? '不能审核本人申请，请交其他发布人处理'
            : undefined,
      followUp: d.followUp,
      outcome: d.outcome,
      receipt: d.receipt,
      rev: d.events.length,
      events: d.events.map((item) => ({
        action: item.action,
        at: item.at,
        side: item.side,
        outcome: item.outcome,
        receipt: item.receipt,
        ...(side === item.side
          ? {
              actor: item.actor
                ? team.members.find((m) => m.id === item.actor)?.name || '已离队成员'
                : '系统',
              note: item.note,
            }
          : {}),
      })),
    }
  })
}

export function skillDistributionApi(store: Store, user: string, x: Action): DistributionResult {
  return store.atomic(() => {
    const { team, me } = store.space(user, text(x.team))
    allow(mayManage(me), '仅真人管理员和发布人可管理团队分发')
    if (x.op === 'list') return { entries: board(store, team, me) }
    if (x.op === 'request') {
      const d = request(store, team, me, x)
      return { id: d.id, entries: board(store, team, me) }
    }
    const d = delivery(store, x.id)
    allow(d.team === team.id || d.recipient === team.id)
    check(d.events.length === x.rev, '记录已更新，请刷新并重新核对', 409)
    let local: string | undefined
    switch (x.op) {
      case 'approve':
      case 'reject':
        decide(store, team, me, d, x)
        break
      case 'cancel':
        allow(d.recipient === team.id)
        check(d.state === 'pending' || d.state === 'approved', '申请已处理，请刷新', 409)
        d.state = 'cancelled'
        event(store, d, 'recipient', '撤销团队申请', me)
        break
      case 'install':
        local = install(store, team, me, d, x)
        store.write(team)
        break
      case 'revoke':
      case 'reopen':
        changeAccess(store, team, me, d, x)
        break
      case 'transfer':
        transfer(store, team, me, d, x)
        store.write(team)
        break
      case 'report':
      case 'return':
      case 'close':
        followUp(store, team, me, d, x)
        if (x.op === 'report') store.write(team)
        break
      default:
        check(false, '未知的 Skill 分发操作')
    }
    return { id: d.id, local, entries: board(store, team, me) }
  })
}
