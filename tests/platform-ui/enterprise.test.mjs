import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { uid } from '@mira/runner/guards'
import { fixture, backends, user, mapping, hit, key } from '../platform/fixture.mjs'
import { application } from '../../apps/api/src/bootstrap/http.ts'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { closeStorage } from '../../apps/api/src/infrastructure/storage/storage.ts'
import { egressApi } from '../../apps/api/src/modules/connections/egress.ts'

const ids = ['TEST_STUDIO_ADMIN', 'TEST_STUDIO_READER']
async function setup(t, backend) {
  const f = await fixture(t, backend)
  const file = join(f.dir, 'workbench.json'),
    database = join(f.dir, 'workbench.db')
  const previous = Object.fromEntries([...ids, 'MIRA_STUDIO_PLATFORM'].map((k) => [k, process.env[k]]))
  delete process.env.MIRA_STUDIO_PLATFORM
  let store = new Store(database),
    server
  t.after(async () => {
    try {
      await server?.dispose()
      await closeStorage(store)
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
  const admin = uid(),
    password = key()
  store.db.prepare('INSERT INTO accounts(id,name) VALUES(?,?)').run(admin, '林悦')
  await store.editAccount(admin, { op: 'profile', name: '林悦', login: 'owner', password })
  const team = store.execute(admin, { op: 'team.create', name: '综合部' })
  const code = store.execute(admin, { op: 'invite', role: 'member', team })
  const session = await store.register({ op: 'register', code, login: 'member', name: '员工', password })
  store.logout(session.token)
  const member = session.user
  const other = store.execute(admin, { op: 'team.create', name: '未分配的团队' })
  await closeStorage(store)
  const source = mapping('org', 'ragflow', f.upstream, { browse: true })
  f.config.sources.push(source)
  f.config.actors.push(user('org', ids[0], admin), user('org', ids[1], member, false))
  f.setProvider(() => ({ response: hit(source.provider, source.dataset) }))
  const base = await f.start()
  const row = {
    workspace: team,
    tenant: 'org',
    label: '云岚',
    team: 'sales',
    libraries: { guide: '员工手册' },
    members: [
      { user: admin, tokenEnv: ids[0] },
      { user: member, tokenEnv: ids[1] },
    ],
  }
  const config = { version: 1, backend, port: Number(new URL(base).port), teams: [row] }
  const write = () => writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
  write()
  for (const id of ids) process.env[id] = f.env[id]
  process.env.MIRA_STUDIO_PLATFORM = file
  store = new Store(database, () => [
    { id: 'local', name: '本机模型', provider: 'local', ready: true, free: true, context: 8192 },
  ])
  server = await application(store, { generate: async () => ({ text: '阅读结果', tokens: 10 }) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  function client() {
    let cookie, account, workspaceScope
    async function post(path, body = {}, expected = 200, who = account) {
      const r = await fetch(origin + '/api/' + path, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
          ...(who ? { 'X-Mira-User': who } : {}),
        },
        body: JSON.stringify(body),
      })
      const out = await r.json()
      assert.equal(r.status, expected, path + ' ' + (out.message || out.code || r.status))
      assert.ok(!JSON.stringify(out).includes(f.env[ids[0]]) && !JSON.stringify(out).includes(f.env[ids[1]]))
      if (path === 'login' && r.ok) {
        account = out.me.id
        cookie = r.headers.get('set-cookie').split(';')[0]
        workspaceScope = out.enterprise.scope
      }
      return out
    }
    return {
      post,
      login: (login) => post('login', { login, password }),
      async events(job, stream = false, expected = 200) {
        const response = await fetch(origin + '/api/jobs/' + team + '/' + job + '/events', {
          headers: {
            Origin: origin,
            Cookie: cookie,
            'X-Mira-User': account,
            Accept: stream ? 'text/event-stream' : 'application/json',
          },
          signal: AbortSignal.timeout(5000),
        })
        assert.equal(response.status, expected)
        return response.text()
      },
      api: (route, body = {}, status = 200, extra = {}) =>
        post('enterprise', { team, route, body, scope: workspaceScope, ...extra }, status),
    }
  }
  const owner = client(),
    reader = client()
  assert.deepEqual(await owner.post('start'), { gate: 'login' })
  await owner.post('enterprise', {}, 401)
  const initial = await owner.login('owner')
  await reader.login('member')
  const enable = async () => {
    const sourceId = 'guide'
    const p = await owner.api('knowledge/probe', { sourceId })
    return owner.api('knowledge/bind', { sourceId, requestId: 'first', confirmation: p.confirmation })
  }
  const grant = () =>
    store.enterprise.library.within(async () => {
      await store.enterprise.prepare(team, admin, AbortSignal.timeout(5000))
      const s = store.enterprise.service(team, admin)
      const { settings } = egressApi(store, admin, { team, op: 'list' })
      egressApi(store, admin, {
        team,
        op: 'save',
        target: s.source,
        fields: ['question', 'direct'],
        all: true,
        confirm: true,
        until: Date.now() + 3600000,
        rev: settings.revision,
      })
      return s
    })
  return {
    f,
    store,
    admin,
    member,
    initial,
    enable,
    grant,
    team,
    other,
    owner,
    reader,
    config,
    write,
    source,
  }
}

for (const backend of backends) {
  test(backend + ' | 工作台只接受真实会话和当前团队。服务端核对权限、租户、来源和对外发送范围', async (t) => {
    const { f, store, team, other, owner, reader, initial, enable, grant, admin, member, config, write } =
      await setup(t, backend)
    assert.equal(initial.inviteOnly, true)
    assert.equal(initial.enterprise.label, '云岚')
    assert.equal(initial.libraryPlatform, undefined)
    assert.deepEqual(await reader.api('session'), { admin: false, read: true })
    assert.deepEqual(await owner.api('session'), { admin: true, read: true })
    assert.equal((await owner.api('knowledge/catalog')).sources[0].title, '员工手册')
    await owner.api('runtime/take', {}, 404)
    await reader.api('knowledge/catalog', {}, 403)
    await reader.api('directory/status', {}, 403)
    await reader.api('knowledge/status', {}, 409, { scope: initial.enterprise.scope })
    await owner.api('knowledge/status', {}, 403, { team: other })
    await owner.api('knowledge/status', {}, 400, { backend: 'other' })
    await owner.post(
      'enterprise',
      { team, route: 'session', scope: initial.enterprise.scope, body: {} },
      409,
      null,
    )
    await owner.post('action', { op: 'kb.create', team, name: '内部库' }, 409)
    await owner.post('action', { op: 'kb.replace', team }, 409)
    await owner.post('action', { op: 'connector.save', team, kind: 'knowledge-api' }, 409)
    await owner.post('knowledge', { op: 'search', team }, 409)
    await owner.api('knowledge/bind', { sourceId: 'guide', requestId: 'skip' }, 400)
    assert.equal((await enable()).state, 'ready')
    const search = { query: '差旅', expectedRevision: 1 }
    const n = f.requests.length
    await reader.api('knowledge/search', search, 403)
    await reader.api('knowledge/search', { ...search, expectedRevision: 2 }, 409)
    await reader.api('knowledge/search', { ...search, dataset: 'other' }, 400)
    assert.equal(f.requests.length, n)
    const service = await grant()
    const rows = await Promise.all([owner, reader].map((c) => c.post('state', { team })))
    for (const state of rows) {
      const [library] = state.team.services
      assert.equal(library.id, service.id)
      assert.equal(library.name, '员工手册')
      assert.equal(library.knowledgeAccess, 'search')
      assert.equal(library.policy, undefined)
    }
    assert.equal(store.enterprise.service(team, admin), undefined)
    assert.equal(store.enterprise.service(team, member), undefined)
    assert.deepEqual(
      JSON.parse(store.db.prepare('SELECT body FROM spaces WHERE id=?').get(team).body).services,
      [],
    )
    const { items } = await reader.api('knowledge/search', search)
    const { citationId } = items[0]
    assert.equal(items[0].text, '只读片段')
    await owner.api('knowledge/citation', { citationId }, 404)
    assert.deepEqual(await reader.api('knowledge/citation', { citationId }), items[0])
    f.config.actors[1].read = false
    f.save()
    assert.equal((await reader.post('sync', { team, stamp: rows[1].stamp })).changed, true)
    assert.equal((await reader.post('state', { team })).team.services.length, 0)
    await reader.api('knowledge/citation', { citationId }, 403)
    assert.equal((await owner.api('directory/status')).state, 'disabled')
    await owner.api('knowledge/disable', { revision: 1 })
    await owner.api('knowledge/repair', { sourceId: 'guide', revision: 2 }, 400)
    const proof = await owner.api('knowledge/probe', { sourceId: 'guide' })
    await owner.api('knowledge/repair', { sourceId: 'guide', revision: 2, confirmation: proof.confirmation })
    await owner.api('knowledge/search', { ...search, expectedRevision: 3 }, 403)
    const destination = async () =>
      (await owner.post('egress', { team, op: 'list' })).targets.find((d) => d.id === service.source)
    assert.equal((await destination()).needsReview, true)
    assert.equal((await grant()).id, service.id)
    assert.equal((await destination()).needsReview, undefined)
    await owner.api('knowledge/search', { ...search, expectedRevision: 3 })
    config.teams[0].tenant = 'other'
    write()
    await owner.api('knowledge/status', {}, 409)
    const mapped = await owner.post('state', { team })
    await owner.api('knowledge/status', {}, 403, { scope: mapped.enterprise.scope })
  })

  test(backend + ' | 检索进行中撤掉原工作台会话或团队授权不能交付结果', async (t) => {
    const { f, source, owner, reader, enable, grant, config, write } = await setup(t, backend)
    await enable()
    await grant()
    const before = f.requests.length
    const pending = Promise.withResolvers(),
      resume = Promise.withResolvers()
    f.setProvider(async () => {
      pending.resolve()
      await resume.promise
      return { response: hit(source.provider, source.dataset, '机密文字') }
    })
    const search = { query: '报销', expectedRevision: 1 }
    const opening = reader.api('knowledge/search', search, 403)
    await Promise.race([
      pending.promise,
      opening.then(() => {
        throw Error('request denied too early')
      }),
    ])
    await reader.post('logout')
    resume.resolve()
    const result = await opening
    assert.ok(!JSON.stringify(result).includes('机密文字'))
    config.teams[0].members = []
    write()
    await owner.api('knowledge/status', {}, 403)
    assert.equal(f.requests.length, before + 1)
  })
}

for (const backend of backends) {
  test(backend + ' | 审批人和提交人独立核权，批准后后台检索，来源失权隐藏既有回答', async (t) => {
    const { f, owner, reader, store, team, grant, enable, admin } = await setup(t, backend)
    await enable()
    const kb = await grant()
    const space = store.space(admin, team).team
    const id = uid()
    const config = {
      name: '员工服务',
      description: '查阅员工手册',
      model: 'local',
      icon: 0,
      prompt: '只根据原文回答',
      skills: [],
      services: [],
      library: { id: kb.id, caps: kb.allowed },
      delivery: 'complete',
      requireLookup: true,
      execution: 'answer',
      environment: 'standard',
    }
    const at = Date.now()
    space.agents.push({
      id,
      owner: admin,
      draft: config,
      rev: 1,
      live: 1,
      created: at,
      updated: at,
      releases: [{ v: 1, at, by: '林悦', note: '手册', config, audience: 'team', members: [] }],
    })
    store.atomic(() => store.write(space))
    const send = () =>
      reader.post('jobs', {
        op: 'send',
        team,
        agent: id,
        v: 1,
        text: '如何申请出差？',
        approval: true,
        nonce: uid(),
      })
    const before = f.requests.length
    const receipt = await send()
    // A store revision causes the background worker to independently
    // revalidate all waiting tasks while no page is rendering.
    store.atomic(() => store.write(store.space(admin, team).team))
    const get = async (r) =>
      (await reader.post('jobs', { op: 'list', team, session: r.session })).items.find((j) => j.id === r.id)
    const approval = async (id) =>
      (await owner.post('jobs', { op: 'list', team })).approvals.find((j) => j.id === id)
    const approve = (item, code = 200) =>
      owner.post(
        'jobs',
        {
          op: 'approve',
          team,
          id: item.id,
          expectedRevision: item.updated,
          commandId: 'review-' + item.approvalRequestId,
          approvalRequestId: item.approvalRequestId,
        },
        code,
      )
    const { setTimeout: delay } = await import('node:timers/promises')
    await delay(850)
    assert.equal((await get(receipt)).status, 'approval')
    const row = await approval(receipt.id)
    assert.ok(row)
    assert.equal(f.requests.length, before)
    await approve(row)
    let result
    for (let i = 0; i < 80; i++) {
      result = await get(receipt)
      if (result && !['queued', 'running', 'scheduled'].includes(result.status)) break
      await delay(80)
    }
    assert.equal(result?.status, 'done', result?.error)
    assert.equal(result.origins[0].library, kb.id)
    assert.equal(result.evidence[0].text, '只读片段')
    const page = JSON.parse(await reader.events(receipt.id))
    assert.ok(page.events.length > 0)
    const stream = await reader.events(receipt.id, true)
    assert.match(stream, /阅读结果/)
    assert.doesNotMatch(await owner.events(receipt.id, true, 403), /阅读结果|只读片段/)
    assert.equal(f.requests.length, before + 1)
    await approve(row)
    assert.equal(f.requests.length, before + 1)
    const second = await send()
    const next = await approval(second.id)
    assert.ok(next)
    f.config.actors[1].read = false
    f.save()
    // resolveConfig masks unauthorized resources as missing.
    await approve(next, 404)
    for (const sse of [false, true])
      assert.doesNotMatch(await reader.events(receipt.id, sse, 403), /阅读结果|只读片段/)
    const history = await reader.post('jobs', { op: 'list', team, session: receipt.session })
    assert.ok(!JSON.stringify(history).includes('阅读结果'))
    assert.ok(!JSON.stringify(history).includes('只读片段'))
    assert.equal(f.requests.length, before + 1)
  })
}
