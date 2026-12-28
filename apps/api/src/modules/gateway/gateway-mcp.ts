import { gatewayQueries } from './repository.generated.ts'
import { randomBytes } from 'node:crypto'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { allow, AppError, check, digest, fingerprint, uid } from '@mira/runner/guards'
import {
  capabilityIds,
  gatewayCaps,
  gatewayPath,
  gatewayPeople,
  gatewayServices,
  type GatewayCap,
  type GatewayLimit,
  type GatewayView,
} from '@mira/domain/gateway'
import {
  accessible,
  assertCap,
  authorize,
  corporateLimit,
  day,
  gatewayAvailable,
  gatewayEvent,
  gatewayUsage,
  gatewaySchema,
  gatewayUris,
  getSpace,
  saveSpace,
  skillText,
  skillUri,
  type GatewayContext,
} from './gateway-data.ts'
import { gatewayBusiness, type GatewayArgs } from './gateway-business.ts'
import {
  gatewayTrust,
  namespace,
  trustedBusiness,
  trustRevision,
  verifyTrusted,
  type TrustedProof,
} from './gateway-trust.ts'

type Proof = {
  issuer: string
  path: string
  team: string
  version: number
  grant: string
  identity: string
  expires: number
  edge?: string
}
const issuer = 'mira.local/test-directory'
const tokens = new WeakMap<Workspace, Map<string, Proof>>()
const bearer = () => 'mira_demo_' + randomBytes(32).toString('base64url')
function binding(ctx: GatewayContext) {
  const { space, grant, app } = ctx
  return fingerprint([
    space.team,
    space.enterprise,
    space.epoch,
    app.id,
    app.origin,
    app.transport,
    app.audience,
    grant.id,
    grant.service,
    grant.principal,
    gatewayPeople[grant.principal],
    grant.receiver,
    grant.version,
    grant.approved,
    grant.listed,
    grant.revision,
    grant.expires,
  ])
}

// Server-only fixture issuer. There is deliberately no HTTP route for this function. Short-lived,
// opaque bearer references exist only in this process. The identity comes from an approved binding.
export function issueGatewayDemo(
  store: Workspace,
  team: string,
  grantId: string,
  version?: number,
  seconds = 120,
) {
  allow(!gatewayTrust(team), '受信服务不接受联测授权')
  const current = getSpace(store, team).grants.find((g) => g.id === grantId)
  allow(current, '接入授权不可用')
  const target = version ?? current.version
  const ctx = authorize(store, team, grantId, target)
  check(Number.isInteger(seconds) && seconds > 0 && seconds <= 300, '联测授权有效期为 1 至 300 秒')
  const path = gatewayPath(team, current.service, target)
  let registry = tokens.get(store)
  if (!registry) tokens.set(store, (registry = new Map()))
  for (const [key, record] of registry) if (record.expires <= Date.now()) registry.delete(key)
  check(registry.size < 10000, '本机联测凭证已达上限，请稍后重试', 429)
  const access = bearer(),
    edge = ctx.app.transport === 'gateway' ? bearer() : undefined
  const expires = Math.min(Date.now() + seconds * 1000, current.expires)
  registry.set(digest(access), {
    issuer,
    path,
    team,
    version: target,
    grant: grantId,
    identity: binding(ctx),
    expires,
    ...(edge ? { edge: digest(edge) } : {}),
  })
  const headers: Record<string, string> = { authorization: 'Bearer ' + (edge || access) }
  if (edge) headers['x-upstream-authorization'] = 'Bearer ' + access
  return { path, headers, expires }
}
function authenticate(store: Workspace, path: string, headers: Record<string, unknown>) {
  allow(!gatewayTrust(path.split('/')[3]))
  const parse = (header: unknown) =>
    typeof header === 'string' && /^Bearer mira_demo_[A-Za-z0-9_-]{43}$/.test(header)
      ? digest(header.slice(7))
      : ''
  const edge = parse(headers.authorization),
    upstream = parse(headers['x-upstream-authorization'])
  const proof = tokens.get(store)?.get(upstream || edge)
  check(
    proof &&
      proof.issuer === issuer &&
      proof.path === path &&
      proof.expires > Date.now() &&
      (proof.edge ? proof.edge === edge && upstream : !headers['x-upstream-authorization'] && edge),
    '需要本服务签发的有效联测授权',
    401,
  )
  const ctx = authorize(store, proof.team, proof.grant, proof.version)
  allow(proof.identity === binding(ctx), '身份或授权已变更，请重新核验')
  return { ctx, proof }
}

