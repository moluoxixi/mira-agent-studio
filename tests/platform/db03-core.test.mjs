import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { db03Fixture } from './db03-fixture.mjs'

test('DB03 | missing capability prerequisites fail before acquiring the writer or creating storage', async (t) => {
  const f = await db03Fixture(t)
  for (const selection of [
    ['sp1'],
    ['access', 'budget', 'creation'],
    ['access', 'catalogops'],
    ['access', 'capabilities'],
    ['access', 'onboarding'],
    ['access', 'budget', 'model', 'content', 'runtime', 'release', 'jobs', 'siteedit'],
  ]) {
    f.config.capabilities = selection
    await f.refuseStart()
    for (const suffix of ['', '.writer', '.witness'])
      assert.equal(existsSync(f.database + suffix), false, selection.join(',') + suffix)
  }
  f.config.capabilities = ['sp1', 'access']
  await f.start()
  await f.stop()
  await f.start()
})

test('DB03 | each catalog source can be the only enabled source', async (t) => {
  for (const source of [['content'], ['budget', 'model', 'knowledge'], ['enterprise', 'onboarding']]) {
    const f = await db03Fixture(t)
    f.config.capabilities = ['catalogops', 'catalog', 'capabilities', ...source, 'access']
    await f.start()
    assert.equal((await f.ok('/api/v1/spaces/list')).settingsRevision, 1)
    await f.stop()
  }
})

test('DB03 | both installers enforce the published graph including disabled domains on reopen', async (t) => {
  const f = await db03Fixture(t)
  const file = join(f.dir, 'spec/control/capabilities.json')
  const graph = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(Object.keys(graph).length, 23)
  await f.start()
  await f.stop()
  const state = () => [f.database, f.database + '.witness'].map((path) => digest(readFileSync(path)))
  const original = state()
  for (const change of [
    { budget: { allOf: ['content'] } },
    { catalog: { allOf: ['catalogops'] }, catalogops: { allOf: ['catalog'] } },
    { capabilities: { anyOf: ['content', 'catalog'] } },
    { capabilities: { anyOf: [] } },
    { runtime: { allOf: ['missing'] } },
    { knowledge: { allOf: ['model', 'model'] } },
    { model: { allOf: ['access'], anyOf: ['budget', 'runtime'] } },
    { upgrade: undefined },
    { extra: { allOf: ['access'] } },
  ]) {
    writeFileSync(file, JSON.stringify({ ...graph, ...change }))
    await f.refuseStart()
    assert.deepEqual(state(), original)
  }
  writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(graph).reverse())))
  await f.start()
  assert.equal((await f.ok('/api/v1/spaces/list')).settingsRevision, 1)
})

test('T74 | incomplete and incompatible profiles cannot create a control store or a second login service', async (t) => {
  const f = await db03Fixture(t)
  const valid = structuredClone(f.config)
  for (const change of [
    { schemaVersion: undefined },
    { schemaVersion: 'DB01' },
    { dialect: 'postgres' },
    { keyEnv: 'ABSENT' },
  ]) {
    Object.assign(f.config, valid, change)
    await f.refuseStart()
  }
  // The removed version-1 bootstrap was valid without schemaVersion.
  for (const field of Object.keys(f.config)) delete f.config[field]
  Object.assign(f.config, {
    version: 1,
    keyEnv: 'MIRA_TEST_DATA_KEY',
    allowLoopback: true,
    timeoutMs: 3000,
    actors: [
      {
        tenant: 'north',
        team: 'sales',
        actor: 'admin',
        admin: true,
        read: true,
        tokenEnv: 'TEST_NORTH_ADMIN',
      },
    ],
    sources: [],
  })
  await f.refuseStart()
  for (const field of Object.keys(f.config)) delete f.config[field]
  Object.assign(f.config, valid)
  await f.refuseStart({ MIRA_PLATFORM_CONFIG: undefined })
  await f.refuseStart({ MIRA_PLATFORM_DB: undefined })
  const home = join(f.dir, 'store')
  const alias = join(f.dir, 'alias')
  mkdirSync(home)
  symlinkSync(home, alias, 'junction')
  const file = join(home, 'control.db')
  await f.refuseStart({ MIRA_PLATFORM_DB: file, MIRA_DB03_WITNESS_DB: join(alias, 'control.db') })
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(file + '.writer'), false)
  for (const suffix of ['', '.witness', '.authorization', '.writer'])
    assert.equal(existsSync(f.database + suffix), false)
  await f.start()
  for (const path of ['/api/start', '/api/login', '/api/business', '/api/agent-tools']) {
    const r = await f.call(path)
    assert.equal(r.status, 404)
  }
})

