import { stockBinding } from './db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentId, allow, baseConfig, journey, readyRelease } from './db03-journey.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { eventually } from '../authorization/support.mjs'

const base = '/api/v1/enterprise/'
test(
  'T09/T24 撤单需要本人单独确认和权限，原申请与撤销分别按号查询，重启不重发',
  { timeout: 120000 },
  async (t) => {
    let s
    const { f } = await journey(t, {
      capabilities: ['jobs', 'enterprise'],
      async setup(f) {
        allow(f, 'reader', 'agents', 'decide')
        s = await startEnterprise(t, f)
      },
    })
    const { basisId, revision } = await readyRelease(f, {
      fields: ['text', 'tools'],
      second: 'reader',
      config: {
        ...baseConfig,
        tools: ['submit_outbound', 'get_outbound', 'cancel_outbound'].map(stockBinding),
      },
    })
    const task = async (tool, args, key, actor = 'admin') => {
      const { jobId } = await f.ok(
        '/api/jobs',
        { text: '核对本次业务', agentId, basisId, tool: stockBinding(tool), submissionId: key },
        actor,
      )
      return { jobId, tool, args, step: 'stock', ordinal: 1, requestId: key }
    }
    async function dispatch(input, prepared) {
      const { id } = prepared,
        requestId = input.requestId
      const ready = await f.ok(base + 'confirm', {
        id,
        requestId,
        decision: 'confirm',
        expectedRevision: prepared.revision,
      })
      const start = { id, requestId, expectedRevision: ready.revision }
      let result = await f.ok(base + 'dispatch', start)
      if (result.status === 'interaction_required') {
        await s.authorize(result.url)
        const again = { id, requestId, expectedRevision: result.revision }
        result = await f.ok(base + 'continue', again)
        assert.equal((await f.ok(base + 'continue', again)).operationId, result.operationId)
      }
      return result
    }
    const stock = s.stock()
    const submit = await task('submit_outbound', { sku: 'MILK-01', quantity: 1 }, 'send')
    const application = await dispatch(submit, await f.ok(base + 'prepare', submit))
    assert.equal(application.businessStatus, 'pending')
    const original = application.operationId
    const denied = await task('cancel_outbound', { original }, 'denied', 'reader')
    await f.reject(403, 'FORBIDDEN', base + 'prepare', denied, 'reader')
    const cancel = await task('cancel_outbound', { original }, 'withdraw')
    await f.reject(404, 'NOT_VISIBLE', base + 'prepare', {
      ...cancel,
      requestId: 'other',
      args: { original: 'other' },
    })
    const pending = await f.ok(base + 'prepare', cancel)
    assert.equal(pending.status, 'confirmation')
    const personal = async (actor = 'admin') => (await f.ok(base + 'todo', {}, actor)).items
    const waiting = await personal()
    assert.deepEqual(
      waiting.find((item) => item.jobId === cancel.jobId),
      { jobId: cancel.jobId, tool: 'cancel_outbound', state: 'confirm' },
    )
    assert.deepEqual(await personal('reader'), [])
    await f.start()
    assert.deepEqual(await personal(), waiting)
    await f.reject(409, 'REVISION_CONFLICT', base + 'dispatch', {
      id: pending.id,
      expectedRevision: pending.revision,
      requestId: 'unconfirmed',
    })
    assert.equal(s.count('cancellations'), 0)
    const receipt = await dispatch(cancel, pending)
    assert.equal(receipt.status, 'succeeded')
    assert.equal(receipt.businessStatus, 'cancelled')
    assert.notEqual(receipt.operationId, original)
    assert.equal(s.count('cancellations'), 1)
    await eventually(
      () =>
        s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(original)?.status === 'cancelled',
    )
    await f.start()
    const operationId = receipt.operationId
    assert.equal((await f.ok(base + 'receipt', { operationId: original })).status, 'cancelled')
    assert.equal((await f.ok(base + 'receipt', { operationId })).args.original, original)
    const job = await f.ok('/api/v1/jobs/read', { jobId: cancel.jobId })
    assert.equal(job.state, 'receipt')
    await f.ok('/api/v1/jobs/resume', {
      jobId: job.jobId,
      requestId: 'finish',
      expectedRevision: job.revision,
      receiptOnly: true,
    })
    const answer = (await f.ok('/api/v1/jobs/read', { jobId: job.jobId })).answer.text
    assert.ok(answer.includes(original) && answer.includes(operationId) && answer.includes('已撤销'))
    assert.ok(!(await personal()).some((item) => item.jobId === cancel.jobId))
    const duplicate = await task('cancel_outbound', { original }, 'repeat')
    await f.reject(409, 'REVISION_CONFLICT', base + 'prepare', duplicate)
    await f.ok('/api/v1/grants/revoke', { requestId: 'revoke', basisId, expectedRevision: revision })
    assert.deepEqual(await personal(), [])
    await f.reject(404, 'NOT_VISIBLE', base + 'receipt', { operationId })
    await f.reject(404, 'NOT_VISIBLE', base + 'prepare', cancel)
    await f.reject(404, 'NOT_VISIBLE', base + 'confirm', {
      id: pending.id,
      requestId: cancel.requestId,
      decision: 'confirm',
      expectedRevision: pending.revision,
    })
    assert.equal(s.count('cancellations'), 1)
    assert.equal(s.stock(), stock)
  },
)
