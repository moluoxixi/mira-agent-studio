import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { card, messageRequest } from '../../../src/protocols/a2a.ts'
import { rpc } from '../../../src/protocols/a2a-rpc.ts'
import { AgentCard, Task, TaskState } from '@a2a-js/sdk'
import { AppError } from '../../../src/domain/core.ts'
import { denied, until, fixture } from '../../helpers/workspace.ts'

test('A2A 重送原消息允许改变等待方式，禁止将同一消息编号转移到不同对话', (t) => {
  const { jobs, team, user, a } = fixture(t)
  const send = (extra: Record<string, unknown> = {}) =>
    jobs.start(user, { op: 'send', team, agent: a.id, v: 1, text: '交接', ...extra }, 'a2a-id')
  const first = send()
  assert.deepEqual(send({ immediate: true }), first)
  assert.throws(() => send({ session: 'other' }), /请求编号/)
  assert.equal(jobs.list(user, { op: 'list', team }).jobs.length, 1)
})

test('A2A 委派继承发起者权限，关联独立运行记录，限制传递的上下文与循环依赖', async (t) => {
  const { team, user, db, invite, create, publish, act, send, finish, state, received } = fixture(t)
  const reader = invite('member')
  const child = create({ name: '专员' })
  publish(child)
  const link = { id: child, v: 1, brief: '分工核实' }
  const parent = create({ name: '汇总', links: [link] })
  publish(parent)
  const item = send(
    { agent: parent, text: '本轮问题', files: [{ name: '事项.md', text: '仅给主助手的资料' }] },
    reader,
  )
  const answer = await finish(item.id, reader)
  assert.equal(answer.status, 'done')
  assert.equal(received.length, 2)
  assert.match(received[0].text, /分工核实/)
  assert.doesNotMatch(received[0].system, /仅给主助手/)
  assert.match(received[1].system, /仅给主助手/)
  assert.match(received[1].system, /协作 · 专员/)
  const runs = state().runs
  assert.equal(state(reader).runs.filter((r) => r.job === item.id).length, 2, '提交人可以查看自己的协作链')
  assert.equal(runs.length, 2)
  assert.ok(runs.every((r) => r.user === reader && r.trace === answer.runId && r.job === item.id))
  assert.equal(runs.find((r) => r.agentId === child)?.parent, answer.runId)
  const { team: t1, me } = db.space(user, team)
  const agent = t1.agents.find((a) => a.id === parent)!
  assert.throws(
    () =>
      act({
        op: 'agent.save',
        id: parent,
        rev: agent.rev,
        config: { ...agent.draft, links: [{ ...link, id: parent }] },
      }),
    /循环/,
  )
  const description = AgentCard.fromJSON(card(t1, me, parent, 'http://localhost'))
  assert.equal(description.version, '1.0.0')
  assert.deepEqual(Object.keys(description.securitySchemes), ['session'])
  assert.deepEqual(
    description.securityRequirements.map((r) => Object.keys(r.schemes)),
    [['session']],
  )
  publish(child, 1, 'private')
  assert.throws(() => send({ agent: parent }, reader), denied)
  assert.throws(() => send({ agent: parent }, user), /版本/)
})

test('A2A 拒绝无效请求和缺失的消息，保留合法请求编号且不创建任务', async (t) => {
  const { db, team, user, jobs, a } = fixture(t)
  const { team: space, me } = db.space(user, team)
  const call = (value: unknown) => rpc(jobs, space, me, a.id, value, t.signal)
  for (const request of [null, [], { jsonrpc: '2.0', id: {} }]) {
    const reply = await call(request)
    assert.ok(reply && 'error' in reply)
    assert.equal(reply.id, null)
    assert.equal(reply.error.code, -32600)
  }
  for (const [params, code] of [
    [[], -32001],
    [{ message: {} }, -32602],
  ] as const) {
    const reply = await call({ jsonrpc: '2.0', method: 'SendMessage', id: 0, params })
    assert.ok(reply && 'error' in reply)
    assert.equal(reply.id, 0)
    assert.equal(reply.error.code, code)
  }
  assert.equal(jobs.list(user, { op: 'list', team }).jobs.length, 0)
})