test('T31/T48 | a page boundary inside one millisecond never drops audit, alert or billing rows', async (t) => {
  const f = await db03Fixture(t)
  f.config.tenants[0].members
    .find((m) => m.actor === 'reader')
    .permissions.push('audit.list', 'budget.alerts', 'budget.ledger')
  await f.start()
  await f.stop()
  // An isolated imported history has the same clock reading for an entire batch.
  const stamp = Date.now()
  f.sql((db) => {
    db.exec(
      "INSERT INTO m_price_version(tenant_id,purpose,revision,unit,currency) VALUES('north','paging',1,'E8','CNY')",
    )
    const bill = db.prepare(`INSERT INTO m_metered_call(tenant_id,origin_key,purpose,producer,payer,
      price_rev,rule_rev,max_e8,state,reserved_ms) VALUES('north',?,'paging','admin','admin',1,1,0,'released',?)`)
    const alarm = db.prepare("INSERT INTO m_usage_alert VALUES('north',?,1,?,'limit',?)")
    const audit = db.prepare(
      "INSERT INTO m_audit_event VALUES('north',?,'paging',?,'digest',X'01','receipt',?)",
    )
    db.exec('BEGIN IMMEDIATE')
    for (let i = 0; i < 104; i++) {
      const time = i === 103 ? stamp - 1 : stamp
      bill.run('private-origin-' + i, time)
      alarm.run('notice-' + i, 'ref-' + i, time)
      audit.run(i % 2 ? 'admin' : 'reader', 'request-' + Math.floor(i / 2), time)
    }
    db.exec('COMMIT')
  }, false)
  await f.start()
  for (const [route, field, identity] of [
    ['audit/list', 'occurredMs', 'traceId'],
    ['budget/ledger', 'reservedMs', 'reference'],
    ['budget/alerts', 'createdAt', 'alertId'],
  ]) {
    const path = '/api/v1/' + route
    const first = (await f.ok(path, {}, 'reader')).items
    assert.equal(first.length, 100)
    const after = first.at(-1)[identity]
    assert.equal(first.at(-1)[field], stamp)
    const last = (await f.ok(path, { before: stamp, after }, 'reader')).items
    assert.equal(last.length, 4)
    assert.equal(last.at(-1)[field], stamp - 1)
    const all = [...first, ...last]
    assert.equal(new Set(all.map((row) => row[identity])).size, 104)
    assert.doesNotMatch(JSON.stringify(all), /private-origin-|request-/)
    await f.reject(409, 'SOURCE_MISMATCH', path, { before: stamp - 1, after }, 'reader')
    await f.reject(400, 'INVALID_REQUEST', path, { after }, 'reader')
    assert.equal((await f.ok(path, { before: stamp }, 'reader')).items.length, 1)
  }
})

test('T01 | DB03 ignores an unrelated legacy authorization store and never serves its sessions', async (t) => {
  const f = await db03Fixture(t)
  const store = f.database + '.authorization'
  const legacy = Buffer.from('unrelated-legacy-login-state')
  writeFileSync(store, legacy, { flag: 'wx', mode: 0o600 })
  await f.start()
  const endpoint = '/api/v1/session'
  assert.equal((await f.ok(endpoint)).tenant, 'north')
  assert.equal((await f.ok(endpoint, {}, 'southAdmin')).tenant, 'south')
  const response = await fetch(f.base + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: 'mira_db03=legacy-session' },
    body: '{}',
  })
  assert.equal(response.status, 401)
  await f.stop()
  assert.deepEqual(readFileSync(store), legacy)
})

