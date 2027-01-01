import { availableParallelism, loadavg, freemem } from 'node:os'
import { spaceAvailable } from './space.ts'
import { check } from '@mira/server/guards'

export type WarmOptions = { min: number; max: number; capacity?: () => boolean }
type Config<T> = WarmOptions & {
  limit: number
  directory: string
  active: () => number
  idleMs: number
  create: () => Promise<T>
  release: (value: T) => Promise<void>
  healthy: (value: T) => Promise<boolean>
}
function roomForIdle(path: string) {
  return freemem() >= 512 * 1024 * 1024 && loadavg()[0] < availableParallelism() && spaceAvailable(path)
}
// A clean container hasn't received a user, prompt, engine or workspace.
// take() removes it irreversibly. There is deliberately no return operation.
export class WarmPool<T> {
  private items: { value: T; born: number }[] = []
  private opts: Config<T>
  private hits = 0
  private extraUntil = 0
  private deferred = false
  private closing = false
  private timer: ReturnType<typeof setInterval>
  private filling?: Promise<void>
  private preparing = 0
  private retry = 0
  constructor(opts: Config<T>) {
    const { min, max, limit } = opts
    check(
      Number.isInteger(min) && Number.isInteger(max) && min >= 0 && max >= min && max <= limit,
      '请检查预热数量，应满足 0 ≤ 最小空闲数 ≤ 最大空闲数 ≤ 工作区上限',
    )
    this.opts = opts
    this.timer = setInterval(() => void this.refresh(), 5000)
    this.timer.unref()
    void this.refresh()
  }
  info() {
    return {
      min: this.opts.min,
      max: this.opts.max,
      idle: this.items.length,
      preparing: this.preparing,
      hits: this.hits,
      deferred: this.deferred,
    }
  }
  refresh() {
    return (this.filling ??= this.fill()
      .catch(() => {
        this.deferred = true
        this.retry = Date.now() + 30000
      })
      .finally(() => {
        this.filling = undefined
      }))
  }
  private async fill() {
    if (this.closing || this.retry > Date.now()) return
    const o = this.opts
    const capacity = () => (o.capacity ? o.capacity() : roomForIdle(o.directory))
    const size = () =>
      Math.max(0, Math.min(o.limit - o.active(), Date.now() < this.extraUntil ? o.max : o.min))
    this.deferred = !capacity()
    while (
      this.items.length &&
      (this.deferred || this.items.length > size() || this.items[0].born < Date.now() - o.idleMs)
    ) {
      await o.release(this.items.shift()!.value)
    }
    while (!this.closing && !this.deferred && this.items.length < size()) {
      const born = Date.now()
      this.preparing++
      try {
        const value = await o.create()
        if (this.closing || born < Date.now() - o.idleMs || this.items.length >= size()) {
          await o.release(value)
          return
        }
        this.items.push({ value, born })
      } finally {
        this.preparing--
      }
      this.deferred = !capacity()
    }
  }
  async take(matches: boolean) {
    if (this.closing) return
    const o = this.opts
    if (matches) this.extraUntil = Date.now() + 30000
    if (this.filling && !this.items.length) await this.filling
    while (this.items.length && !this.closing) {
      if (!matches && o.active() + this.items.length <= o.limit) return
      const entry = this.items.shift()!
      if (
        matches &&
        Date.now() - entry.born < o.idleMs &&
        (await o.healthy(entry.value).catch(() => false))
      ) {
        this.hits++
        return entry.value
      }
      await o.release(entry.value)
    }
    return undefined
  }
  async drain() {
    this.closing = true
    clearInterval(this.timer)
    await this.filling
    await Promise.all(this.items.splice(0).map((item) => this.opts.release(item.value)))
  }
}
