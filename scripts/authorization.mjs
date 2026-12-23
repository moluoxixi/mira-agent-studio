// Provision private loopback instances for operator acceptance. Services can also
// be started individually with their documented configuration file.
import { createHash, randomBytes, generateKeyPairSync } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync, mkdirSync, existsSync, lstatSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

process.umask(0o077)
const root = fileURLToPath(new URL('../', import.meta.url))
const parent = resolve(process.env.MIRA_ACCESS_HOME || join(root, '.data', 'authorization'))
const inventory = resolve(process.env.MIRA_INVENTORY_ROOT || join(root, '..', 'mira-inventory'))
const key = () => randomBytes(32).toString('base64url')
const password = () => randomBytes(16).toString('base64url')
const [arg, selection, ...extra] = process.argv.slice(2)
const profiles = ['nest', 'java']
const modes = ['java', 'nest', 'services', 'java-only', 'nest-only']
if (
  extra.length ||
  !['init', ...modes].includes(arg) ||
  (selection && (!profiles.includes(selection) || !['init', 'services'].includes(arg)))
) {
  throw Error('请选择 init [java|nest]、java、nest、services [java|nest]、java-only 或 nest-only')
}
const selected =
  arg === 'init' && !selection ? profiles : [selection || (arg.startsWith('java') ? 'java' : 'nest')]
