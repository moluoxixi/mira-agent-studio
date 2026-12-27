import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { AppError, allow, check, digest, fingerprint } from '@mira/runner/guards'
import { parseStrict } from './providers/strict-json.ts'
import { EnterpriseLibrary } from './enterprise-library.ts'
import type { State } from '@mira/domain/types'

type Account = { user: string; tokenEnv: string }
type Mapping = {
  workspace: string
  tenant: string
  label: string
  team: string
  members: Account[]
  libraries?: Record<string, string>
}
type Configuration = { version: 1; backend: 'java' | 'nest'; port: number; teams: Mapping[] }
type Session = {
  tenant: string
  team: string
  actor: string
  backend: string
  admin: boolean
  read: boolean
}
type Data = Record<string, unknown>
type Right = 'member' | 'admin' | 'read'

// Never forward a URL, credential, backend or scope supplied by the browser.
// Node operations are intentionally absent from this list.
const routes = new Map<string, Right>()
for (const [area, operations, right] of [
  ['knowledge', 'status', 'member'],
  ['knowledge', 'catalog probe bind disable repair', 'admin'],
  ['knowledge', 'search citation documents chunks', 'read'],
  ['directory', 'status preview departure stop apply', 'admin'],
] as const) {
  for (const name of operations.split(' ')) routes.set(area + '/' + name, right)
}
routes.set('session', 'member')

const unavailable = '企业服务暂不可用，请联系管理员检查部署和授权。'
const wrongScope = '工作空间授权已变化，请刷新页面后重新确认。'
const messages: Record<string, string> = {
  INVALID_REQUEST: '请检查提交内容后重试。',
  UNAUTHENTICATED: '企业账号授权已失效，请联系管理员更新。',
  FORBIDDEN: '没有这项权限，请联系企业管理员。',
  NOT_VISIBLE: '内容已失效或不在你的访问范围内。',
  SOURCE_LOCKED: '企业已绑定知识库，只能维护原有来源。',
  SCOPE_CONFLICT: '此知识库的读取范围已被占用，请联系管理员核对。',
  SOURCE_MISMATCH: '知识库返回的来源与授权范围不符，已停止交付结果。',
  SUBMISSION_CONFLICT: '已有同编号的提交，请刷新并核对记录。',
  RECONFIRM_REQUIRED: '版本或权限已变更，请刷新并重新确认。',
  DIRECTORY_CONFLICT: '组织快照存在冲突，请检查来源和同步序号。',
  UPSTREAM_INVALID: '知识库返回的数据不完整，请检查产品版本或接口。',
  UPSTREAM_TIMEOUT: '知识库响应超时，请稍后重试。',
  RATE_LIMITED: '请求过于频繁，请稍后重试。',
  CAPABILITY_UNAVAILABLE: '所需服务未就绪，请检查接入配置、授权和服务状态。',
}

function load(file: string) {
  try {
    const c = parseStrict(
      new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)),
    ) as Configuration
    check(c.version === 1 && (c.backend === 'java' || c.backend === 'nest'))
    check(Number.isInteger(c.port) && c.port > 0 && c.port <= 65535 && Array.isArray(c.teams))
    const workspaces = new Set<string>(),
      scopes = new Set<string>(),
      credentials = new Set<string>()
    for (const row of c.teams) {
      check(/^[a-z0-9_-]{1,64}$/.test(row.tenant) && /^[a-z0-9_-]{1,64}$/.test(row.team))
      check(typeof row.tenant === 'string' && typeof row.team === 'string')
      check(typeof row.label === 'string' && !!row.label.trim() && row.label.length <= 80)
      const key = row.tenant + '/' + row.team
      check(typeof row.workspace === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(row.workspace))
      check(!workspaces.has(row.workspace) && !scopes.has(key) && Array.isArray(row.members))
      if (row.libraries !== undefined) {
        check(row.libraries && typeof row.libraries === 'object' && !Array.isArray(row.libraries))
        for (const [id, title] of Object.entries(row.libraries))
          check(
            /^[a-zA-Z0-9_-]{1,96}$/.test(id) &&
              typeof title === 'string' &&
              !!title.trim() &&
              title.length <= 96,
          )
      }
      workspaces.add(row.workspace)
      scopes.add(key)
      const members = new Set<string>()
      for (const { user, tokenEnv } of row.members) {
        check(typeof user === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(user) && !members.has(user))
        check(typeof tokenEnv === 'string' && /^[A-Z][A-Z0-9_]{0,95}$/.test(tokenEnv))
        const token = process.env[tokenEnv]
        check(token && /^[!-~]{32,}$/.test(token) && !credentials.has(token))
        credentials.add(token)
        members.add(user)
      }
    }
    return c
  } catch {
    throw new AppError('无法核对企业与工作空间的映射，请检查 MIRA_STUDIO_PLATFORM。', 503)
  }
}

