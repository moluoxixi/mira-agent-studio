import { check } from './core.ts'

type Waiter = { update: (ahead: number) => void; start: () => void }

// One local generation at a time. Keep only callbacks here, never share prompts
// or model contexts between waiting users. Cancellation removes a waiter in place.
export class LocalQueue {
  private busy = false
  private waiting: Waiter[] = []

  private update() {
    this.waiting.forEach((item, index) => item.update(index + 1))
  }
  private release = () => {
    const next = this.waiting.shift()
    if (!next) {
      this.busy = false
      return
    }
    next.start()
    this.update()
  }
  acquire(signal: AbortSignal, update: (ahead: number) => void): Promise<() => void> {
    signal.throwIfAborted()
    if (!this.busy) {
      this.busy = true
      return Promise.resolve(this.release)
    }
    check(this.waiting.length < 12, '本机等待运行的任务较多，请稍后再试', 429)
    return new Promise((resolve, reject) => {
      const cancel = () => {
        this.waiting = this.waiting.filter((w) => w !== waiter)
        reject(signal.reason)
        this.update()
      }
      const waiter: Waiter = {
        update,
        start: () => {
          signal.removeEventListener('abort', cancel)
          resolve(this.release)
        },
      }
      signal.addEventListener('abort', cancel, { once: true })
      this.waiting.push(waiter)
      update(this.waiting.length)
    })
  }
}