test('A2A 1.0 协议的发送、去重、读取、列表与取消遵守调用身份', async (t) => {
  const { db, team, user, invite, jobs, a, finish } = fixture(t)
  const reader = invite('member')
  const call = async (method: string, params: unknown, who = user) => {
    const { team: space, me } = db.space(who, team)
    return (await rpc(
      jobs,
      space,
      me,
      a.id,
      { jsonrpc: '2.0', method, id: '1', params },
      AbortSignal.timeout(1000),
    )) as any
  }
  const request = messageRequest('会话消息', undefined, true)
  const j = await call('SendMessage', request)
  const id = j.result.task.id
  assert.equal((await call('SendMessage', request)).result.task.id, id)
  assert.equal((await call('GetTask', { id }, reader)).error.code, -32001)
  assert.equal((await call('ListTasks', {})).result.tasks.length, 1)
  await finish(id)
  const completed = Task.fromJSON((await call('GetTask', { id })).result)
  assert.equal(completed.status?.state, TaskState.TASK_STATE_COMPLETED)
  assert.match(JSON.stringify(completed.artifacts), /已处理/)
  const b = await call('SendMessage', messageRequest('下一条', completed.contextId, true))
  const stopped = await call('CancelTask', { id: b.result.task.id })
  assert.equal(Task.fromJSON(stopped.result).status?.state, TaskState.TASK_STATE_CANCELED)
  assert.equal((await call('Unsupported', {})).error.code, -32601)
})

test('A2A 断线后可以重新订阅，提交人的其他客户端不能读写该对话，结束后可单独取结果', async (t) => {
  const { db, team, user, jobs, a, finish } = fixture(t)
  const { team: space, me } = db.space(user, team)
  let active = true
  const frames: any[] = []
  const send = async (method: string, params: unknown, caller?: string, stream = frames) => {
    return (await rpc(
      jobs,
      space,
      me,
      a.id,
      { jsonrpc: '2.0', id: 4, method, params },
      AbortSignal.timeout(5000),
      undefined,
      {
        caller,
        valid: () => {
          if (!active) throw new AppError('已失效', 403)
        },
        send: async (f) => {
          stream.push((f as any).result)
        },
      },
    )) as any
  }
  const request = messageRequest('请核实编号', undefined, true)
  const first = (await send('SendMessage', request, 'alpha')).result.task
  const key = { id: first.id }
  const other = (await send('SendMessage', request, 'beta')).result.task
  assert.notEqual(first.id, other.id)
  for (const caller of ['beta', undefined]) {
    for (const method of ['GetTask', 'CancelTask', 'SubscribeToTask'])
      assert.equal((await send(method, key, caller)).error.code, -32001)
    assert.ok(!(await send('ListTasks', {}, caller)).result.tasks.some((r: any) => r.id === first.id))
    assert.equal(
      (await send('SendMessage', messageRequest('继续', first.contextId, true), caller)).error.code,
      -32001,
    )
  }
  const cancelled = await send('CancelTask', { id: other.id }, 'beta')
  assert.equal(cancelled.result.status.state, 'TASK_STATE_CANCELED')
  assert.equal((await send('CancelTask', { id: other.id }, 'beta')).error.code, -32002)
  const reading = send('SubscribeToTask', key, 'alpha')
  await wait(25)
  await finish(first.id)
  await reading
  assert.equal(frames[0].task.id, first.id)
  assert.equal(frames.at(-1).statusUpdate.status.state, 'TASK_STATE_COMPLETED')
  const chunks = frames.filter((f) => f.artifactUpdate)
  assert.ok(chunks.at(-1).artifactUpdate.lastChunk)
  assert.ok(JSON.stringify(chunks).includes('请核实编号'))
  assert.equal((await send('SubscribeToTask', key, 'alpha')).error.code, -32004)
  assert.ok((await send('GetTask', key, 'alpha')).result.artifacts[0])
  const expiry = (await send('SendMessage', messageRequest('不可再执行', undefined, true), 'alpha')).result
    .task
  active = false
  jobs.pump()
  assert.equal(jobs.read(user, team, expiry.id).status, 'error')
  assert.equal(db.runs(team).length, 1)
})

test('A2A 流式请求在授权撤销后中止转发并停止执行', async (t) => {
  let authorized = true
  const { db, team, user, jobs, a } = fixture(t, async (g) => {
    authorized = false
    await wait(3000, undefined, { signal: g.signal })
    return { text: '不应发送的回答', tokens: 15 }
  })
  const { team: space, me } = db.space(user, team)
  const frames: any[] = []
  const request = rpc(
    jobs,
    space,
    me,
    a.id,
    { jsonrpc: '2.0', id: 1, method: 'SendStreamingMessage', params: messageRequest('准备检查') },
    AbortSignal.timeout(5000),
    undefined,
    {
      caller: 'alpha',
      valid: () => {
        if (!authorized) throw new AppError('授权失效', 403)
      },
      send: async (msg) => {
        frames.push(msg)
      },
    },
  )
  await wait(10)
  jobs.pump()
  const end = (await request) as any
  assert.equal(end.error.code, -32001)
  const id = frames[0].result.task.id
  const result = await until(
    () => jobs.read(user, team, id),
    (item) => item.status === 'error',
  )
  assert.match(result.error!, /授权失效/)
  assert.ok(!JSON.stringify(frames).includes('不应发送的回答'))
})
