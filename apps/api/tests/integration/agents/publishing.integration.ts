import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyConfig, liveOf } from '@mira/domain/types'
import type { ChatRequest } from '@mira/contracts/sessions'
import { denied, fixture } from '../../helpers/workspace.ts'

test('发布审核锁定范围和草稿，双人上线、改动失效和撤回按版本执行', async (t) => {
  const { state, user, invite, create, act, publish } = fixture(t)
  const editor = invite('editor'),
    publisher = invite('publisher')
  const id = create({}, editor)
  const apply = {
    op: 'agent.review',
    reviewer: publisher,
    id,
    rev: 1,
    note: '新角色',
    audience: 'selected',
    members: [user],
  }
  act({ op: 'policy.update', review: true })
  assert.throws(() => publish(id), denied)
  const request = act(apply, editor)
  assert.throws(() => act(apply, editor), /待审核/)
  assert.throws(() => act({ op: 'review.decide', id: request, status: 'approved' }, editor), denied)
  act({ op: 'review.decide', id: request, status: 'approved', audience: 'team' }, publisher)
  const a = state().team.agents.find((a) => a.id === id)!
  assert.equal(liveOf(a)?.audience, 'selected')
  assert.deepEqual(liveOf(a)?.members, [user])
  const next = act({ ...apply, reviewer: user, rev: a.rev }, publisher)
  assert.throws(() => act({ op: 'review.decide', id: next, status: 'approved' }, publisher), denied)
  act({ op: 'agent.save', id, rev: a.rev, config: { ...a.draft, name: '新稿' } }, editor)
  assert.equal(state().team.reviews![0].status, 'expired')
  const withdraw = act({ ...apply, rev: a.rev + 1 }, editor)
  act({ op: 'review.decide', id: withdraw, status: 'withdrawn' }, editor)
  const rollback = act({ ...apply, rev: a.rev + 1 }, editor)
  act({ op: 'review.decide', id: rollback, status: 'rejected', reason: '调整角色' }, publisher)
  assert.equal(state().team.reviews![0].reason, '调整角色')
  assert.equal(state().team.agents.find((a) => a.id === id)?.live, 1)
})

test('启用试跑门槛后线上调用和失效试跑均不构成证据', async (t) => {
  const { create, publish, act, chat } = fixture(t)
  const id = create()
  act({ op: 'policy.update', tests: true })
  assert.throws(() => publish(id), /成功试跑/)
  await chat({ id, mode: 'draft' })
  publish(id)
  act({ op: 'agent.save', id, rev: 1, config: { ...emptyConfig('local'), name: '新', prompt: '新提示' } })
  await chat({ id })
  assert.throws(() => publish(id, 2), /成功试跑/)
  await chat({ id, mode: 'draft', rev: 2 })
  publish(id, 2)
})

test('运行和审计能跨页查找，超过 300 次后旧试跑仍可用于发布与评价', async (t) => {
  const { records } = await import('../../../src/modules/logs/records.ts')
  const { team, db, user, invite, act, chat, state, create, publish } = fixture(t)
  const reader = invite('member')
  const id = create()
  await chat({ id, mode: 'draft', rev: 1 })
  const seed = db.runs(team)[0]
  db.atomic(() => {
    for (let i = 1; i <= 360; i++) {
      db.saveRun(team, {
        ...seed,
        id: 'repeat-' + i,
        at: seed.at + i,
        v: 1,
        agent: '分页样本',
        trace: '测试记录',
        user: i % 2 ? reader : user,
      })
      db.audit(team, { at: seed.at + i, by: '维护人', action: '修改配置', target: '样本', detail: String(i) })
    }
  })
  const list = (who: string, x: any) => records(db, who, { op: 'runs', team, ...x })
  const page = list(user, { size: 200 })
  assert.equal(page.total, 361)
  const page2 = list(user, { size: 200, anchor: page.anchor, offset: 200 })
  assert.equal(page2.items.length, 161)
  assert.equal(list(reader, { q: '分页样本' }).total, 180)
  assert.equal(list(user, { q: '测试记录' }).total, 360)
  assert.doesNotMatch(JSON.stringify(page2.items), /checkStamp|"hash"/)
  assert.equal(list(user, { op: 'changes', q: '修改配置' }).total, 360)
  assert.throws(() => list(reader, { op: 'changes' }), denied)
  assert.ok(state().runs.some((r) => r.id === seed.id && r.currentDraft))
  act({ op: 'rating', id: seed.id, rating: 'good' })
  act({ op: 'policy.update', tests: true })
  publish(id)
  assert.equal(liveOf(state().team.agents.find((a) => a.id === id)!)?.runId, seed.id)
})

test('草稿内协作可满足上线测试，浏览器不能伪造协作试跑来执行需审批的任务', async (t) => {
  const { act, create, publish, chat, invite, state, send, jobs, team, user } = fixture(t)
  const editor = invite('editor')
  const child = create({ name: '资料员' })
  publish(child)
  const parent = create({ links: [{ id: child, v: 1, brief: '只读检查' }] })
  invite('publisher')
  act({ op: 'policy.update', approveTasks: true, tests: true })
  const result = await chat({ id: parent, mode: 'draft' }, editor)
  assert.equal(result.at(-1)?.type, 'done')
  assert.ok(state().runs.some((r) => r.agentId === child && r.steps?.[0].label === '草稿协作试跑'))
  publish(parent)
  await assert.rejects(
    chat({ id: child, mode: 'live', draftTrial: true, parent: 'fake' } as Partial<ChatRequest>, editor),
    denied,
  )
  await assert.rejects(chat({ id: parent, mode: 'live' }, editor), denied)
  const work = send({ agent: parent })
  assert.equal(jobs.read(user, team, work.id).status, 'approval')
})

test('没有隔离执行器时禁止自主、流程和 Codex，管理员关闭环境后不能改用默认环境', async (t) => {
  const { db, team, user, create, publish, chat, received } = fixture(t)
  const { standardEnvironment } = await import('@mira/domain/execution')
  const space = db.space(user, team).team
  space.environments = [standardEnvironment, { ...standardEnvironment, id: 'restricted', engine: 'codex' }]
  db.write(space)
  for (const cfg of [{ execution: 'auto' }, { execution: 'flow' }, { environment: 'restricted' }] as const) {
    const id = create(cfg)
    publish(id)
    await assert.rejects(chat({ id }), /独立沙箱/)
    if ('environment' in cfg) {
      const t = db.space(user, team).team
      t.environments![1].enabled = false
      db.write(t)
      await assert.rejects(chat({ id }), /运行环境已停用/)
    }
  }
  assert.equal(received.length, 0)
  assert.equal(db.today(team), 0)
})