function reserve(store: Workspace, ctx: GatewayContext, call: string) {
  const { space, grant, app } = ctx
  const now = Date.now(),
    enterprise = namespace(space.enterprise)
  store.atomic(() => {
    gatewayQueries(store.db).removeGatewayCalls({ at: now - day })
    const meter = (label: string, limit: GatewayLimit, team?: string, service?: string, app?: string) => {
      const counts = gatewayUsage(store, space.enterprise, team, service, app)
      check(Number(counts.active) < limit.concurrent, label + '并发已满，请在在途请求结束后重试', 429)
      check(Number(counts.recent) < limit.minute, label + '最近 60 秒调用已达上限，请在窗口释放后重试', 429)
      check(Number(counts.total) < limit.daily, label + '最近 24 小时额度已用尽，请在额度恢复后重试', 429)
    }
    meter('企业', corporateLimit(store, space.enterprise))
    meter('应用', app.limit, space.team, undefined, app.id)
    meter('服务', space.limits[grant.service], space.team, grant.service)
    gatewayQueries(store.db).addGatewayCalls({
      id: call,
      team: space.team,
      enterprise,
      app: app.id,
      service: grant.service,
      at: now,
      untilTime: now + 30000,
    })
  })
}
function finish(store: Workspace, call: string) {
  gatewayQueries(store.db).updateGatewayCallsUntilTimeById({ id: call })
}
function object(v: unknown): v is GatewayArgs {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function argumentsFor(cap: GatewayCap, version: number, value: unknown) {
  const schema = gatewaySchema(cap, version)
  check(
    object(value) &&
      (cap === 'receipt_status'
        ? Object.keys(value).length === 1 &&
          (Object.hasOwn(value, 'operation') || Object.hasOwn(value, 'receipt'))
        : Object.keys(value).length === schema.required.length &&
          schema.required.every((key) => Object.hasOwn(value, key))),
    '请按工具定义填写参数，不可指定执行身份或门店',
  )
  for (const [key, rule] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(value, key)) continue
    const field = value[key]
    if (rule.type === 'integer')
      check(
        Number.isSafeInteger(field) && Number(field) > 0 && Number(field) <= 10000,
        '单件调价须为 1 至 10000 分的整数',
      )
    else
      check(
        typeof field === 'string' &&
          field.length <= 64 &&
          'pattern' in rule &&
          new RegExp(String(rule.pattern)).test(field),
        '请核对编号格式',
      )
  }
  return value
}
function visible(ctx: GatewayContext) {
  return capabilityIds.filter((id) => accessible(ctx, id, true))
}
function toolIndex(ctx: GatewayContext, version: number) {
  return visible(ctx)
    .filter((id) => gatewayCaps[id].kind === '工具')
    .map((id) => ({
      name: id,
      description: gatewayCaps[id].desc,
      inputSchema: gatewaySchema(id, version),
      annotations: { readOnlyHint: id !== 'adjust_price' },
    }))
}
function resourceIndex(ctx: GatewayContext) {
  return visible(ctx).flatMap((id) =>
    id === 'handbook' || id === 'attachment'
      ? [
          {
            name: gatewayCaps[id].name,
            description: gatewayCaps[id].desc,
            uri: gatewayUris[id],
            mimeType: 'text/plain',
          },
        ]
      : [],
  )
}
export const protocols = ['2025-11-25', '2025-06-18', '2025-03-26']
type Packet = { jsonrpc: string; id?: string | number; method: string; params?: GatewayArgs }
function parsePacket(p: unknown): Packet {
  check(
    object(p) &&
      p.jsonrpc === '2.0' &&
      typeof p.method === 'string' &&
      p.method.length <= 80 &&
      (p.id === undefined ||
        Number.isSafeInteger(p.id) ||
        (typeof p.id === 'string' && p.id.length <= 128)) &&
      (p.params === undefined || object(p.params)),
    'MCP 请求格式不正确',
  )
  return p as Packet
}
function catalog(ctx: GatewayContext, version: number, method: string, params: GatewayArgs) {
  const skills = accessible(ctx, 'finance_skill', true)
  switch (method) {
    case 'initialize': {
      check(typeof params.protocolVersion === 'string', '需要提供协议版本')
      const v = ctx.space.versions.find((v) => v.version === version)!
      return {
        protocolVersion: protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0],
        capabilities: {
          tools: {},
          resources: {},
          prompts: {},
          ...(skills ? { extensions: { 'io.modelcontextprotocol/skills': {} } } : {}),
        },
        serverInfo: { name: 'mira-' + ctx.grant.service, version: version + '.0.0' },
        instructions: ctx.receiptOnly
          ? '旧版已下线，仅可核对仍获授权的回执。'
          : gatewayServices[ctx.grant.service] +
            ' · 仅本机联测' +
            (v.retire
              ? ' · 兼容至 ' +
                new Date(v.retire).toISOString() +
                '，请向负责人申请迁移至 v' +
                ctx.space.current
              : ''),
      }
    }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools: toolIndex(ctx, version) }
    case 'resources/list':
      return { resources: resourceIndex(ctx) }
    case 'resources/templates/list':
      return { resourceTemplates: [] }
    case 'prompts/list':
      return {
        prompts: accessible(ctx, 'stock_prompt', true)
          ? [{ name: 'stock_prompt', description: gatewayCaps.stock_prompt.desc, arguments: [] }]
          : [],
      }
    case 'skills/list':
      return {
        resultType: 'complete',
        cacheScope: 'private',
        ttlMs: 0,
        skills: skills
          ? [
              {
                uri: skillUri,
                frontmatter: { name: 'finance-check', description: gatewayCaps.finance_skill.desc },
                resources: [
                  {
                    uri: skillUri,
                    size: Buffer.byteLength(skillText),
                    digest: 'sha256:' + digest(skillText),
                  },
                ],
              },
            ]
          : [],
      }
    default:
      return undefined
  }
}
function target(method: string, params: GatewayArgs) {
  if (method === 'tools/call')
    return capabilityIds.find((id) => id === params.name && gatewayCaps[id].kind === '工具')
  if (method === 'resources/read')
    return (Object.keys(gatewayUris) as (keyof typeof gatewayUris)[]).find(
      (k) => gatewayUris[k] === params.uri,
    )
  return method === 'prompts/get' && params.name === 'stock_prompt' ? 'stock_prompt' : undefined
}
function response(method: string, params: GatewayArgs, result: GatewayArgs) {
  if (method === 'resources/read')
    return {
      contents: [
        {
          uri: params.uri,
          text: result.text,
          mimeType: params.uri === skillUri ? 'text/markdown' : 'text/plain',
        },
      ],
    }
  if (method === 'prompts/get')
    return { messages: [{ role: 'user', content: { type: 'text', text: result.text } }] }
  return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
}
function safeError(error: unknown) {
  return error instanceof AppError ? error : new AppError('联测服务不可用，请检查服务状态后重试', 503)
}
function rpcError(error: AppError, id: unknown, unknown = false) {
  const code = unknown
    ? -32004
    : error.status === 400
      ? -32602
      : error.status === 404
        ? -32601
        : error.status === 429
          ? -32029
          : error.status === 503
            ? -32003
            : -32001
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: {
      code,
      message: unknown ? '业务响应未确认，请按原编号核对回执' : error.message,
      data: {
        kind: unknown
          ? 'unknown'
          : code === -32602
            ? 'invalid'
            : error.status === 503
              ? 'unavailable'
              : error.status === 429
                ? 'limited'
                : 'denied',
        delivery: unknown ? 'unknown' : 'rejected',
      },
    },
  }
}
async function invoke(
  store: Workspace,
  path: string,
  headers: Record<string, unknown>,
  p: Packet,
  send: (data: unknown, status: number, call: string) => void,
) {
  const call = uid(),
    started = Date.now()
  let ctx: GatewayContext | undefined, cap: GatewayCap | undefined
  let reserved = false,
    issued = false
  const team = path.split('/')[3]
  const trust = gatewayTrust(team)
  let proof: TrustedProof | undefined,
    original = ''
  const recheck = () => {
    if (!trust) return authenticate(store, path, headers)
    const current = gatewayTrust(team)
    allow(
      current && trustRevision(current) === trustRevision(trust) && proof && proof.expires > Date.now(),
      '接入配置或授权已失效',
    )
    const version = Number(path.split('/')[5].slice(1))
    const ctx = authorize(store, team, proof.grant, version)
    allow(
      ctx.grant.principal === 'verified' &&
        ctx.grant.binding?.id === proof.binding.id &&
        ctx.space.epoch === proof.epoch &&
        ctx.grant.revision === proof.revision &&
        ctx.app.client === proof.binding.client &&
        ctx.grant.service === proof.binding.service &&
        gatewayPath(team, ctx.grant.service, version) === path &&
        (!original || binding(ctx) === original),
      '应用或业务身份不匹配',
    )
    ctx.scope = proof.scope
    return { ctx, proof: { version } }
  }
  const observe = ({ grant, space }: GatewayContext) => {
    grant.verified = Date.now()
    if (proof) {
      grant.verifiedScope = proof.scope
      grant.verifiedUntil = Math.min(proof.expires, grant.expires)
      store.touch(team)
    }
    saveSpace(store, space)
  }
  // A verified narrower scope is useful evidence even when it denies this
  // particular action. Never infer a grant from an unverified request.
  const checkScope = (current: GatewayContext, action: GatewayCap) => {
    if (proof && !proof.scope.includes(action)) observe(current)
    assertCap(current, action)
  }
  const record = (error?: AppError, unknown = false) => {
    if (!ctx) {
      if (error && getSpace(store, team).enabled)
        gatewayEvent(store, team, {
          action: '核验接入身份',
          decision: '拒绝',
          by: 'unverified',
          call,
          reason: '接入身份、授权或服务目标不可用',
          ms: Date.now() - started,
        })
      return
    }
    const { grant, app, space } = ctx
    gatewayEvent(store, space.team, {
      action: cap ? '调用能力' : '核验目录',
      decision: unknown ? '待核对' : error?.status === 429 ? '限流' : error ? '拒绝' : '允许',
      by:
        grant.binding?.id ||
        (gatewayPeople[grant.principal].purpose === 'sync' ? app.id : gatewayPeople[grant.principal].actor),
      enterprise: space.enterprise,
      app: app.id,
      grant: grant.id,
      service: grant.service,
      principal: grant.principal,
      receiver: grant.receiver,
      version: grant.version,
      revision: grant.revision,
      call,
      capability: cap,
      reason: error?.message,
      ms: Date.now() - started,
    })
  }
  try {
    store.control?.assertOnline()
    if (trust) {
      allow(gatewayAvailable() && getSpace(store, team).enabled, '该服务未启用')
      proof = await verifyTrusted(trust, path, headers)
    }
    const verified = recheck()
    ctx = verified.ctx
    original = binding(ctx)
    const { version } = verified.proof
    if (p.id === undefined) {
      check(p.method.startsWith('notifications/'), '需要提供请求编号')
      return send(undefined, 202, call)
    }
    const params = p.params || {}
    let out: unknown = catalog(ctx, version, p.method, params)
    if (out === undefined) {
      check(['tools/call', 'resources/read', 'prompts/get'].includes(p.method), '不支持此方法', 404)
      cap = target(p.method, params)
      allow(cap, '该操作不在当前授权范围内，请联系应用负责人')
      checkScope(ctx, cap)
      const args = p.method === 'tools/call' ? argumentsFor(cap, version, params.arguments ?? {}) : {}
      if (p.method === 'prompts/get')
        check(
          params.arguments === undefined ||
            (object(params.arguments) && !Object.keys(params.arguments).length),
          '此提示模板不接受参数',
        )
      reserve(store, ctx, call)
      reserved = true
      if (store.control) await store.control.flush()
      const before = recheck().ctx
      assertCap(before, cap)
      issued = cap === 'adjust_price'
      const result =
        trust && proof
          ? await trustedBusiness(trust, proof, cap, args, call, () => assertCap(recheck().ctx, cap!))
          : await gatewayBusiness(store, before, cap, args, call)
      if (trust && proof) {
        const latest = await verifyTrusted(trust, path, headers)
        allow(latest.grant === proof.grant && latest.binding.id === proof.binding.id, '交付授权已撤回')
        proof = latest
      }
      checkScope(recheck().ctx, cap)
      out = response(p.method, params, result)
    }
    const latest = recheck().ctx
    if (reserved) latest.grant.lastUsed = Date.now()
    observe(latest)
    record()
    if (store.control) await store.control.flush()
    const fresh = recheck().ctx
    if (cap) assertCap(fresh, cap)
    send({ jsonrpc: '2.0', id: p.id, result: out }, 200, call)
  } catch (e) {
    const err = safeError(e)
    const unknown = issued && !(e instanceof AppError)
    record(err, unknown)
    if (store.control) await store.control.flush()
    send(rpcError(err, p.id, unknown), !ctx || err.status === 429 ? err.status : 200, call)
  } finally {
    if (reserved) {
      finish(store, call)
      if (store.control) await store.control.flush()
    }
  }
}

