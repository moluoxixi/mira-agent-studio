import { stockBinding } from './db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentId, baseConfig, journey, readyRelease } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { eventually } from '../authorization/support.mjs'

const actions = '/api/v1/enterprise/'
const jobs = '/api/v1/jobs/'

test(
  'BA62/T24/T43 | same installation and release, two orders, one dispatch per order across restart',
  { timeout: 150000 },
  async (t) => {
    let stack
    const { f, provider } = await journey(t, {
      capabilities: ['jobs', 'enterprise'],
      async setup(f) {
        const tenant = f.config.tenants[0]
        tenant.members.find((member) => member.actor === 'reader').permissions.push('agents.decide')
        stack = await startEnterprise(t, f)
      },
    })
    const target = await readyRelease(f, {
      config: { ...baseConfig, tools: ['submit_outbound', 'get_outbound'].map(stockBinding) },
      second: 'reader',
      fields: ['text', 'tools', 'files'],
    })
    const attachment = await f.ok(jobs + 'upload', {
      requestId: 'pick-list',
      name: '拣货单.csv',
      mediaType: 'text/csv',
      data: Buffer.from('商品,位置\nMILK-01,冷柜二层').toString('base64'),
    })
    const count = (table) => f.sql((db) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n)
    const stock = stack.stock()
    const operations = new Set()
    // The second reviewer is a separate natural person with no access to the conversations.
    for (const index of [1, 2]) {
      const key = 'out-' + index
      const submission = {
        agentId,
        submissionId: key,
        basisId: target.basisId,
        text: '出库一盒',
        tool: stockBinding('submit_outbound'),
      }
      if (index === 1) submission.fileIds = [attachment.fileId]
      const job = await f.ok('/api/jobs', submission)
      const { jobId } = job
      assert.equal(job.state, 'waiting')
      const input = {
        jobId,
        requestId: key,
        step: 'stock',
        ordinal: 1,
        tool: 'submit_outbound',
        args: { sku: 'MILK-01', quantity: 1 },
      }
      const prepared = await f.ok(actions + 'prepare', input)
      const { id } = prepared
      assert.equal(prepared.status, 'confirmation')
      await f.reject(409, 'SUBMISSION_CONFLICT', actions + 'prepare', {
        ...input,
        requestId: key + 'bad',
        args: { ...input.args, quantity: 2 },
      })
      const confirmation = { requestId: key, id, expectedRevision: prepared.revision, decision: 'confirm' }
      const confirmed = await f.ok(actions + 'confirm', confirmation)
      assert.deepEqual(await f.ok(actions + 'confirm', confirmation), confirmed)
      const dispatch = { requestId: key, id, expectedRevision: confirmed.revision }
      let result = await f.ok(actions + 'dispatch', dispatch)
      if (result.status === 'interaction_required') {
        assert.equal(stack.stock(), stock - index + 1)
        await stack.authorize(result.url)
        result = await f.ok(actions + 'continue', { id, requestId: key, expectedRevision: result.revision })
      }
      assert.equal(result.status, 'enterprise_pending')
      const operation = result.operationId
      assert.ok(operation && !operations.has(operation))
      operations.add(operation)
      assert.equal(count('m_execution_run'), index - 1)
      if (index === 1) await f.stop()
      await stack.decide(operation, 'approve')
      await stack.decide(operation, 'execute')
      if (index === 1) await f.start()
      assert.equal(stack.stock(), stock - index)
      // Warehouse approval and delivery to the gateway are separate commits.
      await eventually(
        () =>
          stack.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(operation)?.status === 'done',
      )
      const receipt = await f.ok(actions + 'receipt', { id })
      assert.equal(receipt.operationId, operation)
      assert.equal(receipt.status, 'succeeded')
      await eventually(
        () =>
          stack.gdb
            .prepare('SELECT count(*) AS n FROM outbox WHERE operation=? AND confirmed IS NOT NULL')
            .get(operation).n > 0,
      )
      if (index === 2) {
        await f.stop()
        await f.start()
        assert.equal((await f.ok(actions + 'receipt', { id })).operationId, operation)
      }
      const saved = await f.ok(jobs + 'read', { jobId })
      assert.equal(saved.state, 'receipt')
      assert.equal(saved.operationId, operation)
      const resume = { jobId, requestId: key, expectedRevision: saved.revision, receiptOnly: index === 2 }
      const beforeResume = await f.ok('/api/v1/budget/balance')
      if (index === 1) {
        assert.deepEqual(saved.files, [attachment])
        await f.reject(409, 'ATTACHMENTS_REQUIRED', jobs + 'resume', {
          ...resume,
          requestId: 'skip-pick-list',
          receiptOnly: true,
        })
        assert.equal(count('m_execution_run'), 0)
        assert.deepEqual(await f.ok('/api/v1/budget/balance'), beforeResume)
      }
      const queued = await f.ok(jobs + 'resume', resume)
      if (index === 1) {
        assert.notEqual(queued.attemptId, job.attemptId)
        assert.equal((await runNode(f, 'node2', queued.attemptId)).state, 'done')
        assert.match(JSON.stringify(provider.calls.at(-1).request), /冷柜二层/)
      } else {
        assert.equal(queued.attemptId, job.attemptId)
        assert.equal(queued.state, 'succeeded')
        assert.ok((await f.ok(jobs + 'read', { jobId })).answer.text.includes(operation))
        assert.deepEqual(await f.ok('/api/v1/budget/balance'), beforeResume)
      }
      const balance = await f.ok('/api/v1/budget/balance')
      assert.deepEqual(await f.ok(jobs + 'resume', resume), queued)
      assert.deepEqual(await f.ok('/api/jobs', submission), job)
      assert.equal((await f.ok(jobs + 'read', { jobId })).state, 'succeeded')
      assert.equal(stack.stock(), stock - index)
      assert.equal(count('m_job'), index)
      assert.equal(count('m_job_attempt'), index + 1)
      assert.equal(count('m_execution_run'), 1)
      assert.equal(count('m_node_receipt'), 1)
      assert.equal(provider.calls.length, 3)
      assert.deepEqual(await f.ok('/api/v1/budget/balance'), balance)
    }
    assert.equal(operations.size, 2)
    assert.equal(stack.stock(), stock - 2)
  },
)
