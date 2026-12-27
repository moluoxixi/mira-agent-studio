import { packages, packageHash, resourcePath } from '../../services/gateway/src/config.ts'
import { generateKeyPairSync } from 'node:crypto'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { serveIdentity, initialize } from '../../services/identity/src/main.ts'
import { serveGateway, initializeGateway } from '../../services/gateway/src/main.ts'
import { authority, origin, data, browser, random, basic, authorize, token, sha } from './support.mjs'

export const inventoryRoot =
  process.env.MIRA_INVENTORY_ROOT || fileURLToPath(new URL('../../../mira-inventory/', import.meta.url))
export async function stack(t, options = {}) {
  const { listen } = await import(pathToFileURL(resolve(inventoryRoot, 'src/server.ts')))
  const { passwordHash } = await import(pathToFileURL(resolve(inventoryRoot, 'src/password.ts')))
  const issuer = await origin(),
    g = await origin(),
    w = await origin(),
    portal = (await origin()) + '/callback'
  const mcp = g + resourcePath(options.tenant ?? 'org'),
    resource = w + '/api/v2',
    pw = random(),
    stockPassword = random(),
    clientSecret = random(),
    inspector = random(),
    screenKey = random()
  const directory = data(t),
    warehouse = data(t),
    folder = data(t)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const intent = generateKeyPairSync('ed25519')
  const scopes = ['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel']
  const clients = [
    { id: 'portal', name: '采购门户', redirect: portal, resource: mcp, scopes: ['mcp.read', 'mcp.write'] },
    { id: 'screen', name: '库存看板', machine: true, secret: screenKey, resource: mcp, scopes: ['mcp.read'] },
    {
      id: 'gateway',
      name: '仓储受托服务',
      secret: clientSecret,
      inspect: [resource, mcp],
      resource,
      redirect: g + '/oauth/callback',
      scopes,
    },
    {
      id: 'authorize',
      name: '授权确认',
      secret: clientSecret,
      redirect: g + '/identity/callback',
      scopes: ['openid'],
    },
    { id: 'warehouse', name: '仓储', secret: inspector, inspect: [resource], scopes: [] },
    { id: 'screenW', name: '看板查询', resource, secret: random(), machine: true, scopes: ['stock.read'] },
    { id: 'audit', name: '原单核对', resource, secret: random(), machine: true, scopes: ['stock.receipt'] },
    ...(options.clients ?? []),
  ]
  const config = authority(issuer, directory, clients)
  config.tenant = options.tenant ?? config.tenant
  const eventsKey = random(),
    receiptKey = random(),
    reconcileKey = random()
  if (options.events)
    config.events = [
      { client: 'gateway', target: g + '/gateway/v1/authority/events', key: eventsKey, ...{ all: true } },
      ...(options.installations ?? []).map((i) => ({
        client: i.id,
        target: i.origin + '/api/enterprise/events',
        key: sha('events:' + clients.find((c) => c.id === i.id).secret),
      })),
    ]
  await options.identity?.(config, { resource, mcp, issuer, portal, clients })
  const operator = options.operator ?? 'operator'
  const accounts = [
    {
      id: operator,
      name: '陈敏',
      password: config.federation ? undefined : pw,
      clients: ['portal', 'authorize', 'gateway', ...(options.logins ?? [])],
      actions: options.personActions ?? [...scopes, 'gateway.admin', ...(options.actions ?? [])],
    },
    { id: 'owner', name: '管理员', password: random(), clients: [], actions: ['iam.admin'] },
    ...(options.accounts ?? []),
  ]
  const iamAdmin = accounts[1].password
  await initialize(config, accounts)
  const iam = await serveIdentity(config)
  t.after(iam.close)
  const stock = {
    folder: warehouse,
    port: Number(new URL(w).port),
    sites: [
      {
        id: 'hz01',
        name: '杭州仓',
        team: 'sales',
        operator,
        reviewer: 'reviewer',
        brokerKey: random(),
        consoleHash: await passwordHash(stockPassword),
        positions: options.positions,
        readers: ['screenW'],
      },
    ],
    enterprise: {
      introspection: issuer + '/token/introspection',
      client: 'warehouse',
      secret: inspector,
      gateway: 'gateway',
      gatewayDpopJkt: options.gatewayDpopJkt,
      key: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      applications: ['portal', ...(options.logins ?? [])],
      readers: ['screenW'],
      tenant: config.tenant,
      reconciler: 'audit',
      notify: options.push ? { target: g + '/api/enterprise/operations/events', key: receiptKey } : undefined,
      allowWriteReuse: options.writeReuse,
    },
  }
  if (options.secondSite)
    stock.sites.push({
      ...options.secondSite,
      brokerKey: random(),
      consoleHash: await passwordHash(random()),
    })
  const service = await listen(stock, true)
  t.after(service.close)
  const byId = (id) => ({ id, secret: clients.find((c) => c.id === id).secret })
  const cfg = {
    compatibility: {
      tenant: config.tenant,
      resource,
      client: 'gateway',
      scopes: scopes,
      authority: 'warehouse',
      adapters: packages.map((name) => ({ name, digest: packageHash(name) })),
      lowRiskEvidenceSeconds: 5,
    },
    origin: g,
    issuer,
    tenant: config.tenant,
    resource,
    folder,
    guard: join(folder, 'guard.sqlite'),
    key: random(),
    signer: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    downstream: byId('gateway'),
    login: byId('authorize'),
    screen: byId('screenW'),
    reconciler: byId('audit'),
    applications: [
      {
        id: 'portal',
        name: '采购门户',
        redirect: portal,
        intentKey: intent.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        mode: 'portal',
        actor: 'portal',
        actions: scopes,
      },
      { id: 'screen', name: '库存看板', mode: 'machine', actor: 'screen', actions: ['stock.read'] },
    ],
    subjects: [{ sub: operator, actor: operator }, ...(options.subjects ?? [])],
    installations: options.installations ?? [],
    eventsKey,
    receiptKey,
    reconcileKey,
    allowWriteReuse: !!options.writeReuse,
    ...(options.gateway ?? {}),
  }
  await options.configure?.(cfg, {
    config,
    clients,
    issuer,
    g,
    w,
    mcp,
    resource,
    portal,
    pw,
    warehouse,
    folder,
  })
  await initializeGateway(cfg)
  const gateway = await serveGateway(cfg)
  t.after(gateway.close)
  const db = (path, file) => {
    const db = new DatabaseSync(join(path, file), { readOnly: true })
    // Observe committed evidence even while another gateway owns the write lock.
    db.exec('PRAGMA busy_timeout=5000')
    t.after(() => db.close())
    return db
  }
  const wdb = db(warehouse, 'inventory.sqlite'),
    gdb = db(folder, 'gateway.sqlite')
  const count = (table) => wdb.prepare('SELECT count(*) n FROM ' + table).get().n
  const console = browser()
  const decide = async (operationId, action) => {
    if (!console.cookies.has(w))
      assert.equal(
        (await console.go(w + '/console/login', { id: 'hz01', password: stockPassword }, {}, true)).status,
        200,
      )
    return (await console.go(w + '/console/decide', { operationId, action }, {}, true)).data
  }
  return {
    subject: operator,
    actor: operator,
    issuer,
    g,
    w,
    iam,
    iamAdmin,
    config,
    service,
    intentKey: intent.privateKey,
    cfg,
    mcp,
    resource,
    pw,
    accounts,
    screenKey,
    portal,
    stockPassword,
    stockConfig: stock,
    gateway,
    wdb,
    gdb,
    warehouse,
    decide,
    count,
    stock: () => wdb.prepare("SELECT available FROM stock WHERE sku='MILK-01'").get().available,
  }
}
export async function startConsent(b, s, start) {
  let r = await b.go(start)
  if (r.status === 303) {
    const callback = await b.login(r.location, s.subject ?? 'operator', s.pw)
    assert.equal(callback.pathname, '/identity/callback')
    r = await b.go(callback.href)
    assert.equal(r.status, 303)
    r = await b.go(r.location)
  }
  assert.equal(r.status, 200)
  const csrf = r.body.match(/name="csrf" value="([^"]+)"/)?.[1]
  assert.ok(csrf)
  return b.go(start, { csrf, decision: 'allow' })
}
export async function approve(b, s, start) {
  let r = await startConsent(b, s, start)
  if (r.status === 303) {
    const callback = await b.login(r.location, s.subject ?? 'operator', s.pw)
    assert.equal(callback.pathname, '/oauth/callback')
    r = await b.go(callback.href)
    assert.equal(r.status, 200)
    assert.notEqual((await b.go(callback.href)).status, 200)
  }
  assert.equal(r.status, 200)
  return r
}
export async function portalClient(
  s,
  machine = false,
  supportsUrl = true,
  application = 'portal',
  scope = 'mcp.read mcp.write',
) {
  const b = browser(),
    verifier = random()
  const code = machine
    ? null
    : (
        await b.login(
          authorize(s.issuer, application, scope, s.mcp, s.portal, verifier),
          s.subject ?? 'operator',
          s.pw,
        )
      ).searchParams.get('code')
  const grant = machine
    ? await token(
        s.issuer,
        { grant_type: 'client_credentials', scope: 'mcp.read', resource: s.mcp },
        'screen',
        s.screenKey,
      )
    : await token(
        s.issuer,
        {
          grant_type: 'authorization_code',
          resource: s.mcp,
          code,
          code_verifier: verifier,
          redirect_uri: s.portal,
        },
        application,
      )
  assert.equal(grant.status, 200)
  const auth = {
    origin: machine ? null : new URL(s.portal).origin,
    authorization: 'Bearer ' + grant.data.access_token,
    accept: 'application/json, text/event-stream',
  }
  let id = 0
  const rpc = (method, params = {}, headers = {}) =>
    b.go(s.mcp, { jsonrpc: '2.0', id: ++id, method, params }, { ...auth, ...headers }, true)
  const initialized = await rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: supportsUrl ? { elicitation: { url: {} } } : {},
    clientInfo: { name: 'portal', version: '1' },
  })
  assert.equal(
    initialized.data?.result?.protocolVersion,
    '2025-11-25',
    initialized.status + ' ' + initialized.data?.error,
  )
  auth['mcp-session-id'] = initialized.headers.get('mcp-session-id')
  auth['mcp-protocol-version'] = '2025-11-25'
  const call = async (name, args, headers = {}) =>
    (await rpc('tools/call', { name, arguments: args }, headers)).data
  return { b, rpc, call, auth }
}
export const lookup = { sku: 'MILK-01' }
export async function continueCall(s, p, name, args, headers = {}, first) {
  const response = first ?? (await p.call(name, args, headers))
  assert.equal(response.error?.code, -32042, JSON.stringify(response.error?.message))
  const [request] = response.error.data.elicitations
  assert.equal(request.mode, 'url')
  await approve(p.b, s, request.url)
  const continued = { ...headers, 'Mira-Interaction-Ref': [request.elicitationId, 1, 2, random()].join(':') }
  return { result: await p.call(name, args, continued), continued }
}
export const hash = (action, item) =>
  sha(JSON.stringify(['v1', 'warehouse', action, item.sku, item.quantity]))

