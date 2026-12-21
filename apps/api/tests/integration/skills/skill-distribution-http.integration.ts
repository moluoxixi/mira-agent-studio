import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { application } from '../../../src/bootstrap/http.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import type { State } from '@mira/domain/types'
import type { DistributionResult, SkillListing } from '@mira/domain/skill-distribution'

test('SEC-18 · 本机 HTTP 逐团队授权、页面投影、旧目录入口与重复接收', async (t) => {
  const db = new Store(':memory:', () => [
    { id: 'local', provider: 'local', name: '本地测试', ready: true, context: 8192 },
  ])
  db.telemetry = undefined
  const server = await application(db, {
    generate: async () => {
      throw new Error('无需调用模型')
    },
  })
  t.after(async () => {
    await server.dispose()
    db.db.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const post = (path: string, input: unknown, cookie = '') =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  async function start() {
    const res = await post('start', {})
    const cookie = res.headers.get('set-cookie')!.split(';')[0]
    const state = (await res.json()) as State
    async function call<T>(route: string, data: unknown, status = 200) {
      const response = await post(route, data, cookie)
      const result = await response.json()
      assert.equal(response.status, status, result.message)
      return result as T
    }
    return { state, call }
  }
  const source = await start(),
    destination = await start(),
    outsider = await start()
  const from = source.state.team.id,
    team = destination.state.me.teams[1].id
  const sample = source.state.team.skills[0]
  const { result: id } = await source.call<{ result: string }>('action', {
    team: from,
    op: 'catalog.submit',
    kind: 'skill',
    source: sample.id,
    version: 1,
    audience: 'selected',
    targets: [team],
    delivery: 'request',
    summary: '跨团队交接',
  })
  await source.call('action', { team: from, op: 'catalog.decide', id, status: 'approved' })
  const list = await destination.call<SkillListing[]>('catalog', { team })
  assert.equal(list.length, 1)
  assert.equal(list[0].body, '')
  assert.equal(list[0].user, '')
  assert.deepEqual(list[0].targets, [])
  assert.equal((await post('skillDistribution', { team, op: 'list' })).status, 401)
  await outsider.call('skillDistribution', { team, op: 'list' }, 403)
  await outsider.call(
    'skillDistribution',
    {
      team: outsider.state.team.id,
      op: 'request',
      listing: id,
      version: 1,
      mode: 'reference',
      purpose: '团队作业',
    },
    403,
  )
  await destination.call('action', { team, op: 'catalog.install', id, scope: 'team' }, 403)
  const result = await destination.call<DistributionResult>('skillDistribution', {
    team,
    op: 'request',
    listing: id,
    version: 1,
    mode: 'reference',
    purpose: '团队作业',
    confirm: true,
  })
  const { rev } = result.entries[0]
  const decision = { team: from, op: 'approve', id: result.id, rev, confirm: true }
  const approved = await source.call<DistributionResult>('skillDistribution', decision)
  await source.call('skillDistribution', decision, 409)
  const accept = {
    team,
    op: 'install',
    id: result.id,
    rev: approved.entries[0].rev,
    version: 1,
    confirm: true,
  }
  const installed = await destination.call<DistributionResult>('skillDistribution', accept)
  await destination.call('skillDistribution', accept, 409)
  const state = await destination.call<State>('state', { team })
  const reference = state.team.skills.find((s) => s.id === installed.local)!
  assert.equal(reference.distribution?.mode, 'reference')
  assert.equal(reference.versions[0].content, '')
  assert.ok(!JSON.stringify([state, list, result, installed]).includes(sample.versions[0].content))
  await source.call('action', { team: from, op: 'catalog.decide', id, status: 'removed' })
  const current = await destination.call<State>('state', { team })
  assert.ok(!current.team.skills.some((s) => s.id === installed.local))
  assert.deepEqual(await destination.call('catalog', { team }), [])
})
