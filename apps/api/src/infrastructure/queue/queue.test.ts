import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalQueue } from './queue.ts'

const idle = () => {}
test('排队时首条进度写入失败会移除等待者，下一位可以取得本机模型', async () => {
  const queue = new LocalQueue()
  const signal = new AbortController().signal
  const release = await queue.acquire(signal, idle)
  const error = new Error('progress unavailable')
  await assert.rejects(
    queue.acquire(signal, () => {
      throw error
    }),
    (e) => e === error,
  )
  const positions: number[] = []
  const next = queue.acquire(signal, (n) => positions.push(n))
  assert.deepEqual(positions, [1])
  release()
  ;(await next)()
})

test('更新排位时一名等待者报错不影响其他等待者，已释放的名额不会释放两次', async () => {
  const queue = new LocalQueue()
  const signal = new AbortController().signal
  const release = await queue.acquire(signal, idle)
  const first = queue.acquire(signal, idle)
  const failed = assert.rejects(
    queue.acquire(signal, (n) => {
      if (n === 1) throw Error('lost listener')
    }),
    /lost listener/,
  )
  const positions: number[] = []
  const last = queue.acquire(signal, (n) => positions.push(n))
  release()
  await failed
  const finish = await first
  let running = false
  void last.then(() => {
    running = true
  })
  release()
  await Promise.resolve()
  assert.equal(running, false)
  assert.deepEqual(positions, [3, 1])
  finish()
  ;(await last)()
})

test('取消中间等待者后，后续排位连续且移除的等待者不再收到通知', async () => {
  const queue = new LocalQueue()
  const signal = new AbortController().signal
  const release = await queue.acquire(signal, idle)
  const ctl = new AbortController()
  const positions: number[] = []
  const gone = assert.rejects(
    queue.acquire(ctl.signal, (n) => positions.push(n)),
    /cancelled/,
  )
  const next = queue.acquire(signal, (n) => positions.push(n))
  ctl.abort(Error('cancelled'))
  await gone
  release()
  ;(await next)()
  assert.deepEqual(positions, [1, 2, 1])
})