test('T00 | DB03 reopens, rejects a second writer, foreign installations and untrusted credentials', async (t) => {
  const f = await db03Fixture(t)
  await f.start()
  const path = '/api/v1/session'
  const profile = await fetch(f.base + '/api/v1/profile')
  assert.deepEqual(await profile.json(), { schemaVersion: 'DB03', backend: f.backend })
  await f.reject(401, 'UNAUTHENTICATED', path, {}, null)
  const actor = await f.ok(path)
  assert.equal((await f.ok('/api/v1/integration/status')).source, 'rehearsal')
  await f.reject(403, 'FORBIDDEN', '/api/v1/audit/list', {}, 'reader')
  await f.reject(403, 'FORBIDDEN', '/api/v1/spaces/candidates', {}, 'reader')
  assert.deepEqual(
    (await f.ok('/api/v1/spaces/candidates')).items.map((item) => item.actor),
    ['admin', 'reader', 'reviewer'],
  )
  assert.equal(actor.tenant, 'north')
  assert.equal(actor.space, 'sales')
  assert.equal((await f.ok(path, {}, 'admin', '@personal')).space, null)
  assert.equal(actor.permissions.includes('enterprise.admin'), false)
  assert.equal(actor.permissions.includes('spaces.mode'), false)
  const check = (expected) =>
    fetch(f.base + path, {
      method: 'POST',
      headers: { ...f.headers(), ...expected },
      body: '{}',
    })
  const bound = { 'X-Mira-User': 'admin', 'X-Mira-Tenant': 'north', 'X-Mira-Identity-Epoch': '1' }
  assert.equal((await check(bound)).status, 200)
  assert.equal((await check({ 'X-Mira-User': 'admin' })).status, 401)
  for (const name of Object.keys(bound)) assert.equal((await check({ ...bound, [name]: '2' })).status, 401)
  assert.equal('team' in actor, false)
  assert.equal((await f.ok(path, {}, 'southAdmin')).tenant, 'south')
  await f.refuseStart()
  await f.stop()
  const id = f.config.installationId
  f.config.installationId = 'other'
  await f.refuseStart()
  f.config.installationId = id
  await f.start()
  assert.deepEqual(await f.ok(path), actor)
})

test('T32 | a stale control copy cannot roll back the independent recovery cutoff', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['content'] })
  await f.start()
  await f.stop()
  const { copyFileSync } = await import('node:fs')
  const stale = f.database + '.stale'
  copyFileSync(f.database, stale)
  await f.start()
  await f.ok('/api/v1/souls/save', {
    id: 'cut',
    requestId: 'audit-cut',
    expectedRevision: 0,
    title: '核验',
    body: '审核材料',
  })
  await f.stop()
  copyFileSync(stale, f.database)
  await f.refuseStart()
})

test('T02 | same-name spaces, membership epochs, one owner and stale revisions', async (t) => {
  const f = await db03Fixture(t)
  await f.start()
  const root = '/api/v1/spaces/'
  const name = '北区'
  const create = { requestId: 'create', name, owner: 'admin' }
  const one = await f.ok(root + 'create', create)
  const audit = await f.ok('/api/v1/audit/list')
  assert.ok(audit.items.some((item) => item.action === 'spaces.create'))
  assert.doesNotMatch(JSON.stringify(audit), /北区|receipt|credentials|token/i)
  const two = await f.ok(root + 'create', { ...create, requestId: 'again' })
  const other = await f.ok(root + 'create', { ...create, requestId: 'private', owner: 'reader' })
  const spaces = (await f.ok(root + 'list')).items
  assert.equal(spaces.find((row) => row.spaceId === other.spaceId).isMember, 0)
  assert.equal(spaces.find((row) => row.spaceId === one.spaceId).isMember, 1)
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'admin', other.spaceId)
  assert.notEqual(one.spaceId, two.spaceId)
  assert.deepEqual(await f.ok(root + 'create', create), one)
  await f.reject(409, 'SUBMISSION_CONFLICT', root + 'create', { ...create, name: '西区' })
  await f.reject(403, 'FORBIDDEN', root + 'create', create, 'reader')
  const command = { spaceId: one.spaceId, actor: 'reader', requestId: 'add', expectedRevision: 1 }
  const added = await f.ok(root + 'add', command)
  assert.equal(added.revision, 2)
  const transfer = { ...command, requestId: 'transfer', expectedRevision: 2 }
  const outcomes = await Promise.all([
    f.call(root + 'transfer', transfer),
    f.call(root + 'transfer', { ...transfer, requestId: 'racing' }),
  ])
  assert.deepEqual(outcomes.map((i) => i.status).sort(), [200, 409])
  const assignments = f.sql((db) =>
    db
      .prepare(
        "SELECT from_member,to_member FROM m_handover WHERE tenant_id='north' AND kind='space' AND resource_id=?",
      )
      .all(one.spaceId),
  )
  assert.deepEqual(
    assignments.map((row) => [row.from_member, row.to_member]),
    [['admin', 'reader']],
  )
  await f.ok(root + 'remove', { ...command, requestId: 'remove', expectedRevision: 3 })
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader', one.spaceId)
  await f.ok(root + 'add', { ...command, requestId: 'add2', expectedRevision: 4 })
  const members = await f.ok(root + 'members', { spaceId: one.spaceId })
  assert.deepEqual(
    members.items.find((m) => m.actor === 'reader'),
    { actor: 'reader', role: 'member', epoch: 2 },
  )
  await f.reject(403, 'FORBIDDEN', root + 'appoint', {
    ...command,
    actor: 'admin',
    requestId: 'self',
    expectedRevision: 5,
  })
  await f.ok(root + 'appoint', { ...command, requestId: 'replacement', expectedRevision: 5 })
  await f.reject(404, 'NOT_VISIBLE', root + 'members', { spaceId: one.spaceId }, 'southAdmin')
  assert.equal((await f.ok('/api/v1/session', {}, 'reader', 'store')).space, 'store')
})

