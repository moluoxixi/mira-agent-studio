import { packages, packageHash, resourcePath } from '../services/gateway/src/config.ts'
// Provision private loopback instances for operator acceptance. Services can also
// be started individually with their documented configuration file.
import { createHash, randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto'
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
const backend = selection ?? (arg?.split('-')[0] === 'hono' ? 'hono' : 'java')
if (
  extra.length ||
  !['init', 'java', 'hono', 'services', 'java-only', 'hono-only'].includes(arg) ||
  !['java', 'hono'].includes(backend) ||
  (selection !== undefined && !['init', 'services'].includes(arg))
)
  throw Error('请选择 init [java|hono]、java、hono、services [java|hono]、java-only 或 hono-only')
const stockProfile = process.env.MIRA_STOCK_PROFILE ?? 'standard'
await installation()
async function installation() {
  const home = join(parent, backend)
  const file = (name) => join(home, name + '.json')
  const put = (name, data) =>
    writeFileSync(file(name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  const get = (name) => {
    const info = lstatSync(file(name))
    if (!info.isFile() || info.mode & 0o077 || info.nlink !== 1) throw Error('安装配置须为私有普通文件')
    try {
      return JSON.parse(readFileSync(file(name), 'utf8'))
    } catch {
      throw Error('请核对安装配置 ' + file(name))
    }
  }
  const checkHome = () => {
    const info = lstatSync(home)
    if (!info.isDirectory() || info.mode & 0o077) throw Error('授权数据目录须为私有目录')
  }
  const allowed = ['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel']
  async function init() {
    if (!['standard', 'dpop', 'rotation', 'assigned'].includes(stockProfile)) throw Error('未知仓储授权配置')
    const port = Number(
      backend === 'java' ? (process.env.MIRA_PLATFORM_PORT ?? 58150) : (process.env.MIRA_HONO_PORT ?? 58160),
    )
    if (!Number.isInteger(port) || port < 1024 || port > 65530 || process.env.MIRA_AUTH_PORT !== undefined)
      throw Error('请用 MIRA_PLATFORM_PORT 或 MIRA_HONO_PORT 指定工作台起始端口，预留后续 5 个连续端口。')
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
    directory('control')
    const witness = directory('witness')
    const tenant = 'qinghe',
      team = 'sales',
      teamName = '门店运营',
      clientId = 'workbench',
      secret = key(),
      gatewayKey = key(),
      callbackKey = key()
    const assigned = stockProfile === 'assigned'
    const actors = ['operator', 'reviewer']
    const subjects = (assigned ? [...actors, 'counter'] : actors).map((actor) => ({ sub: actor, actor }))
    const common = [
      'spaces.list',
      'spaces.members',
      'enterprise.read',
      'onboarding.readResult',
      'skills.list',
      'skills.read',
      'budget.balance',
    ]
    const permissions = [
      [
        ...common,
        'skills.save',
        'skills.draft',
        'skills.publish',
        'skills.diff',
        'audit.list',
        'integration.status',
        'enterprise.admin',
        'onboarding.importTools',
        'onboarding.verifyTools',
        'onboarding.publishService',
        'onboarding.retireService',
        'enterprise.confirm',
        'enterprise.receipt',
        ...(assigned
          ? ['staff.admin', 'staff.read', 'staff.supervise', 'staff.assign', 'staff.plan', 'staff.trigger']
          : []),
      ],
      [...common, 'enterprise.review', 'onboarding.reviewOrder'],
    ]
    const identity = directory('identity')
    const signer = generateKeyPairSync('ed25519'),
      intent = generateKeyPairSync('ed25519')
    const spki = (k) => k.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const signing = (k) => k.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const mcp = gateway + resourcePath(tenant),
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
        actionCatalog: [...new Set(['app.enter', ...permissions.flat(), ...allowed, 'gateway.admin'])],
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
    const identityKey = key(),
      eventsKey = key(),
      receiptKey = key()
    const events = [
      { client: downstream.id, target: gateway + '/gateway/v1/authority/events', key: eventsKey, all: true },
      {
        client: clientId,
        target: origin + '/api/enterprise/events',
        key: identityKey,
        authorityEpoch: 1,
      },
    ]
    // Registration only. Each user must grant a specific client, target and
    // action separately. Signing into the workbench never grants a delegation.
    const adapters = dpop ? [] : ['existing', 'exchange', 'enterprise']
    // DB03 job grants are bound to a concrete job. Only the fixed portal chain
    // and, when configured, the two registered duties can be provisioned here.
    const custody = adapters.flatMap((adapter) =>
      allowed.map((scope) => ({
        id: ['portal', adapter, scope.split('.')[1]].join('-'),
        adapter,
        application: 'portal',
        scope,
        resource,
        subject: 'operator',
        client: downstream.id,
        mode: 'portal',
        chain: 'portal',
      })),
    )
    if (assigned) {
      const until = Math.floor(Date.now() / 1000) + 7 * 86400
      for (const id of ['count', 'assisted']) {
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
      actions: ['app.enter', ...permissions[i], ...(i ? [] : allowed), 'gateway.admin'],
    }))
    accounts.push({
      id: 'admin',
      name: '权限管理员',
      password: password(),
      actions: ['iam.admin'],
      clients: [],
    })
    if (assigned)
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
      compatibility: {
        tenant: tenant,
        resource,
        client: 'gateway',
        scopes: allowed,
        authority: 'warehouse',
        adapters: packages.map((name) => ({ name, digest: packageHash(name) })),
        lowRiskEvidenceSeconds: 5,
      },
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
          receiptIds: true,
          id: clientId,
          origin,
          secret: gatewayKey,
          callbackSecret: callbackKey,
          admins: actors,
          ...(assigned ? { modes: ['user', 'position', 'delegated'] } : {}),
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
          ...(assigned ? { positions: ['counter'] } : {}),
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
    put('gateway-client', { tenant, clientId, gateway, gatewayKey, callbackKey })
    put('platform', {
      schemaVersion: 'DB03',
      dialect: 'sqlite',
      installationId: backend + '-' + randomUUID(),
      rehearsal: true,
      keyEnv: 'MIRA_DEPLOYMENT_KEY',
      capabilities: [
        'access',
        'budget',
        'content',
        'enterprise',
        'onboarding',
        ...(assigned ? ['model', 'runtime', 'release', 'jobs', 'staff'] : []),
      ],
      tenants: [
        {
          tenant,
          budgetE8: 10000000000,
          oidc: { issuer, origin, client: clientId, secretEnv: 'MIRA_OIDC_KEY', profile: 'C', epoch: 1 },
          identityEvents: {
            source: issuer,
            audience: clientId,
            keyEnv: 'MIRA_IDENTITY_EVENTS_KEY',
            epoch: 1,
          },
          members: actors.map((actor, i) => ({
            actor,
            subject: actor,
            space: team,
            permissions: permissions[i],
          })),
          spaces: [{ spaceId: team, name: teamName, owner: 'operator', members: actors }],
          ...(assigned
            ? {
                staffPrincipals: [{ staffId: 'counter', principal: 'counter', spaceId: team }],
                staffInventory: [
                  {
                    id: 'count',
                    spaceId: team,
                    staffId: 'counter',
                    actor: 'counter',
                    mode: 'position',
                    sku: 'MILK-01',
                  },
                  {
                    id: 'assisted',
                    spaceId: team,
                    staffId: 'counter',
                    actor: 'operator',
                    mode: 'delegated',
                    sku: 'MILK-01',
                  },
                ],
              }
            : {}),
        },
      ],
    })
    put('private', {
      MIRA_DEPLOYMENT_KEY: randomBytes(32).toString('hex'),
      MIRA_DB03_JOURNAL_KEY: randomBytes(32).toString('hex'),
      MIRA_OIDC_KEY: secret,
      MIRA_IDENTITY_EVENTS_KEY: identityKey,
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
  function launch(exe, args, extra = {}, stdout = 'inherit') {
    const env = Object.fromEntries(
      ['HOME', 'LANG', 'PATH', 'TMPDIR', 'TZ', 'JAVA_HOME']
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]]),
    )
    return spawn(exe, args, { cwd: root, env: { ...env, ...extra }, stdio: ['ignore', stdout, 'inherit'] })
  }
  async function waitFor(url, stopped) {
    for (let n = 0; n < 100; n++) {
      if (stopped()) throw Error('启动已停止，请核对安装及端口')
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(1200) })
        await r.body?.cancel()
        if (r.ok) return
      } catch {}
      await pause(150)
    }
    throw Error('服务未就绪 ' + url)
  }
  // A profile response alone could be from another installation already using this port.
  function started(child, origin) {
    const marker = (backend === 'java' ? 'MIRA_PLATFORM_READY ' : 'MIRA_HONO_LISTENING ') + origin
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => fail(), 30000)
      function fail() {
        clearTimeout(timeout)
        reject(Error('未收到本次 DB03 安装的启动确认，请核对配置及端口'))
      }
      child.once('close', fail)
      let pending = ''
      child.stdout.pipe(process.stdout, { end: false })
      function listen(chunk) {
        const lines = (pending + chunk).split(/\r?\n/)
        pending = lines.pop().slice(-256)
        if (!lines.includes(marker)) return
        clearTimeout(timeout)
        child.off('close', fail)
        child.stdout.off('data', listen)
        resolve()
      }
      child.stdout.setEncoding('utf8').on('data', listen)
    })
  }
  async function start(mode) {
    checkHome()
    const children = []
    let stopping = false
    const stop = () => {
      stopping = true
      for (const p of children) if (p.exitCode === null) p.kill('SIGTERM')
    }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    const ready = (url) => waitFor(url, () => stopping)
    function run(...args) {
      if (stopping) throw Error('启动已停止')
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
      return child
    }
    try {
      let origin
      if (mode !== 'services') {
        const platform = get('platform')
        const keys = get('private')
        const tenant = platform.tenants?.[0]
        origin = tenant?.oidc?.origin
        if (
          platform.schemaVersion !== 'DB03' ||
          platform.dialect !== 'sqlite' ||
          !platform.installationId?.startsWith(backend + '-') ||
          platform.tenants.length !== 1 ||
          Object.keys(keys).length !== 4 ||
          new Set(Object.values(keys)).size !== 4 ||
          tenant.oidc?.secretEnv !== 'MIRA_OIDC_KEY' ||
          tenant.identityEvents?.keyEnv !== 'MIRA_IDENTITY_EVENTS_KEY' ||
          tenant.members?.some((member) => 'tokenEnv' in member) ||
          platform.keyEnv !== 'MIRA_DEPLOYMENT_KEY' ||
          !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(origin) ||
          !/^[a-f0-9]{64}$/.test(keys.MIRA_DEPLOYMENT_KEY) ||
          !/^[a-f0-9]{64}$/.test(keys.MIRA_DB03_JOURNAL_KEY) ||
          !/^[\w-]{43}$/.test(keys.MIRA_OIDC_KEY) ||
          !/^[\w-]{43}$/.test(keys.MIRA_IDENTITY_EVENTS_KEY)
        )
          throw Error('请核对 DB03 安装配置、版本和密钥')
        const port = new URL(origin).port
        const control = {
          MIRA_DEPLOYMENT_KEY: keys.MIRA_DEPLOYMENT_KEY,
          MIRA_DB03_JOURNAL_KEY: keys.MIRA_DB03_JOURNAL_KEY,
          MIRA_OIDC_KEY: keys.MIRA_OIDC_KEY,
          MIRA_IDENTITY_EVENTS_KEY: keys.MIRA_IDENTITY_EVENTS_KEY,
          MIRA_PLATFORM_ROOT: root,
          MIRA_PLATFORM_CONFIG: file('platform'),
          MIRA_DB03_GATEWAY_CONFIG: file('gateway-client'),
          MIRA_PLATFORM_DB: join(home, 'control', 'db03.sqlite'),
          MIRA_DB03_WITNESS_DB: join(home, 'witness', 'control.sqlite'),
        }
        const app =
          backend === 'java'
            ? 'apps/api-java/target/mira-api-java.jar'
            : 'apps/api-hono/dist/bootstrap/main.js'
        if (!existsSync(join(root, app)) || !existsSync(join(root, 'apps/web/dist/index.html')))
          throw Error('请先构建所选后端和工作台')
        if (backend === 'java') {
          const localJre = join(root, '.runtime/platform-java/bin/java')
          const java = process.env.JAVA_HOME
            ? join(process.env.JAVA_HOME, 'bin', 'java')
            : existsSync(localJre)
              ? localJre
              : 'java'
          await started(run(java, ['-jar', app], { ...control, MIRA_PLATFORM_PORT: port }, 'pipe'), origin)
        } else {
          await started(
            run(
              process.execPath,
              ['--conditions=mira-built', app],
              { ...control, MIRA_HONO_PORT: port },
              'pipe',
            ),
            origin,
          )
        }
        const profile = await (
          await fetch(origin + '/api/v1/profile', { signal: AbortSignal.timeout(1200) })
        ).json()
        if (profile.schemaVersion !== 'DB03' || profile.backend !== backend)
          throw Error('监听端口与本次 DB03 安装不符')
        await ready(origin + '/')
      }
      if (!mode.endsWith('-only')) {
        const { issuer } = get('identity')
        const { origin: gateway, remoteStock: remote, tenant } = get('gateway')
        run(process.execPath, ['services/identity/src/main.ts'], { IAM_CONFIG: file('identity') })
        run(process.execPath, [join(inventory, 'src/main.ts')], { INVENTORY_CONFIG: file('warehouse') })
        await ready(issuer + '/.well-known/openid-configuration')
        if (remote) {
          run(process.execPath, ['services/stock-mcp/src/main.ts'], { STOCK_MCP_CONFIG: file('stock-mcp') })
          await ready(remote.origin + '/.well-known/oauth-protected-resource/mcp')
        }
        run(process.execPath, ['services/gateway/src/main.ts'], { GATEWAY_CONFIG: file('gateway') })
        await ready(gateway + '/.well-known/oauth-protected-resource' + resourcePath(tenant))
        await ready('http://127.0.0.1:' + get('warehouse').port + '/')
        run(process.execPath, ['services/portal/src/main.ts'], { PORTAL_CONFIG: file('portal') })
        await ready(get('portal').origin + '/')
        console.log('授权中心、网关、仓储和外部门户已就绪。采购门户 ' + get('portal').origin)
      }
      if (origin) console.log('DB03 工作台已启动 ' + origin + '，账号见 ' + file('login'))
    } catch (e) {
      stop()
      throw e
    }
  }
  if (arg === 'init') await init()
  else await start(arg)
}
