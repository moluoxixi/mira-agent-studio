import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { backends, key } from './fixture.mjs'
import { setupRuntime } from './runtime-fixture.mjs'
import { ReferenceNode } from './reference-node.mjs'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const history = (previous, session, round, text) =>
  sha(['history-v1', previous, session, String(round), text].join('\n'))
const follow = (f, sessionId, expectedRound, text) =>
  f.ok(
    '/api/v1/conversations/submit',
    { submissionId: randomUUID(), sessionId, expectedRound, text },
    'READER',
  )
const answer = (f, jobId) => f.ok('/api/v1/conversations/answer', { jobId }, 'READER')
const files = (options) => readdirSync(options.diskDir).map((name) => join(options.diskDir, name))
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

for (const backend of backends) {
  test(
    backend + ' 参考节点 | 删除实例后重建副本，当前会话问题历史可复核，知识和凭据不写入副本',
    async (t) => {
      const { f, submit, options } = await setupRuntime(t, backend, { provider: 'dify' })
      const logs = []
      const inspect = async (url, init) => {
        const op = url.split('/').at(-1)
        const response = await fetch(url, init)
        logs.push({
          op,
          request: JSON.parse(init.body),
          data: await response.clone().json(),
          dirs: readdirSync(options.slotDir, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name),
        })
        return response
      }
      const text = '第一轮 🐬\n请查材料'
      const first = await submit({ text })
      const initial = await new ReferenceNode(options, inspect).once()
      assert.equal(initial.state, 'done')
      assert.equal(initial.restoredRounds, 0)
      assert.equal(initial.checkpointVersion, 1)
      empty(options)
      const [original] = files(options)
      const ciphertext = readFileSync(original)
      assert.equal(statSync(original).mode & 0o777, 0o400)
      const h1 = history('', first.sessionId, 1, text)
      const q2 = '第二轮，仅沿用问题历史'
      const second = await follow(f, first.sessionId, 1, q2)
      const resumed = await new ReferenceNode(options, inspect).once()
      assert.equal(resumed.state, 'done')
      assert.equal(resumed.restoredRounds, 1)
      assert.equal(resumed.checkpointVersion, 2)
      assert.notEqual(initial.resourceId, resumed.resourceId)
      assert.notEqual(initial.runId, resumed.runId)
      assert.equal(second.sessionId, first.sessionId)
      empty(options)
      const saved = logs.filter((x) => x.op === 'save')
      assert.deepEqual(
        saved.map((x) => x.request.historyHash),
        [h1, history(h1, first.sessionId, 2, q2)],
      )
      const claims = logs.filter((x) => x.op === 'claim')
      assert.equal(claims[1].data.mount.copyId, claims[0].data.mount.candidateId)
      assert.equal(claims[1].data.mount.baseDigest, sha(ciphertext))
      assert.equal(files(options).length, 2)
      for (const entry of logs.filter((x) => x.op === 'mount'))
        assert.deepEqual(entry.dirs, [entry.request.resourceId])
      for (const entry of logs.filter((x) => x.op === 'release')) assert.deepEqual(entry.dirs, [])
      for (const path of files(options)) {
        const bytes = readFileSync(path)
        assert(saved.some((x) => x.request.digest === sha(bytes) && x.request.sizeBytes === bytes.length))
        for (const text of ['获准材料片段', options.token, options.storageKey, first.sessionId, q2])
          assert(!bytes.includes(text))
      }
      assert.deepEqual(readFileSync(original), ciphertext)
      const result = await answer(f, second.jobId)
      assert(result.items.length > 0)
      assert.equal(await new ReferenceNode(options).once(), null)
      empty(options)
    },
  )

  test(backend + ' 参考节点 | 副本缺失、内容变化、错误密钥、链接替换均在下发正文前阻断', async (t) => {
    const { f, submit, options } = await setupRuntime(t, backend)
    for (const mode of ['missing', 'replaced', 'wrong-key', 'linked']) {
      const before = new Set(files(options))
      const first = await submit()
      assert.equal((await new ReferenceNode(options).once()).state, 'done')
      const path = files(options).find((p) => !before.has(p))
      const next = await follow(f, first.sessionId, 1, '不得下发正文')
      const config = { ...options }
      if (mode === 'wrong-key') config.storageKey = key()
      else {
        renameSync(path, path + '.original')
        if (mode === 'linked') symlinkSync(path + '.original', path)
        if (mode === 'replaced') writeFileSync(path, 'invalid', { mode: 0o400 })
      }
      const calls = []
      const result = await new ReferenceNode(config, async (url, init) => {
        calls.push(url.split('/').at(-1))
        return fetch(url, init)
      }).once()
      assert.deepEqual(calls, ['claim', 'abort'])
      assert.equal(result.state, 'error')
      assert.equal(result.jobId, next.jobId)
      assert.equal(result.checkpointVersion, 0)
      empty(options)
    }
  })

  test(backend + ' 参考节点 | 领取、挂载与冻结回执中断可核对，检索回执丢失不再次外发', async (t) => {
    const { submit, options, f } = await setupRuntime(t, backend, { provider: 'ragflow' })
    const initial = f.requests.length
    const calls = []
    const drop = new Set(['claim', 'mount', 'freeze'])
    const node = new ReferenceNode(options, async (url, init) => {
      const op = url.split('/').at(-1)
      calls.push([op, JSON.parse(init.body)])
      const response = await fetch(url, init)
      if (response.ok && drop.delete(op)) {
        await response.arrayBuffer()
        throw Error('receipt lost')
      }
      return response
    })
    await submit()
    assert.equal((await node.once()).state, 'done')
    assert.deepEqual(calls[0], calls[1])
    assert.equal(f.requests.length, initial + 1)
    assert.equal(drop.size, 0)
    drop.add('context')
    await submit()
    assert.equal((await node.once()).state, 'error')
    assert.equal(f.requests.length, initial + 2)
    assert.equal(calls.filter(([op]) => op === 'context').length, 2)
    assert.equal(calls.at(-1)[0], 'abort')
    empty(options)
  })

  test(backend + ' 参考节点 | 候选快照同名时不覆盖，保存后原件丢失不能发布答案', async (t) => {
    const { submit, options } = await setupRuntime(t, backend)
    for (const mode of ['collision', 'missing']) {
      const calls = []
      const job = await submit()
      let path
      const node = new ReferenceNode(options, async (url, init) => {
        const op = url.split('/').at(-1)
        const response = await fetch(url, init)
        calls.push(op)
        if (op === 'claim') {
          path = join(options.diskDir, (await response.clone().json()).mount.candidateId + '.snapshot')
          if (mode === 'collision') writeFileSync(path, 'prior file', { mode: 0o400 })
        }
        if (op === 'save' && mode === 'missing') renameSync(path, path + '.moved')
        return response
      })
      const receipt = await node.once()
      assert.equal(receipt.jobId, job.jobId)
      assert.equal(receipt.state, 'error')
      assert.equal(calls.at(-1), 'abort')
      assert.equal(calls.includes('save'), mode === 'missing')
      if (mode === 'collision') assert.equal(readFileSync(path, 'utf8'), 'prior file')
      empty(options)
    }
  })

  test(backend + ' 参考节点 | 保存及查单回执都丢失时，只按原票核清，释放丢回执不重复执行', async (t) => {
    const { submit, options } = await setupRuntime(t, backend)
    await submit()
    let dropped = false
    const calls = []
    const transport = async (url, init) => {
      const op = url.split('/').at(-1)
      calls.push([op, JSON.parse(init.body)])
      const response = await fetch(url, init)
      if (response.ok && ((op === 'status' && !dropped) || ['save', 'release'].includes(op))) {
        if (op === 'status') dropped = true
        await response.arrayBuffer()
        throw Error('connection lost')
      }
      return response
    }
    await assert.rejects(new ReferenceNode(options, transport).once(), /RECEIPT_MISSING/)
    assert(!readdirSync(options.slotDir, { withFileTypes: true }).some((e) => e.isDirectory()))
    const recovered = await new ReferenceNode(options, transport).once()
    assert.equal(recovered.state, 'done')
    assert.equal(recovered.checkpointVersion, 1)
    const claims = calls.filter(([op]) => op === 'claim')
    assert.equal(claims.length, 2)
    assert.deepEqual(claims[0], claims[1])
    for (const route of ['mount', 'context', 'freeze', 'save', 'release'])
      assert.equal(calls.filter(([op]) => op === route).length, 1)
    assert.equal(files(options).length, 1)
    empty(options)
  })
}