test('T02/T04 | adding model defaults preserves spaces and rejects partial or foreign references', async (t) => {
  const { businessPermissions, modelServer, modelsPath, prepareModel, probe } =
    await import('./db03-model-helper.mjs')
  const f = await db03Fixture(t)
  await f.start()
  const path = '/api/v1/spaces/'
  await f.ok(path + 'create', { requestId: 'new', name: '试点空间', owner: 'admin' })
  const original = await f.ok(path + 'list')
  await f.stop()
  assert.equal(
    f.sql((db) => db.prepare("SELECT 1 FROM sqlite_schema WHERE name='m_model_config'").get()),
    undefined,
  )
  f.config.capabilities.push('model')
  businessPermissions(f)
  await modelServer(t, f)
  await f.start()
  assert.deepEqual(await f.ok(path + 'list'), original)
  await prepareModel(f)
  await f.ok(modelsPath + 'setDefault', { ...probe, settingsRevision: 1 })
  assert.equal((await f.ok(modelsPath + 'list')).defaultModel.id, 'basic')
  assert.deepEqual(await f.ok(path + 'list'), original)
  await f.stop()
  f.sql((db) => {
    const change = db.prepare(
      'UPDATE m_tenant_settings SET default_model_id=?,default_model_ver=? WHERE tenant_id=?',
    )
    assert.throws(() => change.run('basic', 1, 'south'), /inactive default/)
    assert.throws(() => change.run(null, 1, 'north'), /CHECK constraint/)
    assert.throws(() => change.run('basic', null, 'north'), /inactive default|CHECK constraint/)
  }, false)
  await f.start()
  assert.deepEqual(await f.ok(path + 'list'), original)
  assert.equal((await f.ok(modelsPath + 'list')).defaultModel.id, 'basic')
})

test('T02 | a second account for the same person cannot self-promote or claim an owner vacancy', async (t) => {
  const f = await db03Fixture(t)
  for (const member of f.config.tenants[0].members)
    if (['reader', 'admin'].includes(member.actor)) member.personId = 'same-person'
  await f.start()
  const path = '/api/v1/spaces/'
  const command = { spaceId: 'sales', actor: 'reader', expectedRevision: 1 }
  await f.reject(403, 'FORBIDDEN', path + 'role', { ...command, requestId: 'role', role: 'manager' })
  await f.reject(403, 'FORBIDDEN', path + 'transfer', { ...command, requestId: 'transfer' })
  await f.ok(path + 'remove', { ...command, actor: 'admin', requestId: 'remove' })
  await f.reject(403, 'FORBIDDEN', path + 'appoint', {
    ...command,
    requestId: 'appoint',
    expectedRevision: 2,
  })
  await f.ok(path + 'appoint', { ...command, requestId: 'replace', actor: 'reviewer', expectedRevision: 2 })
  assert.equal((await f.ok(path + 'list')).items.find((row) => row.spaceId === 'sales').owner, 'reviewer')
})

const digest = (data) => createHash('sha256').update(data).digest('hex')

