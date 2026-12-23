import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import test from 'node:test'
import { backends } from './fixture.mjs'
import { createAgent, createEnvironment } from './environments-fixture.mjs'
import { cleanupProofs, proof, setupRuntime, configureApproval } from './runtime-fixture.mjs'

const stale = [409, 'RECONFIRM_REQUIRED']
const conflict = [409, 'SUBMISSION_CONFLICT']
const approval = '/api/v1/approvals/'
const cleanup = ({ ticket, mount }) => ({ ticket, ...cleanupProofs(ticket, mount) })
const attach = ({ ticket, mount }, resourceId) => ({
  ticket,
  mount,
  resourceId,
  mountProof: proof(ticket, mount, 'mount', mount.baseDigest, mount.historyHash),
})
const one = (f, sql, ...args) => f.sql((db) => ({ ...db.prepare(sql).get(...args) }))
const change = (f, sql, ...args) => f.sql((db) => db.prepare(sql).run(...args), false)
const count = (f, source) => one(f, 'SELECT count(*) AS n FROM ' + source).n
const idle = { state: 'idle' }
const ended = (f, expected) => {
  for (const table of ['m_job_lease', 'm_instance_lease', 'm_writer_grant']) {
    assert.equal(count(f, table), expected)
    assert.equal(count(f, table + ' WHERE ended_ms IS NULL'), 0)
  }
}
async function snapshot(s, { ticket, mount }) {
  const { historyHash } = await s.node('context', { ticket })
  assert.deepEqual(await s.node('freeze', { ticket }), { state: 'finalizing' })
  // This suite tests orchestration receipts. Physical file I/O is covered by the reference node.
  const digest = 'd'.repeat(64),
    sizeBytes = 1024
  return {
    ticket,
    digest,
    historyHash,
    sizeBytes,
    saveProof: proof(ticket, mount, 'save', digest, String(sizeBytes), historyHash),
  }
}
for (const backend of backends) {
  test(backend + ' · PF11A/B 第 4 次被驳回，重试待批、批准、恢复领取、结案均保留第 5 次', async (t) => {
    const s = await setupRuntime(t, backend)
    const { f, submit, claim, mount, node } = s
    const { review } = await configureApproval(f)
    const { jobId, sessionId } = await submit()
    for (let attempt = 1; attempt <= 4; attempt++) {
      const rejected = await review('reject')
      assert.deepEqual(rejected, { jobId, attempt, revision: 2 * attempt, state: 'rejected' })
      const retry = { jobId, expectedRevision: rejected.revision, commandId: 'retry-' + attempt }
      const pending = { jobId, attempt: attempt + 1, revision: 2 * attempt + 1, state: 'approval' }
      assert.deepEqual(await f.ok(approval + 'retry', retry, 'READER'), pending)
      assert.deepEqual(await f.ok(approval + 'retry', retry, 'READER'), pending)
      assert.deepEqual(await claim(), idle)
    }
    const { items } = await f.ok(approval + 'pending')
    assert.equal(items.length, 1)
    assert.equal(items[0].attempt, 5)
    const command = {
      jobId,
      approvalRequestId: items[0].approvalRequestId,
      expectedRevision: 9,
      commandId: 'accept-fifth',
      decision: 'approve',
    }
    const queued = { jobId, attempt: 5, revision: 10, state: 'queued' }
    assert.deepEqual(await f.ok(approval + 'decide', command), queued)
    await f.start()
    assert.deepEqual(await f.ok(approval + 'decide', command), queued)
    assert.equal(count(f, 'm_execution_run'), 0)
    const run = await claim('claim-fifth')
    assert.equal(run.ticket.attempt, 5)
    assert.equal(run.ticket.jobId, jobId)
    assert.deepEqual(await claim('claim-fifth'), run)
    await mount(run)
    await node('save', await snapshot(s, run))
    assert.deepEqual(await node('release', cleanup(run)), { state: 'done' })
    assert.deepEqual(await f.ok(approval + 'decide', command), queued)
    const result = await f.ok('/api/v1/conversations/status', { jobId }, 'READER')
    assert.equal(result.attempt, 5)
    assert.equal(result.state, 'done')
    assert.equal(result.sessionId, sessionId)
    assert.equal(count(f, 'm_job_attempt'), 5)
    assert.equal(count(f, "m_approval_request WHERE state='approved'"), 1)
    assert.equal(count(f, 'm_execution_run'), 1)
    assert.deepEqual(await claim(), idle)
    ended(f, 1)
  })

  test(backend + ' · PF11B 逐项核准后才登记环境，审批条件不符不写库也不阻塞其他 Agent', async (t) => {
    const s = await setupRuntime(t, backend)
    const { f, submit, claim, node, deny, registry } = s
    const { review, save, rule } = await configureApproval(f)
    await createAgent(f, 'B', 'first')
    const submitted = await submit()
    await review('approve')
    save([{ ...rule, ttlSeconds: 1 }])
    // The disabled candidate must be rejected before calling the registry.
    change(
      f,
      "CREATE TRIGGER reject_registry BEFORE INSERT ON m_suite_check BEGIN SELECT RAISE(ABORT,'unexpected registry load'); END",
    )
    assert.deepEqual(await claim(), idle)
    change(f, 'DROP TRIGGER reject_registry')
    const healthy = await submit({ agentId: 'B' })
    writeFileSync(f.env.MIRA_ENVIRONMENTS_CONFIG, '{')
    await deny(503, 'CAPABILITY_UNAVAILABLE', 'claim', { requestId: 'malformed' })
    registry.save()
    const plan = await claim()
    assert.equal(plan.ticket.jobId, healthy.jobId)
    await node('abort', cleanup(plan))
    save()
    const approved = await claim()
    assert.equal(approved.ticket.jobId, submitted.jobId)
    await s.mount(approved)
    await node('save', await snapshot(s, approved))
    assert.deepEqual(await node('release', cleanup(approved)), { state: 'done' })
    ended(f, 2)
  })

  test(backend + ' · PF11B 停用知识库与已下架环境只拦关联 Agent，其他任务继续领取', async (t) => {
    const { f, submit, claim, node } = await setupRuntime(t, backend, { provider: 'dify' })
    const old = await createEnvironment(f, 'old', 'opensandbox', 'codex')
    await createAgent(f, 'B', 'old')
    await createAgent(f, 'C', 'first')
    await submit()
    await submit({ agentId: 'B' })
    await f.ok('disable', { revision: 1 })
    await f.ok('/api/v1/environments/retire', old)
    const healthy = await submit({ agentId: 'C' })
    const plan = await claim()
    assert.equal(plan.ticket.jobId, healthy.jobId)
    await node('abort', cleanup(plan))
    assert.deepEqual(await claim(), idle)
    assert.equal(count(f, "m_job_attempt WHERE state='queued' AND claimed_ms IS NULL"), 2)
    ended(f, 1)
  })

  test(backend + ' · PF11B 外挂盘不可恢复只拦原会话，数据库故障仍整笔回滚', async (t) => {
    const s = await setupRuntime(t, backend)
    const { f, submit, claim, mount, node, deny } = s
    const { sessionId } = await submit()
    const first = await claim()
    await mount(first)
    await node('save', await snapshot(s, first))
    await node('abort', cleanup(first))
    const blocked = await f.ok(
      '/api/v1/conversations/submit',
      {
        submissionId: randomUUID(),
        sessionId,
        expectedRound: 1,
        text: '不可跳过当前检查点',
      },
      'READER',
    )
    await deny(...stale, 'claim', { requestId: 'blocked' })
    const healthy = await submit()
    const selected = await claim('second')
    assert.equal(selected.ticket.jobId, healthy.jobId)
    assert.deepEqual(await f.ok('/api/v1/conversations/status', { jobId: blocked.jobId }, 'READER'), blocked)
    assert.equal(one(f, 'SELECT count(*) AS n FROM m_job_lease WHERE job_id=?', blocked.jobId).n, 0)
    assert.equal(
      one(f, "SELECT count(*) AS n FROM m_task_event WHERE event_type='leasing' AND job_id=?", blocked.jobId)
        .n,
      0,
    )
    await node('abort', cleanup(selected))
    ended(f, 2)
    await submit()
    change(
      f,
      "CREATE TRIGGER reject_lease BEFORE INSERT ON m_instance_lease BEGIN SELECT RAISE(ABORT,'simulated lease failure'); END",
    )
    await deny(503, 'CAPABILITY_UNAVAILABLE', 'claim', { requestId: 'blocked' })
    assert.equal(count(f, 'm_execution_run'), 2)
    assert.equal(count(f, 'm_runtime_instance'), 2)
    ended(f, 2)
    change(f, 'DROP TRIGGER reject_lease')
    const recovered = await claim('blocked')
    assert.equal(recovered.state, 'leasing')
    await node('abort', cleanup(recovered))
    ended(f, 3)
  })

  test(backend + ' · PF11B 已登记资源被提前标停时拒发正文，归属矛盾保留待核', async (t) => {
    const { f, submit, claim, mount, deny } = await setupRuntime(t, backend)
    await submit()
    const plan = await claim()
    const resourceId = randomUUID()
    await mount(plan, resourceId)
    assert.throws(
      () => change(f, 'UPDATE m_provider_resource SET provider_ref=?', randomUUID()),
      /protected fact/,
    )
    change(f, 'UPDATE m_provider_resource SET stopped_ref=?', 'a'.repeat(64))
    await deny(...stale, 'context', { ticket: plan.ticket })
    await deny(...stale, 'abort', cleanup(plan))
    assert.equal(count(f, 'm_task_step'), 0)
    assert.equal(count(f, 'm_job_lease WHERE ended_ms IS NULL'), 1)
    assert.equal(count(f, 'm_answer_snapshot'), 0)
    assert.equal(count(f, 'm_release_intent'), 0)
  })

  test(backend + ' · PF11B 单槽领取，伪票与资源复用被拒，同号回读和并发回收只结案一次', async (t) => {
    const s = await setupRuntime(t, backend)
    const { f, node, deny, submit, claim, mount } = s
    const first = await submit()
    const run = await claim('one'),
      { ticket, binding } = run
    assert.equal(run.state, 'leasing')
    assert.equal(ticket.jobId, first.jobId)
    assert.equal(binding.suiteVersion, 'v1')
    assert.equal(binding.harness, 'codex')
    assert.equal(binding.sandbox, 'opensandbox')
    assert.equal(JSON.stringify(run).includes('材料'), false)
    const second = await submit()
    assert.deepEqual(await claim('two'), idle)
    for (const k of Object.keys(ticket)) {
      const other = { ...ticket, [k]: typeof ticket[k] === 'string' ? randomUUID() : ticket[k] + 1 }
      await deny(404, 'NOT_VISIBLE', 'status', { ticket: other })
      await deny(404, 'NOT_VISIBLE', 'abort', { ...cleanup(run), ticket: other })
    }
    await deny(...stale, 'context', { ticket })
    const resourceId = randomUUID()
    assert.deepEqual(await mount(run, resourceId), { state: 'running' })
    assert.deepEqual(await mount(run, resourceId), { state: 'running' })
    await deny(...conflict, 'mount', attach(run, randomUUID()))
    assert.deepEqual(await claim('one'), { ...run, state: 'running' })
    const snapshotData = await snapshot(s, run)
    await deny(...stale, 'release', cleanup(run))
    await node('freeze', { ticket })
    assert.equal(count(f, 'm_finish_intent'), 1)
    const stored = await node('save', snapshotData)
    assert.deepEqual(await node('save', snapshotData), stored)
    assert.equal(count(f, 'm_release_intent'), 1)
    assert.equal(count(f, 'm_answer_snapshot'), 0)
    assert.equal(count(f, 'm_outbox'), 0)
    for (const p of ['stopProof', 'detachProof', 'terminateProof', 'cleanupProof']) {
      await deny(...conflict, 'release', { ...cleanup(run), [p]: 'b'.repeat(64) })
    }
    assert.equal(count(f, 'm_instance_lease WHERE ended_ms IS NULL'), 1)
    assert.equal(count(f, "m_release_intent WHERE state='prepared'"), 1)
    const result = await Promise.all([node('release', cleanup(run)), node('release', cleanup(run))])
    assert.deepEqual(result, [{ state: 'done' }, { state: 'done' }])
    assert.deepEqual(await node('status', { ticket }), { state: 'done', checkpointVersion: 1 })
    assert.deepEqual(await claim('one'), { ...run, state: 'done' })
    assert.deepEqual(await node('abort', cleanup(run)), { state: 'done' })
    assert.equal(count(f, "m_task_event WHERE event_type='closed'"), 1)
    assert.equal(count(f, "m_job_attempt WHERE dc_path_kind='executed' AND dc_final_seq IS NOT NULL"), 1)
    assert.equal(count(f, 'm_provider_resource WHERE stopped_ref IS NOT NULL'), 1)
    assert.equal(count(f, "m_release_intent WHERE state='proved'"), 1)
    assert.equal(count(f, "m_answer_snapshot WHERE state='delivered'"), 1)
    assert.equal(count(f, "m_outbox WHERE topic='job.closed'"), 1)
    ended(f, 1)
    const next = await claim('two')
    assert.equal(next.ticket.jobId, second.jobId)
    await deny(...conflict, 'mount', attach(next, resourceId))
    await deny(...conflict, 'abort', { ...cleanup(run), ticket: next.ticket })
    assert.deepEqual(await node('abort', cleanup(next)), { state: 'error' })
    assert.deepEqual(await node('abort', cleanup(next)), { state: 'error' })
    assert.equal(count(f, "m_runtime_instance WHERE state='failed' AND negative_ref IS NOT NULL"), 1)
    assert.equal(count(f, "m_finish_intent WHERE save_state='unneeded'"), 1)
    assert.equal(count(f, 'm_release_intent'), 1)
    assert.equal(count(f, 'm_outbox'), 2)
    ended(f, 2)
  })

  test(backend + ' · PF11B 审批对应确切尝试，删除或变更规则不会释放权限，已领取后只许收尾', async (t) => {
    const { f, node, deny, submit, claim, mount } = await setupRuntime(t, backend)
    const { review, save, rule } = await configureApproval(f)
    const { jobId, state } = await submit()
    assert.equal(state, 'approval')
    assert.deepEqual(await claim(), idle)
    const rejected = await review('reject')
    const retry = await f.ok(
      approval + 'retry',
      { jobId, expectedRevision: rejected.revision, commandId: 'retry' },
      'READER',
    )
    assert.equal(retry.attempt, 2)
    assert.deepEqual(await claim(), idle)
    const approved = await review('approve')
    assert.equal(approved.attempt, 2)
    save([])
    assert.deepEqual(await claim(), idle)
    save([{ ...rule, ttlSeconds: 600 }])
    assert.deepEqual(await claim(), idle)
    assert.equal(count(f, 'm_job_lease'), 0)
    save()
    const run = await claim()
    assert.equal(run.ticket?.attempt, 2)
    const { ticket } = run
    await mount(run)
    const live = await f.ok('/api/v1/conversations/status', { jobId }, 'READER')
    await f.reject(
      ...stale,
      approval + 'cancel',
      { jobId, expectedRevision: live.revision, commandId: 'late' },
      'READER',
    )
    save([])
    await deny(...stale, 'context', { ticket })
    assert.equal(count(f, 'm_task_step'), 0)
    assert.deepEqual(await node('abort', cleanup(run)), { state: 'error' })
    assert.equal(count(f, "m_finish_intent WHERE save_state='gap'"), 1)
    assert.equal(count(f, "m_answer_snapshot WHERE state='delivered'"), 0)
    ended(f, 1)
  })

  test(backend + ' · PF11B 任一租约失效即停，原票仍能清理，已存快照不得交付', async (t) => {
    const s = await setupRuntime(t, backend)
    const { f, node, deny, submit, claim, mount } = s
    await submit()
    const first = await claim()
    await mount(first)
    await submit()
    change(f, 'UPDATE m_job_lease SET expires_ms=heartbeat_ms+1')
    await deny(...stale, 'context', { ticket: first.ticket })
    assert.deepEqual(await claim(), idle)
    assert.deepEqual(await node('abort', cleanup(first)), { state: 'error' })
    const second = await claim()
    await mount(second)
    await node('save', await snapshot(s, second))
    change(f, 'UPDATE m_instance_lease SET expires_ms=heartbeat_ms+1 WHERE ended_ms IS NULL')
    assert.deepEqual(await node('release', cleanup(second)), { state: 'error' })
    assert.equal(count(f, "m_answer_snapshot WHERE state='blocked' AND utf16_end=0"), 2)
    assert.equal(count(f, 'm_workspace_head WHERE usable=1'), 0)
    ended(f, 2)
  })

  test(backend + ' · PF11B 协作任务保留排队，节点套件失权后仅可凭原票回收', async (t) => {
    const { f, node, deny, submit, claim, mount, runtime } = await setupRuntime(t, backend)
    await createAgent(f, 'B', 'first')
    await createAgent(f, 'C', 'first', [{ agentId: 'B', agentVersion: 1 }])
    const multi = await submit({ agentId: 'C' })
    assert.deepEqual(await claim(), idle)
    const single = await submit()
    runtime.data.suiteIds = ['aliyun-dsh']
    runtime.save()
    assert.deepEqual(await claim(), idle)
    runtime.data.suiteIds = ['opensandbox-codex']
    runtime.save()
    const run = await claim()
    assert.equal(run.ticket.jobId, single.jobId)
    await mount(run)
    runtime.data.suiteIds = []
    runtime.save()
    await deny(403, 'FORBIDDEN', 'context', { ticket: run.ticket })
    assert.deepEqual(await node('abort', cleanup(run)), { state: 'error' })
    const current = await f.ok('/api/v1/conversations/status', { jobId: multi.jobId }, 'READER')
    assert.deepEqual(current, multi)
    assert.equal(count(f, 'm_execution_run'), 1)
    ended(f, 1)
  })

  test(backend + ' · PF11B 结案通知入库失败时租约、凭证、快照和终态一并回滚，原票可重试', async (t) => {
    const s = await setupRuntime(t, backend)
    const { f, submit, claim, mount, node, deny } = s
    await submit()
    const run = await claim()
    await mount(run)
    await node('save', await snapshot(s, run))
    change(
      f,
      "CREATE TRIGGER reject_outbox BEFORE INSERT ON m_outbox BEGIN SELECT RAISE(ABORT,'simulated failure'); END",
    )
    await deny(503, 'CAPABILITY_UNAVAILABLE', 'release', cleanup(run))
    assert.deepEqual(await node('status', { ticket: run.ticket }), {
      state: 'finalizing',
      checkpointVersion: 1,
    })
    assert.equal(count(f, 'm_instance_lease WHERE ended_ms IS NULL'), 1)
    assert.equal(count(f, 'm_job_lease WHERE ended_ms IS NULL'), 1)
    assert.equal(count(f, 'm_provider_resource WHERE stopped_ref IS NULL'), 1)
    assert.equal(count(f, "m_task_event WHERE event_type='closed'"), 0)
    assert.equal(count(f, 'm_answer_snapshot'), 0)
    assert.equal(count(f, 'm_workspace_head WHERE usable=1'), 0)
    change(f, 'DROP TRIGGER reject_outbox')
    assert.deepEqual(await node('release', cleanup(run)), { state: 'done' })
    assert.equal(count(f, 'm_outbox'), 1)
    assert.equal(count(f, 'm_answer_snapshot'), 1)
    ended(f, 1)
  })
}