export class EnterprisePlatform {
  static configured() {
    const path = process.env.MIRA_STUDIO_PLATFORM
    if (path === undefined) return
    check(isAbsolute(path), 'MIRA_STUDIO_PLATFORM 需要指定配置文件绝对路径。')
    return new EnterprisePlatform(path)
  }
  readonly library = new EnterpriseLibrary()
  readonly cookieSuffix: string
  private readonly target: string
  private readonly file: string
  private constructor(file: string) {
    this.file = file
    const cfg = load(file)
    this.target = cfg.backend + '/' + cfg.port
    // Session cookies are shared across ports on a single host.
    this.cookieSuffix = digest(file + '/' + this.target).slice(0, 16)
  }

  private mapping(workspace: string, user: string) {
    const cfg = load(this.file)
    check(cfg.backend + '/' + cfg.port === this.target, unavailable, 503)
    const row = cfg.teams.find((r) => r.workspace === workspace)
    const member = row?.members.find((m) => m.user === user)
    if (!member || !row) return
    const token = process.env[member.tokenEnv]!
    const { label, tenant, team } = row
    return {
      label,
      tenant,
      team,
      user,
      token,
      libraries: row.libraries,
      backend: cfg.backend,
      port: cfg.port,
      scope: fingerprint([this.cookieSuffix, workspace, tenant, team, user, member.tokenEnv]),
    }
  }
  view(workspace: string, user: string): NonNullable<State['enterprise']> {
    const mapping = this.mapping(workspace, user)
    if (!mapping) return { enabled: false }
    return { enabled: true, label: mapping.label, scope: mapping.scope }
  }
  service(workspace: string, user: string) {
    return this.library.service(workspace, user, (id) => this.mapping(workspace, id)?.scope)
  }
  async prepare(workspace: string, user: string, signal: AbortSignal) {
    const m = this.mapping(workspace, user)
    if (!m) {
      this.library.clear(workspace, user)
      return true
    }
    try {
      const status = await this.call(
        workspace,
        user,
        m.scope,
        'knowledge/status',
        {},
        AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        () => false,
      )
      signal.throwIfAborted()
      this.library.grant(workspace, m.scope, user, m.tenant, status)
      return true
    } catch (e) {
      // An unavailable knowledge service must hide protected history and tools
      // while leaving account recovery and non-knowledge actions usable.
      this.library.clear(workspace, user)
      return e instanceof AppError && e.status === 403
    }
  }

  async call(
    workspace: string,
    user: string,
    scope: string,
    route: string,
    body: Data,
    signal: AbortSignal,
    checkCurrent: () => boolean,
    dispatch?: () => void,
  ) {
    const right = routes.get(route)
    check(right, '未开放此操作。', 404)
    const grant = this.mapping(workspace, user)
    allow(grant, '当前账号尚未获得该企业的访问权限。')
    check(scope === grant.scope, wrongScope, 409)
    const current = () => {
      const owner = checkCurrent()
      const fresh = this.mapping(workspace, user)
      check(grant.scope === fresh?.scope && grant.token === fresh.token, wrongScope, 409)
      if (right === 'admin') allow(owner)
      return owner
    }
    current()
    const stop = AbortSignal.any([signal, AbortSignal.timeout(35000)])
    async function send(path: string, payload: Data) {
      const raw = JSON.stringify(payload)
      check(Buffer.byteLength(raw) <= 32768, '提交内容过长，请缩短后重试。', 413)
      try {
        const response = await fetch('http://127.0.0.1:' + grant!.port + '/api/v1/' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + grant!.token },
          body: raw,
          signal: stop,
          redirect: 'error',
          cache: 'no-store',
        })
        const value = (await response.json()) as Data
        if (!response.ok) {
          const code = String(value?.code)
          throw new AppError(
            Object.hasOwn(messages, code) ? messages[code] : unavailable,
            response.status === 401 ? 403 : response.status,
          )
        }
        check(value && typeof value === 'object' && !Array.isArray(value), unavailable, 503)
        return value
      } catch (err) {
        if (err instanceof AppError) throw err
        throw new AppError(unavailable, 503)
      }
    }
    const session = (await send('session', {})) as Session
    const admin = current() && session.admin
    allow(
      session.tenant === grant.tenant &&
        session.team === grant.team &&
        session.actor === user &&
        session.backend === grant.backend &&
        typeof session.read === 'boolean' &&
        typeof session.admin === 'boolean',
      wrongScope,
    )
    if (right === 'admin') allow(admin)
    if (right === 'read') allow(session.read)
    if (route === 'session') return { admin, read: session.read }
    if (route === 'knowledge/bind' || route === 'knowledge/repair')
      check(
        typeof body.confirmation === 'string' && /^[a-f0-9]{64}$/.test(body.confirmation),
        '请先验证连接并核对来源。',
      )
    if (route === 'knowledge/search')
      check(Number.isSafeInteger(body.expectedRevision), '请刷新知识库状态后重试。')
    dispatch?.()
    const value = await send(route, body)
    current()
    const titles = grant.libraries
    function name(row: Data) {
      if (titles && typeof row.sourceId === 'string' && Object.hasOwn(titles, row.sourceId))
        row.title = titles[row.sourceId]
    }
    if (route === 'knowledge/status') {
      name(value)
      if (!session.read) value.canSearch = false
    }
    if (route === 'knowledge/catalog' && Array.isArray(value.sources)) value.sources.forEach(name)
    return value
  }
}