export async function gatewayTrial(
  store: Workspace,
  team: string,
  id: string,
  name: unknown,
  args: unknown,
): Promise<NonNullable<GatewayView['trial']>> {
  check(
    typeof name === 'string' && capabilityIds.some((k) => k === name && gatewayCaps[k].kind === '工具'),
    '请选择已批准的联测工具',
  )
  const { headers, path } = issueGatewayDemo(store, team, id)
  let reply: { result?: { structuredContent: GatewayArgs }; error?: { message: string } } = {},
    call = ''
  try {
    await invoke(
      store,
      path,
      headers,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      (data, _status, trace) => {
        reply = data as typeof reply
        call = trace
      },
    )
    const result = reply.result?.structuredContent
    check(result, reply.error?.message || '本次业务联测未完成')
    const names: Record<string, string> = {
      receipt: '回执编号',
      status: '状态',
      stock: '库存',
      code: '商品编号',
      cost: '成本',
      conclusion: '核对结论',
    }
    return {
      call,
      fields: Object.keys(result)
        .map((k) => names[k])
        .filter(Boolean),
      receipt: typeof result.receipt === 'string' ? result.receipt : undefined,
    }
  } finally {
    tokens.get(store)?.delete(digest((headers['x-upstream-authorization'] || headers.authorization).slice(7)))
  }
}
export async function gatewayProbe(
  store: Workspace,
  team: string,
  id: string,
): Promise<NonNullable<GatewayView['probe']>> {
  const { headers, path } = issueGatewayDemo(store, team, id)
  const report: NonNullable<GatewayView['probe']> = { tools: [], resources: [], verified: false, call: '' }
  try {
    for (const method of ['tools/list', 'resources/list']) {
      await invoke(store, path, headers, { jsonrpc: '2.0', id: 1, method }, (data, status, call) => {
        const result = (data as { result?: { tools?: { name: string }[]; resources?: { name: string }[] } })
          .result
        check(result && status === 200, '授权验证未通过，请刷新后重试')
        report.call = call
        if (result.tools) report.tools = result.tools.map((t) => t.name)
        if (result.resources) report.resources = result.resources.map((t) => t.name)
      })
    }
    report.verified = true
    return report
  } finally {
    tokens.get(store)?.delete(digest((headers['x-upstream-authorization'] || headers.authorization).slice(7)))
  }
}

// Stateless Streamable HTTP in JSON mode. The transport has already checked
// the request origin, source, protocol and body size.
export async function gatewayMessage(
  store: Workspace,
  path: string,
  headers: Record<string, unknown>,
  input: unknown,
) {
  const packet = parsePacket(input)
  let result: { body: unknown; status: number; call: string } | undefined
  await invoke(store, path, headers, packet, (body, status, call) => {
    result = { body, status, call }
  })
  check(result, '联测服务不可用', 503)
  return result
}
export function gatewayFailure(error: unknown) {
  const safe = safeError(error)
  return { status: safe.status, body: rpcError(safe, null) }
}
