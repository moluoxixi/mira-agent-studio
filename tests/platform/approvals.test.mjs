import assert from 'node:assert/strict'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, backends, user } from './fixture.mjs'
import { configureEnvironments, createEnvironment, createAgent } from './environments-fixture.mjs'

const approval = '/api/v1/approvals/'
const conversation = '/api/v1/conversations/'
const stale = [409, 'RECONFIRM_REQUIRED'],
  conflict = [409, 'SUBMISSION_CONFLICT']
const invalid = [400, 'INVALID_REQUEST'],
  denied = [403, 'FORBIDDEN'],
  unavailable = [503, 'CAPABILITY_UNAVAILABLE']
const submit = (submissionId = 'request1') => ({
  submissionId,
  agentId: 'A',
  agentVersion: 1,
  text: '仅限审批人核对的原始申请 ' + submissionId,
})
const command = (row, commandId) => ({ jobId: row.jobId, commandId, expectedRevision: row.revision })
const decide = (row, commandId, decision = 'approve') => ({
  ...command(row, commandId),
  approvalRequestId: row.approvalRequestId,
  decision,
})

async function setup(t, backend, ttlSeconds = 3600) {
  const f = await fixture(t, backend)
  f.config.actors.push(
    user('org', 'ADMIN'),
    user('org', 'BACKUP', 'backup'),
    user('org', 'OWNER', 'reader', false, false),
    user('other', 'OUTSIDE'),
  )
  const environments = configureEnvironments(f, backend)
  const file = join(f.dir, 'approval-policy.json')
  const rule = { tenant: 'org', team: 'sales', agentId: 'A', assignee: 'operator', ttlSeconds }
  const save = (rules = [rule]) => {
    writeFileSync(file + '.new', JSON.stringify({ version: 1, rules }), { mode: 0o600 })
    renameSync(file + '.new', file)
  }
  f.env.MIRA_APPROVAL_POLICY = file
  save()
  await f.start()
  await createEnvironment(f, 'process', 'opensandbox', 'codex')
  await createAgent(f, 'A', 'process')
  const apply = (body = submit()) => f.ok(conversation + 'submit', body, 'OWNER')
  const status = ({ jobId }) => f.ok(conversation + 'status', { jobId }, 'OWNER')
  const pending = async (token = 'ADMIN') => (await f.ok(approval + 'pending', {}, token)).items
  const count = (table) => f.sql((db) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n)
  return { f, apply, status, pending, count, save, rule, environments }
}

