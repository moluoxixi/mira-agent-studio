import { check } from '@mira/runner/guards'

type Waiter = {
  update: (ahead: number) => void
  start: () => void
  fail: (error: unknown) => void
  position?: number
}

// The queue owns no prompts. A failed progress write must reject its own
// waiter before it can take a slot that nobody will ever release.
export class LocalQueue {
  private busy = false
  private waiting: Waiter[] = []
  private notifying = false

  private update() {
    if (this.notifying) return
    this.notifying = true
    try {
      // A progress callback may synchronously cancel itself or another waiter.
      // Recompute the next changed position from the surviving list (at most 12).
      for (;;) {
        const i = this.waiting.findIndex((w, index) => w.position !== index + 1)
        if (i < 0) return
        const waiter = this.waiting[i]
        waiter.position = i + 1
        try {
          waiter.update(i + 1)
        } catch (error) {
          waiter.fail(error)
        }
      }
    } finally {
      this.notifying = false
    }
  }
  private slot() {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiting.shift()
      if (!next) {
        this.busy = false
        return
      }
      next.start()
      this.update()
    }
  }
  acquire(signal: AbortSignal, update: (ahead: number) => void): Promise<() => void> {
    signal.throwIfAborted()
    if (!this.busy) {
      this.busy = true
      return Promise.resolve(this.slot())
    }
    check(this.waiting.length < 12, '本机等待运行的任务较多，请稍后再试', 429)
    return new Promise((resolve, reject) => {
      const cancel = () => waiter.fail(signal.reason)
      const waiter: Waiter = {
        update,
        fail: (error) => {
          const index = this.waiting.indexOf(waiter)
          if (index < 0) return
          this.waiting.splice(index, 1)
          signal.removeEventListener('abort', cancel)
          reject(error)
          this.update()
        },
        start: () => {
          signal.removeEventListener('abort', cancel)
          resolve(this.slot())
        },
      }
      signal.addEventListener('abort', cancel, { once: true })
      this.waiting.push(waiter)
      this.update()
    })
  }
}
