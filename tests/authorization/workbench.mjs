import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { db03Fixture } from '../platform/db03-fixture.mjs'
import { startEnterprise } from '../platform/db03-enterprise-fixture.mjs'
import { agentId, baseConfig, journey, readyRelease } from '../platform/db03-journey.mjs'
import { browser, random } from './support.mjs'

export const backends = ['java', 'hono']

export function authorizationProbe(t, f) {
  const db = new DatabaseSync(f.database, { readOnly: true })
  t.after(() => db.close())
  db.exec('PRAGMA busy_timeout=5000')
  return db
}

export async function workspace(t, backend, options = {}) {
  let s
  const { tools, setup, configure, ...stack } = options
  const prepare = async (f) => {
    const org = f.config.tenants[0]
    const permissions = [
      'spaces.list',
      'enterprise.read',
      'enterprise.write',
      'enterprise.confirm',
      'enterprise.receipt',
      'enterprise.admin',
      'agents.available',
      'agents.resolveRoute',
      'jobs.read',
      'jobs.list',
      'jobs.submit',
      'jobs.cancel',
      'jobs.resume',
      'models.use',
    ]
    org.members.push({ actor: 'operator', space: 'sales', permissions })
    org.spaces[0].members.push('operator')
    org.members.find((m) => m.actor === 'reader').permissions.push('agents.decide')
    s = await startEnterprise(t, f, {
      events: true,
      push: false,
      operator: 'operator',
      subjects: ['admin', 'reviewer', 'reader'].map((actor) => ({ sub: actor, actor })),
      oidc: true,
      actions: [
        'app.enter',
        'agents.decide',
        ...permissions,
        'enterprise.review',
        'gateway.admin',
        'stock.read',
        'stock.submit',
        'stock.receipt',
        'stock.cancel',
      ],
      ...stack,
      logins: ['workbench', ...(stack.logins ?? [])],
      async configure(cfg, env) {
        cfg.installations[0].admins = ['operator', 'reviewer']
        await configure?.(cfg, env)
      },
    })
    const events = s.config.events?.find((e) => e.client === 'workbench')
    if (events) {
      f.env.IDENTITY_EVENTS_KEY = events.key
      org.identityEvents = {
        source: s.issuer,
        audience: 'workbench',
        epoch: 1,
        keyEnv: 'IDENTITY_EVENTS_KEY',
      }
    }
    await setup?.(f, org.oidc)
  }
  let f
  if (tools) {
    ;({ f } = await journey(t, { backend, capabilities: ['enterprise', 'jobs'], setup: prepare }))
    await readyRelease(f, {
      config: { ...baseConfig, tools },
      fields: ['text', 'tools'],
      ...(tools.some((t) => t.policy.reviews === 2) ? { second: 'reader' } : {}),
    })
  } else {
    f = await db03Fixture(t, { backend, capabilities: ['enterprise'] })
    await prepare(f)
    await f.start()
  }
  const b = browser()
  const base = f.base
  const post = (path, body = {}, extra = {}) => b.go(base + '/api/' + path, body, extra, true)
  const login = async () => {
    const r = await post('oidc')
    assert.equal(r.status, 200)
    const cb = await b.login(r.data.url, 'operator', s.pw)
    assert.equal(cb.pathname, '/api/oidc/callback')
    return cb.href
  }
  const ok = async (path, body) => {
    const response = await post(path, body)
    assert.equal(response.status, 200, path + ' ' + (response.data?.code ?? response.status))
    return response.data
  }
  const prepareCall = async (tool = 'stock_lookup', args = { sku: 'MILK-01' }) => {
    const { items } = await ok('v1/agents/available')
    const selection = items.find((item) => item.agentId === agentId)
    assert.ok(selection)
    const { jobId } = await ok('jobs', {
      agentId,
      submissionId: random(),
      text: '核对库存',
      tool: selection.tools.find((b) => b.name === tool),
      selection,
      basisId: selection.basisId,
    })
    const draft = await ok('v1/enterprise/prepare', {
      jobId,
      requestId: random(),
      tool,
      args,
      step: 'stock',
      ordinal: 1,
    })
    const ready =
      draft.status === 'confirmation'
        ? await ok('v1/enterprise/confirm', {
            id: draft.id,
            requestId: random(),
            expectedRevision: draft.revision,
            decision: 'confirm',
          })
        : draft
    assert.equal(ready.status, 'ready')
    return { id: ready.id, requestId: random(), expectedRevision: ready.revision }
  }
  return { s, f, b, base, post, login, ok, prepareCall }
}

export async function reviewWorkspace(t, backend, options = {}) {
  const password = random()
  const context = await workspace(t, backend, {
    ...options,
    accounts: [
      {
        id: 'reviewer',
        name: '接入复核员',
        password,
        clients: ['workbench'],
        actions: ['app.enter', 'enterprise.review', 'gateway.admin'],
      },
    ],
  })
  const { b, base, login } = context
  assert.equal((await b.go(await login())).status, 303)
  const r = browser()
  const oidc = await r.go(base + '/api/oidc', {}, {}, true)
  const cb = await r.login(oidc.data.url, 'reviewer', password)
  assert.equal((await r.go(cb.href)).status, 303)
  const policy = (client) => (input) =>
    input.op === 'status'
      ? client.go(base + '/api/v1/enterprise/status', {}, {}, true)
      : client.go(base + '/api/v1/enterprise/policy', { ...input, requestId: random() }, {}, true)
  return { ...context, author: policy(b), reviewer: policy(r) }
}
