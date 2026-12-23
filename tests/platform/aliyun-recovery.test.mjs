import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { startSandboxMock } from '../../platform/tools/aliyun-sandbox/mock.mjs'
import { openTrial } from '../../platform/tools/aliyun-sandbox/trial.mjs'
import { backends } from './fixture.mjs'
import { setupRuntime, configureApproval } from './runtime-fixture.mjs'
import { ReferenceNode } from './reference-node.mjs'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Give the reference node a fresh staging directory each turn. The only copy
// available between turns is the one read through the mock's volume API.
async function turn(options, trial, harness) {
  const dir = options.diskDir
  const file = (id) => {
    assert.match(id, /^[\w-]+$/)
    return join(dir, id + '.snapshot')
  }
  assert.deepEqual(readdirSync(dir), [])
  let box,
    workspace,
    candidate,
    base,
    durable,
    closed = false
  const events = []
  const route = async (url, request) => {
    const phase = url.split('/').at(-1)
    events.push(phase)
    if (phase === 'save') {
      const bytes = readFileSync(file(candidate))
      assert.equal(digest(bytes), JSON.parse(request.body).digest)
      await trial.save(box, workspace, candidate, bytes)
      durable = bytes
    }
    if (phase === 'release' || phase === 'abort') {
      await trial.terminate(box)
      closed = true
    }
    const response = await fetch(url, request)
    if (phase === 'claim') {
      const { ticket, mount, binding } = await response.clone().json()
      assert.equal(binding.sandbox, 'aliyun')
      assert.equal(binding.harness, harness)
      assert.equal(binding.storageMode, 'volume')
      workspace = mount.workspaceId
      candidate = mount.candidateId
      box = await trial.create({ ...ticket, workspaceId: workspace })
      if (mount.baseVersion) {
        base = mount.copyId
        const bytes = await trial.read(box, workspace, base)
        assert.equal(digest(bytes), mount.baseDigest)
        writeFileSync(file(base), bytes, { flag: 'wx', mode: 0o400 })
      }
    }
    return response
  }
  let failure
  const node = new ReferenceNode(options, async (...args) => {
    try {
      return await route(...args)
    } catch (error) {
      failure ??= error
      throw error
    }
  })
  const receipt = await node.once().catch((error) => {
    throw failure ?? error
  })
  if (failure) throw failure
  assert.deepEqual(events, ['claim', 'mount', 'context', 'freeze', 'save', 'release'])
  assert.equal(receipt.state, 'done')
  assert.ok(durable && closed)
  assert.equal(receipt.restoredRounds, base ? 1 : 0)
  assert.deepEqual(readdirSync(options.slotDir), [])
  await assert.rejects(trial.read(box, workspace, candidate), /VOLUME_READ_404/)
  for (const copy of [candidate, base].filter(Boolean)) unlinkSync(file(copy))
  assert.deepEqual(readdirSync(dir), [])
  return { receipt, box, workspace, candidate, base, durable }
}
for (const backend of backends)
  for (const harness of ['codex', 'dsh']) {
    test(
      backend + ' 阿里云模拟 · ' + harness + ' 绑定 | 第一轮实例终止且清空暂存，第二轮从卷还原原会话',
      async (t) => {
        const mock = await startSandboxMock()
        t.after(() => mock.close())
        const config = { apiUrl: mock.apiUrl, apiKey: mock.keys[0], templateID: 'template-aliyun' }
        const { f, options, submit } = await setupRuntime(t, backend, { sandbox: 'aliyun', harness })
        const first = await submit({ text: '第一次问库存' })
        const a = await turn(options, openTrial(config), harness)
        assert.equal(a.receipt.checkpointVersion, 1)
        assert.equal(a.receipt.jobId, first.jobId)
        // Restart the control plane and require independent approval for the follow-up.
        const { base, review } = await configureApproval(f)
        const second = await f.ok(
          '/api/v1/conversations/submit',
          {
            submissionId: randomUUID(),
            sessionId: first.sessionId,
            expectedRound: 1,
            text: '沿用刚才的对话，继续核对',
          },
          'READER',
        )
        const next = { ...options, base }
        assert.equal(second.state, 'approval')
        assert.equal(await new ReferenceNode(next).once(), null)
        const waiting = await fetch(mock.apiUrl + '/v2/sandboxes', {
          headers: { 'X-API-Key': config.apiKey },
        })
        assert.deepEqual(await waiting.json(), [])
        const decision = await review('approve')
        assert.equal(decision.jobId, second.jobId)
        assert.equal(decision.state, 'queued')
        const b = await turn(next, openTrial(config), harness)
        assert.equal(b.receipt.checkpointVersion, 2)
        assert.equal(b.receipt.jobId, second.jobId)
        assert.equal(second.sessionId, first.sessionId)
        assert.equal(b.workspace, a.workspace)
        assert.equal(b.base, a.candidate)
        assert.notEqual(a.box.sandboxID, b.box.sandboxID)
        assert.notEqual(a.receipt.runId, b.receipt.runId)
        assert.ok(!a.durable.includes('第一次问库存'))
        assert.ok(!b.durable.includes('继续核对'))
      },
    )
  }
