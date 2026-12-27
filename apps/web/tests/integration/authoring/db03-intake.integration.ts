import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as jobs from '@mira/contracts/jobs/platform'
import * as contract from '@mira/contracts/platform'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as manifest from '../../../src/modules/resources/authoring/manifest.ts'
import { useExpiration } from '../../../src/modules/resources/authoring/composables/useExpiration.ts'
import { uploadJobFile } from '../../../src/modules/workbench/tasks/client.ts'
import { visit } from '../../helpers/studio.ts'

const base = 'modules/resources/authoring/'
const root = '/api/v1/intakes/'
function current(items: manifest.Intake['items'] = []) {
  return {
    intakeId: 'source',
    agentId: 'clerk',
    version: 1,
    basisId: 'sales',
    expiresAt: Date.now() + 300000,
    revision: items.length === 13 ? 3 : items.length === 0 ? 1 : 2,
    state: items.length === 13 ? 'ready' : 'preparing',
    count: items.length,
    contextRemaining: 120000,
    modelRemainingBytes: 100000,
    items,
    missing: manifest.positions.slice(items.length),
    manifestDigest: 'e'.repeat(64),
  }
}

function desk(t: TestContext) {
  platform.principal.value = {
    tenant: 'north',
    actor: 'staff',
    space: 'sales',
    node: false,
    identityEpoch: 1,
    permissions: [
      'intakes.list',
      'intakes.create',
      'intakes.check',
      'intakes.upload',
      'intakes.confirm',
      'jobs.upload',
      'jobs.read',
      'jobs.submit',
      'models.use',
    ],
  }
  t.after(() => {
    platform.principal.value = null
  })
  const { mount, imports, read } = visit(t, 'authoring')
  imports['@mira/contracts/platform'] = contract
  imports['@mira/contracts/jobs/platform'] = jobs
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = platform
  imports['modules/workbench/tasks/public'] = { uploadJobFile }
  imports[base + 'manifest'] = manifest
  imports[base + 'client'] = read(base + 'client.ts')
  imports[base + 'public'] = imports[base + 'client']
  imports[base + 'composables/useExpiration'] = { useExpiration }
  imports[base + 'composables/useResourceAction'] = read(base + 'composables/useResourceAction.ts')
  return mount
}
test('T28 · 选 13 份留 07 到第二批，丢失原件及整批回执只查原号，补件另点一次', async (t) => {
  const mount = desk(t)
  const sources = Array.from(
    { length: 13 },
    (_, i) => new File(['门店 ' + (i + 1)], '表' + (i + 1) + '.txt', { type: 'text/plain' }),
  )
  const items: manifest.Intake['items'] = []
  const uploaded = new Map<string, jobs.JobFile>()
  const batches: number[] = []
  const checks: string[] = []
  let revoked = false
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body))
    if (path === root + 'list') return Response.json({ items: [current(items)] })
    if (path === '/api/v1/jobs/upload') {
      assert.ok(!uploaded.has(input.requestId))
      const bytes = Buffer.from(input.chunks[0], 'base64')
      const digest = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
      const saved = {
        fileId: 'f-' + uploaded.size,
        name: input.name,
        mediaType: input.mediaType,
        size: bytes.length,
        digest,
      }
      uploaded.set(input.requestId, saved)
      if (uploaded.size === 7) throw new TypeError('lost')
      return Response.json(saved)
    }
    if (path === root + 'check') {
      assert.equal(input.intakeId, 'source')
      if (revoked) return Response.json({ code: 'NO_ROUTE' }, { status: 409 })
      checks.push(input.uploadRequestId ?? 'batch')
      return Response.json(input.uploadRequestId ? uploaded.get(input.uploadRequestId) : current(items))
    }
    assert.equal(path, root + 'upload')
    batches.push(input.items.length)
    for (const file of input.items)
      items.push({ ...file, ...uploaded.get(input.requestId + '-' + file.position) })
    if (batches.length === 1) throw new TypeError('lost')
    return Response.json(current(items))
  })
  const page = await mount(base + 'pages/platform/IntakeDesk')
  page.filesChanged({ target: { files: sources } })
  page.deferred.value = 6
  await page.upload()
  const key = page.op.key
  assert.ok(key)
  assert.equal(page.current.value.count, 0)
  for (const file of [sources[0], sources[7]])
    t.mock.method(file, 'arrayBuffer', () => {
      throw new DOMException('moved', 'NotReadableError')
    })
  await page.op.retry()
  assert.equal(page.op.key, key)
  await page.op.retry()
  assert.equal(page.op.error, '')
  assert.deepEqual(checks, [key + '-7', 'batch'])
  assert.equal(page.current.value.count, 12)
  assert.equal(page.staged.value[0].name, '表7.txt')
  assert.deepEqual(batches, [12])
  assert.ok(page.confirmReason.value)
  await page.upload()
  assert.deepEqual(batches, [12, 1])
  assert.equal(uploaded.size, 13)
  assert.equal(page.current.value.count, 13)
  assert.ok(page.confirmReason.value)
  await page.inspect()
  assert.equal(page.confirmReason.value, false)
  revoked = true
  await page.inspect()
  assert.equal(page.current.value, undefined)
  assert.equal(page.checked.value, '')
  assert.equal(page.rows.value.length, 0)
})

