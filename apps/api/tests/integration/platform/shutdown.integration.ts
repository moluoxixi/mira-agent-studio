import assert from 'node:assert/strict'
import test from 'node:test'
import { closeStorage } from '../../../src/infrastructure/storage/storage.ts'
import type { Store } from '../../../src/infrastructure/storage/store.ts'

test('遥测关闭失败仍完成中心存储落盘和本机连接回收，最终报告错误', async () => {
  const steps: string[] = []
  const store = {
    telemetry: {
      async close() {
        steps.push('telemetry')
        throw Error('not available')
      },
    },
    control: {
      async close() {
        await Promise.resolve()
        steps.push('control')
      },
    },
    db: {
      close() {
        steps.push('db')
      },
    },
  } as unknown as Store
  await assert.rejects(closeStorage(store))
  assert.deepEqual(steps, ['telemetry', 'control', 'db'])
})

test('多个组件退出失败时保留每个异常，按序完成其他工作', async () => {
  const a = Error('a'),
    b = Error('b'),
    steps: string[] = []
  const { closeInOrder } = await import('@mira/runner/shutdown')
  await assert.rejects(
    closeInOrder(
      () => {
        throw a
      },
      async () => {
        await Promise.resolve()
        steps.push('done')
        throw b
      },
      () => {
        steps.push('freed')
      },
    ),
    (e: AggregateError) => {
      assert.ok(e instanceof AggregateError)
      assert.deepEqual(e.errors, [a, b])
      return true
    },
  )
  assert.deepEqual(steps, ['done', 'freed'])
})
