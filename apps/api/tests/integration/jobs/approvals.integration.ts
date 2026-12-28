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
  assert.equal(jobs.update(user, { op: 'retry', id: j.id, team }), undefined)
  const [renewed] = jobs.list(publisher, { op: 'list', team }).approvals
  assert.throws(() => jobs.update(publisher, { op: 'approve', team, id: j.id }), {
    code: 'RECONFIRM_REQUIRED',
  })
  jobs.update(publisher, {
    op: 'approve',
    team,
    id: j.id,
    approvalRequestId: renewed.approvalRequestId,
    expectedRevision: renewed.updated,
    commandId: 'approve-retry',
  })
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
  assert.equal(jobs.read(member, team, b.id).attempt, 1)
  const review = jobs.inspect(user, { op: 'inspect', team, id: b.id })
  assert.deepEqual(review.arguments, { code: 'A01' })
  assert.throws(() => jobs.inspect(member, { op: 'inspect', team, id: b.id }), denied)
  assert.throws(() => jobs.update(user, { op: 'approve', team, id: b.id, proof: 'stale' }), /确认本次操作/)
  jobs.update(user, { op: 'approve', id: b.id, team, proof: review.proof })
  assert.equal(jobs.read(member, team, b.id).attempt, 1)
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

test('W26 · 旧申请不能批准改期任务，只有同一审批命令可按现权回读原决定', async (t) => {
  const { team, user, send, jobs, act, invite, db } = fixture(t)
  const reviewer = invite('publisher')
  act({ op: 'policy.update', approveTasks: true })
  const { id, session } = send({ due: Date.now() + 100000 })
  const command = (job: string, commandId: string) => {
    const row = jobs.list(reviewer, { op: 'list', team }).approvals.find((j) => j.id === job)!
    assert.ok(row.approvalRequestId)
    return {
      op: 'approve',
      team,
      id: job,
      commandId,
      approvalRequestId: row.approvalRequestId,
      expectedRevision: row.updated,
    }
  }
  const original = command(id, 'first')
  assert.deepEqual(command(id, 'first'), original)
  const receipt = jobs.update(reviewer, original)
  assert.deepEqual(receipt, {
    ok: true,
    approvalRequestId: original.approvalRequestId,
    attempt: 1,
    decision: 'approved',
  })
  jobs.update(user, { op: 'reschedule', team, id, due: Date.now() + 200000 })
  const next = command(id, 'rescheduled')
  assert.notEqual(next.approvalRequestId, original.approvalRequestId)
  const pending = jobs.read(user, team, id)
  assert.equal(pending.status, 'approval')
  assert.deepEqual(jobs.update(reviewer, original), receipt)
  assert.throws(() => jobs.update(reviewer, { ...original, op: 'reject', reason: '旧页改决定' }), {
    code: 'SUBMISSION_CONFLICT',
  })
  assert.throws(() => jobs.update(reviewer, { ...original, commandId: 'stale' }), {
    code: 'RECONFIRM_REQUIRED',
  })
  assert.throws(() => jobs.update(reviewer, { op: 'approve', id, team }), { code: 'RECONFIRM_REQUIRED' })
  assert.throws(() => jobs.update(reviewer, { ...next, expectedRevision: original.expectedRevision }), {
    code: 'RECONFIRM_REQUIRED',
  })
  assert.throws(() => jobs.update(reviewer, { ...next, commandId: '' }), { status: 400 })
  assert.throws(() => jobs.update(reviewer, { ...next, attempt: 99 }), { status: 409 })
  assert.throws(() => jobs.update(reviewer, { ...next, volume: 'override' }), { status: 409 })
  assert.throws(() => jobs.update(reviewer, { ...next, nativeSession: 'override' }), { status: 409 })
  assert.throws(() => jobs.update(user, next), denied)
  assert.deepEqual(jobs.read(user, team, id), pending)
  const reject = { ...next, op: 'reject', reason: '需要补件' }
  const rejection = jobs.update(reviewer, reject)
  const rows = () => db.db.prepare('SELECT count(*) AS n FROM jobEvents WHERE job=?').get(id)
  const after = rows()
  assert.deepEqual(jobs.update(reviewer, reject), rejection)
  assert.throws(() => jobs.update(reviewer, { ...reject, reason: '不同原因' }), {
    code: 'SUBMISSION_CONFLICT',
  })
  assert.deepEqual(rows(), after)
  assert.equal(jobs.read(user, team, id).status, 'rejected')
  assert.doesNotMatch(
    JSON.stringify(jobs.list(user, { team, op: 'list', session })),
    /approvalCommands|approvalRequestId|legacyReview/,
  )
  const other = send()
  assert.throws(() => jobs.update(reviewer, command(other.id, 'first')), { code: 'SUBMISSION_CONFLICT' })
  act({ op: 'member.remove', id: reviewer })
  assert.throws(() => jobs.update(reviewer, original), denied)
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