test('T28 · 预检、附件读取或文档提取失败尚未发单，允许重新选择', async (t) => {
  const mount = desk(t)
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    calls.push(path)
    return Response.json({ items: [current()] })
  })
  const page = await mount(base + 'pages/platform/IntakeDesk')
  for (const [name, fail] of [
    ['a.txt', 1],
    ['b.txt', 2],
    ['c.docx', 2],
  ] as const) {
    const file = new File(['一份材料'], name)
    const read = file.arrayBuffer.bind(file)
    let n = 0
    t.mock.method(file, 'arrayBuffer', async () => {
      if (++n === fail) throw new DOMException('moved', 'NotReadableError')
      return read()
    })
    page.filesChanged({ target: { files: [file] } })
    await page.upload()
    assert.equal(page.op.key, undefined, name)
    assert.match(page.op.error, /重新选择|重选/)
    assert.equal(page.op.reason, false)
    await page.op.retry()
  }
  assert.deepEqual(calls, [root + 'list'])
})

test('T28 · 建单回执残缺后只核对原号，未核实所选助手前不切换清单', async (t) => {
  const mount = desk(t)
  const attempts: { path: string; body: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === root + 'list') return Response.json({ items: [] })
    attempts.push({ path, body: JSON.parse(String(init.body)) })
    if (attempts.length === 1) return Response.json({ intakeId: 'source' })
    if (attempts.length === 2) return Response.json({ ...current(), basisId: 'another' })
    return Response.json(current())
  })
  const page = await mount(base + 'pages/platform/IntakeDesk')
  page.agents.value = [{ ...current(), title: '核对员', target: 'sales', expiresMs: Date.now() + 60000 }]
  page.basis.value = 'sales'
  page.instructions.value = '核对原件'
  await page.create()
  const key = page.op.key
  assert.ok(key)
  assert.equal(page.current.value, undefined)
  await page.op.retry()
  assert.equal(page.op.key, key)
  assert.equal(page.current.value, undefined)
  await page.op.retry()
  assert.equal(page.op.key, undefined)
  assert.equal(page.current.value.intakeId, 'source')
  assert.equal(attempts[0].path, root + 'create')
  assert.equal(attempts[0].body.requestId, key)
  assert.deepEqual(
    attempts.slice(1),
    Array(2).fill({ path: root + 'check', body: { creationRequestId: key } }),
  )
})

