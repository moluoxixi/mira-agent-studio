import test from 'node:test'
import assert from 'node:assert/strict'
import {
  inventorySku,
  prepareBatch,
  readManifest,
  readFrame,
  splitSelection,
  readIntakeReport,
} from './manifest.ts'

const files = Array.from(
  { length: 13 },
  (_, i) => new File(['part ' + i], '资料' + i + '.txt', { type: 'text/plain' }),
)
const blank = {
  intakeId: 'all',
  agentId: 'agent',
  version: 1,
  basisId: 'sales',
  revision: 1,
  expiresAt: Date.now() + 60000,
  state: 'preparing',
  count: 0,
  contextRemaining: 120000,
  modelRemainingBytes: 150000,
  missing: Array.from({ length: 13 }, (_, i) => i + 1),
  manifestDigest: 'a'.repeat(64),
  items: [],
}
test('T28 | 一批最多 12 份，允许缺口补齐，重复原件在上传前就拦截', async () => {
  const empty = readManifest(blank)
  await assert.rejects(prepareBatch(empty, files), /12/)
  await assert.rejects(prepareBatch(empty, [files[0], files[0]]), /重复/)
  const batch = await prepareBatch(empty, files.slice(0, 12))
  const items = batch.map(({ position, file, digest }) => ({
    fileId: 'id' + position,
    name: file.name,
    mediaType: file.type,
    size: file.size,
    digest,
    position,
  }))
  const partial = readManifest({ ...blank, items, count: 12, missing: [13] })
  assert.equal((await prepareBatch(partial, files.slice(-1)))[0].position, 13)
  await assert.rejects(prepareBatch(partial, [files[4]]), /重复/)
  assert.throws(() => readManifest({ ...blank, items, count: 12, missing: [] }))
  assert.throws(() => readManifest({ ...blank, items, count: 12, missing: [13], state: 'ready' }))
})
test('T16/34 | 个人网页仅能使用库存工具可查询的商品编码', () => {
  for (const sku of ['MILK-01', '0A', 'Z-_' + '9'.repeat(29)]) assert.ok(inventorySku(sku))
  for (const sku of ['milk-01', 'A', 'B'.repeat(33), '-AB', 'AB_01a']) assert.equal(inventorySku(sku), false)
})
test('T16/34 | 预览仅接收当前页固定版本与独立框架策略，不接收真实库存', () => {
  const html =
    "<!doctype html><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\">\n<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">\n<h1>库存</h1>"
  const page = {
    siteId: 'stock',
    version: 1,
    state: 'published',
    sku: 'ABC',
    title: '门店',
    liveVersion: 1,
    html,
  }
  assert.equal(readFrame(page, 'stock', 1).html, html)
  assert.throws(() => readFrame(page, 'stock', 2))
  assert.throws(() => readFrame({ ...page, quantity: 10 }, 'stock', 1))
  assert.throws(() => readFrame({ ...page, html: '<script>1</script>' + html }, 'stock', 1))
  assert.throws(() =>
    readFrame({ ...page, html: html.replace("connect-src 'none'", 'connect-src *') }, 'stock', 1),
  )
})

test('T28 | 分批入册时提前判定 UTF-8 可读文本、文件名和全部原件剩余长度', async () => {
  const current = readManifest({ ...blank, contextRemaining: 120000 })
  await assert.rejects(prepareBatch(current, [new File(['   '], 'blank.txt')]), /文本/)
  await assert.rejects(prepareBatch(current, [new File([new Uint8Array([255])], 'bad.txt')]), /UTF-8/)
  await assert.rejects(prepareBatch(current, [new File(['x'.repeat(100001)], 'long.txt')]), /10 万/)
  const large = Array.from(
    { length: 12 },
    (_, i) => new File(['x'.repeat(9998) + String(i).padStart(2, '0')], i + '.txt'),
  )
  await assert.rejects(prepareBatch(current, large), /合计|剩余/)
  assert.equal((await prepareBatch(current, large.slice(0, 11))).length, 11)
  const compact = { ...current, contextRemaining: 10, missing: [13] }
  assert.equal((await prepareBatch(compact, [new File(['汉字'], 'a.txt')])).length, 1)
  await assert.rejects(prepareBatch(compact, [new File(['汉字三'], 'a.txt')]), /合计|剩余/)
  assert.throws(() => readManifest({ ...blank, contextRemaining: -1 }))
})

