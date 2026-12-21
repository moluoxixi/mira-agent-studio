import { monitorEventLoopDelay } from 'node:perf_hooks'
import { getHeapStatistics } from 'node:v8'
import type { Dispatcher } from '../../infrastructure/queue/dispatch.ts'
import { AppError, check, digest, uid } from '@mira/runner/guards'

// Keep capacity checks at admission. An accepted job, including its cleanup,
// must still be able to run after the threshold is crossed.
export class Admission {
  private pressure = monitorEventLoopDelay({ resolution: 20 })
  private delayed = false
  private timer: NodeJS.Timeout
  private rssLimit: number
  private forced?: () => boolean
  private dispatcher?: Dispatcher
  private attempts = new Map<string, Map<string, number>>()
  constructor(dispatcher?: Dispatcher, busy?: () => boolean) {
    this.dispatcher = dispatcher
    this.forced = busy
    const mb = Number(process.env.MIRA_MAX_RSS_MB || 0)
    check(Number.isSafeInteger(mb) && mb >= 0, '请用 MiB 设置有效的 MIRA_MAX_RSS_MB')
    this.rssLimit = mb * 1048576
    this.pressure.enable()
    this.timer = setInterval(() => {
      this.delayed = this.pressure.percentile(99) > 250e6
      this.pressure.reset()
      for (const [key, window] of this.attempts) this.trim(key, window, Date.now())
    }, 1000).unref()
  }
  close() {
    clearInterval(this.timer)
    this.pressure.disable()
    this.attempts.clear()
  }
  busy() {
    if (this.forced) return this.forced()
    const heap = getHeapStatistics()
    return (
      this.delayed ||
      heap.used_heap_size > heap.heap_size_limit * 0.9 ||
      (this.rssLimit > 0 && process.memoryUsage.rss() >= this.rssLimit)
    )
  }
  private trim(key: string, window: Map<string, number>, now: number) {
    for (const [id, until] of window) if (until <= now) window.delete(id)
    if (!window.size) this.attempts.delete(key)
  }
  // Count outstanding and failed attempts only. Release exactly one ticket on success.
  async reserve(source: string, registration: boolean) {
    const key = (registration ? 'register:' : 'login:') + digest(source)
    const id = uid()
    if (this.dispatcher) {
      try {
        return await this.dispatcher.reserveSignIn(key, id)
      } catch {
        throw new AppError('登录限流服务暂时不可用，请稍后重试', 503)
      }
    }
    const now = Date.now(),
      window = this.attempts.get(key) || new Map<string, number>()
    this.trim(key, window, now)
    if (window.size >= 12) return undefined
    window.set(id, now + 60000)
    this.attempts.set(key, window)
    return () => {
      window.delete(id)
    }
  }
}
