import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { stack, approve } from '../authorization/stack.mjs'
import { origin, random, browser, sha } from '../authorization/support.mjs'
import { config, rules, toolRules, packageHash } from '../../services/gateway/src/config.ts'

const installations = new WeakMap()

// Only loopback endpoints and per-test credentials. Start Mira after reserving its address.
export async function startEnterprise(t, f, options = {}) {
  const installed = installations.get(f) ?? { home: await origin(), entries: [] }
  const { home } = installed,
    gatewayKey = random(),
    callbackKey = random(),
    secret = random()
  const {
    siteInventory,
    identity,
    configure,
    tenant = 'north',
    clientId = 'workbench',
    oidc = false,
    ...optionsForStack
  } = options
  const siteAdapter = siteInventory === true ? 'existing' : siteInventory
  const visitors = [{ id: 'site', subject: options.operator ?? 'admin' }]
  if (options.secondSite) visitors.push({ id: 'site2', subject: options.secondSite.operator })
  const s = await stack(t, {
    operator: 'admin',
    tenant,
    push: true,
    clients: [
      {
        id: clientId,
        name: 'Mira 工作台',
        secret,
        redirect: home + '/api/oidc/callback',
        scopes: ['openid'],
        ...(oidc
          ? { actionCatalog: options.actions ?? ['app.enter'], logout: home + '/api/backchannel/logout' }
          : {}),
      },
    ],
    logins: [clientId],
    subjects: [
      { sub: 'reviewer', actor: 'reviewer' },
      { sub: 'reader', actor: 'reader' },
    ],
    installations: [
      {
        id: clientId,
        origin: home,
        notify: true,
        receiptIds: true,
        secret: gatewayKey,
        callbackSecret: callbackKey,
        admins: ['admin', 'reviewer'],
        actions: ['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel'],
      },
    ],
    ...optionsForStack,
    async identity(cfg, env) {
      await identity?.(cfg, env)
      if (siteInventory)
        cfg.custody = [
          ...(cfg.custody ?? []),
          ...visitors.map(({ id, subject }) => ({
            id,
            adapter: siteAdapter,
            subject,
            client: 'gateway',
            application: clientId,
            scope: 'stock.read',
            mode: 'user',
            resource: env.resource,
            chain: sha(JSON.stringify(['sales', 'site'])),
          })),
        ]
    },
    async configure(cfg, env) {
      await configure?.(cfg, env)
      if (!siteInventory) return
      const parsed = config(cfg)
      cfg[siteAdapter] = {
        url:
          cfg.issuer + '/iam/v1/' + (siteAdapter === 'enterprise' ? 'delegations' : 'custody/' + siteAdapter),
        client: cfg.downstream,
      }
      cfg.tools = (cfg.tools ?? toolRules(parsed)).map((t) =>
        t.mode === 'user' && t.tool === 'stock_availability' ? { ...t, enabled: true } : t,
      )
      cfg.policy = (cfg.policy ?? rules(parsed)).map((r) =>
        r.mode === 'user' && r.action === 'stock.read'
          ? {
              ...r,
              adapter: siteAdapter,
              digest: packageHash(siteAdapter),
              readReuseSeconds: siteInventory === true ? 0 : 300,
            }
          : r,
      )
    },
  })
  f.env.MIRA_PLATFORM_PORT = new URL(home).port
  f.env.MIRA_DB03_GATEWAY_CONFIG = join(f.dir, 'enterprise.json')
  installed.entries.push({ tenant, clientId, gateway: s.g, gatewayKey, callbackKey })
  installations.set(f, installed)
  writeFileSync(
    f.env.MIRA_DB03_GATEWAY_CONFIG,
    JSON.stringify(
      installed.entries.length === 1 ? installed.entries[0] : { installations: installed.entries },
    ),
    { mode: 0o600 },
  )
  if (oidc) {
    const secretEnv = 'CLIENT_KEY_' + tenant.toUpperCase()
    f.env[secretEnv] = secret
    f.config.tenants.find((item) => item.tenant === tenant).oidc = {
      issuer: s.issuer,
      origin: home,
      client: clientId,
      secretEnv,
      profile: 'C',
    }
  }
  const person = browser()
  if (siteInventory) {
    for (const { id, subject } of visitors) {
      const visitor = subject === s.subject ? person : browser()
      const password = s.accounts.find((account) => account.id === subject).password
      const url = s.issuer + '/delegations/' + id
      const page = await visitor.go(url)
      const csrf = page.body.match(/name="csrf" value="([^"]+)"/)?.[1]
      if (
        !csrf ||
        (await visitor.go(url, { account: subject, password, decision: 'allow', csrf })).status !== 200
      )
        throw Error('未完成访客本人的库存读取授权')
    }
  }
  return { ...s, authorize: (url) => approve(person, s, url) }
}
