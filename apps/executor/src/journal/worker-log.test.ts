import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, uid } from '@mira/server/guards'
import { WorkerLog } from './worker-log.ts'

function temp(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'mira-node-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('T36 · 重启仅保留领取号与原始筛选条件，随已核销回执清理', (t) => {
  const dir = temp(t)
  const scope = digest(uid()),
    expires = Date.now() + 120000
  const id = uid(),
    instance = uid()
  const claim = { requestId: uid(), provider: 'aliyun' as const, jobId: uid() }
  let log = new WorkerLog(dir)
  log.start(id, scope, expires, instance, claim)
  const broken = uid()
  assert.throws(() => log.start(broken, scope, expires, instance, { ...claim, requestId: 'invalid value' }))
  assert.equal(log.find(broken, scope), undefined)
  log.close()
  log = new WorkerLog(dir)
  t.after(() => log.close())
  assert.deepEqual(
    log.interrupted().map((row) => ({ ...row })),
    [{ runId: id, instanceId: instance, claim }],
  )
  log.state(id, 'released')
  log.sweep(expires + 2 * 86400000)
  assert.deepEqual(log.interrupted(), [])
  log.start(id, scope, expires, instance, claim)
})
test('ARCH-08 · 节点进程重启只保留未确认摘要，已中断的旧实例不能继续写入', (t) => {
  const dir = temp(t),
    id = uid(),
    scope = digest(uid())
  let log = new WorkerLog(dir)
  log.start(id, scope, Date.now() + 30000)
  log.state(id, 'active')
  const first = { seq: 1, type: 'generate' as const, input: digest('q'), output: digest('a') }
  log.record(id, first)
  log.close()
  log = new WorkerLog(dir)
  assert.equal(log.read(id, scope).state, 'interrupted')
  assert.deepEqual(log.page(id, scope, 0).events, [first])
  assert.throws(() => log.record(id, { ...first, seq: 2 }))
  log.ack(id, scope, 1)
  assert.deepEqual(log.page(id, scope, 0).events, [])
  log.sweep(Date.now() + 2 * 86400000)
  assert.equal(log.read(id, scope).state, 'interrupted')
  log.state(id, 'released')
  log.sweep(Date.now() + 2 * 86400000)
  assert.equal(log.find(id, scope), undefined)
  log.close()
})

test('SA38 · 释放本机实例不等于控制面已确认其回执', (t) => {
  const dir = temp(t),
    id = uid(),
    scope = digest(uid())
  const log = new WorkerLog(dir)
  t.after(() => log.close())
  log.start(id, scope, Date.now())
  log.state(id, 'active')
  const reply = { seq: 1, type: 'generate' as const, input: digest('问'), output: digest('答') }
  log.record(id, reply)
  log.state(id, 'released')
  log.sweep(Date.now() + 2 * 86400000)
  assert.deepEqual(log.page(id, scope, 0).events, [reply])
  log.ack(id, scope, 1)
  log.sweep(Date.now() + 2 * 86400000)
  assert.equal(log.find(id, scope), undefined)
})

test('SA37–39 · 只有运行号和实例号用于断电后查单，轮流核对并保留未确认的摘要', (t) => {
  const dir = temp(t),
    scope = digest(uid())
  let log = new WorkerLog(dir)
  const expires = Date.now()
  const rows = Array.from({ length: 10 }, () => ({ runId: uid(), instanceId: uid() }))
  for (const [i, item] of rows.entries()) log.start(item.runId, scope, expires + i, item.instanceId)
  const broken = uid()
  assert.throws(() => log.start(broken, scope, expires, 'invalid instance'))
  assert.equal(log.find(broken, scope), undefined)
  log.start(uid(), scope, expires)
  log.close()
  log = new WorkerLog(dir)
  t.after(() => log.close())
  const batch = log.interrupted()
  assert.deepEqual(
    batch.map((row) => ({ ...row })),
    rows.slice(0, 8),
  )
  for (const { runId } of batch) log.state(runId, 'released')
  log.sweep(expires + 2 * 86400000)
  assert.deepEqual(
    log.interrupted().map((row) => ({ ...row })),
    rows.slice(8),
  )
  for (const row of rows.slice(0, 8)) assert.equal(log.find(row.runId, scope), undefined)
})
