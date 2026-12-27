import { smallJson } from '../../infrastructure/upstream.ts'
// Opt-in contract for a separate acceptance environment. Trust anchors and subject mappings
// are deployment configuration, never application form fields. No production routes.
import { allow, AppError, check, fingerprint } from '@mira/runner/guards'
import {
  audiences,
  gatewayKinds,
  gatewayOptions,
  gatewayPurposes,
  gatewayServices,
  receivers,
  type GatewayCap,
  type TrustedBinding,
} from '@mira/domain/gateway'

type Subject = TrustedBinding & {
  subject: string
  site: string
  recipient: string
  employee?: string
  task?: string
  rule?: string
  // Explicit deployment mapping to a local employee ID, never a claim from the caller.
  miraStaff?: string
  supplier?: string
}
type Trust = {
  team: string
  tenant: string
  origin: string
  issuer: string
  introspect: string
  exchange: string
  secretEnv: string
  targets: Partial<Record<keyof typeof gatewayServices, string>>
  bindings: Subject[]
}
const invalid = '受信服务配置不完整，已关闭该团队的对外接入'
const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_.-]{1,96}$/.test(v)
export function endpoint(value: string, base = false) {
  const url = new URL(value)
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search &&
    (base ? url.origin === value : url.href === value)
  )
}
export function gatewayAvailable() {
  if (process.env.NODE_ENV === 'production') return false
  const mode = process.env.MIRA_GATEWAY_MODE || 'demo'
  return mode === 'trusted' || (mode === 'demo' && !process.env.MIRA_ORIGIN)
}
export function gatewayTrust(team: string) {
  if (process.env.MIRA_GATEWAY_MODE !== 'trusted') return
  try {
    const list = JSON.parse(process.env.MIRA_GATEWAY_TRUST || '[]') as Trust[]
    const entries = list.filter((c) => c.team === team)
    check(entries.length === 1)
    const c = entries[0]
    check(
      id(c.tenant) &&
        endpoint(c.origin, true) &&
        (!process.env.MIRA_ORIGIN || process.env.MIRA_ORIGIN === c.origin) &&
        endpoint(c.issuer, true) &&
        endpoint(c.introspect) &&
        endpoint(c.exchange) &&
        c.introspect !== c.exchange &&
        new URL(c.introspect).origin === c.issuer &&
        new URL(c.exchange).origin === c.issuer &&
        /^MIRA_GATEWAY_SECRET_[A-Z0-9_]+$/.test(c.secretEnv) &&
        !!process.env[c.secretEnv],
    )
    check(
      Array.isArray(c.bindings) &&
        c.bindings.length > 0 &&
        new Set(c.bindings.map((b) => b.id)).size === c.bindings.length,
    )
    const destinations = Object.values(c.targets)
    check(
      destinations.length > 0 &&
        new Set(destinations).size === destinations.length &&
        destinations.every((url) => endpoint(url) && new URL(url).origin !== c.issuer),
    )
    for (const b of c.bindings) {
      check(
        [b.id, b.client, b.subject, b.origin, b.site, b.recipient].every(id) &&
          typeof b.label === 'string' &&
          /^[\p{L}\p{N}·（）() -]{1,40}$/u.test(b.label),
      )
      check(
        Object.hasOwn(audiences, b.audience) &&
          Object.hasOwn(gatewayKinds, b.transport) &&
          Object.hasOwn(gatewayServices, b.service) &&
          c.targets[b.service] &&
          Object.hasOwn(gatewayPurposes, b.purpose) &&
          b.purpose !== 'public' &&
          Object.hasOwn(receivers, b.receiver),
      )
      check(
        Array.isArray(b.caps) &&
          b.caps.length > 0 &&
          b.caps.every(
            (cap) =>
              gatewayOptions(b.service, 1).includes(cap) &&
              ['lookup_stock', 'lookup_cost', 'lookup_expense'].includes(cap),
          ),
      )
      check(
        c.bindings.every(
          (other) =>
            b.client !== other.client ||
            (b.origin === other.origin && b.audience === other.audience && b.transport === other.transport),
        ),
      )
      if (b.audience === 'partner')
        check(b.origin !== c.tenant && id(b.supplier) && b.caps.every((cap) => cap === 'lookup_stock'))
      else check(b.origin === c.tenant && !b.supplier)
      if (b.purpose === 'sync') check(b.subject === b.client && b.caps.every((cap) => cap === 'lookup_stock'))
      if (b.purpose === 'delegate' || b.purpose === 'position') {
        check(id(b.employee) && id(b.task))
        check(b.purpose === 'position' ? b.subject === b.employee : b.subject !== b.employee)
        if (b.rule !== undefined) check(b.purpose === 'position' && id(b.rule))
      } else check(!b.employee && !b.task && !b.rule)
      if (b.miraStaff !== undefined)
        check(b.purpose === 'position' && b.origin === c.tenant && id(b.rule) && id(b.miraStaff))
      check(
        b.receiver === 'self'
          ? b.recipient === b.subject
          : b.purpose === 'position' && b.caps.every((cap) => cap === 'lookup_cost'),
      )
    }
    return c
  } catch {
    throw new AppError(invalid, 503)
  }
}
export function publicBindings(config: Trust) {
  return config.bindings.map(
    ({
      id,
      client,
      label,
      origin,
      audience,
      transport,
      service,
      purpose,
      receiver,
      caps,
    }): TrustedBinding => ({
      id,
      client,
      label,
      origin,
      audience,
      transport,
      service,
      purpose,
      receiver,
      caps,
    }),
  )
}
export const namespace = (key: string) =>
  process.env.MIRA_GATEWAY_MODE === 'trusted' ? 'trusted:' + key : key
