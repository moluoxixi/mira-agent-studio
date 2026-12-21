import { libraryGrant, searchable } from '@mira/domain/knowledge'
import { effectiveEdition, type PolicyLinkView } from '@mira/domain/policy-doc'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'
import { allow, check, fingerprint, ids, number, required, text, uid } from '../../domain/core.ts'
import { library } from './knowledge.ts'
import { libraryScope } from './library-access.ts'
import { readLink, sourceOf, sourceDenied, policyText, type SourceLink } from './policy-doc-source.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

const decisionLabel = { read: '原文与检索均允许', search: '仅检索，原文拒绝', denied: '检索与原文均拒绝' }
function save(store: Store, link: SourceLink) {
  link.rev++
  store.db
    .prepare('INSERT INTO policyLinks VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
    .run(link.id, link.team, link.recipient, JSON.stringify(link))
  store.touch(link.recipient)
  store.touch(link.team)
}

function offer(store: Store, team: Space, me: Member, x: Action): SourceLink {
  allow(me.role === 'owner')
  const s = required(team.services.find((s) => s.id === x.id))
  allow(
    !s.homeTeam &&
      s.type === 'knowledge' &&
      s.policy?.scope === 'selected' &&
      !s.policy.link &&
      !s.index?.active,
    '只可提供逐人授权、本地保管的原库',
  )
  const held = libraryScope(team, s, [me.id], 'read')
  const docs = ids(x.docs, 200)
  check(
    docs.length && docs.every((id) => (!held || held.includes(id)) && s.documents?.some((d) => d.id === id)),
    '请选择获准的文档',
  )
  const recipient = text(x.recipient)
  check(
    recipient !== team.id && store.db.prepare('SELECT 1 FROM spaces WHERE id=?').get(recipient),
    '请核对接收方团队编号',
  )
  check(x.confirmed === true, '请确认对端约定及提供范围')
  return {
    id: uid(),
    name: s.name,
    team: team.id,
    recipient,
    library: s.id,
    docs,
    owner: me.id,
    rev: 0,
    record: policyText(x.record, 80),
    revokeSeconds: number(x.revokeSeconds, 86400),
    concurrency: number(x.concurrency, 10000),
    availability: number(x.availability, 10000),
    charge: policyText(x.charge, 80),
    until: number(x.until, Date.now() + 366 * 86400000, Date.now() + 1000),
    probes: [],
  }
}
function probeContext(store: Store, team: Space, link: SourceLink, local: Service, user: string) {
  const actor = required(team.members.find((m) => m.id === user && !m.digital))
  const grant = libraryGrant(local, actor, true)
  allow(local.enabled && local.allowed.length && searchable(grant.level), '请先在接收团队给本人授予检索权限')
  const { team: upstream, service } = sourceOf(store.db, link)
  const principal = upstream.members.find((m) => m.id === user && !m.digital)
  allow(principal, '请用原库团队和接收团队共有的登录账号联验')
  const doc = link.docs[0]
  allow(!grant.docs || grant.docs.includes(doc), '请先在接收团队授权联验文档')
  const rule = service.policy?.policies?.find((p) => p.doc === doc)
  const v = rule ? effectiveEdition(rule)?.v : service.documents?.find((d) => d.id === doc)?.v
  check(v, '联验文档缺少现行版本')
  const upstreamGrant = libraryGrant(service, principal, true)
  const allowed = (!upstreamGrant.docs || upstreamGrant.docs.includes(doc)) && searchable(upstreamGrant.level)
  const stamp = fingerprint([
    upstream.id,
    principal.access,
    principal.role,
    service.at,
    service.policy?.revision,
    v,
    team.id,
    actor.access,
    actor.role,
    grant,
  ])
  return { upstream, service, principal, doc, rule, v, upstreamGrant, allowed, stamp }
}
function accountCheck(store: Store, team: Space, link: SourceLink, local: Service, user: string) {
  const start = Date.now()
  const { upstream, service, principal, doc, rule, v, upstreamGrant, allowed, stamp } = probeContext(
    store,
    team,
    link,
    local,
    user,
  )
  let decision: SourceLink['probes'][number]['decision'] = 'denied'
  let part: string | undefined
  // Always test as the logged-in recipient. The expected decision is derived from
  // the source ACL, never from a claimed username or a check box on the client.
  let canSearch = false
  try {
    const docs = libraryScope(upstream, service, [user], 'direct')
    canSearch = !docs || docs.includes(doc)
  } catch {
    allow(!allowed, sourceDenied)
  }
  allow(canSearch === allowed, sourceDenied)
  let canRead = false
  try {
    const result = store.knowledge.read(upstream, principal, { op: 'read', id: service.id, doc, v })
    canRead = !!result.content && result.versions.some((d) => d.v === v)
  } catch {
    allow(!allowed || upstreamGrant.level !== 'read', sourceDenied)
  }
  allow(canRead === (allowed && upstreamGrant.level === 'read'), sourceDenied)
  if (canSearch) {
    const row = required(
      store.db
        .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
        .get(upstream.id, service.id, doc, v),
      sourceDenied,
    )
    const probe = (rule && effectiveEdition(rule)?.topic) || String(row.body).trim().slice(0, 80)
    const hits = store.knowledge.search(upstream, service.id, probe, [user])
    part = hits.find(
      (h) =>
        h.origin?.doc === doc && h.origin.version === v && h.origin.part && String(row.body).includes(h.text),
    )?.origin?.part
    allow(part, sourceDenied)
    decision = canRead ? 'read' : 'search'
  }
  return { user, decision, at: Date.now(), ms: Date.now() - start, v: canSearch ? v : undefined, part, stamp }
}
function paired(link: SourceLink) {
  return link.probes.some((p) => p.decision === 'read') && link.probes.some((p) => p.decision !== 'read')
}

export function linkAction(store: Store, team: Space, me: Member, x: Action) {
  const link = x.op === 'offer' ? offer(store, team, me, x) : readLink(store.db, text(x.link))
  const from = link.team === team.id
  allow(!me.digital && (from || team.id === link.recipient) && (x.op === 'probe' || me.role === 'owner'))
  if (x.op !== 'offer') check(x.rev === link.rev && !link.revoked, '原库接入信息已变化，请刷新', 409)
  let action = '发起原库只读联验'
  if (x.op === 'revokeLink') {
    link.revoked = Date.now()
    action = '停止原库接入'
  } else if (x.op !== 'offer') {
    allow(!from && link.recipient === team.id)
    sourceOf(store.db, link)
    if (x.op === 'accept') {
      check(!team.services.some((s) => s.homeTeam), '本团队已获平台知识库直接授权，请先解除直接授权再联验')
      check(!link.service && x.confirmed === true && team.services.length < 64, '请核对接入协议和服务数量')
      const name = policyText(x.name, 40)
      check(!team.services.some((s) => s.name === name), '已有同名服务')
      const s = library(name, '跨团队原库 · 只读，逐人复核原始授权')
      s.policy = { link: link.id, scope: 'selected', revision: 0, grants: [{ id: me.id, level: 'read' }] }
      link.acceptedBy = me.id
      link.service = s.id
      team.services.unshift(s)
      store.write(team)
      action = '接收只读原库，待联验'
    } else {
      const s = required(team.services.find((s) => s.id === link.service && s.policy?.link === link.id))
      check(!link.confirmed, '已完成联验，请勿重复提交')
      if (x.op === 'probe') {
        const probe = accountCheck(store, team, link, s, me.id)
        link.probes = [...link.probes.filter((p) => p.user !== me.id), probe]
        action = '原库联验 · ' + decisionLabel[probe.decision]
      } else {
        check(
          x.op === 'confirmLink' && x.confirmed === true && paired(link),
          '需两名不同权限的账号分别完成实测',
        )
        for (const p of link.probes) {
          const now = probeContext(store, team, link, s, p.user)
          check(p.stamp === now.stamp && Date.now() - p.at < 86400000, '联验已过期或权限变化，请重新实测')
        }
        action = '确认原库联验结果'
        link.confirmed = Date.now()
      }
    }
  }
  save(store, link)
  store.audit(team.id, { by: me.name, at: Date.now(), action, target: '只读原库', detail: link.id })
  return { id: link.id, service: link.service }
}

export function linkViews(store: Store, team: Space, me: Member): PolicyLinkView[] {
  return store.db
    .prepare('SELECT body FROM policyLinks WHERE team=? OR recipient=? ORDER BY rowid DESC')
    .all(team.id, team.id)
    .flatMap((row): PolicyLinkView[] => {
      const link = JSON.parse(String(row.body)) as SourceLink
      const from = link.team === team.id
      const admin = me.role === 'owner'
      const local = team.services.find((s) => s.id === link.service)
      if (!admin && (from || !local || !searchable(libraryGrant(local, me, true).level))) return []
      let state: PolicyLinkView['state'] = link.confirmed ? 'active' : 'pending'
      try {
        sourceOf(store.db, link)
      } catch {
        state = link.revoked ? 'revoked' : 'paused'
      }
      return [
        {
          id: link.id,
          name: link.name,
          rev: link.rev,
          direction: from ? 'outgoing' : 'incoming',
          state,
          service: from ? link.library : link.service,
          record: admin ? link.record : '',
          revokeSeconds: link.revokeSeconds,
          concurrency: link.concurrency,
          availability: link.availability,
          charge: admin ? link.charge : '',
          until: link.until,
          count: link.docs.length,
          tested: link.probes.some((p) => p.user === me.id),
          pair: paired(link),
          probeDoc:
            admin && (from || link.probes.some((p) => p.user === me.id && p.decision !== 'denied'))
              ? link.docs[0]
              : undefined,
          confirmed: link.confirmed,
          probes: link.probes
            .filter((p) => admin || p.user === me.id)
            .map((p) => ({
              name: team.members.find((m) => m.id === p.user)?.name || '联验成员',
              decision: decisionLabel[p.decision],
              at: p.at,
              ms: p.ms,
              v: admin ? p.v : undefined,
              part: admin ? p.part : undefined,
            })),
        },
      ]
    })
}
