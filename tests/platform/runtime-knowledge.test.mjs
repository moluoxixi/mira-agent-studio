import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { backends, products } from './fixture.mjs'
import { cleanupProofs, proof, setupRuntime } from './runtime-fixture.mjs'
import { ReferenceNode } from './reference-node.mjs'

const cv = '/api/v1/conversations/'
const content = '获准材料片段'
async function retrieval(t, backend, provider) {
  const { f, options, submit } = await setupRuntime(t, backend, { provider })
  const { jobId, sessionId } = await submit()
  const result = await new ReferenceNode(options).once()
  assert.equal(result.jobId, jobId)
  assert.equal(result.state, 'done')
  assert.equal(result.checkpointVersion, 1)
  assert.deepEqual(readdirSync(options.slotDir), [])
  const files = readdirSync(options.diskDir)
  assert.equal(files.length, 1)
  const saved = readFileSync(join(options.diskDir, files[0]))
  for (const text of [content, '材料', f.env.READER, f.env.ADMIN, options.token, options.storageKey]) {
    assert.equal(saved.includes(text), false)
  }
  const { text, items } = await f.ok(cv + 'answer', { jobId }, 'READER')
  assert.equal(text, '首条获准资料原文\n' + content)
  assert.equal(items.length, 1)
  const [item] = items
  assert.equal(item.text, content)
  assert.equal(f.requests.length, 2)
  assert.deepEqual(await f.ok('citation', { citationId: item.citationId }, 'READER'), item)
  await f.reject(404, 'NOT_VISIBLE', cv + 'answer', { jobId }, 'ADMIN')
  const count = () => f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_audit_event').get().n)
  const before = count()
  assert.deepEqual(await f.ok(cv + 'check', { jobId }, 'READER'), { visible: true })
  assert.equal(count(), before)
  const usage = f.sql((db) =>
    db.prepare('SELECT actor,product,run_id FROM m_knowledge_use WHERE purpose=?').all('query'),
  )
  assert.equal(usage.length, 1)
  assert.deepEqual({ ...usage[0] }, { actor: 'reader', product: provider, run_id: result.runId })
  const base = await f.start()
  assert.deepEqual(await f.ok(cv + 'answer', { jobId }, 'READER'), { text, items })
  const follow = await f.ok(
    cv + 'submit',
    { submissionId: 'follow', sessionId, expectedRound: 1, text: '材料' },
    'READER',
  )
  const second = await new ReferenceNode({ ...options, base }).once()
  assert.equal(second.jobId, follow.jobId)
  assert.equal(second.state, 'done')
  assert.equal(second.checkpointVersion, 2)
  assert.equal(second.restoredRounds, 1)
  assert.notEqual(second.runId, result.runId)
  assert.notEqual(second.resourceId, result.resourceId)
  await f.ok('disable', { revision: 1 })
  await f.reject(404, 'NOT_VISIBLE', cv + 'answer', { jobId }, 'READER')
  await f.reject(404, 'NOT_VISIBLE', cv + 'check', { jobId: follow.jobId }, 'READER')
  assert.equal(f.requests.length, 3)
  assert.deepEqual(
    f.sql((db) => db.prepare('PRAGMA foreign_key_check').all()),
    [],
  )
  return {
    text,
    provider,
    stored: second.checkpointVersion,
    requests: f.requests.length,
    jobs: f.sql((db) =>
      db
        .prepare(
          'SELECT current_attempt,state,round_no FROM m_job JOIN m_job_attempt USING(tenant_id,team_id,job_id) ORDER BY round_no',
        )
        .all(),
    ),
  }
}

for (const p of products) {
  test('PF11B | ' + p + ' 跨进程恢复、原文交付、重核和撤回，基于同一运行号核对两种后端', async (t) => {
    assert.deepEqual(await retrieval(t, 'nest', p), await retrieval(t, 'java', p))
  })
}

for (const backend of backends) {
  test(backend + ' | 检索后失去整库权限，释放凭据仍可提交但不能发布答案和新断点', async (t) => {
    const { f, node, submit, claim, mount } = await setupRuntime(t, backend, { provider: 'ragflow' })
    const { jobId } = await submit()
    const plan = await claim()
    await mount(plan)
    const { ticket, mount: m } = plan
    const first = await node('context', { ticket })
    assert.deepEqual(await node('context', { ticket }), first)
    await node('freeze', { ticket })
    const digest = 'a'.repeat(64),
      sizeBytes = 300
    await node('save', {
      ticket,
      digest,
      sizeBytes,
      historyHash: first.historyHash,
      saveProof: proof(ticket, m, 'save', digest, String(sizeBytes), first.historyHash),
    })
    f.config.actors[1].read = false
    f.save()
    const receipt = { ticket, ...cleanupProofs(ticket, m) }
    assert.deepEqual(await node('release', receipt), { state: 'error' })
    assert.deepEqual(await node('release', receipt), { state: 'error' })
    await f.reject(404, 'NOT_VISIBLE', cv + 'answer', { jobId }, 'READER')
    assert.equal(
      f.sql((db) => db.prepare('SELECT usable FROM m_workspace_head').get().usable),
      0,
    )
    assert.equal(
      f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_knowledge_use').get().n),
      1,
    )
  })

  test(backend + ' | 节点与用户凭据隔离，外发中撤权、未决查询及重查不重复访问知识源', async (t) => {
    const { f, submit, claim, mount, node, deny } = await setupRuntime(t, backend, { provider: 'dify' })
    const { jobId } = await submit()
    await deny(401, 'UNAUTHENTICATED', 'claim', { requestId: 'test' }, 'ADMIN')
    await f.reject(401, 'UNAUTHENTICATED', '/api/v1/session', {}, 'NODE_GRANT')
    const c = await claim('once')
    await mount(c)
    const { ticket } = c
    const started = Promise.withResolvers(),
      release = Promise.withResolvers()
    f.setProvider(async () => {
      started.resolve()
      await release.promise
      return { response: { records: [] } }
    })
    const pending = f.call('/api/v1/runtime/context', { ticket }, 'NODE_GRANT')
    await Promise.race([
      started.promise,
      pending.then((result) =>
        assert.fail('context finished before provider request: ' + result.status + ' ' + result.body.code),
      ),
    ])
    try {
      await deny(409, 'RECONFIRM_REQUIRED', 'context', { ticket })
      f.config.actors[1].read = false
      f.save()
    } finally {
      release.resolve()
    }
    assert.equal((await pending).status, 403)
    f.config.actors[1].read = true
    f.save()
    await deny(409, 'RECONFIRM_REQUIRED', 'context', { ticket })
    assert.equal(f.requests.length, 2)
    assert.equal((await node('abort', { ticket, ...cleanupProofs(ticket, c.mount) })).state, 'error')
    await f.reject(404, 'NOT_VISIBLE', cv + 'answer', { jobId }, 'READER')
    assert.equal(
      f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_citation').get().n),
      0,
    )
  })
}