test('T28 · 附件、入册及确认的 2xx 回执缺项均保留原号，不重复提交', async (t) => {
  const mount = desk(t)
  const items = manifest.positions.slice(0, 12).map((position) => ({
    position,
    fileId: 'f-' + position,
    name: position + '.txt',
    digest: String(position).padStart(64, '0'),
    mediaType: 'text/plain',
    size: 1,
  }))
  const file = new File(['end'], '末份.txt', { type: 'text/plain' })
  const last = {
    fileId: 'f-13',
    name: file.name,
    mediaType: file.type,
    size: file.size,
    digest: Buffer.from(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())).toString('hex'),
  }
  const calls: string[] = []
  let confirmed = false
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body))
    calls.push(path)
    if (path === root + 'list') return Response.json({ items: [current(items)] })
    if (path === '/api/v1/jobs/upload') return Response.json({ fileId: last.fileId, size: last.size })
    if (path === root + 'upload') {
      items.push({ ...last, position: 13 })
      return Response.json({
        ...current(items),
        items: items.slice(1),
        count: 12,
        missing: [1],
        state: 'preparing',
      })
    }
    if (path === root + 'confirm') {
      confirmed = true
      return Response.json({ ...current(items), state: 'confirmed' })
    }
    assert.equal(path, root + 'check')
    if (input.uploadRequestId) {
      if (calls.length === 3) return Response.json({ ...last, digest: '0'.repeat(64) })
      return Response.json(last)
    }
    const ready = current(items)
    return Response.json(confirmed ? { ...ready, jobId: 'job', state: 'confirmed', revision: 4 } : ready)
  })
  const page = await mount(base + 'pages/platform/IntakeDesk')
  page.filesChanged({ target: { files: [file] } })
  const upload = page.upload()
  page.filesChanged({ target: { files: [] } })
  assert.equal(page.staged.value[0], file)
  await upload
  const key = page.op.key
  assert.ok(key)
  page.filesChanged({ target: { files: [] } })
  assert.equal(page.staged.value[0], file)
  assert.deepEqual(calls, [root + 'list', '/api/v1/jobs/upload'])
  await page.op.retry()
  assert.equal(page.op.key, key)
  assert.equal(page.current.value.count, 12)
  assert.deepEqual(calls.slice(2), [root + 'check'])
  await page.op.retry()
  assert.equal(page.op.key, key)
  assert.equal(page.current.value.count, 12)
  await page.op.retry()
  assert.equal(page.op.key, undefined)
  await page.inspect()
  await page.confirm()
  assert.ok(page.op.key)
  await page.op.retry()
  assert.equal(page.op.key, undefined)
  assert.equal(page.current.value.jobId, 'job')
  assert.deepEqual(
    calls.slice(2),
    ['check', 'check', 'upload', 'check', 'check', 'confirm', 'check'].map((x) => root + x),
  )
})

test('T28 · 任务核对不能跳过缺件或本人确认，报表生成响应不明时不重发', async (t) => {
  const mount = desk(t)
  const files = manifest.positions.map((n) => ({
    fileId: 'file-' + n,
    digest: String(n).padStart(64, '0'),
    name: '周销.csv',
    mediaType: 'text/csv',
    size: 25,
  }))
  const job = { jobId: 'job', revision: 5, state: 'waiting', files }
  const sent: string[] = []
  let gap = true,
    phase = 'review'
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body))
    assert.equal(input.jobId, 'job')
    if (path.endsWith('/check'))
      return Response.json({
        intakeId: 'intake',
        jobId: 'job',
        revision: 5,
        state: 'waiting',
        phase,
        evidenceDigest: 'a'.repeat(64),
        missing: gap ? [7] : [],
        items: files.map(({ fileId, digest }, i) => ({
          fileId,
          digest,
          position: i + 1,
          batch: i === 12 ? 2 : 1,
          batchRevision: i === 12 ? 3 : 2,
          excerpt: gap && i === 6 ? undefined : '门店 ' + (i + 1),
        })),
      })
    assert.equal(path, '/api/v1/intakes/confirm')
    assert.equal(input.expectedRevision, job.revision)
    assert.equal(input.evidenceDigest, 'a'.repeat(64))
    assert.ok(input.requestId)
    sent.push(input.operation)
    if (input.operation === 'generate') throw new TypeError('lost')
    return Response.json({
      jobId: 'job',
      revision: 6,
      state: input.operation === 'approve' ? 'waiting' : 'queued',
      sessionId: 's',
      attemptId: 'a',
      agentId: 'clerk',
      basisId: 'sales',
      round: 1,
      version: 1,
      updatedMs: 1,
    })
  })
  const open = () => mount('modules/workbench/tasks/components/IntakeReview/index', { job })
  const missing = await open()
  assert.match(missing.reason.value, /第 1 批/)
  await missing.act('approve')
  await missing.act('generate')
  assert.deepEqual(sent, [])
  await missing.act('rebuild')
  assert.equal(missing.error.value, '')
  gap = false
  const ready = await open()
  await ready.act('generate')
  assert.match(ready.reason.value, /确认全部/)
  await ready.act('approve')
  assert.equal(ready.error.value, '')
  phase = 'approved'
  const approved = await open()
  assert.equal(approved.reason.value, false)
  await approved.act('generate')
  assert.match(approved.error.value, /连接中断/)
  assert.equal(approved.report.value, undefined)
  await approved.act('generate')
  assert.deepEqual(sent, ['rebuild', 'approve', 'generate'])
})