for (const backend of backends) {
  test(backend + ' · PF11A 未领取审批，驳回→重试 #2→批准仍为 #2，重复命令返回原回执', async (t) => {
    const { f, apply, status, pending, count, environments } = await setup(t, backend)
    const { ok, reject } = f
    const first = await apply()
    assert.deepEqual(first, {
      jobId: first.jobId,
      sessionId: first.sessionId,
      state: 'approval',
      attempt: 1,
      revision: 1,
      round: 1,
    })
    assert.deepEqual(await apply(), first)
    assert.equal(count('m_approval_request'), 1)
    await reject(...denied, approval + 'pending', {}, 'OWNER')
    await reject(401, 'UNAUTHENTICATED', approval + 'pending', {}, null)
    await reject(...invalid, approval + 'pending', { tenant: 'org' })
    assert.deepEqual(await pending('BACKUP'), [])
    assert.deepEqual(await pending('OUTSIDE'), [])
    const [request] = await pending()
    const { jobId } = first
    assert.ok(request.expiresAt > Date.now())
    assert.deepEqual(request, {
      jobId,
      approvalRequestId: request.approvalRequestId,
      requester: 'reader',
      attempt: 1,
      revision: 1,
      agentId: 'A',
      agentVersion: 1,
      text: submit().text,
      expiresAt: request.expiresAt,
    })
    const deny = decide(request, 'first', 'reject')
    await reject(...denied, approval + 'decide', deny, 'OWNER')
    await reject(...denied, approval + 'decide', deny, 'BACKUP')
    await reject(404, 'NOT_VISIBLE', approval + 'decide', deny, 'OUTSIDE')
    await reject(...denied, approval + 'cancel', command(first, 'foreigner'))
    await reject(...invalid, approval + 'decide', { ...deny, attempt: 7 })
    await reject(...invalid, approval + 'decide', { ...deny, commandId: '' })
    await reject(...invalid, approval + 'decide', { ...deny, decision: 'cancel' })
    await reject(...stale, approval + 'decide', { ...deny, expectedRevision: 2 })
    assert.equal(count('m_task_command'), 0)
    const rejection = await ok(approval + 'decide', deny)
    assert.deepEqual(rejection, { jobId, attempt: 1, revision: 2, state: 'rejected' })
    assert.deepEqual(await pending(), [])
    const retry = command(rejection, 'retry')
    const retries = await Promise.all(Array.from({ length: 3 }, () => ok(approval + 'retry', retry, 'OWNER')))
    const second = { jobId, attempt: 2, state: 'approval', revision: 3 }
    assert.deepEqual(retries, [second, second, second])
    const [renewed] = await pending()
    assert.notEqual(renewed.approvalRequestId, request.approvalRequestId)
    assert.equal(renewed.attempt, 2)
    await f.start()
    assert.deepEqual(await ok(approval + 'decide', deny), rejection)
    await reject(...conflict, approval + 'decide', { ...deny, decision: 'approve' })
    await reject(...conflict, approval + 'decide', decide(renewed, 'first'))
    await reject(...stale, approval + 'decide', { ...deny, commandId: 'old-again' })
    await reject(...stale, approval + 'decide', {
      ...deny,
      commandId: 'old-id-new-revision',
      expectedRevision: 3,
    })
    await reject(...stale, approval + 'retry', { ...retry, commandId: 'retry-old' }, 'OWNER')
    assert.deepEqual(await pending(), [renewed])
    const accept = decide(renewed, 'approved')
    const results = await Promise.all(Array.from({ length: 3 }, () => ok(approval + 'decide', accept)))
    const accepted = { jobId, attempt: 2, revision: 4, state: 'queued' }
    assert.deepEqual(results, [accepted, accepted, accepted])
    assert.deepEqual(await status(first), { ...first, ...accepted })
    assert.deepEqual(await ok(approval + 'retry', retry, 'OWNER'), second)
    assert.deepEqual(await pending(), [])
    assert.equal(count('m_submission'), 1)
    assert.equal(count('m_job_attempt'), 2)
    assert.equal(count('m_task_command'), 3)
    assert.equal(count('m_approval_request'), 2)
    assert.equal(count('m_execution_run'), 0)
    assert.equal(count('m_outbox'), 1)
    assert.equal(count('m_answer_snapshot'), 1)
    f.sql((db) => {
      assert.deepEqual(
        db
          .prepare('SELECT state FROM m_approval_request ORDER BY attempt')
          .all()
          .map((r) => r.state),
        ['rejected', 'approved'],
      )
      assert.deepEqual(
        db
          .prepare('SELECT event_type FROM m_task_event ORDER BY seq')
          .all()
          .map((r) => r.event_type),
        [
          'submitted',
          'approval.requested',
          'rejected',
          'closed',
          'retried',
          'approval.requested',
          'approved',
        ],
      )
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
    })
    const cancel = command(accepted, 'stop')
    const closed = await ok(approval + 'cancel', cancel, 'OWNER')
    assert.deepEqual(closed, { jobId, attempt: 2, revision: 5, state: 'cancelled' })
    assert.deepEqual(await ok(approval + 'cancel', cancel, 'OWNER'), closed)
    assert.deepEqual(await ok(approval + 'decide', accept), accepted)
    const next = await apply({
      sessionId: first.sessionId,
      submissionId: 'again',
      expectedRound: 1,
      text: '新一轮',
    })
    assert.equal(next.round, 2)
    await reject(...stale, approval + 'retry', command(closed, 'notLatest'), 'OWNER')
    assert.equal(count('m_job_attempt'), 3)
    assert.deepEqual(await ok(approval + 'decide', accept), accepted)
    assert.deepEqual(await ok(approval + 'cancel', cancel, 'OWNER'), closed)
    const priorEvents = count('m_task_event')
    environments.data.suites.find((s) => s.suiteId === 'opensandbox-codex').release = {
      sequence: 2,
      action: 'revoke',
      proofRef: 'withdrawn',
    }
    environments.save()
    await reject(...unavailable, '/api/v1/environments/resolve', { agentId: 'A', agentVersion: 1 })
    assert.deepEqual(await ok(approval + 'decide', accept), accepted)
    assert.deepEqual(await ok(approval + 'retry', retry, 'OWNER'), second)
    assert.equal(count('m_task_event'), priorEvents)
    assert.equal(count('m_task_command'), 4)
    assert.equal(count('m_execution_run'), 0)
    f.sql(
      (db) => db.prepare("UPDATE m_principal SET access_rev=access_rev+1 WHERE tenant_id='org'").run(),
      false,
    )
    await reject(...denied, approval + 'decide', accept)
    await reject(...denied, approval + 'cancel', cancel, 'OWNER')
  })

  test(backend + ' · PF11A 受信规则错误、同人审批、调换审批人和撤销权限均不能放行', async (t) => {
    const { f, apply, status, pending, count, save, rule, environments } = await setup(t, backend)
    const { ok, reject } = f
    save([rule, rule])
    await reject(...unavailable, conversation + 'submit', submit('duplicate-rule'), 'OWNER')
    save([{ ...rule, ttlSeconds: 0 }])
    await reject(...unavailable, conversation + 'submit', submit('bad-rule'), 'OWNER')
    save()
    await reject(...denied, conversation + 'submit', submit('self'), 'ADMIN')
    save([{ ...rule, assignee: 'absent' }])
    await reject(...denied, conversation + 'submit', submit('absent'), 'OWNER')
    for (const table of ['m_job', 'm_submission', 'm_conversation', 'm_approval_request'])
      assert.equal(count(table), 0)
    save()
    const first = await apply()
    const [old] = await pending()
    save([{ ...rule, assignee: 'backup' }])
    await reject(...stale, approval + 'decide', decide(old, 'before-transfer'))
    assert.equal((await status(first)).state, 'error')
    assert.equal(count('m_outbox'), 1)
    assert.equal(count('m_task_command'), 0)
    assert.deepEqual(await pending('BACKUP'), [])
    const retry = command(await status(first), 'reissue')
    save([])
    await reject(...stale, approval + 'retry', retry, 'OWNER')
    assert.equal(count('m_job_attempt'), 1)
    save([{ ...rule, assignee: 'backup' }])
    assert.equal((await ok(approval + 'retry', retry, 'OWNER')).state, 'approval')
    const [assigned] = await pending('BACKUP')
    assert.notEqual(assigned.approvalRequestId, old.approvalRequestId)
    assert.deepEqual(await pending(), [])
    const accepted = decide(assigned, 'backup-approval')
    await reject(...denied, approval + 'decide', accepted)
    await ok(approval + 'decide', accepted, 'BACKUP')
    f.config.actors.find((a) => a.actor === 'backup').admin = false
    f.save()
    await reject(...denied, approval + 'decide', accepted, 'BACKUP')
    f.config.actors.find((a) => a.actor === 'backup').admin = true
    f.save()
    save()
    await reject(...denied, approval + 'decide', accepted, 'BACKUP')
    const next = await apply(submit('revoked-access'))
    const [review] = await pending()
    environments.data.grants.forEach((g) => {
      g.revision++
      g.teams[0].actors = []
    })
    environments.save()
    assert.deepEqual(await pending(), [])
    await reject(...denied, approval + 'decide', decide(review, 'lost'))
    assert.equal((await status(next)).state, 'approval')
    assert.equal(count('m_execution_run'), 0)
    assert.equal(count('m_task_command'), 2)
  })

  test(backend + ' · PF11A 到期决定和到期待办各自只结案一次，重新送审不复用之前的编号', async (t) => {
    const { f, apply, pending, status, count, rule, save } = await setup(t, backend, 1)
    const first = await apply(submit('direct'))
    const second = await apply(submit('from-list'))
    const queue = await pending()
    assert.equal(queue.length, 2)
    const staleCommand = decide(
      queue.find((x) => x.jobId === first.jobId),
      'deadline',
    )
    const until = Math.max(...queue.map((r) => r.expiresAt))
    await delay(Math.max(0, until - Date.now() + 20))
    await f.reject(...stale, approval + 'decide', staleCommand)
    assert.equal((await status(first)).state, 'error')
    assert.deepEqual(await pending(), [])
    assert.deepEqual(await pending(), [])
    assert.equal((await status(second)).state, 'error')
    assert.equal(count('m_outbox'), 2)
    assert.equal(count('m_answer_snapshot'), 2)
    assert.equal(count('m_task_command'), 0)
    assert.equal(
      f.sql((db) => db.prepare("SELECT count(*) AS n FROM m_approval_request WHERE state='expired'").get().n),
      2,
    )
    save([{ ...rule, ttlSeconds: 60 }])
    const retry = await f.ok(approval + 'retry', command(await status(first), 'retry-after-expiry'), 'OWNER')
    assert.equal(retry.attempt, 2)
    const [active] = await pending()
    assert.notEqual(active.approvalRequestId, staleCommand.approvalRequestId)
    await f.reject(...stale, approval + 'decide', staleCommand)
    assert.equal((await f.ok(approval + 'decide', decide(active, 'renew'))).attempt, 2)
  })

  test(backend + ' · PF11A 取消和批准并发只接受一个；已领取的任务不得走未领取审批路径', async (t) => {
    const { f, apply, pending, status, count } = await setup(t, backend)
    const first = await apply()
    const [request] = await pending()
    const race = await Promise.all([
      f.call(approval + 'cancel', command(first, 'stop'), 'OWNER'),
      f.call(approval + 'decide', decide(request, 'approve')),
    ])
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409])
    assert.equal(race.find((r) => r.status === 409).body.code, 'RECONFIRM_REQUIRED')
    const state = await status(first)
    assert.equal(state.revision, 2)
    assert.equal(count('m_task_command'), 1)
    assert.equal(count('m_outbox'), Number(state.state === 'cancelled'))
    assert.equal(count('m_answer_snapshot'), Number(state.state === 'cancelled'))
    assert.deepEqual(await pending(), [])
    const current = await apply(submit('claimed'))
    const [assigned] = await pending()
    f.sql(
      (db) =>
        db.prepare('UPDATE m_job_attempt SET claimed_ms=? WHERE job_id=?').run(Date.now(), current.jobId),
      false,
    )
    assert.deepEqual(await pending(), [])
    await f.reject(...stale, approval + 'cancel', command(current, 'owned-elsewhere'), 'OWNER')
    await f.reject(...stale, approval + 'decide', decide(assigned, 'too-late'))
    assert.deepEqual(await status(current), current)
    assert.equal(count('m_task_command'), 1)
    assert.equal(count('m_execution_run'), 0)
  })

  test(backend + ' · PF11A 命令回执写入失败时原子回滚，修复后原号仅关闭一次', async (t) => {
    const { f, apply, pending, status, count } = await setup(t, backend)
    const first = await apply()
    const [request] = await pending()
    const rejection = decide(request, 'atomic', 'reject')
    const before = count('m_task_event')
    f.sql(
      (db) =>
        db.exec(`CREATE TRIGGER fixture_command_failure BEFORE INSERT ON m_task_command
      BEGIN SELECT RAISE(ABORT,'fixture unavailable'); END;`),
      false,
    )
    try {
      await f.reject(...unavailable, approval + 'decide', rejection)
      assert.deepEqual(await status(first), first)
      assert.deepEqual(await pending(), [request])
      assert.equal(count('m_task_event'), before)
      assert.equal(count('m_task_command'), 0)
      assert.equal(count('m_outbox'), 0)
      assert.equal(count('m_answer_snapshot'), 0)
    } finally {
      f.sql((db) => db.exec('DROP TRIGGER fixture_command_failure'), false)
    }
    const result = await f.ok(approval + 'decide', rejection)
    assert.deepEqual(await f.ok(approval + 'decide', rejection), result)
    assert.equal(result.state, 'rejected')
    assert.equal(count('m_task_command'), 1)
    assert.equal(count('m_outbox'), 1)
    assert.equal(count('m_answer_snapshot'), 1)
  })
}