const stockProfile = process.env.MIRA_STOCK_PROFILE ?? 'standard'
if (arg === 'init') {
  if (!['standard', 'dpop', 'rotation', 'assigned'].includes(stockProfile)) throw Error('未知仓储授权配置')
  const base = Number(process.env.MIRA_AUTH_PORT || 58140)
  for (const profile of selected) {
    const port = base + (profile === 'java' ? 10 : 0)
    if (!Number.isInteger(port) || port < 1024 || port > 65530)
      throw Error('请选择有效的连续端口，每套安装需要 5 个。Java 起始端口额外加 10。')
    if (existsSync(join(parent, profile)))
      throw Error('拒绝覆盖已有安装 ' + profile + '。请直接启动或指定新的 MIRA_ACCESS_HOME。')
  }
}
for (const profile of selected) await installation(profile)
async function installation(profile) {
  const home = join(parent, profile)
  const file = (name) => join(home, name + '.json')
  const put = (name, data) =>
    writeFileSync(file(name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  const get = (name) => JSON.parse(readFileSync(file(name), 'utf8'))
  const checkHome = () => {
    const info = lstatSync(home)
    if (!info.isDirectory() || info.mode & 0o077) throw Error('授权数据目录须为私有目录')
  }
  const allowed = ['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel']
  async function init() {
    const port = Number(process.env.MIRA_AUTH_PORT || 58140) + (profile === 'java' ? 10 : 0)
    const at = (n) => 'http://127.0.0.1:' + (port + n)
    const origin = at(0),
      issuer = at(1),
      gateway = at(2),
      warehouse = at(3),
      portal = at(4)
    const { passwordHash } = await import(pathToFileURL(join(inventory, 'src/password.ts')))
    const { initialize } = await import('../services/identity/src/main.ts')
    const { initializeGateway } = await import('../services/gateway/src/main.ts')
    if (existsSync(home)) throw Error('目录已存在，拒绝覆盖。请使用原目录启动或指定新的 MIRA_ACCESS_HOME。')
    mkdirSync(parent, { mode: 0o700, recursive: true })
    mkdirSync(home, { mode: 0o700 })
    checkHome()
    const directory = (name) => {
      const d = join(home, name)
      mkdirSync(d, { mode: 0o700 })
      return d
    }
    const witness = directory('witness')
    const tenant = 'qinghe',
      team = 'sales',
      teamName = '门店运营',
      clientId = 'workbench',
      secret = key(),
      gatewayKey = key(),
      callbackKey = key()
    const scheduler =
      stockProfile === 'assigned'
        ? { id: 'roster', key: key(), assignments: ['count', 'assisted'] }
        : undefined
    const actors = ['operator', 'reviewer']
    const members = scheduler ? [...actors, 'counter'] : actors
    const subjects = members.map((actor) => ({ sub: actor, actor }))
    const identity = directory('identity')
    const signer = generateKeyPairSync('ed25519'),
      intent = generateKeyPairSync('ed25519')
    const spki = (k) => k.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const signing = (k) => k.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const mcp = gateway + '/mcp',
      resource = warehouse + '/api/v2'
    const service = (id) => ({ id, secret: key() })
    const downstream = service('gateway'),
      login = service('authorize'),
      screen = service('screenW'),
      reconciler = service('audit')
    const w = service('warehouse'),
      display = service('screen')
    let dpop
    if (stockProfile === 'dpop') {
      const { calculateJwkThumbprint } = await import('jose')
      const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      dpop = {
        privateKey: signing(kp),
        jkt: await calculateJwkThumbprint(kp.publicKey.export({ format: 'jwk' })),
      }
    }
    const clients = [
      {
        id: clientId,
        secret,
        name: 'Mira 工作台',
        redirect: origin + '/api/oidc/callback',
        logout: origin + '/api/backchannel/logout',
        scopes: ['openid'],
      },
      {
        id: 'portal',
        name: '采购门户',
        redirect: portal + '/callback',
        resource: mcp,
        scopes: ['mcp.read', 'mcp.write'],
      },
      { ...display, name: '货架看板', machine: true, resource: mcp, scopes: ['mcp.read'] },
      {
        ...downstream,
        ...(stockProfile === 'rotation' ? { refresh: true } : {}),
        ...(dpop ? { dpopJkt: dpop.jkt } : {}),
        name: '青禾仓储授权',
        inspect: [mcp, resource],
        resource,
        redirect: gateway + '/oauth/callback',
        scopes: allowed,
      },
      { ...login, name: '应用授权确认', redirect: gateway + '/identity/callback', scopes: ['openid'] },
      { ...w, name: '青禾仓储', inspect: [resource], scopes: [] },
      { ...screen, name: '看板只读', machine: true, resource, scopes: ['stock.read'] },
      { ...reconciler, name: '核对原单', machine: true, resource, scopes: ['stock.receipt'] },
    ]
    let remoteStock
    if (process.env.MIRA_REMOTE_STOCK_MCP === '1') {
      const remote = at(5),
        caller = service('stockToolCaller'),
        inspector = service('stockTool'),
        callbackKey = key()
      const target = remote + '/mcp'
      clients.push(
        { ...caller, name: '受管库存调用', resource: target, scopes: ['mcp.read'], machine: true },
        { ...inspector, name: '受管库存工具', inspect: [target], scopes: [] },
      )
      clients.find((c) => c.id === downstream.id).inspect.push(target)
      remoteStock = { origin: remote, caller, service: inspector.id, callbackKey }
      put('stock-mcp', {
        origin: remote,
        caller: caller.id,
        issuer,
        tenant,
        gateway,
        service: inspector,
        callbackKey,
      })
    }
    const eventsKey = key(),
      receiptKey = key()
    const events = [
      { client: downstream.id, target: gateway + '/gateway/v1/authority/events', key: eventsKey, all: true },
      {
        client: clientId,
        target: origin + '/api/enterprise/events',
        key: createHash('sha256')
          .update('events:' + secret)
          .digest('base64url'),
      },
    ]
    // Registration only. Each user must grant a specific client, target and
    // action separately. Signing into the workbench never grants a delegation.
    const adapters = dpop ? [] : ['existing', 'exchange', 'enterprise']
    const custody = adapters.flatMap((adapter) =>
      [clientId, 'portal'].flatMap((application) =>
        allowed
          .filter((scope) => !(remoteStock && scope === 'stock.read' && application === clientId))
          .map((scope) => ({
            id: [application, adapter, scope.split('.')[1]].join('-'),
            adapter,
            application,
            scope,
            resource,
            subject: 'operator',
            client: downstream.id,
            mode: application === clientId ? 'user' : 'portal',
            chain:
              application === clientId
                ? createHash('sha256')
                    .update(JSON.stringify([team, 'workbench']))
                    .digest('base64url')
                : application,
          })),
      ),
    )
    if (scheduler) {
      const until = Math.floor(Date.now() / 1000) + 7 * 86400
      for (const id of scheduler.assignments) {
        const person = id === 'assisted'
        custody.push({
          id,
          adapter: 'enterprise',
          application: clientId,
          client: downstream.id,
          subject: person ? 'operator' : 'counter',
          mode: person ? 'delegated' : 'position',
          scope: 'stock.read',
          resource,
          chain: createHash('sha256')
            .update(JSON.stringify([team, id]))
            .digest('base64url'),
          duty: { team, position: 'counter', sku: 'MILK-01', until, ...(person ? { parent: 'count' } : {}) },
        })
      }
    }
    const cfg = {
      issuer,
      tenant,
      clients,
      events,
      custody,
      key: key(),
      cookie: key(),
      folder: identity,
      guard: join(witness, 'identity.sqlite'),
    }
    const accounts = actors.map((id, i) => ({
      id,
      name: i ? '林然' : '陈敏',
      password: password(),
      clients: ['workbench', 'authorize', 'portal', 'gateway'],
      actions: [
        ...(i ? ['platform.approve'] : allowed),
        'gateway.admin',
        'platform.edit',
        'platform.read',
        'platform.run',
      ],
    }))
    accounts.push({
      id: 'admin',
      name: '权限管理员',
      password: password(),
      actions: ['iam.admin'],
      clients: [],
    })
    if (scheduler)
      accounts.push({
        id: 'counter',
        name: '库存盘点岗',
        password: key(),
        clients: [clientId, downstream.id],
        actions: ['stock.read'],
      })
    await initialize(cfg, accounts)
    put('identity', cfg)
    const gc = {
      eventsKey,
      receiptKey,
      reconcileKey: key(),
      issuer,
      tenant,
      resource,
      origin: gateway,
      signer: signing(signer),
      folder: directory('gateway'),
      ...(remoteStock ? { remoteStock } : {}),
      ...(dpop ? { dpop } : {}),
      ...(stockProfile === 'rotation'
        ? { sharedVault: { key: key(), rotateReads: true, path: join(directory('vault'), 'custody.sqlite') } }
        : {}),
      guard: join(witness, 'gateway.sqlite'),
      key: key(),
      login,
      downstream,
      screen,
      reconciler,
      subjects,
      ...Object.fromEntries(
        adapters.map((adapter) => [
          adapter,
          {
            client: downstream,
            url: issuer + '/iam/v1/' + (adapter === 'enterprise' ? 'delegations' : 'custody/' + adapter),
          },
        ]),
      ),
      applications: [
        {
          id: 'portal',
          actor: 'portal',
          mode: 'portal',
          name: '采购门户',
          redirect: portal + '/callback',
          intentKey: spki(intent),
          actions: allowed,
        },
        { id: 'screen', actor: 'screen', mode: 'machine', name: '货架看板', actions: ['stock.read'] },
      ],
      installations: [
        {
          notify: true,
          id: clientId,
          origin,
          secret: gatewayKey,
          callbackSecret: callbackKey,
          admins: actors,
          ...(scheduler ? { modes: ['user', 'position', 'delegated'] } : {}),
          actions: allowed,
        },
      ],
    }
    initializeGateway(gc)
    put('gateway', gc)
    const stockPassword = password()
    put('warehouse', {
      port: port + 3,
      folder: directory('warehouse'),
      sites: [
        {
          id: 'hz01',
          name: '青禾中心仓',
          team,
          operator: 'operator',
          reviewer: 'reviewer',
          readers: [screen.id],
          ...(scheduler ? { positions: ['counter'] } : {}),
          consoleHash: await passwordHash(stockPassword),
          brokerKey: key(),
        },
      ],
      enterprise: {
        introspection: issuer + '/token/introspection',
        client: w.id,
        secret: w.secret,
        gateway: downstream.id,
        ...(dpop ? { gatewayDpopJkt: dpop.jkt } : {}),
        tenant,
        key: spki(signer),
        ...(process.env.MIRA_WAREHOUSE_NOTIFY === '1'
          ? { notify: { target: gateway + '/api/enterprise/operations/events', key: receiptKey } }
          : {}),
        applications: [clientId, 'portal'],
        readers: [screen.id],
        reconciler: reconciler.id,
      },
    })
    put('workbench', {
      origin,
      issuer,
      clientId,
      secret,
      tenant,
      team,
      teamName,
      gateway,
      gatewayKey,
      callbackKey,
      revision: 1,
      ...(scheduler ? { scheduler } : {}),
      subjects,
    })
    put('platform', {
      version: 1,
      keyEnv: 'MIRA_DEPLOYMENT_KEY',
      timeoutMs: 5000,
      allowLoopback: true,
      actors: members.map((actor) => ({
        tenant,
        team,
        actor,
        admin: actors.includes(actor),
        read: true,
        tokenEnv: 'USER_' + actor.toUpperCase(),
      })),
      sources: [],
    })
    put('private', {
      MIRA_DEPLOYMENT_KEY: randomBytes(32).toString('hex'),
      USER_OPERATOR: key(),
      USER_REVIEWER: key(),
      ...(scheduler ? { USER_COUNTER: key() } : {}),
    })
    put('portal', {
      origin: portal,
      issuer,
      mcp,
      tenant,
      application: 'portal',
      signer: signing(intent),
      folder: directory('portal'),
    })
    put('login', {
      workbench: origin,
      portal,
      identity: issuer + '/admin',
      delegations: Object.fromEntries(custody.map((c) => [c.id, issuer + '/delegations/' + c.id])),
      accounts: accounts
        .filter((x) => x.id !== 'counter')
        .map(({ id, name, password }) => ({ id, name, password })),
      warehouse: { origin: warehouse, id: 'hz01', password: stockPassword },
    })
    const child = launch(process.execPath, [join(inventory, 'src/main.ts'), 'seed'], {
      INVENTORY_CONFIG: file('warehouse'),
    })
    const [code] = await once(child, 'exit')
    if (code !== 0) throw Error('仓库种子初始化失败')
    console.log('已初始化。账号和独立仓库入口见私有文件 ' + file('login'))
  }
  function launch(exe, args, extra = {}) {
    const env = Object.fromEntries(
      ['HOME', 'LANG', 'PATH', 'TMPDIR', 'TZ', 'JAVA_HOME']
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]]),
    )
    return spawn(exe, args, { cwd: root, env: { ...env, ...extra }, stdio: ['ignore', 'inherit', 'inherit'] })
  }
  async function waitFor(url) {
    for (let n = 0; n < 100; n++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(1200) })
        if (r.ok) return
      } catch {}
      await pause(150)
    }
    throw Error('服务未就绪 ' + url)
  }
  async function start(mode) {
    checkHome()
    const { origin, issuer, gateway } = get('workbench')
    const children = []
    let stopping = false
    const stop = () => {
      stopping = true
      for (const p of children) if (p.exitCode === null) p.kill('SIGTERM')
    }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    function run(...args) {
      const child = launch(...args)
      children.push(child)
      child.once('exit', () => {
        if (!stopping) {
          process.exitCode = 1
          stop()
        }
      })
      child.on('error', () => {
        process.exitCode = 1
        stop()
      })
    }
    try {
      if (!mode.endsWith('-only')) {
        run(process.execPath, ['services/identity/src/main.ts'], { IAM_CONFIG: file('identity') })
        run(process.execPath, [join(inventory, 'src/main.ts')], { INVENTORY_CONFIG: file('warehouse') })
        await waitFor(issuer + '/.well-known/openid-configuration')
        const remote = get('gateway').remoteStock
        if (remote) {
          run(process.execPath, ['services/stock-mcp/src/main.ts'], { STOCK_MCP_CONFIG: file('stock-mcp') })
          await waitFor(remote.origin + '/.well-known/oauth-protected-resource/mcp')
        }
        run(process.execPath, ['services/gateway/src/main.ts'], { GATEWAY_CONFIG: file('gateway') })
        await waitFor(gateway + '/.well-known/oauth-protected-resource/mcp')
        await waitFor('http://127.0.0.1:' + get('warehouse').port + '/')
        run(process.execPath, ['services/portal/src/main.ts'], { PORTAL_CONFIG: file('portal') })
        await waitFor(get('portal').origin + '/')
        console.log('授权中心、网关、仓储和外部门户已就绪。采购门户 ' + get('portal').origin)
      }
      if (mode !== 'services') {
        const backend = mode.split('-')[0]
        const java = backend === 'java'
        const app = java
          ? 'apps/api-java/target/mira-api-java.jar'
          : 'apps/api/src/bootstrap/tenant-platform.ts'
        if (!existsSync(join(root, app)) || !existsSync(join(root, 'apps/web/dist/index.html')))
          throw Error('请先构建所选后端和原工作台')
        const optional = Object.fromEntries(
          ['MIRA_BACKEND_BUILD', 'MIRA_ENVIRONMENTS_CONFIG', 'MIRA_APPROVAL_POLICY', 'MIRA_RUNTIME_CONFIG']
            .filter((name) => process.env[name])
            .map((name) => [name, process.env[name]]),
        )
        const localJre = join(root, '.runtime/platform-java/bin/java')
        const javaExe = process.env.JAVA_HOME
          ? join(process.env.JAVA_HOME, 'bin', 'java')
          : existsSync(localJre)
            ? localJre
            : 'java'
        run(java ? javaExe : process.execPath, java ? ['-jar', app] : [app], {
          ...get('private'),
          ...optional,
          MIRA_PLATFORM_ROOT: root,
          MIRA_PLATFORM_CONFIG: file('platform'),
          MIRA_AUTHORIZATION_CONFIG: file('workbench'),
          MIRA_PLATFORM_PORT: new URL(origin).port,
          MIRA_PLATFORM_DB: join(home, backend + '.sqlite'),
        })
        await waitFor(origin + '/')
        console.log('原工作台已启动 ' + origin + '，账号见 ' + file('login'))
      }
    } catch (e) {
      stop()
      throw e
    }
  }
  if (arg === 'init') await init()
  else await start(arg)
}
