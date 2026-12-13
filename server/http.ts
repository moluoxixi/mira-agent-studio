import { traceContext } from './telemetry.ts'
import { permitted } from './access.ts'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Dispatcher } from './dispatch.ts'
import { Jobs } from './jobs.ts'
import { records } from './records.ts'
import { metrics, admit, cost } from './usage.ts'
import { configureEnvironment } from './environments.ts'
import { switchIndex } from './knowledge-index.ts'
import { retrieve, searchLibrary } from './knowledge.ts'
import { importFromSource } from './skills.ts'
import { catalogRows, sourceForInstall } from './catalog.ts'
import { EnterpriseLogin } from './oidc.ts'
import { targets } from './registry.ts'
import { card, rpc, remoteCard } from './a2a.ts'
import { isEditor, liveOf, type Run } from '../shared/types.ts'
import { AppError, allow, check, text, required, canUse, uid, digest } from './core.ts'
import { Runtime } from './runtime.ts'
import type { Sandboxes } from './sandbox.ts'
import type { Store } from './store.ts'
import type { Generate } from './models.ts'
import { discover } from './mcp.ts'

const releaseReport = new URL('../docs/Mira架构联调.html', import.meta.url)
const root = process.env.MIRA_DIST
  ? resolve(process.env.MIRA_DIST)
  : fileURLToPath(new URL('../dist/', import.meta.url))
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
}
async function assets(path: string, res: ServerResponse) {
  const file = path === '/' ? '/index.html' : path
  check(
    /^\/(?:assets\/)?[a-zA-Z0-9._-]+$/.test(file) && Object.hasOwn(types, extname(file)),
    '找不到文件',
    404,
  )
  const data = await readFile(resolve(root, '.' + file)).catch(() => null)
  check(data, '请运行 npm run build 生成前端文件', 404)
  res.writeHead(200, {
    'Content-Type': types[extname(file)],
    'Cache-Control': file.startsWith('/assets/') ? 'public, max-age=86400' : 'no-cache',
  })
  res.end(data)
}
async function json(req: IncomingMessage) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', '需要 JSON 请求', 415)
  const chunks: Buffer[] = []
  let n = 0
  for await (const b of req) {
    n += b.length
    check(n <= 1048576, '请求内容过长', 413)
    chunks.push(b)
  }
  try {
    const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj
  } catch {}
  throw new AppError('请求格式不正确')
}
type Middleware = (req: IncomingMessage, res: ServerResponse) => unknown
export function application(
  store: Store,
  opts: {
    dev?: Middleware
    generate?: Generate
    sandbox?: Sandboxes
    dispatcher?: Dispatcher
    bao?: boolean
    origin?: string
    inviteOnly?: boolean
  } = {},
) {
  // Public hostnames are opt-in. TLS is terminated by a proxy on this machine.
  const origin = opts.origin
  if (origin) {
    const u = new URL(origin)
    check(
      u.protocol === 'https:' && u.origin === origin && !opts.dev,
      'MIRA_ORIGIN 需为 HTTPS 源地址，不带末尾斜线，且仅可用于构建版',
    )
  }
  const inviteOnly = Boolean(origin || opts.inviteOnly)
  const cookieName = origin ? '__Host-mira_session' : 'mira_session'
  const cookieFlags = origin
    ? '; HttpOnly; Path=/; SameSite=Strict; Secure'
    : '; HttpOnly; Path=/api; SameSite=Strict'
  const runtime = new Runtime(store, opts.generate, opts.sandbox)
  const jobs = new Jobs(runtime, opts.dispatcher)
  const sso = new EnterpriseLogin()
  const flowCookie = origin ? '__Host-mira_flow' : 'mira_flow'
  const flowFlags = '; Path=/; HttpOnly; SameSite=Lax' + (origin ? '; Secure' : '')
  let restoring: Promise<void> | undefined
  const restore = () =>
    (restoring ??= opts.sandbox?.restore(store).finally(() => {
      restoring = undefined
    }))
  const cleanup = setInterval(() => {
    runtime.clearExpired()
    store.expireGrants()
    void restore()
  }, 60000)
  cleanup.unref()
  let signins: number[] = []
  const server = createServer(async (req, res) => {
    const reply = (data: unknown, status = 200) => {
      if (res.writableEnded || res.destroyed) return
      const payload = JSON.stringify(data)
      const deliver = (body: string, code: number) => {
        if (res.writableEnded || res.destroyed) return
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(body)
      }
      if (!store.control) return deliver(payload, status)
      return store.control.flush().then(
        () => deliver(payload, status),
        () => {
          if (!res.headersSent) res.removeHeader('Set-Cookie')
          deliver(JSON.stringify({ message: '中心存储不可用，操作未确认。请联系部署管理员。' }), 503)
        },
      )
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    try {
      const host = req.headers.host || ''
      allow(origin ? origin === 'https://' + host : /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host))
      const base = origin || 'http://' + host
      const url = new URL(req.url || '/', base)
      allow(url.origin === base)
      if (/^\/pdf-cmaps\/[\w.-]+\.bcmap$/.test(url.pathname)) {
        const filename = fileURLToPath(
          new URL('../node_modules/pdfjs-dist/cmaps/' + url.pathname.split('/')[2], import.meta.url),
        )
        const body = await readFile(filename).catch(() => null)
        check(body, '字符映射不存在', 404)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'public, max-age=86400',
        })
        return res.end(body)
      }
      if (!url.pathname.startsWith('/api/')) {
        if (opts.dev) {
          opts.dev(req, res)
          return
        }
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        )
        return await assets(url.pathname, res)
      }
      res.setHeader('Cache-Control', 'no-store')
      store.control?.assertOnline()
      const cookie = (key: string) =>
        req.headers.cookie
          ?.split(';')
          .map((s) => s.trim())
          .find((s) => s.startsWith(key + '='))
          ?.slice(key.length + 1) || ''
      const ticket = cookie(cookieName)
      const login = digest(ticket)
      if (req.method === 'GET' && url.pathname.startsWith('/api/architecture/')) {
        const actor = store.session(ticket)
        allow(
          actor && store.registry.operator(actor) && (!inviteOnly || store.account(actor).login),
          '请先在此浏览器以部署管理员身份登录',
        )
        const file = url.pathname.slice('/api/architecture/'.length) || 'index.html'
        const report = file === 'acceptance.html'
        check(report || file === 'index.html' || /^\d{2}-[a-z-]+\.svg$/.test(file), '找不到此文档', 404)
        const resource = report ? releaseReport : new URL('../docs/architecture/' + file, import.meta.url)
        const data = await readFile(resource).catch(() => null)
        check(data, '找不到此文档', 404)
        res.writeHead(200, {
          'Content-Type': types[extname(file)],
          'Content-Security-Policy':
            "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        })
        return res.end(data)
      }
      const sessionHeader = (session: ReturnType<Store['issue']>) =>
        cookieName + '=' + session.token + cookieFlags + '; Max-Age=' + session.age
      if (req.method === 'GET' && url.pathname === '/api/oidc/callback' && sso.enabled) {
        const headers = [flowCookie + '=' + flowFlags + '; Max-Age=0']
        let next = '/'
        try {
          const session = await sso.finish(store, cookie(flowCookie), url)
          store.logout(ticket)
          if (store.control) await store.control.flush()
          headers.push(sessionHeader(session))
        } catch {
          next = '/#login-failed'
        }
        res.writeHead(303, { 'Set-Cookie': headers, Location: next })
        res.end()
        return
      }
      const eventPath = url.pathname.match(/^\/api\/events\/([\w-]+)\/([\w-]+)\/([\w-]+)$/)
      if (eventPath) {
        allow(
          req.method === 'POST' &&
            !req.headers.origin &&
            !req.headers.cookie &&
            !req.headers['sec-fetch-site'] &&
            !url.search,
          '仅接受受信任系统的事件请求',
        )
        const payload = await json(req)
        return reply(
          jobs.staff.event(
            eventPath[1],
            eventPath[2],
            eventPath[3],
            req.headers.authorization || '',
            payload,
          ),
        )
      }
      const discovery = url.pathname.match(/^\/api\/a2a\/([\w-]+)\/([\w-]+)\/\.well-known\/agent-card\.json$/)
      const peerPath = url.pathname.match(/^\/api\/a2a\/([\w-]+)\/([\w-]+)$/)
      const peerResource = req.method === 'GET' ? discovery : req.method === 'POST' ? peerPath : null
      const peer =
        peerResource && req.headers.authorization
          ? await (async () => {
              allow(!ticket && !req.headers.origin, '协作服务请只使用短期凭据')
              return sso.peer(store, req.headers.authorization!, peerResource[1], peerResource[2])
            })()
          : undefined
      if (req.method === 'GET' && discovery) {
        const actor = peer?.user || store.session(ticket)
        allow(actor && (!inviteOnly || store.account(actor).login))
        const { team, me } = store.space(actor, discovery[1])
        return reply(card(team, me, discovery[2], base, cookieName))
      }
      allow(peer || (!origin && !req.headers.origin) || req.headers.origin === (origin || 'http://' + host))
      allow(
        !req.headers['sec-fetch-site'] ||
          ['same-origin', 'none'].includes(req.headers['sec-fetch-site'] as string),
      )
      check(req.method === 'POST', '只支持 POST 请求', 405)
      const input = await json(req)
      let user = peer?.user || store.session(ticket)
      if (inviteOnly && user && !store.account(user).login) user = undefined
      const start = (session: ReturnType<Store['issue']>) => {
        res.setHeader(
          'Set-Cookie',
          cookieName + '=' + session.token + cookieFlags + '; Max-Age=' + session.age,
        )
        user = session.user
      }
      if (url.pathname === '/api/oidc') {
        allow(sso.enabled && inviteOnly && !user)
        const result = await sso.start(base, input.code)
        res.setHeader('Set-Cookie', flowCookie + '=' + result.ticket + flowFlags + '; Max-Age=300')
        return reply({ url: result.url })
      }
      if (url.pathname === '/api/login' || url.pathname === '/api/register') {
        const registration = url.pathname === '/api/register'
        if (registration) allow(!user, '已登录的成员可直接在切换团队菜单中加入团队')
        signins = signins.filter((t) => Date.now() - t < 60000)
        check(signins.length < 12, '登录尝试过多，请一分钟后重试', 429)
        const at = Date.now()
        signins.push(at)
        const session = await (registration ? store.register(input) : store.login(input))
        const index = signins.indexOf(at)
        if (index !== -1) signins.splice(index, 1)
        store.logout(ticket)
        start(session)
      }
      if (url.pathname === '/api/start' && !user) {
        if (inviteOnly) return reply({ gate: 'login', sso: sso.enabled || undefined })
        if (input.signIn === true) return reply({ gate: 'login', local: true })
        start(store.onboard())
      }
      check(user, '会话已失效，请刷新页面', 401)
      if (req.headers['x-mira-user'])
        check(req.headers['x-mira-user'] === user, '浏览器已切换账号，请刷新后继续', 409)
      if (url.pathname === '/api/sync') return reply(store.sync(user, input.team, input.stamp))
      if (['/api/start', '/api/login', '/api/register'].includes(url.pathname)) {
        if (!store.profile(user).teams.length) return reply({ gate: 'join' })
        return reply({ ...store.state(user), inviteOnly })
      }
      if (url.pathname === '/api/state') return reply({ ...store.state(user, input.team), inviteOnly })
      if (url.pathname === '/api/password') {
        start(await store.changePassword(user, input))
        return reply({ ok: true })
      }
      if (url.pathname === '/api/revoke') {
        store.revokeOthers(user, ticket)
        return reply({ ok: true })
      }
      if (url.pathname === '/api/profile') {
        await store.editAccount(user, input)
        return reply({ ok: true })
      }
      if (url.pathname === '/api/logout') {
        store.logout(ticket)
        res.setHeader('Set-Cookie', cookieName + '=' + cookieFlags + '; Max-Age=0')
        return reply({ ok: true })
      }
      if (url.pathname === '/api/records') return reply(records(store, user, input))
      if (url.pathname === '/api/environments') {
        check(opts.sandbox, '未启用隔离服务，不能配置运行环境', 409)
        const result = await configureEnvironment(store, opts.sandbox, user, input, () =>
          allow(store.session(ticket) === user),
        )
        if (store.control) await store.control.flush()
        return reply({ result })
      }
      if (url.pathname === '/api/platform') {
        if (input.op === 'selfcheck') {
          allow(store.registry.operator(user), '仅部署管理员可检查执行环境')
          check(opts.sandbox, '本机文字模式未启用隔离服务。需要启用后重启平台。', 409)
          await restore()
          const evidence = await opts.sandbox.probe()
          allow(store.session(ticket) === user && store.registry.operator(user))
          return reply(evidence)
        }
        const result = store.platform(user, input)
        if (input.op === 'list') {
          if (opts.sandbox) {
            await restore()
            await opts.sandbox.health().catch(() => {})
          }
          if (opts.dispatcher) await opts.dispatcher.ping()
          allow(store.session(ticket) === user && store.registry.operator(user))
          return reply({
            ...result,
            report: existsSync(releaseReport),
            storage: store.control?.info(),
            queue: opts.dispatcher?.info(),
            telemetry: store.telemetry?.info(),
            bao: !!opts.bao,
            sandbox: opts.sandbox?.info() || { mode: 'text', limit: 0, active: 0, online: true },
          })
        }
        return reply(result)
      }
      if (url.pathname === '/api/staff') return reply(jobs.staff.handle(user, input, login))
      if (url.pathname === '/api/jobs') {
        if (input.op === 'list') return reply(jobs.list(user, input))
        if (input.op === 'inspect') return reply(jobs.inspect(user, input))
        if (input.op === 'task') return reply(jobs.task(user, input))
        if (input.op === 'artifact') return reply(jobs.artifact(user, input))
        if (input.op === 'send') return reply(jobs.start(user, input, undefined, login))
        jobs.update(user, input, login)
        return reply({ ok: true })
      }
      const a2a = peerPath
      if (a2a) {
        const { team, me } = store.space(user, a2a[1])
        const controller = new AbortController()
        res.on('close', () => {
          if (!res.writableEnded) controller.abort()
        })
        if (peer && ['SendMessage', 'SendStreamingMessage'].includes(input.method)) {
          const agent = required(team.agents.find((a) => a.id === a2a[2]))
          allow(
            canUse(agent, me) && !liveOf(agent)?.config.links?.length,
            '对外协作入口需绑定可用的独立 Agent',
          )
        }
        const out = await rpc(jobs, team, me, a2a[2], input, controller.signal, peer ? undefined : login, {
          caller: peer?.caller,
          context:
            peer && typeof req.headers.traceparent === 'string'
              ? traceContext(req.headers.traceparent)
              : undefined,
          valid: peer?.valid || (() => allow(store.session(ticket) === me.id, '本次登录已失效')),
          send: async (data) => {
            if (store.control) await store.control.flush()
            if (peer) peer.valid()
            else allow(store.session(ticket) === me.id)
            if (!res.headersSent)
              res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'X-Accel-Buffering': 'no',
              })
            if (!res.write('data: ' + JSON.stringify(data) + '\n\n'))
              await once(res, 'drain', { signal: controller.signal })
          },
        })
        if (!res.headersSent && out) return reply(out)
        if (!res.writableEnded && !res.destroyed) {
          if (out) res.write('data: ' + JSON.stringify(out) + '\n\n')
          res.end()
        }
        return
      }
      if (
        [
          '/api/catalog',
          '/api/metrics',
          '/api/knowledge',
          '/api/cards',
          '/api/connections',
          '/api/import',
        ].includes(url.pathname)
      ) {
        const { team, me } = store.space(user, input.team)
        if (url.pathname === '/api/metrics') return reply(metrics(store, team, me, input))
        if (url.pathname === '/api/cards')
          return reply(
            team.agents
              .filter((a) => canUse(a, me))
              .map((a) => ({
                id: a.id,
                icon: liveOf(a)!.config.icon,
                card: card(team, me, a.id, base, cookieName),
              })),
          )
        if (url.pathname === '/api/catalog') return reply(catalogRows(store, team, me))
        const actor = store.identity(user, team.id, undefined, login)
        const signal = AbortSignal.timeout(20000)
        if (url.pathname === '/api/knowledge') {
          if (input.op === 'switch') {
            const result = await switchIndex(store, user, input, () => allow(store.session(ticket) === user))
            if (store.control) await store.control.flush()
            return reply(result)
          }
          if (input.op === 'read') return reply(store.knowledge.read(team, me, input))
          check(input.op === 'search')
          const service = required(team.services.find((s) => s.id === input.id))
          return reply(
            await searchLibrary(
              store,
              team,
              service,
              actor,
              [me.id],
              text(input.question, 5000),
              signal,
              true,
            ),
          )
        }
        allow(isEditor(me.role))
        if (url.pathname === '/api/import')
          return reply(await importFromSource(store, team, me, input, login))
        allow(permitted(me, input.team, 'connector', 'manage', store.registry.operator(user), team.id))
        if (input.op === 'list')
          return reply({ connections: store.registry.list(team.id), targets: targets() })
        check(input.op === 'test')
        const ep = required(store.registry.get(team.id, text(input.id)), '此连接已停用')
        if (ep.kind === 'skill') {
          const imported = await importFromSource(store, team, me, { source: ep.id, op: 'get' }, login)
          check('skill' in imported && imported.skill)
          return reply({ message: '已读取 ' + imported.skill.slug })
        }
        if (ep.kind === 'ragflow') {
          const items = await retrieve(ep, actor, '资料索引测试', signal)
          return reply({ message: '检索成功，返回 ' + items.length + ' 个片段' })
        }
        if (ep.kind === 'mcp') {
          const s = await discover(team.id, ep.id, ep, actor)
          return reply({ message: '连接正常，发现 ' + s.capabilities.length + ' 项能力' })
        }
        if (ep.kind === 'a2a') {
          const peer = await remoteCard(ep, actor, signal)
          return reply({ message: '已读取 ' + peer.card.name + ' · ' + peer.card.version })
        }
        const model = required(store.providers(team.id).find((m) => m.id === ep.id))
        const run: Run = {
          id: uid(),
          at: Date.now(),
          agent: '模型连接测试',
          agentId: 'probe',
          model: model.name,
          modelId: model.id,
          user,
          by: me.name,
          v: null,
          rev: 0,
          skills: [],
          mcp: [],
          tokens: 0,
          ms: 0,
          status: 'running',
        }
        run.trace = run.id
        admit(store, team, run, model)
        try {
          if (store.control) await store.control.flush()
          const lease = await opts.sandbox?.start(run, signal, runtime.generate, undefined, async () => {
            store.saveRun(team.id, run)
            if (store.control) await store.control.flush()
          })
          const result = await (lease?.generate ?? runtime.generate)({
            model,
            endpoint: ep,
            system: '你是连通性测试助手。',
            history: [],
            text: '仅回复 OK',
            signal,
            emit: () => {},
            usage: (a, b) => {
              run.inputTokens = a
              run.outputTokens = b
              run.cost = cost(model, a, b)
            },
          }).finally(async () => {
            if (lease) check(await lease.close(), '工作区回收未确认', 503)
          })
          run.tokens = result.tokens
          run.status = 'done'
        } catch {
          run.status = 'error'
          run.error = '模型连接测试未通过'
          throw new AppError('模型连接测试未通过，请检查地址、模型名称与授权')
        } finally {
          delete run.reservedTokens
          delete run.reservedCost
          run.ms = Date.now() - run.at
          await store.finishRun(team.id, run)
        }
        return reply({ message: '已收到回复 · ' + run.ms + ' ms' })
      }
      if (url.pathname === '/api/action') {
        const op = text(input.op)
        let found
        let source = input.source
        if (op === 'catalog.install') {
          const { team, me } = store.space(user, input.team)
          source = sourceForInstall(store, team, me, input.id)
        }
        if (op === 'service.add' || op === 'service.sync' || (op === 'catalog.install' && source)) {
          const { me } = store.space(user, input.team)
          allow(me.role === 'owner')
          try {
            found = await discover(
              input.team,
              text(source),
              store.registry.get(input.team, source),
              store.identity(user, input.team, undefined, login),
            )
          } catch (e) {
            if (e instanceof AppError) throw e
            throw new AppError('MCP 连接失败，请确认地址、授权和服务状态')
          }
        }
        return reply({ result: store.execute(user, input, found) })
      }
      if (url.pathname === '/api/run') {
        check(!input.operation || input.confirmed === true, '请核对并确认 MCP 操作及参数')
        const abort = new AbortController()
        res.on('close', () => {
          if (!res.writableEnded) abort.abort()
        })
        await runtime.run(
          user,
          input,
          abort.signal,
          (event) => {
            if (!res.headersSent)
              res.writeHead(200, {
                'Content-Type': 'application/x-ndjson; charset=utf-8',
                'X-Accel-Buffering': 'no',
              })
            res.write(JSON.stringify(event) + '\n')
          },
          () => allow(store.session(ticket) === user, '登录已失效，请重新登录'),
          { login },
        )
        res.end()
        return
      }
      throw new AppError('未找到接口', 404)
    } catch (error) {
      if (res.headersSent) {
        res.end()
        return
      }
      if (error instanceof AppError) reply({ message: error.message }, error.status)
      else reply({ message: '服务暂时不可用，请稍后重试' }, 500)
    }
  })
  server.on('listening', () => {
    store.recoverInterruptedRuns()
    void restore()
    jobs.startWorker()
    if (store.control) void store.control.flush().catch(() => {})
  })
  server.on('close', () => {
    clearInterval(cleanup)
    void jobs.close()
  })
  Object.assign(server, {
    closeWorker: async () => {
      clearInterval(cleanup)
      await jobs.close()
      await restoring
    },
  })
  return server as typeof server & { closeWorker: () => Promise<void> }
}