test('MCP AI | creation upgrade preserves existing revisions, linked plans and the reservation index', async (t) => {
  const { workflow, allow } = await import('./db03-journey.mjs')
  const { begin, creation } = await import('./db03-creation.mjs')
  const f = await db03Fixture(t, { capabilities: [...workflow, 'creation'] })
  allow(f, 'admin', 'creation', 'start read')
  allow(f, 'admin', 'agents', 'save draft')
  const manifest = join(f.dir, 'spec/control/manifest.json')
  const current = readFileSync(manifest, 'utf8')
  const old = JSON.parse(current)
  assert.ok(old.files.some(({ name }) => name === 'domains/creation/004.sql'))
  old.files = old.files.filter(({ name }) => name !== 'domains/creation/004.sql')
  writeFileSync(manifest, JSON.stringify(old))
  await f.start()
  await f.ok(creation + 'start', begin)
  await f.stop()
  const rows = (db) => db.prepare('SELECT * FROM m_creation ORDER BY revision').all()
  const before = f.sql(rows)
  f.sql(
    (db) =>
      db.exec(`INSERT INTO m_matching_plan
    SELECT tenant_id,space_id,actor,creation_id,1,'old-plan',revision,0,identity_epoch,membership_epoch,
           content_id,changed_ms FROM m_creation`),
    false,
  )
  writeFileSync(manifest, current)
  await f.start()
  assert.equal((await f.ok(creation + 'read', { creationId: begin.creationId })).goal, begin.goal)
  await f.stop()
  assert.deepEqual(f.sql(rows), before)
  f.sql((db) => {
    assert.equal(db.prepare('SELECT plan_id FROM m_matching_plan').get().plan_id, 'old-plan')
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ix_creation_reservation'").get())
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  })
})

test('PF07 DB03 | clean install, independent migration closure and additive upgrade', async (t) => {
  const f = await db03Fixture(t)
  f.config.capabilities = ['access']
  const location = join(f.dir, 'spec/control')
  const plan = JSON.parse(readFileSync(join(location, 'manifest.json'), 'utf8'))
  const schema = (db) =>
    db
      .prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")
      .all()
      .map(({ type, name, sql }) => [type, name, sql])
  const expected = new DatabaseSync(':memory:')
  t.after(() => expected.close())
  const active = new Set(['core', 'access'])
  for (const entry of plan.files) {
    if (!active.has(entry.name.split('/')[1])) continue
    const sql = readFileSync(join(location, entry.name), 'utf8')
    assert.equal(digest(sql), entry.sha256)
    if (!entry.name.endsWith('/statements.sql')) expected.exec(sql)
  }
  await f.start()
  await f.stop()
  assert.deepEqual(f.sql(schema), schema(expected))
  const installed = f.sql((db) => db.prepare('SELECT * FROM m_installation').get())
  assert.equal(installed.backend, f.backend)
  assert.equal(installed.format_no, 3)
  assert.equal(installed.capabilities, 'access,core')
  assert.equal(existsSync(f.database + '.authorization'), false)
  const old = readFileSync(join(location, 'domains/access/001.sql'), 'utf8')
  appendFileSync(join(location, 'domains/access/001.sql'), '-- drift')
  await f.refuseStart()
  writeFileSync(join(location, 'domains/access/001.sql'), old)
  const entry = plan.files.findIndex((item) => item.name === 'domains/access/statements.sql')
  const next =
    'domains/access/' + String(Number(plan.files[entry - 1].name.slice(-7, -4)) + 1).padStart(3, '0') + '.sql'
  const sql = 'CREATE INDEX ix_approved_space_name ON m_space(tenant_id,name);\n'
  writeFileSync(join(location, next), sql)
  plan.files.splice(entry, 0, { name: next, sha256: digest(sql) })
  writeFileSync(join(location, 'manifest.json'), JSON.stringify(plan))
  expected.exec(sql)
  for (let i = 0; i < 2; i++) {
    await f.start()
    await f.stop()
    assert.deepEqual(f.sql(schema), schema(expected))
    assert.equal(
      f.sql((db) => db.prepare('SELECT installed_ms FROM m_installation').get().installed_ms),
      installed.installed_ms,
    )
  }
  f.config.capabilities.push('budget', 'model')
  await f.start()
  assert.equal((await f.ok('/api/v1/spaces/list')).settingsRevision, 1)
  await f.stop()
  f.sql((db) => {
    assert.throws(() =>
      db.exec("UPDATE m_tenant_settings SET default_model_id='foreign' WHERE tenant_id='north'"),
    )
    assert.throws(() =>
      db.exec(
        "UPDATE m_tenant_settings SET default_model_id='foreign',default_model_ver=2 WHERE tenant_id='north'",
      ),
    )
  }, false)
})

