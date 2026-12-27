import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { definition, trialHash } from '../../../src/domain/core.ts'
import { standardEnvironment } from '@mira/domain/execution'
import { emptyConfig, liveOf, type Action } from '@mira/domain/types'
import type { Service } from '@mira/contracts/mcp'
import { newService } from '../../../src/modules/mcp/mcp.ts'
import { environment } from '../../../src/modules/execution/environments.ts'
import { refreshCapabilities } from '../../../src/domain/capability-grants.ts'
function fixture(t: TestContext) {
  const store = new Store(':memory:', () => [
    { id: 'local', name: '本机', provider: 'local', context: 8192, ready: true },
  ])
  t.after(() => store.db.close())
  const user = store.onboard().user
  const team = store.profile(user).teams[1].id
  const state = () => store.space(user, team).team
  const act = (x: Action, who = user) => store.execute(who, { team, ...x })!
  function invite(role: string) {
    const who = store.onboard().user
    store.execute(who, { op: 'team.join', code: act({ op: 'invite', role }) })
    return who
  }
  const config = { ...emptyConfig('local'), name: '库存核对', prompt: '核对订单' }
  const id = act({ op: 'agent.save', config })
  const runtime = new Runtime(store, async () => ({ text: '核实', tokens: 3 }))
  const trial = async () => {
    await runtime.run(
      user,
      { team, id, mode: 'draft', rev: 1, text: '检查', checkRev: 1, checkId: 'a' },
      new AbortController().signal,
      () => {},
    )
    return store.runs(team)[0]
  }
  const release = { id, rev: 1, note: '发布', audience: 'team' }
  return { store, act, state, user, team, invite, config, id, runtime, trial, release }
}
test('发布固定试跑 A 及题目，后补的 B 不能替换；关键参数变化后原申请永久失效', async (t) => {
  const { act, trial, state, invite, store, release, id } = fixture(t)
  const reviewer = invite('publisher')
  act({ op: 'policy.update', review: true, tests: true })
  act({
    op: 'agent.checks',
    id,
    rev: 1,
    checkRev: 0,
    checks: [{ id: 'a', question: '确认结果', include: ['核实'], exclude: [] }],
  })
  const a = await trial()
  const request = act({ ...release, op: 'agent.review' })
  const b = await trial()
  assert.notEqual(a.id, b.id)
  assert.equal(state().reviews![0].proof!.checks[0].runId, a.id)
  act({ op: 'review.decide', id: request, status: 'approved' }, reviewer)
  const published = liveOf(state().agents[0])!
  assert.equal(published.runId, a.id)
  assert.deepEqual(published.proof, state().reviews![0].proof)
  const next = act({ ...release, op: 'agent.review' })
  const space = state()
  space.environments = [{ ...standardEnvironment, revision: 3, name: '新名称' }]
  store.write(space)
  assert.equal(state().reviews![0].status, 'pending')
  space.environments[0].steps++
  store.write(space)
  assert.equal(state().reviews![0].status, 'expired')
  space.environments[0].steps--
  store.write(space)
  assert.throws(() => act({ op: 'review.decide', id: next, status: 'approved' }, reviewer), /失效/)
  const hash = trialHash(space, space.agents[0].draft, id)
  for (const change of [
    { image: 'different' },
    { allowTools: true },
    { allowExternal: true },
    { engine: 'codex' as const },
    { steps: 6 },
  ]) {
    const env = { ...standardEnvironment, ...change }
    assert.notEqual(trialHash({ ...space, environments: [env] }, space.agents[0].draft, id), hash)
    assert.equal(
      environment({ ...space, environments: [env] }, 'standard', [standardEnvironment]).steps,
      standardEnvironment.steps,
    )
  }
  assert.throws(() => environment(space, 'standard', [{ ...standardEnvironment, allowTools: true }]), /收紧/)
})
test('单人团队不能启用双人审核，休假、撤权或超时只会转交，不会自动批准', (t) => {
  const { act, state, store, invite, release } = fixture(t)
  assert.throws(() => act({ op: 'policy.update', review: true }), /审核人/)
  assert.throws(() => act({ ...release, op: 'agent.review' }), /审核人/)
  const first = invite('publisher'),
    other = invite('publisher')
  act({ op: 'policy.update', review: true, reviewHours: 1 })
  const id = act({ ...release, op: 'agent.review', reviewer: first })
  const approve = { op: 'review.decide', id, status: 'approved' }
  assert.throws(() => act(approve), /另一位/)
  store.reviewDeadlines(Date.now() + 3601000)
  assert.equal(state().reviews![0].assigned, other)
  assert.throws(() => act(approve, first), /转交/)
  act({ op: 'review.absence', id: other, delegate: first, until: Date.now() + 50000 })
  assert.equal(state().reviews![0].assigned, first)
  act({ op: 'member.update', id: first, role: 'member' })
  assert.equal(state().reviews![0].assigned, undefined)
  assert.equal(state().reviews![0].status, 'pending')
  assert.throws(() => act(approve, other))
  const last = invite('publisher')
  act(approve, last)
  assert.equal(state().agents[0].live, 1)
  assert.throws(() => act(approve, last), /已处理/)
})
test('试点组只用试点版本，停止后切回原版且保留未发布草稿', (t) => {
  const { act, invite, release, team, id, runtime, config, state, store } = fixture(t)
  const first = invite('member'),
    second = invite('member')
  act({ ...release, op: 'agent.publish' })
  act({ op: 'agent.save', id, rev: 1, config: { ...config, prompt: '新版' } })
  act({ ...release, op: 'agent.publish', rev: 2, pilot: [first] })
  const live = (who: string, rev: number) =>
    runtime.resolve(who, { team, id, text: '检查', mode: 'live', rev }).config.prompt
  assert.equal(live(first, 2), '新版')
  assert.equal(live(second, 1), config.prompt)
  assert.throws(() => live(second, 2), /版本/)
  assert.equal(store.state(first, team).team.agents[0].live, 2)
  assert.equal(store.state(second, team).team.agents[0].releases.length, 1)
  act({ op: 'agent.stopPilot', id, v: 2, rev: 2 })
  assert.equal(live(first, 1), config.prompt)
  assert.equal(state().agents[0].draft.prompt, '新版')
  assert.equal(state().agents[0].rev, 2)
})
test('相同目录反复刷新不改变依赖；甲改定义保留标识，仅甲须重新授权，旧 ID 可迁移', (t) => {
  const { state, config, id } = fixture(t)
  const team = state()
  const caps = ['甲', '乙'].map((name) => ({
    id: 'legacy-' + name,
    kind: 'tool' as const,
    name,
    desc: '查询',
    schema: { type: 'object' },
  }))
  const s = newService({ id: 'test', name: '库存', type: 'http', description: '' }, caps)
  s.allowed = caps.map((c) => c.id)
  team.services.push(s)
  const discovered: Service = { ...s, capabilities: caps.map((c) => ({ ...c, id: 'stable-' + c.name })) }
  const stamp = (i: number) =>
    trialHash(team, { ...config, services: [{ id: s.id, caps: [caps[i].id] }] }, id)
  const before = [stamp(0), stamp(1)]
  for (let i = 0; i < 2; i++) {
    refreshCapabilities(s, discovered)
    s.at++
    assert.deepEqual([stamp(0), stamp(1)], before)
  }
  discovered.capabilities[0].desc = '变更'
  refreshCapabilities(s, discovered)
  assert.equal(s.capabilities[0].id, caps[0].id)
  assert.notEqual(s.capabilities[0].definition, definition(caps[0]))
  assert.deepEqual(s.allowed, [caps[1].id])
  assert.notEqual(stamp(0), before[0])
  assert.equal(stamp(1), before[1])
})
test('分工与问题合计超过五千字时不生成子任务，末尾要求不被悄悄删掉', async (t) => {
  const { act, config, id, store, runtime, team, user, release } = fixture(t)
  const child = act({ op: 'agent.save', config: { ...config, name: '专员' } })
  act({ ...release, op: 'agent.publish', id: child })
  act({
    op: 'agent.save',
    id,
    rev: 1,
    config: { ...config, links: [{ id: child, v: 1, brief: '逐项检查' }] },
  })
  act({ ...release, rev: 2, op: 'agent.publish' })
  const events: any[] = []
  await runtime.run(
    user,
    { team, id, text: '核'.repeat(4996) + '暂缓采购', mode: 'live', rev: 1 },
    new AbortController().signal,
    (e) => events.push(e),
  )
  assert.match(events.at(-1).message, /5000/)
  assert.equal(store.runs(team).length, 1)
})

