import { stockBinding } from './db03-tool-samples.mjs'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { knowledgeEndpoint, key, hit } from './fixture.mjs'
import { browser } from '../authorization/support.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { connectionsPath, modelServer, prepareModel } from './db03-model-helper.mjs'
import {
  allow,
  baseConfig,
  prepareEnvironment,
  readyRelease,
  releasePermissions,
  workflow,
} from './db03-journey.mjs'
import { db03Fixture, tenant } from './db03-fixture.mjs'
import { delivery } from './db03-events.mjs'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const stock = ['stock_lookup', 'submit_outbound', 'get_outbound'].map(stockBinding)
const feed = '/api/enterprise/space-events'
const kb = '/api/v1/knowledge/'

function profile(name) {
  const company = tenant(name)
  const reviewer = company.members.find((m) => m.actor === 'reviewer')
  company.members.push({
    ...reviewer,
    actor: 'audit',
    permissions: [...reviewer.permissions],
    tokenEnv: 'TEST_' + name.toUpperCase() + '_AUDIT',
  })
  company.spaces[0].members.push('audit')
  return company
}

function scope(f, company) {
  const tenant = company.tenant
  const local = (actor = 'admin') =>
    tenant === 'north' ? actor : tenant + actor[0].toUpperCase() + actor.slice(1)
  const dir = join(f.dir, tenant)
  mkdirSync(dir, { mode: 0o700 })
  return {
    dir,
    get base() {
      return f.base
    },
    env: f.env,
    config: { tenants: [company] },
    sql: f.sql,
    ok: (path, body, actor, space) => f.ok(path, body, local(actor), space),
    call: (path, body, actor, space) => f.call(path, body, local(actor), space),
    headers: (actor, space) => f.headers(local(actor), space),
  }
}

async function stageDirectory(f, company) {
  const mode = '/api/v1/spaces/mode/'
  const preview = () => f.ok(mode + 'preview', { requestId: randomUUID(), expectedRevision: 1, mode: 'push' })
  assert.equal((await preview()).ready, false)
  const post = async (type, payload, source) => {
    const event = {
      contractVersion: 'space/1',
      source: 'org',
      tenantId: company.tenant,
      modeEpoch: 2,
      eventId: randomUUID(),
      type: 'space.' + type,
      revision: 1,
      occurredAt: new Date().toISOString(),
      payload,
      ...(source ? { externalSpaceId: source } : {}),
    }
    const reply = await delivery(f, feed, event, {
      tenant: company.tenant,
      key: f.env[company.spaceEvents.keyEnv],
    })
    assert.equal(reply.status, 202, type + ' ' + (reply.body.code ?? ''))
  }
  const spaces = []
  for (const { spaceId, name, members } of company.spaces) {
    const items = members
      .filter((actor) => !company.members.find((m) => m.actor === actor).node)
      .map((subject) => ({ issuer: company.oidc.issuer, subject }))
    const snapshot = {
      snapshotId: randomUUID(),
      throughRevision: 1,
      part: 1,
      parts: 1,
      count: items.length,
      digest: digest(items),
      members: items,
    }
    const externalSpaceId = 'ext-' + spaceId
    await post('members.snapshot', snapshot, externalSpaceId)
    spaces.push({ digest: snapshot.digest, externalSpaceId, name, revision: 1, spaceId, state: 'active' })
  }
  await post('checkpoint', {
    asOf: new Date().toISOString(),
    validUntil: new Date(Date.now() + 300000).toISOString(),
    count: spaces.length,
    digest: digest(spaces),
    spaces,
    handover: 'push',
  })
  const ready = await preview()
  assert.equal(ready.ready, true)
  await f.ok(
    mode + 'commit',
    { requestId: randomUUID(), expectedRevision: 1, previewId: ready.previewId, digest: ready.digest },
    'reviewer',
  )
}

async function prepareKnowledge(f) {
  await f.ok(connectionsPath + 'register', {
    requestId: 'register-kb',
    id: 'guide',
    ref: 'guide',
    expectedRevision: 0,
  })
  for (const target of ['sales', 'store'])
    await f.ok(connectionsPath + 'grant', {
      requestId: 'read-' + target,
      id: 'guide',
      version: 1,
      target,
      purpose: 'knowledge',
      expectedRevision: 0,
      expiresMs: Date.now() + 3600000,
    })
  const sample = { requestId: 'guide-probe', sourceId: 'guide', expectedRevision: 0 }
  const verified = await f.ok(kb + 'probe', sample)
  await f.ok(kb + 'bind', { ...sample, requestId: 'guide-bind', confirmation: verified.confirmation })
}

