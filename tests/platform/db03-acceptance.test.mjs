import { stockBinding } from './db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { acceptance, signIn } from './db03-acceptance.mjs'
import { agentId } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'
import { eventually } from '../authorization/support.mjs'
import { confirmed, continueCall, lookup, portalClient } from '../authorization/stack.mjs'

const jobs = '/api/v1/jobs/'
const enterprise = '/api/v1/enterprise/'

function checkpoint(f, tenant, execution) {
  return f.sql((db) =>
    db
      .prepare(
        `SELECT r.node_id,r.state,c.workspace_id,c.version,c.thread_id,c.native_offset,
    l.ended_ms job_end,i.ended_ms instance_end,h.version head,rc.run_id restored
    FROM m_execution_run r JOIN m_checkpoint c USING(tenant_id,space_id,run_id)
    JOIN m_workspace_head h USING(tenant_id,space_id,workspace_id)
    JOIN m_job_lease l USING(tenant_id,space_id,run_id)
    JOIN m_runtime_instance instance USING(tenant_id,space_id,run_id)
    JOIN m_instance_lease i USING(tenant_id,space_id,instance_id)
    LEFT JOIN m_restore_check rc USING(tenant_id,space_id,run_id)
    WHERE r.tenant_id=? AND r.job_id=?`,
      )
      .get(tenant, execution),
  )
}
const tag = (id) => createHash('sha256').update(id).digest('hex')

