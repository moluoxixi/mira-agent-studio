import {
  incidentCopies,
  incidentFindings,
  incidentNotices,
  incidentScopes,
  completedCopy,
  type IncidentSummary,
  type IncidentView,
  type IncidentDetail,
  type IncidentDestination,
} from '@mira/domain/incident'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Candidate } from '../inbox/public.ts'
import {
  assigned,
  cases,
  currentOwner,
  destinations,
  handling,
  incidentById,
  reconcileAssignments,
  record,
  reviewer,
  saveFact,
  saveScan,
  scanState,
  scopeOf,
  type Incident,
} from './incident-data.ts'
import { exercise, originalEvent, recount, scanTeam } from './incident-detect.ts'
import { nameOf, pause, restore, safeLabel, targets } from './incident-controls.ts'
import { allow, check, credential, fingerprint, number, required, text } from '../../domain/core.ts'
import { logAccess, auditLog } from '../logs/public.ts'
import { availableForReview } from '../agents/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

export function incidentTodos(store: Store, team: Space, me: Member): Candidate[] {
  if (me.digital || !['owner', 'publisher'].includes(me.role)) return []
  return cases(store, team.id, true)
    .filter(
      (c) => assigned(team, c, me) && (c.stage !== 'review' || !reviewer(team, c) || c.reviewer === me.id),
    )
    .map((c) => ({
      key: 'incident/' + c.id,
      path: 'business/incident/' + c.id,
      revision: c.rev,
      title: c.drill ? '模拟异常处置' : '异常访问待核对',
      at: c.updated,
      category: 'failure',
      action:
        c.stage === 'review' ? '复核处置记录' : c.stage === 'approved' ? '确认恢复范围' : '核对资料去向',
    }))
}
function summary(t: Space, c: Incident): IncidentSummary {
  const { id, rev, rules, stage, drill, at, updated, from, to, totals, pending, paused } = c
  return {
    id,
    rev,
    rules,
    stage,
    drill,
    at,
    updated,
    from,
    to,
    totals,
    pending,
    paused,
    owner: nameOf(t, c.owner),
    reviewer: c.reviewer ? nameOf(t, c.reviewer) : undefined,
  }
}
function detail(store: Store, t: Space, me: Member, c: Incident): IncidentDetail {
  const list = targets(store, t, me, c)
  const access = logAccess(store, t, me)
  const facts = destinations(store, t.id, c.id).map((f): IncidentDestination => {
    const common = {
      id: f.id,
      at: f.at,
      route: f.route,
      type: f.type,
      copy: f.copy,
      count: f.rows || undefined,
      manual: f.manual,
    }
    if (c.drill) return { ...common, fields: ['document'], recipient: '演练接收方 ' + ((f.demo ?? 0) + 1) }
    const e = originalEvent(store, t.id, f.latest)
    if (!e || !access.readable(e)) return { ...common, fields: [], recipient: '受限记录', restricted: true }
    const recipient =
      e.receiver || e.target || e.application || e.service || (f.type === 'download' ? e.actor : undefined)
    const label = list.find((s) => s.key === recipient)?.label
    return {
      ...common,
      fields: e.fields || [],
      recipient:
        label ||
        (recipient
          ? t.members.some((m) => m.id === recipient)
            ? nameOf(t, recipient)
            : '接收方 · ' + fingerprint(recipient).slice(0, 8)
          : '待核实'),
      path: 'logs/' + encodeURIComponent(e.id),
    }
  })
  return {
    ...summary(t, c),
    targets: list,
    destinations: facts,
    controls: c.controls.map(
      (h) =>
        list.find((k) => k.key === h.key && k.kind === h.kind) ?? {
          kind: h.kind,
          key: me.role === 'owner' ? h.key : '',
          label: incidentScopes[h.kind] + ' · 已暂停',
        },
    ),
    history: c.history.map((h) => ({ ...h, by: nameOf(t, h.by) })),
    finding: c.finding,
    notified: c.notified,
    policy: c.policy,
    canReview: c.stage === 'review' && (c.drill ? me.id === c.owner : reviewer(t, c)?.id === me.id),
    needsReviewer: c.stage === 'review' && !c.drill && !reviewer(t, c),
  }
}
function ref(value: unknown) {
  const proof = text(value, 64)
  check(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(proof) &&
      !credential.test(proof) &&
      !/(bearer|secret|token|password|api[_-]?key|^sk-)/i.test(proof),
    '请只填 2 至 64 位的凭据编号，可用字母、数字、点、横线或下划线',
  )
  return proof
}
function update(store: Store, t: Space, me: Member, c: Incident, x: Action, now: number) {
  check(c.rev === x.rev, '处置记录已变化，请刷新后再核对', 409)
  check(c.stage !== 'closed', '此事件已结案', 409)
  const log = (action: Incident['history'][number]['action'], message?: string, proof?: string, by = me.id) =>
    record(store, t.id, c, { action, at: now, by, detail: message, proof })
  if (x.op === 'review') {
    allow(
      c.stage === 'review' && (c.drill ? me.id === c.owner : reviewer(t, c)?.id === me.id),
      '只有当前指定的独立复核人可以处理',
    )
    check(typeof x.approve === 'boolean', '请选择复核结论')
    if (x.approve) c.stage = 'approved'
    else handling(c)
    return log(x.approve ? 'approved' : 'rejected', undefined, ref(x.proof), c.drill ? 'drill' : me.id)
  }
  allow(me.id === c.owner && me.role === 'owner')
  if (x.op === 'claim') {
    check(c.stage === 'new', '请刷新当前状态', 409)
    handling(c)
    return log('claimed')
  }
  if (x.op === 'pause') {
    check(c.stage !== 'new', '请先认领')
    return pause(store, t, me, c, x, now)
  }
  if (x.op === 'restore') return restore(store, t, me, c, x, now, ref(x.proof))
  if (x.op === 'notify') {
    check(['approved', 'restored'].includes(c.stage), '请先完成复核')
    check(Object.hasOwn(incidentNotices, x.notice), '请选择已通知的人员')
    c.notified = true
    return log('notified', incidentNotices[x.notice as keyof typeof incidentNotices], ref(x.proof))
  }
  if (x.op === 'close') {
    check(
      ['approved', 'restored'].includes(c.stage) &&
        !c.controls.length &&
        c.notified &&
        !c.pending &&
        !c.totals.unknown,
      '请完成独立复核、恢复、外部副本跟进和后续通知',
    )
    c.stage = 'closed'
    return log('closed')
  }
  if (x.op === 'copy' || x.op === 'resolve') {
    check(c.stage === 'handling', '请先认领，并在提交复核之前核对去向')
    const f = required(
      destinations(store, t.id, c.id).find((d) => d.id === x.fact),
      '此记录不在当前事件中',
    )
    let label: string
    if (x.op === 'copy') {
      check(
        f.copy && Object.hasOwn(incidentCopies, x.state) && x.state !== 'pending',
        '请核对外部副本处理状态',
      )
      check(!completedCopy(f.copy), '副本已完成跟进')
      f.copy = x.state
      label = incidentCopies[x.state as keyof typeof incidentCopies]
    } else {
      check(f.route === 'unknown' && ['delivered', 'blocked'].includes(x.route), '只能核实未知去向')
      f.route = x.route
      f.manual = true
      if (f.route === 'delivered' && f.type !== 'access') f.copy = 'pending'
      label = f.route === 'delivered' ? '已确认送达' : '已确认阻止'
    }
    saveFact(store, t.id, f, c.id)
    recount(store, t.id, c)
    return log(x.op === 'copy' ? 'copy' : 'resolved', label + ' · ' + f.id.slice(0, 8), ref(x.proof))
  }
  check(x.op === 'submit' && c.stage === 'handling', '请刷新后按当前处置进度操作')
  check(!c.pending && !c.totals.unknown, '请先核实未知去向并跟进已送达的副本')
  check(Object.hasOwn(incidentFindings, x.finding), '请选择处置结论')
  if (c.drill) c.reviewer = 'drill'
  else {
    const other = t.members.find(
      (m) => m.id === x.reviewer && m.id !== me.id && availableForReview(t, m, now),
    )
    check(other, '请先安排另一位在岗的发布人独立复核')
    c.reviewer = other.id
    c.reviewerAccess = scopeOf(other)
  }
  c.finding = x.finding
  c.stage = 'review'
  log('submitted', incidentFindings[c.finding!], ref(x.proof))
}
export function incidentApi(store: Store, user: string, x: Action): IncidentView {
  return store.atomic(() => {
    const { team: t, me } = store.space(user, text(x.team))
    const manage = currentOwner(t)?.id === me.id
    allow(!me.digital && (manage || me.role === 'publisher'))
    const now = Date.now()
    // Process newly arrived receipts before accepting any decision on old evidence.
    if (manage || x.op === 'review') scanTeam(store, t, now)
    else reconcileAssignments(store, t, now)
    let focus: Incident | undefined
    if (x.op === 'settings') {
      allow(manage)
      const state = scanState(store, t.id)
      check(x.rev === state.settings.revision, '规则已变更，请刷新后再试', 409)
      state.settings = {
        revision: x.rev + 1,
        minutes: number(x.minutes, 60),
        bulk: number(x.bulk, 1000000),
        denials: number(x.denials, 1000),
        outbound: number(x.outbound, 10000),
      }
      saveScan(store, t.id, state)
      auditLog(store, t.id, user, {
        action: '策略决定',
        code: 'INCIDENT_SETTINGS',
        policyVersion: state.settings.revision,
        status: 'done',
      })
    } else if (x.op === 'drill') {
      allow(manage)
      focus = exercise(store, t, text(x.nonce, 100, 8), now)
    } else if (x.op !== 'list') {
      const c = incidentById(store, t.id, text(x.id, 128))
      allow(c && assigned(t, c, me), '事项已转交、办结或当前不可见，请返回待办')
      if (x.op !== 'detail') update(store, t, me, c, x, now)
      if (assigned(t, c, me)) focus = c
    }
    if (!['list', 'detail'].includes(x.op)) store.touch(t.id)
    return {
      manage,
      items: cases(store, t.id)
        .filter((c) => assigned(t, c, me))
        .map((c) => summary(t, c)),
      settings: manage ? scanState(store, t.id).settings : undefined,
      reviewers: manage
        ? t.members
            .filter((m) => m.id !== me.id && availableForReview(t, m, now))
            .map((m) => ({ id: m.id, name: safeLabel(m.name, '复核人') }))
        : [],
      detail: focus && detail(store, t, me, focus),
    }
  })
}
