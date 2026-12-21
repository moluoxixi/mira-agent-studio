import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, uid } from '@mira/runner/guards'
import { WorkerLog } from './worker-log.ts'

function temp(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'mira-node-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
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