export const trustRevision = (config: Trust) => fingerprint(config)

export async function post(url: string, key: string, input: unknown, signal?: AbortSignal) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4500)]) : AbortSignal.timeout(4500),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    if ([401, 403, 404].includes(response.status)) return { active: false }
    const data = await smallJson(response, 16384)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
    return data as Record<string, unknown>
  } catch {
    throw new AppError('受信服务不可用，请恢复身份服务和业务连接后重试', 503)
  }
}
export function bearer(value: unknown) {
  check(
    typeof value === 'string' &&
      !value.startsWith('Bearer mira_demo_') &&
      /^Bearer [\x21-\x7e]{12,8192}$/.test(value),
    '需要有效的业务授权',
    401,
  )
  return value.slice(7)
}
function subjectClaims(c: Trust, b: Subject) {
  return {
    tenant: c.tenant,
    team: c.team,
    client: b.client,
    origin: b.origin,
    binding: b.id,
    subject: b.subject,
    site: b.site,
    purpose: b.purpose,
    recipient: b.recipient,
    employee: b.employee,
    task: b.task,
    rule: b.rule,
    supplier: b.supplier,
  }
}
export function matches(data: Record<string, unknown>, fields: Record<string, unknown>) {
  return data.active === true && Object.entries(fields).every(([key, value]) => data[key] === value)
}
export function validUntil(exp: unknown) {
  const now = Date.now()
  allow(
    typeof exp === 'number' && Number.isSafeInteger(exp) && exp * 1000 > now && exp * 1000 <= now + 300000,
    '需要未过期的短期业务授权',
  )
  return exp * 1000
}
export async function verifyTrusted(c: Trust, path: string, headers: Record<string, unknown>) {
  const via = 'x-upstream-authorization' in headers
  const token = bearer(via ? headers['x-upstream-authorization'] : headers.authorization)
  const gateway = via ? bearer(headers.authorization) : undefined
  allow(token !== gateway, '网关与业务授权不能混用')
  const audience = c.origin + path
  const data = await post(c.introspect, process.env[c.secretEnv]!, { token, gateway, audience })
  const binding = c.bindings.find((b) => b.id === data.binding)
  check(
    binding &&
      matches(data, { ...subjectClaims(c, binding), issuer: c.issuer, audience }) &&
      (via
        ? binding.transport === 'gateway' && data.gatewayVerified === true
        : binding.transport === 'direct') &&
      typeof data.grant === 'string' &&
      Number.isSafeInteger(data.epoch) &&
      Number.isSafeInteger(data.revision) &&
      Array.isArray(data.scope) &&
      data.scope.every((k) => binding.caps.includes(k)),
    '身份、应用或目标服务未通过核验',
    401,
  )
  const expires = validUntil(data.exp)
  return {
    binding,
    grant: data.grant,
    epoch: Number(data.epoch),
    revision: Number(data.revision),
    scope: data.scope as GatewayCap[],
    expires,
    token,
    gateway,
    audience,
  }
}
export type TrustedProof = Awaited<ReturnType<typeof verifyTrusted>>
export async function trustedBusiness(
  c: Trust,
  proof: TrustedProof,
  cap: GatewayCap,
  args: Record<string, unknown>,
  call: string,
  recheck: () => void,
) {
  const { binding: b, grant, token, gateway } = proof
  const audience = c.targets[b.service]!
  allow(proof.scope.includes(cap) && b.caps.includes(cap) && audience && proof.expires > Date.now())
  const request = {
    call,
    grant,
    epoch: proof.epoch,
    revision: proof.revision,
    action: cap,
    requestHash: fingerprint([cap, args]),
    audience,
  }
  const data = await post(c.exchange, process.env[c.secretEnv]!, {
    token,
    gateway,
    from: proof.audience,
    ...request,
  })
  const claims = { ...subjectClaims(c, b), ...request }
  allow(
    matches(data, { ...claims, issuer: c.issuer }) &&
      Array.isArray(data.scope) &&
      data.scope.length === 1 &&
      data.scope[0] === cap &&
      typeof data.access_token === 'string' &&
      /^[\x21-\x7e]{12,8192}$/.test(data.access_token) &&
      data.access_token !== token &&
      data.access_token !== gateway &&
      data.access_token !== process.env[c.secretEnv],
    '下游换票未获授权，已停止本次操作',
  )
  const expires = validUntil(data.exp)
  allow(expires <= proof.expires, '下游凭证超过本次授权期限')
  recheck()
  const response = await post(audience, data.access_token, { ...request, arguments: args })
  allow(expires > Date.now() && matches(response, claims), '业务端未批准或无法核实本次操作')
  const result = response.result
  check(result && typeof result === 'object' && !Array.isArray(result), '业务端返回格式不正确', 503)
  const row = result as Record<string, unknown>
  const code = args.code ?? args.sku
  // Only short enumerated values and integer quantities/prices may leave this adapter.
  if (cap !== 'lookup_expense') allow(row.code === code, '业务记录不匹配')
  const status = () => {
    allow(
      typeof row.status === 'string' &&
        ['待处理', '处理中', '已核对', '已完成', '已签收', '已入库', '备货中', '已拒绝'].includes(row.status),
      '无法核实业务状态',
    )
    return row.status
  }
  if (cap === 'lookup_expense' || b.receiver === 'progress') return { status: status() }
  if (cap === 'lookup_stock') {
    if (b.audience === 'partner') return { code, status: status() }
    allow(Number.isSafeInteger(row.stock), '无法核实库存')
    return { code, status: status(), stock: row.stock }
  }
  allow(
    cap === 'lookup_cost' &&
      typeof row.conclusion === 'string' &&
      ['符合核价标准', '需复核'].includes(row.conclusion),
    '无法核实业务结论',
  )
  if (b.receiver === 'conclusion') return { conclusion: row.conclusion }
  allow(Number.isSafeInteger(row.cost) && Number(row.cost) >= 0, '无法核实成本')
  return { code, cost: row.cost, conclusion: row.conclusion }
}