test('T28 | 模型输入按 UTF-8 字节单独核对，文件名也要计入', async () => {
  const compact = { ...readManifest(blank), modelRemainingBytes: 14, missing: [13] }
  const doc = new File(['汉字'], 'a.txt')
  assert.equal((await prepareBatch(compact, [doc])).length, 1)
  await assert.rejects(prepareBatch({ ...compact, modelRemainingBytes: 13 }, [doc]), /模型|字节/)
  await assert.rejects(prepareBatch(compact, [new File(['汉字'], '表.txt')]), /模型|字节/)
  assert.throws(() => readManifest({ ...blank, modelRemainingBytes: 103 }))
  assert.throws(() => readManifest({ ...blank, modelRemainingBytes: undefined }))
})

test('T28 | 一次选择 13 份时由本人决定留哪份，先传 12 份再单独补件', async () => {
  const { batch, later } = splitSelection(files, 6)
  assert.deepEqual(later, [files[6]])
  assert.deepEqual(batch, [...files.slice(0, 6), ...files.slice(7)])
  const first = await prepareBatch(readManifest(blank), batch)
  assert.equal(first.length, 12)
  assert.deepEqual(splitSelection(later), { batch: later, later: [] })
  assert.throws(() => splitSelection(files, 13))
  assert.throws(() => splitSelection([...files, files[0]]))
})

test('T28 | 按原任务和文件版本逐项核对依据，错误编号、漏项和未交付的报表均拒绝', () => {
  const items = Array.from({ length: 13 }, (_, i) => ({
    position: i + 1,
    fileId: 'file-' + i,
    digest: String(i).padStart(64, '0'),
    batch: i === 12 ? 2 : 1,
    batchRevision: i === 12 ? 3 : 2,
    excerpt: '门店 ' + (i + 1),
  }))
  const job = {
    jobId: 'job',
    state: 'waiting',
    revision: 5,
    files: items.map((x) => ({
      fileId: x.fileId,
      digest: x.digest,
      name: '周销.csv',
      size: 42,
      mediaType: 'text/csv',
    })),
  }
  const review = {
    jobId: 'job',
    state: 'waiting',
    phase: 'review',
    revision: 5,
    intakeId: 'prepare',
    items,
    evidenceDigest: 'd'.repeat(64),
    missing: [],
  }
  const gap = items.map((item) => (item.position === 7 ? { ...item, excerpt: undefined } : item))
  assert.equal(readIntakeReport(review, job).items.length, 13)
  assert.deepEqual(readIntakeReport({ ...review, items: gap, missing: [7] }, job).missing, [7])
  assert.throws(() => readIntakeReport({ ...review, items: gap }, job))
  assert.throws(() => readIntakeReport({ ...review, items: gap, missing: [7], phase: 'approved' }, job))
  assert.throws(() => readIntakeReport({ ...review, items: [...items.slice(0, 12), items[6]] }, job))
  assert.throws(() => readIntakeReport({ ...review, jobId: 'other' }, job))
  assert.throws(() => readIntakeReport({ ...review, revision: 4 }, job))
  assert.throws(() =>
    readIntakeReport({ ...review, items: items.map((row) => ({ ...row, digest: '0'.repeat(64) })) }, job),
  )
  const delivered = items.map((row) => ({
    ...row,
    result: '[' + String(row.position).padStart(2, '0') + '] ' + row.excerpt + ' | 合计 23',
  }))
  assert.throws(() =>
    readIntakeReport({ ...review, phase: 'incomplete', missing: [7], items: delivered }, job),
  )
  const done = { ...review, state: 'succeeded', phase: 'done', items: delivered }
  const completed = {
    ...job,
    state: 'succeeded',
    answer: { text: delivered.map((row) => row.result).join('\n') },
  }
  assert.equal(readIntakeReport(done, completed).items[6].result, delivered[6].result)
  assert.throws(() => readIntakeReport(done, { ...completed, answer: { text: '缺件' } }))
})
