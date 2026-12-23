import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, backends, user, mapping, hit } from './fixture.mjs'
import { configureEnvironments, createAgent, createEnvironment, scopeHash } from './environments-fixture.mjs'

const env = '/api/v1/environments/'
const conflict = [409, 'RECONFIRM_REQUIRED']
const invalid = [400, 'INVALID_REQUEST']
const unavailable = [503, 'CAPABILITY_UNAVAILABLE']
const forbidden = [403, 'FORBIDDEN']
const invisible = [404, 'NOT_VISIBLE']
const ref = (agentId, agentVersion = 1) => ({ agentId, agentVersion })
const binding = (environmentId, environmentVersion = 1) => ({ environmentId, environmentVersion })
const draft = (agentId, environmentId, revision = 0, collaborators = []) => ({
  agentId,
  name: '审批助手 ' + agentId,
  revision,
  collaborators,
  ...(environmentId && binding(environmentId)),
})
const step = (agentId, environmentId, sandbox, harness, agentVersion = 1, environmentVersion = 1) => ({
  agentId,
  agentVersion,
  environmentId,
  environmentVersion,
  suiteId: sandbox + '-' + harness,
  suiteVersion: 'v1',
  sandbox,
  harness,
  storageMode: 'volume',
})

async function setup(t, backend) {
  const f = await fixture(t, backend)
  f.config.actors.push(
    user('org', 'ADMIN'),
    user('org', 'READER', 'reader', false, false),
    user('org', 'KB_READER', 'kb-reader', false, true),
    user('other', 'OTHER'),
    { ...user('org', 'OTHER_TEAM', 'other-admin'), team: 'engineering' },
  )
  const { data, save } = configureEnvironments(f, backend)
  const catalog = (token) => f.ok(env + 'catalog', {}, token)
  return { f, data, save, catalog }
}

async function matrix(t, backend) {
  const { f, catalog } = await setup(t, backend)
  await f.start()
  const { ok, reject } = f
  await reject(401, 'UNAUTHENTICATED', env + 'catalog', {}, null)
  await reject(...forbidden, env + 'catalog', {}, 'READER')
  await reject(...invalid, env + 'catalog', { tenant: 'org' })
  const first = await catalog()
  assert.deepEqual(first.agents, [])
  assert.deepEqual(first.environments, [])
  assert.equal(first.suites.length, 4)
  for (const [index, s] of first.suites.entries()) {
    const sandbox = index < 2 ? 'aliyun' : 'opensandbox',
      harness = index % 2 ? 'dsh' : 'codex'
    const environmentId = 'work' + index,
      agentId = 'agent' + index
    assert.deepEqual(s, {
      suiteId: sandbox + '-' + harness,
      suiteVersion: 'v1',
      sandbox,
      harness,
      storageMode: 'volume',
      maxSteps: 50,
    })
    assert.deepEqual(await createEnvironment(f, environmentId, sandbox, harness), {
      ...binding(environmentId),
      revision: 1,
    })
    assert.deepEqual(await createAgent(f, agentId, environmentId), { ...ref(agentId), revision: 2 })
    assert.deepEqual(await ok(env + 'resolve', ref(agentId), 'READER'), {
      bindings: [step(agentId, environmentId, sandbox, harness)],
    })
  }
  const snapshot = await catalog()
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /fixture-|accountScope|scopeHash|proofRef|startupRef|signed_spec/,
  )
  await reject(...forbidden, env + 'resolve', ref('agent0'), 'KB_READER')
  await reject(...forbidden, env + 'publish', { agentId: 'agent0', revision: 1 }, 'READER')
  await reject(...invisible, env + 'resolve', ref('agent0'), 'OTHER')
  await reject(...invisible, env + 'resolve', ref('agent0'), 'OTHER_TEAM')
  assert.deepEqual(await catalog('OTHER_TEAM'), { suites: [], environments: [], agents: [] })
  for (const extra of [
    { sandbox: 'aliyun' },
    { harness: 'dsh' },
    { environmentId: 'work1' },
    { tenant: 'org' },
    { suiteId: 'opensandbox-codex' },
    { team: 'sales' },
    { collaborators: [] },
    { storageMode: 'copy' },
  ]) {
    await reject(...invalid, env + 'resolve', { ...ref('agent0'), ...extra })
  }
  await f.start()
  assert.deepEqual(await catalog(), snapshot)
  f.sql((db) => {
    for (const table of [
      'm_runtime_suite',
      'm_suite_check',
      'm_suite_release',
      'm_allowed_suite',
      'm_environment',
      'm_agent_release',
    ]) {
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 4)
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM m_sandbox_template').get().n, 2)
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM m_audit_event WHERE target_kind IN ('agent','environment')").get()
        .n,
      12,
    )
    assert.equal(db.prepare('SELECT count(*) AS n FROM m_execution_run').get().n, 0)
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
  })
  return snapshot
}

