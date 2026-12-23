import { recoveryOperator } from '../recovery/public.ts'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { allow, check, fingerprint, required, text, number, list, uid, AppError } from '../../domain/core.ts'
import type { Endpoint } from '@mira/domain/web'
import type { Connector, EndpointKind } from '@mira/contracts/connections'
import type { AgentDirectory } from '@mira/contracts/agents'
import type { Model } from '@mira/contracts/models'
import type { Source } from '@mira/contracts/mcp'
import type { Action } from '@mira/domain/types'

export type Exchange = (audience: string, signal: AbortSignal) => Promise<string>
export type Identity = {
  user: string
  team: string
  subject?: string
  issuer?: string
  employee?: { code: string; caseId: string }
  authority?: import('@mira/domain/staff').StaffAuthority
  approvedInput?: () => { reviewer: string; inputsSha256: string } | undefined
  invocation?: {
    run: string
    agent: string
    job?: string
    service?: string
    cap?: string
    operation?: string
  }
  trace?: string
  exchange?: Exchange
}
import { safeUrl } from '@mira/runner/guards'
export { safeUrl } from '@mira/runner/guards'
export async function smallJson(res: Response, limit = 2_000_000) {
  check(res.ok && res.body, '上游连接失败（HTTP ' + res.status + '）', 502)
  const chunks: Buffer[] = []
  let size = 0
  for await (const part of res.body as any) {
    size += part.length
    check(size <= limit, '上游应答过长', 502)
    chunks.push(part)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new AppError('上游应答格式不正确', 502)
  }
}
// A route binds an audience to its one approved connector URL. A configured
// route table takes precedence over the compatibility list of audience names.
export function keycloakRoutes() {
  const routes = new Map<string, string>()
  const value = process.env.MIRA_KEYCLOAK_ROUTES
  if (!value) return routes
  check(
    process.env.MIRA_OIDC_ISSUER && process.env.MIRA_OIDC_CLIENT_ID && process.env.MIRA_OIDC_CLIENT_SECRET,
    'Keycloak 换票需要企业登录和机密客户端',
  )
  let data: unknown
  try {
    data = JSON.parse(value)
  } catch {
    throw new AppError('请检查 MIRA_KEYCLOAK_ROUTES 的格式')
  }
  check(data && typeof data === 'object' && !Array.isArray(data), '请按受众和完整连接地址配置 Keycloak 换票')
  for (const [name, url] of Object.entries(data)) {
    check(
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) &&
        name !== process.env.MIRA_OIDC_CLIENT_ID &&
        typeof url === 'string',
      '请检查换票目标',
    )
    routes.set(name, safeUrl(url))
  }
  return routes
}
function brokerRoutes() {
  const routes = new Map<string, string>()
  if (!process.env.MIRA_BROKER_URL || !process.env.MIRA_BROKER_KEY) return routes
  if (process.env.MIRA_BROKER_ROUTES) {
    let data: unknown
    try {
      data = JSON.parse(process.env.MIRA_BROKER_ROUTES)
    } catch {
      throw new AppError('MIRA_BROKER_ROUTES 应为业务系统标识到接入地址的 JSON 对象')
    }
    check(data && typeof data === 'object' && !Array.isArray(data), '身份代理路由格式不正确')
    for (const [name, url] of Object.entries(data)) {
      check(name === text(name, 80) && typeof url === 'string', '请检查身份代理的目标和地址')
      routes.set(name, safeUrl(url))
    }
  } else {
    for (const key of (process.env.MIRA_BROKER_TARGETS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean))
      routes.set(key, '')
  }
  return routes
}
export function targets() {
  const brokers = brokerRoutes(),
    native = keycloakRoutes()
  for (const name of native.keys()) check(!brokers.has(name), '同一受众不能同时使用 Keycloak 换票和独立代理')
  return [...brokers.keys(), ...native.keys()]
}
export function route(target: string, resource?: string, requireExact: boolean | 'gateway' = false) {
  const pinned = keycloakRoutes().get(target) ?? brokerRoutes().get(target)
  allow(pinned !== undefined, '未登记此业务系统')
  const url = resource ? safeUrl(resource) : undefined
  allow(
    !requireExact || !!pinned,
    requireExact === 'gateway'
      ? '通过 ContextForge 访问时需为受众登记完整的网关地址'
      : '通过身份代理换票时需为受众登记完整的接入地址',
  )
  allow(!pinned || pinned === url, '连接地址与身份代理登记的业务系统不匹配')
  return url
}
// Broker responses are never persisted or passed to the frontend, session payload or model.
export async function authorization(
  ep: Partial<Pick<Endpoint, 'key' | 'target' | 'url' | 'team' | 'kind' | 'viaContextForge'>>,
  actor: Identity | undefined,
  signal: AbortSignal,
) {
  // One pinned virtual server per audience. The gateway token cannot replace
  // a missing user grant, including during discovery and after a restart.
  const viaGateway = ep.viaContextForge === true
  if (viaGateway) allow(ep.kind === 'mcp' && ep.target && ep.key && ep.team, '网关授权配置不完整')
  const bearerHeaders = (token: string): Record<string, string> =>
    viaGateway
      ? { Authorization: 'Bearer ' + ep.key, 'X-Upstream-Authorization': 'Bearer ' + token }
      : { Authorization: 'Bearer ' + token }
  let key = ep.key
  if (ep.target) {
    allow(actor && (!ep.team || ep.team === actor.team) && (!ep.key || viaGateway), '该业务系统尚未授权')
    const resource = route(ep.target, ep.url, viaGateway ? 'gateway' : !!ep.url)
    const delegation = actor.authority
    if (actor.employee) allow(delegation, '需要有效的数字员工岗位授权')
    if (delegation) {
      allow(
        delegation.team === actor.team &&
          delegation.until > Date.now() &&
          delegation.jobId === actor.invocation?.job &&
          (delegation.lane === 'personal'
            ? !actor.employee && actor.user === delegation.by
            : actor.employee?.caseId === delegation.caseId &&
              actor.employee.code === delegation.code &&
              actor.user === delegation.employeeId),
        '岗位或委托授权不生效，请重新发起',
      )
      allow(
        !keycloakRoutes().has(ep.target) ||
          (delegation.lane === 'personal' &&
            process.env.MIRA_DELEGATION_URL &&
            process.env.MIRA_DELEGATION_KEY),
        '需要支持岗位和个人委托复核的企业身份代理',
      )
    }
    const binding = delegation
      ? fingerprint([uid(), actor.team, actor.user, resource, ep.target, delegation, actor.invocation])
      : undefined
    if (keycloakRoutes().has(ep.target)) {
      allow(!actor.employee, '此服务需要真人企业登录，请改用已授权的个人委托')
      allow(actor.subject && actor.exchange, '本次企业登录已过期，请重新登录并提交任务')
      const bearer = await actor.exchange(ep.target, signal)
      signal.throwIfAborted()
      if (!delegation) return bearerHeaders(bearer)
      // Direct user token exchange does not certify the employee or task.
      // The issuer independently checks the delegation. The downstream must
      // redeem this opaque reference in addition to validating its own token.
      const approval = await smallJson(
        await fetch(safeUrl(process.env.MIRA_DELEGATION_URL!), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
          headers: {
            Authorization: 'Bearer ' + process.env.MIRA_DELEGATION_KEY,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            actor: actor.user,
            subject: actor.subject,
            issuer: actor.issuer,
            team: actor.team,
            resource,
            target: ep.target,
            binding,
            delegation,
            invocation: actor.invocation,
          }),
        }),
        16384,
      )
      allow(
        approval.allowed === true &&
          approval.binding === binding &&
          approval.actor === actor.user &&
          approval.resource === resource &&
          approval.audience === ep.target &&
          approval.subject === actor.subject &&
          typeof approval.reference === 'string' &&
          /^[A-Za-z0-9_-]{12,256}$/.test(approval.reference) &&
          Number.isSafeInteger(approval.until) &&
          approval.until > Date.now() &&
          approval.until <= Math.min(Date.now() + 300000, delegation.until),
        '委托未获业务系统确认，已停止',
      )
      return { ...bearerHeaders(bearer), 'X-Mira-Delegation': approval.reference }
    }
    if (actor.employee)
      allow(
        process.env.MIRA_BROKER_ALLOW_EMPLOYEES === '1',
        '此业务系统未启用数字员工身份，请联系管理员配置岗位授权或使用个人委托',
      )
    else allow(actor.subject || process.env.MIRA_BROKER_ALLOW_LOCAL === '1', '访问该系统需要企业单点登录')
    const url = safeUrl(process.env.MIRA_BROKER_URL!)
    // Reviewer identity goes only to explicitly enabled, pinned broker targets.
    const approval =
      actor.invocation?.operation &&
      !delegation &&
      !actor.employee &&
      process.env.MIRA_BROKER_APPROVAL_TARGETS?.split(',').some((name) => name.trim() === ep.target) &&
      brokerRoutes().get(ep.target) === resource
        ? actor.approvedInput?.()
        : undefined
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + process.env.MIRA_BROKER_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actor: actor.user,
        employee: actor.employee,
        delegation,
        invocation: approval ? { ...actor.invocation, approval } : actor.invocation,
        binding,
        issuer: actor.issuer,
        subject: actor.subject,
        team: actor.team,
        target: ep.target,
        resource,
        trace: actor.trace,
      }),
    })
    allow(res.ok, '当前身份没有此业务系统的权限，或需要重新登录')
    const grant = await smallJson(res, 32768)
    if (delegation)
      allow(
        grant.allowed === true &&
          grant.binding === binding &&
          grant.actor === actor.user &&
          grant.resource === resource &&
          delegation.until > Date.now() &&
          typeof grant.expires_in === 'number' &&
          Date.now() + grant.expires_in * 1000 <= delegation.until,
        '身份服务未确认岗位或委托范围，已停止',
      )
    allow(
      grant.audience === ep.target &&
        typeof grant.expires_in === 'number' &&
        grant.expires_in > 0 &&
        grant.expires_in <= 300 &&
        typeof grant.access_token === 'string' &&
        grant.access_token.length <= 8192 &&
        /^[\x21-\x7e]+$/.test(grant.access_token),
      '授权系统未签发有效的短期访问凭据',
    )
    key = grant.access_token
  }
  return key ? bearerHeaders(key) : {}
}

