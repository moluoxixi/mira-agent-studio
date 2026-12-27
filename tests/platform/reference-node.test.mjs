import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { key } from './fixture.mjs'
import { ReferenceNode } from './reference-node.mjs'

const empty = (options) => assert.deepEqual(readdirSync(options.slotDir), [])

function privateSlot(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-reference-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const options = {
    base: 'http://127.0.0.1:4000',
    token: key(),
    storageKey: key(),
    slotDir: join(root, 'slot'),
    diskDir: join(root, 'disk'),
  }
  for (const path of [options.slotDir, options.diskDir]) mkdirSync(path, { mode: 0o700 })
  return options
}

test('参考节点 | 仅限独立目录和回环服务，同一槽只允许一个写者', async (t) => {
  const options = privateSlot(t)
  for (const override of [
    { diskDir: options.slotDir },
    { storageKey: options.token },
    { base: 'https://example.invalid' },
    { base: 'http://127.0.0.1:4000/other' },
  ])
    assert.throws(() => new ReferenceNode({ ...options, ...override }))
  const nested = join(options.diskDir, 'slot')
  mkdirSync(nested, { mode: 0o700 })
  assert.throws(() => new ReferenceNode({ ...options, slotDir: nested }))
  const pending = Promise.withResolvers()
  const holder = new ReferenceNode(options, () => pending.promise).once()
  const other = new ReferenceNode(options, () => {
    throw Error('second claim')
  })
  await assert.rejects(other.once(), /SLOT_UNAVAILABLE/)
  pending.resolve(Response.json({ state: 'idle' }))
  assert.equal(await holder, null)
  empty(options)
})

test('参考节点 | 临时目录存在归属不明的文件时不得提交释放证明或删除该文件', async (t) => {
  const options = privateSlot(t)
  const ticket = {
    jobId: 'j',
    runId: 'r',
    instanceId: 'i',
    leaseId: 'a',
    instanceLeaseId: 'b',
    attempt: 1,
    jobEpoch: 1,
    instanceEpoch: 1,
  }
  const mount = {
    workspaceId: 'w',
    mountId: 'm',
    copyId: '',
    candidateId: 'c',
    writerEpoch: 1,
    baseVersion: 0,
    baseDigest: '',
    historyHash: '',
    requestHash: key(),
  }
  const binding = {
    agentId: 'a',
    agentVersion: 1,
    environmentId: 'e',
    environmentVersion: 1,
    suiteId: 's',
    suiteVersion: '1',
    sandbox: 'aliyun',
    harness: 'dsh',
    storageMode: 'copy',
    suiteHash: key(),
    imageDigest: key(),
  }
  const calls = []
  let unexpected
  const node = new ReferenceNode(options, async (path, request) => {
    const op = path.split('/').at(-1)
    calls.push(op)
    if (op === 'claim') return Response.json({ state: 'leasing', ticket, mount, binding })
    if (op === 'mount') {
      unexpected = join(options.slotDir, JSON.parse(request.body).resourceId, 'other')
      writeFileSync(unexpected, 'other')
    }
    return Response.json({ code: 'FORBIDDEN' }, { status: 403 })
  })
  await assert.rejects(node.once(), /UNVERIFIED_STATE/)
  assert.deepEqual(calls, ['claim', 'mount'])
  assert.equal(readFileSync(unexpected, 'utf8'), 'other')
  await assert.rejects(node.once(), /SLOT_UNAVAILABLE/)
  assert.deepEqual(calls, ['claim', 'mount'])
})