test('问题 01 · r9 草稿保留，线上 v3 回滚至 v1 追加 v4，撤权未恢复，另行恢复仅修改草稿', (t) => {
  const { act, invite, store, team, config, id, release, state } = fixture(t)
  const removed = invite('member')
  const publish = (rev: number) =>
    act({ ...release, op: 'agent.publish', rev, audience: 'selected', members: [removed] })
  publish(1)
  for (let rev = 2; rev <= 3; rev++) {
    act({ op: 'agent.save', id, rev: rev - 1, config: { ...config, prompt: '线上版本' + rev } })
    publish(rev)
  }
  act({ op: 'member.remove', id: removed })
  store.execute(removed, { op: 'team.join', team, code: act({ op: 'invite', role: 'member' }) })
  for (let rev = state().agents[0].rev; rev < 9; rev++)
    act({ op: 'agent.save', id, rev, config: { ...config, prompt: '未发布草稿 r' + (rev + 1) } })
  const before = state().agents[0]
  assert.equal(before.rev, 9)
  assert.equal(before.live, 3)
  assert.throws(
    () => act({ ...release, op: 'agent.rollback', rev: 9, v: 1, audience: 'selected', members: [removed] }),
    /已撤销/,
  )
  act({ ...release, op: 'agent.rollback', rev: 9, v: 1, releaseRev: before.releaseRev })
  const restored = state().agents[0]
  assert.equal(restored.rev, 9)
  assert.deepEqual(restored.draft, before.draft)
  assert.equal(restored.live, 4)
  assert.equal(restored.releases.length, 4)
  assert.deepEqual(restored.releases[3].config, before.releases[0].config)
  assert.deepEqual(restored.releases.slice(0, 3), before.releases)
  assert.equal(store.state(removed, team).team.agents.length, 0)
  act({ op: 'agent.restoreDraft', id, v: 1, rev: 9 })
  assert.equal(state().agents[0].rev, 10)
  assert.equal(state().agents[0].live, 4)
  assert.deepEqual(state().agents[0].draft, before.releases[0].config)
  assert.equal(store.state(removed, team).team.agents.length, 0)
})