function price(x: any) {
  if (x === undefined || x === null || x === '') return undefined
  const v = x
  check(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1_000_000, '请填写正确的模型价格')
  return v
}
const kinds: EndpointKind[] = [
  'responses',
  'chat',
  'mcp',
  'business',
  'ragflow',
  'knowledge-api',
  'a2a',
  'skill',
]

// Only a deployment operator can define network addresses and secrets. Workspace
// administrators select from this registry and never receive the original credentials.
export class Registry {
  private db: DatabaseSync
  private keyFile?: string
  private key?: Buffer
  constructor(db: DatabaseSync, file: string) {
    this.db = db
    if (file !== ':memory:') this.keyFile = resolve(dirname(file), 'connectors.key')
    db.exec(
      'CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,team TEXT,body TEXT,secret TEXT); CREATE INDEX IF NOT EXISTS con_team ON connections(team)',
    )
  }
  private master(create = false) {
    if (!this.key) {
      if (process.env.MIRA_MASTER_KEY) this.key = Buffer.from(process.env.MIRA_MASTER_KEY, 'base64')
      else if (!this.keyFile) this.key = randomBytes(32)
      else {
        if (create && !existsSync(this.keyFile)) {
          check(
            !this.db.prepare("SELECT 1 FROM connections WHERE secret<>'' LIMIT 1").get(),
            '已有加密凭据，请先恢复原连接密钥',
          )
          writeFileSync(this.keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' })
        }
        check(existsSync(this.keyFile), '请恢复连接加密密钥')
        this.key = readFileSync(this.keyFile)
      }
    }
    check(this.key.byteLength === 32, '连接加密密钥应为 32 字节')
    return this.key
  }
  private seal(id: string, s: string) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.master(true), iv)
    cipher.setAAD(Buffer.from(id))
    const data = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
  }
  private open(id: string, s: string) {
    try {
      const bytes = Buffer.from(s, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', this.master(), bytes.subarray(0, 12))
      decipher.setAAD(Buffer.from(id))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      throw new AppError('连接凭据不可用，请管理员检查密钥')
    }
  }
  verifySecrets() {
    for (const r of this.db
      .prepare("SELECT id,secret FROM connections WHERE secret IS NOT NULL AND secret<>''")
      .iterate())
      this.open(String(r.id), String(r.secret))
  }
  operator(user: string) {
    const list = (process.env.MIRA_OPERATORS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (list.length) return list.includes(user)
    const successor = recoveryOperator(this.db)
    if (successor) return successor === user
    return this.db.prepare('SELECT id FROM accounts ORDER BY rowid LIMIT 1').get()?.id === user
  }
  list(team: string) {
    return this.db
      .prepare('SELECT body FROM connections WHERE team=? ORDER BY rowid DESC')
      .all(team)
      .map((r) => JSON.parse(String(r.body)) as Connector)
  }
  get(team: string, id: string): Endpoint | undefined {
    const r = this.db.prepare('SELECT * FROM connections WHERE team=? AND id=?').get(team, id)
    if (!r) return
    const c: Connector = JSON.parse(String(r.body))
    if (!c.enabled || (c.sensitive && !c.target)) return
    return { ...c, key: r.secret ? this.open(id, String(r.secret)) : undefined }
  }
  models(team: string): Model[] {
    return this.list(team)
      .filter((c) => c.kind === 'responses' || c.kind === 'chat')
      .map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.kind as 'responses' | 'chat',
        context: c.context!,
        ready: c.enabled,
        free: c.free,
        inputPrice: c.inputPrice,
        outputPrice: c.outputPrice,
      }))
  }
  sources(team: string): Source[] {
    return this.list(team)
      .filter((c) => c.enabled && ['mcp', 'business', 'ragflow', 'knowledge-api'].includes(c.kind))
      .map((c) => ({
        id: c.id,
        name: c.name,
        at: c.at,
        allowIndexing: c.allowIndexing,
        ...(c.kind === 'business' && c.method
          ? { operation: { path: new URL(c.url).pathname, method: c.method, personal: !!c.target } }
          : {}),
        type: c.kind === 'knowledge-api' ? 'external' : c.kind === 'ragflow' ? 'ragflow' : 'http',
        description: c.description,
      }))
  }
  directory(team: string): AgentDirectory[] {
    return this.list(team)
      .filter((c) => c.enabled && c.kind === 'a2a')
      .map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        external: true,
        v: c.at,
        skills: [],
        icon: 10,
      }))
  }
  change(team: string, x: Action) {
    const prior = x.id ? required(this.list(team).find((c) => c.id === x.id)) : undefined
    if (prior) check(prior.at === x.at, '连接已变化，请刷新', 409)
    const at = Math.max(Date.now(), (prior?.at || 0) + 1)
    if (x.op === 'connector.remove') {
      const found = required(prior)
      this.db.prepare('DELETE FROM connections WHERE id=? AND team=?').run(found.id, team)
      return { action: '移除连接', item: found }
    }
    if (x.op === 'connector.toggle') {
      const item = required(prior)
      if (!item.enabled && item.sensitive)
        allow(item.target, '敏感数据必须按个人或工号授权。请先登记身份代理并新建连接')
      item.enabled = !item.enabled
      item.at = at
      this.db.prepare('UPDATE connections SET body=? WHERE id=?').run(JSON.stringify(item), item.id)
      return { action: item.enabled ? '启用连接' : '停用连接', item }
    }
    check(x.op === 'connector.save')
    const kind: EndpointKind = x.kind
    check(kinds.includes(kind))
    const url = safeUrl(x.url)
    const target = x.target ? text(x.target, 80) : undefined
    const sensitive = kind === 'mcp' && (x.sensitive === true || prior?.sensitive || !!target)
    if (sensitive) allow(target, '敏感数据必须按个人或工号授权。请先登记身份代理并选择身份来源')
    const viaContextForge = x.viaContextForge === true || undefined
    if (viaContextForge) check(kind === 'mcp' && target, '请为 MCP 网关选择个人授权目标')
    if (target) {
      allow(
        ['mcp', 'business', 'ragflow', 'knowledge-api', 'a2a', 'skill'].includes(kind),
        '未登记此业务系统',
      )
      route(target, url, viaContextForge ? 'gateway' : true)
    }
    const id = prior?.id || 'ext-' + uid()
    // An existing credential must never be redirected to a different upstream.
    if (prior)
      check(
        prior.kind === kind &&
          prior.url === url &&
          prior.target === target &&
          prior.viaContextForge === viaContextForge,
        '连接类型、身份和地址固定，请新建连接',
      )
    check(prior || this.list(team).length < 64, '每个团队最多登记 64 个连接')
    const name = text(x.name, 48)
    check(!this.list(team).some((c) => c.name === name && c.id !== id), '已有同名连接')
    const value = x.key ? text(x.key, 8192) : ''
    if (value) check((!target || viaContextForge) && !/[\r\n]/.test(value), '个人授权与固定凭据不可混用')
    if (viaContextForge)
      check(
        value ? /^[\x21-\x7e]+$/.test(value) : prior?.keySet && !x.clearKey,
        '请提供有效的 ContextForge 网关凭据',
      )
    const secret = value
      ? this.seal(id, value)
      : prior && !x.clearKey
        ? (this.db.prepare('SELECT secret FROM connections WHERE id=?').get(id)?.secret as string)
        : ''
    const item: Connector = {
      id,
      name,
      team,
      kind,
      url,
      at,
      enabled: prior?.enabled ?? true,
      keySet: !!secret,
      ...(kind === 'mcp' ? { sensitive: !!sensitive } : {}),
      description: text(x.description || '', 160, 0),
      target,
      viaContextForge,
    }
    if (kind === 'responses' || kind === 'chat') {
      item.model = text(x.model, 120)
      item.context = number(x.context ?? 16384, 2_000_000, 2048)
      item.inputPrice = price(x.inputPrice)
      item.outputPrice = price(x.outputPrice)
      check(
        (item.inputPrice === undefined) === (item.outputPrice === undefined),
        '请同时填写输入和输出单价，未定价请全部留空',
      )
      if (x.free === true) {
        check(!item.inputPrice && !item.outputPrice, '免费模型不能同时设置收费单价')
        item.free = true
        item.inputPrice = 0
        item.outputPrice = 0
      }
      if (prior) check(prior.model === item.model, '请为其他模型新建连接')
    }
    if (kind === 'business') {
      check(x.method === 'GET' || x.method === 'POST', '请明确选择该地址允许的请求方式')
      check(!prior || prior.method === x.method, '不同请求方式请新建连接')
      allow(x.method === 'GET' || !!target, '写入操作必须绑定用户或岗位身份')
      item.method = x.method
      item.sensitive = !!target
    }
    if (kind === 'ragflow') {
      if (x.allowIndexing === true) {
        check(!item.target && !!item.keySet, '托管索引需要独立数据集和固定服务凭据')
        item.allowIndexing = true
      }
      check(Array.isArray(x.datasets) && x.datasets.length === 1, '一个知识库只允许接入一个数据集')
      item.datasets = list(x.datasets, (s) => text(s, 100), 1)
      check(item.datasets.length > 0, '请填写数据集 ID')
      if (prior)
        check(JSON.stringify(prior.datasets) === JSON.stringify(item.datasets), '请为不同数据集新建连接')
    }
    this.db
      .prepare(
        'INSERT INTO connections VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,secret=excluded.secret',
      )
      .run(id, team, JSON.stringify(item), secret || '')
    return { action: prior ? '更新连接' : '登记连接', item }
  }
}
