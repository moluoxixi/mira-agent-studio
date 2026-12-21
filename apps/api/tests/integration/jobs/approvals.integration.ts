import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { denied, until, fixture } from '../../helpers/workspace.ts'

test('任务审批不向审批人披露正文，拒绝自批、撤权和借助快速试跑绕开', async (t) => {
  const { team, user, jobs, send, finish, act, invite, chat } = fixture(t)
  const publisher = invite('publisher'),
    member = invite('member')
  act({ op: 'policy.update', approveTasks: true })
  await assert.rejects(chat(), denied)
  const j = send({ text: '未脱敏个人资料', reason: '统计商品数量' })
  assert.equal(jobs.read(user, team, j.id).status, 'approval')
  const approvals = jobs.list(publisher, { op: 'list', team }).approvals
  assert.equal(approvals.length, 1)
  assert.doesNotMatch(JSON.stringify(approvals), /未脱敏个人资料/)
  assert.throws(() => jobs.update(user, { op: 'approve', team, id: j.id }), denied)
  assert.throws(() => jobs.update(member, { op: 'approve', team, id: j.id }), denied)
  jobs.update(publisher, { op: 'reject', team, id: j.id, reason: '请补充说明' })
  assert.equal(jobs.read(user, team, j.id).status, 'rejected')
  jobs.update(user, { op: 'retry', id: j.id, team })
  jobs.update(publisher, { op: 'approve', team, id: j.id })
  assert.equal((await finish(j.id)).status, 'done')
  const b = send({}, member)
  jobs.update(user, { op: 'approve', team, id: b.id })
  act({ op: 'member.remove', id: member })
  jobs.pump()
  assert.throws(() => jobs.read(member, team, b.id), denied)
  assert.equal(jobs.list(user, { op: 'list', team }).approvals.length, 0)
})

test('受控 MCP 需要确认并独立审批，无法通过重试重复执行', async (t) => {
  const { team, act, base, invite, jobs, user, send, finish, chat } = fixture(t)
  const member = invite('member'),
    s = base.services[1],
    a = base.agents[4]
  act({ op: 'service.update', id: s.id, at: s.at, enabled: true, allowed: s.allowed, approval: true })
  const operation = { service: s.id, cap: s.allowed[0], args: { code: 'A01' } }
  await assert.rejects(chat({ id: a.id, operation }, member), denied)
  assert.throws(() => send({ agent: a.id, operation }, member), /确认/)
  const b = send({ agent: a.id, operation, confirmed: true }, member)
  assert.equal(jobs.read(member, team, b.id).status, 'approval')
  const review = jobs.inspect(user, { op: 'inspect', team, id: b.id })
  assert.deepEqual(review.arguments, { code: 'A01' })
  assert.throws(() => jobs.inspect(member, { op: 'inspect', team, id: b.id }), denied)
  assert.throws(() => jobs.update(user, { op: 'approve', team, id: b.id, proof: 'stale' }), /确认本次操作/)
  jobs.update(user, { op: 'approve', id: b.id, team, proof: review.proof })
  assert.equal((await finish(b.id, member)).status, 'done')
  const c = send({ agent: a.id, operation, confirmed: true }, member)
  jobs.update(member, { op: 'cancel', id: c.id, team })
  assert.throws(() => jobs.update(member, { op: 'retry', id: c.id, team }), /防止重复操作/)
})

test('申请审批和定时任务绑定当前权限，更改时间需要重新审核', async (t) => {
  const { team, user, send, jobs, act, invite, a } = fixture(t)
  const reviewer = invite('publisher')
  act({ op: 'policy.update', approveTasks: true })
  const j = send({ due: Date.now() + 100000 })
  const decision = { op: 'approve', team, id: j.id }
  jobs.update(reviewer, decision)
  jobs.update(user, { op: 'reschedule', team, id: j.id, due: Date.now() + 200000 })
  const pending = jobs.read(user, team, j.id)
  assert.equal(pending.status, 'approval')
  assert.equal(pending.approvedBy, undefined)
  act({ op: 'agent.offline', id: a.id, rev: a.rev })
  jobs.pump()
  assert.equal(jobs.list(reviewer, { team, op: 'list' }).approvals.length, 0)
  assert.throws(
    () => jobs.update(user, { op: 'reschedule', team, id: j.id, due: Date.now() + 300000 }),
    denied,
  )
})

test('长时间无输出时撤权也会停止运行中的模型请求', async (t) => {
  let interrupted = false
  const { invite, act, send, jobs, db, team } = fixture(t, async (g) => {
    g.signal.addEventListener('abort', () => {
      interrupted = true
    })
    await wait(5000, undefined, { signal: g.signal })
    return { text: '不应产生回答', tokens: 1 }
  })
  const who = invite('member')
  send({}, who)
  jobs.pump()
  await wait(15)
  act({ op: 'member.remove', id: who })
  await until(
    () => interrupted,
    (v) => v,
  )
  await until(
    () => db.runs(team)[0],
    (r) => r.status !== 'running',
  )
  assert.equal(db.runs(team)[0].status, 'error')
})

test('MCP 操作输入在审批前按服务的 JSON Schema 校验', (t) => {
  const { base, send } = fixture(t)
  const s = base.services[1]
  const submit = (args: unknown) =>
    send({ agent: base.agents[4].id, operation: { service: s.id, cap: s.allowed[0], args }, confirmed: true })
  assert.throws(() => submit({ code: 'A01', extra: '无关数据' }), /定义不匹配/)
  assert.throws(() => submit({ code: 1 }), /定义不匹配/)
  assert.throws(() => submit({}), /定义不匹配/)
  assert.ok(submit({ code: 'A02' }).id)
})