test(
  'BA62/T43 | one installation, manual and push tenants, OIDC, release, knowledge, same stock and two distinct orders',
  { timeout: 320000 },
  async (t) => {
    const { f, contexts } = await acceptance(t)
    const facts = []
    await f.refuseStart({ MIRA_PLATFORM_PORT: '0' })
    for (const ctx of contexts) {
      const { local, route, provider, company, stack, employee } = ctx
      let { post } = employee
      const { basisId } = route
      const visible = (await post('/api/v1/agents/available')).items[0]
      assert.equal(visible.basisId, basisId)
      assert.deepEqual(visible.tools, ['stock_lookup', 'submit_outbound', 'get_outbound'].map(stockBinding))
      const citations = await post('/api/v1/knowledge/search', {
        requestId: 'find',
        expectedRevision: 1,
        query: '库存流程',
      })
      const citationId = citations.items[0].citationId
      const guide = {
        agentId,
        basisId,
        selection: visible,
        submissionId: 'guide',
        citationIds: [citationId],
        text: '如何核对库存？',
      }
      const turn = await post('/api/jobs', guide)
      const conflict = await employee.session.go(
        f.base + '/api/jobs',
        { ...guide, text: '另一笔问题' },
        { 'X-Mira-Space': 'store' },
        true,
      )
      assert.deepEqual([conflict.status, conflict.data.code], [409, 'SUBMISSION_CONFLICT'])
      // No browser traffic during the queue delay. The worker must renew the original five-second IAM grant.
      if (company.tenant === 'north') await pause(5100)
      assert.equal((await runNode(local, 'node', turn.jobId)).state, 'done')
      const page = await post(jobs + 'events', { jobId: turn.jobId, after_seq: 0 })
      assert.equal(page.terminal, true)
      assert.ok(page.answer.finished)
      assert.deepEqual(
        (await post(jobs + 'events', { jobId: turn.jobId, after_seq: page.lastSeq })).answer,
        page.answer,
      )
      assert.match(JSON.stringify(provider.calls.at(-1).request), /只读片段/)
      assert.equal(stack.stock(), 120)
      const operations = new Set()
      let original
      const tool = async (tool, key, args, previous) => {
        const binding = previous
          ? { sessionId: previous.sessionId, expectedRound: previous.round }
          : { agentId, basisId, selection: visible }
        const submission = {
          ...binding,
          submissionId: key,
          tool: stockBinding(tool),
          text: tool === 'stock_lookup' ? '查询 MILK-01' : '本次出库一箱 MILK-01',
        }
        const job = await post('/api/jobs', submission)
        const jobId = job.jobId
        assert.equal(job.state, 'waiting')
        let step = await post(enterprise + 'prepare', {
          requestId: key,
          jobId,
          step: key,
          ordinal: 1,
          tool,
          args,
        })
        const id = step.id
        if (tool === 'submit_outbound') {
          assert.equal(step.status, 'confirmation')
          const input = { requestId: key, id, expectedRevision: step.revision, decision: 'confirm' }
          step = await post(enterprise + 'confirm', input)
          assert.deepEqual(await post(enterprise + 'confirm', input), step)
        }
        step = await post(enterprise + 'dispatch', { requestId: key, id, expectedRevision: step.revision })
        if (step.status === 'interaction_required') {
          await stack.authorize(step.url)
          step = await post(enterprise + 'continue', { requestId: key, id, expectedRevision: step.revision })
        }
        assert.deepEqual(await post('/api/jobs', submission), job)
        return { jobId, id, job, step }
      }
      const read = await tool('stock_lookup', 'stock', lookup)
      const available = await post(enterprise + 'receipt', { id: read.id })
      assert.equal(available.result.available, 120)
      const checked = await post(jobs + 'read', { jobId: read.jobId })
      const finishRead = await post(jobs + 'resume', {
        requestId: 'finish-read',
        jobId: read.jobId,
        expectedRevision: checked.revision,
        receiptOnly: false,
      })
      assert.equal((await runNode(local, 'node', finishRead.attemptId)).state, 'done')
      assert.match(JSON.stringify(provider.calls.at(-1).request), /MILK-01.*120/)
      assert.equal((await post(jobs + 'read', { jobId: read.jobId })).state, 'succeeded')
      const savedRead = checkpoint(f, company.tenant, finishRead.attemptId)
      assert.ok(savedRead.job_end && savedRead.instance_end)
      assert.equal(savedRead.state, 'released')
      assert.equal(savedRead.version, savedRead.head)
      const receipts = []
      const count = (table) =>
        f.sql(
          (db) => db.prepare('SELECT COUNT(*) n FROM ' + table + ' WHERE tenant_id=?').get(company.tenant).n,
        )
      let restored
      for (const index of [1, 2]) {
        const key = 'order-' + index
        const { jobId, id, job, step } = await tool(
          'submit_outbound',
          key,
          { ...lookup, quantity: 1 },
          index === 1 ? read.job : undefined,
        )
        assert.equal(job.sessionId === read.job.sessionId, index === 1)
        assert.notEqual(job.sessionId, turn.sessionId)
        const roots = count('m_execution_run')
        if (index === 1) assert.deepEqual(checkpoint(f, company.tenant, finishRead.attemptId), savedRead)
        assert.equal(step.status, 'enterprise_pending')
        const operationId = step.operationId
        assert.ok(operationId && !operations.has(operationId))
        operations.add(operationId)
        assert.equal(stack.stock(), 121 - index)
        await stack.decide(operationId, 'approve')
        assert.equal(stack.stock(), 121 - index)
        assert.equal(
          stack.wdb.prepare('SELECT state FROM applications WHERE operation=?').get(operationId).state,
          'approved',
        )
        await stack.decide(operationId, 'execute')
        assert.equal(stack.stock(), 120 - index)
        await eventually(
          () =>
            stack.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(operationId)?.status ===
            'done',
        )
        const receipt = await post(enterprise + 'receipt', { id })
        assert.equal(receipt.status, 'succeeded')
        assert.equal((await post(enterprise + 'receipt', { operationId })).id, id)
        assert.equal(count('m_execution_run'), roots)
        const delivery = stack.gdb
          .prepare('SELECT COUNT(*) n FROM dispatches WHERE operation=?')
          .get(operationId).n
        const received = stack.wdb
          .prepare("SELECT COUNT(*) n FROM applications WHERE operation=? AND state='done'")
          .get(operationId).n
        const record = stack.wdb.prepare('SELECT * FROM outbound WHERE operation_id=?').get(operationId)
        assert.deepEqual(
          [
            delivery,
            received,
            record.sku,
            record.quantity,
            record.status,
            record.before_count,
            record.after_count,
          ],
          [1, 1, 'MILK-01', 1, 'done', 121 - index, 120 - index],
        )
        assert.equal(receipt.operationId, operationId)
        assert.equal(receipt.receiptId, record.receipt)
        const byTicket = await post(enterprise + 'receipt', { receiptId: record.receipt })
        assert.deepEqual(byTicket, receipt)
        assert.equal(count('m_execution_run'), roots)
        const saved = await post(jobs + 'read', { jobId })
        assert.equal(saved.state, 'receipt')
        if (index === 2) {
          await f.stop()
          await f.start()
          post = (await signIn(local, stack, company)).post
          assert.equal((await post(jobs + 'read', { jobId })).operationId, operationId)
          assert.deepEqual(await post(enterprise + 'receipt', { receiptId: record.receipt }), receipt)
        }
        const before = await post('/api/v1/budget/balance')
        const calls = provider.calls.length
        const resume = { requestId: key, jobId, expectedRevision: saved.revision, receiptOnly: index === 2 }
        const result = await post(jobs + 'resume', resume)
        if (index === 1) {
          assert.notEqual(result.attemptId, job.attemptId)
          assert.equal((await runNode(local, 'node2', result.attemptId)).state, 'done')
          restored = checkpoint(f, company.tenant, result.attemptId)
          assert.ok(restored.job_end && restored.instance_end && restored.restored)
          assert.equal(restored.state, 'released')
          assert.notEqual(restored.node_id, savedRead.node_id)
          assert.equal(restored.workspace_id, savedRead.workspace_id)
          assert.equal(restored.thread_id, savedRead.thread_id)
          assert.equal(restored.version, savedRead.version + 1)
          assert.ok(restored.native_offset > savedRead.native_offset)
          assert.match(JSON.stringify(provider.calls.at(-1).request), /查询 MILK-01.*120.*本次出库/)
          original = operationId
        } else {
          assert.equal(result.attemptId, job.attemptId)
          assert.equal(provider.calls.length, calls)
          assert.deepEqual(await post('/api/v1/budget/balance'), before)
        }
        const current = await post(jobs + 'read', { jobId })
        assert.equal(current.state, 'succeeded')
        assert.deepEqual(await post(jobs + 'resume', resume), result)
        assert.equal(stack.stock(), 120 - index)
        const auditedReads = f.sql((db) => {
          const audit = db.prepare(
            "SELECT COUNT(*) n FROM m_audit_event WHERE tenant_id=? AND actor='reader' AND action=? AND digest=?",
          )
          const reads = (key, value) =>
            audit.get(company.tenant, 'enterprise.receipt.' + key, tag(JSON.stringify({ [key]: value }))).n
          return {
            operationId: reads('operationId', operationId),
            receiptId: reads('receiptId', record.receipt),
          }
        })
        assert.deepEqual(auditedReads, { operationId: 1, receiptId: index })
        assert.equal(
          stack.gdb.prepare('SELECT COUNT(*) n FROM dispatches WHERE operation=?').get(operationId).n,
          1,
        )
        receipts.push({
          auditedReads,
          operation: tag(operationId),
          receipt: tag(record.receipt),
          ticketMatched: byTicket.operationId === operationId && byTicket.id === id,
          delivery,
          received,
          status: receipt.status,
          before: record.before_count,
          after: record.after_count,
          quantity: record.quantity,
          newAttempt: result.attemptId !== job.attemptId,
          newRuns: count('m_execution_run') - roots,
          modelCalls: provider.calls.length - calls,
        })
      }
      const list = await post(jobs + 'list')
      assert.equal(list.items.length, 4)
      const follow = await post('/api/jobs', {
        sessionId: turn.sessionId,
        expectedRound: 1,
        submissionId: 'follow',
        text: '上一轮讲了什么？',
      })
      assert.equal((await runNode(local, 'node2', follow.jobId)).state, 'done')
      assert.equal(stack.stock(), 118)
      for (const [table, n] of [
        ['m_job', 5],
        ['m_submission', 5],
        ['m_job_attempt', 7],
        ['m_execution_run', 4],
        ['m_job_lease', 4],
        ['m_instance_lease', 4],
        ['m_workspace_head', 2],
        ['m_agent_release', 1],
        ['m_action_confirmation', 2],
      ])
        assert.equal(count(table), n, company.tenant + ' ' + table)
      assert.equal(stack.count('applications'), 2)
      const denied = []
      for (const other of contexts.filter((item) => item !== ctx)) {
        const result = await other.local.call(jobs + 'read', { jobId: turn.jobId }, 'reader', 'store')
        assert.deepEqual(result, { status: 404, body: { code: 'NOT_VISIBLE' } })
        denied.push([result.status, result.body.code])
      }
      facts.push({
        source: ctx.kind,
        mode: company.spaceEvents ? 'push' : 'manual',
        version: turn.version,
        payer: visible.payer,
        conflict: [conflict.status, conflict.data.code],
        denied,
        receipts,
        confirmed: count('m_action_confirmation'),
        stock: stack.stock(),
        versions: [savedRead.version, restored.version],
        moved: restored.node_id !== savedRead.node_id,
      })
      ctx.operation = original
      t.diagnostic(
        company.tenant + ' · ' + ctx.kind + ' · ' + operations.size + ' original orders · 120 → 119 → 118',
      )
    }
    await f.stop()
    const { stack, operation } = contexts[0]
    const portal = await portalClient(stack)
    const item = { ...lookup, quantity: 1 }
    const created = await continueCall(stack, portal, 'submit_outbound', item, await confirmed(stack, item))
    const own = created.result.result.structuredContent.operationId
    assert.notEqual(own, operation)
    const read = await continueCall(stack, portal, 'get_outbound', { operationId: own })
    assert.equal(read.result.result.structuredContent.operationId, own)
    assert.equal((await portal.call('get_outbound', { operationId: operation })).result.isError, true)
    assert.equal(stack.stock(), 118)
    if (process.env.MIRA_TEST_DB03_RUN)
      console.log(
        'DB03-JOURNEY ' + JSON.stringify({ backend: f.backend, run: process.env.MIRA_TEST_DB03_RUN, facts }),
      )
  },
)