const grantAdditions = ['release/003.sql', 'jobs/003.sql', 'budget/003.sql', 'budget/004.sql']

// The archived 001/002 schema predates sponsor, recipient and charging scopes. Make a disposable
// installation with only its compatible named queries. No released DDL is edited or rehashed.
function priorGrantPlan(f) {
  const root = join(f.dir, 'spec/control')
  const path = join(root, 'manifest.json')
  const current = readFileSync(path, 'utf8')
  const plan = JSON.parse(current)
  const originals = new Map()
  assert.equal(
    plan.files.filter((entry) => grantAdditions.includes(entry.name.slice('domains/'.length))).length,
    grantAdditions.length,
  )
  plan.files = plan.files.filter(({ name }) => {
    const migration = /^domains\/(?:release|jobs|budget)\/(\d{3})\.sql$/.exec(name)
    return !migration || Number(migration[1]) <= 2
  })
  for (const entry of plan.files) {
    if (
      ![
        'domains/jobs/statements.sql',
        'domains/release/statements.sql',
        'domains/budget/statements.sql',
      ].includes(entry.name)
    )
      continue
    const file = join(root, entry.name)
    const original = readFileSync(file, 'utf8')
    assert.equal(digest(original), entry.sha256)
    originals.set(file, original)
    const earlier = original
      .replaceAll('COALESCE(resource_kind, dimension) AS dimension', 'dimension')
      .split(/(?=^-- name: )/m)
      .filter(
        (block) =>
          !/^-- name: grant\.issue\s|\b(?:m_job_recipient|m_basis_sponsorship|sponsor_space|m_charge_basis|scoped_agent|resource_kind|m_test_curation)\b/.test(
            block,
          ),
      )
      .join('')
    writeFileSync(file, earlier)
    entry.sha256 = digest(earlier)
  }
  writeFileSync(path, JSON.stringify(plan))
  return () => {
    for (const [file, original] of originals) writeFileSync(file, original)
    writeFileSync(path, current)
  }
}

// Synthetic, stopped-installation history. No agent execution, remote connection or dispatch.
function addArchivedJobs(db) {
  const hash = digest('archived')
  db.exec(`
    PRAGMA foreign_keys=ON;
    BEGIN IMMEDIATE;
    INSERT INTO m_tenant_content VALUES('north','body','archive','${hash}',X'01',1);
    INSERT INTO m_connection VALUES('north','old-connection',1,'disabled');
    INSERT INTO m_connection_version VALUES('north','old-connection',1,'local','old-target','${hash}',1);
    INSERT INTO m_model_config VALUES('north','old-model',1,'old-connection',1,'archived',512,64,'${hash}','admin',1,NULL,'disabled');
    INSERT INTO m_agent VALUES('north','clerk','sales','admin',2,1);
    INSERT INTO m_agent_draft VALUES('north','draft',1,'clerk','admin','仓储核对','body','${hash}',NULL,1,1);
    INSERT INTO m_review_request VALUES('north','version','sales','agent','clerk','${hash}','admin',1,'approved','reviewer',2);
    INSERT INTO m_agent_candidate VALUES('north','version','draft',1,'clerk',1,1,'old-evidence',1,1,2);
    INSERT INTO m_agent_release VALUES('north','clerk',1,'version','仓储核对','body','${hash}','admin',1,1,'old-model',1,'old-env',1,3,NULL,'active');
    INSERT INTO m_price_version(tenant_id,purpose,revision,unit,currency) VALUES('north','archive',1,'E8','CNY');
  `)
  for (const payer of ['source', 'consumer']) {
    // The old row really has 17 columns. Neither a sponsor nor a recipient is supplied.
    db.exec(`
      INSERT INTO m_review_request VALUES('north','${payer}','sales','grant','${payer}','${hash}','admin',4,'approved','reviewer',5);
      INSERT INTO m_access_policy VALUES('north','${payer}',1,'agent','${payer}','chat','active');
      INSERT INTO m_resource_grantee VALUES('north','${payer}',1,'${payer}',1,'space','sales','active',5,4102444800000);
      INSERT INTO m_asset_access VALUES('north','${payer}','clerk',1,'${payer}','${payer}',1,'space','sales','chat','${payer}','text','text','admin',1,4,'active');
      INSERT INTO m_release_scope VALUES('north','${payer}',0,6,NULL,NULL);
      INSERT INTO m_conversation VALUES('north','${payer}','admin','sales','chat',1,'job-${payer}',7);
      INSERT INTO m_session_binding VALUES('north','${payer}','${payer}',4,'clerk',1,1,1,'chat','${payer}','text','old-env',1,NULL,NULL,NULL);
      INSERT INTO m_job VALUES('north','job-${payer}','${payer}','admin','sales','clerk',1,'${payer}','attempt-${payer}','succeeded',5,7,9,1,'chat','body',NULL,4,1,0);
      INSERT INTO m_job_attempt VALUES('north','job-${payer}','attempt-${payer}',1,'job-${payer}','succeeded',0);
      INSERT INTO m_metered_call(tenant_id,origin_key,purpose,producer,payer,space_id,price_rev,rule_rev,max_e8,state,reserved_ms,sent_ms)
        VALUES('north','job-${payer}','archive','admin','admin','sales',1,1,15,'settled',7,8);
      INSERT INTO m_usage_report VALUES('north','job-${payer}',1,'archive',12,9);
      INSERT INTO m_settlement VALUES('north','job-${payer}',1);
      INSERT INTO m_invoice_line VALUES('north','job-${payer}',1,'admin',12);
    `)
  }
  db.exec("UPDATE m_budget_ledger SET spent_e8=24 WHERE tenant_id='north'; COMMIT")
}

