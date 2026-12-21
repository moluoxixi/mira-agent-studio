import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { application } from '../../../src/bootstrap/http.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { qualityApi } from '../../../src/modules/quality/quality.ts'
import { candidateQuestions } from '@mira/domain/quality'
import { compareBatches, type Batch, type ReviewQuestion } from '@mira/domain/quality-report'
import type { State } from '@mira/domain/types'

test('QA-01 / QA-06 · HTTP 注册接线、跨团队拒绝、不同版本同题对比、重开 SQLite 保留试跑报告', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'mira-quality-'))
  t.diagnostic('本次测试专属目录 ' + folder)
  const path = join(folder, 'quality.sqlite')
  const providers = () => [
    {
      id: 'local',
      name: '模拟本机模型',
      provider: 'local' as const,
      ready: true,
      context: 8192,
      inputPrice: 1,
      outputPrice: 2,
    },
  ]
  const store = new Store(path, providers)
  let first = true,
    calls = 0
  const server = await application(store, {
    generate: async (g) => {
      calls++
      const right = g.system.includes('修复版')
      g.usage?.(10, right ? 8 : 5)
      const text = right ? '请补充金额。' : '已提交。'
      return { text, tokens: right ? 18 : 15 }
    },
  })
  async function close() {
    await server.dispose()
    store.db.close()
    first = false
  }
  t.after(async () => {
    if (first) await close()
    assert.ok(readdirSync(folder).every((file) => /^quality\.sqlite(?:-wal|-shm)?$/.test(file)))
    rmSync(folder, { recursive: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const post = (route: string, data: unknown, cookie = '') =>
    fetch(origin + '/api/' + route, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const start = await post('start', {})
  const cookie = start.headers.get('set-cookie')!.split(';')[0]
  const s = (await start.json()) as State
  const second = await post('start', {})
  const outsider = second.headers.get('set-cookie')!.split(';')[0]
  const team = s.team.id,
    agent = s.team.agents[0],
    id = agent.id
  const call = async (route: string, data: unknown) => {
    const res = await post(route, data, cookie)
    const value = await res.json()
    assert.equal(res.status, 200, value?.message)
    return value
  }
  const checks = [candidateQuestions('')[3]]
  const input = { team, agent: id, rev: agent.rev, op: 'batch', version: 1, checkRev: 1, confirm: true }
  assert.equal((await post('quality', input)).status, 401)
  assert.equal((await post('quality', input, outsider)).status, 403)
  assert.equal(calls, 0)
  await call('action', { team, id, op: 'agent.checks', rev: agent.rev, checks, checkRev: 0 })
  const old = (await call('quality', input)) as Batch
  assert.equal(old.results[0].status, 'failed')
  await call('action', {
    team,
    id,
    op: 'agent.save',
    rev: agent.rev,
    config: { ...agent.draft, prompt: '使用修复版，必填缺项要追问' },
  })
  const proof = (await call('quality', { ...input, rev: 2, version: null })) as Batch
  assert.equal(proof.results[0].status, 'passed')
  const { result: code } = await call('action', { op: 'invite', team, role: 'publisher' })
  assert.equal((await post('action', { op: 'team.join', code }, outsider)).status, 200)
  const { result: request } = await call('action', {
    op: 'agent.review',
    team,
    id,
    rev: 2,
    note: '修复缺项追问',
    audience: 'team',
  })
  const details = { op: 'reviewQuestions', team, id: request }
  const inspected = await post('quality', details, outsider)
  assert.equal(inspected.status, 200)
  const locked = (await inspected.json()) as ReviewQuestion[]
  assert.equal(locked[0].runId, proof.results[0].runId)
  assert.equal(locked[0].actual, proof.results[0].actual)
  assert.equal(locked[0].expected, proof.results[0].expected)
  assert.equal(
    (await post('action', { op: 'review.decide', team, id: request, status: 'approved' }, outsider)).status,
    200,
  )
  const next = (await call('quality', { ...input, rev: 2, version: 2 })) as Batch
  assert.equal(calls, 3)
  const diff = compareBatches(next, old)
  assert.equal(diff.results[0].addedError, true)
  assert.equal(diff.results[0].costChange, -0.000006)
  await close()
  const restored = new Store(path, providers)
  try {
    const history = (await qualityApi(restored, s.me.id, { team, op: 'history', agent: id })) as Batch[]
    assert.deepEqual(
      history.map((b) => b.id),
      [next.id, proof.id, old.id],
    )
    assert.equal(history[0].results[0].actual, '请补充金额。')
    assert.equal(history[2].results[0].status, 'failed')
    const release = restored.space(s.me.id, team).team.agents[0].releases.at(-1)!
    assert.equal(release.proof?.checks[0].runId, proof.results[0].runId)
    assert.deepEqual(await qualityApi(restored, s.me.id, details), locked)
  } finally {
    restored.db.close()
  }
})
