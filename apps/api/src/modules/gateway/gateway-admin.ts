import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { allow, check, ids, number, required, text, uid } from '../../domain/core.ts'
import { decideGatewayOrder, seedGatewayOrders } from './gateway-business.ts'
import {
  accessOf,
  assigned,
  corporateLimit,
  day,
  definition,
  definitions,
  gatewayUsage,
  disabledPrincipal,
  gatewayAvailable,
  gatewayEvent,
  gatewayEvents,
  getSpace,
  grantStatus,
  grantSummary,
  ownerValid,
  preview,
  receipts,
  saveReceipt,
  saveSpace,
} from './gateway-data.ts'
import { gatewayTrust, publicBindings } from './gateway-trust.ts'
import { gatewayProbe, gatewayTrial } from './gateway-mcp.ts'
import {
  eligible,
  audiences,
  enterprises,
  gatewayCaps,
  gatewayKinds,
  gatewayPeople,
  gatewayServices,
  gatewayVersions,
  receivers,
  type GatewayApp,
  type GatewayCap,
  type GatewayGrant,
  type GatewayLimit,
  type GatewaySpace,
  type GatewayView,
} from '@mira/domain/gateway'

function choice<T extends object>(options: T, value: unknown): keyof T & string {
  check(typeof value === 'string' && Object.hasOwn(options, value), '请选择已登记的项目')
  return value as keyof T & string
}
function label(value: unknown) {
  const name = text(value, 32)
  check(
    /^[\p{L}\p{N}·（）() -]+$/u.test(name) && !/(?:bearer |api key|secret |token |sk-)/i.test(name),
    '请使用名称，不要填写凭据、地址或业务内容',
  )
  return name
}
function limit(value: GatewayLimit): GatewayLimit {
  check(value && typeof value === 'object', '请填写限额')
  return {
    minute: number(value.minute, 10000),
    concurrent: number(value.concurrent, 100),
    daily: number(value.daily, 1000000),
  }
}
function caps(value: unknown, allowed: GatewayCap[]) {
  const selected = ids(value, 20).map((v) => choice(gatewayCaps, v))
  check(
    selected.every((id) => allowed.includes(id)),
    '所选操作超出申请或身份允许的范围',
  )
  return selected
}
function appOf(s: GatewaySpace, id: string) {
  return required(
    s.apps.find((a) => a.id === id),
    '找不到接入应用',
  )
}
function grantOf(s: GatewaySpace, id: string) {
  return required(
    s.grants.find((g) => g.id === id),
    '找不到接入申请',
  )
}
function mayReview(s: GatewaySpace, m: Member) {
  return m.role === 'owner' || assigned(s, m, 'reviewers')
}
function change(store: Workspace, me: Member, members: Member[], s: GatewaySpace, x: Action) {
  const now = Date.now()
  const trust = gatewayTrust(s.team)
  const manager = () => allow(me.role === 'owner', '仅团队管理员可维护服务与接入策略')
  const reviewer = () => allow(mayReview(s, me), '需要管理员或指定的接入复核人')
  const record = (action: string, g?: GatewayGrant, before?: string, after?: string, app?: GatewayApp) => {
    gatewayEvent(store, s.team, {
      action,
      decision: g?.state === 'denied' ? '拒绝' : '允许',
      by: me.id,
      enterprise: s.enterprise,
      app: g?.app || app?.id,
      grant: g?.id,
      principal: g?.principal,
      receiver: g?.receiver,
      service: g?.service,
      version: g?.version,
      revision: g?.revision,
      before,
      after: after ?? (g ? grantSummary(g) : undefined),
    })
  }
  const revoke = (g: GatewayGrant) => {
    check(['active', 'pending'].includes(g.state), '授权已变更，请刷新后重试', 409)
    const before = grantSummary(g)
    g.state = 'revoked'
    g.revision++
    record('收回授权', g, before)
  }
  switch (x.op) {
    case 'configure': {
      manager()
      const enterprise = trust?.tenant ?? choice(enterprises, x.enterprise)
      check(!s.owner || s.enterprise === enterprise, '企业边界已经固定，其他企业请使用独立团队')
      check(typeof x.enabled === 'boolean', '请选择入口状态')
      check(!x.enabled || gatewayAvailable(), '生产环境禁止启用本机联测，请改用隔离环境')
      const staff = members.filter((m) => !m.digital && m.role !== 'member')
      const owner = required(
        staff.find((m) => m.id === x.owner),
        '请选择仍在团队内的服务负责人',
      )
      const reviewers = ids(x.reviewers || []),
        approvers = ids(x.approvers || [])
      check(
        reviewers.every((id) => staff.some((m) => m.id === id && m.role !== 'editor')) &&
          approvers.every((id) => staff.some((m) => m.id === id)),
        '复核人须为发布人或管理员，业务审批人须为编辑者及以上的真人',
      )
      check(!approvers.includes(me.id), '不能为自己授予业务审批权，请指定独立的审批人')
      const before = [s.enabled, s.owner, ...s.reviewers, '/', ...s.approvers].join(' ')
      if (s.enabled !== x.enabled || s.owner !== owner.id || s.ownerAccess !== accessOf(owner)) {
        s.epoch++
        for (const g of s.grants) {
          delete g.verified
          delete g.verifiedUntil
          delete g.verifiedScope
        }
      }
      Object.assign(s, {
        enterprise,
        department: label(x.department),
        owner: owner.id,
        ownerAccess: accessOf(owner),
        enabled: x.enabled,
        reviewers,
        approvers,
        memberships: Object.fromEntries(
          staff
            .filter((m) => reviewers.includes(m.id) || approvers.includes(m.id))
            .map((m) => [m.id, accessOf(m)]),
        ),
      })
      s.versions[0].at ||= now
      if (!trust) seedGatewayOrders(store, s)
      record(
        '保存服务空间',
        undefined,
        before,
        [s.enabled, s.owner, ...s.reviewers, '/', ...s.approvers].join(' '),
      )
      break
    }
    case 'limit': {
      manager()
      const next = limit(x.limit)
      let old: GatewayLimit, app: GatewayApp | undefined
      if (x.scope === 'enterprise') {
        allow(store.registry.operator(me.id), '企业总额度由部署管理员维护')
        old = corporateLimit(store, s.enterprise)
        corporateLimit(store, s.enterprise, next)
      } else if (x.scope === 'app') {
        app = appOf(s, x.app)
        old = app.limit
        app.limit = next
      } else {
        check(x.scope === 'service')
        const key = choice(gatewayServices, x.service)
        old = s.limits[key]
        s.limits[key] = next
      }
      record(
        '调整限额 · ' +
          (x.scope === 'enterprise'
            ? '企业'
            : app
              ? '应用'
              : gatewayServices[choice(gatewayServices, x.service)]),
        undefined,
        JSON.stringify(old),
        JSON.stringify(next),
        app,
      )
      break
    }
    case 'apply': {
      check(s.owner && ownerValid(members, s.owner, s.ownerAccess), '请先由管理员配置服务空间与负责人')
      const previous = x.replaces ? grantOf(s, x.replaces) : undefined
      if (previous)
        check(previous.state === 'active' || previous.state === 'revoked', '只能为现有授权申请扩权或续期')
      const binding = trust
        ? required(
            publicBindings(trust).find((b) => b.id === x.binding),
            '请选取已登记的企业授权身份',
          )
        : undefined
      let app: GatewayApp
      if (previous || x.app) {
        app = appOf(s, previous?.app || x.app)
        allow(
          app.owner === me.id && accessOf(me) === app.access && !app.disabled,
          '仅在任应用负责人可以申请，请先确认应用状态',
        )
      } else {
        const name = label(x.name),
          audience = binding?.audience ?? choice(audiences, x.audience)
        if (binding)
          check(!s.apps.some((a) => a.client === binding.client), '该企业应用已登记，请从原应用申请')
        check(!s.apps.some((a) => a.name === name), '应用已登记，请选择原应用申请扩权或续期')
        const origin =
          binding?.origin ?? (audience === 'partner' ? choice(enterprises, x.origin) : s.enterprise)
        check(audience !== 'partner' || origin !== s.enterprise, '请选择其他合作企业')
        app = {
          id: uid(),
          client: binding?.client,
          name,
          owner: me.id,
          access: accessOf(me),
          audience,
          origin,
          transport: binding?.transport ?? choice(gatewayKinds, x.transport),
          limit: { minute: 30, concurrent: 3, daily: 500 },
          disabled: false,
        }
        s.apps.push(app)
      }
      const principal = binding ? 'verified' : choice(gatewayPeople, x.principal),
        receiver = binding?.receiver ?? choice(receivers, x.receiver)
      check(binding ? binding.client === app.client : principal !== 'verified', '请选择对应应用的已核验身份')
      const service = binding?.service ?? choice(gatewayServices, x.service)
      allow(!disabledPrincipal(s, principal), '身份已停用，请联系服务负责人核验')
      check(
        binding || (app.audience === 'partner') === (principal === 'supplier'),
        '合作企业须使用已核验的供应商身份，内部身份不能用于合作企业',
      )
      check(binding || principal === 'post' || receiver === 'self', '仅岗位工作可指定进度或结论接收人')
      check(
        !previous ||
          (previous.binding?.id === binding?.id &&
            previous.principal === principal &&
            previous.service === service &&
            previous.receiver === receiver),
        '续期不能改变原身份、服务或接收人',
      )
      check(
        !s.grants.some(
          (g) =>
            g.app === app.id &&
            g.binding?.id === binding?.id &&
            g.service === service &&
            g.principal === principal &&
            g.receiver === receiver &&
            g.id !== previous?.id &&
            (g.state === 'active' ||
              (g.state === 'pending' &&
                g.expires > now &&
                grantStatus(s, g, app, members, now) === '待审批')),
        ),
        '已有相同授权或待审申请，请从原授权申请变更',
      )
      const expires = number(x.expires, now + 365 * day, now + 1)
      const version = s.current
      if (principal === 'shared')
        check(
          Array.isArray(x.requested) && x.requested.every((k: unknown) => k === 'handbook'),
          '共享账号仅可读取公开制度，敏感操作请改用可核验的个人或工号',
        )
      const requested = caps(x.requested, eligible({ principal, receiver, service, version, binding }))
      check(requested.length > 0, '请至少选择一项能力')
      check(
        members.some((m) => !m.digital && m.id !== me.id && mayReview(s, m)),
        '请先邀请另一位成员并指定独立复核人',
      )
      const grant: GatewayGrant = {
        id: uid(),
        binding,
        app: app.id,
        service,
        principal,
        receiver,
        applicant: me.id,
        access: accessOf(me),
        at: now,
        expires,
        version,
        requested,
        listed: [],
        approved: [],
        definitions: definitions(requested, version),
        revision: 1,
        state: 'pending',
        ...(previous ? { replaces: previous.id, previousRevision: previous.revision } : {}),
      }
      s.grants.push(grant)
      record(previous ? '申请变更' : '申请接入', grant, undefined, requested.join(',') + ' / ' + expires)
      break
    }
    case 'review': {
      reviewer()
      const g = grantOf(s, x.id),
        app = appOf(s, g.app)
      allow(me.id !== g.applicant && me.id !== app.owner, '申请人和应用负责人不能自批')
      check(g.state === 'pending' && typeof x.approve === 'boolean', '该申请已处理，请刷新', 409)
      const before = grantSummary(g)
      if (x.approve) {
        check(grantStatus(s, g, app, members, now) === '待审批', '人员、应用或申请已失效，请重新申请')
        check(
          g.version === s.current &&
            JSON.stringify(g.definitions) === JSON.stringify(definitions(g.requested, g.version)),
          '服务或能力定义已更新，请驳回后重新申请',
        )
        const listed = caps(x.listed ?? x.approved, g.requested)
        const approved = caps(x.approved, listed)
        check(listed.length > 0 && listed.every((id) => eligible(g).includes(id)), '请选择可授权的范围')
        check(
          !approved.includes('adjust_price') || approved.includes('receipt_status'),
          '调价须同时批准回执核对',
        )
        if (g.replaces) {
          const old = grantOf(s, g.replaces)
          check(
            old.revision === g.previousRevision && ['active', 'revoked'].includes(old.state),
            '原授权已变更，请重新申请',
          )
          const before = grantSummary(old)
          old.state = 'replaced'
          old.revision++
          record('替换原授权', old, before)
        }
        Object.assign(g, { state: 'active', listed, approved, definitions: definitions(listed, g.version) })
      } else g.state = 'denied'
      g.reviewed = now
      g.reviewer = me.id
      g.revision++
      record(x.approve ? '批准申请' : '驳回申请', g, before)
      break
    }
    case 'batch': {
      reviewer()
      const selected = ids(x.ids)
      check(selected.length && ['keep', 'revoke'].includes(x.action), '请选中待复核的授权')
      for (const id of selected) {
        const g = grantOf(s, id)
        if (x.action === 'revoke') revoke(g)
        else {
          allow(me.id !== g.applicant, '不能复核自己的授权')
          check(grantStatus(s, g, appOf(s, g.app), members, now) === '生效中', '仅能保留仍然有效的授权')
          const before = grantSummary(g)
          g.reviewed = now
          g.reviewer = me.id
          record('复核保留', g, before)
        }
      }
      break
    }
    case 'application': {
      manager()
      const app = appOf(s, x.app)
      check(typeof x.disabled === 'boolean' && app.disabled !== x.disabled, '应用状态已变更，请刷新', 409)
      app.disabled = x.disabled
      if (app.disabled)
        for (const g of s.grants) if (g.app === app.id && ['active', 'pending'].includes(g.state)) revoke(g)
      record(app.disabled ? '停用应用' : '恢复申请资格', undefined, undefined, undefined, app)
      break
    }
    case 'identity': {
      manager()
      const principal = choice(gatewayPeople, x.principal)
      check(
        typeof x.paused === 'boolean' && s.paused.includes(principal) !== x.paused,
        '身份状态已变更，请刷新',
        409,
      )
      if (x.paused) {
        s.paused.push(principal)
        for (const g of s.grants)
          if (disabledPrincipal(s, g.principal) && ['pending', 'active'].includes(g.state)) revoke(g)
      } else s.paused = s.paused.filter((id) => id !== principal)
      record(x.paused ? '停用身份' : '恢复身份申请资格', undefined, undefined, principal)
      break
    }
    case 'publish': {
      manager()
      const version = s.versions.length + 1
      check(
        gatewayVersions.some((v) => v.version === version),
        '没有待发布的新版本',
      )
      const retire = number(x.retire, now + 365 * day, now + 1)
      const affected = [
        ...new Set(s.grants.filter((g) => g.state === 'active' && g.expires > now).map((g) => g.app)),
      ]
      for (const old of s.versions) if (!old.retire) old.retire = retire
      s.versions.push({ version, at: now, retire: 0, affected })
      s.current = version
      record('发布版本', undefined, undefined, 'v' + version + ' / ' + retire)
      for (const app of affected)
        record('迁移通知', undefined, undefined, 'v' + version + ' / ' + retire, appOf(s, app))
      break
    }
    case 'rollback': {
      manager()
      const target = required(s.versions.find((v) => v.version === x.version))
      check(
        target.version !== s.current && (!target.retire || target.retire > now),
        '目标版本已下线或正在使用',
      )
      record('切换默认版本', undefined, String(s.current), String(target.version))
      s.current = target.version
      break
    }
    case 'migrate': {
      const g = grantOf(s, x.id),
        app = appOf(s, g.app)
      allow(
        me.role === 'owner' || (me.id === app.owner && accessOf(me) === app.access),
        '仅管理员或应用负责人可迁移',
      )
      check(
        g.state === 'active' && !app.disabled && g.expires > now && g.version !== s.current,
        '仅可迁移未过期的有效授权',
      )
      const before = grantSummary(g)
      g.version = s.current
      const valid = eligible(g).filter((cap) => g.definitions[cap] === definition(cap, g.version))
      g.verifiedScope = undefined
      g.verified = undefined
      g.verifiedUntil = undefined
      g.listed = g.listed.filter((id) => valid.includes(id))
      g.approved = g.approved.filter((id) => valid.includes(id))
      g.revision++
      record('迁移服务版本', g, before)
      break
    }
    case 'decide': {
      allow(!trust)
      check(typeof x.approve === 'boolean')
      decideGatewayOrder(store, s, me, text(x.id), x.approve)
      break
    }
    default:
      check(false, '不支持此接入操作')
  }
  // Pending writes cannot survive a revocation, membership change or a grant revision.
  for (const item of receipts(store, s.team)) {
    if (item.status !== 'pending') continue
    const grant = grantOf(s, item.grant)
    if (
      item.expires <= now ||
      item.revision !== grant.revision ||
      grantStatus(s, grant, appOf(s, item.app), members, now) !== '生效中'
    ) {
      item.status = 'expired'
      saveReceipt(store, s.team, item)
    }
  }
  saveSpace(store, s)
}
function view(store: Workspace, me: Member, members: Member[], s: GatewaySpace, call?: string): GatewayView {
  const now = Date.now()
  const trust = gatewayTrust(s.team)
  const manage = me.role === 'owner',
    review = mayReview(s, me),
    business = assigned(s, me, 'approvers')
  const source = { ...s }
  if (!review) {
    s.apps = s.apps.filter((a) => a.owner === me.id && a.access === accessOf(me))
    s.grants = s.grants.filter((g) => s.apps.some((a) => a.id === g.app))
    for (const v of s.versions) v.affected = v.affected.filter((id) => s.apps.some((a) => a.id === id))
  }
  const previews = s.grants.map((g) => preview(s, g, appOf(s, g.app), members, now))
  const pending = receipts(store, s.team).flatMap((item) => {
    const { operation, code, from, to, orderRevision, actor, ...safe } = item
    const own = s.apps.some((a) => a.id === item.app)
    if (!own && !business) return []
    const grant = grantOf(source, item.grant),
      app = appOf(source, item.app)
    if (
      item.status === 'pending' &&
      (item.expires <= now ||
        grant.revision !== item.revision ||
        grantStatus(source, grant, app, members, now) !== '生效中')
    )
      safe.status = 'expired'
    const details = business && safe.status === 'pending' && me.id !== app.owner && me.id !== grant.applicant
    if (!own && !details) return []
    return [{ ...safe, ...(details ? { code, from, to } : {}) }]
  })
  const staff = members.filter((m) => !m.digital && m.role !== 'member')
  const visible = new Set([s.owner, ...s.apps.map((a) => a.owner), ...s.grants.map((g) => g.reviewer || '')])
  const reviewers = s.reviewers.filter((id) => staff.some((m) => m.id === id && assigned(s, m, 'reviewers')))
  const approvers = s.approvers.filter((id) => staff.some((m) => m.id === id && assigned(s, m, 'approvers')))
  return {
    usage: {
      enterprise: manage && store.registry.operator(me.id) ? gatewayUsage(store, s.enterprise) : undefined,
      services: review
        ? Object.fromEntries(
            Object.keys(s.limits).map((id) => [id, gatewayUsage(store, s.enterprise, s.team, id)]),
          )
        : {},
      apps: Object.fromEntries(
        s.apps.map((a) => [a.id, gatewayUsage(store, s.enterprise, s.team, undefined, a.id)]),
      ),
    },
    trusted: trust ? publicBindings(trust) : undefined,
    space: {
      ...s,
      memberships: {},
      ownerAccess: '',
      reviewers: manage ? reviewers : [],
      approvers: manage ? approvers : [],
      apps: s.apps.map((a) => ({ ...a, access: '' })),
      grants: s.grants.map((g) => ({ ...g, access: '' })),
    },
    events: review ? gatewayEvents(store, s.team, call) : [],
    previews,
    receipts: pending,
    members: staff
      .filter((m) => manage || visible.has(m.id))
      .map(({ id, name, role }) => ({ id, name, role })),
    manage,
    review,
    business,
    operator: manage && store.registry.operator(me.id),
    enterpriseLimit: corporateLimit(store, s.enterprise),
    checkedAt: now,
    available: gatewayAvailable(),
  }
}
export async function gatewayApi(store: Workspace, user: string, x: Action): Promise<GatewayView> {
  const teamId = text(x.team)
  const actor = () => {
    const { me, team } = store.space(user, teamId)
    allow(!me.digital && me.role !== 'member', '只有本团队的编辑者及以上真人成员可管理接入')
    return { me, members: team.members }
  }
  const { me, members } = actor()
  if (x.op === 'probe' || x.op === 'trial') {
    allow(!gatewayTrust(teamId), '受信模式请用企业授权客户端核验')
    const s = getSpace(store, teamId),
      g = grantOf(s, x.id),
      app = appOf(s, g.app)
    const owner = app.owner === user && app.access === accessOf(me)
    allow(owner || (x.op === 'probe' && mayReview(s, me)), '仅应用负责人可发起本机业务联测')
    const evidence =
      x.op === 'probe'
        ? { probe: await gatewayProbe(store, teamId, g.id) }
        : { trial: await gatewayTrial(store, teamId, g.id, x.name, x.args) }
    const current = actor()
    const latest = getSpace(store, teamId)
    allow(
      accessOf(me) === accessOf(current.me) &&
        (owner || mayReview(latest, current.me)) &&
        grantStatus(latest, grantOf(latest, g.id), appOf(latest, app.id), current.members, Date.now()) ===
          '生效中',
    )
    if (x.op === 'trial') store.touch(teamId)
    return { ...view(store, current.me, current.members, latest), ...evidence }
  }
  if (x.op !== 'list') {
    store.atomic(() => change(store, me, members, getSpace(store, teamId), x))
    store.touch(teamId)
  }
  const s = getSpace(store, teamId)
  const report = view(store, me, members, s, x.call ? text(x.call) : undefined)
  if (x.op === 'list' && x.subject) {
    allow(report.review, '只有接入复核人可以核对企业授权来源')
    const search = text(x.subject, 96)
    const matching = gatewayTrust(teamId)
      ?.bindings.filter((b) => b.subject === search || b.employee === search)
      .map((b) => b.id)
    report.matched = s.grants.filter((g) => g.binding && matching?.includes(g.binding.id)).map((g) => g.id)
  }
  return report
}