export async function signIn(f, stack, company) {
  const session = browser()
  const start = await session.go(f.base + '/api/oidc', { tenant: company.tenant, returnTo: 'home' }, {}, true)
  assert.equal(start.status, 200)
  const callback = await session.login(start.data.url, stack.subject, stack.pw)
  const exchange = await session.go(callback.href)
  assert.equal(
    exchange.status,
    303,
    'OIDC ' + company.tenant + ' ' + (exchange.data?.code ?? exchange.status),
  )
  const post = async (path, body = {}) => {
    const res = await session.go(f.base + path, body, { 'X-Mira-Space': 'store' }, true)
    assert.equal(res.status, 200, path + ' ' + res.status + ' ' + (res.data?.code ?? ''))
    return res.data
  }
  const identity = await post('/api/v1/session')
  assert.equal(identity.actor, stack.subject)
  assert.equal(identity.tenant, company.tenant)
  assert.equal(identity.space, 'store')
  return { post, session }
}

async function configure(t, f, company, kind) {
  const local = scope(f, company)
  const name = company.tenant
  releasePermissions(local)
  allow(local, 'audit', 'agents', 'reviewList decide')
  for (const user of ['reader', 'admin', 'reviewer', 'audit'])
    allow(local, user, 'knowledge', 'status search citation')
  allow(local, 'admin', 'knowledge', 'catalog probe bind')
  allow(local, 'reader', 'budget', 'balance')
  const provider = await modelServer(t, local, { keyEnv: 'MODEL_' + name.toUpperCase() })
  const knowledge = await knowledgeEndpoint(t)
  const keyEnv = 'DOC_' + name.toUpperCase()
  f.env[keyEnv] = key()
  company.targets.push({ ref: 'guide', kind, url: knowledge.upstream, keyEnv, timeoutMs: 3000, unitE8: 3 })
  company.knowledgeSources = [
    {
      sourceId: 'guide',
      title: '库存手册',
      connectionId: 'guide',
      connectionRevision: 1,
      dataset: 'dataset',
      namespace: 'corp',
      spaces: ['sales', 'store'],
      expiresMs: Date.now() + 7200000,
      browse: kind !== 'fastgpt',
    },
  ]
  knowledge.setProvider(() => ({ response: hit(kind, 'dataset') }))
  const employee = company.members.find((member) => member.actor === 'reader')
  const stack = await startEnterprise(t, f, {
    tenant: name,
    operator: 'reader',
    oidc: true,
    subjects: [
      { sub: 'admin', actor: 'admin' },
      { sub: 'reviewer', actor: 'reviewer' },
      { sub: 'audit', actor: 'audit' },
    ],
    actions: ['app.enter', ...employee.permissions],
  })
  if (name === 'south') {
    company.spaceEvents = {
      source: 'org',
      audience: 'directory',
      epoch: 1,
      keyEnv: 'SOUTH_DIRECTORY',
      maxAgeMs: 300000,
    }
    f.env.SOUTH_DIRECTORY = key()
  }
  return { local, provider, company, stack, knowledge, kind }
}

export async function acceptance(t, extra = []) {
  const f = await db03Fixture(t, {
    capabilities: [...workflow, 'jobs', 'knowledge', 'enterprise', 'sp1', ...extra],
    tenants: [profile('north'), profile('south'), profile('east')],
  })
  const contexts = []
  for (const [index, company] of f.config.tenants.entries())
    contexts.push(await configure(t, f, company, ['ragflow', 'dify', 'fastgpt'][index]))
  await f.start()
  for (const ctx of contexts) {
    const { local, company, stack } = ctx
    if (company.spaceEvents) await stageDirectory(local, company)
    const spaces = await local.ok('/api/v1/spaces/list')
    assert.equal(spaces.mode, company.spaceEvents ? 'push' : 'manual')
    ctx.employee = await signIn(local, stack, company)
    await prepareModel(local)
    await prepareEnvironment(local)
    await prepareKnowledge(local)
    ctx.route = await readyRelease(local, {
      config: { ...baseConfig, delivery: 'stream', knowledgeRevision: 1, tools: stock },
      target: 'store',
      fields: ['text', 'tools', 'inventory', 'knowledge'],
      second: 'audit',
    })
  }
  return { f, contexts }
}