export async function confirmed(
  s,
  item,
  businessKey = random(),
  revision = 0,
  action = 'stock.submit',
  proofId = random(),
  occurrence = businessKey,
) {
  const { SignJWT } = await import('jose')
  const businessHash =
    action === 'stock.submit'
      ? hash(action, item)
      : sha(JSON.stringify(['v1', 'warehouse', action, item.original]))
  const intent = await new SignJWT({
    businessKey,
    businessHash,
    occurrence,
    revision,
    application: s.application ?? 'portal',
    tenant: s.cfg.tenant,
  })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'mira-intent+jwt' })
    .setIssuer(s.client ?? 'portal')
    .setAudience(s.mcp)
    .setSubject(s.actor ?? 'operator')
    .setJti(proofId)
    .setIssuedAt()
    .setExpirationTime('4m')
    .sign(s.intentKey)
  return { 'Mira-Intent-Ref': intent, 'Idempotency-Key': businessKey }
}

export function omitCustodyAudience(t, s) {
  const fetch = globalThis.fetch
  return t.mock.method(globalThis, 'fetch', async (url, init) => {
    const response = await fetch(url, init)
    if (url !== s.cfg.exchange.url) return response
    const data = await response.json()
    delete data.binding.audience
    return Response.json(data)
  })
}