test('PF10 / DA03 · 两套后端独立登记四种组合，按团队授权，重启读回同样的版本', async (t) => {
  const traces = []
  for (const backend of backends) traces.push(await matrix(t, backend))
  assert.deepEqual(traces[0], traces[1])
})

for (const backend of backends) {
  test(backend + ' · PF10 旧版不随默认、同名新版和协作方新版改变，停用阻断必经路径', async (t) => {
    const { f, catalog } = await setup(t, backend)
    await f.start()
    const { ok, reject } = f
    const unbound = await ok(env + 'draft', draft('empty'))
    await reject(...conflict, env + 'publish', unbound)
    assert.deepEqual((await catalog()).agents[0].draft, {
      name: '审批助手 empty',
      collaborators: [],
      useKnowledge: false,
    })
    await reject(...invalid, env + 'draft', { ...draft('bad'), environmentVersion: 1 })
    await reject(...invalid, env + 'draft', { ...draft('bad'), environmentId: 'first' })
    await reject(...invalid, env + 'draft', { ...draft('bad'), useKnowledge: 'false' })
    await reject(...invalid, env + 'draft', { ...draft('bad'), tenant: 'other' })
    await reject(...invisible, env + 'draft', draft('bad', 'missing'))
    const body = {
      environmentId: 'first',
      name: '核对',
      stepLimit: 12,
      suiteId: 'opensandbox-codex',
      suiteVersion: 'v1',
      expectedVersion: 0,
    }
    await reject(...invalid, env + 'create', { ...body, stepLimit: 51 })
    await reject(...unavailable, env + 'create', { ...body, suiteId: 'foreign-suite' })
    await reject(...invalid, env + 'create', { ...body, harness: 'dsh' })
    const attempts = await Promise.all([f.call(env + 'create', body), f.call(env + 'create', body)])
    assert.deepEqual(attempts.map((a) => a.status).sort(), [200, 409])
    const early = await createEnvironment(f, 'second', 'aliyun', 'dsh')
    const late = await createEnvironment(f, 'first', 'opensandbox', 'codex', 1, 8)
    assert.equal(late.environmentVersion, 2)
    await ok(env + 'default', early)
    await reject(...conflict, env + 'retire', early)
    const B = await createAgent(f, 'B', 'second')
    const A = await createAgent(f, 'A', 'first', [ref('B')])
    await reject(...invalid, env + 'draft', draft('A', 'first', A.revision, [ref('A')]))
    await reject(...invalid, env + 'draft', draft('B', 'first', B.revision, [ref('A')]))
    await reject(...invalid, env + 'draft', draft('C', 'first', 0, [ref('B'), ref('B')]))
    await reject(...invisible, env + 'draft', draft('C', 'first', 0, [ref('B', 7)]))
    await ok(env + 'default', late)
    const { environments } = await catalog()
    assert.deepEqual(
      environments.filter((e) => e.isDefault).map((e) => e.environmentVersion),
      [2],
    )
    assert.equal(environments.find((e) => e.environmentId === 'second').revision, 3)
    const old = {
      bindings: [step('A', 'first', 'opensandbox', 'codex'), step('B', 'second', 'aliyun', 'dsh')],
    }
    assert.deepEqual(await ok(env + 'resolve', ref('A'), 'READER'), old)
    await createAgent(f, 'B', 'first', [], B.revision, 2)
    await createAgent(f, 'A', 'first', [ref('B', 2)], A.revision, 2)
    await reject(...conflict, env + 'draft', draft('A', 'first', A.revision))
    const current = {
      bindings: [
        step('A', 'first', 'opensandbox', 'codex', 2, 2),
        step('B', 'first', 'opensandbox', 'codex', 2, 2),
      ],
    }
    assert.deepEqual(await ok(env + 'resolve', ref('A')), old)
    assert.deepEqual(await ok(env + 'resolve', ref('A', 2)), current)
    const { agents } = await catalog()
    assert.deepEqual(
      agents.find((x) => x.agentId === 'A').releases.map((x) => x.collaborators),
      [[ref('B', 2)], [ref('B')]],
    )
    const blocked = await ok(env + 'draft', draft('pending', 'second'))
    await ok(env + 'retire', { ...early, revision: 3 })
    await reject(...unavailable, env + 'draft', draft('C', 'second'))
    await reject(...unavailable, env + 'publish', blocked)
    await reject(...unavailable, env + 'resolve', ref('A'))
    await reject(...conflict, env + 'default', { ...early, revision: 4 })
    await ok(env + 'revoke', { ...early, revision: 4 })
    await reject(...conflict, env + 'retire', { ...early, revision: 5 })
    assert.deepEqual(await ok(env + 'resolve', ref('A', 2)), current)
    assert.equal((await catalog()).environments.find((e) => e.environmentId === 'second').state, 'revoked')
    f.sql((db) => {
      assert.equal(db.prepare("SELECT count(*) AS n FROM m_agent_release WHERE agent_id='A'").get().n, 2)
      assert.equal(db.prepare("SELECT count(*) AS n FROM m_agent WHERE agent_id IN ('C','bad')").get().n, 0)
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
    })
  })

  test(backend + ' · PF10 缺失或失效证明不得开放，撤销历史不可回退，同版新证明重新核验', async (t) => {
    const { f, catalog, data, save } = await setup(t, backend)
    const { ok, reject } = f
    const original = structuredClone(data.suites[0])
    const target = () => data.suites[0]
    data.suites[0].check.recovery = 'unverified'
    data.suites[1].check.cleanup = false
    data.suites[2].check.build = 'another-build'
    data.suites[2].check.scopeHash = scopeHash(data.suites[2])
    data.suites[3].mountProfile = 'another-mount'
    save()
    await f.start()
    assert.deepEqual((await catalog()).suites, [])
    data.suites[0] = structuredClone(original)
    save()
    await createEnvironment(f, 'one', 'aliyun', 'codex')
    await createAgent(f, 'live', 'one')
    const waiting = await ok(env + 'draft', draft('pending', 'one'))
    const expectBlocked = async () => {
      save()
      await reject(...unavailable, env + 'resolve', ref('live'))
      assert.equal((await catalog()).environments[0].usable, false)
    }
    target().check.expiresAt = Date.now() - 1
    await expectBlocked()
    data.suites[0] = structuredClone(original)
    target().imageDigest = 'f'.repeat(64)
    target().check.scopeHash = scopeHash(target())
    await expectBlocked()
    data.suites[0] = structuredClone(original)
    target().release = { sequence: 2, action: 'revoke', proofRef: 'recall-2' }
    await expectBlocked()
    data.suites[0] = structuredClone(original)
    await expectBlocked()
    target().release = { sequence: 3, action: 'publish', proofRef: 'recheck-3' }
    target().check.proofRef = 'proof-3'
    save()
    await reject(...conflict, env + 'publish', waiting)
    await ok(env + 'resolve', ref('live'))
    const grant = data.grants[0]
    grant.revision = 2
    grant.enabled = false
    await expectBlocked()
    grant.revision = 1
    grant.enabled = true
    await expectBlocked()
    grant.revision = 3
    grant.teams[0].actors = []
    save()
    await reject(...forbidden, env + 'resolve', ref('live'), 'READER')
    await ok(env + 'resolve', ref('live'))
    f.sql((db) => {
      assert.deepEqual(
        db
          .prepare("SELECT action FROM m_suite_release WHERE suite_id='aliyun-codex' ORDER BY release_no")
          .all()
          .map((row) => row.action),
        ['publish', 'revoke', 'publish'],
      )
      assert.equal(db.prepare('SELECT count(*) AS n FROM m_execution_run').get().n, 0)
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM m_agent_release WHERE agent_id='pending'").get().n,
        0,
      )
    })
    delete f.env.MIRA_ENVIRONMENTS_CONFIG
    await f.start()
    assert.deepEqual((await catalog()).suites, [])
    await reject(...unavailable, env + 'resolve', ref('live'))
  })

  test(backend + ' · PF10 使用知识库由 Agent 版本决定，未接入、停用及凭证变更都需拦截', async (t) => {
    const { f, catalog } = await setup(t, backend)
    const source = mapping('org', 'dify', f.upstream)
    f.config.sources.push(source)
    f.setProvider(() => ({ response: hit('dify', source.dataset) }))
    await f.start()
    const { ok, reject } = f
    await createEnvironment(f, 'one', 'opensandbox', 'dsh')
    const enabled = { ...draft('knowledge', 'one'), useKnowledge: true }
    await reject(...unavailable, env + 'draft', enabled)
    await ok('bind', { sourceId: 'guide', requestId: 'initial' })
    const preparing = await ok(env + 'draft', enabled)
    assert.equal((await catalog()).agents[0].draft.useKnowledge, true)
    source.proof = 'changed'
    f.save()
    await reject(...unavailable, env + 'publish', preparing)
    source.proof = 'revision1'
    f.save()
    await ok(env + 'publish', preparing)
    assert.equal((await catalog()).agents[0].releases[0].useKnowledge, true)
    assert.equal(
      f.sql((db) => db.prepare("SELECT use_kb FROM m_agent_release WHERE agent_id='knowledge'").get().use_kb),
      1,
    )
    await ok('disable', { revision: 1 })
    await reject(...unavailable, env + 'resolve', ref('knowledge'))
    await reject(...unavailable, env + 'draft', { ...enabled, revision: 2 })
    await createAgent(f, 'independent', 'one')
    await ok(env + 'resolve', ref('independent'))
  })

  test(backend + ' · PF10 套件缺证时仍记撤权，错误复用模板不占用待发布版本', async (t) => {
    const { f, data, save, catalog } = await setup(t, backend)
    await f.start()
    assert.equal((await catalog()).suites.length, 4)
    const original = structuredClone(data)
    data.suites[0].check.allocation = false
    data.grants[0].revision = 2
    data.grants[0].enabled = false
    save()
    assert.equal((await catalog()).suites.length, 3)
    data.suites = structuredClone(original.suites)
    data.grants = structuredClone(original.grants)
    save()
    assert.equal((await catalog()).suites.length, 3)

    const next = { ...structuredClone(data.suites[0]), suiteVersion: 'v2', imageDigest: 'b'.repeat(64) }
    next.check.scopeHash = scopeHash(next)
    data.suites.push(next)
    data.grants.push({ ...data.grants[0], suiteVersion: 'v2' })
    save()
    assert.equal((await catalog()).suites.length, 3)
    assert.equal(
      f.sql((db) => db.prepare("SELECT count(*) AS n FROM m_runtime_suite WHERE suite_ver='v2'").get().n),
      0,
    )
    next.imageDigest = original.suites[0].imageDigest
    next.check.scopeHash = scopeHash(next)
    save()
    const current = await catalog()
    assert.equal(current.suites.length, 4)
    assert.equal(current.suites.at(-1).suiteVersion, 'v2')
  })
}