test('PF07 T18/T55 | grant and charge migrations retain historic payers, sessions, jobs and settled costs', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['content', 'model', 'runtime', 'release', 'jobs'] })
  f.config.tenants[0].members[0].permissions.push('grants.list')
  const restore = priorGrantPlan(f)
  await f.start()
  await f.stop()
  const before = () => f.sql((db) => db.prepare('SELECT * FROM m_installation').get())
  const installed = before()
  assert.equal(installed.backend, f.backend)
  for (const domain of ['release', 'jobs', 'budget']) {
    assert.ok(installed.baseline.includes(domain + '/002.sql@'))
  }
  for (const entry of grantAdditions) assert.ok(!installed.baseline.includes(entry + '@'))
  f.sql(addArchivedJobs, false)
  const history = () =>
    f.sql((db) =>
      [
        'm_asset_access',
        'm_conversation',
        'm_session_binding',
        'm_job',
        'm_job_attempt',
        'm_metered_call',
        'm_usage_report',
        'm_settlement',
        'm_invoice_line',
      ].map((table) => db.prepare('SELECT * FROM ' + table + ' ORDER BY 1,2').all()),
    )
  const immutable = history()
  assert.ok(immutable.every((rows) => rows.length === 2))
  for (const row of immutable[0]) {
    assert.ok(!Object.hasOwn(row, 'sponsor_space'))
    row.sponsor_space = null
  }
  for (const row of immutable[5]) {
    for (const key of [
      'scoped_agent',
      'scoped_root',
      'scoped_model',
      'scoped_job',
      'scoped_staff',
      'origin_ref',
    ]) {
      assert.ok(!Object.hasOwn(row, key))
      row[key] = null
    }
  }
  restore()
  for (let i = 0; i < 2; i++) {
    await f.start()
    const grants = (await f.ok('/api/v1/grants/list')).items
    assert.equal(grants.length, 2)
    for (const payer of ['source', 'consumer']) {
      const grant = grants.find((item) => item.basisId === payer)
      assert.equal(grant.payer, payer)
      assert.equal(grant.revision, 4)
      assert.deepEqual(grant.fields, ['text'])
      assert.ok(!('sponsorSpace' in grant || 'sponsorship' in grant))
    }
    await f.stop()
    const migrated = before()
    assert.equal(migrated.installation_id, installed.installation_id)
    assert.equal(migrated.installed_ms, installed.installed_ms)
    assert.equal(migrated.writer_epoch, installed.writer_epoch + i + 1)
    for (const entry of grantAdditions) {
      const script = readFileSync(join(f.dir, 'spec/control/domains', entry))
      assert.equal(
        migrated.baseline.split('\n').filter((key) => key === entry + '@' + digest(script)).length,
        1,
      )
    }
    assert.deepEqual(history(), immutable)
    f.sql((db) => {
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
      for (const table of ['m_basis_sponsorship', 'm_charge_basis', 'm_job_recipient'])
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0)
      assert.equal(
        db.prepare("SELECT spent_e8 FROM m_budget_ledger WHERE tenant_id='north'").get().spent_e8,
        24,
      )
    })
  }
})
