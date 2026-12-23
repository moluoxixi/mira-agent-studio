import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backends } from './fixture.mjs'
import { setupRuntime } from './runtime-fixture.mjs'
const query = '材料',
  approval = '/api/v1/approvals/'

for (const backend of backends) {
  test(backend + ' | 外部库修订后旧页面和排队任务不能外发，追问按新修订确认', async (t) => {
    const { f, submit, claim } = await setupRuntime(t, backend, { provider: 'ragflow' })
    const queued = await submit({ expectedKnowledgeRevision: 1 })
    const search = (rev) => ({ query, expectedRevision: rev })
    await f.ok('search', search(1), 'READER')
    assert.equal(f.requests.length, 2)
    await f.ok('repair', { sourceId: 'guide', revision: 1 })
    await f.reject(409, 'RECONFIRM_REQUIRED', 'search', search(1), 'READER')
    await f.reject(400, 'INVALID_REQUEST', 'search', search(null), 'READER')
    assert.deepEqual(await claim(), { state: 'idle' })
    assert.equal(f.requests.length, 3)
    const command = { jobId: queued.jobId, expectedRevision: queued.revision, commandId: 'withdraw-queued' }
    const cancelled = await f.ok(approval + 'cancel', command, 'READER')
    assert.equal(cancelled.state, 'cancelled')
    const path = '/api/v1/conversations/submit'
    const first = {
      agentId: 'A',
      agentVersion: 1,
      text: query,
      submissionId: 'old-display',
      expectedKnowledgeRevision: 1,
    }
    await f.reject(409, 'RECONFIRM_REQUIRED', path, first, 'READER')
    await f.reject(400, 'INVALID_REQUEST', path, { ...first, expectedKnowledgeRevision: null }, 'READER')
    const follow = {
      sessionId: queued.sessionId,
      expectedRound: 1,
      text: query,
      submissionId: 'next',
      expectedKnowledgeRevision: 1,
    }
    await f.reject(409, 'RECONFIRM_REQUIRED', path, follow, 'READER')
    assert.equal(
      f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_job').get().n),
      1,
    )
    const updated = { ...follow, expectedKnowledgeRevision: 2 }
    const next = await f.ok(path, updated, 'READER')
    assert.equal(next.round, 2)
    assert.equal(next.sessionId, queued.sessionId)
    assert.deepEqual(await f.ok(path, updated, 'READER'), next)
    await f.reject(409, 'SUBMISSION_CONFLICT', path, follow, 'READER')
    assert.equal((await f.ok('search', search(2), 'READER')).items.length, 1)
    assert.equal(f.requests.length, 4)
  })

  test(backend + ' | 外部库同源修复仍要求按新修订重新提交，旧排队任务可在停用后撤回', async (t) => {
    const { f, submit, claim } = await setupRuntime(t, backend, { provider: 'dify' })
    const queued = await submit()
    await f.ok('repair', { sourceId: 'guide', revision: 1 })
    await f.reject(409, 'RECONFIRM_REQUIRED', 'search', { query, expectedRevision: 1 }, 'READER')
    await f.reject(400, 'INVALID_REQUEST', 'search', { query, expectedRevision: null }, 'READER')
    assert.equal(f.requests.length, 2)
    assert.deepEqual(await claim(), { state: 'idle' })
    await f.ok('search', { query, expectedRevision: 2 }, 'READER')
    await f.ok('disable', { revision: 2 })
    const cancel = { jobId: queued.jobId, expectedRevision: queued.revision, commandId: 'after-disable' }
    await f.reject(403, 'FORBIDDEN', approval + 'cancel', cancel)
    const result = await f.ok(approval + 'cancel', cancel, 'READER')
    assert.equal(result.state, 'cancelled')
    assert.deepEqual(await f.ok(approval + 'cancel', cancel, 'READER'), result)
    assert.equal(f.requests.length, 3)
  })
}
