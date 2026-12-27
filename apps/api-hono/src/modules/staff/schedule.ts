import { Failure } from '../core/public.ts'

const dayMs = 86_400_000
const beijingMs = 8 * 3_600_000

// Current and future mainland wall-clock schedules are UTC+08. Slots are
// persisted as instants, independent of the time zone of the worker process.
export class StaffSchedule {
  readonly kind: string
  readonly time: string
  readonly weekday: number
  private readonly minute: number

  constructor(kind: string, time: string, weekday: number) {
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) throw Failure.invalid()
    if (kind === 'weekly') {
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw Failure.invalid()
    } else if (weekday !== 0 || !['daily', 'weekdays'].includes(kind)) throw Failure.invalid()
    this.kind = kind
    this.time = time
    this.weekday = weekday
    this.minute = Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
  }
  next(after: number) {
    return this.slot(after, 1)
  }
  latest(through: number) {
    return this.slot(through, -1)
  }
  earlier(first: number, last: number) {
    const missed: number[] = []
    for (let due = first; due < last; due = this.next(due)) missed.push(due)
    return missed
  }
  private slot(instant: number, direction: 1 | -1) {
    const firstDay = Math.floor((instant + beijingMs) / dayMs)
    for (let index = 0; index <= 7; index++) {
      const day = firstDay + index * direction
      const weekday = new Date(day * dayMs).getUTCDay() || 7
      if ((this.kind === 'weekdays' && weekday > 5) || (this.kind === 'weekly' && this.weekday !== weekday))
        continue
      const candidate = day * dayMs + this.minute * 60_000 - beijingMs
      if (direction === 1 ? candidate > instant : candidate <= instant) return candidate
    }
    throw Failure.invalid()
  }
}
